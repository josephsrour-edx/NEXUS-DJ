/**
 * Pure maths for knobs / faders (unit-tested).
 *
 * Bipolar controls have a centre detent: the "raw" travel has a dead zone of
 * width 2*DETENT around 0.5 in which the output value sticks at exactly 0.5.
 */
export const DETENT = 0.04;
/** Pixels of vertical travel for a full 0..1 sweep (normal / fine). */
export const DRAG_PX = 220;
export const FINE_FACTOR = 0.1;
/** Knob sweep: -135° .. +135°. */
export const KNOB_SWEEP_DEG = 270;

export function clamp(v: number, lo: number, hi: number): number { return v < lo ? lo : v > hi ? hi : v; }
export function clamp01(v: number): number { return clamp(v, 0, 1); }

/** Raw travel (0..1) → output value, applying the bipolar detent. */
export function rawToValue(raw: number, bipolar: boolean, detent = DETENT): number {
  const r = clamp01(raw);
  if (!bipolar) return r;
  const d = r - 0.5;
  if (Math.abs(d) <= detent) return 0.5;
  const sign = Math.sign(d);
  return clamp01(0.5 + (sign * (Math.abs(d) - detent) / (0.5 - detent)) * 0.5);
}

/** Inverse of rawToValue (value 0.5 maps to the centre of the dead zone). */
export function valueToRaw(value: number, bipolar: boolean, detent = DETENT): number {
  const v = clamp01(value);
  if (!bipolar) return v;
  const d = v - 0.5;
  if (d === 0) return 0.5;
  const sign = Math.sign(d);
  return clamp01(0.5 + sign * (detent + (Math.abs(d) / 0.5) * (0.5 - detent)));
}

/**
 * Apply a vertical drag. `dyPx` is positive when the pointer moved UP.
 * Returns the new raw travel (keep it between events so the detent works).
 */
export function dragRaw(raw: number, dyPx: number, fine: boolean, px = DRAG_PX): number {
  return clamp01(raw + (dyPx / px) * (fine ? FINE_FACTOR : 1));
}

/** Mouse-wheel step: one notch = 2% (0.2% fine). deltaY < 0 (wheel up) increases. */
export function wheelRaw(raw: number, deltaY: number, fine: boolean): number {
  const notches = deltaY === 0 ? 0 : -Math.sign(deltaY) * Math.max(1, Math.min(4, Math.abs(deltaY) / 100));
  return clamp01(raw + notches * (fine ? 0.002 : 0.02));
}

/** Knob indicator angle in degrees (0 = straight up). */
export function valueToAngle(v: number): number {
  return (clamp01(v) - 0.5) * KNOB_SWEEP_DEG;
}

/** Point on a circle for an angle measured clockwise from 12 o'clock. */
export function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/** SVG arc path between two clockwise angles (degrees from 12 o'clock). */
export function arcPath(cx: number, cy: number, r: number, fromDeg: number, toDeg: number): string {
  let a0 = fromDeg;
  let a1 = toDeg;
  if (a1 < a0) [a0, a1] = [a1, a0];
  if (a1 - a0 < 0.01) return '';
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** Value arc: unipolar knobs fill from the minimum, bipolar from the centre. */
export function valueArc(cx: number, cy: number, r: number, v: number, bipolar: boolean): string {
  const a = valueToAngle(v);
  return arcPath(cx, cy, r, bipolar ? 0 : -KNOB_SWEEP_DEG / 2, a);
}

/** Pointer position along a fader track → value (vertical: top = 1 unless inverted). */
export function faderPosToValue(pos: number, length: number, vertical: boolean, inverted = false): number {
  if (length <= 0) return 0;
  let v = clamp01(pos / length);
  if (vertical) v = 1 - v;
  return inverted ? 1 - v : v;
}

// ─────────────── meters ───────────────

export const METER_MIN_DB = -48;
export const METER_MAX_DB = 6;

export function linToDb(lin: number): number { return lin > 0 ? 20 * Math.log10(lin) : -Infinity; }

/** Linear amplitude → meter fraction 0..1 on a dB scale (−48..+6 dBFS). */
export function meterFraction(lin: number): number {
  const db = linToDb(lin);
  if (!Number.isFinite(db)) return 0;
  return clamp01((db - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB));
}

/** Peak-hold with timed release and linear fall (fraction per second). */
export class PeakHold {
  value = 0;
  private heldAt = 0;
  constructor(public holdMs = 1200, public fallPerSec = 0.6) {}
  update(v: number, nowMs: number): number {
    if (v >= this.value) { this.value = v; this.heldAt = nowMs; return v; }
    const since = nowMs - this.heldAt;
    if (since > this.holdMs) {
      const fall = ((since - this.holdMs) / 1000) * this.fallPerSec;
      this.value = Math.max(v, this.value - fall);
      this.heldAt = nowMs - this.holdMs; // continue falling smoothly from here next frame
    }
    return this.value;
  }
}

/** Ballistic meter smoothing: instant attack, exponential release. */
export function meterBallistics(prev: number, next: number, dtSec: number, releasePerSec = 2.2): number {
  if (next >= prev) return next;
  return Math.max(next, prev - releasePerSec * dtSec * Math.max(prev, 0.05));
}
