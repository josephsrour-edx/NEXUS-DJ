import { describe, it, expect } from 'vitest';
import * as mm from '../../../src/audio/mixmath';

const db = (g: number) => 20 * Math.log10(g);

describe('crossfader curves', () => {
  it('smooth = constant power, −3 dB at centre', () => {
    const c = mm.xfGains(0, 'smooth', 0);
    expect(db(c.a)).toBeCloseTo(-3.01, 1);
    expect(c.a * c.a + c.b * c.b).toBeCloseTo(1);
    for (const x of [-1, -0.5, 0.3, 1]) {
      const g = mm.xfGains(x, 'smooth', 0);
      expect(g.a * g.a + g.b * g.b).toBeCloseTo(1);
    }
    expect(mm.xfGains(-1, 'smooth', 0)).toEqual({ a: 1, b: 0 });
  });

  it('linear crosses at −6 dB', () => {
    const c = mm.xfGains(0, 'linear', 0);
    expect(c.a).toBeCloseTo(0.5);
    expect(c.b).toBeCloseTo(0.5);
  });

  it('cut curve opens within ~2 % of travel and both sides are full in the middle', () => {
    const mid = mm.xfGains(0, 'cut', 0);
    expect(mid.a).toBeCloseTo(1);
    expect(mid.b).toBeCloseTo(1);
    expect(mm.xfGains(-0.95, 'cut', 0).b).toBeCloseTo(1);
    expect(mm.xfGains(-1, 'cut', 0).b).toBe(0);
  });

  it('continuous curve amount is monotonic in sharpness', () => {
    const at = (amt: number) => mm.xfGains(-0.98, 'continuous', amt).b;
    expect(at(0)).toBeLessThan(at(0.3));
    expect(at(0.3)).toBeLessThan(at(0.7));
  });

  it('reverse swaps sides; THRU ignores the crossfader', () => {
    const g = mm.xfGains(-1, 'smooth', 0, true);
    expect(g.b).toBe(1);
    expect(g.a).toBeCloseTo(0);
    expect(mm.xfGainFor('THRU', g)).toBe(1);
    expect(mm.xfGainFor('A', g)).toBeCloseTo(0);
  });
});

describe('tapers and gain laws', () => {
  it('channel fader: square law', () => {
    expect(mm.faderTaper(1)).toBe(1);
    expect(mm.faderTaper(0)).toBe(0);
    expect(db(mm.faderTaper(0.5))).toBeCloseTo(-12.04, 1);
    expect(mm.faderTaper(2)).toBe(1);
  });

  it('master volume: unity at 0.8', () => {
    expect(mm.volumeTaper(0.8)).toBeCloseTo(1);
    expect(db(mm.volumeTaper(1))).toBeCloseTo(3.88, 1);
    expect(mm.volumeTaper(0)).toBe(0);
  });

  it('EQ: −1 kill, 0 flat, +1 = +6 dB, kill flag wins', () => {
    expect(mm.eqGain(-1)).toBe(0);
    expect(mm.eqGain(0)).toBe(1);
    expect(db(mm.eqGain(1))).toBeCloseTo(6);
    expect(db(mm.eqGain(-0.5))).toBeCloseTo(-12.04, 1);
    expect(mm.eqGain(0.7, true)).toBe(0);
    // monotonic
    let prev = -1;
    for (let v = -1; v <= 1; v += 0.05) { const g = mm.eqGain(v); expect(g).toBeGreaterThanOrEqual(prev); prev = g; }
  });

  it('trim knob ↔ dB round-trips', () => {
    expect(mm.trimKnobToDb(0.5)).toBe(0);
    expect(mm.trimKnobToDb(1)).toBe(12);
    expect(mm.trimKnobToDb(0)).toBe(-24);
    for (const v of [0.1, 0.4, 0.6, 0.9]) expect(mm.trimDbToKnob(mm.trimKnobToDb(v))).toBeCloseTo(v);
  });

  it('colour filter: off in dead zone, LPF sweeps down, HPF sweeps up', () => {
    expect(mm.colourFilterFreqs(0).active).toBe('off');
    const lp1 = mm.colourFilterFreqs(-0.3).lp;
    const lp2 = mm.colourFilterFreqs(-0.9).lp;
    expect(lp2).toBeLessThan(lp1);
    expect(mm.colourFilterFreqs(-1).lp).toBeCloseTo(70);
    expect(mm.colourFilterFreqs(1).hp).toBeCloseTo(9000);
    expect(mm.colourFilterFreqs(0.5).active).toBe('hp');
  });

  it('Butterworth Q in WebAudio dB units', () => {
    expect(mm.BUTTERWORTH_Q_DB).toBeCloseTo(-3.0103, 3);
    expect(mm.resonanceToQdB(0)).toBeCloseTo(-3.0103, 3);
  });

  it('phones mix is constant power; dry/wet DJ law', () => {
    const p = mm.phonesMixGains(0.5);
    expect(p.cue ** 2 + p.master ** 2).toBeCloseTo(1);
    expect(mm.phonesMixGains(0)).toEqual({ cue: 1, master: 0 });
    expect(mm.dryWetGains(0.5)).toEqual({ dry: 1, wet: 1 });
    expect(mm.dryWetGains(1)).toEqual({ dry: 0, wet: 1 });
    expect(mm.dryWetGains(0)).toEqual({ dry: 1, wet: 0 });
    // insert effects (filters, brake, …) cross-fade: fully processed from 50 % up, no full-level dry underneath
    expect(mm.dryWetGains(0.5, true)).toEqual({ dry: 0, wet: 1 });
    expect(mm.dryWetGains(0.25, true)).toEqual({ dry: 0.5, wet: 0.5 });
    expect(mm.dryWetGains(0, true)).toEqual({ dry: 1, wet: 0 });
  });

  it('semitones to rate', () => {
    expect(mm.semitonesToRate(12)).toBeCloseTo(2);
    expect(mm.semitonesToRate(-12)).toBeCloseTo(0.5);
  });
});

