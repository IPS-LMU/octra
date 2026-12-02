import { describe, expect, it, jest } from '@jest/globals';
import {
  AnnotJSONConverter,
  AnnotationLevelType,
  IFile,
  OAnnotJSON,
  OLabel,
  OSegment,
  OSegmentLevel,
  TrattAnnotation,
  TrattAnnotationSegment,
} from '@tratt/annotation';
import { OAudiofile } from '@tratt/media';
import { AppInfo } from '../../../app.info';
import {
  audioBasename,
  padSegmentLevels,
  sameBasename,
  transcriptBasename,
} from './transcript-pairing';

describe('transcript pairing helpers', () => {
  it('strips the longest known transcript extension', () => {
    const base = (name: string) => transcriptBasename(name, AppInfo.converters);
    expect(base('interview_annot.json')).toBe('interview');
    expect(base('interview.json')).toBe('interview');
    expect(base('interview.TextGrid')).toBe('interview');
    expect(base('interview.textgrid')).toBe('interview');
    expect(base('my.interview.srt')).toBe('my.interview');
    expect(base('notes.unknown')).toBe('notes');
  });

  it('pairs names case-insensitively with the recording minus its extension', () => {
    expect(audioBasename('Interview.WAV')).toBe('Interview');
    expect(sameBasename('Interview', 'interview')).toBe(true);
    expect(sameBasename('interview', 'interview2')).toBe(false);
  });

  it('pads segment levels to cover the whole recording', () => {
    const level = new OSegmentLevel<OSegment>('words', [
      new OSegment(5, 100, 50, [new OLabel('words', 'hi')]),
    ]);
    const annot = new OAnnotJSON('a.wav', 'a', 1000, [level]);
    expect(level.type).toBe(AnnotationLevelType.SEGMENT);

    padSegmentLevels(annot, 400);

    const items = (annot.levels[0] as OSegmentLevel<OSegment>).items;
    expect(items.map((i) => [i.sampleStart, i.sampleDur])).toEqual([
      [0, 100],
      [100, 50],
      [150, 250],
    ]);
    expect(items[1].labels[0].value).toBe('hi');
    expect(items.map((i) => i.id)).toEqual([1, 2, 3]);
  });

  it('ends a last segment that runs past the recording with it, not with a negative pad', () => {
    // A re-encoded recording can decode a sample shorter than the transcript.
    const annot = new OAnnotJSON('a.opus', 'a', 16000, [
      new OSegmentLevel<OSegment>('words', [
        new OSegment(1, 0, 100, [new OLabel('words', 'hi')]),
        new OSegment(2, 100, 301, [new OLabel('words', '')]),
      ]),
    ]);

    padSegmentLevels(annot, 400);

    const items = (annot.levels[0] as OSegmentLevel<OSegment>).items;
    expect(items.map((i) => [i.sampleStart, i.sampleDur])).toEqual([
      [0, 100],
      [100, 300],
    ]);
  });

  it('leaves empty levels alone', () => {
    const annot = new OAnnotJSON('a.wav', 'a', 1000, [
      new OSegmentLevel<OSegment>('words', []),
    ]);
    expect(() => padSegmentLevels(annot, 400)).not.toThrow();
  });
});

/**
 * An Octra / EMU-WebApp / BAS-Web export: the only way `links` reach TRATT.
 * One second of silence before the first unit (so import pads every level),
 * ids unique across the whole file, and a real link from the first speaker
 * turn to the word 'one'.
 */
const linkedSource = (): OAnnotJSON =>
  ({
    name: 'interview',
    annotates: 'interview.wav',
    sampleRate: 1000,
    levels: [
      {
        name: 'Speaker',
        type: 'SEGMENT',
        items: [
          {
            id: 1,
            sampleStart: 1000,
            sampleDur: 3000,
            labels: [{ name: 'Speaker', value: 'Anna' }],
          },
          {
            id: 2,
            sampleStart: 4000,
            sampleDur: 3000,
            labels: [{ name: 'Speaker', value: 'Ben' }],
          },
        ],
      },
      {
        name: 'Word',
        type: 'SEGMENT',
        items: [
          {
            id: 3,
            sampleStart: 1000,
            sampleDur: 1000,
            labels: [{ name: 'Word', value: 'one' }],
          },
          {
            id: 4,
            sampleStart: 2000,
            sampleDur: 1000,
            labels: [{ name: 'Word', value: 'two' }],
          },
        ],
      },
    ],
    links: [{ fromID: 1, toID: 3 }],
  }) as unknown as OAnnotJSON;

const audio = {
  name: 'interview.wav',
  sampleRate: 1000,
  duration: 10000,
} as OAudiofile;

