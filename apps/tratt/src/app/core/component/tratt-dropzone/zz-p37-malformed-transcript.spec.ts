import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { OSegment } from '@tratt/annotation';
import { AudioManager } from '@tratt/web-media';
import * as webMedia from '@tratt/web-media';
import { Observable, of } from "rxjs";
import { TrattDropzoneService } from './tratt-dropzone.service';

jest.mock('@tratt/web-media', () => {
  const actual: object = jest.requireActual('@tratt/web-media');
  return { ...actual, readFile: jest.fn() };
});

/**
 * P3-7 — one malformed transcript in a drop must fail its own row only.
 * A SEGMENT level without `items` throws inside padSegmentLevels; with no
 * per-entry catch the whole pairing pass dies, so the bad row keeps its
 * "waiting" spinner, the valid pair in the same drop is never imported and
 * the statistics (what the workbench enables its Start button on) stay stale.
 */
describe('TrattDropzoneService pairing with a malformed transcript', () => {
  const textGrid = (text: string) => `File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 1
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "words"
        xmin = 0
        xmax = 1
        intervals: size = 1
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "${text}"
`;
  // A SEGMENT level with no `items` array at all.
  const levelWithoutItems = JSON.stringify({
    name: 'bad',
    annotates: 'bad.wav',
    sampleRate: 16000,
    levels: [{ name: 'Tier_1', type: 'SEGMENT' }],
    links: [],
  });

  const contents = new Map<string, string>();
  const audioFile = (name: string) =>
    new File([new Uint8Array(100)], name, { type: 'audio/wav' });
  const manager = (id: number) =>
    ({
      id,
      destroy: jest.fn(),
      stopDecoding: jest.fn(),
      resource: { info: { duration: { samples: 16000 } } },
      sampleRate: 16000,
    }) as unknown as AudioManager;
  const flush = async () => {
    for (let i = 0; i < 30; i++) {
      await Promise.resolve();
    }
  };
  const newService = () => {
    const service = new TrattDropzoneService(
      // TextGrid import asks for speaker options; dismiss it, defaults apply.
      { openModal: jest.fn().mockResolvedValue({ action: 'cancel' } as never) } as never,
      { dispatch: jest.fn() } as never,
      { translate: (key: string) => key } as never,
    );
    service.allowMultipleAudio = true;
    service.pairTranscriptsByBasename = true;
    return service;
  };
  const entry = (service: TrattDropzoneService, name: string) =>
    service.files.find((f) => f.file.fullname === name)!;

  beforeEach(() => {
    contents.clear();
    contents.set('bad_annot.json', levelWithoutItems);
    contents.set('good.TextGrid', textGrid('text of good'));
    (webMedia.readFile as jest.Mock).mockImplementation(
      ((file: File, type: string) =>
        new Observable((subscriber) => {
          void Promise.resolve().then(() => {
            subscriber.next({
              status: 'success',
              progress: 1,
              result:
                type === 'text' ? contents.get(file.name) : new ArrayBuffer(8),
            });
            subscriber.complete();
          });
        })) as never,
    );
    jest
      .spyOn(AudioManager, 'create')
      .mockReturnValueOnce(
        of({ audioManager: manager(1), progress: 1 }) as never,
      )
      .mockReturnValueOnce(
        of({ audioManager: manager(2), progress: 1 }) as never,
      );
  });

  it('errors the malformed row and still pairs the valid one', async () => {
    const service = newService();
    service.add(audioFile('bad.wav'));
    service.add(
      new File(['x'], 'bad_annot.json', { type: 'application/json' }),
    );
    service.add(audioFile('good.wav'));
    service.add(new File(['x'], 'good.TextGrid', { type: '' }));
    await flush();

    const bad = entry(service, 'bad_annot.json');
    expect(bad.status).toBe('invalid');
    expect(bad.error).toBeTruthy();
    expect(entry(service, 'good.TextGrid').status).toBe('valid');
    expect(
      (
        entry(service, 'good.TextGrid').annotation!.levels[0]
          .items[0] as OSegment
      ).labels[0].value,
    ).toBe('text of good');
    // No row left spinning, so the workbench can start the good one.
    expect(service.statistics).toMatchObject({ waiting: 0, valid: 3 });
  });
});
