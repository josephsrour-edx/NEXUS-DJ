import { describe, it, expect } from 'vitest';
import * as bg from '../../../src/audio/beatgrid';
import type { BeatGrid } from '../../../src/core/types';

const g120 = bg.constantGrid(120, 0.5); // beat every 0.5 s starting at 0.5 s
const varGrid: BeatGrid = {
  anchors: [
    { sec: 1, bpm: 120, beatIndex: 0 }, // 0.5 s/beat
    { sec: 9, bpm: 60, beatIndex: 16 }, // 1 s/beat from beat 16
  ],
  beatsPerBar: 4,
  downbeatPhase: 0,
};

describe('beat grid math', () => {
  it('beatAt / secAtBeat are inverse (constant)', () => {
    expect(bg.beatAt(g120, 0.5)).toBe(0);
    expect(bg.beatAt(g120, 1.75)).toBeCloseTo(2.5);
    expect(bg.secAtBeat(g120, 2.5)).toBeCloseTo(1.75);
    expect(bg.beatAt(g120, 0)).toBeCloseTo(-1); // before first anchor extrapolates
  });

  it('handles variable tempo anchors', () => {
    expect(bg.bpmAt(varGrid, 5)).toBe(120);
    expect(bg.bpmAt(varGrid, 10)).toBe(60);
    expect(bg.beatAt(varGrid, 9)).toBeCloseTo(16);
    expect(bg.beatAt(varGrid, 11.5)).toBeCloseTo(18.5);
    expect(bg.secAtBeat(varGrid, 18.5)).toBeCloseTo(11.5);
    expect(bg.secAtBeat(varGrid, 15)).toBeCloseTo(8.5);
    expect(bg.secondsPerBeatAt(varGrid, 10)).toBe(1);
    // 4 beats from 8 s crosses the tempo change: 2 beats @0.5 s + 2 beats @1 s
    expect(bg.beatsToSeconds(varGrid, 8, 4)).toBeCloseTo(3);
  });

  it('beat phase, bar position and snapping', () => {
    expect(bg.beatPhase(g120, 0.75)).toBeCloseTo(0.5);
    const g = { ...g120, downbeatPhase: 1 };
    expect(bg.beatInBar(g, 0.5)).toBe(3); // beat 0 with downbeat on beat 1
    expect(bg.beatInBar(g, 1.0)).toBe(0);
    expect(bg.nearestBeatSec(g120, 0.74)).toBeCloseTo(0.5);
    expect(bg.nearestBeatSec(g120, 0.76)).toBeCloseTo(1.0);
    expect(bg.prevBeatSec(g120, 1.0)).toBeCloseTo(1.0); // exact beat is not skipped
    expect(bg.prevBeatSec(g120, 0.99)).toBeCloseTo(0.5);
    expect(bg.nextBeatSec(g120, 1.0)).toBeCloseTo(1.5);
    expect(bg.snapToGrid(g120, 0.62, 0.25)).toBeCloseTo(0.625);
  });
});

describe('sync phase math', () => {
  it('wraps phase error into [-0.5, 0.5)', () => {
    expect(bg.phaseError(10.1, 3.0)).toBeCloseTo(0.1);
    expect(bg.phaseError(10.9, 3.0)).toBeCloseTo(-0.1);
    expect(bg.phaseError(4.5, 4.0)).toBeCloseTo(-0.5);
    expect(bg.wrapPhase(0.49)).toBeCloseTo(0.49);
  });

  it('sync rate matches bpm, with half/double-time matching', () => {
    expect(bg.syncRate(128, 125)).toBeCloseTo(1.024);
    expect(bg.syncRate(140, 70)).toBeCloseTo(1); // double-time match
    expect(bg.syncRate(70, 140)).toBeCloseTo(1);
    expect(bg.syncRate(140, 70, false)).toBeCloseTo(2);
    expect(bg.syncRate(0, 120)).toBe(1);
  });

  it('fader ↔ rate conversion per tempo range', () => {
    expect(bg.rateForFader(0.5, 10)).toBeCloseTo(1.05);
    expect(bg.faderForRate(1.08, 16)).toBeCloseTo(0.5);
  });

  it('phase correction pushes the follower toward the master and is clamped', () => {
    expect(bg.phaseCorrection(0.001, 0.5, 1)).toBe(1); // deadband
    const ahead = bg.phaseCorrection(0.02, 0.5, 1); // follower behind → speed up
    expect(ahead).toBeGreaterThan(1);
    expect(ahead).toBeCloseTo(1 + (0.02 * 0.5) / 0.5);
    expect(bg.phaseCorrection(-0.4, 0.5, 1)).toBeCloseTo(0.97);
  });

  it('simulated follower converges in phase using the correction', () => {
    // master at 128 bpm, follower track 128 bpm, starts 0.08 beats behind (larger errors are fixed by a phase seek)
    const spb = 60 / 128;
    let master = 10;
    let follower = 10 - 0.08;
    const dt = 0.016;
    for (let i = 0; i < 400; i++) {
      const corr = bg.phaseCorrection(bg.phaseError(master, follower), spb, 1);
      master += dt / spb;
      follower += (dt * corr) / spb;
    }
    expect(Math.abs(bg.phaseError(master, follower))).toBeLessThan(0.005);
  });

  it('quantized jump keeps the beat phase', () => {
    // at 1.6 s we are 0.2 beats past beat 2 (1.5 s); jump to cue at beat 10 (5.5 s)
    const t = bg.quantizedJumpTarget(g120, 1.6, 5.5);
    expect(t).toBeCloseTo(5.6);
    expect(bg.beatPhase(g120, t)).toBeCloseTo(bg.beatPhase(g120, 1.6));
  });
});

