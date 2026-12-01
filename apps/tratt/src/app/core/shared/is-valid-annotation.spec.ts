import { describe, expect, it } from '@jest/globals';
import { TaskInputOutputDto } from '@octra/api-types';
import { OAnnotJSON, OSegment, TrattAnnotation } from '@tratt/annotation';
import { SampleUnit } from '@tratt/media';
import { isValidAnnotation } from './functions';

const audio = { name: 'a.wav', sampleRate: 16000, duration: 1920000 };

/**
 * A task saved with units that overlap on one tier — the shape P3-4 refuses
 * when it arrives as a dropped `_annot.json`. Saved work has to open: this is
 * the load path (`annotation-load.effects`), where a refusal would lock a user
 * out of their own transcript, and `serialize()` repairs the overlap instead.
 */
const saved = {
  name: 'a',
  annotates: 'a.wav',
  sampleRate: 16000,
  levels: [
    {
      name: 'Tier_1',
      type: 'SEGMENT',
      items: [
        {
          id: 1,
          sampleStart: 0,
          sampleDur: 1120000,
          labels: [{ name: 'Tier_1', value: 'one' }],
        },
        {
          id: 2,
          sampleStart: 800000,
          sampleDur: 1120000,
          labels: [{ name: 'Tier_1', value: 'two' }],
        },
      ],
    },
  ],
  links: [],
};

const io = {
  filename: 'a_annot.json',
  fileType: 'application/json',
  content: JSON.stringify(saved),
} as TaskInputOutputDto;

describe('isValidAnnotation (loading a saved transcript)', () => {
  it('opens a transcript whose units overlap', () => {
    const result = isValidAnnotation(io, audio);

    const items = (
      result!.annotjson.levels[0] as {
        items: OSegment[];
      }
    ).items;
    expect(result!.converter).toBe('AnnotJSON');
    expect(items.map((i) => [i.sampleStart, i.sampleDur])).toEqual([
      [0, 1120000],
      [800000, 1120000],
    ]);
  });

  it('and every export of it is monotonic again', () => {
    const annotation = TrattAnnotation.deserialize(
      isValidAnnotation(io, audio)!.annotjson as OAnnotJSON,
    );
    const items = (
      annotation.serialize('a.wav', 16000, new SampleUnit(1920000, 16000))
        .levels[0] as { items: OSegment[] }
    ).items;

    expect(items.map((i) => [i.sampleStart, i.sampleDur])).toEqual([
      [0, 1120000],
      [1120000, 800000],
    ]);
  });
});
