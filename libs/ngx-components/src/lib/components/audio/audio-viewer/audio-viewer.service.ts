import { EventEmitter, inject, Injectable, NgZone, Renderer2 } from '@angular/core';
import {
  AnnotationAnySegment,
  AnnotationLevelType,
  ASRContext,
  ASRQueueItemType,
  betweenWhichSegment,
  getSegmentBySamplePosition,
  getSegmentsOfRange,
  getStartTimeBySegmentID,
  OctraAnnotation,
  OctraAnnotationAnyLevel,
  OctraAnnotationSegment,
  OctraAnnotationSegmentLevel,
  OLabel,
} from '@octra/annotation';
import { AudioSelection, PlayBackStatus, SampleUnit } from '@octra/media';
import { TimespanPipe } from '@octra/ngx-utilities';
import { SubscriptionManager } from '@octra/utilities';
import { AudioChunk, AudioManager, AudioTimeCalculator, ShortcutGroup, ShortcutManager, TsWorkerJob } from '@octra/web-media';
import Konva from 'konva';
import { Subject } from 'rxjs';
import { Subscription } from 'rxjs/internal/Subscription';
import { MultiThreadingService } from '../../../multi-threading.service';
import { Position, Size } from '../../../obj';
import { PlayCursor } from '../../../obj/play-cursor';
import { AudioViewerShortcutEvent } from './audio-viewer.component';
import { AudioViewerConfig } from './audio-viewer.config';
import { AnnotationChange, diffAnnotations } from './helpers/annotation-differ';
import { AudioViewerLayout, ViewportRect } from './helpers/audio-viewer-layout';
import { PlayheadController } from './helpers/playhead-controller';
import Vector2d = Konva.Vector2d;
import Group = Konva.Group;
import Layer = Konva.Layer;
import Shape = Konva.Shape;
import Context = Konva.Context;

export type { AnnotationChange } from './helpers/annotation-differ';

@Injectable()
export class AudioViewerService {
  private multiThreadingService = inject(MultiThreadingService);
  private ngZone = inject(NgZone);
  private readonly timespanPipe = new TimespanPipe();
  private readonly playheadController: PlayheadController;

  get focused(): boolean {
    return this._focused;
  }

  get boundaryDragging(): Subject<{
    status: 'started' | 'stopped' | 'dragging';
    id: number;
    shiftPressed?: boolean;
  }> {
    return this._boundaryDragging;
  }

  get currentLevel(): OctraAnnotationAnyLevel<OctraAnnotationSegment> | undefined {
    return this._annotation?.currentLevel;
  }

  private viewport?: ViewportRect;

  public get mouseCursorCanvasElement(): {
    location: Vector2d | undefined;
    size:
      | {
          height: number;
          width: number;
        }
      | undefined;
  } {
    if (this.canvasElements.mouseCaret === undefined) {
      return {
        location: {
          x: 0,
          y: 0,
        },
        size: {
          width: 0,
          height: 0,
        },
      };
    } else {
      return {
        location: this.canvasElements?.mouseCaret?.position(),
        size: this.canvasElements?.mouseCaret?.size(),
      };
    }
  }

  public playcursorchange = new EventEmitter<PlayCursor>();

  public annotationChange = new EventEmitter<OctraAnnotation<ASRContext, OctraAnnotationSegment>>();
  public currentLevelChange = new EventEmitter<{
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
  }>();

  private size?: {
    width: number;
    height: number;
  };
  private stage: Konva.Stage | undefined;
  private konvaContainer?: HTMLDivElement;
  public renderer?: Renderer2;
  public shortcut = new EventEmitter<AudioViewerShortcutEvent>();
  public selchange = new EventEmitter<AudioSelection>();

  private layers:
    | {
        background: Konva.Layer;
        overlay: Konva.Layer;
        selection: Konva.Layer;
        boundaries: Konva.Layer;
        playhead: Konva.Layer;
        mouseCaret: Konva.Layer;
        scrollBars: Konva.Layer;
      }
    | undefined;

  private canvasElements: {
    playHead: Konva.Group | undefined;
    mouseCaret: Konva.Group | undefined;
    scrollBar: Konva.Group | undefined;
    scrollbarSelector: Konva.Rect | undefined;
    lastLine: Konva.Group | undefined;
  } = {
    playHead: undefined,
    mouseCaret: undefined,
    scrollBar: undefined,
    scrollbarSelector: undefined,
    lastLine: undefined,
  };

  // Direct Konva node references to avoid O(N) scene graph `.find()` / `.findOne()` traversals
  private lineNodes: Konva.Group[] = [];
  private selectionRectNodes: Konva.Rect[] = [];
  private segmentNodes = new Map<number, Konva.Group>();
  private boundaryNodes = new Map<number, Konva.Line>();
  private segmentsRootGroup?: Konva.Group;
  private overlayRootContainer?: Konva.Group | Konva.Layer;
  private boundaryRootContainer?: Konva.Group | Konva.Layer;
  private timeStampShape?: Konva.Shape;

  // O(1) segment ID -> index cache for currentLevel.items
  private segmentIndexById = new Map<number, number>();

  // Render deduplication keys
  private lastDrawnSelectionKey = '';
  private lastWaveformCacheKey = '';
  private windowDragListenersAttached = false;

  public shortcutsManager: ShortcutManager;
  public refreshOnInternChanges = true;
  public audioTCalculator: AudioTimeCalculator | undefined;
  public overboundary = false;
  public shiftPressed = false;
  public silencePlaceholder?: string;
  public channelInitialized = new Subject<void>();
  protected mouseClickPos: SampleUnit | undefined;
  protected playcursor: PlayCursor | undefined;
  private _focused = false;
  public onInitialized = new Subject<void>();

  private _boundaryDragging: Subject<{
    status: 'started' | 'stopped' | 'dragging';
    id: number;
    shiftPressed?: boolean;
  }>;
  currentLevelID?: number;

  public secondsPerLine = 5;
  private hoveredLine = -1;
  private refreshRunning = false;
  public mousecursorchange = new EventEmitter<{
    event: MouseEvent | undefined;
    time: SampleUnit | undefined;
  }>();

  private croppingData:
    | {
        x: number;
        y: number;
        radius: number;
      }
    | undefined;

  private grid = {
    verticalLines: 3,
    horizontalLines: 2,
  };

  private _annotation?: OctraAnnotation<ASRContext, OctraAnnotationSegment>;

  get annotation(): OctraAnnotation<ASRContext, OctraAnnotationSegment> | undefined {
    return this._annotation;
  }

  set annotation(value: OctraAnnotation<ASRContext, OctraAnnotationSegment> | undefined) {
    this._annotation = value;
    this.rebuildSegmentIndexMap();
  }

  tempAnnotation?: OctraAnnotation<ASRContext, OctraAnnotationSegment>;
  public name = '';

  // AUDIO
  protected audioPxW = 0;
  protected audioChunk: AudioChunk | undefined;
  private subscrManager: SubscriptionManager<Subscription> = new SubscriptionManager<Subscription>();

  private _drawnSelection: AudioSelection | undefined;

  get drawnSelection(): AudioSelection | undefined {
    return this._drawnSelection;
  }

  set drawnSelection(value: AudioSelection | undefined) {
    this._drawnSelection = value;
    this.lastDrawnSelectionKey = '';
  }

  // MOUSE
  private _mouseDown = false;

  get mouseDown(): boolean {
    return this._mouseDown;
  }

  private _mouseCursor: SampleUnit | undefined;

  get mouseCursor(): SampleUnit | undefined {
    return this._mouseCursor;
  }

  private _innerWidth: number | undefined;

  get innerWidth(): number | undefined {
    if (this._innerWidth !== undefined) {
      return this._innerWidth;
    }
    return 0;
  }

  get AudioPxWidth(): number {
    return this.audioPxW;
  }

  get MouseClickPos(): SampleUnit | undefined {
    return this.mouseClickPos;
  }

  set MouseClickPos(mouseClickPos: SampleUnit | undefined) {
    this.mouseClickPos = mouseClickPos;
  }

  // PlayCursor in absX
  get PlayCursor(): PlayCursor | undefined {
    return this.playcursor;
  }

  set PlayCursor(playcursor: PlayCursor | undefined) {
    this.playcursor = playcursor;
  }

  private _dragableBoundaryID = -1;

  get dragableBoundaryID(): number {
    return this._dragableBoundaryID;
  }

  set dragableBoundaryID(value: number) {
    const isStarting = value > -1 && this._dragableBoundaryID === -1;
    this._dragableBoundaryID = value;

    if (isStarting) {
      this.tempAnnotation = this._annotation?.clone();
      if (this.refreshOnInternChanges) {
        this.redrawSegment(value);
      }

      this.emitInZone(this._boundaryDragging, {
        shiftPressed: this.shiftPressed,
        id: value,
        status: 'started',
      });
    }
  }

  private _zoomY = 1;
  public alert = new EventEmitter<{ type: string; message: string }>();
  public segmententer = new EventEmitter<{
    index: number;
    itemID: number;
    levelID: number;
    pos: { Y1: number; Y2: number };
  }>();

  get zoomY(): number {
    return this._zoomY;
  }

  set zoomY(value: number) {
    if (this._zoomY !== value) {
      this._zoomY = value;
      this.invalidateWaveformLineCaches();
      if (this.layers?.background) {
        this.ngZone.runOutsideAngular(() => {
          this.layers?.background.batchDraw();
        });
      }
    }
  }

  private _settings = new AudioViewerConfig();

  get settings(): AudioViewerConfig {
    return this._settings;
  }

  set settings(value: AudioViewerConfig) {
    this._settings = value;
  }

  private _zoomX = 1;

  get zoomX(): number {
    return this._zoomX;
  }

  private _minmaxarray: Float32Array = new Float32Array(0);

  get minmaxarray(): ArrayLike<number> {
    return this._minmaxarray;
  }

  public get audioManager(): AudioManager | undefined {
    return this.audioChunk?.audioManager;
  }

  public itemIDCounter = 1;
  public itemIDCounterChange = new EventEmitter<number>();

  public getNextItemID() {
    this.itemIDCounter++;
    this.emitInZone(this.itemIDCounterChange, this.itemIDCounter);
    return this.itemIDCounter - 1;
  }

  private get rowHeight(): number {
    return AudioViewerLayout.getRowHeight(this._settings);
  }

  constructor() {
    this.shortcutsManager = new ShortcutManager();
    this._boundaryDragging = new Subject<{
      status: 'started' | 'stopped' | 'dragging';
      id: number;
      shiftPressed?: boolean;
    }>();
    this.playheadController = new PlayheadController(this.ngZone, () => ({
      settings: this._settings,
      audioChunk: this.audioChunk,
      audioTCalculator: this.audioTCalculator,
      playCursor: this.playcursor,
      playHeadNode: this.canvasElements.playHead,
      playHeadLayer: this.layers?.playhead,
      innerWidth: this._innerWidth,
      audioPxWidth: this.audioPxW,
    }));
  }

  private emitInZone<T>(subject: EventEmitter<T> | Subject<T>, value: T) {
    if (subject.observed) {
      if (NgZone.isInAngularZone()) {
        subject.next(value);
      } else {
        this.ngZone.run(() => {
          subject.next(value);
        });
      }
    }
  }

  private rebuildSegmentIndexMap() {
    this.segmentIndexById.clear();
    const items = this.currentLevel?.items;
    if (!items) {
      return;
    }
    for (let i = 0; i < items.length; i++) {
      this.segmentIndexById.set(items[i].id, i);
    }
  }

  private getSegmentIndexById(id: number): number {
    const cached = this.segmentIndexById.get(id);
    if (cached !== undefined && this.currentLevel?.items[cached]?.id === id) {
      return cached;
    }
    this.rebuildSegmentIndexMap();
    return this.segmentIndexById.get(id) ?? -1;
  }

  public initialize(
    stageWidth: number | undefined,
    stageHeight: number | undefined,
    container: HTMLDivElement | undefined,
    audioChunk: AudioChunk | undefined,
  ) {
    if (stageWidth && stageHeight && container && this.renderer) {
      if (this.audioChunk !== audioChunk) {
        this.lastWaveformCacheKey = '';
      }
      this.konvaContainer = container;
      this.audioChunk = audioChunk;
      this.updateSize(stageWidth, stageHeight);
      const optionalScrollbarWidth = this.settings.scrollbar.enabled ? this.settings.scrollbar.width : 0;
      this._innerWidth = this.size!.width - (this.settings.margin.left + this.settings.margin.right) - optionalScrollbarWidth;
      this.settings.pixelPerSec = this.getPixelPerSecond(this.secondsPerLine);

      if (!this.settings.multiLine && this.size) {
        this.settings.lineheight = this.size.height - this.settings.margin.top - this.settings.margin.bottom;
      }

      this.ngZone.runOutsideAngular(() => {
        if (!this.stage) {
          this.stage = new Konva.Stage({
            container,
            width: this.size!.width,
            height: this.size!.height,
          });
          this.initializeLayers();

          if (this.layers) {
            this.stage.add(
              this.layers.background,
              this.layers.overlay,
              this.layers.selection,
              this.layers.boundaries,
              this.layers.playhead,
              this.layers.mouseCaret,
              this.layers.scrollBars,
            );
          }
        } else {
          this.stage.width(this.size!.width);
          this.stage.height(this.size!.height);
        }

        this.updateViewPort();
        this.removeEventListenersFromContainer(container);
        this.addEventListenersForContainer(container);
        this.initializeStageContainer();
      });

      this.shortcutsManager.clearShortcuts();
      this.shortcutsManager.registerShortcutGroup(this.settings.shortcuts);
    }
  }

  private showOnlyLinesInViewport() {
    if (this.viewport && this.lineNodes.length > 0) {
      const canCache = this.settings.multiLine && this.settings.cropping !== 'circle';
      for (let i = 0; i < this.lineNodes.length; i++) {
        const line = this.lineNodes[i];
        const visible = this.isVisibleInView(line.x(), line.y(), line.width(), line.height());
        if (line.visible() !== visible) {
          line.visible(visible);
        }
        if (canCache) {
          if (visible && !line.isCached() && line.width() > 0 && line.height() > 0) {
            line.cache({
              x: -1,
              y: -1,
              width: line.width() + 2,
              height: line.height() + 2,
              pixelRatio: window.devicePixelRatio || 1,
            });
          } else if (!visible && line.isCached()) {
            line.clearCache();
          }
        }
      }
    }
  }

  private invalidateWaveformLineCaches() {
    for (let i = 0; i < this.lineNodes.length; i++) {
      if (this.lineNodes[i].isCached()) {
        this.lineNodes[i].clearCache();
      }
    }
    this.showOnlyLinesInViewport();
  }

  /**
   * apply changes from custom change detection. Only items relevant because audioviewer can only view one level at the same time.
   */
  public applyChanges(changes: AnnotationChange[], oldAnnotation: OctraAnnotation<ASRContext, OctraAnnotationSegment>) {
    this.rebuildSegmentIndexMap();

    const affectedIds = new Set<number>();
    const removedIds = new Set<number>();
    const currentLevel = this.currentLevel as OctraAnnotationSegmentLevel<OctraAnnotationSegment> | undefined;

    const addWithNeighbours = (id: number) => {
      if (!currentLevel) {
        return;
      }
      affectedIds.add(id);
      const idx = this.getSegmentIndexById(id);
      if (idx > -1) {
        const rightNeighbour = currentLevel.getRightSibling(idx);
        if (rightNeighbour) {
          affectedIds.add(rightNeighbour.id);
        }
        const leftNeighbour = currentLevel.getLeftSibling(idx);
        if (leftNeighbour) {
          affectedIds.add(leftNeighbour.id);
        }
      }
    };

    for (const change of changes) {
      if (change.type === 'change' && change.item?.new) {
        addWithNeighbours(change.item.new.id);
      } else if (change.type === 'add' && change.item?.new) {
        addWithNeighbours(change.item.new.id);
      } else if (change.type === 'remove' && change.item?.old) {
        removedIds.add(change.item.old.id);
        const oldLevel = oldAnnotation?.currentLevel as OctraAnnotationSegmentLevel<OctraAnnotationSegment> | undefined;
        if (oldLevel) {
          const oldIdx = oldLevel.items.findIndex((a) => a.id === change.item!.old!.id);
          const oldLeft = oldIdx > -1 ? (oldLevel.getLeftSibling(oldIdx) as OctraAnnotationSegment | undefined) : undefined;
          if (oldLeft) {
            addWithNeighbours(oldLeft.id);
          }
        }
      }
    }

    this.ngZone.runOutsideAngular(() => {
      for (const id of removedIds) {
        this.removeSegmentFromCanvas(id);
      }
      for (const id of affectedIds) {
        if (!removedIds.has(id)) {
          this.removeSegmentFromCanvas(id);
          this.addNewSegmentOnCanvas(id);
        }
      }

      if (this.currentLevel && oldAnnotation && this.currentLevel.id !== oldAnnotation.currentLevel.id) {
        this.refresh();
      }

      this.bringTimeStampsToFront();
      this.layers?.overlay.batchDraw();
      this.layers?.boundaries.batchDraw();
    });
  }

  private bringTimeStampsToFront() {
    if (this.timeStampShape && this.timeStampShape.getParent()) {
      this.timeStampShape.moveToTop();
    }
  }

  public getPixelPerSecond(secondsPerLine: number) {
    if (this.innerWidth !== undefined) {
      if (secondsPerLine !== undefined && secondsPerLine > 0) {
        if (this.audioChunk?.time && this.audioChunk.time.duration.seconds > 0 && this.audioChunk.time.duration.seconds < secondsPerLine) {
          return this.innerWidth / this.audioChunk.time.duration.seconds;
        }
        return this.innerWidth / secondsPerLine;
      } else {
        console.error(`secondsPerLine is undefined or <= 0!`);
      }
      return this.innerWidth / 5;
    }
    return 0;
  }

