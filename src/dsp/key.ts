import type { MusicalKey } from '../core/types';
import { RealFFT, hann, nextPow2 } from './fft';

/** Krumhansl & Kessler (1982) probe-tone profiles, C = index 0. */
export const KRUMHANSL_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
export const KRUMHANSL_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
/** Temperley (2001, Kostka-Payne corpus) profiles. */
export const TEMPERLEY_MAJOR = [0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400];
export const TEMPERLEY_MINOR = [0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330];

export type KeyProfile = 'krumhansl' | 'temperley' | 'combined';

export interface Chromagram {
  /** Accumulated, max-normalised 12-bin pitch-class profile (C = 0). */
  chroma: Float64Array;
  /** Estimated tuning offset from A440, in cents (−50..50). */
  tuningCents: number;
  /** Fraction of frames that contained tonal peaks. */
  tonalFrames: number;
}

const FMIN = 55; // A1
const FMAX = 2000;

/**
 * Peak-based chromagram (HPCP-like) from a log-frequency mapping of the STFT:
 *  - Hann frames of ≈0.74 s (8192 @ 11 kHz), 50 % hop;
 *  - spectral peaks 55 Hz..2 kHz above −50 dB re frame max, parabolic
 *    interpolation on log magnitude for sub-bin frequency;
 *  - global tuning = magnitude-weighted circular mean of peak deviations
 *    from the 12-TET A440 grid;
 *  - each peak adds sqrt(magnitude)·cos²(π·d) to its pitch class
 *    (d = distance to nearest tuned semitone, |d| ≤ 0.5);
 *  - per-frame max normalisation, silent frames skipped.
 */
export function chromagram(x: Float32Array, sr: number, onProgress?: (p: number) => void): Chromagram {
  const N = nextPow2(Math.round(sr * 0.74));
  const hop = N >> 1;
  const fft = new RealFFT(N);
  const win = hann(N);
  const frame = new Float64Array(N);
  const re = new Float64Array(N / 2 + 1);
  const im = new Float64Array(N / 2 + 1);
  const mag = new Float64Array(N / 2 + 1);
  const kMin = Math.max(2, Math.floor((FMIN * N) / sr));
  const kMax = Math.min(N / 2 - 2, Math.ceil((FMAX * N) / sr));
  const nFrames = x.length >= N ? Math.floor((x.length - N) / hop) + 1 : x.length > 0 ? 1 : 0;

  // Pass 1: collect peaks (freq, weight) per frame
  const pf: number[] = []; // freqs
  const pw: number[] = []; // weights
  const frameStart: number[] = [];
  let globalMax = 0;
  const frameMax: number[] = [];
  for (let f = 0; f < nFrames; f++) {
    const s = f * hop;
    for (let i = 0; i < N; i++) { const j = s + i; frame[i] = j < x.length ? x[j] * win[i] : 0; }
    fft.forward(frame, re, im);
    let mx = 0;
    for (let k = kMin - 1; k <= kMax + 1; k++) { mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]); if (mag[k] > mx) mx = mag[k]; }
    frameStart.push(pf.length);
    frameMax.push(mx);
    if (mx > globalMax) globalMax = mx;
    const thr = mx * 0.00316; // −50 dB
    for (let k = kMin; k <= kMax; k++) {
      const m = mag[k];
      if (m <= thr || m < mag[k - 1] || m <= mag[k + 1]) continue;
      const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m + 1e-12), c = Math.log(mag[k + 1] + 1e-12);
      const den = a - 2 * b + c;
      const d = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
      pf.push(((k + d) * sr) / N);
      pw.push(Math.exp(b - 0.25 * (a - c) * d));
    }
    if (onProgress && f % 16 === 0) onProgress((0.8 * f) / Math.max(1, nFrames));
  }
  frameStart.push(pf.length);

  // Tuning: circular mean of semitone deviations
  let cs = 0, sn = 0;
  for (let i = 0; i < pf.length; i++) {
    const st = 12 * Math.log2(pf[i] / 440);
    const ang = 2 * Math.PI * (st - Math.round(st));
    const w = Math.sqrt(pw[i]);
    cs += w * Math.cos(ang); sn += w * Math.sin(ang);
  }
  const tuningSemis = cs === 0 && sn === 0 ? 0 : Math.atan2(sn, cs) / (2 * Math.PI);

  // Pass 2: chroma accumulation
  const chroma = new Float64Array(12);
  const fc = new Float64Array(12);
  let tonal = 0;
  for (let f = 0; f < nFrames; f++) {
    if (frameMax[f] < globalMax * 0.001) continue; // −60 dB re loudest frame: silence
    fc.fill(0);
    for (let i = frameStart[f]; i < frameStart[f + 1]; i++) {
      const midi = 69 + 12 * Math.log2(pf[i] / 440) - tuningSemis;
      const r = Math.round(midi);
      const d = midi - r;
      const c = Math.cos(Math.PI * d);
      fc[((r % 12) + 12) % 12] += Math.sqrt(pw[i]) * c * c;
    }
    let m = 0;
    for (let i = 0; i < 12; i++) if (fc[i] > m) m = fc[i];
    if (m <= 0) continue;
    tonal++;
    for (let i = 0; i < 12; i++) chroma[i] += fc[i] / m;
  }
  let m = 0;
  for (let i = 0; i < 12; i++) if (chroma[i] > m) m = chroma[i];
  if (m > 0) for (let i = 0; i < 12; i++) chroma[i] /= m;
  onProgress?.(1);
  return { chroma, tuningCents: tuningSemis * 100, tonalFrames: nFrames ? tonal / nFrames : 0 };
}

