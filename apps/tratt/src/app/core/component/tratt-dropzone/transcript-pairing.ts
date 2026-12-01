import {
  AnnotationLevelType,
  Converter,
  OAnnotJSON,
  OLabel,
  OSegment,
  OSegmentLevel,
} from '@tratt/annotation';

/**
 * Name of the recording a transcript file belongs to: its file name minus
 * the longest known transcript extension (`example_annot.json`,
 * `example.TextGrid` → `example`), else minus its last extension.
 */
export function transcriptBasename(
  fullname: string,
  converters: readonly Converter[],
): string {
  const lower = fullname.toLowerCase();
  const extension = converters
    .flatMap((converter) => converter.extensions)
    .map((ext) => ext.toLowerCase())
    .sort((a, b) => b.length - a.length)
    .find((ext) => lower.endsWith(ext) && lower.length > ext.length);
  return extension
    ? fullname.slice(0, fullname.length - extension.length)
    : fullname.replace(/\.[^.]+$/, '');
}

/** A recording's name without its extension. */
export function audioBasename(fullname: string): string {
  return fullname.replace(/\.[^.]+$/, '');
}

/**
 * The name a transcript and its recording pair by: their explicit
 * `pairKey` (catalogue archive), else the file name's basename.
 */
export function pairingName(
  entry: { pairKey?: string; file: { fullname: string } },
  isAudio: boolean,
  converters: readonly Converter[],
): string {
  return (
    entry.pairKey ??
    (isAudio
      ? audioBasename(entry.file.fullname)
      : transcriptBasename(entry.file.fullname, converters))
  );
}

/** Basenames compare case-insensitively (`Interview.wav` ↔ `interview.srt`). */
export function sameBasename(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * TRATT's own `_annot.json` writers always emit units that start where the
 * previous one ended and stay inside the recording, so a dropped file that
 * breaks that is broken: `padSegmentLevels` below would turn its times into
 * invented filler units that every export then prints. Refusing the drop lets
 * the row name the tier and the item instead. Two deliberate limits: only the
 * native container is checked (an overlapping turn is legal in ELAN/SRT/VTT,
 * where the same content is repaired rather than refused), and only here, on
 * the path where a human picked the file — reloading saved work must not be
 * refused for the same shape (`isValidAnnotation` deserializes instead, and
 * `TrattAnnotation.serialize()` repairs it). Returns '' when the times work.
 */
export function segmentTimesError(
  annotjson: OAnnotJSON,
  durationSamples: number,
): string {
  // Nothing has been typed by JSON.parse at this point.
  const isTime = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0;
  for (const level of Array.isArray(annotjson.levels) ? annotjson.levels : []) {
    if (level?.type !== AnnotationLevelType.SEGMENT) {
      continue;
    }
    const items = ((level as OSegmentLevel<OSegment>).items ?? []) as {
      id?: number;
      sampleStart?: unknown;
      sampleDur?: unknown;
    }[];
    let previousEnd = 0;
    for (const [i, item] of items.entries()) {
      const { id, sampleStart, sampleDur } = item ?? {};
      const where = `level "${level.name}", item ${id ?? i + 1}`;
      if (!isTime(sampleStart) || !isTime(sampleDur)) {
        return `Invalid segment times: ${where} — sampleStart ${sampleStart} / sampleDur ${sampleDur} must be numbers >= 0.`;
      }
      if (sampleStart < previousEnd) {
        return `Invalid segment times: ${where} — starts at ${sampleStart}, before the previous unit ends at ${previousEnd}.`;
      }
      if (durationSamples > 0 && sampleStart > durationSamples) {
        return `Invalid segment times: ${where} — starts at ${sampleStart}, past the end of the audio (${durationSamples} samples).`;
      }
      previousEnd = sampleStart + sampleDur;
    }
  }
  return '';
}

/**
 * Makes every segment level of an imported transcript span the whole
 * recording: an empty segment before a first segment that doesn't start at
 * 0, and one after a last segment that ends before the audio does; a last
 * segment that runs past the audio ends with it. Mutates `annotjson`.
 */
export function padSegmentLevels(
  annotjson: OAnnotJSON,
  durationSamples: number,
): void {
  for (const lvl of annotjson.levels) {
    if (lvl.type !== AnnotationLevelType.SEGMENT) {
      continue;
    }
    const level = lvl as OSegmentLevel<OSegment>;
    if (level.items.length === 0) {
      continue;
    }
    if (level.items[0].sampleStart !== 0) {
      level.items = [
        new OSegment(0, 0, level.items[0].sampleStart!, [
          new OLabel(level.name, ''),
        ]),
        ...level.items.map(
          (a) =>
            new OSegment(
              a.id,
              a.sampleStart!,
              a.sampleDur!,
              a.labels,
              a.verified,
            ),
        ),
      ];
      level.items.forEach((item, i) => (item.id = i + 1));
    }

    const last = level.items[level.items.length - 1];
    const end = last.sampleStart! + last.sampleDur!;
    if (end < durationSamples) {
      level.items.push(
        new OSegment(last.id + 1, end, durationSamples - end, [
          new OLabel(level.name, ''),
        ]),
      );
    } else if (end > durationSamples && last.sampleStart! < durationSamples) {
      // A re-encoded recording can decode a sample or so shorter than the
      // transcript made against its source: end with it.
      last.sampleDur = durationSamples - last.sampleStart!;
    }
  }
}
