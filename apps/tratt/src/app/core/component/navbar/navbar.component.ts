import {
  NgClass,
  NgStyle,
  NgTemplateOutlet,
  UpperCasePipe,
} from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnInit,
  TemplateRef,
  ViewChild,
  inject,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import {
  NgbCollapse,
  NgbDropdown,
  NgbDropdownItem,
  NgbDropdownMenu,
  NgbDropdownToggle,
  NgbModalRef,
  NgbOffcanvas,
} from '@ng-bootstrap/ng-bootstrap';
import { AccountRole, ProjectDto } from '@octra/api-types';
import { OctraAPIService } from '@octra/ngx-octra-api';
import {
  AnnotationLevelType,
  TrattAnnotationAnyLevel,
  TrattAnnotationSegment,
} from '@tratt/annotation';
import { TrattComponentsModule } from '@tratt/ngx-components';
import { TimespanPipe } from '@tratt/ngx-utilities';
import { BUILD_INFO } from '../../../build-info';
import { environment } from '../../../../environments/environment';
import { AppInfo } from '../../../app.info';
import { editorComponents } from '../../../editors/components';
import { AboutModalComponent } from '../../modals/about-modal/about-modal.component';
import {
  AddTranslatedLevelModalComponent,
  AddTranslatedLevelResult,
} from '../../modals/add-translated-level-modal/add-translated-level-modal.component';
import { ExportFilesModalComponent } from '../../modals/export-files-modal/export-files-modal.component';
import { StatisticsModalComponent } from '../../modals/statistics-modal/statistics-modal.component';
import { ToolsModalComponent } from '../../modals/tools-modal/tools-modal.component';
import { TranslateLinkedLevelModalComponent } from '../../modals/translate-linked-level-modal/translate-linked-level-modal.component';
import { TrattModalService } from '../../modals/tratt-modal.service';
import { YesNoModalComponent } from '../../modals/yes-no-modal/yes-no-modal.component';
import {
  AudioService,
  ManualLinkService,
  SettingsService,
  SpeakerManagementService,
  UserInteractionsService,
} from '../../shared/service';
import { AppStorageService } from '../../shared/service/appstorage.service';
import {
  BugReportService,
  ConsoleEntry,
  ConsoleGroupEntry,
  ConsoleType,
} from '../../shared/service/bug-report.service';
import { HeaderSlotService } from '../../shared/service/header-slot.service';
import { manualPageForUrl } from '../../shared/service/manual-link.service';
import { PendingEditsService } from '../../shared/service/pending-edits.service';
import { ThemeService } from '../../shared/service/theme.service';
import { RecordedFileService } from '../../shared/service/recorded-file.service';
import { LoginMode } from '../../store';
import { ApplicationStoreService } from '../../store/application/application-store.service';
import { AuthenticationStoreService } from '../../store/authentication';
import { AnnotationStoreService } from '../../store/login-mode/annotation/annotation.store.service';
import { DefaultComponent } from '../default.component';
import { TrattLogoComponent } from '../tratt-logo/tratt-logo.component';
import { WorkspaceService } from '../../shared/workspace/workspace.service';
import { NavbarService } from './navbar.service';

