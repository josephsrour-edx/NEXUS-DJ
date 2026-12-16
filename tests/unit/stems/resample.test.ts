import { describe, it, expect } from 'vitest';
import { Resampler } from '../../../src/stems/resample';

function tone(f: number, sr: number, n: number, a = 0.5) {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = a * Math.sin((2 * Math.PI * f * i) / sr);
  return x;
}
function rmsDb(x: Float32Array, from = 0, to = x.length) {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return 10 * Math.log10(s / (to - from) + 1e-30);
}

describe('Resampler', () => {
  it('keeps exact lengths for 48 k ↔ 44.1 k', () => {
    expect(new Resampler(48000, 44100).outputLength(48000 * 7)).toBe(44100 * 7);
    expect(new Resampler(44100, 48000).outputLength(44100 * 3)).toBe(48000 * 3);
  });

  it('is transparent in the audible band (round trip 48 k → 44.1 k → 48 k)', () => {
    const n = 48000;
    for (const f of [60, 1000, 8000, 16000, 19000]) {
      const x = tone(f, 48000, n);
      const y = new Resampler(44100, 48000).process(new Resampler(48000, 44100).process(x));
      const err = new Float32Array(n);
      for (let i = 0; i < n; i++) err[i] = y[i] - x[i];
      const snr = rmsDb(x, 2000, n - 2000) - rmsDb(err, 2000, n - 2000);
      expect(snr, `${f} Hz`).toBeGreaterThan(f <= 16000 ? 70 : 30);
    }
  });

  it('rejects content above the new Nyquist (no aliasing)', () => {
    const y = new Resampler(48000, 44100).process(tone(22500, 48000, 48000));
    expect(rmsDb(y, 1000, y.length - 1000) - rmsDb(tone(22500, 48000, 48000))).toBeLessThan(-80);
  });

  it('is the identity at equal rates and honours scale', () => {
    const x = tone(440, 44100, 1000);
    const y = new Resampler(44100, 44100).process(x, undefined, 2);
    for (let i = 0; i < x.length; i++) expect(y[i]).toBeCloseTo(2 * x[i], 6);
  });
});
