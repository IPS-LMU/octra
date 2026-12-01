/**
 * Regression test for the un-persisted transcript mutations (review item P2-1).
 *
 * Every reducer mutation that replaces `state.transcript` must be answered by a
 * write of the annotation row, or the change lives only in memory: it survives
 * no reload. For addTranslatedLevel, applyTranslationToLinkedLevel and
 * detachLinkedLevel that is worse than a lost reload: they are also missing from
 * ngrx-wieder's allowedActionTypes (login-mode.reducer.ts:374-383), so a later
 * Ctrl+Z writes an OLDER state over the DB row. combinePhrases.success IS listed
 * there, so for it the loss is the reload only.
 *
 * Each test drives the REAL AnnotationStateReducers and the REAL
 * IDBEffects.saveAnnotation / savemodeOptions$ — nothing here asserts what the
 * code does today, only what the user needs to happen.
 */
import { describe, expect, it } from '@jest/globals';
import { Action, createReducer } from '@ngrx/store';
import {
  OLabel,
  TrattAnnotation,
  TrattAnnotationSegment,
  TrattAnnotationSegmentLevel,
} from '@tratt/annotation';
import { SampleUnit } from '@tratt/media';
import { BehaviorSubject, firstValueFrom, of, ReplaySubject } from 'rxjs';
import { LoginMode, RootState } from '../index';
import { AnnotationState } from '../login-mode/annotation';
import { AnnotationActions } from '../login-mode/annotation/annotation.actions';
import {
  AnnotationStateReducers,
  initialState,
} from '../login-mode/annotation/annotation.reducer';
import { IDBEffects } from './idb-effects.service';
import { IDBActions } from './idb.actions';

const SAMPLE_RATE = 48000;
const DURATION = new SampleUnit(144000, SAMPLE_RATE);

function buildTranscript(
  firstText = 'hello',
): TrattAnnotation<TrattAnnotationSegment> {
  const transcript = new TrattAnnotation<TrattAnnotationSegment>();
  const source = new TrattAnnotationSegmentLevel<TrattAnnotationSegment>(
    transcript.idCounters.level++,
    'OCTRA_1',
    [
      new TrattAnnotationSegment(
        transcript.idCounters.item++,
        new SampleUnit(48000, SAMPLE_RATE),
        [new OLabel('OCTRA_1', firstText), new OLabel('Speaker', 'Speaker 1')],
      ) as any,
      new TrattAnnotationSegment(
        transcript.idCounters.item++,
        new SampleUnit(96000, SAMPLE_RATE),
        [new OLabel('OCTRA_1', 'world'), new OLabel('Speaker', 'Speaker 2')],
      ) as any,
    ],
  );
  transcript.addLevel(source as any);
  const linked = new TrattAnnotationSegmentLevel<TrattAnnotationSegment>(
    transcript.idCounters.level++,
    'German',
    [
      new TrattAnnotationSegment(
        transcript.idCounters.item++,
        new SampleUnit(48000, SAMPLE_RATE),
        [new OLabel('German', ''), new OLabel('Speaker', 'Speaker 1')],
      ) as any,
      new TrattAnnotationSegment(
        transcript.idCounters.item++,
        new SampleUnit(96000, SAMPLE_RATE),
        [new OLabel('German', 'manuell'), new OLabel('Speaker', 'Speaker 2')],
      ) as any,
    ],
    source.id,
    'translation',
  );
  transcript.addLevel(linked as any);
  return transcript;
}

const snapshot = (t: TrattAnnotation<TrattAnnotationSegment>) =>
  JSON.stringify(t.serialize('a.wav', SAMPLE_RATE, DURATION));

/** Run one action through the real reducer and the real IDB effects. */
async function dispatch(action: Action, state: AnnotationState) {
  const annotationWrites: unknown[][] = [];
  const modeOptionWrites: unknown[][] = [];
  const actions$ = new ReplaySubject<Action>(1);
  const idbService = {
    saveAnnotation: (...args: unknown[]) => {
      annotationWrites.push(args);
      return of(undefined);
    },
    saveModeOptions: (...args: unknown[]) => {
      modeOptionWrites.push(args);
      return of(undefined);
    },
  };
  const effects = new IDBEffects(
    actions$ as any,
    idbService as any,
    {} as any,
    {} as any,
    new BehaviorSubject({
      onlineMode: state,
      authentication: {},
      pipelineQueue: { runs: {} },
    } as unknown as RootState) as any,
    {
      current: {
        resource: { info: { sampleRate: SAMPLE_RATE, duration: DURATION } },
      },
    } as any,
    { translate: (k: string) => k } as any,
  );
  actions$.next(action);
  // save-annotation-answers.spec.ts:26-32 idiom, no sleep: both effects answer
  // synchronously off the ReplaySubject, so the first value settles immediately
  // and the timeout only reports an action nothing answered.
  const answered = await Promise.race<string>([
    firstValueFrom(effects.saveAnnotation as any).then(
      (a: any) => a.type as string,
    ),
    firstValueFrom(effects.savemodeOptions$ as any).then(
      () => 'mode-options answered',
    ),
    new Promise<string>((r) => setTimeout(() => r('never answered'), 400)),
  ]);
  return { annotationWrites, modeOptionWrites, answered };
}

