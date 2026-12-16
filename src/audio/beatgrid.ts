/**
 * Pure beat-grid / sync / loop math. No Web Audio, no DOM — unit-tested in Node.
 * All times are track seconds; beats are absolute (fractional) beat numbers.
 */
import type { BeatGrid, BeatGridAnchor } from '../core/types';

function anchorForSec(grid: BeatGrid, sec: number): BeatGridAnchor {
  const a = grid.anchors;
  let lo = 0;
  let hi = a.length - 1;
  if (sec <= a[0].sec) return a[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a[mid].sec <= sec) lo = mid;
    else hi = mid - 1;
  }
  return a[lo];
}

function anchorForBeat(grid: BeatGrid, beat: number): BeatGridAnchor {
  const a = grid.anchors;
  if (beat <= a[0].beatIndex) return a[0];
  let lo = 0;
  let hi = a.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a[mid].beatIndex <= beat) lo = mid;
    else hi = mid - 1;
  }
  return a[lo];
}

/** Fractional absolute beat number at a track time. */
export function beatAt(grid: BeatGrid, sec: number): number {
  const a = anchorForSec(grid, sec);
  return a.beatIndex + ((sec - a.sec) * a.bpm) / 60;
}

/** Track time of a (fractional) beat number. */
export function secAtBeat(grid: BeatGrid, beat: number): number {
  const a = anchorForBeat(grid, beat);
  return a.sec + ((beat - a.beatIndex) * 60) / a.bpm;
}

/** Grid tempo at a track time (variable-tempo aware). */
export function bpmAt(grid: BeatGrid, sec: number): number {
  return anchorForSec(grid, sec).bpm;
}

export function secondsPerBeatAt(grid: BeatGrid, sec: number): number {
  return 60 / bpmAt(grid, sec);
}

/** Phase within the current beat, 0..1. */
export function beatPhase(grid: BeatGrid, sec: number): number {
  const b = beatAt(grid, sec);
  return b - Math.floor(b);
}

/** Position in bar, 0..beatsPerBar-1, honouring downbeatPhase. */
export function beatInBar(grid: BeatGrid, sec: number): number {
  const b = Math.floor(beatAt(grid, sec));
  const n = grid.beatsPerBar || 4;
  return (((b - grid.downbeatPhase) % n) + n) % n;
}

export function nearestBeatSec(grid: BeatGrid, sec: number): number {
  return secAtBeat(grid, Math.round(beatAt(grid, sec)));
}

/** Beat at or before `sec` (with a tiny tolerance so exact beats are not skipped). */
export function prevBeatSec(grid: BeatGrid, sec: number): number {
  return secAtBeat(grid, Math.floor(beatAt(grid, sec) + 1e-6));
}

export function nextBeatSec(grid: BeatGrid, sec: number): number {
  return secAtBeat(grid, Math.floor(beatAt(grid, sec) + 1e-6) + 1);
}

/** Snap to the nearest grid line, optionally in fractional beat units (e.g. 0.25 for 1/16 notes). */
export function snapToGrid(grid: BeatGrid, sec: number, unitBeats = 1): number {
  const b = beatAt(grid, sec);
  return secAtBeat(grid, Math.round(b / unitBeats) * unitBeats);
}

/** Track seconds spanned by `beats` beats starting at `fromSec` (variable-tempo aware). */
export function beatsToSeconds(grid: BeatGrid, fromSec: number, beats: number): number {
  return secAtBeat(grid, beatAt(grid, fromSec) + beats) - fromSec;
}

/** Wrap a beat difference into [-0.5, 0.5). */
export function wrapPhase(d: number): number {
  return d - Math.floor(d + 0.5);
}

/**
 * Phase error (in beats) the follower must move by to line up with the master.
 * Positive = follower must jump/speed forward.
 */
export function phaseError(masterBeat: number, followerBeat: number): number {
  return wrapPhase(masterBeat - followerBeat);
}

/**
 * Tempo relation (×0.5, ×1 or ×2 of the master bpm) the follower should lock
 * to: the one giving a playback rate closest to 1 (e.g. a 70 bpm track synced
 * to a 140 bpm master plays at 70). Callers should LATCH this when sync
 * engages: re-deciding it every tick flips the relation (and the beat phase)
 * whenever the master tempo crosses the midpoint.
 */
export function syncMultiplier(masterBpm: number, followerOriginalBpm: number, allowHalfDouble = true): number {
  if (!(masterBpm > 0) || !(followerOriginalBpm > 0) || !allowHalfDouble) return 1;
  let best = 1;
  let bestErr = Math.abs(Math.log(masterBpm / followerOriginalBpm));
  for (const m of [0.5, 2]) {
    const e = Math.abs(Math.log((masterBpm * m) / followerOriginalBpm));
    if (e < bestErr - 1e-9) { best = m; bestErr = e; }
  }
  return best;
}

/**
 * Tempo multiplier for the follower so its effective bpm matches the master
 * (`mult` = latched tempo relation from syncMultiplier; chosen fresh if omitted).
 */
export function syncRate(masterBpm: number, followerOriginalBpm: number, allowHalfDouble = true, mult?: number): number {
  if (!(masterBpm > 0) || !(followerOriginalBpm > 0)) return 1;
  const m = mult ?? syncMultiplier(masterBpm, followerOriginalBpm, allowHalfDouble);
  return (masterBpm * m) / followerOriginalBpm;
}

/**
 * Convergence time for the phase lock given the real control-tick interval.
 * The correction is held until the next tick, so the loop gain is
 * tick/convergeSec; keeping that ≤ 0.5 avoids overshoot and oscillation
 * when the browser throttles timers (background tab, busy main thread).
 */