  onResize = async (newWidth?: number, newHeight?: number) => {
    try {
      if (
        this.audioChunk !== undefined &&
        this.currentLevel &&
        this.stage !== undefined &&
        newWidth &&
        newHeight &&
        this.currentLevel.items.length > 0
      ) {
        const playpos = this.audioChunk?.absolutePlayposition.clone();
        const drawnSelection = this.drawnSelection?.clone();
        const previousViewportY = this.viewport?.y ?? 0;

        this.initialize(newWidth, newHeight, this.konvaContainer, this.audioChunk);
        this.settings.pixelPerSec = this.getPixelPerSecond(this.secondsPerLine);
        await this.initializeSettings();
        this.initializeView();

        if (this.audioChunk !== undefined) {
          if (!this.audioChunk.isPlaying) {
            this.audioChunk.absolutePlayposition = playpos.clone();
          }
          this.drawnSelection = drawnSelection;
        }

        this.scrollToAbsY(previousViewportY);
        this.bringTimeStampsToFront();
        this.drawWholeSelection();
        this.playheadController.syncImmediate(true);
      }
    } catch (e) {
      console.error(e);
    }
  };

  public initializeView() {
    if (this.currentLevel && this.currentLevel.items.length > 0 && this.stage && this.size?.height && this.layers) {
      this.ngZone.runOutsideAngular(() => {
        if (!this.stage || !this.size?.height || !this.layers) {
          return;
        }

        // Stop any running playhead animation before rebuilding layers
        this.playheadController.stop();

        this.stage.height(this.size.height);

        // Destroy (not just remove) all children to release Konva internal listeners & caches
        for (const [, layer] of Object.entries(this.layers)) {
          layer.destroyChildren();
          layer.y(0);
        }

        // Reset direct node caches
        this.lineNodes = [];
        this.selectionRectNodes = [];
        this.segmentNodes.clear();
        this.boundaryNodes.clear();
        this.segmentsRootGroup = undefined;
        this.overlayRootContainer = undefined;
        this.boundaryRootContainer = undefined;
        this.timeStampShape = undefined;
        this.canvasElements.lastLine = undefined;
        this.canvasElements.scrollBar = undefined;
        this.canvasElements.scrollbarSelector = undefined;
        this.lastDrawnSelectionKey = '';
        this.updateViewPort();

        if (this.settings.cropping === 'circle' && this.innerWidth !== undefined) {
          this.settings.lineheight = this.innerWidth;
          const circleWidth = this.innerWidth - 5;
          this.croppingData = {
            x: circleWidth / 2 + 2 + this.settings.margin.left,
            y: circleWidth / 2 + 2 + this.settings.margin.top,
            radius: circleWidth / 2,
          };
        }

        const rowH = this.rowHeight;
        const addSingleLineOnly = () => {
          if (this.innerWidth !== undefined) {
            const line = this.createLine(new Size(this.innerWidth, this.settings.lineheight), new Position(this.settings.margin.left, 0), 0);
            line.listening(false);
            this.layers?.background.add(line);
            this.lineNodes.push(line);
            this.canvasElements.lastLine = line;
          }
        };

        if (this.settings.multiLine && this.audioChunk!.time!.duration.seconds > this.secondsPerLine) {
          let lineWidth = this.innerWidth;

          if (lineWidth !== undefined && lineWidth > 0) {
            const numOfLines = Math.ceil(this.AudioPxWidth / lineWidth);
            let y = 0;
            if (numOfLines > 1) {
              let drawnWidth = 0;
              for (let i = 0; i < numOfLines - 1; i++) {
                const line = this.createLine(new Size(lineWidth, this.settings.lineheight), new Position(this.settings.margin.left, y), i);
                line.listening(false);
                line.visible(this.isVisibleInView(line.x(), line.y(), line.width(), line.height()));

                this.layers.background.add(line);
                this.lineNodes.push(line);
                y += rowH;
                this.canvasElements.lastLine = line;
                drawnWidth += lineWidth;
              }
              // add last line
              lineWidth = this.AudioPxWidth - drawnWidth;
              if (lineWidth > 0) {
                const line = this.createLine(
                  new Size(lineWidth, this.settings.lineheight),
                  new Position(this.settings.margin.left, y),
                  numOfLines - 1,
                );
                line.listening(false);
                line.visible(this.isVisibleInView(line.x(), line.y(), line.width(), line.height()));
                this.layers.background.add(line);
                this.lineNodes.push(line);
                this.canvasElements.lastLine = line;
              }
            } else {
              addSingleLineOnly();
            }
          } else {
            addSingleLineOnly();
          }
        } else {
          addSingleLineOnly();
        }

        // Cache currently visible multiline waveform groups for fast scrolling
        this.showOnlyLinesInViewport();

        // Initialize segments, timestamps, and boundaries
        this.updateAllSegments(true);

        // Initialize dedicated selection layer (separate from overlay so selection drags never redraw segments/transcripts)
        let y = 0;
        let lineWidth = this.innerWidth!;
        const numOfLines = Math.max(1, this.getNumberOfLines());

        let drawnWidth = 0;
        const selectionGroup = new Konva.Group({
          name: 'line-selections',
          listening: false,
        });

        for (let i = 0; i < numOfLines - 1; i++) {
          const selectElem = this.createLineSelectionGroup(
            new Size(lineWidth, this.settings.lineheight),
            new Position(this.settings.margin.left, y),
          );
          selectionGroup.add(selectElem);
          y += rowH;
          drawnWidth += lineWidth;
        }

        // add last line selection
        lineWidth = this.AudioPxWidth - drawnWidth;
        if (lineWidth > 0) {
          const selectElem = this.createLineSelectionGroup(
            new Size(lineWidth, this.settings.lineheight),
            new Position(this.settings.margin.left, y),
          );
          selectionGroup.add(selectElem);
        }

        this.layers.selection.add(selectionGroup);

        // Playhead on its own dedicated layer
        this.canvasElements.playHead = this.createLinePlayCursor();
        if (this.settings.cropping === 'circle' && this.croppingData !== undefined) {
          const playHeadCropGroup = this.createCropContainer();
          if (this.settings.selection.enabled) {
            playHeadCropGroup.add(this.canvasElements.playHead);
          }
          this.layers.playhead.add(playHeadCropGroup);
        } else if (this.settings.selection.enabled) {
          this.layers.playhead.add(this.canvasElements.playHead);
        }
        this.playheadController.attach(this.layers.playhead);

        // Mouse caret on its own dedicated layer
        this.canvasElements.mouseCaret = this.createLineMouseCaret();
        if (this.settings.cropping === 'circle' && this.croppingData !== undefined) {
          const caretCropGroup = this.createCropContainer();
          this.canvasElements.mouseCaret.position({
            x: this.croppingData.radius + 2,
            y: 2,
          });
          caretCropGroup.add(this.canvasElements.mouseCaret);
          this.layers.mouseCaret.add(caretCropGroup);
        } else {
          this.layers.mouseCaret.add(this.canvasElements.mouseCaret);
        }

        if (this.settings.scrollbar.enabled) {
          this.canvasElements.scrollBar = this.createScrollBar();
          if (this.canvasElements?.scrollBar !== undefined) {
            this.layers.scrollBars.add(this.canvasElements.scrollBar);
          }
        }

        this.playheadController.syncImmediate(false);
        this.stage.batchDraw();
      });

      this.emitInZone(this.onInitialized, undefined);
    } else {
      console.error(`transcriptionLevel is undefined`);
    }
  }

