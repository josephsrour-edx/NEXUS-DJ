import { describe, expect, it } from 'vitest';
import {
  DETENT, DRAG_PX, PeakHold, arcPath, dragRaw, faderPosToValue, meterBallistics, meterFraction, rawToValue, valueToAngle, valueToRaw, wheelRaw,
} from '../../../src/ui/util/knobmath';

describe('knob value maths', () => {
  it('unipolar raw == value', () => {
    for (const v of [0, 0.25, 0.5, 1]) { expect(rawToValue(v, false)).toBe(v); expect(valueToRaw(v, false)).toBe(v); }
  });
  it('bipolar detent holds 0.5 across the dead zone', () => {
    expect(rawToValue(0.5, true)).toBe(0.5);
    expect(rawToValue(0.5 + DETENT * 0.9, true)).toBe(0.5);
    expect(rawToValue(0.5 - DETENT * 0.9, true)).toBe(0.5);
    expect(rawToValue(0.5 + DETENT * 1.5, true)).toBeGreaterThan(0.5);
  });
  it('bipolar mapping still reaches the ends', () => {
    expect(rawToValue(0, true)).toBe(0);
    expect(rawToValue(1, true)).toBe(1);
  });
  it('valueToRaw inverts rawToValue outside the detent', () => {
    for (const v of [0, 0.1, 0.3, 0.49, 0.51, 0.75, 1]) expect(rawToValue(valueToRaw(v, true), true)).toBeCloseTo(v, 10);
  });
  it('drag: full travel in DRAG_PX, fine is 10x slower, clamped', () => {
    expect(dragRaw(0, DRAG_PX, false)).toBe(1);
    expect(dragRaw(0, DRAG_PX, true)).toBeCloseTo(0.1);
    expect(dragRaw(0.9, 1000, false)).toBe(1);
    expect(dragRaw(0.1, -1000, false)).toBe(0);
  });
  it('wheel: up increases, fine is smaller', () => {
    expect(wheelRaw(0.5, -100, false)).toBeCloseTo(0.52);
    expect(wheelRaw(0.5, 100, false)).toBeCloseTo(0.48);
    expect(wheelRaw(0.5, -100, true)).toBeCloseTo(0.502);
    expect(wheelRaw(0.5, 0, false)).toBe(0.5);
  });
  it('angles span ±135°', () => {
    expect(valueToAngle(0)).toBe(-135);
    expect(valueToAngle(0.5)).toBe(0);
    expect(valueToAngle(1)).toBe(135);
  });
  it('arc path', () => {
    expect(arcPath(20, 20, 10, 0, 0)).toBe('');
    expect(arcPath(20, 20, 10, -135, 135)).toMatch(/^M.* 1 1 /); // large arc flag set
    expect(arcPath(20, 20, 10, 0, 90)).toMatch(/A10 10 0 0 1 30\.00 20\.00$/);
  });
  it('fader position → value', () => {
    expect(faderPosToValue(0, 100, true)).toBe(1); // top of a vertical fader = max
    expect(faderPosToValue(100, 100, true)).toBe(0);
    expect(faderPosToValue(25, 100, false)).toBe(0.25);
    expect(faderPosToValue(0, 100, true, true)).toBe(0); // inverted (CDJ pitch)
    expect(faderPosToValue(10, 0, true)).toBe(0);
  });
});

describe('meter maths', () => {
  it('dB scale', () => {
    expect(meterFraction(0)).toBe(0);
    expect(meterFraction(1)).toBeCloseTo(48 / 54);
    expect(meterFraction(10)).toBe(1);
  });
  it('peak hold holds, then falls', () => {
    const p = new PeakHold(1000, 1);
    expect(p.update(0.8, 0)).toBe(0.8);
    expect(p.update(0.2, 500)).toBe(0.8);
    const v = p.update(0.2, 1500);
    expect(v).toBeLessThan(0.8);
    expect(v).toBeGreaterThan(0.2);
    expect(p.update(0.9, 1600)).toBe(0.9);
  });
  it('ballistics: instant attack, gradual release', () => {
    expect(meterBallistics(0.2, 0.9, 1 / 60)).toBe(0.9);
    const r = meterBallistics(0.9, 0, 1 / 60);
    expect(r).toBeLessThan(0.9);
    expect(r).toBeGreaterThan(0.8);
  });
});
