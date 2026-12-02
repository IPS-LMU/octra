import { OAnnotJSON, OLabel, OSegment, OSegmentLevel } from '@tratt/annotation';
import { renamePlaceholderLevels } from '@tratt/utilities';
import {
  applySpeakerTurnsToAnnotJson,
  SpeakerTurn,
} from './local-diarization.service';

/** A silent gap shorter than this is absorbed by the unit before it (ms). */
export const MIN_PAUSE_MS = 100;

/**
 * Merges empty gap units shorter than {@link MIN_PAUSE_MS} into the unit
 * before them, so rounding-level gaps do not become `<P>` units. Leading and
 * trailing gaps are kept (they become pauses).
 */
function absorbShortGaps(
  level: OSegmentLevel<OSegment>,
  sampleRate: number,
): void {
  const minSamples = (MIN_PAUSE_MS / 1000) * sampleRate;
  const isEmpty = (item: OSegment) =>
    item.labels.find((l) => l.name !== 'Speaker')?.value.trim() === '';
  const items: OSegment[] = [];
  level.items.forEach((item, i) => {
    const prev = items[items.length - 1];
    if (
      prev &&
      i < level.items.length - 1 &&
      isEmpty(item) &&
      item.sampleDur < minSamples
    ) {
      prev.sampleDur += item.sampleDur;
    } else {
      items.push(item);
    }
  });
  level.items = items;
  items.forEach((item, i) => (item.id = i + 1));
}

export interface TranscriptionFinalizationOptions {
  speakerTurns?: SpeakerTurn[];
  /** Localized tier name (follows the UI language). */
  defaultLevelName: string;
  /**
   * The guidelines' break marker, written into every segment the run left
   * without text. Every shipped guideline uses `<P>`.
   */
  breakMarkerCode?: string;
}

export const DEFAULT_BREAK_MARKER_CODE = '<P>';

/** Whether a label value is the pause marker (surrounding spaces ignored). */
export const isPauseValue = (
  value: string | undefined,
  code: string = DEFAULT_BREAK_MARKER_CODE,
): boolean => value?.trim() === code;

export function finalizeTranscriptionAnnotJson(
  annotJson: OAnnotJSON,
  options: TranscriptionFinalizationOptions,
): OAnnotJSON {
  renamePlaceholderLevels(annotJson, options.defaultLevelName);

  for (const level of annotJson.levels ?? []) {
    if (level instanceof OSegmentLevel) {
      absorbShortGaps(level as OSegmentLevel<OSegment>, annotJson.sampleRate);
    }
  }

  const result = options.speakerTurns?.length
    ? applySpeakerTurnsToAnnotJson(annotJson, options.speakerTurns)
    : annotJson;

  // Everything this function touches was produced automatically by ASR: no
  // human has listened to or edited it yet, so every transcription segment
  // starts out as non-verified. Stamp AFTER diarization so rebuilt segments
  // (which preserve `verified` from their source) keep the same value.
  //
  // A run transcribes the whole recording: where it heard no speech, the
  // segment gets the break marker (a pause) rather than staying empty. Empty
  // is kept for "nobody has transcribed this yet", so a transcribed bundle
  // shows as 100% covered in the bundle list.
  const breakMarker = options.breakMarkerCode ?? DEFAULT_BREAK_MARKER_CODE;
  for (const level of result.levels ?? []) {
    if (level instanceof OSegmentLevel) {
      for (const item of level.items) {
        if (item instanceof OSegment) {
          item.verified = false;
          fillWithBreakMarker(item, level.name, breakMarker);
        }
      }
    }
  }

  return result;
}

/**
 * Gives a segment without text the break marker. Its text label is the one
 * named after its level, else the first that is not a Speaker label; a
 * segment with neither gets one named after the level.
 */
function fillWithBreakMarker(
  item: OSegment,
  levelName: string,
  breakMarker: string,
): void {
  const labels = item.labels ?? [];
  let idx = labels.findIndex((l) => l.name === levelName);
  if (idx < 0) idx = labels.findIndex((l) => l.name !== 'Speaker');
  if (idx < 0) {
    item.labels = [...labels, new OLabel(levelName, breakMarker)];
  } else if ((labels[idx].value ?? '').trim() === '') {
    item.labels = labels.map((l, i) =>
      i === idx ? new OLabel(l.name, breakMarker) : l,
    );
  }
}
