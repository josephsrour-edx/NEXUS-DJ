/** Pure waveform aggregation + colouring (unit-tested). */
import type { WaveformData } from '../../core/types';

export type WaveStyle = 'rgb' | '3band' | 'mono';

/** Aggregated values of one pixel column (0..255 each). */
export interface Column { peak: number; rms: number; low: number; mid: number; high: number }

/**
 * Aggregate the waveform points covering [t0, t1) seconds.
 * Zoomed in (less than one point per column) → linear interpolation;
 * zoomed out → max over the covered points. Out of range → zeros.
 */
export function aggregate(wf: WaveformData, t0: number, t1: number, out: Column): Column {
  const n = wf.peak.length;
  const pps = wf.pointsPerSecond;
  const f0 = t0 * pps;
  const f1 = t1 * pps;
  out.peak = out.rms = out.low = out.mid = out.high = 0;
  if (n === 0 || f1 <= 0 || f0 >= n) return out;
  if (f1 - f0 <= 1) {
    const f = Math.max(0, Math.min(n - 1, (f0 + f1) / 2 - 0.5));
    const i = Math.floor(f);
    const j = Math.min(n - 1, i + 1);
    const a = f - i;
    out.peak = wf.peak[i] + (wf.peak[j] - wf.peak[i]) * a;
    out.rms = wf.rms[i] + (wf.rms[j] - wf.rms[i]) * a;
    out.low = wf.low[i] + (wf.low[j] - wf.low[i]) * a;
    out.mid = wf.mid[i] + (wf.mid[j] - wf.mid[i]) * a;
    out.high = wf.high[i] + (wf.high[j] - wf.high[i]) * a;
    return out;
  }
  const i0 = Math.max(0, Math.floor(f0));
  const i1 = Math.min(n, Math.ceil(f1));
  for (let i = i0; i < i1; i++) {
    if (wf.peak[i] > out.peak) out.peak = wf.peak[i];
    if (wf.rms[i] > out.rms) out.rms = wf.rms[i];
    if (wf.low[i] > out.low) out.low = wf.low[i];
    if (wf.mid[i] > out.mid) out.mid = wf.mid[i];
    if (wf.high[i] > out.high) out.high = wf.high[i];
  }
  return out;
}

/**
 * RGB blend: low → red, mid → green, high → blue, normalised so the dominant
 * band is at full brightness (keeps quiet passages readable). Returns [r,g,b] 0..255.
 */
export function rgbColour(low: number, mid: number, high: number): [number, number, number] {
  // Perceptual weighting: bass energy is naturally larger, so lift mids/highs.
  const l = low;
  const m = mid * 1.3;
  const hi = high * 1.8;
  const mx = Math.max(l, m, hi, 1);
  const k = 255 / mx;
  // a little white mix so pure single-band columns are not too saturated/dark
  const w = 28;
  return [Math.min(255, l * k * 0.9 + w), Math.min(255, m * k * 0.9 + w), Math.min(255, hi * k * 0.9 + w)];
}

/** Hex "#rrggbb" → [r,g,b]. */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [128, 128, 128];
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function rgbCss(r: number, g: number, b: number, a = 1): string {
  return a >= 1 ? `rgb(${r | 0},${g | 0},${b | 0})` : `rgba(${r | 0},${g | 0},${b | 0},${a})`;
}

/** Discrete zoom levels: seconds visible each side of the playhead. */
export const ZOOM_LEVELS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];

export function nearestZoom(z: number): number {
  let best = ZOOM_LEVELS[0];
  for (const l of ZOOM_LEVELS) if (Math.abs(l - z) < Math.abs(best - z)) best = l;
  return best;
}

/** Step zoom in (dir < 0 → fewer seconds) / out. */
export function stepZoom(z: number, dir: number): number {
  const i = ZOOM_LEVELS.indexOf(nearestZoom(z));
  return ZOOM_LEVELS[Math.max(0, Math.min(ZOOM_LEVELS.length - 1, i + Math.sign(dir)))];
}

/** Tile indices covering [t0, t1] for a given tile duration. */
export function tileRange(t0: number, t1: number, tileSec: number): [number, number] {
  return [Math.floor(t0 / tileSec), Math.floor(t1 / tileSec)];
}
