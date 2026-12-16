import { FFT, nextPow2 } from './fft';

export const DEFAULT_BPM_RANGE: [number, number] = [70, 180];

export interface TempoEstimate {
  /** Coarse tempo (≈ ±0.05 BPM) before grid fitting. */
  bpm: number;
  /** Comb-filter salience of the chosen tempo, 0..1. */
  salience: number;
  /** Ratio of off-beat to on-beat onset strength (used for octave decisions). */
  offbeatRatio: number;
}

/** Autocorrelation of a (non-negative) envelope via FFT; r[0] normalised to 1, unbiased. */
export function autocorrelation(env: Float32Array, maxLag: number): Float64Array {
  const n = env.length;
  const m = nextPow2(2 * n);
  const re = new Float64Array(m);
  const im = new Float64Array(m);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += env[i];
  mean /= Math.max(1, n);
  for (let i = 0; i < n; i++) re[i] = env[i] - mean;
  const fft = new FFT(m);
  fft.transform(re, im);
  for (let i = 0; i < m; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
  fft.transform(re, im, true);
  const L = Math.min(maxLag, n - 1);
  const r = new Float64Array(L + 1);
  const r0 = re[0] / n || 1;
  for (let l = 0; l <= L; l++) r[l] = re[l] / (n - l) / r0;
  return r;
}

function interp(a: ArrayLike<number>, x: number): number {
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= a.length) return 0;
  const f = x - i;
  return a[i] * (1 - f) + a[i + 1] * f;
}

/** Local maximum of `a` in [x - w, x + w] (integer positions). */
function localMax(a: ArrayLike<number>, x: number, w: number): number {
  let m = 0;
  const lo = Math.max(0, Math.floor(x - w));
  const hi = Math.min(a.length - 1, Math.ceil(x + w));
  for (let i = lo; i <= hi; i++) if (a[i] > m) m = a[i];
  return m;
}

/**
 * Mean on-beat and off-beat (half-period) onset strength, measured with a
 * local phase estimate per 16-beat window (robust against slight tempo error).
 */
export function pulseStrengths(env: Float32Array, period: number): { on: number; off: number; evenOdd: number } {
  const win = Math.round(period * 16);
  let on = 0, off = 0, cnt = 0, even = 0, odd = 0;
  for (let w0 = 0; w0 + win <= env.length; w0 += win) {
    let bestPh = 0, best = -1;
    for (let ph = 0; ph < period; ph += 1) {
      let s = 0;
      for (let k = 0; k < 16; k++) s += interp(env, w0 + ph + k * period);
      if (s > best) { best = s; bestPh = ph; }
    }
    for (let k = 0; k < 16; k++) {
      const t = w0 + bestPh + k * period;
      const v = localMax(env, t, 1);
      on += v;
      off += localMax(env, t + period / 2, 1);
      if (k % 2 === 0) even += v; else odd += v;
      cnt++;
    }
  }
  if (cnt === 0) return { on: 0, off: 0, evenOdd: 1 };
  return { on: on / cnt, off: off / cnt, evenOdd: Math.min(even, odd) / Math.max(1e-9, Math.max(even, odd)) };
}

/**
 * Tempo estimation: comb filter bank over the envelope autocorrelation
 * (harmonics 1..4 of each candidate period), weighted by a log-Gaussian
 * perceptual prior centred on 120 BPM (σ = 1 octave), then octave-error
 * resolution: double the tempo if the off-beat pulse is nearly as strong as
 * the on-beat pulse (and 2× is in range).
 */
