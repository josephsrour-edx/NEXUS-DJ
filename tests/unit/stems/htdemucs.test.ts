import { describe, it, expect } from 'vitest';
import { HtDsp, HT_SEGMENT, separate, type HtInference } from '../../../src/stems/htdemucs';

const SPEC_LEN = 4 * 2048 * 336;

function noise(n: number, seed = 1): Float32Array {
  const a = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) { s = (s * 1664525 + 1013904223) >>> 0; a[i] = (s / 2 ** 32 - 0.5) * 0.8; }
  return a;
}

/** A fake network: source `src` = frequency branch passes the input spectrogram through, time branch 0. */
function passThrough(src: number, timeBranch = false): HtInference & { calls: number } {
  const m = {
    calls: 0,
    async run(mix: Float32Array, spec: Float32Array) {
      m.calls++;
      expect(mix.length).toBe(2 * HT_SEGMENT);
      expect(spec.length).toBe(SPEC_LEN);
      const x = new Float32Array(4 * SPEC_LEN);
      const xt = new Float32Array(4 * 2 * HT_SEGMENT);
      if (timeBranch) xt.set(mix, src * 2 * HT_SEGMENT);
      else x.set(spec, src * SPEC_LEN);
      return { x, xt };
    },
  };
  return m;
}

describe('htdemucs STFT front end', () => {
  it('spec → ispec reconstructs a segment (torch reflect padding + normalised STFT)', () => {
    const dsp = new HtDsp();
    // band-limited content: the model's spectrogram drops the Nyquist bin
    const L = new Float32Array(HT_SEGMENT);
    const R = new Float32Array(HT_SEGMENT);
    for (let i = 0; i < HT_SEGMENT; i++) {
      L[i] = 0.4 * Math.sin(i * 0.013) + 0.2 * Math.sin(i * 0.71 + 1) + 0.1 * Math.sin(i * 2.3);
      R[i] = 0.3 * Math.cos(i * 0.0031) - 0.2 * Math.sin(i * 1.7);
    }
    const spec = new Float32Array(SPEC_LEN);
    dsp.spec(L, R, spec);
    const x = new Float32Array(4 * SPEC_LEN);
    x.set(spec, 2 * SPEC_LEN); // source 2
    const xt = new Float32Array(4 * 2 * HT_SEGMENT);
    const oL = new Float32Array(HT_SEGMENT);
    const oR = new Float32Array(HT_SEGMENT);
    dsp.ispecAdd(x, xt, 2, oL, oR);
    // Like demucs, the two outermost STFT frames on each side are dropped and zero-padded back,
    // so only the segment interior reconstructs exactly; segment edges are attenuated by design
    // (and carry ~0 weight in the overlap-add).
    let e = 0;
    for (let i = 2560; i < HT_SEGMENT - 2560; i++) e = Math.max(e, Math.abs(oL[i] - L[i]), Math.abs(oR[i] - R[i]));
    expect(e).toBeLessThan(1e-5);
    expect(Math.abs(oL[0])).toBeLessThan(Math.abs(L[0]) + 1e-6);
  });

  it('spectrogram bin matches a direct DFT of the windowed frame', () => {
    const dsp = new HtDsp();
    const n = HT_SEGMENT;
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = Math.sin(2 * Math.PI * 1000 * i / 44100); R[i] = 0.25 * Math.cos(2 * Math.PI * 440 * i / 44100); }
    const spec = new Float32Array(SPEC_LEN);
    dsp.spec(L, R, spec);
    // frame t=100 starts at sample 100*1024 - 1536 of the segment (fully inside)
    const t = 100, k = 93;
    const start = t * 1024 - 1536;
    let re = 0, im = 0, reR = 0, imR = 0;
    for (let i = 0; i < 4096; i++) {
      const w = (0.5 - 0.5 * Math.cos(2 * Math.PI * i / 4096)) / 64;
      const a = -2 * Math.PI * k * i / 4096;
      re += L[start + i] * w * Math.cos(a); im += L[start + i] * w * Math.sin(a);
      reR += R[start + i] * w * Math.cos(a); imR += R[start + i] * w * Math.sin(a);
    }
    const plane = 2048 * 336;
    const idx = k * 336 + t;
    expect(spec[idx]).toBeCloseTo(re, 4);
    expect(spec[plane + idx]).toBeCloseTo(im, 4);
    expect(spec[2 * plane + idx]).toBeCloseTo(reR, 4);
    expect(spec[3 * plane + idx]).toBeCloseTo(imR, 4);
  });
});

describe('htdemucs chunked separation (overlap-add)', () => {
  it('streams a multi-segment track back exactly through a pass-through source', async () => {
    const n = Math.round(HT_SEGMENT * 2.6); // 4 segments, last one partial
    const L = noise(n, 11);
    const R = noise(n, 12);
    const out = [new Float32Array(n), new Float32Array(n)];
    const model = passThrough(3, true);
    let lastEnd = 0;
    const progress: number[] = [];
    await separate(L, R, model, {
      keep: [3],
      sink: (s, c, start, d) => {
        expect(s).toBe(3);
        if (c === 0) { expect(start).toBe(lastEnd); lastEnd = start + d.length; }
        out[c].set(d, start);
      },
      onProgress: (d) => progress.push(d),
    });
    expect(lastEnd).toBe(n);
    expect(model.calls).toBe(Math.ceil(n / Math.floor(0.75 * HT_SEGMENT)));
    expect(progress[progress.length - 1]).toBe(model.calls);
    let e = 0;
    for (let i = 0; i < n; i++) e = Math.max(e, Math.abs(out[0][i] - L[i]), Math.abs(out[1][i] - R[i]));
    expect(e).toBeLessThan(1e-5);
  });

  it('handles a track shorter than one segment and can be cancelled', async () => {
    const n = 20000;
    const L = noise(n, 5);
    const out = new Float32Array(n);
    await separate(L, L, passThrough(0, true), { keep: [0], sink: (_s, c, st, d) => { if (c === 0) out.set(d, st); } });
    let e = 0;
    for (let i = 0; i < n; i++) e = Math.max(e, Math.abs(out[i] - L[i]));
    expect(e).toBeLessThan(1e-5);
    await expect(separate(L, L, passThrough(0), { sink: () => {}, cancelled: () => true })).rejects.toThrow(/cancel/);
  });
});
