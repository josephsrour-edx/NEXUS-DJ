import { RealFFT, hann, nextPow2 } from './fft';

/** Onset-strength envelope (spectral flux) sampled at `fps`. */
export interface OnsetEnvelope {
  /** Normalised onset strength (≥ 0, unit std), full band. */
  env: Float32Array;
  /** Frames per second. Frame t is centred at t / fps seconds. */
  fps: number;
}

/**
 * Spectral-flux onset strength:
 *   STFT (Hann, ~46 ms, hop = frame/8 ≈ 5.8 ms) → log(1 + γ|X|) →
 *   half-wave rectified frame difference summed over bins →
 *   local-mean removal (≈ 0.25 s) → normalise to unit std.
 * Frames are centred (zero padding before t = 0) so frame t ↔ t·hop/sr.
 */
export function onsetEnvelope(x: Float32Array, sr: number, onProgress?: (p: number) => void): OnsetEnvelope {
  const N = nextPow2(Math.round(sr * 0.0464));
  const hop = N >> 3;
  const fps = sr / hop;
  const nFrames = Math.max(1, Math.ceil(x.length / hop));
  const fft = new RealFFT(N);
  const win = hann(N);
  const frame = new Float64Array(N);
  const re = new Float64Array(N / 2 + 1);
  const im = new Float64Array(N / 2 + 1);
  const nb = N / 2 + 1;
  let prev = new Float64Array(nb);
  let cur = new Float64Array(nb);
  const gamma = 1000 / (N / 4); // compress relative to window gain
  const raw = new Float32Array(nFrames);
  const every = Math.max(1, Math.floor(nFrames / 20));

  for (let t = 0; t < nFrames; t++) {
    const start = t * hop - N / 2;
    for (let i = 0; i < N; i++) {
      const j = start + i;
      frame[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0;
    }
    fft.forward(frame, re, im);
    let flux = 0;
    for (let k = 1; k < nb; k++) {
      const m = Math.log(1 + gamma * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
      cur[k] = m;
      const d = m - prev[k];
      if (d > 0) flux += d;
    }
    raw[t] = t === 0 ? 0 : flux;
    const tmp = prev; prev = cur; cur = tmp;
    if (onProgress && t % every === 0) onProgress(t / nFrames);
  }
  return { env: normalise(raw, fps), fps };
}

/** Remove a moving average (≈0.25 s), half-wave rectify, scale to unit std. */
function normalise(raw: Float32Array, fps: number): Float32Array {
  const n = raw.length;
  const half = Math.max(1, Math.round(fps * 0.125));
  const out = new Float32Array(n);
  let acc = 0;
  let lo = 0, hi = -1;
  for (let t = 0; t < n; t++) {
    const wantHi = Math.min(n - 1, t + half);
    const wantLo = Math.max(0, t - half);
    while (hi < wantHi) acc += raw[++hi];
    while (lo < wantLo) acc -= raw[lo++];
    const mean = acc / (hi - lo + 1);
    const v = raw[t] - mean;
    out[t] = v > 0 ? v : 0;
  }
  let s = 0, s2 = 0;
  for (let t = 0; t < n; t++) { s += out[t]; s2 += out[t] * out[t]; }
  const mean = s / Math.max(1, n);
  const sd = Math.sqrt(Math.max(1e-20, s2 / Math.max(1, n) - mean * mean));
  for (let t = 0; t < n; t++) out[t] /= sd;
  return out;
}

/**
 * High-resolution attack function for phase refinement: log energy in
 * windows of 2·h samples (h ≈ 1.5 ms), positive first difference. Index j
 * corresponds to time (j·h + h·1.5)/sr ≈ the onset that caused the rise.
 */
export function attackFunction(x: Float32Array, sr: number): { a: Float32Array; rate: number; offsetSec: number } {
  const h = Math.max(4, Math.round(sr * 0.0015));
  const w = 2 * h;
  const n = Math.max(0, Math.floor((x.length - w) / h));
  const a = new Float32Array(n);
  let prev = 0;
  let floor = 0;
  for (let i = 0; i < x.length; i++) floor += x[i] * x[i];
  floor = Math.max(1e-12, (floor / Math.max(1, x.length)) * 1e-4) * w;
  // block energies of h samples; window j = blocks j and j+1
  let eA = 0;
  for (let i = 0; i < h; i++) eA += x[i] * x[i];
  for (let j = 0; j < n; j++) {
    let eB = 0;
    const s = (j + 1) * h;
    for (let i = s; i < s + h; i++) eB += x[i] * x[i];
    const e = eA + eB;
    eA = eB;
    const le = Math.log(e + floor);
    const d = j === 0 ? 0 : le - prev;
    a[j] = d > 0 ? d : 0;
    prev = le;
  }
  return { a, rate: sr / h, offsetSec: (1.5 * h) / sr };
}
