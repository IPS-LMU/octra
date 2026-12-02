import { describe, expect, it } from '@jest/globals';
import { OAnnotJSON, OLabel, OSegment, OSegmentLevel } from '@tratt/annotation';
import {
  finalizeTranscriptionAnnotJson,
  isPauseValue,
} from './local-transcription-finalization';

describe('finalizeTranscriptionAnnotJson', () => {
  it('applies diarization speaker labels when speaker turns are provided', () => {
    const annotJson = new OAnnotJSON('audio.wav', 'audio', 16000, []);
    annotJson.levels = [
      new OSegmentLevel('OCTRA_1', [
        new OSegment(1, 0, 16000, [new OLabel('OCTRA_1', 'Hello')]),
        new OSegment(2, 16000, 16000, [new OLabel('OCTRA_1', 'World')]),
      ]),
    ];

    const result = finalizeTranscriptionAnnotJson(annotJson, {
      defaultLevelName: 'Default tier',
      speakerTurns: [
        { startS: 0, endS: 0.9, speakerId: 'SPEAKER_00' },
        { startS: 0.9, endS: 1.0, speakerId: 'SPEAKER_01' },
        { startS: 1.0, endS: 2.0, speakerId: 'SPEAKER_01' },
      ],
    });
    const level = result.levels[0] as OSegmentLevel<OSegment>;

    expect(level.name).toBe('Default tier');
    expect(
      level.items[0].labels.find((label) => label.name === 'Default tier')
        ?.value,
    ).toBe('Hello');
    expect(
      level.items[1].labels.find((label) => label.name === 'Default tier')
        ?.value,
    ).toBe('World');
    expect(
      level.items[0].labels.find((label) => label.name === 'Speaker')?.value,
    ).toBe('Speaker 1');
    expect(
      level.items[1].labels.find((label) => label.name === 'Speaker')?.value,
    ).toBe('Speaker 2');
  });

  // A run transcribes the whole recording: where it heard no speech the
  // segment holds a pause, not nothing. Empty is kept for "not transcribed".
  it('writes the break marker into every segment the run left without text', () => {
    const annotJson = new OAnnotJSON('audio.wav', 'audio', 16000, []);
    annotJson.levels = [
      new OSegmentLevel('OCTRA_1', [
        new OSegment(1, 0, 8000, [new OLabel('OCTRA_1', '')]),
        new OSegment(2, 8000, 8000, [new OLabel('OCTRA_1', 'Hello')]),
        new OSegment(3, 16000, 8000, [new OLabel('OCTRA_1', '  ')]),
        new OSegment(4, 24000, 8000, []),
      ]),
    ];

    const result = finalizeTranscriptionAnnotJson(annotJson, {
      defaultLevelName: 'Default tier',
    });
    const level = result.levels[0] as OSegmentLevel<OSegment>;

    expect(
      level.items.map((item) =>
        item.labels.map((label) => [label.name, label.value]),
      ),
    ).toEqual([
      [['Default tier', '<P>']],
      [['Default tier', 'Hello']],
      [['Default tier', '<P>']],
      [['Default tier', '<P>']],
    ]);
  });

  it("uses the guidelines' break marker and leaves Speaker labels alone", () => {
    const annotJson = new OAnnotJSON('audio.wav', 'audio', 16000, []);
    annotJson.levels = [
      new OSegmentLevel('OCTRA_1', [
        new OSegment(1, 0, 16000, [
          new OLabel('Speaker', 'S1'),
          new OLabel('OCTRA_1', ''),
        ]),
      ]),
    ];

    const result = finalizeTranscriptionAnnotJson(annotJson, {
      defaultLevelName: 'Default tier',
      breakMarkerCode: '[pause]',
    });
    const level = result.levels[0] as OSegmentLevel<OSegment>;

    expect(
      level.items[0].labels.map((label) => [label.name, label.value]),
    ).toEqual([
      ['Speaker', 'S1'],
      ['Default tier', '[pause]'],
    ]);
  });

  it('marks every ASR-produced segment as non-verified', () => {
    const annotJson = new OAnnotJSON('audio.wav', 'audio', 16000, []);
    annotJson.levels = [
      new OSegmentLevel('OCTRA_1', [
        new OSegment(1, 0, 16000, [new OLabel('OCTRA_1', 'Hello')]),
        new OSegment(2, 16000, 16000, [new OLabel('OCTRA_1', 'World')]),
      ]),
    ];

    const result = finalizeTranscriptionAnnotJson(annotJson, {
      defaultLevelName: 'Default tier',
    });
    const level = result.levels[0] as OSegmentLevel<OSegment>;

    expect(level.items.map((item) => item.verified)).toEqual([false, false]);
  });

  it('keeps segments non-verified when diarization rebuilds them', () => {
    const annotJson = new OAnnotJSON('audio.wav', 'audio', 16000, []);
    annotJson.levels = [
      new OSegmentLevel('OCTRA_1', [
        new OSegment(1, 0, 16000, [new OLabel('OCTRA_1', 'Hello')]),
        new OSegment(2, 16000, 16000, [new OLabel('OCTRA_1', 'World')]),
      ]),
    ];

    const result = finalizeTranscriptionAnnotJson(annotJson, {
      defaultLevelName: 'Default tier',
      speakerTurns: [{ startS: 0, endS: 2, speakerId: 'SPEAKER_00' }],
    });
    const level = result.levels[0] as OSegmentLevel<OSegment>;

    expect(level.items.map((item) => item.verified)).toEqual([false, false]);
  });

  it('overrides verified segments: the SRT intermediate imports unmarked chunks as verified, but ASR output must still be non-verified', () => {
    const annotJson = new OAnnotJSON('audio.wav', 'audio', 16000, []);
    annotJson.levels = [
      new OSegmentLevel('OCTRA_1', [
        new OSegment(1, 0, 16000, [new OLabel('OCTRA_1', 'Hello')], true),
        new OSegment(2, 16000, 16000, [new OLabel('OCTRA_1', 'World')], true),
      ]),
    ];

    const result = finalizeTranscriptionAnnotJson(annotJson, {
      defaultLevelName: 'Default tier',
    });
    const level = result.levels[0] as OSegmentLevel<OSegment>;

    expect(level.items.map((item) => item.verified)).toEqual([false, false]);
  });

  it('turns gaps into unverified <P> units and absorbs gaps under 100 ms', () => {
    const annotJson = new OAnnotJSON('audio.wav', 'audio', 16000, []);
    const L = (t: string) => [new OLabel('OCTRA_1', t)];
    annotJson.levels = [
      new OSegmentLevel('OCTRA_1', [
        new OSegment(1, 0, 16000, L('')), // leading pause
        new OSegment(2, 16000, 16000, L('Hello')),
        new OSegment(3, 32000, 800, L('')), // 50 ms: absorbed
        new OSegment(4, 32800, 16000, L('World')),
        new OSegment(5, 48800, 16000, L('')), // trailing pause
      ]),
    ];

    const level = finalizeTranscriptionAnnotJson(annotJson, {
      defaultLevelName: 'Default tier',
    }).levels[0] as OSegmentLevel<OSegment>;

    expect(level.items.map((i) => i.labels[0].value)).toEqual([
      '<P>',
      'Hello',
      'World',
      '<P>',
    ]);
    expect(level.items[1].sampleDur).toBe(16800);
    expect(level.items.map((i) => i.verified)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(level.items.map((i) => i.id)).toEqual([1, 2, 3, 4]);
  });
});

describe('isPauseValue', () => {
  it('ignores surrounding spaces and rejects other text', () => {
    expect(isPauseValue('<P>')).toBe(true);
    expect(isPauseValue(' <P> ')).toBe(true);
    expect(isPauseValue('hello')).toBe(false);
    expect(isPauseValue(undefined)).toBe(false);
  });
});
