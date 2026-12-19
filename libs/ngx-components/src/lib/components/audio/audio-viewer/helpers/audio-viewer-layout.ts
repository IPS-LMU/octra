import { SampleUnit } from '@octra/media';
import { AudioChunk, AudioTimeCalculator } from '@octra/web-media';
import { AudioViewerConfig } from '../audio-viewer.config';

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ClippedLineSegment {
  x: number;
  width: number;
}

/**
 * Centralized geometry / coordinate helpers for AudioViewer so every layer
 * (waveform, segments, transcripts, boundaries, selections, playhead, mouse caret)
 * uses identical row height, line index, and clipping math.
 */
export class AudioViewerLayout {
  public static getRowHeight(settings: AudioViewerConfig): number {
    return settings.lineheight + settings.margin.top + settings.margin.bottom;
  }

  public static getNumberOfLines(audioPxWidth: number, innerWidth: number | undefined, multiLine: boolean): number {
    if (!innerWidth || innerWidth <= 0) {
      return -1;
    }
    if (!multiLine) {
      return 1;
    }
    return Math.max(1, Math.ceil(audioPxWidth / innerWidth));
  }

  public static getLineWidth(
    lineIndex: number,
    numOfLines: number,
    innerWidth: number,
    lastLineWidth: number,
  ): number {
    return lineIndex < numOfLines - 1 ? innerWidth : lastLineWidth;
  }

  /**
   * O(1) line lookup for a y-coordinate relative to the top of the virtual canvas.
   */
  public static getLineNumber(
    y: number,
    numOfLines: number,
    settings: AudioViewerConfig,
  ): number {
    if (numOfLines <= 0 || y < 0) {
      return -1;
    }
    const rowHeight = AudioViewerLayout.getRowHeight(settings);
    if (rowHeight <= 0) {
      return -1;
    }
    const lineIndex = Math.floor(y / rowHeight);
    if (lineIndex < 0 || lineIndex >= numOfLines) {
      return -1;
    }
    const offsetInRow = y - lineIndex * rowHeight;
    return offsetInRow <= settings.lineheight ? lineIndex : -1;
  }

  /**
   * Maps an absolute X position (may be fractional for smooth subpixel playhead)
   * into stage (x, y) coordinates.
   */
  public static getPlayCursorPositionByAbsX(
    absX: number,
    innerWidth: number | undefined,
    settings: AudioViewerConfig,
  ): { x: number; y: number } {
    if (!innerWidth || innerWidth <= 0) {
      return { x: 0, y: 0 };
    }
    const lineNum = settings.multiLine ? Math.floor(absX / innerWidth) : 0;
    const rawX = settings.margin.left - settings.playcursor.width / 2 + (absX - lineNum * innerWidth);
    const rawY = lineNum * AudioViewerLayout.getRowHeight(settings);
    return {
      x: Number.isFinite(rawX) ? rawX : 0,
      y: Number.isFinite(rawY) ? rawY : 0,
    };
  }

  /**
   * Fast AABB intersection test without allocating temporary objects.
   */
  public static isVisibleInViewport(
    x: number,
    y: number,
    width: number,
    height: number,
    viewport: ViewportRect | undefined,
  ): boolean {
    if (!viewport) {
      return false;
    }
    return !(
      viewport.x > x + width ||
      viewport.x + viewport.width < x ||
      viewport.y > y + height ||
      viewport.y + viewport.height < y
    );
  }

  /**
   * Computes pixel start/end of a sample interval relative to a given line.
   */
  public static getRelativeSelectionByLine(
    lineNum: number,
    lineWidth: number,
    startSamples: SampleUnit,
    endSamples: SampleUnit,
    innerWidth: number,
    audioTCalculator: AudioTimeCalculator | undefined,
    audioChunk: AudioChunk | undefined,
  ): { start: number; end: number } {
    if (audioTCalculator !== undefined && audioChunk !== undefined) {
      const absX = lineNum * innerWidth;
      const absEnd = absX + lineWidth;
      const selAbsStart = audioTCalculator.samplestoAbsX(startSamples.sub(audioChunk.time.start));
      const selAbsEnd = audioTCalculator.samplestoAbsX(endSamples.sub(audioChunk.time.start));

      const result = {
        start: selAbsStart,
        end: selAbsEnd,
      };

      if (selAbsEnd > -1 && selAbsEnd >= absX) {
        if (selAbsStart > -1) {
          result.start = selAbsStart >= absX ? selAbsStart - absX : 0;
        } else {
          result.start = 0;
        }

        if (selAbsStart <= absEnd) {
          if (selAbsEnd > absEnd) {
            result.end = lineWidth;
          } else {
            result.end = selAbsEnd - absX;
          }
          if (result.start > result.end) {
            const tmp = result.start;
            result.start = result.end;
            result.end = tmp;
          }
          return result;
        }
      }
    }

    return { start: -3, end: -1 };
  }

  /**
   * Safely clips a relative line selection into a drawable (x, width) rect
   * bounded within [minX, lineWidth]. Fixes negative-width bugs when select.end < 1.
   */
  public static clipSelectionToLine(
    select: { start: number; end: number },
    lineWidth: number,
    options?: { minX?: number; extendToLineEnd?: boolean; extraEndPx?: number },
  ): ClippedLineSegment {
    const minX = options?.minX ?? 0;
    const extraEndPx = options?.extraEndPx ?? 0;

    if (select.end < 1 || select.start < 0) {
      return { x: minX, width: 0 };
    }

    const left = Math.min(select.start, select.end);
    const right = Math.max(select.start, select.end);

    const x = left < 1 || left > lineWidth ? minX : left;
    let endX = Math.min(right, lineWidth);

    if (options?.extendToLineEnd) {
      endX = lineWidth + extraEndPx;
    }

    const width = Math.max(0, endX - x);
    return { x, width };
  }
}
