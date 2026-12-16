/**
 * Graph builders: 3-band isolator EQ (Linkwitz-Riley 8th-order crossovers
 * from cascaded Butterworth-4 biquad pairs), bipolar colour filter, insert points.
 *
 * Bands (magnitude-flat sum, phase-aligned):
 *   low  = LP8(f1) · AP4(f2)
 *   mid  = HP8(f1) · LP8(f2)
 *   high = HP8(f1) · HP8(f2)
 * LR8 = (Butterworth-4)²; LP8 + HP8 = AP4 (all-pass), so low+mid+high = AP4(f1)·AP4(f2).
 * 48 dB/oct slopes keep a killed band ≥ 40 dB down one octave from the crossover.
 * WebAudio lowpass/highpass Q is in dB; allpass Q is linear.
 *
 * Transparency: when the EQ is flat (no kills, all knobs centred) and the filter is off,
 * the strip routes through a dry path (bit-exact wire) instead of the all-pass sum, which
 * would otherwise phase-shift low frequencies and smear seams/cue onsets. Entering or
 * leaving the dry path cross-fades over ~12 ms (τ).
 */
import { BW4_Q, colourFilterFreqs, eqGain, eqIsFlat, qToDb, resonanceToQdB, BUTTERWORTH_Q_DB } from './mixmath';

export const XOVER_LOW = 300;
export const XOVER_HIGH = 4000;
const TAU = 0.012; // de-zipper time constant (s)

function biquad(ctx: BaseAudioContext, type: BiquadFilterType, f: number, q: number): BiquadFilterNode {
  return new BiquadFilterNode(ctx, { type, frequency: f, Q: q });
}

/** Chain of nodes from `from`; returns the last node. */
function chain(from: AudioNode, nodes: AudioNode[]): AudioNode {
  let prev = from;
  for (const n of nodes) { prev.connect(n); prev = n; }
  return prev;
}
const bw4 = (ctx: BaseAudioContext, type: 'lowpass' | 'highpass', f: number) => BW4_Q.map((q) => biquad(ctx, type, f, qToDb(q)));
const ap4 = (ctx: BaseAudioContext, f: number) => BW4_Q.map((q) => biquad(ctx, 'allpass', f, q));
/** LR8 = Butterworth-4 twice. */
const lr8 = (ctx: BaseAudioContext, type: 'lowpass' | 'highpass', f: number) => [...bw4(ctx, type, f), ...bw4(ctx, type, f)];

export class IsolatorEq {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly low: GainNode;
  readonly mid: GainNode;
  readonly high: GainNode;
  /** Band-sum path and dry (wire) path; exactly one is at unity in steady state. */
  readonly wet: GainNode;
  readonly dry: GainNode;
  private bypassed: boolean | null = null;

  constructor(private ctx: BaseAudioContext) {
    this.input = new GainNode(ctx);
    this.output = new GainNode(ctx);
    this.low = new GainNode(ctx);
    this.mid = new GainNode(ctx);
    this.high = new GainNode(ctx);
    this.wet = new GainNode(ctx, { gain: 0 });
    this.dry = new GainNode(ctx, { gain: 1 });
    this.input.connect(this.dry).connect(this.output);
    this.wet.connect(this.output);
    chain(this.input, [...lr8(ctx, 'lowpass', XOVER_LOW), ...ap4(ctx, XOVER_HIGH), this.low]).connect(this.wet);
    const h1 = chain(this.input, lr8(ctx, 'highpass', XOVER_LOW));
    chain(h1, [...lr8(ctx, 'lowpass', XOVER_HIGH), this.mid]).connect(this.wet);
    chain(h1, [...lr8(ctx, 'highpass', XOVER_HIGH), this.high]).connect(this.wet);
  }

