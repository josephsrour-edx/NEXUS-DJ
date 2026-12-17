/**
 * Pure mixer math: fader/volume tapers, EQ gain law, colour filter mapping,
 * crossfader curves, phones mix. Unit-tested in Node.
 */
import type { XfAssign, XfCurve } from '../core/types';

export const dbToGain = (db: number) => (db <= -120 ? 0 : Math.pow(10, db / 20));
export const gainToDb = (g: number) => (g <= 0 ? -Infinity : 20 * Math.log10(g));
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Channel fader taper: square law (−6 dB at 71 %, −12 dB at 50 %, −∞ at 0). */
export function faderTaper(v: number): number {
  const x = clamp(v, 0, 1);
  return x * x;
}

/** Master/booth/phones/sampler volume: unity at 0.8, +3.9 dB at 1, square law below. */
export function volumeTaper(v: number): number {
  const x = clamp(v, 0, 1) / 0.8;
  return x * x;
}

/**
 * EQ band gain: −1 = full kill (0), 0 = flat (1), +1 = +6 dB.
 * Cut side uses (1+v)² (−12 dB at −0.5, −24 dB at −0.75) so the knob feels like an isolator.
 */
export function eqGain(v: number, kill = false): number {
  if (kill) return 0;
  const x = clamp(v, -1, 1);
  if (x >= 0) return dbToGain(6 * x);
  const c = 1 + x;
  return c * c;
}

/** Knob values within this of centre count as "flat" for the EQ dry-path bypass (±0.03 dB). */
export const EQ_FLAT_DEADBAND = 0.005;
/** True when the isolator would be (near-)unity on every band: the strip can bypass it. */
export function eqIsFlat(low: number, mid: number, high: number, kills: { low: boolean; mid: boolean; high: boolean }): boolean {
  if (kills.low || kills.mid || kills.high) return false;
  return Math.abs(low) <= EQ_FLAT_DEADBAND && Math.abs(mid) <= EQ_FLAT_DEADBAND && Math.abs(high) <= EQ_FLAT_DEADBAND;
}

/** Linear Q of the two biquad sections of a 4th-order Butterworth filter (1/(2cos(π/8)), 1/(2cos(3π/8))). */
export const BW4_Q: readonly number[] = [1 / (2 * Math.cos(Math.PI / 8)), 1 / (2 * Math.cos((3 * Math.PI) / 8))];
/** Linear Q → WebAudio lowpass/highpass Q (dB). */
export const qToDb = (q: number) => 20 * Math.log10(q);

/** Trim knob 0..1 → dB: 0 → −24 dB… 0.5 → 0 dB … 1 → +12 dB (piecewise linear in dB). */
export function trimKnobToDb(v01: number): number {
  const v = clamp(v01, 0, 1);
  return v <= 0.5 ? -24 + (v / 0.5) * 24 : ((v - 0.5) / 0.5) * 12;
}
export function trimDbToKnob(db: number): number {
  if (!isFinite(db) || db <= -24) return 0;
  return db <= 0 ? ((db + 24) / 24) * 0.5 : 0.5 + Math.min(12, db) / 12 * 0.5;
}

/** Bipolar colour filter (−1 LPF … 0 off … +1 HPF) → cutoff frequencies for the LP and HP biquads. */
export function colourFilterFreqs(v: number, nyquist = 22050): { lp: number; hp: number; active: 'lp' | 'hp' | 'off' } {
  const x = clamp(v, -1, 1);
  const dead = 0.02;
  const lpMax = Math.min(20000, nyquist * 0.95);
  if (x < -dead) {
    const t = (-x - dead) / (1 - dead); // 0..1
    return { lp: lpMax * Math.pow(70 / lpMax, t), hp: 10, active: 'lp' }; // 20 kHz → 70 Hz exponential
  }
  if (x > dead) {
    const t = (x - dead) / (1 - dead);
    return { lp: lpMax, hp: 20 * Math.pow(9000 / 20, t), active: 'hp' }; // 20 Hz → 9 kHz
  }
  return { lp: lpMax, hp: 10, active: 'off' };
}

/** Filter resonance 0..1 → WebAudio lowpass/highpass Q (in dB): −3 dB (Butterworth) … +15 dB. */
export function resonanceToQdB(r: number): number {
  return -3.0103 + clamp(r, 0, 1) * 18;
}

/** Butterworth Q (0.7071 linear) expressed in WebAudio's dB units for lowpass/highpass. */
export const BUTTERWORTH_Q_DB = 20 * Math.log10(Math.SQRT1_2);

/** Preset → equivalent continuous curve amount (used when a preset is chosen). */
export const XF_PRESET_AMOUNT: Record<XfCurve, number> = { smooth: 0, linear: 0.1, sharp: 0.5, cut: 1 };

/**
 * Crossfader gain for one side. `u` = 0 (fully away) … 1 (fully on this side).
 * Family: g(u) = sin(π/2 · min(1, u·k)), k = 1 + 49·amount
 * amount 0 → constant power (smooth blend), amount 1 → cut/scratch curve (2 % travel).
 */
export function xfSideGain(u: number, amount: number): number {
  const k = 1 + 49 * clamp(amount, 0, 1);
  const x = Math.min(1, clamp(u, 0, 1) * k);
  return Math.sin((Math.PI / 2) * x);
}

/**
 * Crossfader A/B gains. `x` −1 (A) … +1 (B).
 * mode 'linear' uses straight amplitude ramps; other modes use the continuous family.
 */
export function xfGains(x: number, curve: XfCurve | 'continuous', amount: number, reverse = false): { a: number; b: number } {
  let p = clamp(x, -1, 1);
  if (reverse) p = -p;
  const t = (p + 1) / 2; // 0 = full A, 1 = full B
  if (curve === 'linear') return { a: 1 - t, b: t };
  const amt = curve === 'continuous' ? amount : XF_PRESET_AMOUNT[curve];
  return { a: xfSideGain(1 - t, amt), b: xfSideGain(t, amt) };
}

export function xfGainFor(assign: XfAssign, g: { a: number; b: number }): number {
  return assign === 'A' ? g.a : assign === 'B' ? g.b : 1;
}

/** Phones cue/master blend: 0 = cue only, 1 = master only; constant power. */
export function phonesMixGains(mix: number): { cue: number; master: number } {
  const m = clamp(mix, 0, 1);
  return { cue: Math.cos((m * Math.PI) / 2), master: Math.sin((m * Math.PI) / 2) };
}

/**
 * FX dry/wet "DJ" law.
 * Send effects (echo, reverb, …: the wet path adds repeats to the music): both full at 50 %, dry fades
 * out over the upper half.
 * Insert effects (filters, distortion, crush, brake, gate, roll: the wet path *is* the processed
 * music): a cross-fade that is fully processed from 50 % up. With the send law the untouched dry
 * signal stays at full level under them, so a filter or a brake at the default 50 % was barely
 * audible (measured on a real track: LPF −0.4 dB of treble, brake +0.4 dB).
 */
export function dryWetGains(w: number, insert = false): { dry: number; wet: number } {
  const x = clamp(w, 0, 1);
  const wet = Math.min(1, 2 * x);
  return { dry: insert ? 1 - wet : Math.min(1, 2 * (1 - x)), wet };
}

/** Semitones → playback rate. */
export const semitonesToRate = (s: number) => Math.pow(2, s / 12);
