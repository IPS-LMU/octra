import { NgClass, NgStyle } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  QueryList,
  SecurityContext,
  SimpleChanges,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { TranslocoPipe } from '@jsverse/transloco';
import { sum } from '@octra/api-types';
import {
  TrattAnnotationAnyLevel,
  TrattAnnotationSegment,
  TrattAnnotationSegmentLevel,
} from '@tratt/annotation';
import { AudioSelection, PlayBackStatus, SampleUnit } from '@tratt/media';
import { TrattUtilitiesModule } from '@tratt/ngx-utilities';
import { isFunction, SubscriptionManager } from '@tratt/utilities';
import { AudioChunk } from '@tratt/web-media';
import { interval, Subscription, timer } from 'rxjs';
import {
  AudioService,
  SettingsService,
  UserInteractionsService,
} from '../../shared/service';
import { AppStorageService } from '../../shared/service/appstorage.service';
import { AnnotationStoreService } from '../../store/login-mode/annotation/annotation.store.service';
import { TranscrEditorComponent, TranscrEditorConfig } from '../transcr-editor';
import { TranscrEditorComponent as TranscrEditorComponent_1 } from '../transcr-editor/transcr-editor.component';
import { ValidationPopoverComponent } from '../transcr-editor/validation-popover/validation-popover.component';
import { BoundaryPopoverComponent } from './boundary-popover/boundary-popover.component';
import { formatTime, moveBoundary } from './boundary-time';

@Component({
  selector: 'tratt-transcr-overview',
  templateUrl: './transcr-overview.component.html',
  styleUrls: ['./transcr-overview.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgClass,
    NgStyle,
    TranscrEditorComponent_1,
    ValidationPopoverComponent,
    BoundaryPopoverComponent,
    TrattUtilitiesModule,
    TranslocoPipe,
  ],
})
export class TranscrOverviewComponent implements OnInit, OnDestroy, OnChanges {
  get textEditor(): {
    selectedSegment: number;
    state: string;
    audioChunk?: AudioChunk;
  } {
    return this._textEditor;
  }

  editorConfig: TranscrEditorConfig = new TranscrEditorConfig({
    btnPopover: false,
  });

  @ViewChild('transcrEditor', { static: false })
  transcrEditor?: TranscrEditorComponent;

  public selectedError: any = '';
  public shownSegments: {
    start: number;
    end: number;
    transcription: {
      html: string;
      text: string;
    };
    validationMessages: string[];
    speakerId: string;
    verified: boolean;
  }[] = [];
  public transcript = '';

  @Input() currentLevel?: TrattAnnotationAnyLevel<TrattAnnotationSegment>;
  _internLevel?: TrattAnnotationAnyLevel<TrattAnnotationSegment>;

  get hasSpeakerIds(): boolean {
    if (!this._internLevel || this._internLevel.type !== 'SEGMENT')
      return false;
    const level = this
      ._internLevel as TrattAnnotationSegmentLevel<TrattAnnotationSegment>;
    return level.items.some(
      (seg) =>
        !!(seg as TrattAnnotationSegment).labels.find(
          (l) => l.name === 'Speaker',
        )?.value,
    );
  }

  @Input() public showTranscriptionTable = true;
  public showLoading = true;

  @Output() segmentclicked: EventEmitter<number> = new EventEmitter<number>();
  /** The row shown on the footer timeline; -1 for none. */
  selectedRow = -1;
  @Output() selectedRowChange = new EventEmitter<number>();
  @ViewChildren('row') rows?: QueryList<ElementRef<HTMLTableRowElement>>;

  private subscrmanager: SubscriptionManager<Subscription>;

  public playAllState: {
    state: 'started' | 'stopped';
    icon: 'fa-solid fa-play' | 'fa-solid fa-stop';
    currentSegment: number;
  } = {
    state: 'stopped',
    icon: 'fa-solid fa-play',
    currentSegment: -1,
  };

  /** Moves the play-all highlight along with the play position. */
  private playAllFollower?: Subscription;
  /** Bumped when a play-all run ends, so a late callback of an older run is ignored. */
  private playAllRun = 0;

  public playStateSegments: {
    state: 'started' | 'stopped';
    icon: 'fa-solid fa-play' | 'fa-solid fa-stop';
  }[] = [];

  public popovers = {
    validation: {
      location: {
        x: 0,
        y: 0,
      },
      visible: false,
      currentGuideline: {
        description: '',
        title: '',
      },
      mouse: {
        enter: false,
      },
    },
  };

  private _textEditor: {
    state: string;
    selectedSegment: number;
    audioChunk?: AudioChunk;
  } = {
    state: 'inactive',
    selectedSegment: -1,
    audioChunk: undefined,
  };

  private _leavePending = false;

  public get numberOfSegments(): number {
    if (this.currentLevel && this.currentLevel.type === 'SEGMENT') {
      return this.currentLevel.items ? this.currentLevel.items.length : 0;
    }
    return -1;
  }