describe('loop math', () => {
  it('auto loop starts on the beat at/before the playhead when quantized', () => {
    const l = bg.autoLoopBounds(g120, 1.7, 4, true, null);
    expect(l.inSec).toBeCloseTo(1.5);
    expect(l.outSec).toBeCloseTo(3.5);
    const free = bg.autoLoopBounds(g120, 1.7, 4, false, null);
    expect(free.inSec).toBeCloseTo(1.7);
    expect(free.outSec).toBeCloseTo(3.7);
  });

  it('sub-beat loops snap to the subdivision', () => {
    const l = bg.autoLoopBounds(g120, 1.7, 0.25, true, null); // 1/4 beat = 0.125 s
    expect(l.inSec).toBeCloseTo(1.625);
    expect(l.outSec - l.inSec).toBeCloseTo(0.125);
  });

  it('auto loop without grid uses fallback bpm', () => {
    const l = bg.autoLoopBounds(null, 2, 2, true, 60);
    expect(l).toEqual({ inSec: 2, outSec: 4 });
  });

  it('halve / double keep loop in and wrap the playhead', () => {
    const r = bg.resizeLoop({ inSec: 1, outSec: 3 }, 0.5, 2.6);
    expect(r.bounds).toEqual({ inSec: 1, outSec: 2 });
    expect(r.posSec).toBeCloseTo(1.6);
    expect(bg.resizeLoop({ inSec: 1, outSec: 3 }, 2, 2.6).bounds.outSec).toBe(5);
  });

  it('move by beats follows the grid (variable tempo)', () => {
    const m = bg.moveLoop(varGrid, { inSec: 7, outSec: 9 }, 4, null); // beats 12..16 → 16..20
    expect(m.inSec).toBeCloseTo(9);
    expect(m.outSec).toBeCloseTo(13);
  });

  it('wrapIntoLoop is an exact modulo', () => {
    expect(bg.wrapIntoLoop({ inSec: 1, outSec: 2 }, 3.25)).toBeCloseTo(1.25);
    expect(bg.wrapIntoLoop({ inSec: 1, outSec: 2 }, 0.75)).toBeCloseTo(1.75);
    expect(bg.loopBeats(g120, { inSec: 1, outSec: 3 }, null)).toBeCloseTo(4);
  });

  it('loop size tokens', () => {
    expect(bg.loopTokenToBeats('1_32')).toBeCloseTo(1 / 32);
    expect(bg.loopTokenToBeats('16')).toBe(16);
    expect(bg.LOOP_SIZES.length).toBe(11);
  });

  it('shiftGrid moves all anchors', () => {
    expect(bg.shiftGrid(varGrid, 0.1).anchors.map((a) => a.sec)).toEqual([1.1, 9.1]);
  });
});

describe('sync: latched tempo relation and phase-lock stability', () => {
  it('syncMultiplier picks ×1 / ×2 / ×0.5 and syncRate honours a latched multiplier', () => {
    expect(bg.syncMultiplier(128, 125)).toBe(1);
    expect(bg.syncMultiplier(140, 70)).toBe(0.5);
    expect(bg.syncMultiplier(70, 140)).toBe(2);
    // around the midpoint a fresh decision would flip; a latched one must not
    expect(bg.syncRate(99, 140, true, 1)).toBeCloseTo(99 / 140);
    expect(bg.syncRate(99, 140, true, 2)).toBeCloseTo(198 / 140);
  });

  /** Closed-loop simulation of the follower phase lock with a given control-tick interval. */
  function simulate(tickSec: number, seconds: number, initialErrBeats: number) {
    const master = 128, follower = 124.5;
    const fGrid = bg.constantGrid(follower, 0.31);
    const mult = bg.syncMultiplier(master, follower);
    const base = bg.syncRate(master, follower, true, mult);
    let t = 0;
    let x = bg.secAtBeat(fGrid, 8 - initialErrBeats); // follower track position
    const mBeat = (tt: number) => 8 + (tt * master) / 60;
    const errs: number[] = [];
    while (t < seconds) {
      const err = bg.phaseError(mBeat(t) * mult, bg.beatAt(fGrid, x));
      errs.push(err);
      const corr = bg.phaseCorrection(err, bg.secondsPerBeatAt(fGrid, x), base, bg.phaseConvergeSec(tickSec));
      // correction is held until the next tick; integrate finely in between
      const steps = Math.max(1, Math.round(tickSec / 0.001));
      for (let i = 0; i < steps; i++) x += base * corr * (tickSec / steps);
      t += tickSec;
    }
    return errs;
  }

  it('converges at the normal 60 Hz tick', () => {
    const e = simulate(1 / 60, 8, 0.08);
    expect(Math.abs(e[e.length - 1])).toBeLessThan(0.003);
  });

  it('does not overshoot/oscillate when the tick is throttled to 1 s', () => {
    const e = simulate(1, 30, 0.08);
    expect(Math.abs(e[e.length - 1])).toBeLessThan(0.003);
    // never changes sign by more than the deadband (no ringing)
    for (const v of e) expect(v).toBeGreaterThan(-0.003);
  });
});
