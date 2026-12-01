import { describe, expect, it } from '@jest/globals';
import { OAnnotJSON } from '@tratt/annotation';
import { segmentTimesError } from './transcript-pairing';

const DURATION = 1920000; // 120 s at 16 kHz

const seg = (id: number, sampleStart: unknown, sampleDur: unknown) => ({
  id,
  sampleStart,
  sampleDur,
  labels: [{ name: 'Tier_1', value: `unit ${id}` }],
});

/** As `JSON.parse` leaves it: nothing here has been typed or repaired. */
const annot = (items: unknown[]) =>
  JSON.parse(
    JSON.stringify({
      name: 'a',
      annotates: 'a.wav',
      sampleRate: 16000,
      levels: [{ name: 'Tier_1', type: 'SEGMENT', items }],
      links: [],
    }),
  ) as OAnnotJSON;

describe('segmentTimesError', () => {
  // Each row is a shape `AnnotJSONConverter.import` accepts and that
  // `padSegmentLevels` then turned into invented or negative units (P3-4).
  const REJECTED: [string, unknown[]][] = [
    [
      'reversed (end before start)',
      [seg(1, 1120000, -320000), seg(2, 1120000, 800000)],
    ],
    ['negative start', [seg(1, -80000, 160000), seg(2, 80000, 880000)]],
    ['negative duration', [seg(1, 0, -160000), seg(2, 160000, 800000)]],
    ['string start', [seg(1, 'abc', 960000), seg(2, 960000, 960000)]],
    ['string duration', [seg(1, 0, 'x'), seg(2, 960000, 960000)]],
    ['overlapping', [seg(1, 0, 1120000), seg(2, 800000, 1120000)]],
    ['unsorted', [seg(1, 1440000, 480000), seg(2, 0, 960000)]],
    [
      'past EOF (interior overshoot)',
      [seg(1, 0, 4800000), seg(2, 4800000, 480000)],
    ],
    ['past EOF (all units)', [seg(1, 2000000, 160000)]],
  ];

  // Measured tolerances: TRATT's own writers and re-encodes produce all three.
  const ACCEPTED: [string, unknown[]][] = [
    [
      'a clean, contiguous transcript',
      [seg(1, 0, 960000), seg(2, 960000, 960000)],
    ],
    ['gaps between units', [seg(1, 80000, 800000), seg(2, 1200000, 700000)]],
    [
      'a last unit running past the recording',
      [seg(1, 0, 1600000), seg(2, 1600000, 9600000)],
    ],
    [
      "a last unit starting exactly at the end (TRATT's own CTM export)",
      [seg(1, 0, 1920000), seg(2, 1920000, 0)],
    ],
    ['no segment items', []],
  ];

  it.each(REJECTED)('rejects %s', (_label, items) => {
    const error = segmentTimesError(annot(items), DURATION);
    // actionable: which tier and which item
    expect(error).toContain('level "Tier_1"');
    expect(error).toMatch(/item \d+/);
  });

  it.each(ACCEPTED)('accepts %s', (_label, items) => {
    expect(segmentTimesError(annot(items), DURATION)).toBe('');
  });

  it('does not judge an unknown duration as out of range', () => {
    expect(segmentTimesError(annot([seg(1, 2000000, 160000)]), 0)).toBe('');
  });

  it('never throws on a level without items', () => {
    const broken = annot([seg(1, 0, 100)]) as unknown as { levels: unknown };
    broken.levels = [{ name: 'Tier_1', type: 'SEGMENT' }, { name: 'x' }];
    expect(segmentTimesError(broken as OAnnotJSON, DURATION)).toBe('');
    broken.levels = {};
    expect(segmentTimesError(broken as OAnnotJSON, DURATION)).toBe('');
  });
});
