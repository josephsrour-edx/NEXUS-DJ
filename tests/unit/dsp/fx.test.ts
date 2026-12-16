import { beforeAll, describe, expect, it } from 'vitest';
import type { FxType } from '../../../src/core/types';
import { BrakeCore, CrushCore, GateCore, PitchShifter, RollCore, SpiralCore } from '../../../src/dsp/fx/cores';
import { FX_DESCRIPTORS } from '../../../src/dsp/fx/descriptors';
import { generateImpulse } from '../../../src/dsp/fx/impulse';
import { FakeWorkletNode, makeFakeContext } from './fx-fake-context';

const ALL: FxType[] = ['echo', 'delay', 'pingpong', 'reverb', 'flanger', 'phaser', 'chorus', 'hpf', 'lpf', 'distortion', 'bitcrush', 'noise', 'roll', 'trans', 'brake', 'echoFreeze', 'spiral'];

function run(core: { process(a: Float32Array, b: Float32Array, c: Float32Array, d: Float32Array, n: number): void }, input: Float32Array, block = 128) {
  const out = new Float32Array(input.length);
  const outR = new Float32Array(block);
  for (let i = 0; i < input.length; i += block) {
    const n = Math.min(block, input.length - i);
    const inp = input.subarray(i, i + n);
    core.process(inp, inp, out.subarray(i, i + n), outR, n);
  }
  return out;
}
const sineArr = (f: number, n: number, sr: number) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * f * i) / sr));
function zeroCrossRate(x: Float32Array, sr: number) {
  let z = 0;
  for (let i = 1; i < x.length; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) z++;
  return (z / 2) / (x.length / sr);
}

describe('FX descriptors', () => {
  it('cover every FxType except none, with sane param ranges', () => {
    expect(FX_DESCRIPTORS.map((d) => d.type).sort()).toEqual([...ALL].sort());
    for (const d of FX_DESCRIPTORS) for (const p of d.params) {
      expect(p.min).toBeLessThan(p.max);
      expect(p.default).toBeGreaterThanOrEqual(p.min);
      expect(p.default).toBeLessThanOrEqual(p.max);
    }
  });
});

describe('fxFactory with a fake AudioContext', () => {
  let fxFactory: typeof import('../../../src/dsp/fx/factory').fxFactory;
  beforeAll(async () => {
    (globalThis as Record<string, unknown>).AudioWorkletNode = FakeWorkletNode;
    fxFactory = (await import('../../../src/dsp/fx/factory')).fxFactory;
  });

  it('default echo-type tails decay to -60 dB within ~5 s at 1 beat / 120 BPM (pingpong feedback is per bounce)', async () => {
    const { ctx } = makeFakeContext();
    await fxFactory.prepare(ctx);
    for (const type of ['echo', 'delay', 'pingpong'] as FxType[]) {
      const fx = fxFactory.create(ctx, type);
      fx.setTiming(0.5, 1);
      expect(fx.tailSec, type).toBeGreaterThan(1);
      expect(fx.tailSec, type).toBeLessThan(5.6);
      fx.dispose();
    }
  });

  it('refuses worklet FX before prepare(), then builds every type', async () => {
    const { ctx, params } = makeFakeContext();
    expect(() => fxFactory.create(ctx, 'roll')).toThrow(/prepare/);
    await fxFactory.prepare(ctx);
    expect((ctx as unknown as { audioWorklet: { modules: string[] } }).audioWorklet.modules).toHaveLength(1);
    expect(() => fxFactory.create(ctx, 'none')).toThrow();
    for (const type of ALL) {
      const fx = fxFactory.create(ctx, type);
      expect(fx.type).toBe(type);
      const before = params.length;
      const d = fxFactory.descriptors().find((x) => x.type === type)!;
      for (const p of d.params) { fx.setParam(p.id, p.max); fx.setParam(p.id, p.min); fx.setParam(p.id, p.max * 10); }
      fx.setTiming(60 / 128, 0.5);
      fx.setActive(true);
      fx.setActive(false);
      expect(params.length).toBe(before); // no new nodes on param changes
      expect(Number.isFinite(fx.tailSec) && fx.tailSec >= 0).toBe(true);
      fx.dispose();
    }
    // native params are de-zippered (setTargetAtTime), never assigned abruptly after construction
    expect(params.some((p) => p.calls.some((c) => c.kind === 'target'))).toBe(true);
  });

  it('echoFreeze closes the input and sets feedback to 1 while active', async () => {
    const { ctx, params } = makeFakeContext();
    const fx = fxFactory.create(ctx, 'echoFreeze');
    fx.setActive(true);
    const last = params.map((p) => p.calls.at(-1)?.v);
    expect(last).toContain(0); // input gain
    expect(last).toContain(1); // feedback gain
  });
});