  public get transcrSegments(): number {
    return this.currentLevel?.items
      ? this.annotationStoreService.statistics()?.transcribed
      : 0;
  }

  public get pauseSegments(): number {
    return this.currentLevel?.items
      ? this.annotationStoreService.statistics()?.pause
      : 0;
  }

  public get emptySegments(): number {
    return this.currentLevel?.items
      ? this.annotationStoreService.statistics()?.empty
      : 0;
  }

  /**
   * Draft (not yet verified) units: ASR text and ASR-detected pauses.
   * `pause` counts units holding only the break marker.
   */
  public get drafts(): { text: number; pause: number } {
    const code = this.annotationStoreService.breakMarker?.code ?? '<P>';
    const result = { text: 0, pause: 0 };
    for (const seg of this.shownSegments) {
      const text = seg.transcription.text.trim();
      if (seg.verified || text === '') continue;
      if (text === code) result.pause++;
      else result.text++;
    }
    return result;
  }

  public get foundErrors(): number {
    return sum(this.validationErrors.map((a) => a.errors));
  }

  validationErrors: {
    id: number;
    level: string;
    errors: number;
  }[] = [];

  public get validationFound() {
    if (this.appStorage.useMode === 'local') return false;
    return (
      typeof validateAnnotation !== 'undefined' &&
      isFunction(validateAnnotation) &&
      typeof tidyUpAnnotation !== 'undefined' &&
      isFunction(tidyUpAnnotation)
    );
  }

  constructor(
    public annotationStoreService: AnnotationStoreService,
    public audio: AudioService,
    public sanitizer: DomSanitizer,
    private cd: ChangeDetectorRef,
    protected appStorage: AppStorageService,
    protected settingsService: SettingsService,
    private uiService: UserInteractionsService,
  ) {
    this.subscrmanager = new SubscriptionManager();
  }

  ngOnDestroy() {
    clearTimeout(this.popoverTimer);
    this.subscrmanager.destroy();
    this.playAllFollower?.unsubscribe();
    this.playAllState.state = 'stopped';
    this.audio.current?.stopPlayback().catch((err) => {
      console.error(err);
    });
  }

  ngOnInit() {
    this.subscrmanager.add(
      this.audio.current?.statechange.subscribe({
        next: (state) => {
          // make sure that events from playonhover are not logged
          if (
            state !== PlayBackStatus.PLAYING &&
            state !== PlayBackStatus.INITIALIZED &&
            state !== PlayBackStatus.PREPARE
          ) {
            this.uiService.addElementFromEvent(
              'audio',
              { value: state.toLowerCase() },
              Date.now(),
              this.audio.current!.playPosition,
              undefined,
              undefined,
              undefined,
              'overview',
            );
          }
        },
        error: (error) => {
          console.error(error);
        },
      }),
    );

    this.updateView();
  }

  sanitizeHTML(str: string): SafeHtml {
    // Sanitize first to strip dangerous tags/attributes, then trust the clean result.
    const clean = this.sanitizer.sanitize(SecurityContext.HTML, str) ?? '';
    return this.sanitizer.bypassSecurityTrustHtml(clean);
  }

  async onMouseOver(
    $event: Event,
    rowNumber: number,
    row: HTMLDivElement,
    validationPopover: ValidationPopoverComponent,
  ) {
    if (validationPopover) {
      if (this.textEditor.state === 'inactive') {
        let target = $event.target as HTMLElement;
        if (
          target.getAttribute('class') === 'val-error' ||
          target.parentElement!.getAttribute('class') === 'val-error'
        ) {
          if (!this.popovers.validation.mouse.enter) {
            if (target.getAttribute('class') !== 'val-error') {
              target = target.parentElement!;
            }

            const errorcode = target.getAttribute('data-errorcode')!;
            this.selectedError =
              await this.annotationStoreService.getErrorDetails(errorcode);

            if (this.selectedError !== null) {
              validationPopover.show();
              validationPopover.description = this.selectedError.description;
              validationPopover.title = this.selectedError.title;
              this.cd.markForCheck();
              this.cd.detectChanges();

              this.popovers.validation.location.y = -validationPopover.height;
              this.popovers.validation.location.x = 0;
              this.popovers.validation.mouse.enter = true;
              this.cd.markForCheck();
              this.cd.detectChanges();
            }
          }
        } else {
          this.selectedError = null;
          this.popovers.validation.mouse.enter = false;
          validationPopover.hide();
        }
      } else {
        this.popovers.validation.visible = false;
      }
    }
  }

  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(event: MouseEvent) {
    if (
      this.textEditor.state === 'active' &&
      this.textEditor.selectedSegment > -1
    ) {
      const target = event.target as HTMLElement;
      const editorContainer = document.querySelector('tratt-transcr-editor');
      if (editorContainer && !editorContainer.contains(target)) {
        void this.onTextEditorLeave(this.textEditor.selectedSegment);
      }
    }
  }

