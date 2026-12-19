import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  inject,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  Renderer2,
  SimpleChanges,
  ViewChild,
  ViewEncapsulation,
} from '@angular/core';
import { AnnotationAnySegment, ASRContext, OctraAnnotation, OctraAnnotationSegment } from '@octra/annotation';
import { AudioSelection, PlayBackStatus, SampleUnit } from '@octra/media';
import { SubscriptionManager, wait } from '@octra/utilities';
import { AudioChunk } from '@octra/web-media';
import Konva from 'konva';
import { Subject, Subscription } from 'rxjs';
import { AudioViewerConfig } from './audio-viewer.config';
import { AnnotationChange, AudioViewerService } from './audio-viewer.service';
import Vector2d = Konva.Vector2d;

export interface CurrentLevelChangeEvent {
  type: 'change' | 'remove' | 'add';
  items: {
    index?: number;
    id?: number;
    instance?: AnnotationAnySegment;
  }[];
  removeOptions?: {
    silenceCode: string | undefined;
    mergeTranscripts: boolean;
  };
}

@Component({
  selector: 'octra-audio-viewer',
  templateUrl: './audio-viewer.component.html',
  styleUrls: ['./audio-viewer.component.css'],
  providers: [AudioViewerService],
  encapsulation: ViewEncapsulation.ShadowDom,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AudioViewerComponent implements OnInit, AfterViewInit, OnChanges, OnDestroy {
  av = inject(AudioViewerService);
  private renderer = inject(Renderer2);
  private elementRef = inject(ElementRef);
  private cd = inject(ChangeDetectorRef);
  private ngZone = inject(NgZone);

  /**
   * annotation of type OctraAnnotation
   */
  @Input() set annotation(value: OctraAnnotation<ASRContext, OctraAnnotationSegment> | undefined) {
    this.av.annotation = value ? value.clone() : undefined;
  }

  get annotation(): OctraAnnotation<ASRContext, OctraAnnotationSegment> | undefined {
    return this.av.annotation;
  }

  get focused() {
    return this.av.focused;
  }

  set secondsPerLine(value: number) {
    this.av.secondsPerLine = value;
  }

  @Output() get currentLevelChange(): EventEmitter<CurrentLevelChangeEvent> {
    return this.av.currentLevelChange;
  }

  /**
   * triggered when annotation changes.
   */
  @Output() get annotationChange(): EventEmitter<OctraAnnotation<ASRContext, OctraAnnotationSegment>> {
    return this.av.annotationChange;
  }

  /**
   * defines if intern changes should redraw the signal display.
   */
  @Input() set refreshOnInternChanges(value: boolean) {
    this.av.refreshOnInternChanges = value;
  }

  @Input() set currentLevelID(value: number | undefined) {
    this.av.currentLevelID = value;
  }

  constructor() {
    this.subscrManager = new SubscriptionManager<Subscription>();

    this.subscrManager.add(
      this.av.boundaryDragging.subscribe((event) => {
        if (event.status === 'stopped') {
          this.renderer.setStyle(this.konvaContainer?.nativeElement, 'cursor', 'auto');
          this.cd.markForCheck();
        }
      }),
    );
  }

  /**
   * defines if this signal display is split over lines
   */
  @Input() set isMultiLine(value: boolean) {
    this.settings.multiLine = value;
  }

  public get mouseCursor(): {
    location: Vector2d | undefined;
    size:
      | {
          height: number;
          width: number;
        }
      | undefined;
  } {
    return this.av.mouseCursorCanvasElement;
  }

  public get settings(): AudioViewerConfig {
    return this.av.settings;
  }

  /**
   * settings of the Audioviewer. You can overwrite the default values.
   */
  @Input()
  public set settings(value: AudioViewerConfig) {
    this.av.settings = value;
  }

  public get width(): number | undefined {
    return this.elementRef.nativeElement.clientWidth;
  }

  public get height(): number | undefined {
    return this.konvaContainer?.nativeElement.clientHeight;
  }

  get AudioPxWidth(): number {
    return this.av.AudioPxWidth;
  }

  /**
   * current audio chunk displayed by this signal display
   */
  @Input() audioChunk: AudioChunk | undefined;

  /**
   * name of this signal display
   */
  @Input() set name(value: string) {
    this.av.name = value;
  }

  get name() {
    return this.av.name;
  }

  /**
   * defines the placeholder for silence. E.g. if it's <code><p></code> and a segment
   * contains this value, the segment is marked as silence.
   */
  @Input() silencePlaceholder?: string;

  /**
   * triggers when a key shortcut was pressed
   */
  @Output() get shortcut() {
    return this.av.shortcut;
  }

  /**
   * triggers when a part of the signal display was selected
   */
  @Output() get selchange() {
    return this.av.selchange;
  }

  /**
   * triggers whenever the playcursor changes.
   */
  @Output() get playcursorchange() {
    return this.av.playcursorchange;
  }

  /**
   * triggers when the user enters a selected segment
   */
  @Output() get segmententer() {
    return this.av.segmententer;
  }

  /**
   * triggers whenever the mousecursor position changes.
   */
  @Output() get mousecursorchange() {
    return this.av.mousecursorchange;
  }

  /**
   * triggers when some message should be sent to the user.
   */
  @Output() get alert() {
    return this.av.alert;
  }

  /**
   * triggers when the boundary was dragged.
   */
  @Output()
  public get boundaryDragging(): Subject<{
    status: 'started' | 'stopped' | 'dragging';
    id: number;
    shiftPressed?: boolean;
  }> {
    return this.av.boundaryDragging;
  }

  @ViewChild('konvaContainer', { static: false }) konvaContainer: ElementRef | undefined;

  // EVENTS
  public get onInitialized() {
    return this.av.onInitialized;
  }

  private resizing = false;
  private pendingResize = false;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private resizeObserver?: ResizeObserver;
  private lastObservedWidth = 0;
  private lastObservedHeight = 0;

  private destroyed = false;
  private initGeneration = 0;
  private initializedChunk?: AudioChunk;
  private subscrManager: SubscriptionManager<Subscription>;

  ngOnInit() {
    this.init();
  }

  ngAfterViewInit() {
    this.setupResizeObserver();
  }

  ngOnChanges(changes: SimpleChanges): void {
    let doInitialization = false;

    const isMultiLine = changes['isMultiLine'];
    if (isMultiLine && !isMultiLine.firstChange) {
      doInitialization = true;
    }

    const audioChunk = changes['audioChunk'];
    if (audioChunk && audioChunk.currentValue !== undefined) {
      this.initializedChunk = undefined;
      void this.afterChunkUpdated(audioChunk.currentValue);
    }

    const annotation = changes['annotation'];
    if (annotation && annotation.currentValue !== undefined) {
      if (this.audioChunk && this.initializedChunk !== this.audioChunk) {
        // AudioChunk arrived before annotation was ready -> initialize now
        void this.afterChunkUpdated(this.audioChunk);
      } else {
        const parsedChanges = this.av.getChanges(annotation.previousValue, annotation.currentValue);
        if (annotation.previousValue && annotation.currentValue) {
          if (annotation.previousValue.selectedLevelIndex !== annotation.currentValue.selectedLevelIndex) {
            this.av.updateAllSegments(true);
          } else {
            this.afterLevelUpdated(parsedChanges, annotation.previousValue);
          }
        } else {
          this.afterLevelUpdated(parsedChanges, annotation.previousValue);
        }
      }
    }

    const silencePlaceholder = changes['silencePlaceholder'];
    if (silencePlaceholder) {
      this.av.silencePlaceholder = silencePlaceholder.currentValue;
    }

    if (doInitialization) {
      this.init();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.initGeneration++;

    if (this.resizeTimer !== undefined) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = undefined;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;

    this.subscrManager.destroy();
    this.av.destroy();
  }

  private setupResizeObserver() {
    const target = this.konvaContainer?.nativeElement ?? this.elementRef.nativeElement;
    if (typeof ResizeObserver === 'undefined' || !target) {
      return;
    }

    this.ngZone.runOutsideAngular(() => {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.destroyed) {
          return;
        }
        const currentWidth = this.width ?? 0;
        const currentHeight = this.height ?? 0;

        if (currentWidth <= 0 || currentHeight <= 0) {
          return;
        }

        if (currentWidth === this.lastObservedWidth && currentHeight === this.lastObservedHeight) {
          return;
        }
        this.lastObservedWidth = currentWidth;
        this.lastObservedHeight = currentHeight;

        // If initial chunk initialization was skipped while element had 0 dimensions, initialize now
        if (this.audioChunk && this.initializedChunk !== this.audioChunk) {
          void this.afterChunkUpdated(this.audioChunk);
          return;
        }

        this.scheduleResize();
      });

      this.resizeObserver.observe(target);
    });
  }

  private scheduleResize() {
    if (this.resizeTimer !== undefined) {
      clearTimeout(this.resizeTimer);
    }

    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined;
      void this.executeResize();
    }, 100);
  }

  private async executeResize() {
    if (this.destroyed) {
      return;
    }
    if (this.resizing) {
      // Latest-wins: ensure we run once more with the newest dimensions after current resize finishes
      this.pendingResize = true;
      return;
    }

    this.resizing = true;
    try {
      await this.av.onResize(this.width, this.height);
    } catch (e) {
      console.error(e);
    } finally {
      this.resizing = false;
      if (this.pendingResize && !this.destroyed) {
        this.pendingResize = false;
        void this.executeResize();
      }
    }
  }

  async afterChunkUpdated(audioChunk?: AudioChunk) {
    if (audioChunk) {
      const generation = ++this.initGeneration;
      this.subscrManager.removeByTag('audioChunkStatusChange');
      this.subscrManager.removeByTag('audioChunkChannelFinished');
      this.subscrManager.removeByTag('initializeAVAfterChunkChange');

      this.subscrManager.add(
        audioChunk.statuschange.subscribe({
          next: this.onAudioChunkStatusChanged,
          error: (error) => {
            console.error(error);
          },
        }),
        'audioChunkStatusChange',
      );

      try {
        await new Promise<void>((resolve, reject) => {
          if (audioChunk && !audioChunk.audioManager.channel) {
            this.subscrManager.add(
              audioChunk.audioManager.onChannelDataChange.subscribe({
                next: () => {
                  resolve();
                },
                error: (error: any) => {
                  reject(error);
                },
              }),
              'audioChunkChannelFinished',
            );
          } else {
            resolve();
          }
        });

        if (this.destroyed || generation !== this.initGeneration) {
          return;
        }

        // channel data is ready
        await wait(0);

        if (this.destroyed || generation !== this.initGeneration) {
          return;
        }

        const currentWidth = this.width;
        const currentHeight = this.height;

        if (currentWidth && currentHeight && audioChunk && this.av.annotation?.currentLevel && this.av.annotation.currentLevel.items.length > 0) {
          this.lastObservedWidth = currentWidth;
          this.lastObservedHeight = currentHeight;
          this.av.initialize(currentWidth, currentHeight, this.konvaContainer?.nativeElement, audioChunk);

          await this.av.initializeSettings();

          if (this.destroyed || generation !== this.initGeneration) {
            return;
          }

          this.av.initializeView();
          this.initializedChunk = audioChunk;
        }
      } catch (e) {
        if (!this.destroyed) {
          console.error(e);
        }
      }

      if (!this.destroyed) {
        this.cd.markForCheck();
      }
    } else {
      console.error(`AudioViewer: chunk is undefined.`);
    }
  }

  private afterLevelUpdated(changes: AnnotationChange[], oldAnnotation: OctraAnnotation<ASRContext, OctraAnnotationSegment>) {
    if (this.av.currentLevel && this.av.currentLevel.items.length > 0) {
      this.subscrManager.removeByTag('externLevelChanges');
      this.av.applyChanges(
        changes.filter((a) => a.affectedLevelID === this.av.currentLevel!.id),
        oldAnnotation,
      );
      this.cd.markForCheck();
    }
  }

  public async selectSegment(segIndex: number): Promise<{ posY1: number; posY2: number }> {
    const result = await this.av.selectSegment(segIndex);
    this.cd.markForCheck();
    return result;
  }

  public scrollToAbsY(absY: number) {
    this.av.scrollToAbsY(absY);
  }

  async scrollToUnit(id: number) {
    this.av.scrollToUnit(id);
    const items = this.annotation?.currentLevel?.items;
    if (!items) {
      return;
    }
    const index = items.findIndex((a) => a.id === id);
    if (index > -1) {
      await this.selectSegment(index);
    }
  }

  public enableShortcuts() {
    this.av.shortcutsManager.registerShortcutGroup(this.settings.shortcuts);
    this.cd.markForCheck();
  }

  public disableShortcuts() {
    this.av.shortcutsManager.clearShortcuts();
    this.cd.markForCheck();
  }

  onSecondsPerLineChanged(secondsPerLine: number) {
    void this.av.onSecondsPerLineChanged(secondsPerLine);
    this.cd.markForCheck();
  }

  public onWindowResize() {
    this.scheduleResize();
  }

  public redraw() {
    this.av.redraw();
  }

  public init() {
    this.av.renderer = this.renderer;
  }

  private onAudioChunkStatusChanged = (status: PlayBackStatus) => {
    switch (status) {
      case PlayBackStatus.INITIALIZED:
        break;
      case PlayBackStatus.PREPARE:
        break;
      case PlayBackStatus.PLAYING:
        this.av.onPlaybackStarted();
        break;
      case PlayBackStatus.PAUSED:
        this.av.onPlaybackPaused();
        break;
      case PlayBackStatus.STOPPED:
        this.av.onPlaybackStopped();
        break;
      case PlayBackStatus.ENDED:
        this.av.onPlaybackEnded();
        break;
    }
  };
}

export interface AudioViewerShortcutEvent {
  shortcut: string;
  shortcutName: string;
  value?: string;
  type: string;
  timePosition?: SampleUnit;
  selection?: AudioSelection;
  timestamp: number;
}
