import type { BeatGrid, Phrase, WaveformData } from '../core/types';
import { beatIndexAt, beatTime } from './grid';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function percentile(a: ArrayLike<number>, q: number): number {
  const s = Array.from(a).sort((x, y) => x - y);
  if (s.length === 0) return 0;
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

export interface BarInfo { startSec: number; endSec: number; energy: number }

/**
 * Per-bar energy 0..1: 0.7 × K-weighted loudness (dB, normalised to the
 * track's 95th percentile − 18 dB .. 95th percentile) + 0.3 × mean onset
 * strength (normalised to its 95th percentile).
 */
export function barEnergies(grid: BeatGrid, duration: number, power100ms: Float32Array, onset: Float32Array, fps: number): BarInfo[] {
  const bpb = grid.beatsPerBar;
  let idx = Math.ceil(beatIndexAt(grid, 0) - 1e-9);
  while ((((idx - grid.downbeatPhase) % bpb) + bpb) % bpb !== 0) idx++;
  const raw: { s: number; e: number; db: number; on: number }[] = [];
  for (let guard = 0; guard < 100000; guard++, idx += bpb) {
    const s = beatTime(grid, idx);
    if (s >= duration) break;
    const e = Math.min(duration, beatTime(grid, idx + bpb));
    const p0 = Math.max(0, Math.floor(s * 10)), p1 = Math.min(power100ms.length, Math.max(p0 + 1, Math.ceil(e * 10)));
    let p = 0;
    for (let i = p0; i < p1; i++) p += power100ms[i];
    p /= Math.max(1, p1 - p0);
    const f0 = Math.max(0, Math.floor(s * fps)), f1 = Math.min(onset.length, Math.max(f0 + 1, Math.ceil(e * fps)));
    let on = 0;
    for (let i = f0; i < f1; i++) on += onset[i];
    on /= Math.max(1, f1 - f0);
    raw.push({ s, e, db: p > 0 ? 10 * Math.log10(p) : -120, on });
  }
  if (raw.length === 0) return [];
  const dbTop = percentile(raw.map((r) => r.db), 0.95);
  const onTop = percentile(raw.map((r) => r.on), 0.95) || 1;
  return raw.map((r) => ({ startSec: r.s, endSec: r.e, energy: clamp01(0.7 * clamp01((r.db - (dbTop - 18)) / 18) + 0.3 * clamp01(r.on / onTop)) }));
}

/**
 * Phrase segmentation: bars are grouped in 8-bar blocks from the first
 * downbeat; a boundary is placed between blocks whose mean energy differs by
 * ≥ 0.12; runs without a boundary are split into 32/16/8-bar phrases.
 * Labels (heuristic): drop = within 0.1 of the loudest phrase and ≥ 0.5;
 * first non-drop = intro; last non-drop = outro; non-drop before a drop and
 * rising = build; non-drop after a drop = break; otherwise verse.
 */
export function detectPhrases(bars: BarInfo[], duration: number): Phrase[] {
  if (bars.length === 0) return duration > 0 ? [{ startSec: 0, endSec: duration, bars: 0, kind: 'unknown', energy: 0 }] : [];
  const blocks: { b0: number; b1: number; e: number }[] = [];
  for (let b = 0; b < bars.length; b += 8) {
    const b1 = Math.min(bars.length, b + 8);
    let e = 0;
    for (let i = b; i < b1; i++) e += bars[i].energy;
    blocks.push({ b0: b, b1, e: e / (b1 - b) });
  }
  // runs of similar blocks
  const runs: number[][] = [[0]];
  for (let i = 1; i < blocks.length; i++) {
    if (Math.abs(blocks[i].e - blocks[i - 1].e) >= 0.12) runs.push([i]);
    else runs[runs.length - 1].push(i);
  }
  const groups: number[][] = [];
  for (const run of runs) {
    let k = 0;
    while (k < run.length) {
      const left = run.length - k;
      const take = left >= 4 ? 4 : left >= 2 ? 2 : 1;
      groups.push(run.slice(k, k + take));
      k += take;
    }
  }
  const phrases: Phrase[] = groups.map((g) => {
    const b0 = blocks[g[0]].b0, b1 = blocks[g[g.length - 1]].b1;
    let e = 0;
    for (let i = b0; i < b1; i++) e += bars[i].energy;
    return { startSec: bars[b0].startSec, endSec: bars[b1 - 1].endSec, bars: b1 - b0, kind: 'unknown' as Phrase['kind'], energy: Math.round((e / (b1 - b0)) * 1000) / 1000 };
  });
  phrases[0].startSec = 0;
  phrases[phrases.length - 1].endSec = duration;

  const maxE = Math.max(...phrases.map((p) => p.energy));
  const isDrop = phrases.map((p) => p.energy >= 0.5 && p.energy >= maxE - 0.1);
  let seenDrop = false;
  phrases.forEach((p, i) => {
    if (isDrop[i]) { p.kind = 'drop'; seenDrop = true; return; }
    if (i === 0) { p.kind = 'intro'; return; }
    if (i === phrases.length - 1) { p.kind = 'outro'; return; }
    const g = groups[i];
    const firstBlock = blocks[g[0]].e, lastBlock = blocks[g[g.length - 1]].e;
    const rising = p.energy > phrases[i - 1].energy || lastBlock > firstBlock + 0.05 || barsRising(bars, blocks[g[0]].b0, blocks[g[g.length - 1]].b1);
    if (isDrop[i + 1] && rising) p.kind = 'build';
    else if (seenDrop) p.kind = 'break';
    else p.kind = 'verse';
  });
  return phrases;
}

function barsRising(bars: BarInfo[], b0: number, b1: number): boolean {
  const n = b1 - b0;
  if (n < 4) return false;
  const h = Math.floor(n / 2);
  let a = 0, b = 0;
  for (let i = b0; i < b0 + h; i++) a += bars[i].energy;
  for (let i = b0 + h; i < b1; i++) b += bars[i].energy;
  return b / (n - h) > a / h + 0.05;
}

/**
 * Track-level energy rating 0..1 (heuristic):
 * 0.5 × loudness ((LUFS + 30) / 24) + 0.3 × onset density (strong onsets per
 * second / 8) + 0.2 × brightness (high-band share of the waveform energy × 3).
 */
export function trackEnergy(lufs: number, onset: Float32Array, fps: number, wf: WaveformData): number {
  const loud = clamp01((lufs + 30) / 24);
  let peaks = 0;
  for (let i = 1; i < onset.length - 1; i++) if (onset[i] > 1.5 && onset[i] >= onset[i - 1] && onset[i] > onset[i + 1]) peaks++;
  const density = clamp01(peaks / Math.max(1e-9, onset.length / fps) / 8);
  let lo = 0, mi = 0, hi = 0;
  for (let i = 0; i < wf.low.length; i++) { lo += wf.low[i] ** 2; mi += wf.mid[i] ** 2; hi += wf.high[i] ** 2; }
  const bright = lo + mi + hi > 0 ? clamp01((3 * hi) / (lo + mi + hi)) : 0;
  return Math.round(clamp01(0.5 * loud + 0.3 * density + 0.2 * bright) * 1000) / 1000;
}