  onMouseDown(i: number) {
    if (this.currentLevel?.items && this.currentLevel.type === 'SEGMENT') {
      if (this.textEditor.state === 'inactive') {
        this.textEditor.state = 'active';
        this.textEditor.selectedSegment = i;

        const manager = this.audio.current!;
        const segment = this.currentLevel?.items[i] as TrattAnnotationSegment;
        const nextSegmentTime: SampleUnit =
          i < this.currentLevel?.items.length - 1
            ? (this.currentLevel?.items[i + 1] as TrattAnnotationSegment).time
            : manager.resource.info.duration;
        const audiochunk = new AudioChunk(
          new AudioSelection(segment.time, nextSegmentTime),
          manager,
        );

        manager.addChunk(audiochunk);
        this.textEditor.audioChunk = audiochunk;

        this.transcript =
          segment.getFirstLabelWithoutName('Speaker')?.value ?? '';
        // this.transcrEditor.focus();
        this.cd.markForCheck();
      }
    }
  }

  async onTextEditorLeave(i: number) {
    if (this._leavePending) return;
    if (
      !this.transcrEditor ||
      !this._internLevel?.items ||
      this._internLevel.type !== 'SEGMENT'
    ) {
      return;
    }

    this._leavePending = true;

    // Capture data before resetting state
    this.transcrEditor.updateRawText();
    const rawText = this.transcrEditor.rawText;
    const segment = this._internLevel.items[i] as TrattAnnotationSegment;
    const previousText = segment.getFirstLabelWithoutName('Speaker')?.value;
    if (rawText !== previousText) {
      // The user just edited this transcription: verified by the edit itself.
      segment.verified = true;
    }
    (
      this._internLevel.items[i] as TrattAnnotationSegment
    ).changeFirstLabelWithoutName('Speaker', rawText);

    // Close editor UI immediately — no await before markForCheck
    this.textEditor.state = 'inactive';
    this.textEditor.selectedSegment = -1;
    const chunk = this.textEditor.audioChunk;
    this.textEditor.audioChunk = undefined;
    if (chunk) {
      this.audio.current!.removeChunk(chunk);
    }
    this.cd.markForCheck(); // Editor disappears immediately

    // Async save runs in background — UI is already restored
    try {
      this.annotationStoreService.validateAll();

      const startTime =
        i > 0
          ? (this._internLevel.items[i - 1] as TrattAnnotationSegment).time
              .samples
          : 0;
      const validationArray =
        this.annotationStoreService.validationArray.filter(
          (a) => a.level === this._internLevel!.id,
        );

      const updatePromise = this.updateSingleSegment(
        i,
        startTime,
        segment,
        validationArray,
      );
      const timeoutPromise = new Promise<void>((_, reject) =>
        setTimeout(
          () => reject(new Error('segment update timed out after 8s')),
          8000,
        ),
      );
      await Promise.race([updatePromise, timeoutPromise]);

      // A boundary nudge may have landed while the save awaited: keep its time.
      const live = this.annotationStoreService.currentLevel?.items.find(
        (item) => item.id === segment.id,
      ) as TrattAnnotationSegment | undefined;
      if (live) {
        segment.time = live.time;
      }
      this.annotationStoreService.changeCurrentItemById(segment.id, segment);

      const startSample =
        i > 0
          ? (
              this.annotationStoreService.currentLevel!.items[
                i - 1
              ] as TrattAnnotationSegment
            ).time.samples
          : 0;
      this.uiService.addElementFromEvent(
        'segment',
        { value: 'updated' },
        Date.now(),
        undefined,
        undefined,
        undefined,
        { start: startSample, length: segment.time.samples - startSample },
        'overview',
      );
    } catch (err) {
      console.error('onTextEditorLeave async save error:', err);
    } finally {
      this._leavePending = false;
      this.cd.markForCheck();
    }
  }

  async updateView() {
    await this.updateSegments();
    this.annotationStoreService.analyse();

    this.cd.markForCheck();
    this.cd.detectChanges();
  }

  /** Adjacent rows ticked in the first column (merge candidates). */
  marked: { from: number; to: number } | null = null;

  isMarked(i: number): boolean {
    return !!this.marked && i >= this.marked.from && i <= this.marked.to;
  }

  get showMergeBar(): boolean {
    return (
      this.canMerge && this.shownSegments.length > 1 && this.showTranscriptionTable
    );
  }

  get markedCount(): number {
    return this.marked ? this.marked.to - this.marked.from + 1 : 0;
  }

  get canMerge(): boolean {
    return this.annotationStoreService.canMergeCurrentLevel();
  }

  /**
   * Tick/untick row `i`. The ticked rows always stay one adjacent block:
   * ticking next to the block extends it, ticking its end row shrinks it,
   * shift-click fills the gap, anything else starts a new block.
   */
  toggleMark(i: number, event: MouseEvent) {
    const m = this.marked;
    if (!m) {
      this.marked = { from: i, to: i };
    } else if (event.shiftKey) {
      this.marked = { from: Math.min(m.from, i), to: Math.max(m.to, i) };
    } else if (i === m.from - 1) {
      this.marked = { from: i, to: m.to };
    } else if (i === m.to + 1) {
      this.marked = { from: m.from, to: i };
    } else if (m.from === m.to && i === m.from) {
      this.marked = null;
    } else if (i === m.from) {
      this.marked = { from: m.from + 1, to: m.to };
    } else if (i === m.to) {
      this.marked = { from: m.from, to: m.to - 1 };
    } else {
      this.marked = { from: i, to: i };
    }
    this.cd.markForCheck();
  }

