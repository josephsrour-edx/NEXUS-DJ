import { describe, it, expect } from 'vitest';
import { HT_SEGMENT, type HtInference } from '../../../src/stems/htdemucs';
import { separateTrack } from '../../../src/stems/pipeline';

/** Fake network: vocals (source 3) = the input via the time branch; everything else silent. */
const vocalsIsMix: HtInference = {
  async run(mix) {
    const x = new Float32Array(4 * 4 * 2048 * 336);
    const xt = new Float32Array(4 * 2 * HT_SEGMENT);
    xt.set(mix, 3 * 2 * HT_SEGMENT);
    return { x, xt };
  },
};

function music(n: number, sr: number) {
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    L[i] = 0.5 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 3150 * t);
    R[i] = 0.4 * Math.sin(2 * Math.PI * 330 * t + 0.3) + 0.1 * Math.sin(2 * Math.PI * 9000 * t);
  }
  return { L, R };
}

describe('separateTrack', () => {
  for (const sr of [44100, 48000]) {
    it(`returns deck-aligned 16-bit stems at ${sr} Hz`, async () => {
      const n = Math.round(sr * 3.3);
      const { L, R } = music(n, sr);
      const progress: number[] = [];
      const st = await separateTrack({ L, R, length: n, sampleRate: sr }, vocalsIsMix, { onProgress: (p) => progress.push(p) });
      expect(st.sampleRate).toBe(sr);
      expect(st.length).toBe(n);
      expect(st.L).toHaveLength(3);
      for (const a of [...st.L, ...st.R]) expect(a.length).toBe(n);
      // vocals ≈ mix (16-bit + resampling), drums & bass silent
      let e = 0, sig = 0, other = 0;
      for (let i = 2000; i < n - 2000; i++) {
        e += (st.L[0][i] * st.scale - L[i]) ** 2 + (st.R[0][i] * st.scale - R[i]) ** 2;
        sig += L[i] ** 2 + R[i] ** 2;
        other += Math.abs(st.L[1][i]) + Math.abs(st.R[2][i]);
      }
      expect(10 * Math.log10(sig / e)).toBeGreaterThan(sr === 44100 ? 80 : 60);
      expect(other).toBe(0);
      expect(progress[progress.length - 1]).toBeCloseTo(1, 6);
      for (let i = 1; i < progress.length; i++) expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
    });
  }

  it('allocates shared buffers on request', async () => {
    const n = 5000;
    const { L, R } = music(n, 44100);
    const st = await separateTrack({ L, R, length: n, sampleRate: 44100 }, vocalsIsMix, { shared: true });
    expect(st.L[0].buffer).toBeInstanceOf(SharedArrayBuffer);
  });
});
