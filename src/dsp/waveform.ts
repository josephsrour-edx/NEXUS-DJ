import type { PcmData, WaveformData } from '../core/types';
import { highpass, lowpass, tiny as t } from './filters';

export const DEFAULT_POINTS_PER_SECOND = 150;
/** Crossover frequencies (Hz) of the 3-band split used for colouring. */
export const WAVEFORM_LOW_XOVER = 250;
export const WAVEFORM_HIGH_XOVER = 4000;

/**
 * Perceptual 0..255 mapping used for every waveform array: square-root
 * (≈ loudness-like compression, keeps quiet passages visible without the
 * flattening of a dB scale). Input is linear amplitude, 1 = full scale.
 */
export function waveformCurve(v: number): number {
  if (!(v > 0)) return 0;
  if (v >= 1) return 255;
  return Math.round(255 * Math.sqrt(v));
}

/** Inverse of waveformCurve (for consumers / tests). */
export function waveformCurveInverse(b: number): number {
  const x = b / 255;
  return x * x;
}

/**
 * Computes the coloured waveform summary from real PCM.
 * peak = max |sample| over all channels; rms = RMS of all channels;
 * low/mid/high = √2·RMS of the mono sum through Linkwitz-Riley 4th-order
 * crossovers at 250 Hz and 4 kHz (so a full-scale sine in one band reads 255).
 */
export function computeWaveform(pcm: PcmData, pointsPerSecond = DEFAULT_POINTS_PER_SECOND, onProgress?: (p: number) => void): WaveformData {
  const sr = pcm.sampleRate;
  const len = Math.min(pcm.length, pcm.channels[0]?.length ?? 0);
  const nCh = pcm.channels.length;
  const nPts = Math.max(0, Math.ceil((len / sr) * pointsPerSecond));
  const peak = new Uint8Array(nPts);
  const rms = new Uint8Array(nPts);
  const low = new Uint8Array(nPts);
  const mid = new Uint8Array(nPts);
  const high = new Uint8Array(nPts);
  if (nPts === 0 || nCh === 0) return { pointsPerSecond, peak, rms, low, mid, high };

  const L = pcm.channels[0];
  const R = nCh > 1 ? pcm.channels[1] : pcm.channels[0];
  const lp = lowpass(WAVEFORM_LOW_XOVER, sr);
  const hpLo = highpass(WAVEFORM_LOW_XOVER, sr);
  const lpHi = lowpass(WAVEFORM_HIGH_XOVER, sr);
  const hp = highpass(WAVEFORM_HIGH_XOVER, sr);
  // Unrolled biquad cascades with scalar state (hot loop).
  const l0 = lp.b0, l1 = lp.b1, l2 = lp.b2, la1 = lp.a1, la2 = lp.a2;
  const h0 = hp.b0, h1 = hp.b1, h2 = hp.b2, ha1 = hp.a1, ha2 = hp.a2;
  const m0 = hpLo.b0, m1 = hpLo.b1, m2 = hpLo.b2, ma1 = hpLo.a1, ma2 = hpLo.a2;
  const n0 = lpHi.b0, n1 = lpHi.b1, n2 = lpHi.b2, na1 = lpHi.a1, na2 = lpHi.a2;
  let lx1 = 0, lx2 = 0, ly1 = 0, ly2 = 0, lz1 = 0, lz2 = 0; // low: 2 stages share x/y/z chain
  let hx1 = 0, hx2 = 0, hy1 = 0, hy2 = 0, hz1 = 0, hz2 = 0;
  let mx1 = 0, mx2 = 0, my1 = 0, my2 = 0, mz1 = 0, mz2 = 0, mw1 = 0, mw2 = 0, mv1 = 0, mv2 = 0;

  const progressEvery = Math.max(1, Math.floor(nPts / 20));
  for (let p = 0; p < nPts; p++) {
    const start = Math.floor((p * sr) / pointsPerSecond);
    const end = Math.min(len, Math.floor(((p + 1) * sr) / pointsPerSecond));
    let pk = 0, sq = 0, sLo = 0, sMid = 0, sHi = 0;
    for (let i = start; i < end; i++) {
      const l = L[i], r = R[i];
      const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
      if (al > pk) pk = al;
      if (ar > pk) pk = ar;
      sq += l * l + r * r;
      const x = 0.5 * (l + r);
      // low: LP -> LP
      const ly = l0 * x + l1 * lx1 + l2 * lx2 - la1 * ly1 - la2 * ly2;
      lx2 = lx1; lx1 = x;
      const lz = l0 * ly + l1 * ly1 + l2 * ly2 - la1 * lz1 - la2 * lz2;
      ly2 = ly1; ly1 = ly; lz2 = lz1; lz1 = lz;
      sLo += lz * lz;
      // high: HP -> HP
      const hy = h0 * x + h1 * hx1 + h2 * hx2 - ha1 * hy1 - ha2 * hy2;
      hx2 = hx1; hx1 = x;
      const hz = h0 * hy + h1 * hy1 + h2 * hy2 - ha1 * hz1 - ha2 * hz2;
      hy2 = hy1; hy1 = hy; hz2 = hz1; hz1 = hz;
      sHi += hz * hz;
      // mid: HP250 -> HP250 -> LP4k -> LP4k
      const my = m0 * x + m1 * mx1 + m2 * mx2 - ma1 * my1 - ma2 * my2;
      mx2 = mx1; mx1 = x;
      const mz = m0 * my + m1 * my1 + m2 * my2 - ma1 * mz1 - ma2 * mz2;
      my2 = my1; my1 = my;
      const mw = n0 * mz + n1 * mz1 + n2 * mz2 - na1 * mw1 - na2 * mw2;
      mz2 = mz1; mz1 = mz;
      const mv = n0 * mw + n1 * mw1 + n2 * mw2 - na1 * mv1 - na2 * mv2;
      mw2 = mw1; mw1 = mw; mv2 = mv1; mv1 = mv;
      sMid += mv * mv;
    }
    // flush subnormal filter states (digital silence makes IIR states underflow)
    if (pk === 0) {
      if (t(ly1) && t(ly2) && t(lz1) && t(lz2)) ly1 = ly2 = lz1 = lz2 = 0;
      if (t(hy1) && t(hy2) && t(hz1) && t(hz2)) hy1 = hy2 = hz1 = hz2 = 0;
      if (t(my1) && t(my2) && t(mz1) && t(mz2) && t(mw1) && t(mw2) && t(mv1) && t(mv2)) my1 = my2 = mz1 = mz2 = mw1 = mw2 = mv1 = mv2 = 0;
    }
    const n = Math.max(1, end - start);
    peak[p] = waveformCurve(pk);
    rms[p] = waveformCurve(Math.sqrt(sq / (2 * n)));
    low[p] = waveformCurve(Math.SQRT2 * Math.sqrt(sLo / n));
    mid[p] = waveformCurve(Math.SQRT2 * Math.sqrt(sMid / n));
    high[p] = waveformCurve(Math.SQRT2 * Math.sqrt(sHi / n));
    if (onProgress && p % progressEvery === 0) onProgress(p / nPts);
  }
  onProgress?.(1);
  return { pointsPerSecond, peak, rms, low, mid, high };
}
