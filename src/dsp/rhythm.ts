import type { BeatGrid, BpmRounding, GridMode } from '../core/types';
import { estimateDownbeat } from './downbeat';
import { alignPhase, applyBpmRounding, fitGrid, refineConstantBpm, refitPhaseForBpm, shiftGrid } from './grid';
import { attackFunction, onsetEnvelope, type OnsetEnvelope } from './onset';
import { DEFAULT_BPM_RANGE, beatStrengths, estimateTempo, trackBeats } from './tempo';

export interface RhythmResult {
  bpm: number;
  confidence: number;
  grid: BeatGrid;
  downbeatConfidence: number;
  onset: OnsetEnvelope;
}

export interface RhythmOptions {
  /** 'constant' (default): one BPM for the whole track. 'dynamic': tempo may change where the music drifts. */
  gridMode?: GridMode;
  bpmRounding?: BpmRounding;
}

/**
 * Full tempo / beat / grid / downbeat pipeline on a mono signal
 * (typically the ≈11 kHz decimated mix).
 */
export function analyzeRhythm(x: Float32Array, sr: number, range: [number, number] = DEFAULT_BPM_RANGE, onProgress?: (p: number) => void, opts: RhythmOptions = {}): RhythmResult {
  const gridMode = opts.gridMode ?? 'constant';
  const rounding = opts.bpmRounding ?? 'auto';
  const duration = x.length / sr;
  const onset = onsetEnvelope(x, sr, (p) => onProgress?.(p * 0.5));
  const { env, fps } = onset;
  const est = estimateTempo(env, fps, range);
  onProgress?.(0.6);
  const P = (60 * fps) / est.bpm;
  const beatsF = trackBeats(env, P);
  const strength = beatStrengths(env, beatsF);
  const beatSec = new Float64Array(beatsF.length);
  for (let i = 0; i < beatsF.length; i++) beatSec[i] = beatsF[i] / fps;
  onProgress?.(0.75);

  const fit = fitGrid(beatSec, strength, 60 / est.bpm, gridMode);
  let grid = fit.grid;
  const attack = attackFunction(x, sr);
  if (grid.anchors.length === 1) {
    const bpm = applyBpmRounding(refineConstantBpm(grid.anchors[0].bpm, attack), rounding);
    // use only strong beats for the phase re-fit
    const strong: number[] = [];
    const sorted = Array.from(strength).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)] || 0;
    for (let i = 0; i < beatSec.length; i++) if (strength[i] >= 0.3 * med) strong.push(beatSec[i]);
    const sec = refitPhaseForBpm(Float64Array.from(strong), bpm, grid.anchors[0].sec);
    grid = { ...grid, anchors: [{ sec, bpm, beatIndex: 0 }] };
  } else {
    grid = { ...grid, anchors: grid.anchors.map((a) => ({ ...a, bpm: applyBpmRounding(a.bpm, rounding === 'auto' ? 'exact' : rounding) })) };
  }
  // high-resolution phase alignment (attack folding)
  const dt = alignPhase(grid, duration, attack);
  grid = shiftGrid(grid, dt);
  onProgress?.(0.9);

  const db = estimateDownbeat(grid, x, sr, env, fps);
  grid = { ...grid, downbeatPhase: db.phase };

  // representative BPM: the anchor covering the largest part of the track
  let bpm = grid.anchors[0].bpm;
  if (grid.anchors.length > 1) {
    let bestLen = -1;
    for (let i = 0; i < grid.anchors.length; i++) {
      const end = i + 1 < grid.anchors.length ? grid.anchors[i + 1].sec : duration;
      const len = end - Math.max(0, grid.anchors[i].sec);
      if (len > bestLen) { bestLen = len; bpm = grid.anchors[i].bpm; }
    }
  }
  let confidence = 0.6 * fit.regularity + 0.4 * est.salience;
  if (fit.beatCount < 8) confidence *= 0.3;
  confidence = Math.max(0, Math.min(1, confidence));
  onProgress?.(1);
  return { bpm, confidence, grid, downbeatConfidence: db.confidence, onset };
}
