import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  signal,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Store } from '@ngrx/store';
import { formatMinutesSeconds, getFileSize } from '@tratt/utilities';
import { AudioManager, normalizeMimeType } from '@tratt/web-media';
import { filter, firstValueFrom } from 'rxjs';
import {
  BundleReattachMismatchAnswer,
  BundleReattachMismatchModalComponent,
} from '../../modals/bundle-reattach-mismatch-modal/bundle-reattach-mismatch-modal.component';
import {
  ExportBundle,
  ExportFilesModalComponent,
} from '../../modals/export-files-modal/export-files-modal.component';
import { TrattModalService } from '../../modals/tratt-modal.service';
import { YesNoModalComponent } from '../../modals/yes-no-modal/yes-no-modal.component';
import { SessionFile } from '../../obj/SessionFile';
import { AudioService } from '../../shared/service/audio.service';
import { PendingEditsService } from '../../shared/service/pending-edits.service';
import { PipelineQueueService } from '../../shared/service/pipeline-queue.service';
import { VispWorkspaceService } from '../../shared/workspace/visp-workspace.service';
import { WorkspaceService } from '../../shared/workspace/workspace.service';
import { AuthenticationActions } from '../../store/authentication';
import { LoginMode, RootState } from '../../store/index';
import {
  selectAllBundleSummaries,
  selectLocalMode,
  TranscriptCoverage,
} from '../../store/login-mode/annotation/annotation.selectors';
import { LoginModeActions } from '../../store/login-mode/login-mode.actions';
import {
  fileFraction,
  isPreparing,
  runStatusOf,
} from '../../store/pipeline-queue';
import { selectAllRunStatuses } from '../../store/pipeline-queue/pipeline-queue.selectors';
import { selectLocalBundle } from './select-local-bundle';

/**
 * Lists the bundles created over the course of a session — the first-wave
 * bootstrap and every later wave of dropped files (see
 * `WorkbenchComponent.runFirstWave`/`runLaterWave`), plus this component's
 * own `completeReattach()` for re-supplying a restored bundle's audio — and
 * lets the user switch between them via `LoginModeActions.selectBundle`.
 *
 * Step 6 lifted the old "single-shot ingest" scope boundary: bundles are now
 * created continuously as files are dropped mid-session, not just once at
 * session start. This list reflects that live, growing set of bundles.
 *
 * Step 2.8, Task 5 adds one exception to that boundary: a bundle restored
 * from IndexedDB with no audio resident this session (`awaitingMedia`,
 * step 2.8 Task 4) renders a re-attach file input instead of a
 * click-to-select button, letting the user re-supply that bundle's audio
 * without starting a brand new session.
 */