function pearson(a: ArrayLike<number>, b: ArrayLike<number>, rot: number): number {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
  ma /= 12; mb /= 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + rot) % 12] - ma; // chroma rotated so that tonic -> 0
    const y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

export interface KeyEstimate {
  key: MusicalKey | null;
  confidence: number;
  /** Correlation for each of the 24 keys: index tonic + (minor ? 12 : 0). */
  scores: Float64Array;
}

/**
 * Key from a chroma vector by correlation with rotated key profiles
 * (Krumhansl-Schmuckler method). 'combined' averages the K-K and Temperley
 * correlations. Confidence = 0.5·max(0, r₁) + 0.5·min(1, (r₁ − r₂)/0.1),
 * where r₂ is the runner-up; null when the signal is not tonal.
 */
export function detectKey(chroma: ArrayLike<number>, profile: KeyProfile = 'combined'): KeyEstimate {
  const scores = new Float64Array(24);
  let flat = true;
  for (let i = 1; i < 12; i++) if (Math.abs(chroma[i] - chroma[0]) > 1e-6) flat = false;
  if (flat) return { key: null, confidence: 0, scores };
  for (let t = 0; t < 12; t++) {
    const kk = [pearson(chroma, KRUMHANSL_MAJOR, t), pearson(chroma, KRUMHANSL_MINOR, t)];
    const te = [pearson(chroma, TEMPERLEY_MAJOR, t), pearson(chroma, TEMPERLEY_MINOR, t)];
    for (let m = 0; m < 2; m++) {
      scores[t + m * 12] = profile === 'krumhansl' ? kk[m] : profile === 'temperley' ? te[m] : 0.5 * (kk[m] + te[m]);
    }
  }
  let b = 0;
  for (let i = 1; i < 24; i++) if (scores[i] > scores[b]) b = i;
  let r2 = -Infinity;
  for (let i = 0; i < 24; i++) if (i !== b && scores[i] > r2) r2 = scores[i];
  const r1 = scores[b];
  if (r1 < 0.2) return { key: null, confidence: 0, scores };
  const confidence = Math.max(0, Math.min(1, 0.5 * Math.max(0, r1) + 0.5 * Math.min(1, (r1 - r2) / 0.1)));
  return { key: { tonic: b % 12, mode: b < 12 ? 'major' : 'minor' }, confidence, scores };
}
