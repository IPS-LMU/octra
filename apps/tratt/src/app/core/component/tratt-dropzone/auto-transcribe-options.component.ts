import {
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';
import { formatLanguageLabel } from '@tratt/utilities';
import { isSafariOrWebKit } from '@tratt/web-media';
import { skip } from 'rxjs';
import { TranscriptionOptions } from '../../shared/service/local-transcription.service';
import { buildTranscriptionOptions } from './auto-transcribe-options.helpers';
import {
  loadPipelineSettings,
  savePipelineSettings,
} from './pipeline-settings-storage';

export interface KbWhisperModel {
  /** Translation key suffix for i18n, e.g. 'tiny', 'small', 'medium', 'large'. */
  key: string;
  modelId: string;
  /**
   * Decimal-MB download of the 4-bit ONNX files on WebGPU
   * (`encoder_model_q4` + `decoder_model_merged_q4`). WASM uses the same
   * build unless `sizeMbWasm` is present.
   */
  sizeMb: number;
  /**
   * Decimal-MB download on WASM when it is not the 4-bit build. KB Whisper
   * Tiny and Small request q8 there, whose files are larger; every other
   * model uses q4 on both lanes and leaves this unset.
   */
  sizeMbWasm?: number;
  requiresWebGpu: boolean;
  hasWebgpuVariant: boolean;
  /** Set when the model cannot be used in a browser regardless of hardware. */
  unsupportedReason?: string;
  /** ONNX dtype to request when running on WASM (e.g. 'q8'). */
  dtypeWasm?: string;
  /** ONNX dtype to request when running on WebGPU (e.g. 'q4f16'). */
  dtypeWebgpu?: string;
  /** When present, overrides `key` in the i18n lookup path. */
  i18nKey?: string;
}

export const KB_WHISPER_MODELS: KbWhisperModel[] = [
  {
    key: 'tiny',
    modelId: 'onnx-community/kb-whisper-tiny-ONNX',
    sizeMb: 96,
    sizeMbWasm: 120,
    requiresWebGpu: false,
    hasWebgpuVariant: true,
    dtypeWasm: 'q8',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'small',
    modelId: 'onnx-community/kb-whisper-small-ONNX',
    sizeMb: 299,
    sizeMbWasm: 407,
    requiresWebGpu: false,
    hasWebgpuVariant: true,
    dtypeWasm: 'q8',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'medium',
    modelId: 'onnx-community/kb-whisper-medium-ONNX',
    sizeMb: 679,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'large',
    modelId: 'onnx-community/kb-whisper-large-ONNX',
    sizeMb: 1222,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
];

export const FINNISH_WHISPER_MODELS: KbWhisperModel[] = [
  {
    key: 'tiny',
    i18nKey: 'fi-tiny',
    modelId: 'FredrikKarlssonSpeech/whisper-tiny-finnish-onnx',
    sizeMb: 108,
    requiresWebGpu: false,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'medium',
    i18nKey: 'fi-medium',
    modelId: 'FredrikKarlssonSpeech/whisper-medium-finnish-onnx',
    sizeMb: 712,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'large',
    i18nKey: 'fi-large',
    modelId: 'FredrikKarlssonSpeech/whisper-large-finnish-v3-onnx',
    sizeMb: 1263,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
];

export const NORWEGIAN_WHISPER_MODELS: KbWhisperModel[] = [
  {
    key: 'tiny',
    i18nKey: 'nb-tiny',
    modelId: 'FredrikKarlssonSpeech/nb-whisper-tiny-onnx',
    sizeMb: 108,
    requiresWebGpu: false,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'small',
    i18nKey: 'nb-small',
    modelId: 'FredrikKarlssonSpeech/nb-whisper-small-onnx',
    sizeMb: 324,
    requiresWebGpu: false,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'medium',
    i18nKey: 'nb-medium',
    modelId: 'FredrikKarlssonSpeech/nb-whisper-medium-onnx',
    sizeMb: 712,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'large',
    i18nKey: 'nb-large',
    modelId: 'FredrikKarlssonSpeech/nb-whisper-large-onnx',
    sizeMb: 1263,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'large-verbatim',
    i18nKey: 'nb-large-verbatim',
    modelId: 'FredrikKarlssonSpeech/nb-whisper-large-verbatim-onnx',
    sizeMb: 1222,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
];

/**
 * Sami models are fine-tuned from Whisper checkpoints that reuse an existing
 * language token (see SAMI_WHISPER_LANGUAGE), so each has one size only.
 */
export const NORTHERN_SAMI_WHISPER_MODELS: KbWhisperModel[] = [
  {
    key: 'large',
    i18nKey: 'se-large',
    modelId: 'FredrikKarlssonSpeech/whisper-large-sme-onnx',
    sizeMb: 1221,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
];

export const LULE_SAMI_WHISPER_MODELS: KbWhisperModel[] = [
  {
    key: 'large',
    i18nKey: 'smj-large',
    modelId: 'FredrikKarlssonSpeech/salmon-whisper-large-smj-lr7e-5-onnx',
    sizeMb: 1221,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
];

/** Whisper has no Sami tokens: the fine-tunes decode with these instead. */
const SAMI_WHISPER_LANGUAGE: Record<string, string> = { se: 'fi', smj: 'et' };

export const OPENAI_WHISPER_MODELS: KbWhisperModel[] = [
  {
    key: 'tiny',
    i18nKey: 'openai-tiny',
    modelId: 'onnx-community/whisper-tiny-ONNX',
    sizeMb: 96,
    requiresWebGpu: false,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'small',
    i18nKey: 'openai-small',
    modelId: 'onnx-community/whisper-small',
    sizeMb: 299,
    requiresWebGpu: false,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'large-v3-turbo',
    i18nKey: 'openai-large-v3-turbo',
    modelId: 'onnx-community/whisper-large-v3-turbo',
    sizeMb: 759,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
  {
    key: 'large-v3',
    i18nKey: 'openai-large-v3',
    modelId: 'onnx-community/whisper-large-v3-ONNX',
    sizeMb: 1222,
    requiresWebGpu: true,
    hasWebgpuVariant: true,
    dtypeWasm: 'q4',
    dtypeWebgpu: 'q4',
  },
];

export interface WhisperLanguage {
  code: string;
  name: string;
}

export const WHISPER_LANGUAGES: WhisperLanguage[] = [
  { code: 'sv', name: 'Swedish' },
  { code: 'se', name: 'Northern Sami' },
  { code: 'smj', name: 'Lule Sami' },
  { code: 'af', name: 'Afrikaans' },
  { code: 'sq', name: 'Albanian' },
  { code: 'am', name: 'Amharic' },
  { code: 'ar', name: 'Arabic' },
  { code: 'hy', name: 'Armenian' },
  { code: 'as', name: 'Assamese' },
  { code: 'az', name: 'Azerbaijani' },
  { code: 'ba', name: 'Bashkir' },
  { code: 'eu', name: 'Basque' },
  { code: 'be', name: 'Belarusian' },
  { code: 'bn', name: 'Bengali' },
  { code: 'bs', name: 'Bosnian' },
  { code: 'br', name: 'Breton' },
  { code: 'bg', name: 'Bulgarian' },
  { code: 'yue', name: 'Cantonese' },
  { code: 'ca', name: 'Catalan' },
  { code: 'zh', name: 'Chinese' },
  { code: 'hr', name: 'Croatian' },
  { code: 'cs', name: 'Czech' },
  { code: 'da', name: 'Danish' },
  { code: 'nl', name: 'Dutch' },
  { code: 'en', name: 'English' },
  { code: 'et', name: 'Estonian' },
  { code: 'fo', name: 'Faroese' },
  { code: 'fi', name: 'Finnish' },
  { code: 'fr', name: 'French' },
  { code: 'gl', name: 'Galician' },
  { code: 'ka', name: 'Georgian' },
  { code: 'de', name: 'German' },
  { code: 'el', name: 'Greek' },
  { code: 'gu', name: 'Gujarati' },
  { code: 'ht', name: 'Haitian Creole' },
  { code: 'ha', name: 'Hausa' },
  { code: 'haw', name: 'Hawaiian' },
  { code: 'he', name: 'Hebrew' },
  { code: 'hi', name: 'Hindi' },
  { code: 'hu', name: 'Hungarian' },
  { code: 'is', name: 'Icelandic' },
  { code: 'id', name: 'Indonesian' },
  { code: 'it', name: 'Italian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'jw', name: 'Javanese' },
  { code: 'kn', name: 'Kannada' },
  { code: 'kk', name: 'Kazakh' },
  { code: 'km', name: 'Khmer' },
  { code: 'ko', name: 'Korean' },
  { code: 'lo', name: 'Lao' },
  { code: 'la', name: 'Latin' },
  { code: 'lv', name: 'Latvian' },
  { code: 'ln', name: 'Lingala' },
  { code: 'lt', name: 'Lithuanian' },
  { code: 'lb', name: 'Luxembourgish' },
  { code: 'mk', name: 'Macedonian' },
  { code: 'mg', name: 'Malagasy' },
  { code: 'ms', name: 'Malay' },
  { code: 'ml', name: 'Malayalam' },
  { code: 'mt', name: 'Maltese' },
  { code: 'mi', name: 'Maori' },
  { code: 'mr', name: 'Marathi' },
  { code: 'mn', name: 'Mongolian' },
  { code: 'my', name: 'Myanmar' },
  { code: 'ne', name: 'Nepali' },
  { code: 'no', name: 'Norwegian' },
  { code: 'nn', name: 'Nynorsk' },
  { code: 'oc', name: 'Occitan' },
  { code: 'ps', name: 'Pashto' },
  { code: 'fa', name: 'Persian' },
  { code: 'pl', name: 'Polish' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'pa', name: 'Punjabi' },
  { code: 'ro', name: 'Romanian' },
  { code: 'ru', name: 'Russian' },
  { code: 'sa', name: 'Sanskrit' },
  { code: 'sr', name: 'Serbian' },
  { code: 'sn', name: 'Shona' },
  { code: 'sd', name: 'Sindhi' },
  { code: 'si', name: 'Sinhala' },
  { code: 'sk', name: 'Slovak' },
  { code: 'sl', name: 'Slovenian' },
  { code: 'so', name: 'Somali' },
  { code: 'es', name: 'Spanish' },
  { code: 'su', name: 'Sundanese' },
  { code: 'sw', name: 'Swahili' },
  { code: 'tl', name: 'Tagalog' },
  { code: 'tg', name: 'Tajik' },
  { code: 'ta', name: 'Tamil' },
  { code: 'tt', name: 'Tatar' },
  { code: 'te', name: 'Telugu' },
  { code: 'th', name: 'Thai' },
  { code: 'bo', name: 'Tibetan' },
  { code: 'tr', name: 'Turkish' },
  { code: 'tk', name: 'Turkmen' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'ur', name: 'Urdu' },
  { code: 'uz', name: 'Uzbek' },
  { code: 'vi', name: 'Vietnamese' },
  { code: 'cy', name: 'Welsh' },
  { code: 'yi', name: 'Yiddish' },
  { code: 'yo', name: 'Yoruba' },
];

const KB_TO_OPENAI_KEY: Record<string, string> = {
  tiny: 'tiny',
  small: 'small',
  medium: 'medium',
  large: 'large-v3',
};
const OPENAI_TO_KB_KEY: Record<string, string> = {
  tiny: 'tiny',
  base: 'tiny',
  small: 'small',
  medium: 'medium',
  'large-v3': 'large',
  'large-v3-turbo': 'large',
};
const DEFAULT_OPENAI_KEY = 'small';
const DEFAULT_KB_KEY = 'medium';

function getModelsForLanguage(lang: string): KbWhisperModel[] {
  if (lang === 'sv') return KB_WHISPER_MODELS;
  if (lang === 'fi') return FINNISH_WHISPER_MODELS;
  if (lang === 'no' || lang === 'nn') return NORWEGIAN_WHISPER_MODELS;
  if (lang === 'se') return NORTHERN_SAMI_WHISPER_MODELS;
  if (lang === 'smj') return LULE_SAMI_WHISPER_MODELS;
  return OPENAI_WHISPER_MODELS;
}

const DEFAULT_KEY_FOR_FAMILY: Record<string, string> = {
  sv: 'medium',
  fi: 'medium',
  no: 'medium',
  nn: 'medium',
  se: 'large',
  smj: 'large',
};

interface SavedTranscribeSettings {
  enabled: boolean;
  language: string;
  modelId: string;
  speakerSegmentationEnabled: boolean;
  numSpeakers: number | null;
}

@Component({
  selector: 'tratt-auto-transcribe-options',
  standalone: true,
  imports: [FormsModule, NgbTooltipModule, TranslocoPipe],
  template: `
    @if (audioLoaded() && !annotationAlreadyLoaded()) {
      <div class="auto-transcribe-options mt-3 p-3 border">
        @if (isSafari()) {
          <div class="alert alert-warning mb-2">
            <i class="fa-solid fa-triangle-exclamation"></i>
            {{ 'login.auto-transcription.safari warning' | transloco }}
          </div>
        }
        <div class="ato-head" [class.ato-head--automatic]="automatic()">
          @if (!automatic()) {
            <i
              class="fa-solid ato-chevron"
              [class.fa-chevron-down]="enabled()"
              [class.fa-chevron-right]="!enabled()"
              aria-hidden="true"
            ></i>
          }
          <label
            class="ato-title"
            [class.ato-title--automatic]="automatic()"
            [attr.for]="idPrefix() + 'autoTranscribeCheck'"
          >
            {{
              (automatic()
                ? 'workbench.pipeline.automatic_label'
                : 'login.auto-transcription.auto-transcribe label'
              ) | transloco
            }}
          </label>
          <div class="form-check form-switch ms-auto mb-0">
            <input
              class="form-check-input"
              type="checkbox"
              role="switch"
              [id]="idPrefix() + 'autoTranscribeCheck'"
              [(ngModel)]="enabled"
              (ngModelChange)="emitChange()"
              [disabled]="isSafari()"
              [class.safari-disabled]="isSafari()"
            />
          </div>
        </div>
        @if (!isSafari() && !compact()) {
          <small class="text-muted d-block mb-2">
            <i class="fa-solid fa-cloud-arrow-down"></i>
            {{ 'login.auto-transcription.requires internet' | transloco }}
          </small>
        }

        @if (enabled() || automatic()) {
          <div class="d-flex flex-column gap-1">
            <div class="mb-2">
              <label
                [attr.for]="idPrefix() + 'languageSelect'"
                class="form-label fw-medium form-label-sm mb-1"
              >
                {{ 'login.auto-transcription.language label' | transloco }}
              </label>
              <select
                class="form-select form-select-sm"
                [id]="idPrefix() + 'languageSelect'"
                [(ngModel)]="selectedLanguage"
                (ngModelChange)="onLanguageChange()"
              >
                @for (lang of languages; track lang.code) {
                  <option [value]="lang.code">{{ lang.label }}</option>
                }
              </select>
            </div>

            @for (model of models; track model.modelId) {
              <div class="form-check">
                <input
                  class="form-check-input"
                  type="radio"
                  [id]="idPrefix() + 'model-' + model.modelId"
                  [value]="model.modelId"
                  [(ngModel)]="selectedModelId"
                  [disabled]="
                    !!model.unsupportedReason ||
                    (model.requiresWebGpu && !hasWebGpu())
                  "
                  (ngModelChange)="emitChange()"
                />
                <label
                  class="form-check-label"
                  [class.text-muted]="
                    !!model.unsupportedReason ||
                    (model.requiresWebGpu && !hasWebGpu())
                  "
                  [for]="idPrefix() + 'model-' + model.modelId"
                  [ngbTooltip]="
                    model.unsupportedReason ??
                    (model.requiresWebGpu && !hasWebGpu()
                      ? ('login.auto-transcription.requires webgpu' | transloco)
                      : null)
                  "
                >
                  {{ modelLabel(model) }}
                </label>
              </div>
            }

            @if (!compact()) {
              @if (selectedLanguage === 'sv') {
                <small class="text-muted d-block mt-1">
                  <i class="fa-solid fa-circle-info"></i>
                  {{
                    'login.auto-transcription.swedish kb-whisper hint'
                      | transloco
                  }}
                </small>
              }
              @if (selectedLanguage === 'fi') {
                <small class="text-muted d-block mt-1">
                  <i class="fa-solid fa-circle-info"></i>
                  {{
                    'login.auto-transcription.finnish fine-tuned hint'
                      | transloco
                  }}
                </small>
              }
              @if (selectedLanguage === 'no' || selectedLanguage === 'nn') {
                <small class="text-muted d-block mt-1">
                  <i class="fa-solid fa-circle-info"></i>
                  {{
                    'login.auto-transcription.norwegian fine-tuned hint'
                      | transloco
                  }}
                </small>
              }

              @if (selectedLanguage === 'se' || selectedLanguage === 'smj') {
                <small class="text-muted d-block mt-1">
                  <i class="fa-solid fa-circle-info"></i>
                  {{ 'login.auto-transcription.sami fine-tuned hint' | transloco }}
                </small>
              }

              @if (!hasWebGpu()) {
                <small class="text-muted">
                  <i class="fa-solid fa-triangle-exclamation"></i>
                  {{ 'login.auto-transcription.no webgpu' | transloco }}
                </small>
              }
            }

            <small class="text-muted mt-1">
              <i class="fa-solid fa-circle-info"></i>
              {{
                'login.auto-transcription.model cached after download'
                  | transloco
              }}
            </small>

            <div class="form-check mt-2">
              <input
                class="form-check-input"
                type="checkbox"
                [id]="idPrefix() + 'speakerSegmentationCheck'"
                [(ngModel)]="speakerSegmentationEnabled"
                (ngModelChange)="emitChange()"
              />
              <label
                class="form-check-label"
                [attr.for]="idPrefix() + 'speakerSegmentationCheck'"
              >
                {{
                  'login.auto-transcription.speaker separation label'
                    | transloco
                }}
              </label>
            </div>
            @if (!compact()) {
              <small class="text-muted d-block mt-1">
                {{
                  'login.auto-transcription.speaker separation help' | transloco
                }}
              </small>
            }

            @if (speakerSegmentationEnabled) {
              <div class="mt-2 ms-3">
                <label
                  class="form-label fw-medium small mb-1"
                  [attr.for]="idPrefix() + 'numSpeakersInput'"
                >
                  {{
                    'login.auto-transcription.speaker count label' | transloco
                  }}
                </label>
                <div class="d-flex align-items-center gap-2">
                  <input
                    type="number"
                    [id]="idPrefix() + 'numSpeakersInput'"
                    class="form-control form-control-sm"
                    style="width: 80px"
                    min="1"
                    max="10"
                    [placeholder]="
                      'login.auto-transcription.speaker count auto' | transloco
                    "
                    [(ngModel)]="numSpeakersValue"
                    (ngModelChange)="emitChange()"
                  />
                  <button
                    type="button"
                    class="btn btn-outline-secondary btn-sm"
                    (click)="clearNumSpeakers()"
                    [disabled]="numSpeakers === null"
                  >
                    {{
                      'login.auto-transcription.speaker count auto' | transloco
                    }}
                  </button>
                </div>
                @if (!compact()) {
                  <small class="text-muted d-block mt-1">
                    {{
                      'login.auto-transcription.speaker count help' | transloco
                    }}
                  </small>
                }
              </div>
            }
          </div>
        }
      </div>
    }
  `,
  styles: [
    `
      .auto-transcribe-options {
        background: var(--tratt-surface-page);
        border-color: var(--tratt-border) !important;
        border-radius: 0.5rem !important;
      }
      .ato-head {
        display: flex;
        align-items: center;
        gap: 0.55rem;
      }
      .ato-chevron {
        color: var(--tratt-interactive-text);
        font-size: 0.85em;
      }
      .ato-title {
        font-weight: 500;
        font-size: 1.0625rem;
        margin: 0;
      }
      .ato-title--automatic {
        font-size: 0.9375rem;
      }
      /* "When" (the switch) apart from "how" (the settings below). */
      .ato-head--automatic {
        margin-bottom: 0.75rem;
        padding-bottom: 0.75rem;
        border-bottom: 1px solid var(--tratt-border);
      }
      .form-check-input.safari-disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
    `,
  ],
})
export class AutoTranscribeOptionsComponent implements OnInit {
  readonly audioLoaded = input<boolean>(false);
  readonly annotationAlreadyLoaded = input<boolean>(false);
  readonly optionsChange = output<TranscriptionOptions | null>();

  /**
   * Prefix for every element id this component generates. Default `''`
   * keeps `/local`'s rendered markup byte-identical. `/workbench` mounts a
   * SECOND instance of this component (the pipeline queue's own
   * configuration) which can be on screen at the same time as the dropzone's
   * instance — without a prefix the two would emit duplicate element ids and
   * every `<label for>` would resolve to the first one.
   */
  readonly idPrefix = input<string>('');

  /**
   * Step 6: suppresses decorative `<small>` hints for /workbench's
   * persistent settings dialog. Default `false` keeps /local's full copy.
   * Model labels stay descriptive in both modes: they carry the size tier's
   * accuracy/speed trade-off, which users need to choose.
   */
  readonly compact = input<boolean>(false);

  /**
   * When set, the user's choices are remembered under this localStorage key
   * and restored on the next visit (/workbench's persistent panel). Unset
   * (default) keeps /local starting from the defaults every time.
   */
  readonly persistKey = input<string | undefined>(undefined);

  /**
   * The workbench's mode: the settings are always shown and always emitted
   * (the queue can run whenever the user asks), and the switch only decides
   * whether NEW files are transcribed automatically — read it from
   * `enabled()`. Off (default): the switch turns transcription itself on/off,
   * and `null` is emitted while it is off (/login's single-file flow).
   */
  readonly automatic = input<boolean>(false);

  private readonly transloco = inject(TranslocoService);
  private readonly destroyRef = inject(DestroyRef);

  readonly enabled = signal(false);
  selectedModelId = KB_WHISPER_MODELS[2].modelId; // default: medium
  readonly hasWebGpu = signal(false);
  readonly isSafari = signal(false);
  speakerSegmentationEnabled = false;
  numSpeakers: number | null = null;

  models: KbWhisperModel[] = KB_WHISPER_MODELS;
  readonly languages = WHISPER_LANGUAGES.map((l) => ({
    ...l,
    label: formatLanguageLabel(l.code, l.name),
  }));
  selectedLanguage = this.resolveInitialLanguage();

  constructor() {
    effect(() => {
      // Track signal reads so the effect re-runs when they change
      this.audioLoaded();
      this.annotationAlreadyLoaded();
      this.emitChange();
    });

    this.transloco.langChanges$
      .pipe(
        skip(1), // initial value handled by resolveInitialLanguage()
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((lang: string) => {
        // The UI locale drives the transcription language, also when the
        // panel remembers its choices (the new language is saved too).
        const exists = this.languages.some((l) => l.code === lang);
        if (exists && this.selectedLanguage !== lang) {
          this.selectedLanguage = lang;
          this.onLanguageChange();
        }
      });
  }

  private resolveInitialLanguage(): string {
    const uiLang = this.transloco.getActiveLang();
    return this.languages.some((l) => l.code === uiLang) ? uiLang : 'sv';
  }

  // Nothing is saved before the stored choices were applied: an early
  // emit with the defaults would overwrite them.
  private settingsRestored = false;

  async ngOnInit(): Promise<void> {
    const saved = loadPipelineSettings<SavedTranscribeSettings>(
      this.persistKey(),
    );
    this.settingsRestored = true;
    if (
      saved?.language &&
      this.languages.some((l) => l.code === saved.language)
    ) {
      this.selectedLanguage = saved.language;
    }
    this.onLanguageChange(); // sync model list to the initial language
    if (saved) {
      if (
        saved.modelId &&
        this.models.some((m) => m.modelId === saved.modelId)
      ) {
        this.selectedModelId = saved.modelId;
      }
      if (typeof saved.speakerSegmentationEnabled === 'boolean') {
        this.speakerSegmentationEnabled = saved.speakerSegmentationEnabled;
      }
      if (saved.numSpeakers === null || typeof saved.numSpeakers === 'number') {
        this.numSpeakers = saved.numSpeakers;
      }
      if (typeof saved.enabled === 'boolean') {
        this.enabled.set(saved.enabled);
      }
      this.emitChange();
    }
    this.isSafari.set(isSafariOrWebKit());
    if (this.automatic() && this.isSafari()) {
      this.emitChange(); // no transcription in Safari: emit null
    }
    try {
      const nav = navigator as Navigator & {
        gpu?: { requestAdapter(): Promise<unknown> | null };
      };
      if (nav.gpu) {
        const adapter = await nav.gpu.requestAdapter();
        this.hasWebGpu.set(!!adapter);
      }
    } catch {
      this.hasWebGpu.set(false);
    }
    this.ensureRunnableModelSelection();
  }

  onLanguageChange(): void {
    const currentKey =
      this.models.find((m) => m.modelId === this.selectedModelId)?.key ?? '';
    const newModels = getModelsForLanguage(this.selectedLanguage);
    const defaultKey =
      DEFAULT_KEY_FOR_FAMILY[this.selectedLanguage] ?? DEFAULT_OPENAI_KEY;
    // Normalize OpenAI variant keys to canonical tier names
    const canonicalKey =
      KB_TO_OPENAI_KEY[currentKey] ?? // handles KB→canonical if switching from sv
      OPENAI_TO_KB_KEY[currentKey] ?? // handles openai→canonical
      currentKey; // already canonical (fi/nb models)
    this.models = newModels;
    this.selectedModelId = (
      newModels.find((m) => m.key === canonicalKey) ??
      newModels.find((m) => m.key === defaultKey)!
    ).modelId;
    this.emitChange();
  }

  /**
   * True when `model` can actually run on this browser: not CPU-unsupported,
   * and not WebGPU-required on a machine without WebGPU.
   */
  private isModelRunnable(model: KbWhisperModel): boolean {
    return (
      !model.unsupportedReason && (!model.requiresWebGpu || this.hasWebGpu())
    );
  }

  /**
   * After WebGPU detection resolves, downgrade the selected model to a
   * runnable one when the preselect (medium for sv/no/fi/nn) or a saved
   * choice needs WebGPU the browser does not have. Never upgrades: an
   * explicit runnable choice is left alone.
   */
  private ensureRunnableModelSelection(): void {
    const selected = this.models.find((m) => m.modelId === this.selectedModelId);
    if (selected && this.isModelRunnable(selected)) {
      return;
    }
    const fallback = this.models.find((m) => this.isModelRunnable(m));
    if (fallback) {
      this.selectedModelId = fallback.modelId;
      this.emitChange();
    }
  }

  get numSpeakersValue(): number | '' {
    return this.numSpeakers ?? '';
  }

  set numSpeakersValue(v: number | '') {
    this.numSpeakers = v === '' || isNaN(Number(v)) ? null : Number(v);
  }

  clearNumSpeakers(): void {
    this.numSpeakers = null;
    this.emitChange();
  }

  modelLabel(model: KbWhisperModel): string {
    const size = this.formatSizeMb(this.modelSizeMb(model));
    return this.transloco.translate(
      this.hasWebGpu() && model.hasWebgpuVariant
        ? `login.auto-transcription.models.${model.i18nKey ?? model.key}.webgpu`
        : `login.auto-transcription.models.${model.i18nKey ?? model.key}.wasm`,
      { size },
    );
  }

  /**
   * The download the browser will actually perform: `sizeMb` is the 4-bit
   * build, which every WebGPU path fetches; WASM fetches it too unless the
   * model requests q8 there (KB Whisper Tiny and Small).
   */
  private modelSizeMb(model: KbWhisperModel): number {
    return this.hasWebGpu() && model.hasWebgpuVariant
      ? model.sizeMb
      : (model.sizeMbWasm ?? model.sizeMb);
  }

  /** Whole decimal MB below 1 GB, one decimal GB above, locale-aware comma. */
  private formatSizeMb(sizeMb: number): string {
    const locale = this.transloco.getActiveLang();
    if (sizeMb >= 1000) {
      const gb = new Intl.NumberFormat(locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(sizeMb / 1000);
      return `${gb} GB`;
    }
    return `${Math.round(sizeMb)} MB`;
  }

  /** Switch auto-transcription off (and remember it), e.g. while loading an archive. */
  disable(): void {
    this.enabled.set(false);
    this.emitChange();
  }

  /** Switch auto-transcription on (and remember it), e.g. when the user picks
   * a file on the welcome page to have it transcribed. */
  enable(): void {
    this.enabled.set(true);
    this.emitChange();
  }

  emitChange(): void {
    if (this.settingsRestored) {
      savePipelineSettings<SavedTranscribeSettings>(this.persistKey(), {
        enabled: this.enabled(),
        language: this.selectedLanguage,
        modelId: this.selectedModelId,
        speakerSegmentationEnabled: this.speakerSegmentationEnabled,
        numSpeakers: this.numSpeakers,
      });
    }
    const model = this.models.find((m) => m.modelId === this.selectedModelId);
    const dtype = this.hasWebGpu() ? model?.dtypeWebgpu : model?.dtypeWasm;
    const opts = buildTranscriptionOptions({
      audioLoaded: this.audioLoaded(),
      annotationAlreadyLoaded: this.annotationAlreadyLoaded(),
      enabled: this.automatic() ? !this.isSafari() : this.enabled(),
      modelId: this.selectedModelId,
      useWebGPU: this.hasWebGpu(),
      dtype,
      language:
        SAMI_WHISPER_LANGUAGE[this.selectedLanguage] ?? this.selectedLanguage,
      speakerSegmentationEnabled: this.speakerSegmentationEnabled,
      numSpeakers: this.numSpeakers,
    });
    this.optionsChange.emit(opts);
  }
}
