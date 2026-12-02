import { describe, expect, it } from '@jest/globals';
import {
  AnnotJSONConverter,
  ImportResult,
  OAnnotJSON,
  OSegment,
} from '@tratt/annotation';
import { OAudiofile } from '@tratt/media';
import { TrattDropzoneService } from './tratt-dropzone.service';

const DURATION = 1920000; // 120 s at 16 kHz

const seg = (id: number, sampleStart: unknown, sampleDur: unknown) => ({
  id,
  sampleStart,
  sampleDur,
  labels: [{ name: 'Tier_1', value: `unit ${id}` }],
});

const annotJson = (items: unknown[]) =>
  JSON.stringify({
    name: 'a',
    annotates: 'a.wav',
    sampleRate: 16000,
    levels: [{ name: 'Tier_1', type: 'SEGMENT', items }],
    links: [],
  });

const OVERLAPPING = annotJson([seg(1, 0, 1120000), seg(2, 800000, 1120000)]);
const CLEAN = annotJson([seg(1, 0, 960000), seg(2, 960000, 960000)]);

/**
 * Refusing malformed times is a rule of the drop paths only: a person picked
 * this file, so the row can name the tier and the item and they can fix it.
 * Loading saved work must not refuse the same content — see
 * `is-valid-annotation.spec.ts`.
 */
describe('TrattDropzoneService import path', () => {
  interface PairingEntry {
    file: { fullname: string; type: string };
    content: string;
    error?: string;
  }
  interface FileLike {
    file: { fullname: string };
    checked_converters: number;
    status: string;
  }
  const service = () =>
    new TrattDropzoneService(
      {} as never,
      {} as never,
      { translate: (key: string) => key } as never,
    );
  const recording = () => {
    const audio = new OAudiofile();
    audio.name = 'a.wav';
    audio.sampleRate = 16000;
    audio.duration = DURATION;
    return audio;
  };
  const internals = (svc: TrattDropzoneService) =>
    svc as unknown as {
      _oaudiofile?: OAudiofile;
      importPairedTranscript(
        entry: PairingEntry,
        audio: OAudiofile,
      ): Promise<OAnnotJSON | undefined>;
      setAnnotation(
        file: FileLike,
        converter: { name: string; extensions: string[] },
        result: ImportResult,
      ): Promise<void>;
    };
  /** What the dropzone really holds: the result of the converter's `import`. */
  const imported = (content: string): ImportResult =>
    new AnnotJSONConverter().import(
      {
        name: 'a_annot.json',
        type: 'application/json',
        content,
        encoding: 'UTF-8',
      },
      recording(),
    );

  it('refuses a malformed native transcript instead of pairing it', async () => {
    const entry: PairingEntry = {
      file: { fullname: 'a_annot.json', type: '' },
      content: OVERLAPPING,
    };

    await expect(
      internals(service()).importPairedTranscript(entry, recording()),
    ).resolves.toBeUndefined();
    expect(entry.error).toContain('level "Tier_1"');
    expect(entry.error).toMatch(/item 2/);
  });

  it('pairs a valid native transcript', async () => {
    const entry: PairingEntry = {
      file: { fullname: 'a_annot.json', type: '' },
      content: CLEAN,
    };

    const annotation = await internals(service()).importPairedTranscript(
      entry,
      recording(),
    );

    expect(entry.error).toBeUndefined();
    const items = (annotation!.levels[0] as { items: OSegment[] }).items;
    expect(items[0].sampleStart).toBe(0);
  });

  it('marks the row invalid, naming the item', async () => {
    const svc = service();
    internals(svc)._oaudiofile = recording();
    const result = imported(OVERLAPPING);
    const file: FileLike = {
      file: { fullname: 'a_annot.json' },
      checked_converters: 1,
      status: 'progress',
    };

    await internals(svc).setAnnotation(
      file,
      { name: 'AnnotJSON', extensions: ['_annot.json'] },
      result,
    );

    expect(file.status).toBe('invalid');
    expect(result.error).toContain('level "Tier_1"');
    expect(result.annotjson).toBeUndefined();
    expect(svc.oannotation).toBeUndefined();
  });

  it('keeps a valid native transcript on the recording', async () => {
    const svc = service();
    internals(svc)._oaudiofile = recording();
    const result = imported(CLEAN);
    const file: FileLike = {
      file: { fullname: 'a_annot.json' },
      checked_converters: 0,
      status: 'progress',
    };

    await internals(svc).setAnnotation(
      file,
      { name: 'AnnotJSON', extensions: ['_annot.json'] },
      result,
    );

    expect(file.status).toBe('valid');
    expect(svc.oannotation).toBeDefined();
  });

  it('does not judge another format, where an overlapping turn is legal', async () => {
    const svc = service();
    internals(svc)._oaudiofile = recording();
    // The same two units as above, arriving as ELAN: repaired, not refused.
    const result: ImportResult = {
      annotjson: JSON.parse(OVERLAPPING) as OAnnotJSON,
      error: '',
    };
    const file: FileLike = {
      file: { fullname: 'a.eaf' },
      checked_converters: 0,
      status: 'progress',
    };

    await internals(svc).setAnnotation(
      file,
      { name: 'ELAN', extensions: ['.eaf'] },
      result,
    );

    expect(file.status).toBe('valid');
    expect(svc.oannotation).toBeDefined();
  });
});