export function estimateTempo(env: Float32Array, fps: number, range: [number, number] = DEFAULT_BPM_RANGE): TempoEstimate {
  const [lo, hi] = [Math.max(20, Math.min(range[0], range[1])), Math.max(range[0], range[1])];
  const maxLag = Math.ceil(((60 * fps) / lo) * 4) + 4;
  const r = autocorrelation(env, maxLag);
  // 3-tap smoothing to make the comb robust to fractional lags
  const rs = new Float64Array(r.length);
  for (let i = 0; i < r.length; i++) rs[i] = 0.25 * (r[i - 1] ?? r[i]) + 0.5 * r[i] + 0.25 * (r[i + 1] ?? r[i]);

  const step = 0.05;
  const nC = Math.floor((hi - lo) / step) + 1;
  const scores = new Float64Array(nC);
  let bestI = 0;
  for (let c = 0; c < nC; c++) {
    const bpm = lo + c * step;
    const L = (60 * fps) / bpm;
    let s = 0;
    for (let k = 1; k <= 4; k++) s += Math.max(0, interp(rs, k * L));
    const o = Math.log2(bpm / 120);
    scores[c] = s * Math.exp(-0.5 * o * o);
    if (scores[c] > scores[bestI]) bestI = c;
  }
  let bpm = lo + bestI * step;
  // parabolic refinement of the score peak
  if (bestI > 0 && bestI < nC - 1) {
    const a = scores[bestI - 1], b = scores[bestI], c = scores[bestI + 1];
    const den = a - 2 * b + c;
    if (den < 0) bpm += (0.5 * (a - c) / den) * step;
  }
  const sorted = Array.from(scores).sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)];
  const salience = scores[bestI] > 0 ? Math.max(0, Math.min(1, (scores[bestI] - median) / scores[bestI])) : 0;

  let ps = pulseStrengths(env, (60 * fps) / bpm);
  let ratio = ps.on > 0 ? ps.off / ps.on : 0;
  // Octave resolution: the faster pulse exists with comparable strength.
  if (bpm * 2 <= hi + 0.5 && ratio > 0.6) {
    bpm *= 2;
    ps = pulseStrengths(env, (60 * fps) / bpm);
    ratio = ps.on > 0 ? ps.off / ps.on : 0;
  } else if (bpm / 2 >= lo - 0.5 && bpm > 160 && ps.evenOdd < 0.35) {
    // Strong alternation at a very fast tempo: the half tempo is the beat.
    bpm /= 2;
  }
  return { bpm, salience, offbeatRatio: ratio };
}

/**
 * Dynamic-programming beat tracker (Ellis 2007). Returns beat positions in
 * (fractional) frames, refined by parabolic interpolation on the envelope.
 */
export function trackBeats(env: Float32Array, period: number, tightness = 100): Float64Array {
  const n = env.length;
  if (n === 0) return new Float64Array(0);
  const C = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const pMin = Math.max(1, Math.round(period / 2));
  const pMax = Math.max(pMin + 1, Math.round(period * 2));
  // precomputed transition penalties
  const pen = new Float64Array(pMax + 1);
  for (let d = pMin; d <= pMax; d++) { const l = Math.log(d / period); pen[d] = -tightness * l * l; }
  for (let t = 0; t < n; t++) {
    let best = 0, bi = -1;
    const lo = Math.max(0, t - pMax);
    const hi = t - pMin;
    for (let tau = lo; tau <= hi; tau++) {
      const v = C[tau] + pen[t - tau];
      if (bi < 0 || v > best) { best = v; bi = tau; }
    }
    C[t] = env[t] + (bi >= 0 ? best : 0);
    back[t] = bi >= 0 && best > 0 ? bi : -1;
  }
  // end at the best score within the last period
  let t = n - 1;
  let bestEnd = -Infinity;
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (C[i] > bestEnd) { bestEnd = C[i]; t = i; }
  const beats: number[] = [];
  while (t >= 0) { beats.push(t); t = back[t]; }
  beats.reverse();
  const out = new Float64Array(beats.length);
  for (let i = 0; i < beats.length; i++) {
    // snap to local peak (±2 frames) and refine
    let b = beats[i];
    for (let d = -2; d <= 2; d++) { const j = beats[i] + d; if (j > 0 && j < n - 1 && env[j] > env[b]) b = j; }
    let pos = b;
    if (b > 0 && b < n - 1) {
      const a = env[b - 1], c0 = env[b], c = env[b + 1];
      const den = a - 2 * c0 + c;
      if (den < 0) pos = b + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
    }
    out[i] = pos;
  }
  return out;
}

/** Onset strength at each beat (local max ±1 frame). */
export function beatStrengths(env: Float32Array, beatsFrames: Float64Array): Float64Array {
  const s = new Float64Array(beatsFrames.length);
  for (let i = 0; i < beatsFrames.length; i++) s[i] = localMax(env, beatsFrames[i], 1);
  return s;
}

export { interp as interpolateAt, localMax };
