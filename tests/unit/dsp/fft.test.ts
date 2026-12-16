import { describe, expect, it } from 'vitest';
import { FFT, RealFFT } from '../../../src/dsp/fft';
import { rng } from './signals';

function dft(x: number[]) {
  const n = x.length;
  const re: number[] = [], im: number[] = [];
  for (let k = 0; k <= n / 2; k++) {
    let r = 0, i = 0;
    for (let t = 0; t < n; t++) { r += x[t] * Math.cos((2 * Math.PI * k * t) / n); i -= x[t] * Math.sin((2 * Math.PI * k * t) / n); }
    re.push(r); im.push(i);
  }
  return { re, im };
}

describe('FFT', () => {
  it('RealFFT matches a naive DFT', () => {
    const r = rng(3);
    for (const n of [8, 64, 512]) {
      const x = Array.from({ length: n }, () => r() * 2 - 1);
      const ref = dft(x);
      const fft = new RealFFT(n);
      const re = new Float64Array(n / 2 + 1), im = new Float64Array(n / 2 + 1);
      fft.forward(x, re, im);
      for (let k = 0; k <= n / 2; k++) {
        expect(re[k]).toBeCloseTo(ref.re[k], 8);
        expect(im[k]).toBeCloseTo(ref.im[k], 8);
      }
    }
  });
  it('complex FFT inverse round-trips', () => {
    const n = 256;
    const f = new FFT(n);
    const r = rng(5);
    const a = Float64Array.from({ length: n }, () => r());
    const re = a.slice(), im = new Float64Array(n);
    f.transform(re, im);
    f.transform(re, im, true);
    for (let i = 0; i < n; i++) expect(re[i] / n).toBeCloseTo(a[i], 10);
  });
});