describe('LR4 isolator crossover is magnitude-flat (analytic biquad responses)', () => {
  // Evaluate the WebAudio biquad formulas (RBJ cookbook, Q in dB for LP/HP) at frequency f.
  const fs = 48000;
  function coeffs(type: 'lowpass' | 'highpass' | 'allpass', f0: number, Q: number) {
    const w0 = (2 * Math.PI * f0) / fs;
    const cos = Math.cos(w0);
    const alpha = type === 'allpass' ? Math.sin(w0) / (2 * Q) : Math.sin(w0) / (2 * Math.pow(10, Q / 20));
    let b0: number, b1: number, b2: number;
    if (type === 'lowpass') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; }
    else if (type === 'highpass') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; }
    else { b0 = 1 - alpha; b1 = -2 * cos; b2 = 1 + alpha; }
    return { b0, b1, b2, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha };
  }
  type C = { re: number; im: number };
  const mul = (a: C, b: C): C => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
  const div = (a: C, b: C): C => { const d = b.re * b.re + b.im * b.im; return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d }; };
  function H(c: ReturnType<typeof coeffs>, f: number): C {
    const w = (2 * Math.PI * f) / fs;
    const z1 = { re: Math.cos(-w), im: Math.sin(-w) };
    const z2 = mul(z1, z1);
    const num = { re: c.b0 + c.b1 * z1.re + c.b2 * z2.re, im: c.b1 * z1.im + c.b2 * z2.im };
    const den = { re: c.a0 + c.a1 * z1.re + c.a2 * z2.re, im: c.a1 * z1.im + c.a2 * z2.im };
    return div(num, den);
  }
  it('low + mid + high sums to 0 dB ± 0.1 dB across the spectrum', () => {
    const q = mm.BUTTERWORTH_Q_DB;
    const lp1 = coeffs('lowpass', 250, q), hp1 = coeffs('highpass', 250, q);
    const lp2 = coeffs('lowpass', 2500, q), hp2 = coeffs('highpass', 2500, q);
    const ap2 = coeffs('allpass', 2500, Math.SQRT1_2);
    for (const f of [30, 100, 250, 500, 1000, 2500, 5000, 12000]) {
      const low = mul(mul(H(lp1, f), H(lp1, f)), H(ap2, f));
      const h1 = mul(H(hp1, f), H(hp1, f));
      const mid = mul(h1, mul(H(lp2, f), H(lp2, f)));
      const high = mul(h1, mul(H(hp2, f), H(hp2, f)));
      const s = { re: low.re + mid.re + high.re, im: low.im + mid.im + high.im };
      expect(Math.abs(db(Math.hypot(s.re, s.im)))).toBeLessThan(0.1);
    }
  });
});

describe('EQ bypass + LR8 constants', () => {
  it('eqIsFlat only when centred (±deadband) and no kills', () => {
    const k = { low: false, mid: false, high: false };
    expect(mm.eqIsFlat(0, 0, 0, k)).toBe(true);
    expect(mm.eqIsFlat(0.004, -0.004, 0, k)).toBe(true);
    expect(mm.eqIsFlat(0.02, 0, 0, k)).toBe(false);
    expect(mm.eqIsFlat(0, 0, 0, { ...k, mid: true })).toBe(false);
  });
  it('Butterworth-4 section Qs', () => {
    expect(mm.BW4_Q[0]).toBeCloseTo(0.5412, 4);
    expect(mm.BW4_Q[1]).toBeCloseTo(1.3066, 4);
    expect(mm.qToDb(Math.SQRT1_2)).toBeCloseTo(mm.BUTTERWORTH_Q_DB, 9);
  });
  it('kills are true kills (−∞ on the band path)', () => {
    expect(mm.eqGain(0.3, true)).toBe(0);
    expect(mm.eqGain(-1)).toBe(0);
  });
});