describe('P2-1: transcript mutations must persist the annotation row', () => {
  const reducer = createReducer(
    initialState,
    ...new AnnotationStateReducers(LoginMode.ONLINE).create(),
  );
  const source = () => ({ ...initialState, transcript: buildTranscript() });

  it('combinePhrases.success writes the merged transcript', async () => {
    const state = source();
    const merged = buildTranscript('hello world'); // what combinePhrases$ produces
    const action = AnnotationActions.combinePhrases.success({
      mode: LoginMode.ONLINE,
      transcript: merged,
    });
    const next = reducer(state, action);
    expect(next.transcript).not.toBe(state.transcript);
    expect(snapshot(next.transcript)).not.toBe(snapshot(state.transcript));

    const { annotationWrites, answered } = await dispatch(action, next);
    expect(answered).toBe(IDBActions.saveAnnotation.success.type);
    expect(annotationWrites.length).toBe(1);
    expect(
      (annotationWrites[0][1] as any).levels[0].items[0].labels[0].value,
    ).toBe('hello world');
  });

  it('addTranslatedLevel.do writes the new translation tier', async () => {
    const state = source();
    const action = AnnotationActions.addTranslatedLevel.do({
      sourceLevelId: state.transcript.levels[0].id,
      targetLanguageLabel: 'Swedish',
      mode: LoginMode.ONLINE,
    });
    const next = reducer(state, action);
    expect(next.transcript.levels.length).toBe(3);

    const { annotationWrites, answered } = await dispatch(action, next);
    expect(answered).toBe(IDBActions.saveAnnotation.success.type);
    expect(annotationWrites.length).toBe(1);
    expect(
      (annotationWrites[0][1] as any).levels.map((l: any) => l.name),
    ).toContain('Swedish');
  });

  it('applyTranslationToLinkedLevel.do writes the filled translation', async () => {
    const state = source();
    const linkedId = state.transcript.levels[1].id;
    const action = AnnotationActions.applyTranslationToLinkedLevel.do({
      linkedLevelId: linkedId,
      translated: [
        { id: 0, text: 'hallo' },
        { id: 1, text: 'welt' },
      ],
      mode: LoginMode.ONLINE,
    });
    const next = reducer(state, action);
    expect(snapshot(next.transcript)).not.toBe(snapshot(state.transcript));

    const { annotationWrites, answered } = await dispatch(action, next);
    expect(answered).toBe(IDBActions.saveAnnotation.success.type);
    expect(annotationWrites.length).toBe(1);
    const written = (annotationWrites[0][1] as any).levels.find(
      (l: any) => l.name === 'German',
    );
    expect(written.items[0].labels[0].value).toBe('hallo');
    expect(written.items[1].labels[0].value).toBe('manuell'); // manual edit kept
  });

  it('detachLinkedLevel.do writes the unlinked tier', async () => {
    const state = source();
    const linkedId = state.transcript.levels[1].id;
    const action = AnnotationActions.detachLinkedLevel.do({
      id: linkedId,
      mode: LoginMode.ONLINE,
    });
    const next = reducer(state, action);
    expect(snapshot(next.transcript)).not.toBe(snapshot(state.transcript));

    const { annotationWrites, answered } = await dispatch(action, next);
    expect(answered).toBe(IDBActions.saveAnnotation.success.type);
    expect(annotationWrites.length).toBe(1);
    const written = (annotationWrites[0][1] as any).levels.find(
      (l: any) => l.name === 'German',
    );
    expect(written.linkedToLevelName).toBeUndefined();
  });

  /**
   * setLevelIndex.do is NOT this bug. Its reducer calls changeLevelIndex(),
   * which only sets `_selectedLevelIndex` (libs/annotation/src/lib/annotation.ts:123)
   * and OAnnotJSON has no field for it, so the annotation row it would write is
   * byte-identical. The tier selection's durable home is the mode-options row,
   * which savemodeOptions$ already writes for this action (buildModeOptions'
   * `currentLevel`). Assert THAT, because adding the annotation trigger instead
   * would cost a full-transcript write on every tier tab click for no new data.
   */
  it('setLevelIndex.do persists the tier selection in the mode-options row', async () => {
    const state = source();
    const action = AnnotationActions.setLevelIndex.do({
      currentLevelIndex: 1,
      mode: LoginMode.ONLINE,
    });
    const next = reducer(state, action);
    expect(next.transcript.selectedLevelIndex).toBe(1);
    expect(snapshot(next.transcript)).toBe(snapshot(state.transcript)); // nothing new for the annotation row

    const { modeOptionWrites, answered } = await dispatch(action, next);
    expect(answered).toBe('mode-options answered');
    expect(modeOptionWrites.length).toBe(1);
    expect((modeOptionWrites[0][1] as any).currentLevel).toBe(1);
  });
});