/** The dropzone's import path for a paired transcript (service.ts:820-829). */
const importAndPad = (source: OAnnotJSON): OAnnotJSON => {
  const result = new AnnotJSONConverter().import(
    {
      name: 'interview_annot.json',
      type: 'application/json',
      content: JSON.stringify(source),
      encoding: 'UTF-8',
    },
    audio,
  );
  expect(result.error).toBe('');
  const annot = result.annotjson as OAnnotJSON;
  padSegmentLevels(annot, audio.duration!);
  return annot;
};

/**
 * What a link endpoint means to the app: `TrattAnnotation.getItemById`
 * resolves an id to the first item carrying it, scanning levels in file
 * order — so this is the segment a link actually points at.
 */
const resolved = (annot: OAnnotJSON, id: number): string => {
  const annotation = TrattAnnotation.deserialize(annot);
  const item = annotation?.getItemById(id);
  const level = annotation?.levels.find((l) => l.items.some((i) => i === item));
  return item
    ? `${level?.name}:${(item as TrattAnnotationSegment).labels?.[0]?.value ?? ''}`
    : '<dangling>';
};

describe('annot.json links across import padding', () => {
  it('keeps every link on the segments it pointed at in the file', () => {
    const source = linkedSource();
    const padded = importAndPad(source);

    // expected = what the id addressed in the file as dropped; received =
    // what the same id addresses after the dropzone imported it.
    const endpoints = padded.links.flatMap((l) => [l.fromID, l.toID]);
    expect(endpoints.length).toBeGreaterThan(0);
    expect(endpoints.map((id) => resolved(padded, id))).toEqual(
      endpoints.map((id) => resolved(source, id)),
    );
    expect(endpoints.map((id) => resolved(padded, id))).toEqual([
      'Speaker:Anna',
      'Word:one',
    ]);
  });

  it('survives a second import of the exported file', () => {
    // The corruption used to become permanent here: the export kept the
    // renumbered ids, so a re-import no longer padded and never corrected it.
    const once = importAndPad(linkedSource());
    const exported = new AnnotJSONConverter().export(once);
    expect(exported.error).toBeUndefined();

    const twice = importAndPad(
      JSON.parse((exported.file as IFile).content) as OAnnotJSON,
    );
    const endpoints = once.links.flatMap((l) => [l.fromID, l.toID]);
    expect(endpoints.map((id) => resolved(twice, id))).toEqual([
      'Speaker:Anna',
      'Word:one',
    ]);
  });

  it('gives the pads ids above every id in use', () => {
    const padded = importAndPad(linkedSource());
    const ids = padded.levels.flatMap((l) => l.items.map((i) => i.id));

    expect(ids).toEqual([5, 1, 2, 6, 7, 3, 4, 8]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('malformed levels in an imported annot.json', () => {
  const withOddLevel = (level: Record<string, unknown>): OAnnotJSON =>
    ({
      name: 'a',
      annotates: 'a.wav',
      sampleRate: 1000,
      levels: [
        {
          name: 'Word',
          type: 'SEGMENT',
          items: [
            {
              id: 1,
              sampleStart: 1000,
              sampleDur: 1000,
              labels: [{ name: 'Word', value: 'one' }],
            },
          ],
        },
        level,
      ],
      links: [{ fromID: 1, toID: 1 }],
    }) as unknown as OAnnotJSON;

  const idsOf = (annot: OAnnotJSON): number[] =>
    annot.levels.flatMap((l) =>
      Array.isArray((l as OSegmentLevel<OSegment>).items)
        ? (l as OSegmentLevel<OSegment>).items.map((i) => i.id)
        : [],
    );

  // Policy for a level that claims to be a segment level but carries no items
  // array: padSegmentLevels stays STRICT and throws, and the dropzone's
  // per-file catch turns that into an invalid row naming the tier. Skipping
  // quietly here would import a corrupt annotation and show it as transcribed.
  it('throws on a segment level whose items are not an array', () => {
    const annot = withOddLevel({
      name: 'Odd',
      type: 'SEGMENT',
      items: 'nope',
    });

    expect(() => padSegmentLevels(annot, 10000)).toThrow(TypeError);
  });

  // Green at pristine and patched: the shape a level of another type is
  // tolerated exactly as it was, with no warning.
  it('leaves a level that is not a segment level alone, without a warning', () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const annot = withOddLevel({ name: 'Odd', type: 'ORIGIN' });

    expect(() => padSegmentLevels(annot, 10000)).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    expect(idsOf(annot).length).toBe(3);
    warn.mockRestore();
  });
});
