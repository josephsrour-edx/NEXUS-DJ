/**
 * AudioWorklet processors for beat FX (roll, trans, brake, bitcrush, spiral).
 * Loaded once per AudioContext by fxFactory.prepare(). All buffers are
 * allocated in constructors; process() does not allocate, await, lock or log.
 * Parameters are k-rate AudioParams (set from the main thread with
 * setValueAtTime); per-sample smoothing happens inside the cores.
 */
import { BrakeCore, CrushCore, GateCore, RollCore, SpiralCore } from './cores';

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
type Params = Record<string, Float32Array>;

interface Core { process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void }

const MAX_BLOCK = 4096;

abstract class FxProcessor<C extends Core> extends AudioWorkletProcessor {
  protected readonly core: C;
  private readonly zero = new Float32Array(MAX_BLOCK);
  private readonly scratch = new Float32Array(MAX_BLOCK);
  private alive = true;

  constructor(core: C) {
    super();
    this.core = core;
    this.port.onmessage = (e: MessageEvent) => { if (e.data === 'dispose') this.alive = false; };
  }

  protected abstract apply(p: Params): void;

  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Params): boolean {
    const out = outputs[0];
    if (!out || out.length === 0) return this.alive;
    const n = out[0].length;
    const inp = inputs[0];
    const inL = inp && inp.length > 0 ? inp[0] : this.zero;
    const inR = inp && inp.length > 1 ? inp[1] : inL;
    this.apply(parameters);
    const outR = out.length > 1 ? out[1] : this.scratch;
    this.core.process(inL, inR, out[0], outR, n);
    return this.alive;
  }
}

const k = (name: string, defaultValue: number, minValue: number, maxValue: number) =>
  ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' as const });

class RollProcessor extends FxProcessor<RollCore> {
  static get parameterDescriptors() { return [k('active', 0, 0, 1), k('time', 0.5, 0.001, 16), k('decay', 0, 0, 1)]; }
  constructor() { super(new RollCore(sampleRate, 16)); }
  protected apply(p: Params) { this.core.active = p.active[0] >= 0.5; this.core.loopSec = p.time[0]; this.core.decay = p.decay[0]; }
}

class GateProcessor extends FxProcessor<GateCore> {
  static get parameterDescriptors() { return [k('active', 0, 0, 1), k('time', 0.25, 0.005, 32), k('duty', 0.5, 0, 1), k('smooth', 2, 0.2, 20)]; }
  constructor() { super(new GateCore(sampleRate)); }
  protected apply(p: Params) { this.core.active = p.active[0] >= 0.5; this.core.periodSec = p.time[0]; this.core.duty = p.duty[0]; this.core.smoothMs = p.smooth[0]; }
}

class BrakeProcessor extends FxProcessor<BrakeCore> {
  static get parameterDescriptors() { return [k('active', 0, 0, 1), k('time', 1, 0.02, 8), k('curve', 0.5, 0, 1)]; }
  constructor() { super(new BrakeCore(sampleRate, 8)); }
  protected apply(p: Params) { this.core.active = p.active[0] >= 0.5; this.core.stopSec = p.time[0]; this.core.curve = p.curve[0]; }
}

class CrushProcessor extends FxProcessor<CrushCore> {
  static get parameterDescriptors() { return [k('bits', 8, 1, 16), k('factor', 4, 1, 64)]; }
  constructor() { super(new CrushCore(sampleRate)); }
  protected apply(p: Params) { this.core.bits = p.bits[0]; this.core.factor = p.factor[0]; }
}

class SpiralProcessor extends FxProcessor<SpiralCore> {
  static get parameterDescriptors() { return [k('time', 0.375, 0.001, 8), k('feedback', 0.6, 0, 0.98), k('semitones', 2, -12, 12)]; }
  constructor() { super(new SpiralCore(sampleRate, 8)); }
  protected apply(p: Params) { this.core.delaySec = p.time[0]; this.core.feedback = p.feedback[0]; this.core.semitones = p.semitones[0]; }
}

registerProcessor('nexus-fx-roll', RollProcessor);
registerProcessor('nexus-fx-gate', GateProcessor);
registerProcessor('nexus-fx-brake', BrakeProcessor);
registerProcessor('nexus-fx-crush', CrushProcessor);
registerProcessor('nexus-fx-spiral', SpiralProcessor);
