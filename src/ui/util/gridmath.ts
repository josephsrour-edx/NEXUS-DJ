/** Pure beat-grid maths for waveform overlays and the grid editor (unit-tested). */
import type { BeatGrid, BeatGridAnchor } from '../../core/types';

export interface GridBeat {
  sec: number;
  beatIndex: number;
  /** first beat of a bar */
  downbeat: boolean;
  /** first beat of a 16-bar phrase block (grid-derived) */
  phrase: boolean;
}

function mod(a: number, n: number): number { return ((a % n) + n) % n; }

function segmentIndex(grid: BeatGrid, sec: number): number {
  const a = grid.anchors;
  let i = 0;
  while (i + 1 < a.length && a[i + 1].sec <= sec) i++;
  return i;
}

/** Fractional beat number at a time (extrapolates before the first anchor). */
export function beatAt(grid: BeatGrid, sec: number): number {
  const a = grid.anchors[segmentIndex(grid, sec)];
  return a.beatIndex + ((sec - a.sec) * a.bpm) / 60;
}

/** Time of a (fractional) beat number. */
export function secAtBeat(grid: BeatGrid, beat: number): number {
  const a = grid.anchors;
  let i = 0;
  while (i + 1 < a.length && a[i + 1].beatIndex <= beat) i++;
  return a[i].sec + ((beat - a[i].beatIndex) * 60) / a[i].bpm;
}

export function bpmAt(grid: BeatGrid, sec: number): number {
  return grid.anchors[segmentIndex(grid, sec)].bpm;
}

export function isDownbeat(grid: BeatGrid, beatIndex: number): boolean {
  return mod(beatIndex - grid.downbeatPhase, grid.beatsPerBar || 4) === 0;
}

/** Enumerate integer beats in [t0, t1]. Caps output to `max` beats for safety. */
export function beatsInRange(grid: BeatGrid | null, t0: number, t1: number, max = 4000): GridBeat[] {
  const out: GridBeat[] = [];
  if (!grid || grid.anchors.length === 0 || !(t1 > t0)) return out;
  const bpb = grid.beatsPerBar || 4;
  let b = Math.ceil(beatAt(grid, t0) - 1e-9) + 0; // +0 normalises -0
  const last = beatAt(grid, t1);
  for (; b <= last + 1e-9 && out.length < max; b++) {
    const sec = secAtBeat(grid, b);
    if (sec < t0 - 1e-9 || sec > t1 + 1e-9) continue;
    const rel = mod(b - grid.downbeatPhase, bpb);
    out.push({ sec, beatIndex: b, downbeat: rel === 0, phrase: rel === 0 && mod(b - grid.downbeatPhase, bpb * 16) === 0 });
  }
  return out;
}

function cloneGrid(g: BeatGrid): BeatGrid {
  return { ...g, anchors: g.anchors.map((a) => ({ ...a })) };
}

/** Move the whole grid by `deltaSec` (positive = later). */
export function shiftGrid(g: BeatGrid, deltaSec: number): BeatGrid {
  const n = cloneGrid(g);
  for (const a of n.anchors) a.sec += deltaSec;
  return n;
}

/** Make the beat nearest `sec` the downbeat ("1") of its bar. */
export function setDownbeatAt(g: BeatGrid, sec: number): BeatGrid {
  const n = cloneGrid(g);
  const nearest = Math.round(beatAt(g, sec));
  n.downbeatPhase = mod(nearest, g.beatsPerBar || 4);
  return n;
}

/**
 * Change tempo of the segment active at `atSec` to `bpm`, keeping that
 * segment's anchor fixed (the grid stretches away from its anchor). Later anchors
 * keep their time positions; their beatIndex is recomputed.
 */
export function setBpmAt(g: BeatGrid, atSec: number, bpm: number): BeatGrid {
  if (!(bpm > 0)) return cloneGrid(g);
  const n = cloneGrid(g);
  const i = segmentIndex(n, atSec);
  n.anchors[i].bpm = bpm;
  reindex(n, i);
  return n;
}

/** Multiply all tempi (x2 / /2) keeping anchor times; beat indices rescaled from the first anchor. */
export function scaleBpm(g: BeatGrid, factor: number): BeatGrid {
  const n = cloneGrid(g);
  for (const a of n.anchors) a.bpm *= factor;
  reindex(n, 0);
  return n;
}

/** Recompute beatIndex of anchors after `from` from timing (rounded to whole beats). */
function reindex(g: BeatGrid, from: number): void {
  const a = g.anchors;
  for (let i = Math.max(1, from + 1); i < a.length; i++) {
    const p: BeatGridAnchor = a[i - 1];
    a[i].beatIndex = p.beatIndex + Math.round(((a[i].sec - p.sec) * p.bpm) / 60);
  }
}

/** Build a constant grid whose beat falls at `beatSec` with tempo `bpm` (tap tempo / reset). */
export function constantGrid(bpm: number, beatSec: number, beatsPerBar = 4, downbeatPhase = 0): BeatGrid {
  // put the anchor at the earliest beat >= 0 so beat indices are non-negative
  const spb = 60 / bpm;
  const k = Math.floor(beatSec / spb);
  return { anchors: [{ sec: beatSec - k * spb, bpm, beatIndex: 0 }], beatsPerBar, downbeatPhase: mod(downbeatPhase - k, beatsPerBar) };
}

/**
 * Tap tempo: returns BPM from tap timestamps (ms) using the median interval of
 * the last taps. Taps separated by more than `resetMs` start a new sequence.
 */
export function tapTempo(taps: number[], resetMs = 2000, maxTaps = 8): number | null {
  const seq: number[] = [];
  for (const t of taps) {
    if (seq.length && t - seq[seq.length - 1] > resetMs) seq.length = 0;
    seq.push(t);
  }
  const recent = seq.slice(-maxTaps);
  if (recent.length < 2) return null;
  const iv = recent.slice(1).map((t, i) => t - recent[i]).sort((a, b) => a - b);
  const med = iv.length % 2 ? iv[(iv.length - 1) / 2] : (iv[iv.length / 2 - 1] + iv[iv.length / 2]) / 2;
  return med > 0 ? 60000 / med : null;
}

/** Signed beat-phase difference a − b wrapped to [-0.5, 0.5). */
export function phaseDiff(a: number, b: number): number {
  return mod(a - b + 0.5, 1) - 0.5;
}
