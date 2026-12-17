import type { BeatGrid, BeatGridAnchor, BpmRounding, GridMode } from '../core/types';

/** Round BPM to 0.01, snapping to the integer when within 0.03. */
export function roundBpm(bpm: number): number {
  const r = Math.round(bpm);
  if (Math.abs(bpm - r) <= 0.03 + 1e-9) return r;
  return Math.round(bpm * 100) / 100;
}

/** Apply the user's BPM rounding preference. */
export function applyBpmRounding(bpm: number, mode: BpmRounding = 'auto'): number {
  if (mode === 'whole') return Math.round(bpm);
  if (mode === 'exact') return Math.round(bpm * 100) / 100;
  return roundBpm(bpm);
}

/** Time (s) of absolute beat index `idx` in a grid (extrapolates before/after anchors). */
export function beatTime(grid: BeatGrid, idx: number): number {
  const an = grid.anchors;
  let a = an[0];
  for (let i = 1; i < an.length; i++) if (an[i].beatIndex <= idx) a = an[i]; else break;
  return a.sec + ((idx - a.beatIndex) * 60) / a.bpm;
}

/** Fractional beat index at time `sec`. */
export function beatIndexAt(grid: BeatGrid, sec: number): number {
  const an = grid.anchors;
  let a = an[0];
  for (let i = 1; i < an.length; i++) if (an[i].sec <= sec) a = an[i]; else break;
  return a.beatIndex + ((sec - a.sec) * a.bpm) / 60;
}

/** All grid beat times in [0, duration). */
export function gridBeats(grid: BeatGrid, duration: number): { idx: number; sec: number }[] {
  const out: { idx: number; sec: number }[] = [];
  let i = Math.ceil(beatIndexAt(grid, 0) - 1e-9);
  for (;;) {
    const t = beatTime(grid, i);
    if (t >= duration) break;
    if (t >= 0) out.push({ idx: i, sec: t });
    i++;
    if (out.length > 200000) break;
  }
  return out;
}

interface Fit { a: number; T: number; sse: number; n: number }

function fitLine(idx: Float64Array, t: Float64Array, w: Float64Array, lo: number, hi: number): Fit {
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = lo; i < hi; i++) {
    const x = idx[i], y = t[i], ww = w[i];
    sw += ww; sx += ww * x; sy += ww * y; sxx += ww * x * x; sxy += ww * x * y;
  }
  const den = sw * sxx - sx * sx;
  const T = den !== 0 ? (sw * sxy - sx * sy) / den : 0;
  const a = sw > 0 ? (sy - T * sx) / sw : 0;
  let sse = 0;
  for (let i = lo; i < hi; i++) { const e = t[i] - (a + T * idx[i]); sse += w[i] * e * e; }
  return { a, T, sse, n: hi - lo };
}

export interface GridFitResult {
  grid: BeatGrid;
  /** Fraction of strong beats within ±8 % of a beat period of the fitted grid. */
  regularity: number;
  beatCount: number;
}

/**
 * Fit a beat grid to tracked beat times.
 * 1. Assign integer beat indices from inter-beat intervals (tolerates skipped beats).
 * 2. Weighted least squares t = a + i·T on strong beats, with outlier rejection.
 * 3. Drift: recursive two-segment split while it explains ≥ 60 % of the
 *    residual energy AND smoothed residuals exceed 15 ms (min 32 beats per
 *    segment, ≤ 16 segments). Steady tracks therefore get exactly one anchor.
 *    Only in 'dynamic' mode: 'constant' (default) always returns one anchor,
 *    the best single tempo over the whole track.
 */