describe('FX cores (worklet DSP)', () => {
  const sr = 8000;

  it('roll repeats the captured slice', () => {
    const r = new RollCore(sr, 2);
    r.loopSec = 0.05; // 400 samples
    r.active = true;
    const x = sineArr(123, 4000, sr).map((v, i) => v * (1 + i / 4000));
    const y = run(r, x);
    // first pass is live
    expect(y[100]).toBeCloseTo(x[100], 3);
    // later passes repeat the first slice (away from the 4 ms seam fades)
    for (const i of [500, 1000, 2350, 3900]) expect(y[i]).toBeCloseTo(x[i % 400], 3);
  });

  it('roll is transparent when inactive', () => {
    const r = new RollCore(sr, 1);
    const x = sineArr(300, 1000, sr);
    expect(Array.from(run(r, x))).toEqual(Array.from(x));
  });

  it('trans gates with the beat period and duty', () => {
    const g = new GateCore(sr);
    g.periodSec = 0.1; g.duty = 0.5; g.smoothMs = 0.5; g.active = true;
    const y = run(g, new Float32Array(1600).fill(1));
    expect(y[200]).toBeGreaterThan(0.99); // first half of period 1
    expect(y[600]).toBeLessThan(0.01); // second half
    expect(y[1000]).toBeGreaterThan(0.99); // next period
  });

  it('brake slows playback to a stop', () => {
    const b = new BrakeCore(sr, 2);
    b.stopSec = 0.5; b.curve = 0; b.active = true;
    const y = run(b, sineArr(400, 6000, sr));
    const f1 = zeroCrossRate(y.subarray(0, 800), sr);
    const f2 = zeroCrossRate(y.subarray(1600, 3200), sr);
    expect(f1).toBeGreaterThan(300);
    expect(f2).toBeLessThan(f1 * 0.7);
    expect(Math.max(...Array.from(y.subarray(4400)).map(Math.abs))).toBeLessThan(1e-3);
  });

  it('bitcrush quantises and holds samples', () => {
    const c = new CrushCore(sr);
    c.bits = 2; c.factor = 4;
    // let the smoothers settle
    run(c, new Float32Array(2000));
    const y = run(c, sineArr(50, 800, sr));
    for (const v of y) expect(Math.abs(v * 2 - Math.round(v * 2))).toBeLessThan(1e-6);
    let holds = 0;
    for (let i = 1; i < y.length; i++) if (y[i] === y[i - 1]) holds++;
    expect(holds / y.length).toBeGreaterThan(0.7);
  });

  it('pitch shifter raises an octave at ratio 2', () => {
    const ps = new PitchShifter(sr, 0.05);
    ps.ratio = 2;
    const x = sineArr(200, 8000, sr);
    const y = Float32Array.from(x, (v) => ps.tick(v));
    expect(zeroCrossRate(y.subarray(2000), sr)).toBeGreaterThan(350);
    expect(zeroCrossRate(y.subarray(2000), sr)).toBeLessThan(450);
  });

  it('spiral echoes at the delay time and stays bounded', () => {
    const s = new SpiralCore(sr, 2);
    s.delaySec = 0.1; s.feedback = 0.9; s.semitones = 3;
    const x = new Float32Array(16000);
    x.set(sineArr(300, 200, sr));
    const y = run(s, x);
    const energy = (a: number, b: number) => y.subarray(a, b).reduce((acc, v) => acc + v * v, 0);
    expect(energy(800, 1000)).toBeGreaterThan(1); // first echo at 0.1 s
    expect(energy(400, 780)).toBeLessThan(1e-3);
    expect(Math.max(...Array.from(y).map(Math.abs))).toBeLessThanOrEqual(1);
  });
});

describe('reverb impulse', () => {
  it('decays ~60 dB over the requested time and is decorrelated L/R', () => {
    const sr = 16000;
    const [L, R] = generateImpulse(sr, 1, 0.3, 1);
    const rms = (a: Float32Array, s: number, e: number) => Math.sqrt(a.subarray(s, e).reduce((x, v) => x + v * v, 0) / (e - s));
    const early = rms(L, 800, 1600), late = rms(L, 14400, 15200);
    const dropDb = 20 * Math.log10(early / late);
    expect(dropDb).toBeGreaterThan(40);
    let c = 0, a = 0, b = 0;
    for (let i = 0; i < L.length; i++) { c += L[i] * R[i]; a += L[i] * L[i]; b += R[i] * R[i]; }
    expect(Math.abs(c / Math.sqrt(a * b))).toBeLessThan(0.2);
  });
});