export function phaseConvergeSec(tickSec: number, base = 0.5): number {
  if (!(tickSec > 0)) return base;
  return Math.min(10, Math.max(base, 2 * tickSec));
}

/** Pitch fader value (-1..1) that produces `rate` for a tempo range in ±%. Unclamped. */
export function faderForRate(rate: number, rangePct: number): number {
  return (rate - 1) / (rangePct / 100);
}
export function rateForFader(fader: number, rangePct: number): number {
  return 1 + fader * (rangePct / 100);
}

/**
 * Continuous phase-lock correction (beat sync): returns a rate multiplier
 * (≈1) that closes `errBeats` within `convergeSec`, clamped to ±maxCorr.
 */
export function phaseCorrection(errBeats: number, secPerBeatTrack: number, rate: number, convergeSec = 0.5, maxCorr = 0.03, deadband = 0.002): number {
  if (Math.abs(errBeats) < deadband || !(rate > 0)) return 1;
  const errSec = errBeats * secPerBeatTrack; // track seconds
  const extra = errSec / (convergeSec * rate);
  return 1 + Math.max(-maxCorr, Math.min(maxCorr, extra));
}

/**
 * Quantized jump: land on `targetSec` but keep the current offset from the
 * beat so the phase is preserved (Traktor/Serato-style instant quantized jump).
 */
export function quantizedJumpTarget(grid: BeatGrid, currentSec: number, targetSec: number): number {
  const curBeat = beatAt(grid, currentSec);
  const tgtBeat = beatAt(grid, targetSec);
  const curFrac = curBeat - Math.round(curBeat);
  return secAtBeat(grid, Math.round(tgtBeat) + curFrac);
}

// ───────────── Loops ─────────────

export interface LoopBounds { inSec: number; outSec: number }

/** Auto loop of `beats` beats at the playhead. Quantized: starts on the beat at/before pos. */
export function autoLoopBounds(grid: BeatGrid | null, posSec: number, beats: number, quantize: boolean, fallbackBpm: number | null): LoopBounds {
  if (grid) {
    let start = posSec;
    if (quantize) {
      if (beats >= 1) start = prevBeatSec(grid, posSec);
      else {
        // sub-beat loop: snap to the sub-division grid at/before pos
        const b = beatAt(grid, posSec);
        start = secAtBeat(grid, Math.floor(b / beats + 1e-6) * beats);
      }
    }
    return { inSec: start, outSec: secAtBeat(grid, beatAt(grid, start) + beats) };
  }
  const spb = 60 / (fallbackBpm && fallbackBpm > 0 ? fallbackBpm : 120);
  return { inSec: posSec, outSec: posSec + beats * spb };
}

/** Length in beats of a loop (variable-tempo aware). */
export function loopBeats(grid: BeatGrid | null, l: LoopBounds, fallbackBpm: number | null): number {
  if (grid) return beatAt(grid, l.outSec) - beatAt(grid, l.inSec);
  const spb = 60 / (fallbackBpm && fallbackBpm > 0 ? fallbackBpm : 120);
  return (l.outSec - l.inSec) / spb;
}

/** Resize a loop to `factor` × its length keeping loop-in. Returns new bounds + where the playhead should be. */
export function resizeLoop(l: LoopBounds, factor: number, posSec: number, minSec = 0.001): { bounds: LoopBounds; posSec: number } {
  const len = Math.max(minSec, (l.outSec - l.inSec) * factor);
  const bounds = { inSec: l.inSec, outSec: l.inSec + len };
  let p = posSec;
  if (p >= bounds.outSec) p = bounds.inSec + ((p - bounds.inSec) % len);
  return { bounds, posSec: p };
}

/** Move a loop by `beats` (± ) along the grid. */
export function moveLoop(grid: BeatGrid | null, l: LoopBounds, beats: number, fallbackBpm: number | null): LoopBounds {
  if (grid) {
    return {
      inSec: secAtBeat(grid, beatAt(grid, l.inSec) + beats),
      outSec: secAtBeat(grid, beatAt(grid, l.outSec) + beats),
    };
  }
  const d = beats * (60 / (fallbackBpm && fallbackBpm > 0 ? fallbackBpm : 120));
  return { inSec: l.inSec + d, outSec: l.outSec + d };
}

/** Map a position that ran past the loop end back inside (sample-accurate modulo). */
export function wrapIntoLoop(l: LoopBounds, posSec: number): number {
  const len = l.outSec - l.inSec;
  if (len <= 0) return posSec;
  if (posSec >= l.outSec) return l.inSec + ((posSec - l.inSec) % len);
  if (posSec < l.inSec) return l.outSec - ((l.inSec - posSec) % len);
  return posSec;
}

/** Shift a whole grid in time (grid nudge). */
export function shiftGrid(grid: BeatGrid, deltaSec: number): BeatGrid {
  return { ...grid, anchors: grid.anchors.map((a) => ({ ...a, sec: a.sec + deltaSec })) };
}

/** Constant grid helper. */
export function constantGrid(bpm: number, firstBeatSec = 0, beatsPerBar = 4): BeatGrid {
  return { anchors: [{ sec: firstBeatSec, bpm, beatIndex: 0 }], beatsPerBar, downbeatPhase: 0 };
}

/** Loop size tokens used in control ids: 1_32 … 32. */
export const LOOP_SIZE_TOKENS = ['1_32', '1_16', '1_8', '1_4', '1_2', '1', '2', '4', '8', '16', '32'] as const;
export function loopTokenToBeats(t: string): number {
  const m = /^(\d+)_(\d+)$/.exec(t);
  return m ? Number(m[1]) / Number(m[2]) : Number(t);
}
export const LOOP_SIZES: number[] = LOOP_SIZE_TOKENS.map(loopTokenToBeats);