export function fitGrid(beatSec: Float64Array, strength: Float64Array, periodSec: number, mode: GridMode = 'constant'): GridFitResult {
  const n = beatSec.length;
  const empty: GridFitResult = { grid: { anchors: [{ sec: 0, bpm: 120, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 0 }, regularity: 0, beatCount: n };
  if (n < 4 || !(periodSec > 0)) {
    if (periodSec > 0) empty.grid.anchors[0].bpm = 60 / periodSec;
    return empty;
  }
  const idx = new Float64Array(n);
  for (let i = 1; i < n; i++) idx[i] = idx[i - 1] + Math.max(1, Math.round((beatSec[i] - beatSec[i - 1]) / periodSec));

  // weights: strong beats only (trim beats in silence / breakdown filler)
  const sorted = Array.from(strength).sort((a, b) => a - b);
  const med = sorted[Math.floor(n / 2)] || 0;
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = strength[i] >= 0.3 * med && strength[i] > 0 ? 1 : 0;
  if (w.reduce((s, v) => s + v, 0) < 4) w.fill(1);

  const robustFit = (lo: number, hi: number): Fit => {
    let f = fitLine(idx, beatSec, w, lo, hi);
    for (let pass = 0; pass < 2; pass++) {
      let changed = false;
      for (let i = lo; i < hi; i++) {
        if (w[i] === 0) continue;
        if (Math.abs(beatSec[i] - (f.a + f.T * idx[i])) > 0.15 * f.T) { w[i] = 0; changed = true; }
      }
      if (!changed) break;
      f = fitLine(idx, beatSec, w, lo, hi);
    }
    return f;
  };
  const fit = fitLine(idx, beatSec, w, 0, n);

  // recursive drift segmentation on [lo, hi)
  const segs: { lo: number; hi: number; fit: Fit }[] = [];
  const MIN = 32;
  const split = (lo: number, hi: number, f: Fit, depth: number) => {
    if (depth >= 4 || hi - lo < 2 * MIN) { segs.push({ lo, hi, fit: f }); return; }
    // smoothed residual magnitude (moving mean over 8 beats)
    let maxSm = 0;
    for (let i = lo; i + 8 <= hi; i += 4) {
      let s = 0, c = 0;
      for (let j = i; j < i + 8; j++) if (w[j] > 0) { s += beatSec[j] - (f.a + f.T * idx[j]); c++; }
      if (c > 0) maxSm = Math.max(maxSm, Math.abs(s / c));
    }
    if (maxSm < 0.015) { segs.push({ lo, hi, fit: f }); return; }
    let best = Infinity, bs = -1, bl: Fit | null = null, br: Fit | null = null;
    for (let s = lo + MIN; s <= hi - MIN; s += 4) {
      const l = fitLine(idx, beatSec, w, lo, s);
      const r = fitLine(idx, beatSec, w, s, hi);
      if (l.sse + r.sse < best) { best = l.sse + r.sse; bs = s; bl = l; br = r; }
    }
    if (bs < 0 || !bl || !br || best > 0.4 * f.sse) { segs.push({ lo, hi, fit: f }); return; }
    split(lo, bs, bl, depth + 1);
    split(bs, hi, br, depth + 1);
  };
  if (mode === 'dynamic') split(0, n, fit, 0);
  else segs.push({ lo: 0, hi: n, fit });
  // outlier rejection inside each segment (after segmentation so drift is not mistaken for outliers)
  for (const sg of segs) sg.fit = robustFit(sg.lo, sg.hi);

  // regularity
  let good = 0, tot = 0;
  for (const sg of segs) for (let i = sg.lo; i < sg.hi; i++) {
    if (w[i] === 0) continue;
    tot++;
    if (Math.abs(beatSec[i] - (sg.fit.a + sg.fit.T * idx[i])) < 0.08 * sg.fit.T) good++;
  }

  const anchors: BeatGridAnchor[] = segs.map((sg, k) => {
    const i0 = k === 0 ? Math.ceil(-sg.fit.a / sg.fit.T - 1e-9) : idx[sg.lo];
    return { sec: sg.fit.a + sg.fit.T * i0, bpm: 60 / sg.fit.T, beatIndex: i0 };
  });
  const base = anchors[0].beatIndex;
  for (const a of anchors) a.beatIndex -= base;
  return { grid: { anchors, beatsPerBar: 4, downbeatPhase: 0 }, regularity: tot ? good / tot : 0, beatCount: n };
}

/**
 * Re-fit the phase of a single-tempo grid for a fixed (rounded) BPM:
 * least squares on the given beat times keeps the grid centred on the
 * music after BPM snapping.
 */
export function refitPhaseForBpm(beatSec: Float64Array, bpm: number, anchorSec: number): number {
  const T = 60 / bpm;
  // circular mean of the beat phase relative to the anchor
  let c = 0, s = 0;
  for (let i = 0; i < beatSec.length; i++) {
    const ph = ((beatSec[i] - anchorSec) / T) * 2 * Math.PI;
    c += Math.cos(ph); s += Math.sin(ph);
  }
  if (c === 0 && s === 0) return anchorSec;
  const off = (Math.atan2(s, c) / (2 * Math.PI)) * T;
  let sec = anchorSec + off;
  while (sec - T >= 0) sec -= T;
  while (sec < 0) sec += T;
  return sec;
}

/**
 * Fine phase alignment with a high-resolution attack function: fold the
 * attack function around every grid beat (±window) and shift the grid to the
 * strongest common attack. Returns the shift in seconds.
 */
export function alignPhase(grid: BeatGrid, duration: number, attack: { a: Float32Array; rate: number; offsetSec: number }, windowSec = 0.02): number {
  const beats = gridBeats(grid, duration);
  const W = Math.ceil(windowSec * attack.rate);
  const hist = new Float64Array(2 * W + 1);
  for (const b of beats) {
    const c = (b.sec - attack.offsetSec) * attack.rate;
    const ci = Math.round(c);
    for (let d = -W; d <= W; d++) {
      const j = ci + d;
      if (j >= 0 && j < attack.a.length) hist[d + W] += attack.a[j];
    }
  }
  let bi = W;
  for (let i = 0; i < hist.length; i++) if (hist[i] > hist[bi]) bi = i;
  let pos = bi;
  if (bi > 0 && bi < hist.length - 1) {
    const a = hist[bi - 1], b = hist[bi], c = hist[bi + 1];
    const den = a - 2 * b + c;
    if (den < 0) pos = bi + (0.5 * (a - c)) / den;
  }
  if (hist[bi] <= 0) return 0;
  return (pos - W) / attack.rate;
}

/** Shift every anchor by `dt` seconds, keeping the first anchor at the first beat ≥ 0. */
export function shiftGrid(grid: BeatGrid, dt: number): BeatGrid {
  const anchors = grid.anchors.map((a) => ({ ...a, sec: a.sec + dt }));
  const a0 = anchors[0];
  const T = 60 / a0.bpm;
  let k = 0;
  if (a0.sec < 0) k = Math.ceil(-a0.sec / T - 1e-9);
  else if (a0.sec - T >= 0) k = -Math.floor(a0.sec / T);
  if (k !== 0) {
    a0.sec += k * T;
    for (let i = 1; i < anchors.length; i++) anchors[i].beatIndex -= k;
  }
  return { ...grid, anchors };
}

/**
 * Refine a constant BPM by folding the attack function at candidate tempos (±span around the
 * estimate) and keeping the tempo whose fold is sharpest: at the true tempo every beat's attack lands
 * in the same phase bin for the whole track, a slightly wrong tempo smears it. Beat-to-beat regression
 * is limited by tracking jitter (measured 0.11 BPM off on a 30 s real excerpt); this uses every
 * attack in the track and is far more precise. Returns the refined BPM (unrounded).
 */
export function refineConstantBpm(bpm: number, attack: { a: Float32Array; rate: number }, span = 0.3, step = 0.005): number {
  const a = attack.a;
  const n = a.length;
  if (n < attack.rate * 8 || !(bpm > 0)) return bpm; // < 8 s: not enough evidence
  const BINS = 256;
  const hist = new Float64Array(BINS);
  // the fold is computed on the strongest attacks only (cheap, and quiet frames carry no timing)
  const idx: number[] = [];
  const sorted = Float32Array.from(a).sort();
  const thr = sorted[Math.floor(n * 0.9)];
  for (let i = 0; i < n; i++) if (a[i] > thr && a[i] > 0) idx.push(i);
  if (idx.length < 16) return bpm;
  const score = (b: number): number => {
    hist.fill(0);
    const k = (BINS * b) / (60 * attack.rate); // bins per frame
    for (const i of idx) {
      const p = i * k;
      hist[Math.floor(p - Math.floor(p / BINS) * BINS) % BINS] += a[i];
    }
    // sharpest peak with ±2-bin smoothing (≈ ±1.8 % of a beat)
    let best = 0;
    for (let j = 0; j < BINS; j++) {
      let s = 0;
      for (let d = -2; d <= 2; d++) s += hist[(j + d + BINS) % BINS] * (3 - Math.abs(d));
      if (s > best) best = s;
    }
    return best;
  };
  const steps = Math.round(span / step);
  const sc = new Float64Array(2 * steps + 1);
  let bi = steps;
  for (let s = -steps; s <= steps; s++) {
    sc[s + steps] = score(bpm + s * step);
    if (sc[s + steps] > sc[bi]) bi = s + steps;
  }
  // only move when the fold is clearly sharper than at the estimate (else keep the regression)
  if (sc[bi] < sc[steps] * 1.02) return bpm;
  let off = bi - steps;
  if (bi > 0 && bi < sc.length - 1) {
    const x = sc[bi - 1], y = sc[bi], z = sc[bi + 1];
    const den = x - 2 * y + z;
    if (den < 0) off += (0.5 * (x - z)) / den;
  }
  return bpm + off * step;
}
