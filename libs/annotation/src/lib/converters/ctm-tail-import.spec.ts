/**
 * CTM import: the unit that fills the gap between the last transcript line and
 * the end of the recording must be computed in samples, and must not depend on
 * the raw line index — a CTM may end with nothing, with a newline or with
 * whitespace, and the tail has to come out the same in all three cases.
 */
import { OAudiofile } from '@tratt/media';
import { describe, expect, it } from 'vitest';
import { CTMConverter } from './CTMConverter';

const ROWS =
  'tone_2min 1 0.00 10.00 alpha 1.00\n' +
  'tone_2min 1 10.00 10.00 beta 1.00\n' +
  'tone_2min 1 20.00 10.00 gamma 1.00';

const audiofile: OAudiofile = {
  name: 'tone_2min.wav',
  size: 0,
  duration: 120 * 16000, // samples, as everywhere else in the annotation code
  sampleRate: 16000,
  arraybuffer: undefined,
};

function importCtm(content: string) {
  const r = new CTMConverter().import(
    { name: 'tone_2min.ctm', type: 'text/plain', content, encoding: 'UTF-8' },
    audiofile,
  );
  expect(r.error).toBe('');
  return r.annotjson!.levels[0].items;
}

const shapes = (items: { sampleStart: number; sampleDur: number }[]) =>
  items.map((i) => [i.sampleStart, i.sampleDur]);

describe('CTM import — trailing unit up to the end of the recording', () => {
  it('tail covers exactly the samples after the last line', () => {
    const items = importCtm(`${ROWS}\n`);
    expect(shapes(items)).toEqual([
      [0, 160000],
      [160000, 160000],
      [320000, 160000],
      [480000, 1920000 - 480000], // 30 s → 120 s, the rest of the file
    ]);
  });

  it('same units with or without a trailing newline', () => {
    expect(shapes(importCtm(ROWS))).toEqual(shapes(importCtm(`${ROWS}\n`)));
  });

  it('no duplicate segment ids', () => {
    for (const content of [ROWS, `${ROWS}\n`]) {
      const ids = importCtm(content).map((i) => i.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('a trailing line of only whitespace counts as no content', () => {
    for (const content of [`${ROWS}\n `, `${ROWS}\n   \n\t`]) {
      expect(shapes(importCtm(content))).toEqual(
        shapes(importCtm(`${ROWS}\n`)),
      );
    }
  });
});
