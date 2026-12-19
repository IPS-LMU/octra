import { NgZone } from '@angular/core';
import { AudioChunk, AudioTimeCalculator } from '@octra/web-media';
import Konva from 'konva';
import { PlayCursor } from '../../../../obj/play-cursor';
import { AudioViewerConfig } from '../audio-viewer.config';
import { AudioViewerLayout } from './audio-viewer-layout';

export interface PlayheadContext {
  settings: AudioViewerConfig;
  audioChunk: AudioChunk | undefined;
  audioTCalculator: AudioTimeCalculator | undefined;
  playCursor: PlayCursor | undefined;
  playHeadNode: Konva.Group | undefined;
  playHeadLayer: Konva.Layer | undefined;
  innerWidth: number | undefined;
  audioPxWidth: number;
}

/**
 * Controls smooth, subpixel, zero-allocation playhead animation outside Angular's NgZone.
 *
 * HTMLAudioElement.currentTime updates in coarse steps (~15–50ms) depending on browser
 * audio buffers. During playback this controller smoothly interpolates between media clock
 * ticks using performance.now() * playbackRate, resyncing whenever the media clock advances
 * or drifts beyond a threshold, and skips Konva redraws when the playhead hasn't moved.
 */
export class PlayheadController {
  private animation?: Konva.Animation;

  // High-res interpolation anchor during playback
  private anchorMediaSec = 0;
  private anchorPerfMs = 0;
  private lastReportedMediaSec = -1;
  private hasAnchor = false;

  // Track last rendered position so unchanged frames skip layer redraw
  private lastRenderedX = Number.NaN;
  private lastRenderedY = Number.NaN;

  // Drift tolerance before smoothly correcting to the media clock (in seconds)
  private readonly maxDriftSec = 0.04;

  constructor(
    private readonly ngZone: NgZone,
    private readonly getContext: () => PlayheadContext,
  ) {}

  public attach(layer: Konva.Layer) {
    this.stop();
    this.resetTracking();
    this.ngZone.runOutsideAngular(() => {
      this.animation = new Konva.Animation(this.onFrame, layer);
    });
  }

  public start() {
    this.resetAnchor();
    if (this.animation && !this.animation.isRunning()) {
      this.ngZone.runOutsideAngular(() => {
        this.animation?.start();
      });
    }
  }

  public stop() {
    if (this.animation) {
      this.animation.stop();
    }
    this.resetAnchor();
  }

  public destroy() {
    this.stop();
    this.animation = undefined;
    this.resetTracking();
  }

  public resetTracking() {
    this.lastRenderedX = Number.NaN;
    this.lastRenderedY = Number.NaN;
    this.resetAnchor();
  }

  private resetAnchor() {
    this.hasAnchor = false;
    this.lastReportedMediaSec = -1;
  }

  /**
   * Updates playhead node position immediately (used for seek, stop, resize, etc.).
   * Returns true if the visual position changed.
   */
  public syncImmediate(redraw = false): boolean {
    this.resetAnchor();
    const moved = this.updatePosition(false);
    if (redraw) {
      const { playHeadLayer } = this.getContext();
      this.ngZone.runOutsideAngular(() => {
        playHeadLayer?.batchDraw();
      });
    }
    return moved;
  }

  /**
   * Konva.Animation callback. Returning `false` instructs Konva to skip redrawing the layer.
   */
  private onFrame = (): boolean => {
    return this.updatePosition(true);
  };

  private updatePosition(useInterpolation: boolean): boolean {
    const ctx = this.getContext();
    const { settings, audioChunk, playHeadNode, audioTCalculator, playCursor, innerWidth, audioPxWidth } = ctx;

    if (!settings.selection.enabled || !audioChunk || !playHeadNode || !audioTCalculator || !playCursor) {
      return false;
    }

    const durationSec = audioChunk.time.duration.seconds;
    if (durationSec <= 0) {
      return false;
    }

    const mediaSec = audioChunk.relativePlaypositionSeconds;
    let effectiveSec = mediaSec;

    if (useInterpolation && audioChunk.isPlaying) {
      const nowMs = performance.now();
      const rate = audioChunk.playbackRate > 0 ? audioChunk.playbackRate : 1;

      if (!this.hasAnchor) {
        this.anchorMediaSec = mediaSec;
        this.anchorPerfMs = nowMs;
        this.lastReportedMediaSec = mediaSec;
        this.hasAnchor = true;
      } else {
        const predictedSec = this.anchorMediaSec + ((nowMs - this.anchorPerfMs) / 1000) * rate;
        const mediaChanged = Math.abs(mediaSec - this.lastReportedMediaSec) > 0.0005;

        if (mediaChanged) {
          this.lastReportedMediaSec = mediaSec;
          const drift = mediaSec - predictedSec;

          if (Math.abs(drift) > this.maxDriftSec) {
            // Hard resync on seek, loop, or large audio stall
            this.anchorMediaSec = mediaSec;
            this.anchorPerfMs = nowMs;
            effectiveSec = mediaSec;
          } else {
            // Smoothly pull anchor toward actual media clock to stay locked without jumps
            const corrected = predictedSec + drift * 0.25;
            this.anchorMediaSec = corrected;
            this.anchorPerfMs = nowMs;
            effectiveSec = corrected;
          }
        } else {
          // Media clock hasn't ticked yet on this frame -> smoothly advance via high-res clock
          // Clamp forward extrapolation so we never run far ahead if audio stalls
          effectiveSec = Math.min(predictedSec, mediaSec + 0.08 * rate);
        }
      }
    }

    let maxSec = durationSec;
    if (useInterpolation && audioChunk.isPlaying && audioChunk.selection) {
      const selEndRelSec = audioChunk.selection.end.seconds - audioChunk.time.start.seconds;
      if (selEndRelSec > 0 && selEndRelSec < durationSec) {
        maxSec = selEndRelSec;
      }
    }

    const clampedSec = Math.max(0, Math.min(effectiveSec, maxSec));
    const exactAbsX = Math.min((clampedSec / durationSec) * audioPxWidth, Math.max(0, audioPxWidth - 1));

    playCursor.changeAbsX(exactAbsX, audioTCalculator, audioPxWidth, audioChunk);

    const cursorPos = AudioViewerLayout.getPlayCursorPositionByAbsX(playCursor.absX, innerWidth, settings);

    // Subpixel precision: skip redraw only if change is imperceptible (< 0.1px)
    if (
      Math.abs(cursorPos.x - this.lastRenderedX) < 0.1 &&
      Math.abs(cursorPos.y - this.lastRenderedY) < 0.1
    ) {
      return false;
    }

    this.lastRenderedX = cursorPos.x;
    this.lastRenderedY = cursorPos.y;
    playHeadNode.position(cursorPos);
    return true;
  }
}