  clearMarks() {
    this.marked = null;
    this.cd.markForCheck();
  }

  confirmMerge() {
    const m = this.marked;
    this.marked = null;
    this.cd.markForCheck();
    if (m && m.to > m.from) {
      this.closePopover();
      this.annotationStoreService.mergeCurrentLevelItems(m.from, m.to);
    }
  }

  /**
   * A single click on a row selects it for the footer timeline. Clicks on the
   * row's controls (number link, checkbox, step and play buttons, the inline
   * editor) keep their own meaning.
   */
  onRowClick(i: number, event: MouseEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, [contenteditable], tratt-transcr-editor')) {
      return;
    }
    this.selectRow(i, false);
    this.selectedRowChange.emit(i);
  }

  /** Selects row `i`; with `scroll`, brings it into view (from the timeline). */
  selectRow(i: number, scroll: boolean) {
    this.selectedRow = i;
    this.cd.markForCheck();
    if (scroll) {
      this.rows
        ?.get(i)
        ?.nativeElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  public onSegmentClicked(segnumber: number) {
    this.segmentclicked.emit(segnumber);
  }

  private async updateSegments() {
    this.playStateSegments = [];
    this.annotationStoreService.validateAll();
    if (
      this._internLevel &&
      (this.annotationStoreService.validationArray.length > 0 ||
        this.appStorage.useMode === 'url' ||
        !this.settingsService.projectsettings?.tratt?.validationEnabled)
    ) {
      if (!this.currentLevel?.items) {
        this.shownSegments = [];
        this._internLevel?.clear();
        return;
      }

      this.showLoading = true;
      this.cd.markForCheck();

      try {
        if (this._internLevel.type === 'SEGMENT') {
          const level = this
            ._internLevel as TrattAnnotationSegmentLevel<TrattAnnotationSegment>;

          console.time('[overview] updateSegments');

          // Precompute start times and playState array before launching promises.
          const startTimes: number[] = [];
          let t = 0;
          for (const seg of level.items) {
            startTimes.push(t);
            t = (seg as TrattAnnotationSegment).time.samples;
          }

          const levelValidation =
            this.annotationStoreService.validationArray.filter(
              (a) => a.level === level.id,
            );

          // Parallel: launch all rawToHTML worker jobs simultaneously instead of serially.
          const result = await Promise.all(
            level.items.map((segment, i) =>
              this.getShownSegment(
                startTimes[i],
                (segment as TrattAnnotationSegment).time.samples,
                i,
                levelValidation,
                (segment as TrattAnnotationSegment).getFirstLabelWithoutName(
                  'Speaker',
                )?.value ?? '',
                (segment as TrattAnnotationSegment).labels.find(
                  (l) => l.name === 'Speaker',
                )?.value ?? '',
                (segment as TrattAnnotationSegment).verified,
              ),
            ),
          );

          console.timeEnd('[overview] updateSegments');

          this.playStateSegments = level.items.map(() => ({
            state: 'stopped' as const,
            icon: 'fa-solid fa-play' as const,
          }));

          this.shownSegments = result;
        }
      } catch (err) {
        console.error('[overview] updateSegments failed:', err);
      } finally {
        this.showLoading = false;
        this.validationErrors = this.readValidationErrors();
      }
    }
  }

  private async updateSingleSegment(
    i: number,
    startTime: number,
    segment: TrattAnnotationSegment,
    validationArray: any[],
  ): Promise<void> {
    const rawText = segment.getFirstLabelWithoutName('Speaker')?.value ?? '';
    const speakerId =
      segment.labels.find((l) => l.name === 'Speaker')?.value ?? '';
    const obj = await this.getShownSegment(
      startTime,
      segment.time.samples,
      i,
      validationArray,
      rawText,
      speakerId,
      segment.verified,
    );

    // New array reference required for OnPush change detection
    this.shownSegments = [
      ...this.shownSegments.slice(0, i),
      obj,
      ...this.shownSegments.slice(i + 1),
    ];
    this.validationErrors = this.readValidationErrors();
    this.cd.markForCheck();
  }

  ngOnChanges(changes: SimpleChanges) {
    const current = changes['currentLevel']?.currentValue as
      TrattAnnotationAnyLevel<TrattAnnotationSegment> | undefined;
    if (current) {
      this._internLevel = current.clone();
      // Live store updates (e.g. a played segment becoming verified) replace
      // the current level without remounting this component — refresh the
      // affected rows now instead of waiting for a modal reopen.
      void this.syncShownSegments();
    }
  }

  /**
   * Reconciles the rendered rows with the freshly cloned current level.
   * Verification changes while this modal is open only flip the `verified`
   * flag and boundary nudges only move start/end, so those rows are patched
   * in place (cheap). Added/removed segments or changed text/speaker trigger
   * a full rebuild.
   */
  private async syncShownSegments(): Promise<void> {
    if (this.showLoading) {
      // The initial updateView() pass (ngOnInit) is about to run.
      return;
    }
    const level = this._internLevel;
    if (!(level instanceof TrattAnnotationSegmentLevel)) {
      return;
    }
    const items = level.items as TrattAnnotationSegment[];
    const textOf = (s: TrattAnnotationSegment) =>
      s.getFirstLabelWithoutName('Speaker')?.value ?? '';
    const speakerOf = (s: TrattAnnotationSegment) =>
      s.labels.find((l) => l.name === 'Speaker')?.value ?? '';
    const contentChanged =
      items.length !== this.shownSegments.length ||
      items.some(
        (segment, i) =>
          textOf(segment) !== this.shownSegments[i].transcription.text ||
          speakerOf(segment) !== this.shownSegments[i].speakerId,
      );
    if (contentChanged) {
      this.closePopover();
      if (!(await this.spliceChangedRows(items, textOf, speakerOf))) {
        await this.updateView();
      }
      return;
    }

    // Same text: only timing and/or verification moved, patch rows in place.
    let changed = false;
    const updated = this.shownSegments.map((row, i) => {
      const start = i > 0 ? items[i - 1].time.samples : 0;
      const end = items[i].time.samples;
      const verified = items[i].verified;
      if (row.verified !== verified || row.start !== start || row.end !== end) {
        changed = true;
        return { ...row, verified, start, end };
      }
      return row;
    });
    if (changed) {
      // New array reference required for OnPush change detection.
      this.shownSegments = updated;
      this.cd.markForCheck();
    }
  }

  /**
   * A merge replaces one contiguous block of rows. Rebuild only that block
   * instead of all rows (842 worker jobs + full re-render froze the UI).
   * Returns false when the change is not a small contiguous replacement.
   */
  private async spliceChangedRows(
    items: TrattAnnotationSegment[],
    textOf: (s: TrattAnnotationSegment) => string,
    speakerOf: (s: TrattAnnotationSegment) => string,
  ): Promise<boolean> {
    const shown = this.shownSegments;
    const same = (a: TrattAnnotationSegment, b: (typeof shown)[number]) =>
      textOf(a) === b.transcription.text && speakerOf(a) === b.speakerId;
    const min = Math.min(items.length, shown.length);
    let p = 0;
    while (p < min && same(items[p], shown[p])) p++;
    let q = 0;
    while (
      q < min - p &&
      same(items[items.length - 1 - q], shown[shown.length - 1 - q])
    ) {
      q++;
    }
    const newCount = items.length - p - q;
    if (newCount > 5 || shown.length - p - q > 5000) {
      return false;
    }
    const rows = await Promise.all(
      items
        .slice(p, p + newCount)
        .map((seg, k) =>
          this.getShownSegment(
            p + k > 0 ? items[p + k - 1].time.samples : 0,
            seg.time.samples,
            p + k,
            [],
            textOf(seg),
            speakerOf(seg),
            seg.verified,
          ),
        ),
    );
    this.shownSegments = [
      ...shown.slice(0, p),
      ...rows,
      ...shown.slice(shown.length - q),
    ];
    this.playStateSegments = items.map(() => ({
      state: 'stopped' as const,
      icon: 'fa-solid fa-play' as const,
    }));
    this.annotationStoreService.analyse();
    this.cd.markForCheck();
    return true;
  }

  readonly formatTime = formatTime;

  /** One shared waveform popover for all time cells (fixed-positioned). */
  boundaryPopover: { index: number; x: number; y: number } | null = null;
  private popoverTimer?: ReturnType<typeof setTimeout>;

  /** Open after 400 ms; `i` = boundary index (see {@link boundaryEditable}). */
  onTimeEnter(event: Event, i: number) {
    clearTimeout(this.popoverTimer);
    if (i < 0 || i >= this.shownSegments.length - 1) {
      // fixed file start/end: nothing to adjust
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.popoverTimer = setTimeout(() => {
      if (i >= this.shownSegments.length - 1) return;
      const below = rect.bottom + 150 < window.innerHeight;
      this.boundaryPopover = {
        index: i,
        x: Math.max(8, Math.min(rect.left, window.innerWidth - 390)),
        y: below ? rect.bottom + 4 : rect.top - 150,
      };
      this.cd.markForCheck();
    }, 400);
  }

  onTimeLeave() {
    clearTimeout(this.popoverTimer);
    this.popoverTimer = setTimeout(() => this.closePopover(), 150);
  }

  keepPopover() {
    clearTimeout(this.popoverTimer);
  }

  closePopover() {
    clearTimeout(this.popoverTimer);
    this.boundaryPopover = null;
    this.cd.markForCheck();
  }

  get popoverChannel(): Float32Array | undefined {
    return this.audio.current?.channel;
  }

  get popoverFactor(): number {
    return this.audio.current?.channelDataFactor ?? 1;
  }

  popoverClamp = (samples: number): number => {
    const items = this.annotationStoreService.currentLevel?.items as
      TrattAnnotationSegment[] | undefined;
    const i = this.boundaryPopover?.index;
    return items && i !== undefined
      ? moveBoundary(
          items.map((segment) => segment.time.samples),
          i,
          samples,
          this.sampleRate,
        )
      : samples;
  };

  stateClass(i: number): Record<string, boolean> {
    const text = this.shownSegments[i].transcription.text;
    const breakCode = this.annotationStoreService.breakMarker?.code;
    return {
      'tratt-state-success': text !== '' && (!breakCode || text !== breakCode),
      'tratt-state-info': !!breakCode && text === breakCode,
      'tratt-state-danger': text === '',
      'bg-highlight': this.playAllState.currentSegment === i,
    };
  }

  get sampleRate(): number {
    return this.audio.current!.sampleRate;
  }

  /** Boundary `i` is the END of segment `i` (= START of segment `i + 1`). */
  boundaryEditable(i: number): boolean {
    const level = this.currentLevel;
    const linked =
      level instanceof TrattAnnotationSegmentLevel &&
      level.linkedToLevelId !== undefined;
    return !linked && i >= 0 && i < this.shownSegments.length - 1;
  }

  nudgeBoundary(i: number, deltaMs: number): void {
    const items = this.annotationStoreService.currentLevel?.items as
      TrattAnnotationSegment[] | undefined;
    if (!items || !this.boundaryEditable(i)) {
      return;
    }
    const delta = Math.round((deltaMs * this.sampleRate) / 1000);
    this.commitBoundary(i, items[i].time.samples + delta);
  }

  commitBoundary(i: number, newSamples: number): void {
    const items = this.annotationStoreService.currentLevel?.items as
      TrattAnnotationSegment[] | undefined;
    if (!items || !this.boundaryEditable(i)) {
      return;
    }
    const clamped = moveBoundary(
      items.map((segment) => segment.time.samples),
      i,
      newSamples,
      this.sampleRate,
    );
    if (clamped === items[i].time.samples) {
      return;
    }
    const updated = items[i].clone();
    updated.time = new SampleUnit(clamped, this.sampleRate);
    this.annotationStoreService.changeCurrentItemById(updated.id, updated);
  }

  async getShownSegment(
    startSamples: number,
    endSamples: number,
    i: number,
    validation: any[],
    rawText?: string,
    speakerId?: string,
    verified = false,
  ): Promise<{
    start: number;
    end: number;
    transcription: {
      text: string;
      html: string;
    };
    validation: string;
    validationMessages: string[];
    speakerId: string;
    verified: boolean;
  }> {
    const obj = {
      start: startSamples,
      end: endSamples,
      transcription: {
        text: rawText ?? '',
        html: rawText ?? '',
      },
      validation: '',
      validationMessages: [] as string[],
      speakerId: speakerId ?? '',
      verified,
    };

    if (this.appStorage.useMode !== 'url') {
      if (
        typeof validateAnnotation !== 'undefined' &&
        typeof validateAnnotation === 'function' &&
        (validation[i]?.validation?.length ?? 0) > 0
      ) {
        obj.transcription.html = this.annotationStoreService.underlineTextRed(
          obj.transcription.text,
          validation[i].validation,
        );
      }

      obj.transcription.html = await this.annotationStoreService.rawToHTML(
        obj.transcription.html,
      );
      obj.transcription.html = obj.transcription.html.replace(
        /((?:✉✉✉)|(?:📩📩📩))/,
        (g0, g1) => {
          if (g1 === '✉✉✉') {
            return '<';
          }
          return '>';
        },
      );
    } else {
      obj.transcription.html = await this.annotationStoreService.rawToHTML(
        obj.transcription.html,
      );
      obj.transcription.html = obj.transcription.html.replace(
        /((?:✉✉✉)|(?:📩📩📩))/g,
        (g0, g1) => {
          if (g1 === '✉✉✉') {
            return '<';
          }
          return '>';
        },
      );
    }

    obj.transcription.html = obj.transcription.html.replace(
      /(<p>)|(<\/p>)/g,
      '',
    );

    for (const v of validation[i]?.validation ?? []) {
      const detail = await this.annotationStoreService.getErrorDetails(v.code);
      obj.validationMessages.push(detail?.title ?? v.code);
    }

    return obj;
  }

  /**
   * Plays every unit as one continuous playback, from the start of the first
   * unit to the end of the last, and moves the highlighted row along with the
   * play position. Playing unit by unit restarted the audio element for each
   * unit (seek, wait for 'canplay', plus a 100 ms pause), which was audible as
   * a stutter between units.
   */
  playAll() {
    const level = this._internLevel;
    const manager = this.audio.current;
    if (
      !level ||
      level.type !== 'SEGMENT' ||
      !manager ||
      level.items.length === 0
    ) {
      this.endPlayAll();
      return;
    }
    const items = level.items as TrattAnnotationSegment[];
    // Unit i covers (end of i-1, end of i]; time is each unit's end.
    const rowAt = (samples: number) => {
      const i = items.findIndex((segment) => segment.time.samples > samples);
      return i < 0 ? items.length - 1 : i;
    };

    const run = ++this.playAllRun;
    const start = manager.createSampleUnit(0);
    this.showPlayAllRow(0);

    this.playAllFollower?.unsubscribe();
    this.playAllFollower = interval(50).subscribe(() => {
      const row = rowAt(manager.playPosition.samples);
      if (row !== this.playAllState.currentSegment) {
        this.showPlayAllRow(row);
      }
    });

    manager.playPosition = start.clone();
    manager
      .startPlayback(
        new AudioSelection(start, items[items.length - 1].time.clone()),
        1,
        1,
      )
      .then(() => {
        if (run === this.playAllRun) this.endPlayAll();
      })
      .catch((error) => {
        console.error(error);
        if (run === this.playAllRun) this.endPlayAll();
      });
  }

  private showPlayAllRow(row: number) {
    const previous = this.playAllState.currentSegment;
    if (previous > -1 && this.playStateSegments[previous]) {
      this.playStateSegments[previous].state = 'stopped';
      this.playStateSegments[previous].icon = 'fa-solid fa-play';
    }
    if (this.playStateSegments[row]) {
      this.playStateSegments[row].state = 'started';
      this.playStateSegments[row].icon = 'fa-solid fa-stop';
    }
    this.playAllState.currentSegment = row;
    this.cd.markForCheck();
  }

  /** Ends a play-all run: stops following, resets its row and the header button. */
  private endPlayAll() {
    if (!this.playAllFollower && this.playAllState.state !== 'started') {
      return;
    }
    this.playAllRun++;
    this.playAllFollower?.unsubscribe();
    this.playAllFollower = undefined;
    const current = this.playAllState.currentSegment;
    if (current > -1 && this.playStateSegments[current]) {
      this.playStateSegments[current].state = 'stopped';
      this.playStateSegments[current].icon = 'fa-solid fa-play';
    }
    this.playAllState.currentSegment = -1;
    this.playAllState.state = 'stopped';
    this.playAllState.icon = 'fa-solid fa-play';
    this.cd.markForCheck();
  }

  togglePlayAll() {
    this.playAllState.icon =
      this.playAllState.icon === 'fa-solid fa-play'
        ? 'fa-solid fa-stop'
        : 'fa-solid fa-play';
    this.cd.markForCheck();

    const playpos = this.audio.current!.createSampleUnit(0);

    if (this.playAllState.icon === 'fa-solid fa-stop') {
      // start
      this.stopPlayback()
        .then(() => {
          this.uiService.addElementFromEvent(
            'mouseclick',
            {
              value: 'play_all',
            },
            Date.now(),
            playpos,
            undefined,
            undefined,
            undefined,
            'overview',
          );
          this.playAllState.state = 'started';
          this.playAllState.icon = 'fa-solid fa-stop';
          this.playAll();
        })
        .catch((err) => {
          console.error(err);
        });
    } else {
      // stop
      this.playAllState.state = 'stopped';
      this.stopPlayback()
        .then(() => {
          if (this.playAllState.currentSegment > -1) {
            this.playStateSegments[this.playAllState.currentSegment].state =
              'stopped';
            this.playStateSegments[this.playAllState.currentSegment].icon =
              'fa-solid fa-play';
          }
          this.playAllState.currentSegment = -1;

          this.cd.markForCheck();

          this.uiService.addElementFromEvent(
            'mouseclick',
            {
              value: 'stop_all',
            },
            Date.now(),
            playpos,
            undefined,
            undefined,
            undefined,
            'overview',
          );
        })
        .catch((error) => {
          console.error(error);
        });
    }
  }

  playSegment(segmentNumber: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (!this._internLevel?.items) {
        resolve();
        return;
      }
      const level = this
        ._internLevel as TrattAnnotationSegmentLevel<TrattAnnotationSegment>;
      const manager = this.audio.current!;

      if (this.playStateSegments[segmentNumber].state === 'stopped') {
        const segment: TrattAnnotationSegment = level.items[segmentNumber];

        this.playStateSegments[segmentNumber].state = 'started';
        this.playStateSegments[segmentNumber].icon = 'fa-solid fa-stop';
        this.cd.markForCheck();

        const startSample =
          segmentNumber > 0 ? level.items[segmentNumber - 1].time.samples : 0;

        this.playAllState.currentSegment = segmentNumber;

        this.cd.markForCheck();
        manager.playPosition = manager.createSampleUnit(startSample);
        manager
          .startPlayback(
            new AudioSelection(
              manager.createSampleUnit(startSample),
              segment.time.clone(),
            ),
            1,
            1,
          )
          .then(() => {
            this.playStateSegments[segmentNumber].state = 'stopped';
            this.playStateSegments[segmentNumber].icon = 'fa-solid fa-play';
            this.playAllState.currentSegment = -1;
            this.cd.markForCheck();

            this.subscrmanager.add(
              timer(100).subscribe({
                next: () => {
                  this.cd.markForCheck();

                  resolve();
                },
              }),
            );
          })
          .catch((error) => {
            console.error(error);
          });
      } else {
        // stop playback
        manager
          .stopPlayback()
          .then(() => {
            this.playStateSegments[segmentNumber].state = 'stopped';
            this.playStateSegments[segmentNumber].icon = 'fa-solid fa-play';
            this.playAllState.currentSegment = -1;

            this.cd.markForCheck();

            resolve();
          })
          .catch((error) => {
            console.error(error);
          });
      }
    });
  }

  playSelectedSegment(segmentNumber: number) {
    // make sure that audio is not playing
    if (
      (this.playAllState.state === 'started' &&
        this.playAllState.currentSegment !== segmentNumber) ||
      this.playAllState.currentSegment !== segmentNumber
    ) {
      this.stopPlayback()
        .then(() => {
          this.cd.markForCheck();

          const startSample =
            segmentNumber > 0
              ? (
                  this.annotationStoreService.currentLevel?.items[
                    segmentNumber - 1
                  ] as TrattAnnotationSegment
                ).time.samples
              : 0;
          this.uiService.addElementFromEvent(
            'mouseclick',
            {
              value: 'play_segment',
            },
            Date.now(),
            this.audio.current!.playPosition,
            undefined,
            undefined,
            {
              start: startSample,
              length:
                (
                  this.annotationStoreService.currentLevel?.items[
                    segmentNumber
                  ] as TrattAnnotationSegment
                ).time.samples - startSample,
            },
            'overview',
          );

          this.playSegment(segmentNumber)
            .then(() => {
              this.cd.markForCheck();
            })
            .catch((error) => {
              console.error(error);
            });
        })
        .catch((error) => {
          console.error(error);
        });
    } else {
      const startSample =
        segmentNumber > 0
          ? (
              this.annotationStoreService.currentLevel!.items[
                segmentNumber - 1
              ] as TrattAnnotationSegment
            ).time.samples
          : 0;
      this.uiService.addElementFromEvent(
        'mouseclick',
        {
          value: 'stop_segment',
        },
        Date.now(),
        this.audio.current!.playPosition,
        undefined,
        undefined,
        {
          start: startSample,
          length:
            (
              this.annotationStoreService.currentLevel!.items[
                segmentNumber
              ] as TrattAnnotationSegment
            ).time.samples - startSample,
        },
        'overview',
      );

      this.stopPlayback()
        .then(() => {
          this.playAllState.icon = 'fa-solid fa-play';
          this.playAllState.currentSegment = -1;
          this.cd.markForCheck();
          this.playAllState.currentSegment = -1;
        })
        .catch((error) => {
          console.error(error);
        });
    }
  }

  async onEnterPressed(i: number) {
    await this.onTextEditorLeave(i);
    this.cd.markForCheck();
  }

  async onShiftEnterPressed(i: number) {
    await this.onTextEditorLeave(i);
    if (this._internLevel?.items && i < this._internLevel.items.length - 1) {
      this.onMouseDown(i + 1);
    }
    this.cd.markForCheck();
  }

  onEscapePressed(i: number) {
    if (this._leavePending) return;
    this.textEditor.state = 'inactive';
    this.textEditor.selectedSegment = -1;
    const chunk = this.textEditor.audioChunk;
    this.textEditor.audioChunk = undefined;
    if (chunk) {
      this.audio.current!.removeChunk(chunk);
    }
    this.cd.markForCheck();
  }

  public stopPlayback(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // Any stop (header button, a row's play button, closing) ends play-all.
      this.endPlayAll();
      if (this.playAllState.currentSegment > -1) {
        this.playStateSegments[this.playAllState.currentSegment].state =
          'stopped';
        this.playStateSegments[this.playAllState.currentSegment].icon =
          'fa-solid fa-play';
        this.cd.markForCheck();
      }
      this.audio.current!.stopPlayback().then(resolve).catch(reject);
    });
  }

  private readValidationErrors() {
    const result: {
      id: number;
      level: string;
      errors: number;
    }[] = [];

    for (const validationArrayElement of this.annotationStoreService
      .validationArray) {
      const index = result.findIndex(
        (a) => a.id === validationArrayElement.level,
      );
      if (index < 0) {
        const level = this.annotationStoreService.transcript!.levels.find(
          (a) => a.id === validationArrayElement.level,
        );
        if (!level) continue;
        result.push({
          id: validationArrayElement.level,
          level: level.name,
          errors: validationArrayElement.validation.length,
        });
      } else {
        result[index]!.errors += validationArrayElement.validation.length;
      }
    }

    return result;
  }
}
