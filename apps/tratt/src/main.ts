/// <reference types="@angular/localize" />

import {
  provideHttpClient,
  withInterceptorsFromDi,
} from '@angular/common/http';
import { importProvidersFrom, provideZoneChangeDetection } from '@angular/core';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import {
  provideRouter,
  withEnabledBlockingInitialNavigation,
} from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import {
  NgbCollapseModule,
  NgbDropdownModule,
  NgbModalModule,
  NgbNavModule,
  NgbOffcanvasModule,
  NgbPopoverModule,
  NgbTooltipModule,
} from '@ng-bootstrap/ng-bootstrap';
import { EffectsModule } from '@ngrx/effects';
import { StoreModule } from '@ngrx/store';
import { StoreDevtoolsModule } from '@ngrx/store-devtools';
import { NgxOctraApiModule } from '@octra/ngx-octra-api';
import {
  MultiThreadingService,
  TrattComponentsModule,
} from '@tratt/ngx-components';
import { TrattUtilitiesModule } from '@tratt/ngx-utilities';
import 'jodit/esm/plugins/justify/justify.js';
import {
  provideNgxWebstorage,
  withLocalStorage,
  withNgxWebstorageConfig,
  withSessionStorage,
} from 'ngx-webstorage';
import { AppComponent } from './app/app.component';
import { APP_ROUTES } from './app/app.routes';
import { SHARED_PROVIDERS } from './app/app.shared.providers';
import { TranslocoRootModule } from './app/app.transloco';
import { NavbarService } from './app/core/component/navbar/navbar.service';
import { MODALS_PROVIDERS } from './app/core/modals/modals.providers';
import { TrattModalService } from './app/core/modals/tratt-modal.service';
import { ReloadFileGuard } from './app/core/pages/intern/reload-file/reload-file.activateguard';
import { PagesModule } from './app/core/pages/pages.module';
import { ALoginGuard, DeALoginGuard } from './app/core/shared/guard';
import { TranscActivateGuard } from './app/core/shared/guard/transcr.activateguard';
import { AudioService, SettingsService } from './app/core/shared/service';
import { AppStorageService } from './app/core/shared/service/appstorage.service';
import { BugReportService } from './app/core/shared/service/bug-report.service';
import { CompatibilityService } from './app/core/shared/service/compatibility.service';
import { IDBService } from './app/core/shared/service/idb.service';
import { LOCAL_DIARIZATION_WORKER_FACTORY } from './app/core/shared/service/local-diarization-worker.token';
import { rememberLaunchSearch } from './app/core/shared/workspace/workspace';
import { APIEffects } from './app/core/store/api';
import { ApplicationInitEffects } from './app/core/store/application/application-init.effects';
import { ApplicationSessionEffects } from './app/core/store/application/application-session.effects';
import { ApplicationUiEffects } from './app/core/store/application/application-ui.effects';
import * as fromApplication from './app/core/store/application/application.reducer';
import {
  AuthenticationEffects,
  authenticationReducer,
} from './app/core/store/authentication';
import { IDBEffects } from './app/core/store/idb/idb-effects.service';
import { BundleRestoreEffects } from './app/core/store/login-mode/annotation/bundle-restore.effects';
import { PipelineQueuePersistenceEffects } from './app/core/store/pipeline-queue/pipeline-queue-persistence.effects';
import * as fromPipelineQueue from './app/core/store/pipeline-queue/pipeline-queue.reducer';
import * as fromPipeline from './app/core/store/pipeline/pipeline.reducer';
import * as fromUser from './app/core/store/user/user.reducer';
import { acquireSingleTabLock } from './app/single-tab-lock';
import { environment } from './environments/environment';

// Strip unknown query params before Angular router initializes.
// Matomo and other trackers inject params (pk_vid, link_addon, etc.) that
// confuse Angular's router and cause NG04002 errors.
(function stripUnknownQueryParams() {
  // The workspace is resolved later, after the app has moved to /load and the
  // query is gone, so keep the one the page was opened with.
  rememberLaunchSearch(window.location.search);
  const KNOWN_PARAMS = new Set([
    // VISP workspace launch: ?workspace=visp&projectId=<id>&level=<name>
    'workspace',
    'projectId',
    'level',
    'audio_url',
    'audio_name',
    'audio_type',
    'auto_playback',
    'aType',
    'host',
    'transcript',
    'readonly',
    'embedded',
    'bottomNav',
  ]);
  const url = new URL(window.location.href);
  let dirty = false;
  for (const key of [...url.searchParams.keys()]) {
    if (!KNOWN_PARAMS.has(key)) {
      url.searchParams.delete(key);
      dirty = true;
    }
  }
  if (dirty) {
    history.replaceState(null, '', url.toString());
  }
})();