@Component({
  selector: 'tratt-bundle-list',
  templateUrl: './bundle-list.component.html',
  styleUrls: ['./bundle-list.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, TranslocoPipe],
})
export class BundleListComponent {
  private bundleSummaries = this.store.selectSignal(selectAllBundleSummaries);
  private runStatuses = this.store.selectSignal(selectAllRunStatuses);

  // `selectAllBundleSummaries`'s `awaitingMedia` only reflects the store's
  // `audio.loaded` flag, which the reducer only ever sets for whichever
  // bundle happens to be currently selected (see AnnotationActions.loadAudio.success).
  // A bundle created via a live multi-file drop (step 2.7) has a REAL
  // resident AudioManager from the moment it's registered, even before it's
  // ever been selected — combine the selector with that live signal so
  // switching to an unselected-but-already-resident bundle doesn't show the
  // re-attach control.
  //
  // Step 3b adds one more merge: each row's pipeline run status (absent
  // entry ⇒ idle, via runStatusOf) so a row can show queued/running/done/
  // failed/interrupted and offer a retry.
  //
  // Final whole-branch review fix: filtered to exclude the nameless
  // DEFAULT_BUNDLE_ID sentinel the reducer re-seeds once every bundle has
  // been removed (`b.name !== undefined` — same predicate
  // WorkbenchComponent.hasAnyBundles() already uses for its own visibility
  // gate). Without this, removing every bundle left one phantom row here
  // with an empty name.
  bundles = computed(() => {
    const runs = this.runStatuses();
    return this.bundleSummaries()
      .filter((b) => b.name !== undefined)
      .map((b) => ({
        ...b,
        awaitingMedia:
          b.awaitingMedia && !this.audioService.canRestore(b.bundleId),
        run: runStatusOf(runs, b.bundleId),
      }));
  });

  /**
   * The audio column is there only while a row needs its audio attached
   * (offline, after a reload). Attached audio needs no mark: every row had
   * the same speaker, which read as meaning something. VISP fetches the
   * audio itself, so the column never shows there.
   */
  readonly showAudioColumn = computed(() =>
    this.bundles().some((b) => b.awaitingMedia),
  );

  private _selected = signal<Set<string>>(new Set());

  /**
   * Checked rows that still exist, in list order. The workbench's Transcribe
   * button acts on these when there are any.
   */
  readonly selectedIds = computed(() =>
    this.bundles()
      .map((b) => b.bundleId)
      .filter((id) => this._selected().has(id)),
  );

  /** Checked rows that still exist (Remove is offered only above 0). */
  selectedCount = computed(() => this.selectedIds().length);

  readonly workspaceService = inject(WorkspaceService);
  readonly visp = inject(VispWorkspaceService);
  readonly isVisp = this.workspaceService.isVisp;

  /**
   * The audio's technical details for a row's tooltip: duration, sample rate,
   * channels and size. Only known once the audio has been decoded in this
   * session (offline: attached; VISP: loaded from the server).
   */
  audioDetails(bundleId: string, awaitingMedia: boolean): string {
    const t = (key: string) => this.transloco.translate(key);
    const info = this.audioService.getMediaInfo(bundleId);
    if (!info) {
      return t(
        awaitingMedia
          ? 'workbench.bundle_list.audio_details_not_attached'
          : 'workbench.bundle_list.audio_details_pending',
      );
    }
    const size = getFileSize(info.size);
    // getFileSize() keeps three decimals ("128.044 KB"); one is plenty here.
    const sizeText = `${+Number(size.size).toFixed(1)} ${size.label}`;
    const khz = +(info.sampleRate / 1000).toFixed(1);
    const channels =
      info.channels === 1
        ? t('workbench.editor_header.mono')
        : t('workbench.editor_header.stereo');
    return `${formatMinutesSeconds(info.duration.seconds)} · ${khz} kHz ${channels} · ${sizeText}`;
  }

  /** Per-row VISP state, keyed by bundleId. */
  vispInfo(bundleId: string) {
    return this.visp.bundles()[bundleId];
  }

  onVispSave(bundleId: string): void {
    void this.visp.saveBundle(bundleId);
  }

  /**
   * Whether the user marked a row done. Only the user decides this, never a
   * transcription run: in VISP it is the bundle list's `finishedEditing`
   * (what the project owner sees), offline the bundle's own mark (what
   * "Delete done" removes).
   */
  isDone(bundle: { bundleId: string; markedDone: boolean }): boolean {
    return this.isVisp()
      ? this.vispInfo(bundle.bundleId)?.ref.finishedEditing === true
      : bundle.markedDone;
  }

  /**
   * Every row toggles done from its ring. In VISP not a bundle VISP no
   * longer assigns or that is in conflict (its row asks the user to resolve
   * that first).
   */
  canToggleDone(bundleId: string): boolean {
    if (!this.isVisp()) return true;
    const v = this.vispInfo(bundleId);
    return !!v && !v.unassigned && v.error?.kind !== 'stale';
  }

  /**
   * In VISP the mark is saved with the transcript, so not for a bundle never
   * opened (it has none yet) nor while a save is under way.
   */
  canToggleDoneNow(bundleId: string): boolean {
    if (!this.isVisp()) return true;
    const v = this.vispInfo(bundleId);
    return !!v?.opened && v.sync !== 'saving';
  }

  /**
   * VISP: saved with the transcript; an existing comment (set in Artic) is
   * kept. Offline: stored with the bundle in this browser.
   */
  onToggleDone(bundle: { bundleId: string; markedDone: boolean }): void {
    if (!this.isVisp()) {
      this.store.dispatch(
        LoginModeActions.setBundleDone({
          mode: LoginMode.LOCAL,
          bundleId: bundle.bundleId,
          done: !bundle.markedDone,
        }),
      );
      return;
    }
    const ref = this.vispInfo(bundle.bundleId)?.ref;
    if (!ref) return;
    void this.visp.saveBundle(bundle.bundleId, {
      finishedEditing: ref.finishedEditing !== true,
    });
  }

  /** The ring's tooltip and accessible name: what it shows, in words. */
  coverageText(
    coverage: TranscriptCoverage | undefined,
    done: boolean,
  ): string {
    const t = (key: string, params?: Record<string, unknown>) =>
      this.transloco.translate('workbench.bundle_list.coverage.' + key, params);
    const parts = [
      coverage && coverage.notated > 0
        ? t('partial', {
            notated: coverage.notated,
            segments: coverage.segments,
            percent: this.coveragePercent(coverage),
          })
        : t('none'),
    ];
    if (done) {
      parts.push(t('done'));
    }
    return parts.join(' · ');
  }

  /** Whole percent, but never 0 with text nor 100 with a gap left. */
  coveragePercent(coverage: TranscriptCoverage | undefined): number {
    if (!coverage || coverage.notated === 0) return 0;
    const pct = Math.round(coverage.fraction * 100);
    return coverage.fraction < 1 ? Math.min(99, Math.max(1, pct)) : 100;
  }

  /** The bundle changed in VISP meanwhile: keep the user's or VISP's version. */
  onVispResolve(bundleId: string, choice: 'mine' | 'theirs'): void {
    void this.visp.resolveStale(bundleId, choice);
  }

  onVispRemoveUnassigned(bundleId: string): void {
    void this.visp.removeUnassigned(bundleId);
  }

  isSelected(bundleId: string): boolean {
    return this._selected().has(bundleId);
  }

  allSelected = computed(
    () =>
      this.bundles().length > 0 &&
      this.bundles().every((b) => this._selected().has(b.bundleId)),
  );

  toggleSelected(bundleId: string): void {
    const next = new Set(this._selected());
    if (next.has(bundleId)) {
      next.delete(bundleId);
    } else {
      next.add(bundleId);
    }
    this._selected.set(next);
  }

  toggleSelectAll(): void {
    this._selected.set(
      this.allSelected()
        ? new Set()
        : new Set(this.bundles().map((b) => b.bundleId)),
    );
  }

  clearSelection(): void {
    this._selected.set(new Set());
  }

  private transloco = inject(TranslocoService);
  private host: ElementRef<HTMLElement> = inject(ElementRef);

  /**
   * Removing a bundle deletes its transcript (and edits) for good, so both
   * bulk-removal actions ask first. A dismissed dialog counts as "no".
   */
  private async confirmRemoval(count: number): Promise<boolean> {
    try {
      const answer = await this.modService.openModal(
        YesNoModalComponent,
        YesNoModalComponent.options,
        {
          message: this.transloco.translate(
            'workbench.bundle_list.confirm_remove',
            { count },
          ),
        },
      );
      return answer === 'yes';
    } catch {
      return false;
    }
  }

  async onRemoveSelected(): Promise<void> {
    const ids = [...this._selected()];
    if (ids.length === 0) {
      return;
    }
    if (!(await this.confirmRemoval(ids.length))) {
      return;
    }
    this.removeBundles(ids);
    this._selected.set(new Set());
  }

  /**
   * The one removal path: commit the mounted editor's pending typing while
   * the selection still points at its bundle, stop a run that belongs to a
   * removed bundle, drop the bundles from the store (IDB rows follow via
   * `IDBEffects.removeBundles$`), then release their audio — resident PCM
   * and the retained source File would otherwise stay in memory for the rest
   * of the session.
   */
  private removeBundles(ids: string[]): void {
    this.pendingEdits.flush();
    this.pipelineQueueService.cancelIfActive(ids);
    this.store.dispatch(
      LoginModeActions.removeBundles({ mode: LoginMode.LOCAL, bundleIds: ids }),
    );
    for (const id of ids) {
      this.audioService.forget(id);
    }
  }

  /** A running row's bar: the run button's rule, per file. */
  protected readonly fileFraction = fileFraction;
  protected readonly isPreparing = isPreparing;

  progressPercent(progress: number): number {
    return Math.round(Math.min(1, Math.max(0, progress)) * 100);
  }

  /** Stops the bundle that is currently being transcribed. */
  onCancelRun(): void {
    this.pipelineQueueService.cancelActive();
  }

  async onClearFinished(): Promise<void> {
    const ids = this.bundles()
      .filter((b) => b.markedDone)
      .map((b) => b.bundleId);
    if (ids.length === 0) {
      return;
    }
    if (!(await this.confirmRemoval(ids.length))) {
      return;
    }
    this.removeBundles(ids);
    // Final whole-branch review fix: unlike onRemoveSelected(), this used to
    // leave `_selected` holding ids that no longer exist — a stale id could
    // then leak into onExportCatalogue()'s "no selection = all" fallback
    // logic, silently exporting a dead bundle. Surgically drop just the
    // ids that were actually removed here (rather than clearing the whole
    // selection like onRemoveSelected() does) so a bundle the user still
    // has genuinely checked stays checked.
    const removed = new Set(ids);
    const next = new Set(this._selected());
    for (const id of removed) {
      next.delete(id);
    }
    this._selected.set(next);
  }

  /**
   * Roving tabindex over each row's primary focusable control (the
   * click-to-select button, or the reattach file input for an
   * `awaitingMedia` row) — `.bundle-list__item-primary` in the template.
   * Arrow-key traversal is a pure focus move, deliberately never a
   * `selectBundle` dispatch: `selectBundle` triggers real work
   * (`AudioService.ensureResident()`/decode) per bundle, so auto-selecting
   * on every row arrowed past would be wasteful and surprising. Enter/Space
   * on the focused button already selects it via native button semantics —
   * no extra code needed for that half.
   *
   * Tracked by `bundleId`, not array position: `bundles()` is a positionally
   * unstable array (removing an earlier row shifts every later row's
   * index), so a raw index would silently drift onto the wrong bundle after
   * a removal. `null` is the "uninitialized" sentinel — until the user has
   * actually moved focus into the list (by any means, not just arrow keys;
   * see `onRowFocus()`), the roving tabindex tracks whichever row is
   * currently selected, so Tabbing into the list lands on the right row
   * first.
   */
  private focusedBundleId = signal<string | null>(null);

  private effectiveFocusedIndex = computed(() => {
    const rows = this.bundles();
    const id = this.focusedBundleId();
    const idx = id === null ? -1 : rows.findIndex((b) => b.bundleId === id);
    if (idx >= 0) {
      return idx;
    }
    const selectedIdx = rows.findIndex((b) => b.selected);
    return selectedIdx >= 0 ? selectedIdx : 0;
  });

  rowTabIndex(index: number): number {
    return this.effectiveFocusedIndex() === index ? 0 : -1;
  }

  /**
   * Keeps the roving tabindex in sync with real DOM focus regardless of how
   * it got there — a mouse click on a different row, or Tab/Shift+Tab —
   * not just arrow-key moves. Bound to each `.bundle-list__item-primary`
   * element's native `(focus)` event (not delegated via bubbling: `focus`
   * itself doesn't bubble, only `focusin` does, and a direct per-element
   * binding is simpler than a `focusin` delegate here).
   */
  onRowFocus(bundleId: string): void {
    this.focusedBundleId.set(bundleId);
  }

  onListKeydown(event: KeyboardEvent): void {
    // Only react to a key that actually originated from a row's primary
    // control — the checkbox and retry button are legitimately reachable
    // via normal Tab order, and an arrow key pressed there must not hijack
    // focus away to a different row.
    if (
      !(event.target as HTMLElement).classList.contains(
        'bundle-list__item-primary',
      )
    ) {
      return;
    }
    const rows = this.bundles();
    const count = rows.length;
    if (count === 0) {
      return;
    }
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = Math.min(this.effectiveFocusedIndex() + 1, count - 1);
        break;
      case 'ArrowUp':
        next = Math.max(this.effectiveFocusedIndex() - 1, 0);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.focusedBundleId.set(rows[next].bundleId);
    const targets = (event.currentTarget as HTMLElement).querySelectorAll(
      '.bundle-list__item-primary',
    );
    (targets[next] as HTMLElement | undefined)?.focus();
  }

  /**
   * The one export dialog: the open recording bundle, the ticked ones or all
   * of them, chosen there. Audio goes in only where it is attached, and a
   * bundle without a transcript is left out.
   */
  onExport(): void {
    // Export what is on screen, including typing still in the debounce.
    this.pendingEdits.flush();
    const entities = this.localMode().bundles.entities;
    const bundles: ExportBundle[] = this.bundles().map((b) => ({
      bundleId: b.bundleId,
      name: b.name ?? b.bundleId,
      // Attached, or (VISP) fetched from the server when exported.
      hasAudio: this.audioService.hasAudioFile(b.bundleId),
      hasTranscript: b.hasAnnotationContent,
      levels: (entities[b.bundleId]?.transcript?.levels ?? []).map((l) => ({
        name: l.name,
        segment: l.type === 'SEGMENT',
      })),
    }));
    this.modService.openModal(
      ExportFilesModalComponent,
      ExportFilesModalComponent.options,
      {
        bundles,
        // selectedIds() already drops ticks on rows that no longer exist.
        tickedIds: this.selectedIds(),
        openBundleId: this.localMode().selectedBundleId,
      },
    );
  }

  /**
   * Opens the file picker that attaches audio to a bundle waiting for it,
   * for the "Attach audio" buttons outside the list.
   */
  pickAudio(bundleId: string): void {
    this.host.nativeElement
      .querySelector<HTMLInputElement>(`[id="bundle-reattach-${bundleId}"]`)
      ?.click();
  }

  // Only consulted from onReattachFileSelected() (not template-bound) to look
  // up a bundle's persisted SessionFile for the fingerprint comparison —
  // selectAllBundleSummaries only exposes `name`, not the full SessionFile.
  private localMode = this.store.selectSignal(selectLocalMode);

  constructor(
    private store: Store<RootState>,
    private audioService: AudioService,
    private modService: TrattModalService,
    private pipelineQueueService: PipelineQueueService,
    private pendingEdits: PendingEditsService,
  ) {}

  /**
   * A click anywhere on a row selects its bundle, not only on the name. Clicks
   * on the row's own controls (checkbox, attach, save, status, stop, …) do
   * what those controls do; the name is a button and selects by itself. A
   * drag that selected text is not a click on the row.
   */
  onRowClick(bundleId: string, event: MouseEvent): void {
    const target = event.target as Element | null;
    if (
      target?.closest(
        'button, a, input, label, select, textarea, [role="button"]',
      )
    ) {
      return;
    }
    if (window.getSelection()?.toString()) {
      return;
    }
    this.selectBundle(bundleId);
  }

  selectBundle(bundleId: string): void {
    if (this.isVisp()) {
      // Leaving a bundle with unsaved changes saves it first.
      const current = this.localMode().selectedBundleId;
      if (current !== bundleId && this.visp.info(current)?.sync === 'unsaved') {
        void this.visp.saveBundle(current);
      }
      void this.visp.open(bundleId);
    }
    selectLocalBundle(
      this.store,
      this.pendingEdits,
      this.localMode().selectedBundleId,
      bundleId,
    );
  }

  /**
   * Per-row retry for a failed or interrupted bundle. Goes through
   * `PipelineQueueService.retry()`, which deliberately bypasses the
   * eligibility filter `enqueue()` applies — retry is an explicit user
   * action on one specific row.
   */
  onRetry(bundleId: string): void {
    this.pipelineQueueService.retry(bundleId);
  }

  async onReattachFileSelected(bundleId: string, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Reset so picking the exact same file again still fires a 'change'.
    input.value = '';
    if (!file) {
      return;
    }

    // Same "wait for progress === 1 && audioManager truthy" completion
    // pattern as AudioService.ensureResident() / TrattDropzoneService.
    const buffer = await file.arrayBuffer();
    const result = await firstValueFrom(
      AudioManager.create(file.name, file.type, buffer).pipe(
        filter((r) => r.progress === 1 && !!r.audioManager),
      ),
    );
    const manager = result.audioManager!;

    const sessionFile =
      this.localMode().bundles.entities[bundleId]?.sessionFile;
    if (this.fingerprintMatches(sessionFile, file)) {
      this.completeReattach(bundleId, manager, file);
      return;
    }

    // Any path out of this block that doesn't call completeReattach() — the
    // explicit "cancel" answer, or the modal promise rejecting (e.g. a
    // backdrop dismissal) — must still release the AudioManager created
    // above; otherwise it leaks as an un-registered resident.
    let completed = false;
    try {
      const answer = await this.modService.openModal<
        typeof BundleReattachMismatchModalComponent,
        BundleReattachMismatchAnswer
      >(
        BundleReattachMismatchModalComponent,
        BundleReattachMismatchModalComponent.options,
        {
          expectedName: sessionFile?.name,
          expectedSize: sessionFile?.size,
          actualName: file.name,
          actualSize: file.size,
          expectedModified: sessionFile?.timestamp,
          actualModified: new Date(file.lastModified),
        },
      );

      if (answer === BundleReattachMismatchAnswer.USE_ANYWAY) {
        this.completeReattach(bundleId, manager, file);
        completed = true;
      }
    } catch {
      // Dismissed by clicking outside the dialog: same as "Abort". (Left
      // uncaught, the rejection surfaced as a bare "ERROR 0" in the console.)
    } finally {
      if (!completed) {
        manager.destroy();
      }
    }
  }

  /**
   * name+size+type must always match. `timestamp`/`lastModified` only
   * contributes to the decision when both sides actually have a value —
   * bundles persisted before step 2.8 Task 1's SessionFile.timestamp
   * round-trip fix have no timestamp, and that alone must not force a
   * mismatch.
   */
  private fingerprintMatches(
    sessionFile: SessionFile | undefined,
    file: File,
  ): boolean {
    if (!sessionFile) {
      return false;
    }
    if (
      sessionFile.name !== file.name ||
      sessionFile.size !== file.size ||
      sessionFile.type !== normalizeMimeType(file.type)
    ) {
      return false;
    }
    const expected = sessionFile.timestamp?.getTime();
    if (expected !== undefined && file.lastModified !== undefined) {
      return expected === file.lastModified;
    }
    return true;
  }

  /**
   * Completes the "this bundle now has real audio" transition. Mirrors the
   * fresh-drop-session and reload-file flows (register the AudioManager,
   * then dispatch the mode's login/task-info chain) rather than the
   * annotation-load.effects.ts LOCAL branch's dead-end fail path — see
   * task-5-report.md's step-1 findings: `selectBundle` alone never re-enters
   * that chain, so the login chain (the same one
   * `authentication.effects.ts`'s `onLoginLocal$` dispatches for a fresh
   * LOCAL login) is what's needed to make `afterInitApplication$` dispatch
   * `prepareTaskDataForAnnotation.do`, which eventually reaches
   * `onAudioLoad$`'s already-working `this.audio.current !== undefined`
   * branch (since we just registered a manager for this bundle) and sets
   * `loading.status = FINISHED` — the flag `WorkbenchComponent.sessionReady`
   * is actually derived from.
   *
   * Dispatches `AuthenticationActions.loginLocal.success` — not
   * `LoginModeActions.loadProjectAndTaskInformation.do` directly, as an
   * earlier version of this method did — because on a re-attach that is the
   * FIRST action of a fresh page load (no `startSession()` call this
   * session yet, e.g. reattaching straight into a bundle restored from
   * IndexedDB at boot), `state.application.mode` is still `undefined`:
   * nothing else this session ever sets it. `afterInitApplication$` checks
   * `!state.application.mode` BEFORE it ever reaches the "effectively
   * logged in" audio-resident bypass (step 2.8's fix for the *mid-session*
   * reattach case, which only helps once `mode` is already LOCAL from an
   * earlier login this session) and unconditionally redirects away —
   * silently, with no console error, leaving `sessionReady` false forever.
   * `loginLocal.success`'s reducer case is what actually sets
   * `application.mode = LOCAL` (and `loggedIn = true`, covering the
   * mid-session case too), and `authentication.effects.ts`'s `loginSuccess$`
   * already dispatches the same `loadProjectAndTaskInformation.do` this
   * method used to dispatch by hand — so this reuses that existing,
   * already-proven chain instead of re-deriving part of it here.
   */
  private completeReattach(
    bundleId: string,
    manager: AudioManager,
    file: File,
  ): void {
    this.pendingEdits.flush();
    this.audioService.registerAudioManager(bundleId, manager, file);
    this.store.dispatch(
      LoginModeActions.selectBundle({ mode: LoginMode.LOCAL, bundleId }),
    );
    const sessionFile = this.localMode().bundles.entities[bundleId]
      ?.sessionFile as SessionFile;
    this.store.dispatch(
      AuthenticationActions.loginLocal.success({
        mode: LoginMode.LOCAL,
        files: [file],
        sessionFile,
        removeData: false,
        audioAlreadyLoaded: true,
      }),
    );
  }
}
