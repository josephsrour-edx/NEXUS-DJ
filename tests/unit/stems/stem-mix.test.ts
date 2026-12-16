import { describe, it, expect } from 'vitest';
import { PlayerCore } from '../../../src/audio/dsp/player-core';
import type { StemPcm } from '../../../src/core/types';

const SR = 44100;
const B = 128;

/** A synthetic "song": vocals 440 Hz, drums 2 kHz bursts, bass 55 Hz, melody 660 Hz. */
function song(sec: number) {
  const n = Math.round(sec * SR);
  const parts = { v: new Float32Array(n), d: new Float32Array(n), b: new Float32Array(n), m: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    parts.v[i] = 0.2 * Math.sin(2 * Math.PI * 440 * t);
    parts.d[i] = (Math.floor(t * 4) % 2 ? 0.15 : 0) * Math.sin(2 * Math.PI * 2000 * t);
    parts.b[i] = 0.25 * Math.sin(2 * Math.PI * 55 * t);
    parts.m[i] = 0.1 * Math.sin(2 * Math.PI * 660 * t);
  }
  const mix = new Float32Array(n);
  for (let i = 0; i < n; i++) mix[i] = parts.v[i] + parts.d[i] + parts.b[i] + parts.m[i];
  const scale = 1 / 32767;
  const q = (a: Float32Array) => Int16Array.from(a, (x) => Math.round(x / scale));
  const stems: StemPcm = { sampleRate: SR, length: n, scale, L: [q(parts.v), q(parts.d), q(parts.b)], R: [q(parts.v), q(parts.d), q(parts.b)] };
  return { n, mix, parts, stems };
}

function render(core: PlayerCore, frames: number) {
  const L = new Float32Array(frames);
  const R = new Float32Array(frames);
  const l = new Float32Array(B);
  const r = new Float32Array(B);
  for (let o = 0; o < frames; o += B) {
    const k = Math.min(B, frames - o);
    core.process(l, r, k);
    L.set(l.subarray(0, k), o);
    R.set(r.subarray(0, k), o);
  }
  return { L, R };
}

function start(mix: Float32Array, n: number, stems: StemPcm | null, opts: { keyLock?: boolean; tempo?: number } = {}) {
  const core = new PlayerCore(SR);
  core.load(mix, mix, n, SR);
  if (stems) expect(core.setStems(stems)).toBe(true);
  if (opts.keyLock) core.setKeyLock(true);
  if (opts.tempo) core.setTempo(opts.tempo);
  core.setPlaying(true);
  return core;
}

const rms = (a: Float32Array, from = 0, to = a.length) => { let s = 0; for (let i = from; i < to; i++) s += a[i] * a[i]; return Math.sqrt(s / (to - from)); };

describe('PlayerCore stems', () => {
  it('all stems at unity is bit-identical to playing without stems', () => {
    const { n, mix, stems } = song(1);
    const a = render(start(mix, n, null), 20000);
    const b = render(start(mix, n, stems), 20000);
    expect(Array.from(b.L)).toEqual(Array.from(a.L));
  });

  it('muting vocals removes exactly the vocal stem', () => {
    const { n, mix, parts, stems } = song(1);
    const core = start(mix, n, stems);
    core.stems.setGains([0, 1, 1, 1]);
    const out = render(core, 30000);
    // after the 12 ms ramp, output = mix − vocals
    let e = 0;
    for (let i = 1000; i < 30000; i++) e = Math.max(e, Math.abs(out.L[i] - (mix[i] - parts.v[i])));
    expect(e).toBeLessThan(1e-4);
  });

  it('solo drums (acapella-style isolation) and melody as the residual', () => {
    const { n, mix, parts, stems } = song(1);
    const core = start(mix, n, stems);
    core.stems.setGains([0, 0, 0, 1]); // melody only = mix − v − d − b
    const out = render(core, 20000);
    let e = 0;
    for (let i = 1000; i < 20000; i++) e = Math.max(e, Math.abs(out.L[i] - parts.m[i]));
    expect(e).toBeLessThan(1e-4);
  });

  it('gain changes are de-zippered (no step larger than the signal slope)', () => {
    const { n, mix, stems } = song(1);
    const core = start(mix, n, stems);
    render(core, 4096);
    core.stems.setGains([0, 0, 0, 0]);
    const out = render(core, 2048);
    let maxStep = 0;
    for (let i = 1; i < out.L.length; i++) maxStep = Math.max(maxStep, Math.abs(out.L[i] - out.L[i - 1]));
    // the 2 kHz drum tone alone moves ≤ 0.15·2π·2000/44100 ≈ 0.043 per sample; a hard cut would jump up to ~0.7
    expect(maxStep).toBeLessThan(0.12);
    expect(rms(out.L, 1000)).toBeLessThan(1e-6); // fully silent after the ramp
  });

  it('works through the key-lock time-stretcher', () => {
    const { n, mix, parts, stems } = song(2);
    const plain = render(start(mix, n, null, { keyLock: true, tempo: 1.08 }), 40000);
    const core = start(mix, n, stems, { keyLock: true, tempo: 1.08 });
    core.stems.setGains([1, 0, 0, 0]); // vocals only
    const out = render(core, 40000);
    // vocals-only output carries the 440 Hz vocal at (roughly) its own level, and much less than the full mix
    const vr = rms(parts.v);
    expect(rms(out.L, 20000)).toBeGreaterThan(vr * 0.7);
    expect(rms(out.L, 20000)).toBeLessThan(vr * 1.3);
    expect(rms(plain.L, 20000)).toBeGreaterThan(rms(out.L, 20000) * 1.4);
  });

  it('rejects stems that do not match the loaded track and drops them on load/unload', () => {
    const { n, mix, stems } = song(0.5);
    const core = new PlayerCore(SR);
    core.load(mix, mix, n, SR);
    expect(core.setStems({ ...stems, length: n - 1 })).toBe(false);
    expect(core.stems.hasStems).toBe(false);
    expect(core.setStems(stems)).toBe(true);
    core.load(mix, mix, n, SR);
    expect(core.stems.hasStems).toBe(false);
    core.setStems(stems);
    core.unload();
    expect(core.stems.hasStems).toBe(false);
  });
});