const start = () =>
  bootstrapApplication(AppComponent, {
    providers: [
      // Routing
      provideZoneChangeDetection(),
      provideRouter(APP_ROUTES, withEnabledBlockingInitialNavigation()),

      // Forms
      FormsModule,
      ReactiveFormsModule,

      // NgRx (requires importProvidersFrom because they return ModuleWithProviders)
      importProvidersFrom(
        StoreModule.forRoot(
          {
            application: fromApplication.reducer,
            authentication: authenticationReducer,
            user: fromUser.reducer,
            pipeline: fromPipeline.reducer,
            pipelineQueue: fromPipelineQueue.reducer,
          },
          {
            metaReducers: !environment.production ? [] : [],
            runtimeChecks: {
              strictActionImmutability: true,
              strictStateImmutability: true,
            },
          },
        ),
      ),
      ...(!environment.production
        ? [
            importProvidersFrom(
              StoreDevtoolsModule.instrument({
                trace: !environment.production,
                maxAge: 200,
                logOnly: !environment.production,
                connectInZone: true,
              }),
            ),
          ]
        : []),
      importProvidersFrom(
        EffectsModule.forRoot([
          IDBEffects,
          BundleRestoreEffects,
          PipelineQueuePersistenceEffects,
          ApplicationInitEffects,
          ApplicationSessionEffects,
          ApplicationUiEffects,
          APIEffects,
          AuthenticationEffects,
        ]),
        EffectsModule.forFeature([]),
      ),

      // Shared & Modals
      ...SHARED_PROVIDERS,
      ...MODALS_PROVIDERS,

      // i18n & UI Modules (standalone or root)
      importProvidersFrom(TranslocoRootModule),
      NgbDropdownModule,
      NgbNavModule,
      NgbModalModule,
      NgbPopoverModule,
      NgbTooltipModule,
      NgbCollapseModule,
      NgbOffcanvasModule,

      // Feature Modules (NgModules must be wrapped in importProvidersFrom)
      importProvidersFrom(PagesModule),
      importProvidersFrom(NgxOctraApiModule),
      TrattComponentsModule,
      TrattUtilitiesModule,

      // Guards & Services
      ALoginGuard,
      DeALoginGuard,
      AudioService,
      TrattModalService,
      NavbarService,
      ReloadFileGuard,
      AppStorageService,
      IDBService,
      TranscActivateGuard,
      SettingsService,
      BugReportService,
      CompatibilityService,
      MultiThreadingService,
      // LocalDiarizationRuntimeService is providedIn: 'root' and needs this
      // factory at the same scope — diarize() already creates a fresh Worker
      // per call (see LocalDiarizationRuntimeService.diarize()'s
      // this.createWorker() call), so root-scoping the factory doesn't lose
      // the "fresh worker per attempt" behavior. This used to live in
      // LoginComponent's own `providers` array as a workaround for a DI scope
      // mismatch bug (see commit 0b192eb67); providing it here alongside the
      // now-root-provided service is the proper fix.
      {
        provide: LOCAL_DIARIZATION_WORKER_FACTORY,
        useValue: () =>
          new Worker(
            new URL(
              './app/core/workers/pyannote-diarization.worker',
              import.meta.url,
            ),
            { type: 'module' },
          ),
      },

      // HTTP & Animation
      provideHttpClient(withInterceptorsFromDi()),
      provideAnimations(),

      // Storage & Service Worker
      provideNgxWebstorage(
        withNgxWebstorageConfig({
          separator: '.',
          prefix: 'custom',
        }),
        withLocalStorage(),
        withSessionStorage(),
      ),
      provideServiceWorker('ngsw-worker.js', {
        enabled: false,
      }),
    ],
  }).catch((err) => {
    console.error(err);
    document.body.innerHTML = `
    <div style="font-family:sans-serif;padding:2rem;max-width:600px;margin:auto;text-align:center;">
      <h1 style="color:#c00;">Tratt failed to start</h1>
      <p>An error occurred during initialization. This may be caused by browser incompatibility or private browsing mode.</p>
      <pre id="tratt-startup-error" style="text-align:left;background:#f5f5f5;padding:1rem;border-radius:4px;overflow:auto;max-height:200px;"></pre>
      <button onclick="location.reload()" style="margin-top:1rem;padding:0.5rem 1.5rem;cursor:pointer;">Retry</button>
    </div>`;
    const errorEl = document.getElementById('tratt-startup-error');
    if (errorEl) {
      errorEl.textContent = err?.message || err;
    }
  });

acquireSingleTabLock().then((first) => {
  if (first) {
    return start();
  }
  document.body.innerHTML = `
    <div style="font-family:sans-serif;padding:2rem;max-width:600px;margin:auto;text-align:center;">
      <h1>Tratt is already open in another tab</h1>
      <p>Two tabs would overwrite each other's saved work. Close the other tab, then retry.</p>
      <button onclick="location.reload()" style="margin-top:1rem;padding:0.5rem 1.5rem;cursor:pointer;">Retry</button>
    </div>`;
});
