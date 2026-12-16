import { describe, expect, it } from 'vitest';
import { biquadGain, kWeighting } from '../../../src/dsp/filters';
import { LUFS_FLOOR, autoGain, detectSilence, measureLoudness } from '../../../src/dsp/loudness';
import { sine } from './signals';

describe('K-weighting', () => {
  it('reproduces the BS.1770-4 48 kHz coefficients', () => {
    const [s, h] = kWeighting(48000);
    expect(s.b0).toBeCloseTo(1.53512485958697, 9);
    expect(s.b1).toBeCloseTo(-2.69169618940638, 9);
    expect(s.b2).toBeCloseTo(1.19839281085285, 9);
    expect(s.a1).toBeCloseTo(-1.69065929318241, 9);
    expect(s.a2).toBeCloseTo(0.73248077421585, 9);
    expect(h.a1).toBeCloseTo(-1.99004745483398, 9);
    expect(h.a2).toBeCloseTo(0.99007225036621, 9);
  });
  it('gain at 1 kHz is ≈ +0.69 dB (what the −0.691 offset cancels)', () => {
    for (const sr of [44100, 48000, 96000]) {
      const [s, h] = kWeighting(sr);
      const db = 20 * Math.log10(biquadGain(s, 1000, sr) * biquadGain(h, 1000, sr));
      expect(db).toBeCloseTo(0.691, 1);
    }
  });
});

describe('integrated loudness (BS.1770-4)', () => {
  // Reference: a 1 kHz sine with peak amplitude A in ONE channel reads
  // 20·log10(A) − 3.01 LUFS (the −0.691 offset cancels the K-filter's
  // +0.691 dB at 1 kHz and a sine's mean square is A²/2). In both channels
  // the powers add (+3.01 dB). So −20 dBFS peak → −23.01 (L only), −20.00 (L+R).
  const sr = 48000;
  const x = sine(1000, 10, sr, 0.1);
  const z = new Float32Array(x.length);
  it('−20 dBFS 1 kHz sine, stereo (both channels) → −20.00 LUFS', () => {
    expect(measureLoudness([x, x], x.length, sr).integrated).toBeCloseTo(-20.0, 1);
  });
  it('same sine in the left channel only → −23.01 LUFS', () => {
    expect(measureLoudness([x, z], x.length, sr).integrated).toBeCloseTo(-23.01, 1);
  });
  it('mono source counts as dual-mono → −20.00 LUFS', () => {
    expect(measureLoudness([x], x.length, sr).integrated).toBeCloseTo(-20.0, 1);
  });
  it('44.1 kHz gives the same result', () => {
    const y = sine(1000, 10, 44100, 0.1);
    expect(measureLoudness([y, y], y.length, 44100).integrated).toBeCloseTo(-20.0, 1);
  });
  it('gating ignores silence and very quiet passages', () => {
    const loud = sine(1000, 5, sr, 0.1);
    const quiet = sine(1000, 5, sr, 0.001); // −60 dBFS: below the relative gate
    const all = new Float32Array(loud.length * 3);
    all.set(loud, 0); all.set(quiet, loud.length); // then 5 s digital silence
    // Gated set = 47 fully-loud 400 ms blocks + 3 transition blocks holding
    // 3/4, 2/4, 1/4 of loud signal (all within 10 LU): mean = 48.5/50 of the
    // loud power → −20 + 10·log10(0.97) = −20.13 LUFS. Ungated it would be ≈ −24.8.
    expect(measureLoudness([all, all], all.length, sr).integrated).toBeCloseTo(-20 + 10 * Math.log10(48.5 / 50), 1);
  });
  it('sample peak and auto gain', () => {
    const r = measureLoudness([x, x], x.length, sr);
    expect(r.peakDb).toBeCloseTo(-20, 1);
    expect(autoGain(r.integrated)).toBeCloseTo(6, 1);
    expect(autoGain(r.integrated, -23)).toBeCloseTo(-3, 1);
  });
  it('digital silence → floor values and 0 dB gain', () => {
    const r = measureLoudness([z, z], z.length, sr);
    expect(r.integrated).toBe(LUFS_FLOOR);
    expect(autoGain(r.integrated)).toBe(0);
  });
});

describe('silence detection', () => {
  it('finds leading and trailing silence at −60 dBFS', () => {
    const sr = 44100;
    const x = new Float32Array(sr * 10);
    const tone = sine(440, 6, sr, 0.5);
    x.set(tone, Math.round(1.5 * sr));
    // low-level noise floor at −80 dBFS must count as silence
    for (let i = 0; i < x.length; i++) x[i] += (i % 2 ? 1 : -1) * 1e-4;
    const s = detectSilence([x, x], x.length, sr);
    expect(s.startSec).toBeCloseTo(1.5, 1);
    expect(s.endSec).toBeCloseTo(7.5, 1);
  });
  it('custom threshold', () => {
    const sr = 8000;
    const x = new Float32Array(sr * 3);
    x.set(sine(200, 1, sr, 0.01), sr); // −40 dBFS
    expect(detectSilence([x], x.length, sr, -30)).toEqual({ startSec: 0, endSec: 0 });
    expect(detectSilence([x], x.length, sr, -50).startSec).toBeCloseTo(1, 1);
  });
});