  set(low: number, mid: number, high: number, kills: { low: boolean; mid: boolean; high: boolean }, instant = false): void {
    const t = this.ctx.currentTime;
    const p = (a: AudioParam, v: number) => { if (instant) { a.cancelScheduledValues(0); a.value = v; } else a.setTargetAtTime(v, t, TAU); };
    p(this.low.gain, eqGain(low, kills.low));
    p(this.mid.gain, eqGain(mid, kills.mid));
    p(this.high.gain, eqGain(high, kills.high));
    const flat = eqIsFlat(low, mid, high, kills);
    if (flat !== this.bypassed || instant) {
      this.bypassed = flat;
      p(this.dry.gain, flat ? 1 : 0);
      p(this.wet.gain, flat ? 0 : 1);
    }
  }
}

/** Bipolar LPF/HPF colour filter with resonance; a dry wire when centred. */
export class ColourFilter {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly lp: BiquadFilterNode;
  private readonly hp: BiquadFilterNode;
  private readonly wet: GainNode;
  private readonly dry: GainNode;
  private bypassed: boolean | null = null;
  constructor(private ctx: BaseAudioContext) {
    const nyq = ctx.sampleRate / 2;
    this.input = new GainNode(ctx);
    this.output = new GainNode(ctx);
    this.lp = biquad(ctx, 'lowpass', Math.min(20000, nyq * 0.95), BUTTERWORTH_Q_DB);
    this.hp = biquad(ctx, 'highpass', 10, BUTTERWORTH_Q_DB);
    this.wet = new GainNode(ctx, { gain: 0 });
    this.dry = new GainNode(ctx, { gain: 1 });
    this.input.connect(this.lp).connect(this.hp).connect(this.wet).connect(this.output);
    this.input.connect(this.dry).connect(this.output);
  }
  set(v: number, resonance: number, instant = false): void {
    const t = this.ctx.currentTime;
    const f = colourFilterFreqs(v, this.ctx.sampleRate / 2);
    const q = resonanceToQdB(resonance);
    this.lp.frequency.setTargetAtTime(f.lp, t, TAU);
    this.hp.frequency.setTargetAtTime(f.hp, t, TAU);
    this.lp.Q.setTargetAtTime(f.active === 'lp' ? q : BUTTERWORTH_Q_DB, t, TAU);
    this.hp.Q.setTargetAtTime(f.active === 'hp' ? q : BUTTERWORTH_Q_DB, t, TAU);
    const off = f.active === 'off';
    if (off !== this.bypassed || instant) {
      this.bypassed = off;
      const p = (a: AudioParam, x: number) => { if (instant) { a.cancelScheduledValues(0); a.value = x; } else a.setTargetAtTime(x, t, TAU); };
      p(this.dry.gain, off ? 1 : 0);
      p(this.wet.gain, off ? 0 : 1);
    }
  }
}

export interface InsertStage { readonly input: AudioNode; readonly output: AudioNode; readonly order: number }

/** Series insert point (FX units plug in here, ordered by `order`). */
export class InsertPoint {
  readonly input: GainNode;
  readonly output: GainNode;
  private stages: InsertStage[] = [];
  constructor(ctx: BaseAudioContext) {
    this.input = new GainNode(ctx);
    this.output = new GainNode(ctx);
    this.input.connect(this.output);
  }
  add(s: InsertStage): void {
    if (this.stages.includes(s)) return;
    this.stages.push(s);
    this.stages.sort((a, b) => a.order - b.order);
    this.rewire();
  }
  remove(s: InsertStage): void {
    const i = this.stages.indexOf(s);
    if (i < 0) return;
    this.stages.splice(i, 1);
    try { s.output.disconnect(); } catch { /* */ }
    this.rewire();
  }
  private rewire(): void {
    try { this.input.disconnect(); } catch { /* */ }
    for (const s of this.stages) { try { s.output.disconnect(); } catch { /* */ } }
    let prev: AudioNode = this.input;
    for (const s of this.stages) { prev.connect(s.input); prev = s.output; }
    prev.connect(this.output);
  }
}
