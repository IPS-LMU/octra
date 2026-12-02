import { OAudiofile } from '@tratt/media';
import { contains } from '@tratt/utilities';
import { FileInfo } from '@tratt/web-media';
import { OAnnotJSON, OLabel, OSegment, OSegmentLevel } from '../annotjson';
import {
  Converter,
  ExportResult,
  IFile,
  ImportResult,
  TrattAnnotationFormatType,
} from './Converter';
import { appendNotCheckMark, stripNotCheckMark } from './not-check-mark';
import {
  SpeakerImportOptions,
  speakerImportSchema,
  speakerPrefix,
  splitSpeaker,
  SPEAKER_LABEL,
} from './speaker';
import { OctraApplication } from './SupportedApplications';

export class CTMConverter extends Converter {
  override _name: TrattAnnotationFormatType = 'CTM';

  public override options = { addSpeakerId: false };

  // http://www1.icsi.berkeley.edu/Speech/docs/sctk-1.2/infmts.htm#ctm_fmt_name_0

  public constructor() {
    super();
    this._applications = [
      {
        application: new OctraApplication(),
      },
    ];
    this._extensions = ['.ctm'];
    this._conversion.export = true;
    this._conversion.import = true;
    this._encoding = 'UTF-8';
    this._category = 'specialist';
    this._multitiers = false;
    this._notice =
      'TRATT does not take the confidency level into account. ' +
      'On export to CTM the confidency value will be set to 1 to all values.';
  }

  public export(
    annotation: OAnnotJSON,
    audiofile: OAudiofile,
    levelnum: number,
  ): ExportResult {
    let result = '';
    let filename = '';

    if (
      levelnum === undefined ||
      levelnum < 0 ||
      levelnum > annotation.levels.length
    ) {
      return {
        error: `CTMConverter needs a levelnumber`,
      };
    }

    if (!annotation) {
      return {
        error: 'Annotation file is undefined or null',
      };
    }

    if (!audiofile?.sampleRate) {
      return {
        error: 'Samplerate is undefined or null',
      };
    }

    const level = annotation.levels[levelnum];

    for (const levelItem of level.items as OSegment[]) {
      const transcript =
        levelItem.getFirstLabelWithoutName('Speaker')?.value ?? '';
      const start =
        Math.round((levelItem.sampleStart! / audiofile.sampleRate) * 100) / 100;
      const duration =
        Math.round((levelItem.sampleDur! / audiofile.sampleRate) * 100) / 100;
      result += `${annotation.name} 1 ${start} ${duration} ${speakerPrefix(
        levelItem,
        this.options.addSpeakerId,
      )}${appendNotCheckMark(
        transcript,
        levelItem.verified,
      )} 1.00\n`;
    }

    filename = annotation.name + this._extensions[0];

    return {
      file: {
        name: filename,
        content: result,
        encoding: 'UTF-8',
        type: 'text/plain',
      },
    };
  }

  override needsOptionsForImport(
    file: IFile,
    audiofile: OAudiofile,
  ): any | undefined {
    return speakerImportSchema();
  }

  public import(
    file: IFile,
    audiofile: OAudiofile,
    options: SpeakerImportOptions = new SpeakerImportOptions(),
  ): ImportResult {
    if (!audiofile?.sampleRate) {
      return {
        error: 'Missing sample rate',
      };
    }
    if (!audiofile?.name) {
      return {
        error: 'Missing audiofile name',
      };
    }
    if (!audiofile?.duration) {
      return {
        error: 'Missing audiofile duration',
      };
    }

    const result = new OAnnotJSON(
      audiofile.name,
      FileInfo.extractFileName(file.name).name,
      audiofile.sampleRate,
    );

    const content = file.content;
    const lines: string[] = content.split('\n');

    // check if filename is equal with audio file
    const filename = lines[0].substr(0, lines[0].indexOf(' '));

    if (contains(file.name, filename) && contains(audiofile.name, filename)) {
      const olevel = new OSegmentLevel('Tier_1');

      let start = 0;
      for (let i = 0; i < lines.length; i++) {
        // a whitespace-only line carries no row and must not be parsed as one
        if (lines[i].trim() !== '') {
          const columns: string[] = lines[i].split(' ');
          let length = 0;
          if (isNaN(Number(columns[2]))) {
            return {
              error: `Parsing error at line ${i + 1} column 3`,
            };
          } else {
            start = Number(columns[2]);
          }

          if (isNaN(Number(columns[3]))) {
            return {
              error: `Parsing error at line ${i + 1} column 4`,
            };
          } else {
            length = Number(columns[3]);
          }
          const sampleRate = audiofile.sampleRate;
          let osegment;

          if (i === 0 && start > 0) {
            // first segment not set
            osegment = new OSegment(
              i + 1,
              0,
              start * sampleRate,
              [new OLabel('Tier_1', '')],
              true,
            );

            olevel.items.push(osegment);
          }

          const olabels: OLabel[] = [];
          // the text may hold several words; a trailing numeric column is the confidence
          const last = columns[columns.length - 1];
          const words =
            columns.length >= 6 && last.trim() !== '' && !isNaN(Number(last))
              ? columns.slice(4, -1)
              : columns.slice(4);
          const split = splitSpeaker(
            words.join(' '),
            options.speakerIdentifierPattern,
          );
          const { text: cleanedText, verified } = stripNotCheckMark(
            split.text,
          );
          olabels.push(new OLabel('Tier_1', cleanedText));
          if (split.speaker) {
            olabels.push(new OLabel(SPEAKER_LABEL, split.speaker));
          }
          osegment = new OSegment(
            i + 1,
            Math.round(start * sampleRate),
            Math.round(length * sampleRate),
            olabels,
            verified,
          );

          olevel.items.push(osegment);

          start += length;
        }
      }
      // Tail unit: `start` is already the end of the last row in seconds
      // (start += length above), audiofile.duration is in samples.
      const tailStart = Math.round(start * audiofile.sampleRate);
      if (olevel.items.length > 0 && tailStart < audiofile.duration) {
        olevel.items.push(
          new OSegment(
            olevel.items[olevel.items.length - 1].id + 1,
            tailStart,
            audiofile.duration - tailStart,
            [new OLabel('Tier_1', '')],
            true,
          ),
        );
      }

      // a leading pad and the first row would otherwise both carry id 1
      olevel.items.forEach((it, k) => (it.id = k + 1));

      result.levels.push(olevel);

      return {
        annotjson: result,
        audiofile: undefined,
        error: '',
      };
    } else {
      return {
        annotjson: undefined,
        audiofile: undefined,
        error: `The file name stated in the CTM file is not the same as the audio file's.`,
      };
    }
  }
}
