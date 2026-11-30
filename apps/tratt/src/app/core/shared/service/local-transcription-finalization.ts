import { OAnnotJSON, OLabel, OSegment, OSegmentLevel } from '@tratt/annotation';
import { renamePlaceholderLevels } from '@tratt/utilities';
import {
  applySpeakerTurnsToAnnotJson,
  SpeakerTurn,
} from './local-diarization.service';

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

export function finalizeTranscriptionAnnotJson(
  annotJson: OAnnotJSON,
  options: TranscriptionFinalizationOptions,
): OAnnotJSON {
  renamePlaceholderLevels(annotJson, options.defaultLevelName);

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
