/** Pure value transforms: raw controller values → normalised control values. */
import type { EncoderMode, MappingTransform } from '../../core/types';
import { DEFAULT_TICKS_PER_REV } from './types';

/**
 * Decode one relative-encoder message (7-bit data byte) into signed steps.
 *  - twos-complement: 1..63 = +1..+63, 127..64 = −1..−64  (e.g. Akai, many Mixxx "relative" knobs)
 *  - sign-bit:        bit 6 is the sign, bits 0..5 the magnitude: 1 = +1, 65 = −1
 *  - offset-64:       64 = no change, 65 = +1, 63 = −1 (Pioneer DDJ / Casio XW-DJ1 jogs)
 *  - binary-offset:   the same encoding as offset-64 under the name some
 *                     vendors/DAWs use ("Relative (Binary Offset)"); kept as an alias.
 *  - inc-dec-notes:   value is a button state; a press is one step (+1).
 *                     Use `invert` on the decrement note's entry to get −1.
 */
export function decodeRelative(raw: number, mode: EncoderMode): number {
  const v = raw & 0x7f;
  switch (mode) {
    case 'twos-complement': return v < 64 ? v : v - 128;
    case 'sign-bit': return v & 0x40 ? -(v & 0x3f) : v & 0x3f;
    case 'offset-64':
    case 'binary-offset': return v - 64;
    case 'inc-dec-notes': return v > 0 ? 1 : 0;
  }
}

/** Absolute raw value (0..max) → 0..1 through custom in/out ranges and inversion. */
export function absoluteValue(raw: number, max: number, t: MappingTransform = {}): number {
  const inMin = t.inMin ?? 0;
  const inMax = t.inMax ?? max;
  let x = inMax === inMin ? 0 : (raw - inMin) / (inMax - inMin);
  x = Math.min(1, Math.max(0, x));
  if (t.invert) x = 1 - x;
  const outMin = t.outMin ?? 0;
  const outMax = t.outMax ?? 1;
  return outMin + x * (outMax - outMin);
}

/** Relative steps → jog revolutions. */
export function jogRevolutions(steps: number, t: MappingTransform = {}): number {
  const tpr = t.ticksPerRev && t.ticksPerRev > 0 ? t.ticksPerRev : DEFAULT_TICKS_PER_REV;
  return (steps * (t.sensitivity ?? 1)) / tpr;
}

/** Signed difference between two readings of a wrapping counter of `bits` bits. */
export function wrapDelta(prev: number, cur: number, bits: number): number {
  const mod = 2 ** bits;
  let d = (cur - prev) % mod;
  if (d >= mod / 2) d -= mod;
  if (d < -mod / 2) d += mod;
  return d;
}

/**
 * Jog calibration: the user turns the platter exactly `revolutions` turns
 * while ticks are accumulated; the result is the ticksPerRev to store.
 */
export class JogCalibrator {
  private ticks = 0;
  private count = 0;
  feed(steps: number): void { this.ticks += steps; this.count++; }
  get accumulated(): number { return this.ticks; }
  get messages(): number { return this.count; }
  finish(revolutions = 1): number | null {
    if (this.count === 0 || revolutions <= 0) return null;
    const tpr = Math.abs(this.ticks) / revolutions;
    return tpr >= 1 ? Math.round(tpr * 100) / 100 : null;
  }
  reset(): void { this.ticks = 0; this.count = 0; }
}

/**
 * Soft takeover ("pickup") for absolute controls: the physical control only
 * takes effect once it reaches/crosses the current software value.
 */
export class SoftTakeover {
  private st = new Map<string, { lastPhys: number | null; lastSent: number | null; engaged: boolean }>();
  constructor(private threshold = 3 / 128) {}

  /** Returns true when `v` may be applied. `current` = registry value before applying. */
  accept(key: string, v: number, current: number | undefined): boolean {
    if (current === undefined || !Number.isFinite(current)) return true;
    let s = this.st.get(key);
    if (!s) this.st.set(key, (s = { lastPhys: null, lastSent: null, engaged: false }));
    // Something else (UI, other controller, keyboard) moved the value: re-arm pickup.
    if (s.engaged && s.lastSent !== null && Math.abs(current - s.lastSent) > this.threshold) s.engaged = false;
    if (!s.engaged) {
      const near = Math.abs(v - current) <= this.threshold;
      const crossed = s.lastPhys !== null && (s.lastPhys - current) * (v - current) <= 0;
      if (near || crossed) s.engaged = true;
    }
    s.lastPhys = v;
    if (s.engaged) s.lastSent = v;
    return s.engaged;
  }

  /** Forget state (e.g. after deck-layer switch the target changed). */
  reset(key?: string): void { if (key) this.st.delete(key); else this.st.clear(); }
  isEngaged(key: string): boolean { return this.st.get(key)?.engaged ?? false; }
}
