import type { AnalysisResult, AnalysisStage, BpmRounding, GridMode, PcmData } from '../core/types';
import { decimateMix } from './filters';
import { chromagram, detectKey, type KeyProfile } from './key';
import { DEFAULT_REFERENCE_LUFS, autoGain, detectSilence, measureLoudness } from './loudness';
import { barEnergies, detectPhrases, trackEnergy } from './phrase';
import { analyzeRhythm } from './rhythm';
import { DEFAULT_BPM_RANGE } from './tempo';
import { DEFAULT_POINTS_PER_SECOND, computeWaveform } from './waveform';

/** Bump whenever an algorithm change should trigger re-analysis. */
export const ANALYSIS_VERSION = 2; // 2: constant-tempo grids by default

/** Internal analysis rate for tempo and key (decimated mono). */
export const ANALYSIS_RATE = 11025;

export interface AnalyzeOptions {
  bpmRange?: [number, number];
  /** Default 'constant': one BPM for the whole track. */
  gridMode?: GridMode;
  bpmRounding?: BpmRounding;
  referenceLufs?: number;
  silenceThresholdDb?: number;
  pointsPerSecond?: number;
  keyProfile?: KeyProfile;
  onProgress?: (stage: AnalysisStage, progress: number) => void;
}

/** Extra diagnostics not in the shared AnalysisResult contract. */
export interface AnalysisDetails {
  tuningCents: number;
  downbeatConfidence: number;
  timingsMs: Record<string, number>;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Full synchronous analysis of decoded PCM (runs in a Worker or in Node).
 */
export function analyzePcm(pcm: PcmData, opts: AnalyzeOptions = {}): AnalysisResult & { details: AnalysisDetails } {
  const prog = opts.onProgress ?? (() => undefined);
  const timings: Record<string, number> = {};
  const len = Math.min(pcm.length, ...pcm.channels.map((c) => c.length));
  const duration = len / pcm.sampleRate;
  let t = now();
  const lap = (k: string) => { const n = now(); timings[k] = Math.round(n - t); t = n; };

  prog('waveform', 0);
  const waveform = computeWaveform({ ...pcm, length: len }, opts.pointsPerSecond ?? DEFAULT_POINTS_PER_SECOND, (p) => prog('waveform', p));
  lap('waveform');

  prog('tempo', 0);
  const dec = decimateMix(pcm.channels, len, pcm.sampleRate, ANALYSIS_RATE);
  lap('decimate');
  const rhythm = analyzeRhythm(dec.y, dec.sr, opts.bpmRange ?? DEFAULT_BPM_RANGE, (p) => prog('tempo', p), { gridMode: opts.gridMode, bpmRounding: opts.bpmRounding });
  lap('tempo');

  prog('key', 0);
  const chroma = chromagram(dec.y, dec.sr, (p) => prog('key', p));
  const key = detectKey(chroma.chroma, opts.keyProfile);
  lap('key');

  prog('loudness', 0);
  const loud = measureLoudness(pcm.channels, len, pcm.sampleRate, (p) => prog('loudness', p * 0.9));
  const silence = detectSilence(pcm.channels, len, pcm.sampleRate, opts.silenceThresholdDb ?? -60);
  prog('loudness', 1);
  lap('loudness');

  prog('phrase', 0);
  const bars = rhythm.confidence > 0.15 ? barEnergies(rhythm.grid, duration, loud.power100ms, rhythm.onset.env, rhythm.onset.fps) : [];
  const phrases = detectPhrases(bars, duration);
  const energy = trackEnergy(loud.integrated, rhythm.onset.env, rhythm.onset.fps, waveform);
  prog('phrase', 1);
  lap('phrase');
  prog('done', 1);

  return {
    version: ANALYSIS_VERSION,
    duration,
    bpm: rhythm.bpm,
    bpmConfidence: Math.round(rhythm.confidence * 1000) / 1000,
    beatGrid: rhythm.grid,
    key: key.key,
    keyConfidence: Math.round(key.confidence * 1000) / 1000,
    lufs: Math.round(loud.integrated * 100) / 100,
    peakDb: Math.round(loud.peakDb * 100) / 100,
    autoGainDb: autoGain(loud.integrated, opts.referenceLufs ?? DEFAULT_REFERENCE_LUFS),
    silence,
    phrases,
    energy,
    waveform,
    details: { tuningCents: Math.round(chroma.tuningCents * 10) / 10, downbeatConfidence: rhythm.downbeatConfidence, timingsMs: timings },
  };
}
