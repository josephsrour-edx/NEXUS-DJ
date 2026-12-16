import type { AnalysisResult, AnalysisStage, BpmRounding, GridMode, WaveformData } from '../core/types';

/** PCM as sent to a worker (channels may be transferred or shared). */
export interface WirePcm {
  sampleRate: number;
  channels: Float32Array[];
  length: number;
  duration: number;
}

export interface WireAnalyzeOpts {
  bpmRange?: [number, number];
  gridMode?: GridMode;
  bpmRounding?: BpmRounding;
  referenceLufs?: number;
  silenceThresholdDb?: number;
  pointsPerSecond?: number;
}

export type ToWorker =
  | { id: number; kind: 'analyze'; pcm: WirePcm; opts: WireAnalyzeOpts }
  | { id: number; kind: 'waveform'; pcm: WirePcm; pointsPerSecond: number };

export type FromWorker =
  | { id: number; type: 'progress'; stage: AnalysisStage; progress: number }
  | { id: number; type: 'analysis'; result: AnalysisResult }
  | { id: number; type: 'waveform'; result: WaveformData }
  | { id: number; type: 'error'; message: string };

/** Transfer list for the waveform arrays of a result. */
export function waveformTransfer(w: WaveformData): ArrayBuffer[] {
  return [w.peak, w.rms, w.low, w.mid, w.high].map((a) => a.buffer as ArrayBuffer);
}