@Component({
  selector: 'tratt-navigation',
  templateUrl: './navbar.component.html',
  styleUrls: ['./navbar.component.scss'],
  imports: [
    NgbCollapse,
    RouterLinkActive,
    RouterLink,
    NgClass,
    NgbDropdown,
    NgStyle,
    NgTemplateOutlet,
    TrattLogoComponent,
    NgbDropdownToggle,
    NgbDropdownMenu,
    NgbDropdownItem,
    UpperCasePipe,
    TranslocoPipe,
    TimespanPipe,
    TrattComponentsModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NavigationComponent extends DefaultComponent implements OnInit {
  readonly speakerService = inject(SpeakerManagementService);
  /** Inside Visp, under Visp's own menu bar (see .tratt-header--in-visp). */
  readonly isVisp = inject(WorkspaceService).isVisp;

  modalexport?: NgbModalRef;
  modalTools?: NgbModalRef;
  modalStatistics?: NgbModalRef;

  isCollapsed = true;
  localOnly = false;
  readonly version = BUILD_INFO.version;

  public get environment(): any {
    return environment;
  }

  public get converters(): any[] {
    return AppInfo.converters;
  }

  public get isAdministrator() {
    return (
      this.appStorage.snapshot.authentication.me?.systemRole.label ===
      AccountRole.administrator
    );
  }

  protected readonly LoginMode = LoginMode;

  public get AppInfo(): any {
    return AppInfo;
  }

  /**
   * Where the navigation bar's "Manual" entry points: the chapter for the page
   * the user is on, in the interface language, falling back to the manual's
   * front page.
   */
  public get manualHref(): string {
    return this.manualLink.href;
  }

  /**
   * The logged-out navigation bar always carries a Manual entry. The logged-in
   * one is shared by the transcription page, which offers the manual through
   * its own Help button, and by the workbench, which would otherwise lose the
   * entry as soon as a file is loaded.
   */
  public get showManualEntry(): boolean {
    return manualPageForUrl(this.router.url) !== undefined;
  }

  public get uiService(): UserInteractionsService {
    return this.navbarServ.uiService;
  }

  public get editors() {
    return editorComponents;
  }

  get annotJSONType() {
    return AnnotationLevelType;
  }

  @ViewChild('canvasContent') canvasContent?: TemplateRef<any>;

  public get errorsFound(): boolean {
    let beginCheck = false;
    return (
      this.bugService.console.filter((a) => {
        const hasError = (b: ConsoleEntry) => {
          if (b.type === ConsoleType.ERROR && beginCheck) {
            return true;
          }
          if (
            typeof b.message === 'string' &&
            b.message.indexOf('AFTER RELOAD') > -1
          ) {
            beginCheck = true;
          }
          return false;
        };

        if (
          Object.keys(a).includes('label') ||
          Object.keys(a).includes('entries')
        ) {
          for (const entry of (a as ConsoleGroupEntry).entries) {
            if (hasError(entry)) {
              return true;
            }
          }
          return false;
        } else {
          return hasError(a as ConsoleEntry);
        }
      }).length > 0
    );
  }

  constructor(
    public theme: ThemeService,
    public appStorage: AppStorageService,
    private appStoreService: ApplicationStoreService,
    public navbarServ: NavbarService,
    public sanitizer: DomSanitizer,
    public langService: TranslocoService,
    public headerSlots: HeaderSlotService,
    public modalService: TrattModalService,
    public settService: SettingsService,
    public bugService: BugReportService,
    public annotationStoreService: AnnotationStoreService,
    public authStoreService: AuthenticationStoreService,
    public audio: AudioService,
    public api: OctraAPIService,
    private offcanvasService: NgbOffcanvas,
    private router: Router,
    private manualLink: ManualLinkService,
    public recordedFileService: RecordedFileService,
    private cdr: ChangeDetectorRef,
    private pendingEdits: PendingEditsService,
  ) {
    super();
  }

  private getRouteData(key: string): any {
    let route = this.router.routerState.root;
    while (route) {
      if (route.snapshot.data[key]) {
        return route.snapshot.data[key];
      }
      route = route.firstChild as any;
    }
    return null;
  }

  ngOnInit() {
    this.subscribe(this.navbarServ.onclick, (name) => {
      switch (name) {
        case 'export':
          this.modalexport = this.modalService.openModalRef(
            ExportFilesModalComponent,
            ExportFilesModalComponent.options,
            {
              navbarService: this,
              uiService: this.uiService,
            },
          );
          break;
      }
    });

    this.subscribe(this.navbarServ.openSettings, {
      next: () => {
        this.openEnd();
      },
    });

    this.subscribe(this.router.events, {
      next: () => {
        this.localOnly = !!this.getRouteData('localOnly');
        this.cdr.markForCheck();
      },
    });
  }

  setInterface(newInterface: string) {
    this.navbarServ.interfacechange.emit(newInterface);
  }

  changeLanguage(lang: string) {
    this.langService.setActiveLang(lang);
    this.appStorage.language = lang;
  }

  public interfaceActive(name: string) {
    const found = this.navbarServ.interfaces.find((x) => {
      return name === x;
    });
    return !(found === undefined || false);
  }

  toggleSettings(option: string) {
    (this.appStorage as any)[option] = !(this.appStorage as any)[option];
    if (option === 'logging') {
      this.uiService.enabled = this.appStorage[option];
    }
  }

  public openBugReport() {
    this.appStorage.disableUndoRedo();
    this.appStoreService.setShortcutsEnabled(false);
    this.modalService
      .openBugreportModal()
      .then(() => {
        this.appStorage.enableUndoRedo();
        this.appStoreService.setShortcutsEnabled(true);
        window.location.hash = '';
      })
      .catch((err) => {
        this.appStorage.enableUndoRedo();
        this.appStoreService.setShortcutsEnabled(true);
        console.error(err);
      });
  }

  onLevelNameLeave(event: any, tiernum: number) {
    this.annotationStoreService.changeLevelName(tiernum, event.target.value);
  }

  get speakerIds(): string[] {
    return this.speakerService.getSpeakerIds();
  }

  get hasSpeakers(): boolean {
    return this.appStorage.audioLoaded === true;
  }

  onSpeakerNameLeave(event: Event, oldId: string): void {
    const newId = (event.target as HTMLInputElement).value;
    this.speakerService.rename(oldId, newId);
  }

  onSpeakerRemoveClick(id: string) {
    this.annotationStoreService.removeSpeakerId(id);
  }

  onSpeakerAddClick() {
    const existing = this.speakerService.getSpeakerIds();
    let n = existing.length + 1;
    let newId = `Speaker ${n}`;
    while (existing.includes(newId)) newId = `Speaker ${++n}`;
    this.annotationStoreService.addSpeakerId(newId);
  }

  onLevelAddClick() {
    this.annotationStoreService.addAnnotationLevel(AnnotationLevelType.SEGMENT);
  }

  onAddTranslatedLevelClick() {
    const sourceLevels = this.annotationStoreService.transcript?.levels ?? [];
    this.modalService
      .openModal<
        typeof AddTranslatedLevelModalComponent,
        AddTranslatedLevelResult
      >(
        AddTranslatedLevelModalComponent,
        AddTranslatedLevelModalComponent.options,
        { sourceLevels },
      )
      .then((result) => {
        if (!result) return;
        this.annotationStoreService.addTranslatedLevel(
          result.sourceLevelId,
          result.targetLanguageLabel,
        );
        if (!result.autoTranslate) return;
        // Locate the just-created linked level (same source, matching name).
        const transcript = this.annotationStoreService.transcript;
        const created = transcript?.levels.find(
          (l: any) =>
            l.linkedToLevelId === result.sourceLevelId &&
            l.name === result.targetLanguageLabel,
        );
        const sourceLevel = transcript?.levels.find(
          (l) => l.id === result.sourceLevelId,
        );
        if (created && sourceLevel) {
          this.openTranslateLinkedLevelModal(
            created.id,
            created.name,
            sourceLevel.name,
          );
        }
      })
      .catch((err) => {
        console.error(err);
      });
  }

  private readonly nativeNames = new Map<string, string>();

  /** A language's own name ("Svenska", "한국어") for the language menu. */
  nativeLanguageName(code: string): string {
    let name = this.nativeNames.get(code);
    if (name === undefined) {
      try {
        const own = new Intl.DisplayNames([code], { type: 'language' }).of(
          code,
        );
        name = own ? own.charAt(0).toLocaleUpperCase(code) + own.slice(1) : '';
      } catch {
        name = '';
      }
      this.nativeNames.set(code, name);
    }
    return name;
  }

  onLevelRemoveClick(level: TrattAnnotationAnyLevel<TrattAnnotationSegment>) {
    this.modalService
      .openModal(YesNoModalComponent, YesNoModalComponent.options, {
        message: this.langService.translate('modal.level remove', {
          name: level.name,
        }),
      })
      .then((answer) => {
        if (answer === 'yes') {
          this.appStorage.removeAnnotationLevel(level.id).catch((err) => {
            console.error(err);
          });
        }
      })
      .catch((error) => {
        console.error(error);
      });
  }

  onLevelDuplicateClick(tiernum: number) {
    this.annotationStoreService.duplicateLevel(tiernum);
  }

  onDetachLinkedClick(level: TrattAnnotationAnyLevel<TrattAnnotationSegment>) {
    this.annotationStoreService.detachLinkedLevel(level.id);
  }

  onTranslateLinkedClick(
    level: TrattAnnotationAnyLevel<TrattAnnotationSegment>,
  ) {
    const linkedToLevelId = (level as any).linkedToLevelId as
      number | undefined;
    if (linkedToLevelId === undefined) return;
    const sourceLevel = this.annotationStoreService.transcript?.levels.find(
      (l) => l.id === linkedToLevelId,
    );
    this.openTranslateLinkedLevelModal(
      level.id,
      level.name,
      sourceLevel?.name ?? '',
    );
  }

  private openTranslateLinkedLevelModal(
    linkedLevelId: number,
    linkedLevelName: string,
    sourceLevelName: string,
  ) {
    this.modalService
      .openModal(
        TranslateLinkedLevelModalComponent,
        TranslateLinkedLevelModalComponent.options,
        {
          linkedLevelId,
          linkedLevelName,
          sourceLevelName,
        },
      )
      .catch((err) => {
        console.error(err);
      });
  }

  public selectLevel(tiernum: number) {
    if (this.annotationStoreService.currentLevelIndex === tiernum) {
      return;
    }
    // Commit the editor's debounced typing first: saved after the switch,
    // it would be written into the newly selected level.
    this.pendingEdits.flush();
    this.annotationStoreService.setLevelIndex(tiernum);
  }

  public changeSecondsPerLine(seconds: number) {
    this.appStorage.secondsPerLine = seconds;
  }

  openExportModal() {
    this.modalexport = this.modalService.openModalRef(
      ExportFilesModalComponent,
      ExportFilesModalComponent.options,
      {
        navbarService: this,
        uiService: this.uiService,
      },
    );
  }

  openToolsModal() {
    this.modalTools = this.modalService.openModalRef(
      ToolsModalComponent,
      ToolsModalComponent.options,
    );
  }

  openStatisticsModal() {
    this.modalStatistics = this.modalService.openModalRef(
      StatisticsModalComponent,
      StatisticsModalComponent.options,
    );
  }

  backToProjectsList() {
    this.logout(true);
  }

  async logout(redirectToProjects = false) {
    if (!(await this.recordedFileService.checkUnsaved(this.modalService)))
      return;
    this.recordedFileService.clear();
    if (
      this.appStorage.snapshot.application.mode === LoginMode.ONLINE &&
      this.appStorage.snapshot.onlineMode.currentSession.currentProject
    ) {
      this.annotationStoreService.quit(
        true,
        !redirectToProjects,
        redirectToProjects,
      );
    } else {
      this.appStorage.logout(true);
    }
  }

  getFreeAnnotationTasks(project: ProjectDto | undefined) {
    return (
      project?.statistics?.tasks.find((a) => a.type === 'annotation')?.status
        .free ?? 0
    );
  }

  openAboutModal() {
    this.modalService.openModalRef(
      AboutModalComponent,
      AboutModalComponent.options,
    );
  }

  openEnd() {
    this.appStoreService.setShortcutsEnabled(false);
    const ref = this.offcanvasService.open(this.canvasContent, {
      position: 'end',
    });
    this.subscribe(
      ref.dismissed,
      {
        next: () => {
          this.appStoreService.setShortcutsEnabled(true);
          this.subscriptionManager.removeByTag('canvasDismissed');
        },
      },
      'canvasDismissed',
    );
  }
}
