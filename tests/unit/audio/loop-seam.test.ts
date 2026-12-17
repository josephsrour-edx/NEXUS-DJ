import { describe, it, expect } from 'vitest';
import { PlayerCore } from '../../../src/audio/dsp/player-core';

// Loop seams must not click. A loop of real music almost never wraps between two equal sample
// values, so without a de-click fade every wrap is a step = a click. We measure the high-frequency
// (second-difference) energy in a 2 ms window around the seam against the loop body. On real tracks
// (Vibe Ace, Choice) a 4-frame fade gave 13–25× (audible); 64 frames gives ≈ 1.5×. This test uses a
// deterministic bass-heavy mix so it runs in Node without audio decoding.
const SR = 44100;
function music(sec: number): { L: Float32Array; R: Float32Array; n: number } {
  const n = Math.round(sec * SR); const L = new Float32Array(n); const R = new Float32Array(n);
  let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const v = 0.35 * Math.sin(2 * Math.PI * 55 * t) + 0.2 * Math.sin(2 * Math.PI * 110.3 * t + 1) + 0.12 * Math.sin(2 * Math.PI * 220.7 * t + 2) + 0.08 * Math.sin(2 * Math.PI * 329.6 * t) + 0.001 * rnd();
    L[i] = v; R[i] = v * 0.9;
  }
  return { L, R, n };
}

function seamRatio(xfade: number, src: ReturnType<typeof music>, start: number, len: number): number {
  const c = new PlayerCore(SR); c.loopXfade = xfade;
  c.load(src.L, src.R, src.n, SR, start); c.setLoop(start, start + len, true); c.setPlaying(true);
  const N = Math.round(len * SR * 2); const oL = new Float32Array(N); const oR = new Float32Array(N);
  for (let i = 0; i < N; i += 128) c.process(oL.subarray(i, i + 128), oR.subarray(i, i + 128), Math.min(128, N - i));
  const w = 88; const e = (a: number) => { let s = 0; for (let i = a; i < a + w; i++) { const v = oL[i] - 2 * oL[i - 1] + oL[i - 2]; s += v * v; } return s; };
  const seam = Math.round(len * SR);
  const body: number[] = []; for (let a = 200; a < seam - 2 * w; a += w) body.push(e(a));
  body.sort((a, b) => a - b);
  return e(seam - w / 2) / (body[body.length >> 1] + 1e-12);
}

describe('loop seam de-click', () => {
  const src = music(12);
  const geo = (xf: number) => { let s = 0; const T = 24; for (let k = 0; k < T; k++) s += Math.log10(seamRatio(xf, src, 1 + k * 0.4123, 0.2308 + k * 0.0011)); return 10 ** (s / T); };

  it('default loop fade keeps the seam close to the loop body (no click)', () => {
    const c = new PlayerCore(SR);
    const g = geo(c.loopXfade);
    expect(g, `seam HF energy vs body (geo-mean) with ${c.loopXfade}-frame fade`).toBeLessThan(2);
  });

  it('the measure is sensitive: a hard wrap or 4-frame fade clicks', () => {
    expect(geo(0)).toBeGreaterThan(100);
    expect(geo(4)).toBeGreaterThan(20);
  });
});
