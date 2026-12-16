import type { BeatGrid } from '../core/types';
import { RealFFT, hann } from './fft';
import { filterCascade, lowpass } from './filters';
import { gridBeats } from './grid';
import { localMax } from './tempo';

function zscore(a: Float64Array): Float64Array {
  let m = 0;
  for (const v of a) m += v;
  m /= Math.max(1, a.length);
  let s = 0;
  for (const v of a) s += (v - m) * (v - m);
  const sd = Math.sqrt(s / Math.max(1, a.length)) || 1;
  return a.map((v) => (v - m) / sd);
}

/** 12-bin chroma of x[start, start+N) (Hann, 110 Hz..2 kHz bins). */
function chromaAt(x: Float32Array, sr: number, start: number, fft: RealFFT, win: Float64Array, buf: Float64Array, re: Float64Array, im: Float64Array, out: Float64Array): void {
  const N = win.length;
  for (let i = 0; i < N; i++) { const j = start + i; buf[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0; }
  fft.forward(buf, re, im);
  out.fill(0);
  const k0 = Math.ceil((110 * N) / sr), k1 = Math.floor((2000 * N) / sr);
  for (let k = k0; k <= k1; k++) {
    const pc = ((Math.round(12 * Math.log2((k * sr) / N / 440)) % 12) + 12 + 9) % 12;
    out[pc] += Math.sqrt(re[k] * re[k] + im[k] * im[k]);
  }
}

/**
 * Downbeat (bar phase) estimation. For every grid beat three features are
 * measured and z-normalised over the track:
 *  - low-frequency accent: log energy of the < 150 Hz signal in the 100 ms after the beat
 *    (kick / bass emphasis on "1");
 *  - harmonic change: 1 − cosine similarity of the chroma of the half-bar after vs.
 *    before the beat (chords tend to change on the downbeat);
 *  - full-band onset strength.
 * Score(phase) = mean over beats of that phase of (low + harmonic + 0.5·onset).
 * Returns the best phase and a 0..1 contrast-based confidence.
 */
export function estimateDownbeat(grid: BeatGrid, x: Float32Array, sr: number, onset: Float32Array, fps: number): { phase: number; confidence: number } {
  const duration = x.length / sr;
  const beats = gridBeats(grid, duration);
  const bpb = grid.beatsPerBar;
  if (beats.length < bpb * 2) return { phase: 0, confidence: 0 };
  const lp = lowpass(150, sr);
  const low = filterCascade(x, new Float32Array(x.length), [lp, lp]);
  const nb = beats.length;
  const fLow = new Float64Array(nb), fHarm = new Float64Array(nb), fOn = new Float64Array(nb);
  const N = 2048 * Math.max(1, Math.round(sr / 11025));
  const fft = new RealFFT(N);
  const win = hann(N);
  const buf = new Float64Array(N), re = new Float64Array(N / 2 + 1), im = new Float64Array(N / 2 + 1);
  const ca = new Float64Array(12), cb = new Float64Array(12);
  const w = Math.round(0.1 * sr);
  const beatSec = 60 / grid.anchors[0].bpm;
  for (let i = 0; i < nb; i++) {
    const s = Math.round(beats[i].sec * sr);
    let e = 0;
    for (let j = Math.max(0, s); j < Math.min(x.length, s + w); j++) e += low[j] * low[j];
    fLow[i] = Math.log10(e + 1e-9);
    fOn[i] = localMax(onset, beats[i].sec * fps, 2);
    const span = Math.round(beatSec * 2 * sr); // half bar
    chromaAt(x, sr, s + Math.round(0.03 * sr), fft, win, buf, re, im, ca);
    chromaAt(x, sr, s - Math.min(span, N) - Math.round(0.03 * sr), fft, win, buf, re, im, cb);
    let d = 0, na = 0, nb2 = 0;
    for (let k = 0; k < 12; k++) { d += ca[k] * cb[k]; na += ca[k] * ca[k]; nb2 += cb[k] * cb[k]; }
    fHarm[i] = na > 0 && nb2 > 0 ? 1 - d / Math.sqrt(na * nb2) : 0;
  }
  const zl = zscore(fLow), zh = zscore(fHarm), zo = zscore(fOn);
  const acc = new Float64Array(bpb), cnt = new Float64Array(bpb);
  for (let i = 0; i < nb; i++) {
    const p = ((beats[i].idx % bpb) + bpb) % bpb;
    acc[p] += zl[i] + zh[i] + 0.5 * zo[i];
    cnt[p]++;
  }
  let best = 0;
  for (let p = 0; p < bpb; p++) { acc[p] /= Math.max(1, cnt[p]); if (acc[p] > acc[best]) best = p; }
  let second = -Infinity;
  for (let p = 0; p < bpb; p++) if (p !== best && acc[p] > second) second = acc[p];
  return { phase: best, confidence: Math.max(0, Math.min(1, (acc[best] - second) / 1.5)) };
}