  public updateLines = () => {
    if (this.layers?.background && this.layers?.selection && this.innerWidth !== undefined) {
      this.ngZone.runOutsideAngular(() => {
        const lines = this.lineNodes;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const isLastMultiLine = lines.length > 1 && i === lines.length - 1;
          const targetWidth = isLastMultiLine ? this.AudioPxWidth % this.innerWidth! : this.innerWidth!;
          line.width(targetWidth);

          const geometrics = line.getChildren();
          for (let j = 0; j < geometrics.length; j++) {
            geometrics[j].width(targetWidth);
          }

          if (line.isCached()) {
            line.clearCache();
          }
          line.visible(this.isVisibleInView(line.x(), line.y(), line.width(), line.height()));
        }

        if (this.canvasElements.scrollBar) {
          this.canvasElements.scrollBar.x(this.innerWidth! + this.settings.margin.left);
        }
        this.layers?.background.batchDraw();
        this.layers?.scrollBars.batchDraw();
      });
    }
  };

  private updateViewPort() {
    if (this.size && this.layers?.background) {
      this.viewport = {
        x: Math.abs(this.layers.background.x()),
        y: Math.abs(this.layers.background.y()),
        width: this.size.width,
        height: this.size.height,
      };
    }
  }

  public scrollToAbsY(absY: number) {
    if (this.canvasElements?.lastLine !== undefined) {
      const totalHeight = this.canvasElements.lastLine.y() + this.canvasElements.lastLine.height();
      if (totalHeight > 0) {
        const clampedAbsY = Math.max(0, Math.min(absY, Math.max(0, totalHeight - (this.size?.height ?? 0))));
        const deltaY = clampedAbsY / totalHeight;
        this.scrollWithDeltaY(-deltaY);

        if (this.canvasElements.scrollbarSelector && this.canvasElements.scrollBar) {
          const barHeight = this.canvasElements.scrollBar.height();
          const maxSelectorY = Math.max(0, barHeight - this.canvasElements.scrollbarSelector.height());
          const targetY = Math.max(0, Math.min(deltaY * barHeight, maxSelectorY));
          if (this.canvasElements.scrollbarSelector.y() !== targetY) {
            this.canvasElements.scrollbarSelector.y(targetY);
            this.ngZone.runOutsideAngular(() => {
              this.layers?.scrollBars.batchDraw();
            });
          }
        }
      }
    }
  }

  public scrollToUnit(id: number) {
    if (!this.currentLevel?.items?.length || !this.audioTCalculator || !this._innerWidth || !this.viewport) {
      return;
    }

    const unitIndex = this.getSegmentIndexById(id);
    const resolvedIndex = unitIndex > -1 ? unitIndex : 0;
    const leftNeighbour = resolvedIndex > 0 ? (this.currentLevel.items[resolvedIndex - 1] as OctraAnnotationSegment) : undefined;
    const maxRows = Math.ceil(this.audioTCalculator.audioPxWidth / this._innerWidth);
    const rowH = this.rowHeight;
    const maxAbsY = maxRows * rowH;
    let calculatedAbsY = 0;

    if (leftNeighbour && maxAbsY > 0) {
      const absXUnit = this.audioTCalculator.samplestoAbsX(leftNeighbour.time);
      const rowIndex = Math.floor(absXUnit / this._innerWidth);
      const absY = rowIndex * rowH;
      calculatedAbsY = absY + this.viewport.height > maxAbsY && this.viewport.height < maxAbsY ? maxAbsY - this.viewport.height : absY;
    }

    this.scrollToAbsY(calculatedAbsY);
    if (this.canvasElements.scrollbarSelector && maxAbsY > 0) {
      const maxSelectorY = Math.max(0, this.viewport.height - this.canvasElements.scrollbarSelector.height());
      const targetSelectorY = Math.max(0, Math.min((calculatedAbsY / maxAbsY) * this.viewport.height, maxSelectorY));
      this.canvasElements.scrollbarSelector.y(targetSelectorY);
      this.ngZone.runOutsideAngular(() => {
        this.layers?.scrollBars.batchDraw();
      });
    }
  }

  async onSecondsPerLineChanged(secondsPerLine: number) {
    try {
      this.secondsPerLine = secondsPerLine;
      this.settings.pixelPerSec = this.getPixelPerSecond(this.secondsPerLine);
      this.lastWaveformCacheKey = '';
      await this.initializeSettings();
      this.initializeView();
    } catch (error) {
      console.error(error);
    }
  }

  private createCropContainer(id?: string): Group {
    return new Konva.Group({
      id,
      clipFunc: (ctx) => {
        if (this.croppingData !== undefined) {
          ctx.arc(this.croppingData.x, this.croppingData.y, this.croppingData.radius, 0, Math.PI * 2, false);
        }
      },
    });
  }

  public onPlaybackStarted() {
    this.playheadController.start();
  }

  public onPlaybackPaused() {
    this.playheadController.stop();
  }

  public onPlaybackStopped() {
    this.playheadController.stop();
    this.playheadController.syncImmediate(true);
  }

  public onPlaybackEnded() {
    this.playheadController.stop();
    this.playheadController.syncImmediate(true);
  }

  private createLineBackground(line: Konva.Group, size: Size) {
    const container = new Konva.Rect({
      fill: this.settings.backgroundcolor,
      width: size.width,
      height: size.height,
      transformsEnabled: 'position',
      perfectDrawEnabled: false,
      shadowForStrokeEnabled: false,
      listening: false,
    });
    line.add(container);
  }

  private createLineBorder(line: Konva.Group, size: Size) {
    const frame = new Konva.Rect({
      stroke: this.settings.frame.color,
      strokeWidth: 1,
      width: size.width,
      height: size.height,
      transformsEnabled: 'position',
      perfectDrawEnabled: false,
      shadowForStrokeEnabled: false,
      listening: false,
    });
    line.add(frame);
  }

  private createLineSelection(line: Konva.Group, size: Size): Konva.Rect {
    const frame = new Konva.Rect({
      name: 'selection',
      opacity: 0.2,
      fill: this.settings.selection.color,
      width: 0,
      height: size.height,
      transformsEnabled: 'position',
      perfectDrawEnabled: false,
      shadowForStrokeEnabled: false,
      listening: false,
    });
    line.add(frame);
    return frame;
  }

  private createLineGrid(line: Konva.Group, size: Size) {
    const frame = new Konva.Shape({
      opacity: 0.2,
      stroke: this.settings.grid.color,
      strokeWidth: 1,
      width: size.width,
      height: size.height,
      sceneFunc: this.sceneFuncGrid,
      transformsEnabled: 'position',
      perfectDrawEnabled: false,
      shadowForStrokeEnabled: false,
      listening: false,
    });
    line.add(frame);
  }

  private sceneFuncGrid = (context: Konva.Context, shape: Konva.Shape) => {
    if (this.layers !== undefined && this.stage !== undefined && this.audioManager !== undefined && this.audioTCalculator !== undefined) {
      const pxPerSecond = Math.round(this.audioTCalculator.samplestoAbsX(new SampleUnit(this.audioManager.sampleRate, this.audioManager.sampleRate)));

      if (pxPerSecond >= 5) {
        const timeLineHeight = this.settings.timeline.enabled ? this.settings.timeline.height : 0;
        const vZoom = Math.round((this.settings.lineheight - timeLineHeight) / this.grid.horizontalLines);

        if (pxPerSecond > 0 && vZoom > 0) {
          const maxWidth = shape.width() - (this.settings.margin.left + this.settings.margin.right);
          const maxHeight = this.settings.lineheight - timeLineHeight;

          context.beginPath();
          for (let y = Math.round(vZoom / 2); y < maxHeight; y += vZoom) {
            context.moveTo(0, y);
            context.lineTo(maxWidth, y);
          }
          for (let x = pxPerSecond; x < maxWidth; x += pxPerSecond) {
            context.moveTo(x, 0);
            context.lineTo(x, maxHeight);
          }
          context.stroke();
          context.fillStrokeShape(shape);
        }
      }
    }
  };

  private createLinePlayCursor() {
    const group = new Konva.Group({
      name: 'playhead',
      x: this.settings.margin.left - this.settings.playcursor.width / 2,
      y: 0,
      transformsEnabled: 'position',
      listening: false,
    });

    const frame = new Konva.Rect({
      fill: this.settings.playcursor.color,
      width: this.settings.playcursor.width,
      height: this.settings.lineheight,
      opacity: 0.25,
      transformsEnabled: 'position',
      perfectDrawEnabled: false,
      shadowForStrokeEnabled: false,
      listening: false,
    });

    const caret = new Konva.Line({
      points: [this.settings.playcursor.width / 2, 0, this.settings.playcursor.width / 2, this.settings.lineheight],
      stroke: 'black',
      strokeWidth: 2,
      transformsEnabled: 'position',
      perfectDrawEnabled: false,
      shadowForStrokeEnabled: false,
      listening: false,
    });

    group.add(frame);
    group.add(caret);

    return group;
  }

  private createLine(size: Size, position: Position, lineNum: number): Konva.Group {
    const result = new Konva.Group({
      name: 'line',
      x: position.x,
      y: position.y,
      width: size.width,
      height: size.height,
      transformsEnabled: 'position',
      listening: false,
    });

    let lineGroup = result;

    if (this.settings.cropping === 'circle' && this.innerWidth !== undefined) {
      lineGroup = this.createCropContainer();
      size = new Size(this.innerWidth, this.innerWidth);
    }

    this.createLineBackground(lineGroup, size);
    this.createLineGrid(lineGroup, size);
    this.createLineSignal(lineGroup, size, lineNum);
    this.createLineBorder(lineGroup, size);

    if (this.settings.cropping === 'circle' && this.croppingData !== undefined) {
      const shadowCircle = new Konva.Circle({
        stroke: '#555555',
        strokeWidth: 1,
        x: this.croppingData.x,
        y: this.croppingData.y,
        radius: this.croppingData.radius,
        shadowColor: 'gray',
        shadowEnabled: true,
        shadowBlur: 5,
        shadowOffset: { x: 2.5, y: 0 },
        shadowOpacity: 1,
        listening: false,
      });
      result.add(shadowCircle);
      result.add(lineGroup);
      const borderedCircle = new Konva.Circle({
        stroke: '#555555',
        strokeWidth: 1,
        x: this.croppingData.x,
        y: this.croppingData.y,
        radius: this.croppingData.radius,
        listening: false,
      });
      result.add(borderedCircle);
    }

    return result;
  }

  private createLineSelectionGroup(size: Size, position: Position): Konva.Group {
    const result = new Konva.Group({
      name: 'line-selection',
      x: position.x,
      y: position.y,
      width: size.width,
      height: size.height,
      transformsEnabled: 'position',
      listening: false,
    });

    let lineGroup = result;

    if (this.settings.cropping === 'circle' && this.innerWidth !== undefined) {
      lineGroup = this.createCropContainer();
      size = new Size(this.innerWidth, this.innerWidth);
      result.add(lineGroup);
    }

    const selectionRect = this.createLineSelection(lineGroup, size);
    this.selectionRectNodes.push(selectionRect);

    return result;
  }

  private createLineSignal(line: Konva.Group, size: Size, lineNum: number) {
    const frame = new Konva.Shape({
      stroke: this.settings.data.color,
      strokeWidth: 1,
      width: size.width,
      height: size.height,
      sceneFunc: (context, shape) => {
        this.sceneFuncSignal(context, shape, lineNum);
      },
      transformsEnabled: 'position',
      perfectDrawEnabled: false,
      shadowForStrokeEnabled: false,
      listening: false,
    });
    line.add(frame);
  }

  private sceneFuncSignal = (context: Konva.Context, shape: Konva.Shape, lineNum: number) => {
    if (this.layers !== undefined && this.stage !== undefined && this.innerWidth && this._minmaxarray.length > 0) {
      const timeLineHeight = this.settings.timeline.enabled ? this.settings.timeline.height : 0;
      const midline = Math.round((this.settings.lineheight - timeLineHeight) / 2);
      const absXPos = lineNum * this.innerWidth;
      const zoomX = this.zoomX;
      const zoomY = this.zoomY;
      const roundValues = this.settings.roundValues;
      const mm = this._minmaxarray;
      const mmLen = mm.length;
      const width = shape.width();

      const firstVal = absXPos < mmLen ? mm[absXPos] : 0;
      context.beginPath();
      context.moveTo(0, midline - firstVal * zoomY);

      for (let x = 0; x < width; x++) {
        const idx = x + absXPos;
        const val = idx < mmLen ? mm[idx] : 0;
        const rawX = x * zoomX;
        const rawY = midline - val * zoomY;
        const xDraw = roundValues ? Math.round(rawX) : rawX;
        const yDraw = roundValues ? Math.round(rawY) : rawY;

        if (!Number.isNaN(yDraw) && !Number.isNaN(xDraw)) {
          context.lineTo(xDraw, yDraw);
        } else {
          context.lineTo(x, midline);
        }
      }

      context.strokeShape(shape);
    }
  };

  public updatePlayCursor = () => {
    this.playheadController.syncImmediate(false);
  };

  updateAllSegments(clearAll = false) {
    this.ngZone.runOutsideAngular(() => {
      if (
        !this.innerWidth ||
        this.audioManager === undefined ||
        this.layers === undefined ||
        this.layers.overlay === undefined ||
        !this.currentLevel ||
        this.currentLevel.items.length === 0 ||
        this.audioChunk === undefined ||
        !this.viewport ||
        !this.size ||
        this.audioTCalculator === undefined
      ) {
        return;
      }

      if (clearAll || !this.segmentsRootGroup) {
        // Clean full rebuild of overlay segments & timestamps (destroying nodes, no zombie groups)
        this.layers.overlay.destroyChildren();
        this.segmentNodes.clear();
        this.timeStampShape = undefined;

        let root: Konva.Group | Konva.Layer = this.layers.overlay;
        if (this.settings.cropping === 'circle' && !this.settings.multiLine) {
          const cropGroup = this.createCropContainer();
          this.layers.overlay.add(cropGroup);
          root = cropGroup;
        }
        this.overlayRootContainer = root;

        this.segmentsRootGroup = new Konva.Group({
          name: 'segments',
          listening: false,
        });
        root.add(this.segmentsRootGroup);

        this.ensureTimeStampsShape();
        this.syncVisibleSegments();
        this.drawAllBoundaries();
      } else {
        // Incremental viewport sync (used on scroll / refresh) — reuses existing groups & boundaries
        this.ensureTimeStampsShape();
        this.syncVisibleSegments();
        this.updateBoundaryVisibility();
      }

      this.bringTimeStampsToFront();
      this.layers.overlay.batchDraw();
      this.layers.boundaries.batchDraw();
    });
  }

  private ensureTimeStampsShape() {
    if (!this.settings.showTimePerLine || !this.layers?.overlay || !this.innerWidth || !this.size) {
      return;
    }

    if (!this.timeStampShape || !this.timeStampShape.getParent()) {
      const numOfLines = Math.max(1, this.getNumberOfLines());
      this.timeStampShape = new Konva.Shape({
        id: 'timeStamps',
        width: this.innerWidth - 10,
        height: this.size.height,
        x: 5,
        y: 5,
        fontSize: 10,
        fontFamily: 'Arial',
        transformsEnabled: 'position',
        perfectDrawEnabled: false,
        shadowForStrokeEnabled: false,
        listening: false,
        sceneFunc: (context, shape) => {
          this.timeLabelSceneFunction(numOfLines, context, shape);
        },
      });
      this.layers.overlay.add(this.timeStampShape);
    }
  }

  /**
   * Synchronizes segment Konva nodes with the current viewport in O(visible):
   * - Destroys segments that scrolled out of view
   * - Creates only newly visible segments
   * - Never creates duplicate `.segments` wrapper groups
   */
  private syncVisibleSegments() {
    if (
      !this.innerWidth ||
      !this.audioManager ||
      !this.layers?.overlay ||
      !this.currentLevel ||
      this.currentLevel.items.length === 0 ||
      !this.audioChunk ||
      !this.viewport ||
      !this.audioTCalculator ||
      !this.segmentsRootGroup
    ) {
      return;
    }

    const numOfLines = Math.max(1, this.getNumberOfLines());
    const segments = this.currentLevel.items as OctraAnnotationSegment[];
    const { startIndex, endIndex } = getSegmentsOfRange(segments, this.audioChunk.time.start.clone(), this.audioChunk.time.end.clone());

    if (startIndex < 0 || endIndex < 0 || endIndex < startIndex) {
      return;
    }

    const rowH = this.rowHeight;
    const chunkStart = this.audioChunk.time.start;
    const chunkDuration = this.audioChunk.time.duration;
    const visibleIds = new Set<number>();
    const newShapes: Group[] = [];

    for (let i = startIndex; i <= endIndex; i++) {
      try {
        const segment = segments[i];
        const beginTime = i > 0 ? segments[i - 1].time : this.audioManager.createSampleUnit(0);
        const start = beginTime.sub(chunkStart);
        const end = segment.time.sub(chunkStart);
        const absXStart = this.audioTCalculator.samplestoAbsX(start, chunkDuration);
        const absXEnd = this.audioTCalculator.samplestoAbsX(end, chunkDuration);

        const yStart =
          (this.innerWidth < this.AudioPxWidth && this.settings.multiLine ? Math.max(0, Math.floor(absXStart / this.innerWidth)) : 0) * rowH;
        const yEnd =
          (this.innerWidth < this.AudioPxWidth && this.settings.multiLine ? Math.max(0, Math.ceil(absXEnd / this.innerWidth)) : 0) * rowH;
        const height = yEnd - yStart === 0 ? this.settings.lineheight : yEnd - yStart;

        if (this.isVisibleInView(0, yStart, this.innerWidth, height)) {
          visibleIds.add(segment.id);
          if (!this.segmentNodes.has(segment.id)) {
            const createdShapes = this.createSegmentOnCanvas(
              numOfLines,
              {
                index: i,
                segment,
              },
              { start: startIndex, end: endIndex },
            );
            if (createdShapes) {
              this.segmentNodes.set(segment.id, createdShapes.overlayGroup);
              newShapes.push(createdShapes.overlayGroup);
            }
          }
        }
      } catch (e) {
        console.error(e);
      }
    }

    // Remove segments that are no longer visible
    for (const [segId, node] of this.segmentNodes.entries()) {
      if (!visibleIds.has(segId)) {
        node.destroy();
        this.segmentNodes.delete(segId);
      }
    }

    if (newShapes.length > 0) {
      this.segmentsRootGroup.add(...newShapes);
    }
  }

  private updateBoundaryVisibility() {
    if (!this.viewport || this.boundaryNodes.size === 0 || !this.settings.multiLine) {
      return;
    }
    for (const [, line] of this.boundaryNodes.entries()) {
      const pts = line.points();
      const bx = pts[0] ?? 0;
      const by = pts[1] ?? 0;
      const visible = this.isVisibleInView(bx, by, this.settings.boundaries.width, this.settings.lineheight);
      if (line.visible() !== visible) {
        line.visible(visible);
      }
    }
  }

  drawAllBoundaries() {
    if (
      this.audioManager !== undefined &&
      this.layers !== undefined &&
      this.layers.boundaries !== undefined &&
      this.currentLevel &&
      this.innerWidth &&
      this.currentLevel.items.length > 0 &&
      this.audioChunk !== undefined &&
      this.audioTCalculator !== undefined
    ) {
      if (!this.settings.boundaries.enabled) {
        return;
      }

      const { startIndex, endIndex } = getSegmentsOfRange(
        this.currentLevel.items as OctraAnnotationSegment[],
        this.audioChunk.time.start.clone(),
        this.audioChunk.time.end.clone(),
      );
      const segments = this.currentLevel.items as OctraAnnotationSegment[];
      const rowH = this.rowHeight;
      const durationSamples = this.audioManager.resource.info.duration.samples;

      const boundariesToDraw: {
        x: number;
        y: number;
        num: number;
        id: number;
      }[] = [];

      for (let i = startIndex; i <= endIndex; i++) {
        try {
          const segment = segments[i];
          if (segment.time.samples !== durationSamples && segment.time.samples <= durationSamples) {
            const pos = this.computeBoundaryPosition(segment, rowH);
            if (pos) {
              boundariesToDraw.push({
                x: pos.x,
                y: pos.y,
                num: i,
                id: segment.id,
              });
            }
          }
        } catch (e) {
          console.error(e);
        }
      }

      this.ngZone.runOutsideAngular(() => {
        this.layers!.boundaries.destroyChildren();
        this.boundaryNodes.clear();
        this.boundaryRootContainer = undefined;
        this.drawNewBoundaries(boundariesToDraw);
        this.updateBoundaryVisibility();
        this.layers!.boundaries.batchDraw();
      });
    }
  }

  private computeBoundaryPosition(segment: OctraAnnotationSegment, rowH = this.rowHeight): { x: number; y: number } | undefined {
    if (!this.audioChunk || !this.audioTCalculator || !this.innerWidth) {
      return undefined;
    }
    const start = segment.time.sub(this.audioChunk.time.start);
    const absX = this.audioTCalculator.samplestoAbsX(start, this.audioChunk.time.duration);
    const y = (this.innerWidth < this.AudioPxWidth && this.settings.multiLine ? Math.floor(absX / this.innerWidth) : 0) * rowH;
    const relX = this.settings.multiLine ? (absX % this.innerWidth) + this.settings.margin.left : absX + this.settings.margin.left;
    return { x: relX, y };
  }

  private drawNewBoundaries(
    boundariesToDraw: {
      x: number;
      y: number;
      num: number;
      id: number;
    }[],
  ) {
    if (!this.layers || !this.settings.boundaries.enabled) {
      return;
    }

    let boundaryRoot: Group | Layer = this.boundaryRootContainer ?? this.layers.boundaries;
    if (this.settings.cropping === 'circle') {
      if (!this.boundaryRootContainer || !this.boundaryRootContainer.getParent()) {
        boundaryRoot = this.createCropContainer('boundary-root');
        this.layers.boundaries.add(boundaryRoot);
        this.boundaryRootContainer = boundaryRoot;
      }
    } else {
      boundaryRoot = this.layers.boundaries;
      this.boundaryRootContainer = boundaryRoot;
    }

    const h = this.settings.lineheight;
    const strokeWidth = this.settings.boundaries.width;
    const strokeColor = this.settings.boundaries.color;

    for (const boundary of boundariesToDraw) {
      const existing = this.boundaryNodes.get(boundary.id);
      if (existing) {
        existing.points([boundary.x, boundary.y, boundary.x, boundary.y + h]);
        if (this.settings.multiLine) {
          existing.visible(this.isVisibleInView(boundary.x, boundary.y, strokeWidth, h));
        }
        continue;
      }

      const boundaryObj = new Konva.Line({
        id: `boundary_${boundary.id}`,
        strokeWidth,
        stroke: strokeColor,
        points: [boundary.x, boundary.y, boundary.x, boundary.y + h],
        transformsEnabled: 'position',
        perfectDrawEnabled: false,
        shadowForStrokeEnabled: false,
      });
      boundaryObj.setAttr('boundaryId', boundary.id);
      if (this.settings.multiLine) {
        boundaryObj.visible(this.isVisibleInView(boundary.x, boundary.y, strokeWidth, h));
      }

      boundaryRoot.add(boundaryObj);
      this.boundaryNodes.set(boundary.id, boundaryObj);
    }
  }

  private createSegmentOnCanvas(
    numOfLines: number,
    segmentData: {
      index: number;
      segment: OctraAnnotationSegment;
    },
    segmentInterval: {
      start: number;
      end: number;
    },
  ):
    | {
        overlayGroup: Konva.Group;
      }
    | undefined {
    const { segment, index } = segmentData;

    if (
      this.innerWidth &&
      this.audioManager !== undefined &&
      this.layers !== undefined &&
      this.layers.overlay !== undefined &&
      this.currentLevel &&
      this.currentLevel.items.length > 0 &&
      this.audioChunk !== undefined &&
      this.audioTCalculator !== undefined &&
      segment !== undefined &&
      segment?.time !== undefined
    ) {
      const start = segment.time.sub(this.audioChunk.time.start);
      const absX = this.audioTCalculator.samplestoAbsX(start, this.audioChunk.time.duration);
      let beginTime = this.audioManager.createSampleUnit(0);
      const previousSegment: OctraAnnotationSegment | undefined =
        index > segmentInterval.start ? (this.currentLevel.items[index - 1] as OctraAnnotationSegment) : undefined;

      if (previousSegment && previousSegment.time !== undefined) {
        beginTime = previousSegment.time;
      }
      const beginX = this.audioTCalculator.samplestoAbsX(beginTime.sub(this.audioChunk.time.start), this.audioChunk.time.duration);
      const endX = absX;
      const lineNum1 = this.settings.multiLine && this.innerWidth < this.AudioPxWidth ? Math.max(0, Math.floor(beginX / this.innerWidth)) : 0;
      const lineNum2 = this.settings.multiLine && this.innerWidth < this.AudioPxWidth ? Math.max(0, Math.floor(endX / this.innerWidth)) : 0;

      const segmentEndSamples = segment.time.samples;
      const audioChunkStartSamples = this.audioChunk.time.start.samples;
      const audioChunkEndSamples = this.audioChunk.time.end.samples;
      let overlayGroup: Konva.Group | undefined = undefined;

      if (
        (beginTime.samples >= audioChunkStartSamples && beginTime.samples <= audioChunkEndSamples) ||
        (segmentEndSamples >= audioChunkStartSamples && segmentEndSamples <= audioChunkEndSamples) ||
        (beginTime.samples <= audioChunkStartSamples && segmentEndSamples >= audioChunkEndSamples)
      ) {
        let lastI: number | undefined = 0;
        const existingNode = this.segmentNodes.get(segment.id);
        if (existingNode) {
          existingNode.destroy();
          this.segmentNodes.delete(segment.id);
        }

        const rowH = this.rowHeight;
        const segmentHeight = (lineNum2 - lineNum1 + 1) * rowH;

        overlayGroup = new Konva.Group({
          id: `segment_${segment.id}`,
          name: 'segment',
          listening: false,
        });

        const overlaySegment = new Konva.Shape({
          x: this.settings.margin.left,
          y: lineNum1 * rowH,
          fontFamily: 'Arial',
          fontSize: 9,
          width: this.innerWidth,
          height: segmentHeight,
          transformsEnabled: 'position',
          perfectDrawEnabled: false,
          shadowForStrokeEnabled: false,
          listening: false,
          sceneFunc: (context, shape) => {
            this.sceneFuncOverlay(context, shape, segment, numOfLines, segmentInterval, {
              start: lineNum1,
              end: lineNum2,
            });
          },
        });

        overlayGroup.add(overlaySegment);

        if (this.settings.showTranscripts) {
          const textBackground = new Konva.Shape({
            opacity: 0.75,
            x: this.settings.margin.left,
            y: 0,
            width: this.innerWidth,
            height: segmentHeight,
            transformsEnabled: 'position',
            perfectDrawEnabled: false,
            shadowForStrokeEnabled: false,
            listening: false,
            sceneFunc: (context: Konva.Context, shape: Konva.Shape) => {
              this.sceneFuncTranscripts(
                context,
                shape,
                segmentInterval,
                segment,
                {
                  from: lineNum1,
                  to: lineNum2,
                },
                numOfLines,
              );
            },
          });

          overlayGroup.add(textBackground);
          const segmentText = new Konva.Shape({
            fill: 'black',
            fontFamily: 'Arial',
            fontSize: 11,
            listening: false,
            perfectDrawEnabled: false,
            shadowForStrokeEnabled: false,
            x: this.settings.margin.left,
            y: 0,
            transformsEnabled: 'position',
            sceneFunc: (context) => {
              if (this.currentLevel && this.currentLevel.items.length > 0 && this.audioManager) {
                const segIndex = this.getSegmentIndexById(segment.id);
                if (segIndex < 0) {
                  return;
                }
                const prevSeg = segIndex > segmentInterval.start ? (this.currentLevel.items[segIndex - 1] as OctraAnnotationSegment) : undefined;
                const seg = this.currentLevel.items[segIndex] as OctraAnnotationSegment;

                if (seg?.type !== 'segment') {
                  return;
                }

                const labelValue = seg.getFirstLabelWithoutName('Speaker')?.value;
                if (labelValue !== undefined && labelValue !== '') {
                  lastI = this.drawTextLabel(
                    context,
                    labelValue,
                    lineNum1,
                    lineNum2,
                    seg.time,
                    prevSeg ? prevSeg.time : this.audioManager.createSampleUnit(0),
                    lastI,
                    numOfLines,
                    seg,
                    segIndex === this.currentLevel.items.length - 1,
                  );
                }
              }
            },
          });
          overlayGroup.add(segmentText);
        }
      }

      if (overlayGroup) {
        return {
          overlayGroup,
        };
      }
    }

    return undefined;
  }

  private sceneFuncTranscripts = (
    context: Konva.Context,
    shape: Konva.Shape,
    segmentInterval: {
      start: number;
      end: number;
    },
    segment: OctraAnnotationSegment,
    lineInterval: {
      from: number;
      to: number;
    },
    numOfLines: number,
  ) => {
    if (this.currentLevel?.items && this.audioManager && this.innerWidth) {
      const segIndex = this.getSegmentIndexById(segment.id);
      if (segIndex < 0) {
        return;
      }
      const prevSeg = segIndex > segmentInterval.start ? (this.currentLevel.items[segIndex - 1] as OctraAnnotationSegment) : undefined;
      const seg = this.currentLevel.items[segIndex] as OctraAnnotationSegment;

      this.transcriptBackgroundSceneFunc(
        lineInterval,
        seg,
        segIndex === this.currentLevel.items.length - 1,
        prevSeg ? prevSeg.time : this.audioManager.createSampleUnit(0),
        numOfLines,
        context,
        shape,
      );
    }
  };

  private sceneFuncOverlay = (
    context: Konva.Context,
    shape: Konva.Shape,
    segment: OctraAnnotationSegment,
    numOfLines: number,
    segmentInterval: {
      start: number;
      end: number;
    },
    lineInterval: {
      start: number;
      end: number;
    },
  ) => {
    if (this.currentLevel?.items && this.audioManager && this.innerWidth) {
      const segIndex = this.getSegmentIndexById(segment.id);
      if (segIndex < 0) {
        return;
      }
      const seg = this.currentLevel.items[segIndex] as OctraAnnotationSegment;
      const prevSeg = segIndex > segmentInterval.start ? (this.currentLevel.items[segIndex - 1] as OctraAnnotationSegment) : undefined;
      const nextSeg = segIndex < segmentInterval.end ? (this.currentLevel.items[segIndex + 1] as OctraAnnotationSegment) : undefined;

      this.overlaySceneFunction(
        {
          from: lineInterval.start,
          to: lineInterval.end,
        },
        seg,
        nextSeg === undefined,
        prevSeg ? prevSeg.time : this.audioManager.createSampleUnit(0),
        numOfLines,
        context,
        shape,
      );
    }
  };

  /**
   * saves mouse click position
   */
  public async setMouseClickPosition(absX: number, lineNum: number, $event: Event): Promise<number | undefined> {
    if (this.audioChunk !== undefined) {
      const absXInTime = this.audioTCalculator?.absXChunktoSampleUnit(absX, this.audioChunk);

      if (
        absXInTime !== undefined &&
        this.audioManager !== undefined &&
        this.audioChunk !== undefined &&
        this.annotation?.currentLevel !== undefined &&
        this.annotation.currentLevel.items.length > 0 &&
        this.audioTCalculator !== undefined &&
        this.PlayCursor !== undefined
      ) {
        this._mouseCursor = absXInTime.clone();

        if (!this.audioManager.isPlaying) {
          if ($event.type === 'mousedown') {
            this.mouseClickPos = absXInTime.clone();
            this.audioChunk.startpos = this.mouseClickPos.clone();
            this.audioChunk.selection.start = absXInTime.clone();
            this.audioChunk.selection.end = absXInTime.clone();
            if (!this.shiftPressed) {
              this.drawnSelection = this.audioChunk.selection.clone();
            }

            if (this._dragableBoundaryID > -1) {
              const currentLevel = this.currentLevel as OctraAnnotationSegmentLevel<OctraAnnotationSegment>;
              const index = this.getSegmentIndexById(this._dragableBoundaryID);

              const segmentBefore = index > -1 ? currentLevel!.getLeftSibling(index) : undefined;
              const segment = index > -1 ? (this.annotation.currentLevel.items[index] as OctraAnnotationSegment<ASRContext>) : undefined;
              const segmentAfter = index > -1 ? currentLevel!.getRightSibling(index) : undefined;

              if (
                segment?.context?.asr?.isBlockedBy === ASRQueueItemType.ASR ||
                segmentBefore?.context?.asr?.isBlockedBy === ASRQueueItemType.ASR ||
                segmentAfter?.context?.asr?.isBlockedBy === ASRQueueItemType.ASR
              ) {
                this._dragableBoundaryID = -1;
              }
            }
            this._mouseDown = true;
          } else if ($event.type === 'mouseup') {
            const wasDraggingBoundary = this._dragableBoundaryID > -1;
            const draggedId = this._dragableBoundaryID;
            const affectedIDs = this.handleBoundaryDragging(absX, absXInTime, true);

            this.overboundary = false;
            this._mouseDown = false;
            this._dragableBoundaryID = -1;

            this.emitInZone(this._boundaryDragging, {
              shiftPressed: this.shiftPressed,
              id: draggedId,
              status: 'stopped',
            });

            if (wasDraggingBoundary) {
              this.refreshSegmentsAfterBoundaryDrag(affectedIDs);
            }
          }

          return lineNum;
        } else if (this.audioManager.state === PlayBackStatus.PLAYING && $event.type === 'mouseup') {
          try {
            await this.audioChunk.stopPlayback();

            if (this.audioChunk !== undefined && this.audioTCalculator !== undefined) {
              this.audioChunk.startpos = absXInTime.clone();
              this.audioChunk.selection.end = absXInTime.clone();
              this.drawnSelection = this.audioChunk.selection.clone();
              this.PlayCursor?.changeSamples(absXInTime, this.audioTCalculator, this.audioChunk);

              this._mouseDown = false;
              this._dragableBoundaryID = -1;
            }

            return lineNum;
          } catch (e) {
            console.error(e);
          }
        }
      }
    }

    return undefined;
  }

  /**
   * Updates only the affected boundary lines and segment overlays during/after dragging
   * instead of destroying and rebuilding every Konva shape on the stage.
   */
  private refreshSegmentsAfterBoundaryDrag(affectedIDs: number[]) {
    if (affectedIDs.length === 0) {
      return;
    }

    const currentLevel = this.currentLevel as OctraAnnotationSegmentLevel<OctraAnnotationSegment> | undefined;
    if (!currentLevel) {
      return;
    }

    const segmentsToRedraw = new Set<number>();
    for (const id of affectedIDs) {
      segmentsToRedraw.add(id);
      const idx = this.getSegmentIndexById(id);
      if (idx > -1) {
        const rightSibling = currentLevel.getRightSibling(idx);
        if (rightSibling) {
          segmentsToRedraw.add(rightSibling.id);
        }
      }
    }

    this.ngZone.runOutsideAngular(() => {
      for (const id of segmentsToRedraw) {
        this.removeSegmentFromCanvas(id);
        this.addNewSegmentOnCanvas(id);
      }
      this.bringTimeStampsToFront();
      this.layers?.overlay.batchDraw();
      this.layers?.boundaries.batchDraw();
    });
  }

  handleBoundaryDragging(absX: number, absXInTime: SampleUnit, emit = false): number[] {
    let annotation = this.tempAnnotation?.clone();
    const currentLevel = annotation?.currentLevel as OctraAnnotationSegmentLevel<OctraAnnotationSegment>;
    const limitPadding = 500;
    const affectedIDs: number[] = [];

    const index = currentLevel?.items.findIndex((a) => a.id === this._dragableBoundaryID);
    if (
      annotation &&
      currentLevel &&
      index !== undefined &&
      index > -1 &&
      this.audioTCalculator &&
      this.audioChunk &&
      this.audioManager &&
      this.PlayCursor
    ) {
      const draggedItem = currentLevel.items[index];

      if (this.settings.boundaries.enabled && !this.settings.boundaries.readonly && this._dragableBoundaryID > -1) {
        const segment: OctraAnnotationSegment | undefined = draggedItem?.clone();

        if (segment) {
          if (!this.shiftPressed) {
            const previousSegment: OctraAnnotationSegment | undefined = currentLevel.getLeftSibling(index)!;
            const nextSegment: OctraAnnotationSegment | undefined = currentLevel.getRightSibling(index)!;

            let newTime = this.audioTCalculator.absXChunktoSampleUnit(absX, this.audioChunk)!;

            if (previousSegment && newTime.samples < previousSegment.time.samples + limitPadding) {
              newTime = previousSegment.time.add(this.audioManager.createSampleUnit(limitPadding));
            } else if (!previousSegment && newTime.samples < limitPadding) {
              newTime = this.audioManager.createSampleUnit(limitPadding);
            } else if (nextSegment && newTime.samples > nextSegment.time.samples - limitPadding) {
              newTime = nextSegment.time.sub(this.audioManager.createSampleUnit(limitPadding));
            }

            segment.time = newTime;
            annotation = annotation.changeCurrentItemById(segment.id, segment);
            affectedIDs.push(segment.id);

            if (emit) {
              this.emitInZone(this.currentLevelChange, {
                type: 'change',
                items: [
                  {
                    instance: segment,
                  },
                ],
              });
              this.emitInZone(this.annotationChange, annotation);
            }
          } else if (this.drawnSelection?.duration?.samples) {
            this.drawnSelection.checkSelection();
            const selStart = this.drawnSelection.start.samples;
            const selEnd = this.drawnSelection.end.samples;
            const oldSamplePosition = segment.time.samples;
            const newSamplePosition = this.audioTCalculator.absXChunktoSampleUnit(absX, this.audioChunk)?.samples;

            if (newSamplePosition !== undefined) {
              const diff = newSamplePosition - oldSamplePosition;
              const items = currentLevel.items;
              const changedItems: OctraAnnotationSegment[] = [];

              if (diff > 0 && index < items.length - 1) {
                const movableItems: OctraAnnotationSegment[] = [];
                let lastMovableIndex = -1;
                for (let i = index; i < items.length - 1; i++) {
                  if (items[i].time.samples < selEnd) {
                    movableItems.push(items[i]);
                    lastMovableIndex = i;
                  } else {
                    break;
                  }
                }

                if (movableItems.length > 0) {
                  const lastMovable = movableItems[movableItems.length - 1];
                  const nextFixed = items[lastMovableIndex + 1];
                  const maxAllowedEnd = Math.min(selEnd, nextFixed.time.samples - limitPadding);
                  const maxDiff = maxAllowedEnd - lastMovable.time.samples;
                  const effectiveDiff = Math.min(diff, maxDiff);

                  if (effectiveDiff > 0) {
                    const diffUnit = this.audioManager.createSampleUnit(effectiveDiff);
                    for (const itemToMove of movableItems) {
                      const newItem = itemToMove.clone(itemToMove.id);
                      newItem.time = itemToMove.time.add(diffUnit);
                      annotation = annotation.changeCurrentItemById(itemToMove.id, newItem);
                      changedItems.push(newItem);
                      affectedIDs.push(newItem.id);
                    }
                  }
                }
              } else if (diff < 0 && index < items.length - 1) {
                const movableItems: OctraAnnotationSegment[] = [];
                let firstMovableIndex = -1;
                for (let i = index; i >= 0; i--) {
                  if (items[i].time.samples > selStart) {
                    movableItems.unshift(items[i]);
                    firstMovableIndex = i;
                  } else {
                    break;
                  }
                }

                if (movableItems.length > 0) {
                  const firstMovable = movableItems[0];
                  const prevFixed = firstMovableIndex > 0 ? items[firstMovableIndex - 1] : undefined;
                  const minAllowedStart = Math.max(selStart, limitPadding, prevFixed ? prevFixed.time.samples + limitPadding : limitPadding);
                  const minDiff = minAllowedStart - firstMovable.time.samples;
                  const effectiveDiff = Math.max(diff, minDiff);

                  if (effectiveDiff < 0) {
                    const diffUnit = this.audioManager.createSampleUnit(effectiveDiff);
                    for (const itemToMove of movableItems) {
                      const newItem = itemToMove.clone(itemToMove.id);
                      newItem.time = itemToMove.time.add(diffUnit);
                      annotation = annotation.changeCurrentItemById(itemToMove.id, newItem);
                      changedItems.push(newItem);
                      affectedIDs.push(newItem.id);
                    }
                  }
                }
              }

              if (changedItems.length > 0 && emit) {
                this.emitInZone(this.currentLevelChange, {
                  type: 'change',
                  items: changedItems.map((a) => ({ instance: a })),
                });
                this.emitInZone(this.annotationChange, annotation);
              }
            }
          }
        }
        this.annotation = annotation;
      } else {
        this.audioChunk.selection.end = absXInTime.clone();
        this.audioChunk.selection.checkSelection();
        this.drawnSelection = this.audioChunk.selection.clone();
        this.PlayCursor.changeSamples(this.audioChunk.absolutePlayposition.clone(), this.audioTCalculator, this.audioChunk);
      }
    }

    return affectedIDs;
  }

  onKeyUp = (event: KeyboardEvent) => {
    this.shiftPressed = event.shiftKey;
    this.shortcutsManager.checkKeyEvent(event, Date.now());
  };

  /**
   * destroy this audioviewer object
   */
  public destroy() {
    this.playheadController.destroy();
    this.detachWindowDragListeners();
    this.subscrManager.destroy();

    if (this.konvaContainer) {
      this.konvaContainer.removeEventListener('keydown', this.onKeyDown);
      this.konvaContainer.removeEventListener('keyup', this.onKeyUp);
      this.konvaContainer.removeEventListener('mouseleave', this.onMouseLeave);
      this.konvaContainer.removeEventListener('mouseenter', this.onMouseEnter);
      this.konvaContainer.removeEventListener('mousemove', this.onMouseMove);
      this.konvaContainer.removeEventListener('mousedown', this.mouseChange);
      this.konvaContainer.removeEventListener('mouseup', this.mouseChange);
    }

    this.lineNodes = [];
    this.selectionRectNodes = [];
    this.segmentNodes.clear();
    this.boundaryNodes.clear();
    this.segmentIndexById.clear();
    this.segmentsRootGroup = undefined;
    this.overlayRootContainer = undefined;
    this.boundaryRootContainer = undefined;
    this.timeStampShape = undefined;

    this.stage?.destroy();
    this.stage = undefined;
    this.layers = undefined;

    this.shortcutsManager.destroy();
  }

  private onMouseEnter = () => {
    this.stage?.container().focus();
    this._focused = true;
  };

  private onMouseLeave = () => {
    this._focused = false;
  };

  /**
   * initialize settings
   */
  public initializeSettings = async () => {
    if (!this.audioManager) {
      throw new Error('Audiomanager is undefined');
    }
    if (!this.audioChunk) {
      throw new Error('AudioChunk is undefined');
    }
    if (!this._innerWidth) {
      throw new Error('Inner width is undefined');
    }

    if (this._settings.multiLine) {
      this.audioPxW = this.audioManager.resource.info.duration.seconds * this._settings.pixelPerSec;
      this.audioPxW = this.audioPxW < this._innerWidth ? this._innerWidth : this.AudioPxWidth;
    } else {
      this.audioPxW = this._innerWidth;
    }
    this.audioPxW = Math.round(this.audioPxW);

    if (this.audioPxW <= 0) {
      throw new Error(`Audio px is ${this.AudioPxWidth}`);
    }

    // initialize the default values
    this.audioTCalculator = new AudioTimeCalculator(this.audioChunk.time.duration, this.AudioPxWidth);
    this.MouseClickPos = this.audioManager.createSampleUnit(0);
    this._mouseCursor = this.audioManager.createSampleUnit(0);
    this.PlayCursor = new PlayCursor(0, new SampleUnit(0, this.audioChunk.sampleRate), this._innerWidth);
    this._drawnSelection = this.audioChunk.selection.clone();
    this._drawnSelection.end = this._drawnSelection.start.clone();
    this.lastDrawnSelectionKey = '';

    return this.afterChannelInitialized();
  };

  public async refreshComputedData(): Promise<void> {
    if (this.audioManager !== undefined && this.audioChunk !== undefined && this.audioManager.channel) {
      const start = Math.ceil(this.audioChunk.time.start.samples / this.audioManager.channelDataFactor);
      const end = Math.min(this.audioManager.channel.length, Math.ceil(this.audioChunk.time.end.samples / this.audioManager.channelDataFactor));
      const cacheKey = `${this.AudioPxWidth}:${this._settings.lineheight}:${start}:${end}:${this._settings.roundValues}:${this.audioManager.channel.length}`;

      if (this.lastWaveformCacheKey === cacheKey && this._minmaxarray.length > 0) {
        return;
      }

      this._minmaxarray = await this.computeWholeDisplayData(this.AudioPxWidth / 2, this._settings.lineheight, this.audioManager.channel, {
        start,
        end,
      });
      this.lastWaveformCacheKey = cacheKey;
    } else {
      throw new Error('audioManager or audioChunk is undefined');
    }
  }

  private isVisibleInView(x: number, y: number, width: number, height: number): boolean {
    return AudioViewerLayout.isVisibleInViewport(x, y, width, height, this.viewport);
  }

  private onKeyDown = (event: KeyboardEvent) => {
    const shortcutInfo = this.shortcutsManager.checkKeyEvent(event, Date.now());

    this.shiftPressed = event.shiftKey || event.key === 'Shift' || event.code?.includes('Shift');

    if (shortcutInfo !== undefined) {
      const comboKey = shortcutInfo.shortcut;

      if (this.settings.shortcutsEnabled) {
        if (this._focused && this.isDisabledKey(comboKey)) {
          event.preventDefault();
        } else {
          const shortcutName = shortcutInfo.shortcutName;
          const focuscheck = shortcutInfo.onFocusOnly === false || shortcutInfo.onFocusOnly === this._focused;

          if (focuscheck) {
            switch (shortcutName) {
              case 'undo':
                if (this.settings.boundaries.enabled && this._focused && !this.settings.boundaries.readonly) {
                  this.emitInZone(this.shortcut, {
                    shortcut: comboKey,
                    shortcutName,
                    type: 'application',
                    timePosition: this?.mouseCursor?.clone(),
                    timestamp: shortcutInfo.timestamp,
                  });
                }
                break;
              case 'redo':
                if (this.settings.boundaries.enabled && this._focused && !this.settings.boundaries.readonly) {
                  this.emitInZone(this.shortcut, {
                    shortcut: comboKey,
                    shortcutName,
                    type: 'application',
                    timePosition: this?.mouseCursor?.clone(),
                    timestamp: shortcutInfo.timestamp,
                  });
                }
                break;
              case 'set_boundary':
                if (
                  this.settings.boundaries.enabled &&
                  !this.settings.boundaries.readonly &&
                  this._focused &&
                  this.audioManager !== undefined &&
                  this.annotation?.currentLevel?.items
                ) {
                  const result = this.addOrRemoveSegment();
                  if (result !== undefined && result.msg !== undefined) {
                    if (result.msg.text && result.msg.text !== '') {
                      this.emitInZone(this.alert, {
                        type: result.msg.type,
                        message: result.msg.text,
                      });
                    } else if (result.type !== undefined) {
                      this.emitInZone(this.shortcut, {
                        shortcut: comboKey,
                        shortcutName,
                        value: result.type,
                        type: 'boundary',
                        timePosition: this.audioManager.createSampleUnit(result.seg_samples),
                        timestamp: shortcutInfo.timestamp,
                      });
                    }
                  }
                }
                break;
              case 'set_break':
                if (this.settings.boundaries.enabled && this._focused && this.mouseCursor !== undefined) {
                  const xSamples = this.mouseCursor.clone();

                  if (xSamples !== undefined && this.currentLevel && this.currentLevel.items.length > 0) {
                    const segmentI = getSegmentBySamplePosition(this.currentLevel.items as OctraAnnotationSegment[], xSamples);
                    if (this.currentLevel.type === AnnotationLevelType.SEGMENT) {
                      const segment = this.currentLevel.items[segmentI] as OctraAnnotationSegment<ASRContext>;

                      if (segmentI > -1 && segment.context?.asr?.isBlockedBy === undefined && this.silencePlaceholder !== undefined) {
                        if (segment.getFirstLabelWithoutName('Speaker')?.value !== this.silencePlaceholder) {
                          segment.changeFirstLabelWithoutName('Speaker', this.silencePlaceholder);
                          this.emitInZone(this.shortcut, {
                            shortcut: comboKey,
                            shortcutName,
                            value: 'set_break',
                            type: 'segment',
                            timePosition: xSamples.clone(),
                            timestamp: shortcutInfo.timestamp,
                          });
                        } else {
                          segment.changeFirstLabelWithoutName('Speaker', '');
                          this.emitInZone(this.shortcut, {
                            shortcut: comboKey,
                            shortcutName,
                            value: 'remove_break',
                            type: 'segment',
                            timePosition: xSamples.clone(),
                            timestamp: shortcutInfo.timestamp,
                          });
                        }
                        this.changeSegment(xSamples, segment);
                        this.redraw();
                      }
                    }
                  }
                }
                break;
              case 'play_selection':
                if (
                  this._focused &&
                  this.currentLevel?.items &&
                  this.currentLevel.items.length > 0 &&
                  this.audioChunk !== undefined &&
                  this.audioManager !== undefined &&
                  this.mouseCursor !== undefined
                ) {
                  const xSamples = this.mouseCursor.clone();

                  const boundarySelect = this.getSegmentSelection(this.mouseCursor.samples);
                  if (boundarySelect) {
                    const segmentI = getSegmentBySamplePosition(this.currentLevel.items as OctraAnnotationSegment<ASRContext>[], xSamples);
                    if (segmentI > -1) {
                      if (this.currentLevel.type === AnnotationLevelType.SEGMENT) {
                        const currentLevel = this.currentLevel as OctraAnnotationSegmentLevel<OctraAnnotationSegment<ASRContext>>;
                        const segment = currentLevel.items[segmentI];

                        const startTime = getStartTimeBySegmentID(currentLevel.items as OctraAnnotationSegment<ASRContext>[], segment.id);

                        if (
                          segment?.time !== undefined &&
                          (startTime as any).samples >= this.audioChunk.time.start.samples &&
                          segment.time.samples <= this.audioChunk.time.end.samples + 1 &&
                          this.audioTCalculator !== undefined
                        ) {
                          const absX = this.audioTCalculator.samplestoAbsX(segment.time);
                          this.audioChunk.selection = boundarySelect.clone();
                          this.drawnSelection = boundarySelect.clone();
                          this.emitInZone(this.selchange, this.audioChunk.selection);
                          this.drawWholeSelection();

                          const begin = (
                            segmentI > 0
                              ? this.currentLevel.items[segmentI - 1]
                              : this.annotation!.createSegment(this.audioManager.createSampleUnit(0), [new OLabel(this.currentLevel.name, '')])
                          ) as OctraAnnotationSegment<ASRContext>;

                          if (begin?.time !== undefined && this.innerWidth !== undefined) {
                            const beginX = this.audioTCalculator.samplestoAbsX(begin.time);
                            const rowH = this.rowHeight;

                            const posY1 =
                              this.innerWidth < this.AudioPxWidth
                                ? Math.floor(beginX / this.innerWidth + 1) * rowH - this.settings.margin.bottom
                                : 0;

                            const posY2 =
                              this.innerWidth < this.AudioPxWidth
                                ? Math.floor(absX / this.innerWidth + 1) * rowH - this.settings.margin.bottom
                                : 0;

                            if (
                              xSamples.samples >= this.audioChunk.selection.start.samples &&
                              xSamples.samples <= this.audioChunk.selection.end.samples
                            ) {
                              this.audioChunk.absolutePlayposition = this.audioChunk.selection.start.clone();
                              this.changePlayCursorSamples(this.audioChunk.selection.start);
                              this.playheadController.syncImmediate(true);

                              this.emitInZone(this.shortcut, {
                                shortcut: comboKey,
                                shortcutName,
                                value: shortcutName,
                                type: 'audio',
                                timePosition: xSamples.clone(),
                                selection: boundarySelect.clone(),
                                timestamp: shortcutInfo.timestamp,
                              });

                              this.audioChunk.stopPlayback().then(() => {
                                if (this.audioChunk !== undefined) {
                                  this.audioChunk.selection = boundarySelect.clone();
                                  this.playSelection(this.afterAudioEnded);
                                }
                              });
                            }

                            if (!this.settings.multiLine) {
                              this.emitInZone(this.segmententer, {
                                itemID: segment.id,
                                levelID: this.currentLevel.id,
                                index: segmentI,
                                pos: { Y1: posY1, Y2: posY2 },
                              });
                            }
                          } else {
                            this.emitInZone(this.alert, {
                              type: 'error',
                              message: 'segment invisible',
                            });
                          }
                        }
                      }
                    }
                  }
                }
                break;
              case 'delete_boundaries':
                if (
                  this.settings.boundaries.enabled &&
                  !this.settings.boundaries.readonly &&
                  this._focused &&
                  this.currentLevel &&
                  this.currentLevel?.items &&
                  this.currentLevel.items.length > 0 &&
                  this.audioManager !== undefined
                ) {
                  let start = undefined;
                  let end = undefined;
                  const removedIDs: number[] = [];

                  if (this.currentLevel.items.length > 0) {
                    this.emitInZone(this.shortcut, {
                      shortcut: comboKey,
                      shortcutName,
                      value: shortcutName,
                      type: 'audio',
                      timePosition: this.mouseCursor?.clone(),
                      selection: this.drawnSelection?.clone(),
                      timestamp: shortcutInfo.timestamp,
                    });

                    for (let i = 0; i < this.currentLevel.items.length; i++) {
                      const segment = this.currentLevel.items[i] as OctraAnnotationSegment<ASRContext>;

                      if (segment?.time !== undefined) {
                        if (
                          this.drawnSelection !== undefined &&
                          segment.time.samples >= this.drawnSelection.start.samples &&
                          segment.time.samples <= this.drawnSelection.end.samples &&
                          i < this.currentLevel.items.length - 1
                        ) {
                          this.removeSegmentByIndex(i, this.silencePlaceholder, true, false);
                          removedIDs.push(segment.id);
                          i--;
                          if (start === undefined) {
                            start = i;
                          }
                          end = i;
                        } else if (this.drawnSelection !== undefined && this.drawnSelection.end.samples < segment.time.samples) {
                          break;
                        }
                      }
                    }
                  }

                  if (start !== undefined && end !== undefined && this.drawnSelection !== undefined) {
                    this.drawnSelection.start = this.audioManager.createSampleUnit(0);
                    this.drawnSelection.end = this.drawnSelection.start.clone();
                    this.lastDrawnSelectionKey = '';
                  }

                  if (removedIDs.length > 0) {
                    this.emitInZone(this.annotationChange, this.annotation!);
                    this.emitInZone(this.currentLevelChange, {
                      type: 'remove',
                      items: removedIDs.map((a) => ({
                        id: a,
                      })),
                      removeOptions: {
                        silenceCode: this.silencePlaceholder,
                        mergeTranscripts: true,
                      },
                    });
                  }
                }
                break;
              case 'segment_enter':
                if (
                  this.settings.boundaries.enabled &&
                  !this.settings.boundaries.readonly &&
                  this._focused &&
                  this.currentLevel?.items &&
                  this.currentLevel.items.length > 0 &&
                  this.stage !== undefined &&
                  this.mouseCursor !== undefined
                ) {
                  event.preventDefault();
                  this.emitInZone(this.shortcut, {
                    shortcut: comboKey,
                    shortcutName,
                    value: shortcutName,
                    type: 'segment',
                    timePosition: this.mouseCursor?.clone(),
                    timestamp: shortcutInfo.timestamp,
                  });

                  const segInde = getSegmentBySamplePosition(this.currentLevel.items as OctraAnnotationSegment<ASRContext>[], this.mouseCursor);
                  const segment = this.currentLevel.items[segInde];
                  this.selectSegment(segInde)
                    .then(({ posY1, posY2 }) => {
                      if (this.currentLevel) {
                        this._focused = false;
                        this.drawWholeSelection();

                        this.emitInZone(this.segmententer, {
                          itemID: segment.id,
                          levelID: this.currentLevel.id,
                          index: segInde,
                          pos: { Y1: posY1, Y2: posY2 },
                        });
                      }
                    })
                    .catch(() => {
                      this.emitInZone(this.alert, {
                        type: 'error',
                        message: 'segment invisible',
                      });
                    });
                }
                break;
              case 'cursor_left':
                if (this._focused && this.audioManager !== undefined && this.mouseCursor !== undefined) {
                  this.emitInZone(this.shortcut, {
                    shortcut: comboKey,
                    shortcutName,
                    value: shortcutName,
                    type: 'mouse',
                    timePosition: this.mouseCursor?.clone(),
                    timestamp: shortcutInfo.timestamp,
                  });
                  this.moveCursor('left', this.settings.stepWidthRatio * this.audioManager.sampleRate);
                  this.changeMouseCursorSamples(this.mouseCursor);
                  this.emitInZone(this.mousecursorchange, {
                    event: undefined,
                    time: this.mouseCursor,
                  });
                }
                break;
              case 'cursor_right':
                if (this._focused && this.audioManager !== undefined && this.mouseCursor !== undefined) {
                  this.emitInZone(this.shortcut, {
                    shortcut: comboKey,
                    shortcutName,
                    value: shortcutName,
                    type: 'mouse',
                    timePosition: this.mouseCursor.clone(),
                    timestamp: shortcutInfo.timestamp,
                  });

                  this.moveCursor('right', this.settings.stepWidthRatio * this.audioManager.sampleRate);
                  this.changeMouseCursorSamples(this.mouseCursor);
                  this.emitInZone(this.mousecursorchange, {
                    event: undefined,
                    time: this.mouseCursor,
                  });
                }
                break;
              case 'playonhover':
                if (this._focused && !this.settings.boundaries.readonly && this.mouseCursor !== undefined) {
                  this.emitInZone(this.shortcut, {
                    shortcut: comboKey,
                    shortcutName,
                    value: shortcutName,
                    type: 'option',
                    timePosition: this.mouseCursor.clone(),
                    timestamp: shortcutInfo.timestamp,
                  });
                }
                break;

              case 'do_asr':
                if (
                  this.settings.boundaries.enabled &&
                  this.focused &&
                  this.settings.asr.enabled &&
                  this.currentLevel?.items &&
                  this.currentLevel.items.length > 0 &&
                  this.mouseCursor !== undefined
                ) {
                  const segmentI = getSegmentBySamplePosition(this.currentLevel.items as OctraAnnotationSegment<ASRContext>[], this.mouseCursor);
                  const segment = this.currentLevel.items[segmentI] as OctraAnnotationSegment<ASRContext>;

                  if (segmentI > -1) {
                    this.emitInZone(this.shortcut, {
                      shortcut: comboKey,
                      shortcutName,
                      value: segment?.context?.asr?.isBlockedBy === undefined ? 'do_asr' : 'cancel_asr',
                      type: 'segment',
                      timePosition: this.mouseCursor.clone(),
                      timestamp: shortcutInfo.timestamp,
                    });
                  }
                }
                break;
              case 'do_asr_maus':
                if (
                  this.settings.boundaries.enabled &&
                  this.settings.asr.enabled &&
                  this.currentLevel?.items &&
                  this.currentLevel.items.length > 0 &&
                  this.mouseCursor !== undefined
                ) {
                  const segmentI = getSegmentBySamplePosition(this.currentLevel.items as OctraAnnotationSegment<ASRContext>[], this.mouseCursor);
                  const segment = this.currentLevel.items[segmentI] as OctraAnnotationSegment<ASRContext>;

                  if (segmentI > -1) {
                    this.emitInZone(this.shortcut, {
                      shortcut: comboKey,
                      shortcutName,
                      value: segment?.context?.asr?.isBlockedBy === undefined ? 'do_asr_maus' : 'cancel_asr_maus',
                      type: 'segment',
                      timePosition: this.mouseCursor.clone(),
                      timestamp: shortcutInfo.timestamp,
                    });
                  }
                }
                break;

              case 'do_maus':
                if (
                  this.settings.boundaries.enabled &&
                  this.settings.asr.enabled &&
                  this.currentLevel?.items &&
                  this.currentLevel.items.length > 0 &&
                  this.mouseCursor !== undefined
                ) {
                  const segmentI = getSegmentBySamplePosition(this.currentLevel.items as OctraAnnotationSegment<ASRContext>[], this.mouseCursor);
                  const segment = this.currentLevel.items[segmentI] as OctraAnnotationSegment<ASRContext>;

                  if (segmentI > -1) {
                    this.emitInZone(this.shortcut, {
                      shortcut: comboKey,
                      shortcutName,
                      value: segment?.context?.asr?.isBlockedBy === undefined ? 'do_maus' : 'cancel_maus',
                      type: 'segment',
                      timePosition: this.mouseCursor.clone(),
                      timestamp: shortcutInfo.timestamp,
                    });
                  }
                }
                break;
            }
          }
        }
      }
    }
  };

  /**
   * playSelection() plays the selected signal fragment or the selection in this chunk
   */
  playSelection = (afterAudioEnded: () => void) => {
    this.audioChunk
      ?.startPlayback()
      .then(() => {
        if (this.audioChunk !== undefined) {
          if (this.drawnSelection !== undefined && this.drawnSelection.duration.samples > 0) {
            this.audioChunk.selection = this.drawnSelection.clone();
            this.audioChunk.absolutePlayposition = this.audioChunk.selection.start.clone();
          }
          afterAudioEnded();
        }
      })
      .catch((error: any) => {
        console.error(error);
      });
  };

  public async selectSegment(segIndex: number): Promise<{ posY1: number; posY2: number }> {
    if (
      segIndex > -1 &&
      this.currentLevel &&
      this.currentLevel.items.length > 0 &&
      this.audioChunk !== undefined &&
      this.audioManager !== undefined
    ) {
      const segment = this.currentLevel.items[segIndex] as OctraAnnotationSegment;
      if (segment.type !== 'segment') {
        throw new Error("Segment is not of type 'segment'");
      }
      const items = this.currentLevel.items as OctraAnnotationSegment[];
      const startTime = getStartTimeBySegmentID(items, segment.id);

      if (
        segment?.time?.samples !== undefined &&
        this.audioTCalculator !== undefined &&
        (startTime as any).samples >= this.audioChunk.time.start.samples &&
        segment.time.samples <= this.audioChunk.time.end.samples + 1 &&
        this.innerWidth !== undefined
      ) {
        const absX = this.audioTCalculator.samplestoAbsX(segment.time);
        const begin =
          segIndex > 0 ? items[segIndex - 1] : new OctraAnnotationSegment(this.getNextItemID(), this.audioManager.createSampleUnit(0), []);

        const beginX = this.audioTCalculator.samplestoAbsX(begin.time);
        const rowH = this.rowHeight;
        const posY1 = this.innerWidth < this.AudioPxWidth ? Math.floor(beginX / this.innerWidth) * rowH - this.settings.margin.bottom : 0;
        const posY2 = this.innerWidth < this.AudioPxWidth ? Math.floor(absX / this.innerWidth) * rowH - this.settings.margin.bottom : 0;

        const boundarySelect = this.getSegmentSelection(segment.time.samples - 1);
        if (boundarySelect) {
          this.audioChunk.selection = boundarySelect;
          this.drawnSelection = boundarySelect.clone();
          this.settings.selection.color = 'gray';
          this.audioChunk.absolutePlayposition = this.audioChunk.selection.start.clone();
          this.changePlayCursorSamples(this.audioChunk.selection.start);
          this.playheadController.syncImmediate(true);

          if (this.audioManager.isPlaying) {
            this.audioManager.stopPlayback().catch((error: any) => {
              console.error(error);
            });
          }
        }

        this.drawWholeSelection();
        return { posY1, posY2 };
      } else {
        throw new Error('Segment not selected.');
      }
    } else {
      throw new Error('Invalid segment');
    }
  }

  private isDisabledKey(comboKey: string): boolean {
    return this.settings.disabledKeys.includes(comboKey);
  }

  /**
   * change samples of playcursor
   */
  public changePlayCursorSamples = (newValue: SampleUnit, chunk?: AudioChunk) => {
    if (this.PlayCursor !== undefined && this.audioTCalculator !== undefined) {
      this.PlayCursor.changeSamples(newValue, this.audioTCalculator, chunk);
      this.emitInZone(this.playcursorchange, this.PlayCursor);
    }
  };

  /**
   * computeDisplayData() generates a Float32Array of min-max pairs representing the
   * audio signal scaled to the line height.
   */
  async computeWholeDisplayData(
    width: number,
    height: number,
    cha: Float32Array,
    _interval: { start: number; end: number },
  ): Promise<Float32Array> {
    const workerCount = Math.max(1, this.multiThreadingService.workers.length);
    const totalSamples = Math.max(0, _interval.end - _interval.start);
    const numberOfPieces = totalSamples < 4096 ? 1 : Math.min(workerCount, Math.max(1, Math.floor(width)));

    const xZoom = totalSamples / width;
    let piece = Math.floor(width / numberOfPieces);
    const samplePiece = Math.floor(totalSamples / numberOfPieces);
    const promises: Promise<Float32Array>[] = [];

    for (let i = 1; i <= numberOfPieces; i++) {
      const start = _interval.start + (i - 1) * samplePiece;
      let end = start + samplePiece;
      if (i === numberOfPieces) {
        piece = Math.round(width - piece * (numberOfPieces - 1));
        end = Math.ceil(_interval.end);
      }
      const tsJob = new TsWorkerJob<
        [
          width: number,
          height: number,
          channel: Float32Array,
          interval: {
            start: number;
            end: number;
          },
          roundValues: boolean,
          xZoom: number,
        ],
        Float32Array
      >(this.computeDisplayData, [
        piece,
        height,
        cha.slice(start, end),
        {
          start,
          end,
        },
        this._settings.roundValues,
        xZoom,
      ]);

      promises.push(this.multiThreadingService.run<Float32Array>(tsJob));
    }

    const parts = await Promise.all(promises);
    let totalLen = 0;
    for (let i = 0; i < parts.length; i++) {
      totalLen += parts[i].length;
    }

    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      merged.set(parts[i], offset);
      offset += parts[i].length;
    }

    return merged;
  }

  /**
   * get Line by absolute width of the audio sample
   */
  getPlayCursorPositionOfLineByAbsX(absX: number): {
    x: number;
    y: number;
  } {
    return AudioViewerLayout.getPlayCursorPositionByAbsX(absX, this._innerWidth, this._settings);
  }

  /**
   * get selection of a sample relative to its position and width
   */
  public getRelativeSelectionByLine(
    lineNum: number,
    lineWidth: number,
    startSamples: SampleUnit,
    endSamples: SampleUnit,
    innerWidth: number,
  ): { start: number; end: number } {
    return AudioViewerLayout.getRelativeSelectionByLine(
      lineNum,
      lineWidth,
      startSamples,
      endSamples,
      innerWidth,
      this.audioTCalculator,
      this.audioChunk,
    );
  }

  /**
   * save mouse position for further processing
   */
  public setMouseMovePosition(absX: number) {
    if (
      this.audioTCalculator !== undefined &&
      this.audioChunk !== undefined &&
      this.annotation?.currentLevel?.items &&
      this.annotation.currentLevel.items.length > 0
    ) {
      const absXTime = this.audioTCalculator.absXChunktoSampleUnit(absX, this.audioChunk);

      if (absXTime !== undefined) {
        this._mouseCursor = absXTime.clone();

        if (this.mouseDown && this._dragableBoundaryID < 0) {
          if (!this.shiftPressed) {
            this.audioChunk.selection.end = absXTime.clone();
            this.drawnSelection = this.audioChunk.selection.clone();
            this.drawWholeSelection();
          }
        } else if (this.settings.boundaries.enabled && this.mouseDown && this._dragableBoundaryID > -1) {
          const affectedIDs = this.handleBoundaryDragging(absX, absXTime, false);

          this.emitInZone(this._boundaryDragging, {
            shiftPressed: this.shiftPressed,
            id: this._dragableBoundaryID,
            status: 'dragging',
          });
          this.refreshSegmentsAfterBoundaryDrag(affectedIDs);
        }
      }
    }
  }

  /**
   * addSegment() adds a boundary to the list of segments or removes the segment
   */
  public addOrRemoveSegment():
    | {
        type: string;
        seg_samples: number;
        seg_ID: number;
        msg: { type: string; text: string };
      }
    | undefined {
    let i = 0;

    if (
      this.settings.boundaries.enabled &&
      !this.settings.boundaries.readonly &&
      this.audioTCalculator !== undefined &&
      this.audioChunk !== undefined &&
      this._mouseCursor !== undefined &&
      this.annotation?.currentLevel?.items &&
      this.annotation.currentLevel.items.length > 0
    ) {
      this.audioTCalculator.audioPxWidth = this.audioPxW;
      const absXTime = !this.audioChunk.isPlaying ? this._mouseCursor.samples : this.audioChunk.absolutePlayposition.samples;
      let bWidthTime = this.audioTCalculator.absXtoSamples2(this.settings.boundaries.width * 2, this.audioChunk);
      bWidthTime = Math.round(bWidthTime);

      if (this.annotation.currentLevel.items.length > 0 && !this.audioChunk.isPlaying) {
        for (i = 0; i < this.annotation.currentLevel.items.length; i++) {
          const segment = this.annotation.currentLevel.items[i] as OctraAnnotationSegment<ASRContext>;
          if (
            segment?.time !== undefined &&
            this.audioManager !== undefined &&
            segment.time.samples >= absXTime - bWidthTime &&
            segment.time.samples <= absXTime + bWidthTime &&
            segment.time.samples !== this.audioManager.resource.info.duration.samples
          ) {
            const segSamples = segment.time.samples;
            this.removeSegmentByIndex(i, this.silencePlaceholder, true);

            return {
              type: 'remove',
              seg_samples: segSamples,
              seg_ID: segment.id,
              msg: {
                type: 'success',
                text: '',
              },
            };
          }
        }
      }

      const selection: number = this._drawnSelection !== undefined ? this._drawnSelection.length : 0;

      if (
        selection > 0 &&
        this._drawnSelection !== undefined &&
        absXTime >= this._drawnSelection.start.samples &&
        absXTime <= this._drawnSelection.end.samples
      ) {
        const segm1 = betweenWhichSegment(
          this.annotation.currentLevel.items as OctraAnnotationSegment<ASRContext>[],
          this._drawnSelection.start.samples,
        );
        const segm2 = betweenWhichSegment(
          this.annotation.currentLevel.items as OctraAnnotationSegment<ASRContext>[],
          this._drawnSelection.end.samples,
        );

        if (
          this.drawnSelection !== undefined &&
          ((segm1 === undefined && segm2 === undefined) ||
            segm1 === segm2 ||
            (segm1 !== undefined &&
              segm2 !== undefined &&
              segm1.getFirstLabelWithoutName('Speaker')?.value === '' &&
              segm2.getFirstLabelWithoutName('Speaker')?.value === ''))
        ) {
          if (this.drawnSelection.start.samples > 0) {
            this.addSegment(this._drawnSelection.start);
          }

          this.addSegment(this._drawnSelection.end);

          return {
            type: 'add',
            seg_samples: this.drawnSelection.start.samples,
            seg_ID: -1,
            msg: {
              type: 'success',
              text: '',
            },
          };
        } else {
          return {
            type: 'add',
            seg_samples: -1,
            seg_ID: -1,
            msg: {
              type: 'error',
              text: 'boundary cannot set',
            },
          };
        }
      } else {
        this.addSegment(this.audioManager!.createSampleUnit(Math.round(absXTime)));

        return {
          type: 'add',
          seg_samples: absXTime,
          seg_ID: -1,
          msg: {
            type: 'success',
            text: '',
          },
        };
      }
    }
    return undefined;
  }

  /**
   * get selection of segment (handles exact boundary positions cleanly via >= / <=)
   */
  public getSegmentSelection(positionSamples: number): AudioSelection | undefined {
    let result = undefined;
    if (this.annotation?.currentLevel?.items && this.annotation.currentLevel.items.length > 0 && this.audioManager !== undefined) {
      const segments = this.annotation.currentLevel.items;
      const length = segments.length;
      const firstSegment = segments[0] as OctraAnnotationSegment<ASRContext>;
      const lastSegment = segments[length - 1] as OctraAnnotationSegment<ASRContext>;

      if (firstSegment.time.samples !== lastSegment.time.samples) {
        if (positionSamples < firstSegment.time.samples) {
          result = new AudioSelection(this.audioManager.createSampleUnit(0), firstSegment.time);
        } else if (positionSamples > lastSegment.time.samples) {
          result = new AudioSelection(lastSegment.time.clone(), this.audioManager.resource.info.duration);
        } else {
          for (let i = 1; i < length; i++) {
            const currentSegment = segments[i] as OctraAnnotationSegment<ASRContext>;
            const previousSegment = segments[i - 1] as OctraAnnotationSegment<ASRContext>;

            if (previousSegment?.time !== undefined && currentSegment?.time !== undefined) {
              if (positionSamples >= previousSegment.time.samples && positionSamples <= currentSegment.time.samples) {
                return new AudioSelection(previousSegment.time, currentSegment.time);
              }
            }
          }
        }
      }
    }
    return result;
  }

  /**
   * move cursor to one direction and x samples
   */
  public moveCursor(direction: string, samples: number) {
    if (this._mouseCursor !== undefined && this.audioChunk !== undefined && this.audioManager !== undefined) {
      if (samples > 0) {
        const mouseCursorPosition = this._mouseCursor.samples;
        if (direction === 'left' && mouseCursorPosition >= this.audioChunk.time.start.samples + samples) {
          this._mouseCursor = this._mouseCursor.sub(this.audioManager.createSampleUnit(samples));
        } else if (direction === 'right' && mouseCursorPosition <= this.audioChunk.time.end.samples - samples) {
          this._mouseCursor = this._mouseCursor.add(this.audioManager.createSampleUnit(samples));
        }
      } else {
        throw new Error('can not move cursor by given samples. Number of samples less than 0.');
      }
    }
  }

  /**
   * IMPORTANT! DON'T make async from this method, because it's not working with async in a web worker!
   */
  private computeDisplayData = (
    width: number,
    height: number,
    channel: Float32Array,
    interval: {
      start: number;
      end: number;
    },
    roundValues: boolean,
    xZoom: number,
  ) => {
    return new Promise<Float32Array>((resolve, reject) => {
      if (interval.start !== undefined && interval.end !== undefined && interval.end >= interval.start) {
        const len = interval.end - interval.start;
        const minMaxArray = new Float32Array(Math.max(0, width) * 2);
        let writeIdx = 0;

        let min = 0;
        let max = 0;
        let val = 0;
        let offset = 0;
        let maxIndex = 0;

        const yZoom = height / 2;

        for (let i = 0; i < width && offset < channel.length; i++) {
          offset = Math.round(i * xZoom);
          let floatValue = channel[offset];

          if (isNaN(floatValue)) {
            floatValue = 0;
          }

          min = floatValue;
          max = floatValue;

          if (offset + xZoom > len) {
            maxIndex = len;
          } else {
            maxIndex = Math.round(offset + xZoom);
          }

          for (let j = offset; j < maxIndex; j++) {
            val = channel[j];
            if (val > max) {
              max = val;
            }
            if (val < min) {
              min = val;
            }
          }

          if (roundValues) {
            minMaxArray[writeIdx++] = Math.round(min * yZoom);
            minMaxArray[writeIdx++] = Math.round(max * yZoom);
          } else {
            minMaxArray[writeIdx++] = min * yZoom;
            minMaxArray[writeIdx++] = max * yZoom;
          }
        }

        resolve(writeIdx === minMaxArray.length ? minMaxArray : minMaxArray.subarray(0, writeIdx));
      } else {
        reject('interval.end is less than interval.start');
      }
    });
  };

  private calculateZoom(height: number, width: number, minmaxarray: ArrayLike<number>) {
    if (this._settings.justifySignalHeight) {
      let maxZoomX = 0;
      let maxZoomY = 0;
      const timeLineHeight = this._settings.timeline.enabled ? this._settings.timeline.height : 0;
      let maxZoomYMin = height / 2;
      const xMax = Math.min(this.AudioPxWidth, minmaxarray.length - 1);

      for (let i = 0; i <= xMax; i++) {
        maxZoomX = i;
        const val = minmaxarray[i];
        if (Number.isNaN(val)) {
          break;
        }
        if (val > maxZoomY) {
          maxZoomY = val;
        }
        if (val < maxZoomYMin) {
          maxZoomYMin = val;
        }
      }

      const span = maxZoomY + Math.abs(maxZoomYMin);
      let rest = height - timeLineHeight - span;
      rest = Math.floor(rest - 2);

      if (rest > 0 && span > 0 && maxZoomX > 0) {
        this._zoomY = rest / span + 1;
        this._zoomY = Math.floor(this._zoomY * 10) / 10;
        this._zoomX = width / maxZoomX;
      }
    } else {
      this._zoomY = 1;
    }
  }

  /**
   * after Channel was initialized
   */
  private async afterChannelInitialized(calculateZoom = true): Promise<void> {
    try {
      await this.refreshComputedData();

      if (calculateZoom) {
        this.calculateZoom(this._settings.lineheight, this.AudioPxWidth, this._minmaxarray);
      }
      if (this.audioChunk !== undefined) {
        this.audioChunk.absolutePlayposition = this.audioChunk.time.start.clone();
      }
      // Keep channelInitialized open across chunk changes & resizes
      this.emitInZone(this.channelInitialized, undefined);
    } catch (e) {
      console.error(e);
    }
  }

  private addNewSegmentOnCanvas(id: number) {
    if (
      this.innerWidth &&
      this.audioManager !== undefined &&
      this.layers !== undefined &&
      this.layers.overlay !== undefined &&
      this.currentLevel &&
      this.audioTCalculator &&
      this.currentLevel.items.length > 0 &&
      this.audioChunk !== undefined
    ) {
      const numOfLines = Math.max(1, this.getNumberOfLines());
      const segments = this.currentLevel.items as OctraAnnotationSegment[];
      const i = this.getSegmentIndexById(id);
      if (i < 0) {
        return;
      }
      const segment = segments[i];
      const { startIndex, endIndex } = getSegmentsOfRange(segments, this.audioChunk.time.start, this.audioChunk.time.end);
      const root: Konva.Group | Konva.Layer = this.segmentsRootGroup ?? this.overlayRootContainer ?? this.layers.overlay;

      const createdShapes = this.createSegmentOnCanvas(
        numOfLines,
        {
          index: i,
          segment,
        },
        { start: startIndex, end: endIndex },
      );

      if (createdShapes) {
        this.segmentNodes.set(segment.id, createdShapes.overlayGroup);
        root.add(createdShapes.overlayGroup);
      }

      // update/add boundary
      if (
        segment.time.samples !== this.audioManager.resource.info.duration.samples &&
        segment.time.samples <= this.audioManager.resource.info.duration.samples
      ) {
        const pos = this.computeBoundaryPosition(segment);
        if (pos) {
          this.drawNewBoundaries([
            {
              x: pos.x,
              y: pos.y,
              num: i,
              id: segment.id,
            },
          ]);
        }
      }
    }
  }

  private timeLabelSceneFunction = (numOfLines: number, context: Konva.Context, _shape: Konva.Shape) => {
    if (
      this.canvasElements?.lastLine !== undefined &&
      this.layers !== undefined &&
      this.stage !== undefined &&
      this.audioChunk !== undefined &&
      this.innerWidth
    ) {
      const rowH = this.rowHeight;
      const maxDuration = this.audioChunk.time.duration.unix;
      const startLine = this.viewport ? Math.max(0, Math.floor(this.viewport.y / rowH)) : 0;
      const endLine = this.viewport ? Math.min(numOfLines - 1, Math.ceil((this.viewport.y + this.viewport.height) / rowH)) : numOfLines - 1;

      context.fillStyle = 'dimgray';
      for (let j = startLine; j <= endLine; j++) {
        const y = j * rowH;

        let startTime = this.audioChunk.time.start.unix + j * (this.secondsPerLine * 1000);
        let endTime = 0;

        if (numOfLines > 1) {
          endTime = Math.min(startTime + this.secondsPerLine * 1000, this.audioChunk.time.duration.unix);
          endTime = Math.ceil(endTime / 1000) * 1000;
          startTime = Math.floor(startTime / 1000) * 1000;
        } else {
          endTime = this.audioChunk.time.start.unix + this.audioChunk.time.duration.unix;
        }

        const startTimeString = this.timespanPipe.transform(startTime, {
          showHour: true,
          showMilliSeconds: !this.settings.multiLine,
          maxDuration,
        });
        const endTimeString = this.timespanPipe.transform(endTime, {
          showHour: true,
          showMilliSeconds: !this.settings.multiLine,
          maxDuration,
        });
        const textWidth = context.measureText(endTimeString).width;
        const lineW = AudioViewerLayout.getLineWidth(j, numOfLines, this.innerWidth, this.canvasElements.lastLine.width());
        context.fillText(startTimeString, 0, y + 8);
        context.fillText(endTimeString, lineW - textWidth - 10, y + 8);
      }
    }
  };

  public removeSegmentByIndex(
    index: number,
    silenceCode: string | undefined,
    mergeTranscripts: boolean,
    triggerChange = true,
    changeTranscript?: (transcript: string) => string,
  ) {
    if (this.annotation?.currentLevel) {
      this.annotation.removeItemByIndex(index, silenceCode, mergeTranscripts, changeTranscript);
      this.rebuildSegmentIndexMap();
      if (triggerChange) {
        this.emitInZone(this.currentLevelChange, {
          type: 'remove',
          items: [
            {
              index,
            },
          ],
          removeOptions: {
            silenceCode,
            mergeTranscripts,
          },
        });
        this.emitInZone(this.annotationChange, this.annotation);
      }
    } else {
      throw new Error("Can't remove segment by index: current level is undefined");
    }
  }

  public addSegment(start: SampleUnit, value?: string) {
    const result = this.annotation!.addItemToCurrentLevel(start, value ? [new OLabel(this.currentLevel!.name, value)] : undefined);
    this.emitInZone(this.currentLevelChange, {
      type: 'add',
      items: [
        {
          instance: this.annotation!.createSegment(start, value ? [new OLabel(this.currentLevel!.name, value)] : undefined),
        },
      ],
    });
    this.emitInZone(this.annotationChange, result);
  }

  public changeSegment(start: SampleUnit, segment: OctraAnnotationSegment) {
    const result = this.annotation!.changeCurrentSegmentBySamplePosition(start, segment);
    this.emitInZone(this.currentLevelChange, {
      type: 'change',
      items: [
        {
          instance: segment,
        },
      ],
    });
    this.emitInZone(this.annotationChange, result);
  }

  getChanges(
    oldAnnotation: OctraAnnotation<ASRContext, OctraAnnotationSegment>,
    newAnnotation: OctraAnnotation<ASRContext, OctraAnnotationSegment>,
  ): AnnotationChange[] {
    return diffAnnotations(oldAnnotation, newAnnotation);
  }

  private transcriptBackgroundSceneFunc = (
    lineInterval: {
      from: number;
      to: number;
    },
    segment: OctraAnnotationSegment,
    isLastSegment: boolean,
    beginTime: SampleUnit,
    numOfLines: number,
    context: Context,
    shape: Shape,
  ) => {
    if (this.layers !== undefined && this.stage !== undefined && this.canvasElements?.lastLine !== undefined && this.innerWidth !== undefined) {
      const rowH = this.rowHeight;
      const lastLineWidth = this.canvasElements.lastLine.width();
      context.fillStyle = 'white';

      for (let j = lineInterval.from; j <= lineInterval.to; j++) {
        const localY = j * rowH;

        if (segment?.time !== undefined) {
          const lineWidth = AudioViewerLayout.getLineWidth(j, numOfLines, this.innerWidth, lastLineWidth);
          const select = this.getRelativeSelectionByLine(j, lineWidth, beginTime, segment.time, this.innerWidth);
          const { x, width: w } = AudioViewerLayout.clipSelectionToLine(select, lineWidth, {
            minX: 1,
            extendToLineEnd: j === numOfLines - 1 && isLastSegment,
            extraEndPx: 1,
          });

          if (w > 0) {
            context.clearRect(x, localY + this.settings.lineheight - 20, w, 20);
            context.fillRect(x, localY + this.settings.lineheight - 20, w, 20);
          }
        }
      }
      context.fillStrokeShape(shape);
    }
  };

  private overlaySceneFunction = (
    lineInterval: {
      from: number;
      to: number;
    },
    sceneSegment: OctraAnnotationSegment,
    isLastSegment: boolean,
    beginTime: SampleUnit,
    numOfLines: number,
    context: Konva.Context,
    shape: Shape,
  ) => {
    if (
      this.currentLevel &&
      this.innerWidth &&
      this.currentLevel.items.length > 0 &&
      this.layers !== undefined &&
      this.stage !== undefined &&
      this.audioChunk &&
      this.canvasElements?.lastLine
    ) {
      if (sceneSegment && this.currentLevel.type === AnnotationLevelType.SEGMENT) {
        const rowH = this.rowHeight;
        const h = this.settings.lineheight;
        const lastLineWidth = this.canvasElements.lastLine.width();
        const isBlockedBy = sceneSegment.context?.asr?.isBlockedBy;
        const labelValue = sceneSegment.getFirstLabelWithoutName('Speaker')?.value;

        for (let j = 0; j <= lineInterval.to - lineInterval.from; j++) {
          const actualLine = j + lineInterval.from;
          const localY = j * rowH;
          const lineWidth = AudioViewerLayout.getLineWidth(actualLine, numOfLines, this.innerWidth, lastLineWidth);
          const select = this.getRelativeSelectionByLine(actualLine, lineWidth, beginTime, sceneSegment.time, this.innerWidth);

          const { x, width: w } = AudioViewerLayout.clipSelectionToLine(select, lineWidth, {
            minX: 0,
            extendToLineEnd: actualLine === numOfLines - 1 && isLastSegment,
          });

          if (w <= 0) {
            continue;
          }

          if (isBlockedBy === undefined) {
            if (labelValue === undefined || labelValue === '') {
              context.fillStyle = 'rgba(255,0,0,0.2)';
            } else if (this.silencePlaceholder !== undefined && labelValue === this.silencePlaceholder) {
              context.fillStyle = 'rgba(0,0,255,0.2)';
            } else {
              context.fillStyle = 'rgba(0,128,0,0.2)';
            }
            context.clearRect(x, localY, w, h);
            context.fillRect(x, localY, w, h);
          } else {
            let progressBarFillColor = '';
            let progressBarForeColor = '';
            if (isBlockedBy === ASRQueueItemType.ASR) {
              context.fillStyle = 'rgba(255,191,0,0.5)';
              progressBarFillColor = 'rgba(221,167,14,0.8)';
              progressBarForeColor = 'black';
            } else if (isBlockedBy === ASRQueueItemType.ASRMAUS) {
              context.fillStyle = 'rgba(179,10,179,0.5)';
              progressBarFillColor = 'rgba(179,10,179,0.8)';
              progressBarForeColor = 'white';
            } else if (isBlockedBy === ASRQueueItemType.MAUS) {
              context.fillStyle = 'rgba(26,229,160,0.5)';
              progressBarFillColor = 'rgba(17,176,122,0.8)';
              progressBarForeColor = 'white';
            }
            context.clearRect(x, localY, w, h);
            context.fillRect(x, localY, w, h);

            if (this.settings.showProgressBars && sceneSegment.context?.asr?.progressInfo !== undefined) {
              // Compute timestampWidth lazily ONLY when actually drawing an ASR progress bar
              const startSecond = actualLine * this.secondsPerLine;
              const endSecond =
                numOfLines > 1
                  ? Math.ceil(Math.min(startSecond + this.secondsPerLine, this.audioChunk.time.duration.seconds))
                  : Math.ceil(this.audioChunk.time.duration.seconds);
              const timeString = this.timespanPipe.transform(endSecond * 1000, {
                showHour: true,
                showMilliSeconds: !this.settings.multiLine,
                maxDuration: this.audioChunk.time.duration.unix,
              });
              const timestampWidth = context.measureText(timeString).width;

              let timeStampsWidth = 0;
              if (w === lineWidth) {
                timeStampsWidth = timestampWidth * 2;
              } else if (x === 0 || select.start + w === lineWidth) {
                timeStampsWidth = timestampWidth;
              }

              const progressWidth = w - timeStampsWidth - 20;
              if (progressWidth > 10) {
                const progressStart = x + 10 + (x === 0 ? timestampWidth : 0);
                const loadedPixels = Math.round(progressWidth * (sceneSegment.context.asr.progressInfo.progress / 100));

                this.drawRoundedRect(context, progressStart, localY + 3, 15, progressWidth, 5, 'transparent', progressBarFillColor);
                this.drawRoundedRect(context, progressStart, localY + 3, 15, loadedPixels, 5, progressBarFillColor);

                if (progressWidth > 100) {
                  const progressString = `${sceneSegment.context.asr.progressInfo.statusLabel} ${sceneSegment.context.asr.progressInfo.progress}%`;
                  const textLength = context.measureText(progressString).width;
                  const textPosition = Math.round(progressStart + (progressWidth - textLength) / 2);
                  context.fillStyle = progressStart + loadedPixels > textPosition && progressBarForeColor === 'white' ? 'white' : 'black';
                  context.fillText(progressString, textPosition, localY + 14);
                }
              }
            }
          }
        }
        context.fillStrokeShape(shape);
      }
    }
  };

  private drawRoundedRect(
    context: any,
    x: number,
    y: number,
    height: number,
    width: number,
    radius: number,
    fillColor: string,
    strokeColor?: string,
  ) {
    if (height > 0 && width > 0) {
      context.fillStyle = fillColor;
      context.beginPath();
      context.moveTo(x + radius, y);
      context.lineTo(x + width - radius, y);
      context.quadraticCurveTo(x + width, y, x + width, y + radius);
      context.lineTo(x + width, y + height - radius);
      context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
      context.lineTo(x + radius, y + height);
      context.quadraticCurveTo(x, y + height, x, y + height - radius);
      context.lineTo(x, y + radius);
      context.quadraticCurveTo(x, y, x + radius, y);
      context.closePath();
      context.fill();
    }
    if (strokeColor !== undefined) {
      context.lineWidth = 1;
      context.strokeStyle = strokeColor;
      context.stroke();
    }
  }

  private createScrollBar = () => {
    if (this.canvasElements?.lastLine !== undefined && this.innerWidth !== undefined && this.size) {
      const group = new Konva.Group({
        id: 'scrollBar',
        x: this.innerWidth + this.settings.margin.left,
        y: 0,
        width: this.settings.scrollbar.width,
        height: this.size.height,
      });

      const background = new Konva.Rect({
        stroke: this.settings.scrollbar.background.stroke,
        strokeWidth: this.settings.scrollbar.background.strokeWidth,
        fill: this.settings.scrollbar.background.color,
        width: this.settings.scrollbar.width,
        height: this.size.height,
        perfectDrawEnabled: false,
        shadowForStrokeEnabled: false,
      });
      group.add(background);

      const totalContentHeight = Math.max(1, this.canvasElements.lastLine.y() + this.canvasElements.lastLine.height());
      const rest = this.settings.scrollbar.width - this.settings.scrollbar.selector.width;
      const selectorHeight = Math.max(16, Math.min(background.height(), (background.height() / totalContentHeight) * background.height()));
      const selector = new Konva.Rect({
        stroke: this.settings.scrollbar.selector.stroke,
        strokeWidth: this.settings.scrollbar.selector.strokeWidth,
        fill: this.settings.scrollbar.selector.color,
        width: this.settings.scrollbar.selector.width,
        height: selectorHeight,
        x: rest > 0 ? rest / 2 : 0,
        draggable: true,
        perfectDrawEnabled: false,
        shadowForStrokeEnabled: false,
        dragBoundFunc: (pos) => {
          if (this.size?.height !== undefined && this.innerWidth !== undefined) {
            pos.x = this.innerWidth + this.settings.margin.left + (rest > 0 ? rest / 2 : 0);
            pos.y = Math.max(Math.min(pos.y, this.size.height - selector.height()), 0);
            return pos;
          }
          return { x: 0, y: 0 };
        },
      });
      group.add(selector);
      this.canvasElements.scrollbarSelector = selector;

      selector.on('dragmove', this.onScrollbarDragged);

      selector.on('mouseenter', () => {
        if (this.konvaContainer !== undefined) {
          this.renderer?.setStyle(this.konvaContainer, 'cursor', 'pointer');
        }
      });
      selector.on('mouseleave', () => {
        if (this.konvaContainer !== undefined) {
          this.renderer?.setStyle(this.konvaContainer, 'cursor', 'auto');
        }
      });

      return group;
    }

    return undefined;
  };

  private drawSelection = (lineNum: number, lineWidth: number) => {
    if (
      this.drawnSelection !== undefined &&
      this.drawnSelection.length > 0 &&
      this.stage !== undefined &&
      this.layers !== undefined &&
      this.innerWidth !== undefined &&
      lineNum > -1 &&
      lineNum < this.selectionRectNodes.length
    ) {
      const select = this.getRelativeSelectionByLine(lineNum, lineWidth, this.drawnSelection.start, this.drawnSelection.end, this.innerWidth);
      const { x, width: w } = AudioViewerLayout.clipSelectionToLine(select, lineWidth, { minX: 1 });

      if (w > 0) {
        const rect = this.selectionRectNodes[lineNum];
        rect.width(w);
        rect.x(x);
      }
    }
  };

  private resetSelection() {
    for (let i = 0; i < this.selectionRectNodes.length; i++) {
      const rect = this.selectionRectNodes[i];
      if (rect.width() !== 0 || rect.x() !== 0) {
        rect.width(0);
        rect.x(0);
      }
    }
  }

  private drawWholeSelection() {
    if (!this.layers || !this.audioChunk || !this.canvasElements?.lastLine) {
      return;
    }

    const sel = this.drawnSelection;
    const hasSelection =
      sel !== undefined &&
      !sel.duration.equals(this.audioChunk.time.duration) &&
      sel.duration.samples !== 0 &&
      this.audioTCalculator !== undefined &&
      !!this.innerWidth;

    const nextKey = hasSelection ? `${sel!.start.samples}:${sel!.end.samples}` : 'empty';
    if (nextKey === this.lastDrawnSelectionKey) {
      return;
    }
    this.lastDrawnSelectionKey = nextKey;

    this.ngZone.runOutsideAngular(() => {
      this.resetSelection();
      if (hasSelection && sel && this.audioTCalculator && this.innerWidth && this.canvasElements.lastLine) {
        sel.checkSelection();
        const selStart = this.audioTCalculator.samplestoAbsX(sel.start.sub(this.audioChunk!.time.start));
        const selEnd = this.audioTCalculator.samplestoAbsX(sel.end.sub(this.audioChunk!.time.start));
        const isMulti = this.innerWidth < this.AudioPxWidth && this.settings.multiLine;
        const numOfLines = Math.max(1, this.getNumberOfLines());
        const lineNum1 = isMulti ? Math.max(0, Math.min(numOfLines - 1, Math.floor(selStart / this.innerWidth))) : 0;
        const lineNum2 = isMulti ? Math.max(0, Math.min(numOfLines - 1, Math.floor(selEnd / this.innerWidth))) : 0;
        const lastLineW = this.canvasElements.lastLine.width();

        for (let j = lineNum1; j <= lineNum2; j++) {
          const lineWidth = AudioViewerLayout.getLineWidth(j, numOfLines, this.innerWidth, lastLineW);
          this.drawSelection(j, lineWidth);
        }
      }
      // Only redraws the ultra-lightweight selection layer (never redraws overlay/segments/transcripts)
      this.layers?.selection.batchDraw();
    });
  }

  private getNumberOfLines() {
    return AudioViewerLayout.getNumberOfLines(this.AudioPxWidth, this.innerWidth, this.settings.multiLine);
  }

  private changeMouseCursorSamples = (newValue: SampleUnit) => {
    if (
      this.canvasElements?.mouseCaret !== undefined &&
      this.layers !== undefined &&
      this.audioTCalculator !== undefined &&
      this.innerWidth !== undefined &&
      this.innerWidth > 0 &&
      this.audioChunk !== undefined
    ) {
      const absX = this.audioTCalculator.samplestoAbsX(newValue.sub(this.audioChunk.time.start));
      const lines = this.settings.multiLine ? Math.floor(absX / this.innerWidth) : 0;
      const x = this.settings.multiLine ? absX % this.innerWidth : absX;
      const y = lines * this.rowHeight;

      this.ngZone.runOutsideAngular(() => {
        this.canvasElements.mouseCaret?.position({ x, y });
        this.layers?.mouseCaret.batchDraw();
      });
    }
  };

  /**
   * called if audio ended normally because end of segment reached
   */
  private afterAudioEnded = () => {
    if (this.audioChunk !== undefined && !this.audioChunk.replay) {
      this.audioChunk.absolutePlayposition = this.audioChunk.selection.start.clone();
      this.drawnSelection = this.drawnSelection !== undefined ? this.drawnSelection.clone() : undefined;
    }

    this.playheadController.syncImmediate(true);
  };

  private removeSegmentFromCanvas(segmentID: number) {
    if (segmentID > -1) {
      const overlayGroup = this.segmentNodes.get(segmentID);
      if (overlayGroup !== undefined) {
        overlayGroup.destroy();
        this.segmentNodes.delete(segmentID);
      }

      const boundary = this.boundaryNodes.get(segmentID);
      if (boundary !== undefined) {
        boundary.destroy();
        this.boundaryNodes.delete(segmentID);
      }
    }
  }

  private redrawSegment(segmentID: number) {
    if (segmentID > -1) {
      this.ngZone.runOutsideAngular(() => {
        if (this.segmentNodes.has(segmentID)) {
          this.layers?.overlay.batchDraw();
        }
        if (this.boundaryNodes.has(segmentID)) {
          this.layers?.boundaries.batchDraw();
        }
      });
    }
  }

  private createLineMouseCaret() {
    const group = new Konva.Group({
      name: 'mouseCaret',
      x: this.settings.margin.left,
      y: 0,
      width: 3,
      height: this.settings.lineheight,
      transformsEnabled: 'position',
      listening: false,
    });

    const caret = new Konva.Line({
      points: [0, 0, 0, this.settings.lineheight],
      stroke: 'red',
      strokeWidth: 2,
      transformsEnabled: 'position',
      perfectDrawEnabled: false,
      shadowForStrokeEnabled: false,
      listening: false,
    });

    group.add(caret);
    return group;
  }

  public refresh = () => {
    if (
      this.audioChunk !== undefined &&
      this.audioTCalculator !== undefined &&
      this.currentLevel?.items &&
      this.currentLevel.items.length > 0 &&
      this.layers !== undefined
    ) {
      if (!this.refreshRunning) {
        this.refreshRunning = true;
        try {
          this.updateAllSegments(true);
        } finally {
          this.refreshRunning = false;
        }
      }
    }
  };

  /**
   * use this function in order to update shortcuts.
   */
  public updateShortcuts(shortcuts: ShortcutGroup) {
    this.settings.shortcuts = shortcuts;
    if (this.shortcutsManager.shortcuts.length > 1) {
      this.shortcutsManager.clearShortcuts();
      this.shortcutsManager.registerShortcutGroup(shortcuts);
    }
  }

  private drawTextLabel(
    context: Konva.Context,
    text: string,
    lineNum1: number,
    lineNum2: number,
    segmentEnd: SampleUnit,
    beginTime: SampleUnit,
    lastI: number | undefined,
    numOfLines: number,
    segment: OctraAnnotationSegment,
    isLastSegment: boolean,
  ): number | undefined {
    if (
      text !== '' &&
      this.layers !== undefined &&
      this.stage !== undefined &&
      this.canvasElements?.lastLine !== undefined &&
      this.innerWidth !== undefined &&
      segment?.time !== undefined &&
      this.audioTCalculator !== undefined
    ) {
      const rowH = this.rowHeight;
      const lastLineW = this.canvasElements.lastLine.width();
      const textYOffset = 5 + this.settings.margin.top + this.settings.margin.bottom;

      for (let j = lineNum1; j <= lineNum2; j++) {
        const localY = (j + 1) * rowH;
        const lineWidth = AudioViewerLayout.getLineWidth(j, numOfLines, this.innerWidth, lastLineW);
        const select = this.getRelativeSelectionByLine(j, lineWidth, beginTime, segment.time, this.innerWidth);
        const { x, width: w } = AudioViewerLayout.clipSelectionToLine(select, lineWidth, {
          minX: 1,
          extendToLineEnd: j === numOfLines - 1 && isLastSegment,
          extraEndPx: 1,
        });

        if (w <= 4) {
          continue;
        }

        if (lineNum1 === lineNum2) {
          let textLength = context.measureText(text).width;
          let newText = text;
          if (textLength > w - 4) {
            const overflow = 1 - 1 / (textLength / Math.max(1, w - 35));
            const charsToRemove = Math.ceil((text.length * overflow) / 2);
            const start = Math.max(0, Math.ceil(text.length / 2 - charsToRemove));
            const end = start + charsToRemove * 2;
            newText = text.substring(0, start) + '...' + text.substring(end);
            textLength = context.measureText(newText).width;
          }
          const localX = (w - 4 - textLength) / 2 + x;
          context.fillText(newText, localX, localY - textYOffset);
        } else {
          const totalWidth = Math.max(1, this.audioTCalculator.samplestoAbsX(segmentEnd.sub(beginTime)));

          if (j === lineNum1) {
            const ratio = w / totalWidth;
            let newText = text.substring(0, Math.max(0, Math.floor(text.length * ratio) - 2));
            const textLength = context.measureText(newText).width;

            if (textLength > w && textLength > 0) {
              const leftHalf = w / textLength;
              newText = newText.substring(0, Math.max(0, Math.floor(newText.length * leftHalf) - 2));
            }
            lastI = newText.length;
            newText += '...';

            const localX = (w - 4 - textLength) / 2 + x;
            context.fillText(newText, localX, localY - textYOffset);
          } else if (j === lineNum2 && lastI !== undefined) {
            let newText = text.substring(lastI);
            const textLength = context.measureText(newText).width;

            if (textLength > w && textLength > 0) {
              const leftHalf = w / textLength;
              newText = newText.substring(0, Math.max(0, Math.floor(newText.length * leftHalf) - 3));
              newText = '...' + newText + '...';
            } else if (text !== this.silencePlaceholder) {
              newText = '...' + newText;
            } else {
              newText = text;
            }

            const localX = (w - 4 - textLength) / 2 + x;
            context.fillText(newText, localX, localY - textYOffset);
            lastI = 0;
          } else if (lastI !== undefined) {
            const ratio = w / totalWidth;
            const endIndex = lastI + Math.floor(text.length * ratio);
            let newText = text.substring(lastI, endIndex);
            const textLength = context.measureText(newText).width;

            if (textLength > w && textLength > 0) {
              const leftHalf = w / textLength;
              newText = newText.substring(0, Math.max(0, Math.floor(newText.length * leftHalf) - 3));
            }
            lastI += newText.length;

            if (text !== this.silencePlaceholder) {
              newText = '...' + newText + '...';
            } else {
              newText = text;
            }

            const localX = (w - 4 - textLength) / 2 + x;
            context.fillText(newText, localX, localY - textYOffset);
          }
        }
      }
      return lastI;
    }

    return undefined;
  }

  private initializeStageContainer() {
    if (this.stage) {
      const stageContainer = this.stage.container();
      stageContainer.tabIndex = 1;

      stageContainer.removeEventListener('keydown', this.onKeyDown);
      stageContainer.addEventListener('keydown', this.onKeyDown);
      stageContainer.removeEventListener('keyup', this.onKeyUp);
      stageContainer.addEventListener('keyup', this.onKeyUp);
      stageContainer.removeEventListener('mouseleave', this.onMouseLeave);
      stageContainer.addEventListener('mouseleave', this.onMouseLeave);
      stageContainer.removeEventListener('mouseenter', this.onMouseEnter);
      stageContainer.addEventListener('mouseenter', this.onMouseEnter);
    }
  }

  public redraw() {
    this.ngZone.runOutsideAngular(() => {
      this.stage?.batchDraw();
    });
  }

  public redrawOverlay() {
    this.ngZone.runOutsideAngular(() => {
      this.layers?.overlay.batchDraw();
    });
  }

  private updateSize(stageWidth: number, stageHeight: number) {
    this.size = { width: stageWidth, height: stageHeight };
  }

  private initializeLayers() {
    if (this.stage) {
      this.layers = {
        background: new Konva.Layer({
          id: 'backgroundLayer',
          listening: false,
        }),
        overlay: new Konva.Layer({
          id: 'overlayLayer',
          listening: false,
        }),
        selection: new Konva.Layer({
          id: 'selectionLayer',
          listening: false,
        }),
        boundaries: new Konva.Layer({
          id: 'boundariesLayer',
        }),
        playhead: new Konva.Layer({
          id: 'playheadLayer',
          listening: false,
        }),
        mouseCaret: new Konva.Layer({
          id: 'mouseCaretLayer',
          listening: false,
        }),
        scrollBars: new Konva.Layer({
          id: 'scrollBars',
        }),
      };

      // Event delegation on boundaries layer (3 listeners total instead of 3 per boundary)
      this.layers.boundaries.on('mousedown', (evt) => {
        const boundaryId = evt.target?.attrs?.['boundaryId'];
        if (typeof boundaryId === 'number' && !this.settings.boundaries.readonly) {
          this.dragableBoundaryID = boundaryId;
        }
      });
      this.layers.boundaries.on('mouseenter', (evt) => {
        const boundaryId = evt.target?.attrs?.['boundaryId'];
        if (typeof boundaryId === 'number' && this.konvaContainer !== undefined) {
          this.renderer?.setStyle(this.konvaContainer, 'cursor', 'move');
        }
      });
      this.layers.boundaries.on('mouseleave', (evt) => {
        const boundaryId = evt.target?.attrs?.['boundaryId'];
        if (typeof boundaryId === 'number' && this.konvaContainer !== undefined) {
          this.renderer?.setStyle(this.konvaContainer, 'cursor', 'auto');
        }
      });

      this.stage.on('wheel', this.onWheel);
    }
  }

  private onWheel = (event: Konva.KonvaEventObject<WheelEvent>) => {
    if (this.canvasElements?.scrollBar !== undefined && this.canvasElements?.scrollbarSelector !== undefined && this.size?.height !== undefined) {
      event.evt.preventDefault();
      let newY = Math.max(0, Math.min(this.canvasElements.scrollBar.height(), this.canvasElements.scrollbarSelector.y() + event.evt.deltaY / 2));
      newY = Math.max(Math.min(newY, this.size.height - this.canvasElements.scrollbarSelector.height()), 0);
      this.canvasElements.scrollbarSelector.y(newY);
      this.layers?.scrollBars.batchDraw();
      this.onScrollbarDragged();
    }
  };

  private scrollWithDeltaY(deltaY: number) {
    if (this.layers !== undefined && this.stage !== undefined && this.canvasElements?.lastLine !== undefined) {
      const newY = (this.canvasElements.lastLine.y() + this.canvasElements.lastLine.height()) * deltaY;

      if (newY !== this.layers.background.y()) {
        this.ngZone.runOutsideAngular(() => {
          if (!this.layers) {
            return;
          }
          // Move all content layers in lockstep while keeping scrollBars fixed
          this.layers.background.y(newY);
          this.layers.overlay.y(newY);
          this.layers.selection.y(newY);
          this.layers.boundaries.y(newY);
          this.layers.playhead.y(newY);
          this.layers.mouseCaret.y(newY);

          this.updateViewPort();
          this.showOnlyLinesInViewport();
          this.syncVisibleSegments();
          this.updateBoundaryVisibility();

          this.layers.background.batchDraw();
          this.layers.overlay.batchDraw();
          this.layers.selection.batchDraw();
          this.layers.boundaries.batchDraw();
          this.layers.playhead.batchDraw();
          this.layers.mouseCaret.batchDraw();
        });
      }
    }
  }

  private onScrollbarDragged = () => {
    if (this.canvasElements.scrollbarSelector !== undefined && this.canvasElements?.scrollBar) {
      const scrollBarHeight = this.canvasElements.scrollBar.height();
      if (scrollBarHeight > 0) {
        const delta = this.canvasElements.scrollbarSelector.y() / scrollBarHeight;
        this.scrollWithDeltaY(-delta);
      }
    }
  };

  private removeEventListenersFromContainer(container: HTMLElement) {
    container.removeEventListener('mousemove', this.onMouseMove);
    container.removeEventListener('mousedown', this.mouseChange);
    container.removeEventListener('mouseup', this.mouseChange);
  }

  private addEventListenersForContainer(container: HTMLElement) {
    container.addEventListener('mousemove', this.onMouseMove);
    container.addEventListener('mousedown', this.mouseChange);
    container.addEventListener('mouseup', this.mouseChange);
  }

  private attachWindowDragListeners() {
    if (!this.windowDragListenersAttached) {
      this.windowDragListenersAttached = true;
      this.ngZone.runOutsideAngular(() => {
        window.addEventListener('mouseup', this.onWindowMouseUp);
      });
    }
  }

  private detachWindowDragListeners() {
    if (this.windowDragListenersAttached) {
      this.windowDragListenersAttached = false;
      window.removeEventListener('mouseup', this.onWindowMouseUp);
    }
  }

  private onWindowMouseUp = (event: MouseEvent) => {
    this.detachWindowDragListeners();
    if (this._mouseDown || this._dragableBoundaryID > -1) {
      void this.mouseChange(event);
    }
  };

  /**
   * Computes pointer coordinates relative to konvaContainer using standard
   * getBoundingClientRect() instead of deprecated/browser-inconsistent event.layerX/Y.
   */
  private getContainerPointerPosition(event: MouseEvent): { x: number; y: number } {
    if (this.konvaContainer) {
      const rect = this.konvaContainer.getBoundingClientRect();
      return {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
    }
    return {
      x: (event as any).layerX ?? 0,
      y: (event as any).layerY ?? 0,
    };
  }

  private mouseChange = async (event: MouseEvent) => {
    if (typeof event.shiftKey === 'boolean') {
      this.shiftPressed = event.shiftKey;
    }

    if (event.type === 'mousedown') {
      this.stage?.container().focus();
      this.attachWindowDragListeners();
    } else if (event.type === 'mouseup') {
      this.detachWindowDragListeners();
    }

    if (this.innerWidth && this.layers !== undefined) {
      const pointer = this.getContainerPointerPosition(event);
      const tempLine = this.getLineNumber(pointer.x, pointer.y + Math.abs(this.layers.background.y()));
      this.hoveredLine = tempLine > -1 ? tempLine : Math.max(0, this.hoveredLine);
      const maxLines = Math.max(1, this.getNumberOfLines());
      const restAbsX = this.hoveredLine * this.innerWidth;
      const lineWidth = this.hoveredLine === maxLines - 1 && maxLines > 1 ? this.AudioPxWidth - restAbsX : this.innerWidth;
      const localX = Math.max(0, Math.min(pointer.x - this.settings.margin.left, lineWidth));
      const absXPos = Math.min(this.hoveredLine * this.innerWidth + localX, this.AudioPxWidth);
      const isFinishingBoundaryDrag = event.type === 'mouseup' && this._dragableBoundaryID > -1;

      if (
        (absXPos > 0 || isFinishingBoundaryDrag) &&
        this.settings?.selection.enabled &&
        this.audioChunk &&
        (!this.canvasElements.scrollBar || pointer.x < this.canvasElements.scrollBar.x() || isFinishingBoundaryDrag)
      ) {
        if (event.type === 'mousedown') {
          this.audioChunk.selection.start = this.audioChunk.absolutePlayposition.clone();
          this.audioChunk.selection.end = this.audioChunk.absolutePlayposition.clone();
        }

        await this.setMouseClickPosition(absXPos, this.hoveredLine, event);

        if (this.layers !== undefined) {
          this.playheadController.syncImmediate(true);
        }

        if (event.type !== 'mousedown') {
          this.emitInZone(this.selchange, this.audioChunk.selection);
        }
        this.drawWholeSelection();
      }
      this._focused = true;
    }
  };

  public getLineNumber(_x: number, y: number): number {
    return AudioViewerLayout.getLineNumber(y, Math.max(1, this.getNumberOfLines()), this.settings);
  }

  private onMouseMove = (event: MouseEvent) => {
    if (typeof event.shiftKey === 'boolean') {
      this.shiftPressed = event.shiftKey;
    }

    if (this.canvasElements?.mouseCaret && this.layers && this.stage && this.innerWidth) {
      const pointer = this.getContainerPointerPosition(event);
      const tempLine = this.getLineNumber(pointer.x, pointer.y + Math.abs(this.layers.background.y()));
      this.hoveredLine = tempLine > -1 ? tempLine : Math.max(0, this.hoveredLine);
      const maxLines = Math.max(1, this.getNumberOfLines());
      const restAbsX = this.hoveredLine * this.innerWidth;
      const lineWidth = this.hoveredLine === maxLines - 1 && maxLines > 1 ? this.AudioPxWidth - restAbsX : this.innerWidth;
      const localX = Math.max(0, Math.min(pointer.x - this.settings.margin.left, lineWidth));
      const absXPos = Math.min(this.hoveredLine * this.innerWidth + localX, this.AudioPxWidth);

      if (!this.settings.cursor.fixed) {
        this.canvasElements.mouseCaret.position({
          x: localX + this.settings.margin.left,
          y: this.hoveredLine * this.rowHeight,
        });
        this.layers.mouseCaret.batchDraw();
      }

      this.setMouseMovePosition(absXPos);

      if (this.mousecursorchange.observed) {
        this.emitInZone(this.mousecursorchange, {
          event,
          time: this.mouseCursor,
        });
      }
      this._focused = true;
    }
  };

  focus() {
    this.stage?.container().focus();
    this._focused = true;
  }
}
