import { describe, expect, it } from 'vitest';
import { computeWaveform, waveformCurve } from '../../../src/dsp/waveform';
import { sine } from './signals';

const wf = (f: number, amp = 0.8, sr = 44100) => {
  const x = sine(f, 2, sr, amp);
  return computeWaveform({ sampleRate: sr, channels: [x, x], length: x.length, duration: 2 });
};
const mean = (a: Uint8Array) => a.slice(20, -20).reduce((s, v) => s + v, 0) / (a.length - 40);

describe('waveform', () => {
  it('150 points per second, all arrays aligned', () => {
    const w = wf(440);
    expect(w.pointsPerSecond).toBe(150);
    for (const a of [w.peak, w.rms, w.low, w.mid, w.high]) expect(a.length).toBe(300);
  });
  it('60 Hz lands in the low band', () => {
    const w = wf(60);
    expect(mean(w.low)).toBeGreaterThan(200);
    expect(mean(w.mid)).toBeLessThan(mean(w.low) * 0.35);
    expect(mean(w.high)).toBeLessThan(10);
  });
  it('8 kHz lands in the high band', () => {
    const w = wf(8000);
    expect(mean(w.high)).toBeGreaterThan(200);
    expect(mean(w.mid)).toBeLessThan(mean(w.high) * 0.35);
    expect(mean(w.low)).toBeLessThan(10);
  });
  it('1 kHz lands in the mid band', () => {
    const w = wf(1000);
    expect(mean(w.mid)).toBeGreaterThan(200);
    expect(mean(w.low)).toBeLessThan(mean(w.mid) * 0.35);
    expect(mean(w.high)).toBeLessThan(mean(w.mid) * 0.35);
  });
  it('peak / rms follow the amplitude with the perceptual curve', () => {
    const w = wf(440, 0.25);
    expect(mean(w.peak)).toBeCloseTo(waveformCurve(0.25), -1);
    expect(mean(w.rms)).toBeCloseTo(waveformCurve(0.25 / Math.SQRT2), -1);
    expect(waveformCurve(0)).toBe(0);
    expect(waveformCurve(1)).toBe(255);
  });
  it('silence → zeros; mono input works', () => {
    const z = new Float32Array(44100);
    const w = computeWaveform({ sampleRate: 44100, channels: [z], length: z.length, duration: 1 }, 100);
    expect(w.peak.length).toBe(100);
    expect(Math.max(...w.peak, ...w.low, ...w.mid, ...w.high)).toBe(0);
  });
});
