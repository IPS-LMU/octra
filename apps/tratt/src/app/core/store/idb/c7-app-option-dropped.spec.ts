import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { provideMockActions } from '@ngrx/effects/testing';
import { Action } from '@ngrx/store';
import { provideMockStore } from '@ngrx/store/testing';
import { SessionStorageService } from 'ngx-webstorage';
import { NEVER, ReplaySubject, delay, of } from 'rxjs';
import { AudioService } from '../../shared/service';
import { IDBService } from '../../shared/service/idb.service';
import { RoutingService } from '../../shared/service/routing.service';
import { LoginMode, RootState } from '../index';
import { ApplicationActions } from '../application/application.actions';
import { IDBEffects } from './idb-effects.service';

/**
 * C7 - `changeApplicationOption$` flattens with `exhaustMap`
 * (`idb-effects.service.ts:637` at `d5f7614fa`). exhaustMap ignores a trigger
 * that arrives while the previous inner write is still running: the second write
 * is not queued, not failed, not answered. `AppStorageService` fires its
 * `settingschange` event synchronously right after dispatching, so the UI has
 * already shown the new value - which then comes back old after a reload.
 *
 * The first test asserts the behaviour a serialising operator gives and is RED
 * at `d5f7614fa`, GREEN with `patches/C7-app-option-write-dropped.patch`.
 *
 * The second test is a CHARACTERISATION, not a demand: it pins what a stalled
 * write does, and it stays red under `concatMap` on purpose. Serialising the
 * queue does not help if the head of the queue never settles - that needs a
 * timeout or an error path, which is a design decision, not a one-word change.
 */
describe('C7 - app-option writes flattened with exhaustMap', () => {
  let effects: IDBEffects;
  let actions$: ReplaySubject<Action>;
  let saveOption: jest.Mock;
  let writes: string[];

  const initialState = {
    application: { mode: LoginMode.LOCAL, options: {} },
  } as unknown as RootState;

  const option = (name: string, value: boolean | number | string) =>
    ApplicationActions.changeApplicationOption.do({
      name: name as never,
      value,
    });

  beforeEach(() => {
    actions$ = new ReplaySubject<Action>(1);
    writes = [];
    saveOption = jest.fn((key: string) => {
      writes.push(key);
      return of(undefined).pipe(delay(50)); // like a Dexie put: a few ms
    });

    TestBed.configureTestingModule({
      providers: [
        IDBEffects,
        provideMockActions(() => actions$),
        provideMockStore({ initialState }),
        { provide: IDBService, useValue: { saveOption } },
        { provide: SessionStorageService, useValue: {} },
        { provide: RoutingService, useValue: {} },
        {
          provide: AudioService,
          useValue: { current: { resource: { info: { sampleRate: 16000 } } } },
        },
        {
          provide: TranslocoService,
          useValue: {
            translate: (k: string) => k,
            selectTranslate: () => ({ subscribe: () => ({ unsubscribe() {} }) }),
          },
        },
      ],
    });
    effects = TestBed.inject(IDBEffects);
  });

  it('writes both options when a second arrives inside the write latency', async () => {
    const emitted: Action[] = [];
    effects.changeApplicationOption$.subscribe((a) => emitted.push(a));

    actions$.next(option('followPlayCursor', false));
    await new Promise((r) => setTimeout(r, 5)); // first write still in flight
    actions$.next(option('highlightHoveredUnit', false));
    await new Promise((r) => setTimeout(r, 200));

    expect(writes).toEqual(['followPlayCursor', 'highlightHoveredUnit']);
    expect(emitted).toHaveLength(2); // and every trigger answered
  });

  it('CHARACTERISATION: one stalled write blocks the rest of the queue', async () => {
    saveOption.mockImplementation((key: string) => {
      writes.push(key);
      return NEVER;
    });
    effects.changeApplicationOption$.subscribe(() => {});

    actions$.next(option('showMagnifier', true));
    await new Promise((r) => setTimeout(r, 5));
    actions$.next(option('secondsPerLine', 2));
    await new Promise((r) => setTimeout(r, 50));

    // Today: only the first is even attempted. concatMap keeps this true; only a
    // timeout/error path on the inner write changes it.
    expect(writes).toEqual(['showMagnifier']);
  });
});
