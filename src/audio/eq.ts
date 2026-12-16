/**
 * Graph builders: 3-band isolator EQ (Linkwitz-Riley 4th-order crossovers
 * from cascaded Butterworth biquads), bipolar colour filter, insert points.
 *
 * Bands (magnitude-flat sum, phase-aligned):
 *   low  = AP(f2) · LP4(f1)
 *   mid  = LP4(f2) · HP4(f1)
 *   high = HP4(f2) · HP4(f1)
 * WebAudio lowpass/highpass Q is in dB → Butterworth = −3.01 dB.
 */
import { BUTTERWORTH_Q_DB, colourFilterFreqs, eqGain, resonanceToQdB } from './mixmath';

export const XOVER_LOW = 250;
export const XOVER_HIGH = 2500;
const TAU = 0.012; // de-zipper time constant (s)

function biquad(ctx: BaseAudioContext, type: BiquadFilterType, f: number, q: number): BiquadFilterNode {
  return new BiquadFilterNode(ctx, { type, frequency: f, Q: q });
}

export class IsolatorEq {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly low: GainNode;
  readonly mid: GainNode;
  readonly high: GainNode;

  constructor(private ctx: BaseAudioContext) {
    const qb = BUTTERWORTH_Q_DB;
    this.input = new GainNode(ctx);
    this.output = new GainNode(ctx);
    this.low = new GainNode(ctx);
    this.mid = new GainNode(ctx);
    this.high = new GainNode(ctx);
    // low: LP4(f1) → AP(f2)
    const lp1a = biquad(ctx, 'lowpass', XOVER_LOW, qb);
    const lp1b = biquad(ctx, 'lowpass', XOVER_LOW, qb);
    const ap2 = biquad(ctx, 'allpass', XOVER_HIGH, Math.SQRT1_2);
    this.input.connect(lp1a).connect(lp1b).connect(ap2).connect(this.low).connect(this.output);
    // HP4(f1) then split at f2
    const hp1a = biquad(ctx, 'highpass', XOVER_LOW, qb);
    const hp1b = biquad(ctx, 'highpass', XOVER_LOW, qb);
    this.input.connect(hp1a).connect(hp1b);
    const lp2a = biquad(ctx, 'lowpass', XOVER_HIGH, qb);
    const lp2b = biquad(ctx, 'lowpass', XOVER_HIGH, qb);
    hp1b.connect(lp2a).connect(lp2b).connect(this.mid).connect(this.output);
    const hp2a = biquad(ctx, 'highpass', XOVER_HIGH, qb);
    const hp2b = biquad(ctx, 'highpass', XOVER_HIGH, qb);
    hp1b.connect(hp2a).connect(hp2b).connect(this.high).connect(this.output);
  }

  set(low: number, mid: number, high: number, kills: { low: boolean; mid: boolean; high: boolean }): void {
    const t = this.ctx.currentTime;
    this.low.gain.setTargetAtTime(eqGain(low, kills.low), t, TAU);
    this.mid.gain.setTargetAtTime(eqGain(mid, kills.mid), t, TAU);
    this.high.gain.setTargetAtTime(eqGain(high, kills.high), t, TAU);
  }
}

/** Bipolar LPF/HPF colour filter with resonance. */
export class ColourFilter {
  readonly input: BiquadFilterNode;
  readonly output: BiquadFilterNode;
  constructor(private ctx: BaseAudioContext) {
    const nyq = ctx.sampleRate / 2;
    this.input = biquad(ctx, 'lowpass', Math.min(20000, nyq * 0.95), BUTTERWORTH_Q_DB);
    this.output = biquad(ctx, 'highpass', 10, BUTTERWORTH_Q_DB);
    this.input.connect(this.output);
  }
  set(v: number, resonance: number): void {
    const t = this.ctx.currentTime;
    const f = colourFilterFreqs(v, this.ctx.sampleRate / 2);
    const q = resonanceToQdB(resonance);
    this.input.frequency.setTargetAtTime(f.lp, t, TAU);
    this.output.frequency.setTargetAtTime(f.hp, t, TAU);
    this.input.Q.setTargetAtTime(f.active === 'lp' ? q : BUTTERWORTH_Q_DB, t, TAU);
    this.output.Q.setTargetAtTime(f.active === 'hp' ? q : BUTTERWORTH_Q_DB, t, TAU);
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
