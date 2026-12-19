import { SampleUnit } from '@octra/media';
import { AudioChunk, AudioTimeCalculator } from '@octra/web-media';

export class PlayCursor {
  private readonly _innerWidth: number;

  private _absX: number;
  private _timePosDirty = false;
  private _pendingCalc?: AudioTimeCalculator;
  private _pendingChunk?: AudioChunk;

  get absX(): number {
    return this._absX;
  }

  private _timePos: SampleUnit | undefined;

  get timePos(): SampleUnit | undefined {
    if (this._timePosDirty && this._pendingCalc && this._pendingChunk) {
      this._timePos = this._pendingCalc.absXChunktoSampleUnit(
        Math.round(this._absX),
        this._pendingChunk,
      );
      this._timePosDirty = false;
    }
    return this._timePos;
  }

  get relX(): number {
    return this._innerWidth > 0 ? this._absX % this._innerWidth : 0;
  }

  constructor(absX: number, timePos: SampleUnit, innerWidth: number) {
    this._absX = absX;
    this._timePos = timePos;
    this._innerWidth = innerWidth;
  }

  public changeAbsX(
    absx: number,
    audioTCalculator: AudioTimeCalculator,
    audioPxWidth: number,
    chunk: AudioChunk,
  ) {
    this._absX = Math.max(0, Math.min(absx, audioPxWidth));
    this._pendingCalc = audioTCalculator;
    this._pendingChunk = chunk;
    this._timePosDirty = true;
  }

  public changeSamples(
    sample: SampleUnit,
    audioTCalculator: AudioTimeCalculator,
    chunk?: AudioChunk,
  ) {
    this._timePos = sample.clone();
    this._timePosDirty = false;
    const duration =
      chunk !== undefined && chunk.time.start.samples < chunk.time.end.samples
        ? chunk.time.end.sub(chunk.time.start)
        : undefined;

    this._absX = audioTCalculator.samplestoAbsX(sample, duration);
  }
}
