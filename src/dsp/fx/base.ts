import type { FxType } from '../../core/types';
import type { FxInstance } from '../../core/fx-contract';
import { descriptorOf } from './descriptors';

/** Default smoothing time constant for AudioParam changes (s). */
export const SMOOTH_TAU = 0.02;

/**
 * Shared plumbing for FX instances: one stereo input GainNode, one output
 * GainNode (100 % wet), param storage with clamping to the descriptor range,
 * de-zippered AudioParam updates and node bookkeeping for dispose().
 */
export abstract class BaseFx implements FxInstance {
  readonly input: GainNode;
  readonly output: GainNode;
  protected readonly p: Record<string, number> = {};
  protected spb = 0.5;
  protected beats = 1;
  protected active = false;
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioScheduledSourceNode[] = [];
  private disposed = false;

  constructor(protected readonly ctx: BaseAudioContext, readonly type: FxType) {
    this.input = this.node(ctx.createGain());
    this.output = this.node(ctx.createGain());
    for (const d of descriptorOf(type)?.params ?? []) this.p[d.id] = d.default;
  }

  abstract get tailSec(): number;

  /** Re-apply all derived node settings (called after any change). */
  protected abstract update(): void;

  setParam(id: string, value: number): void {
    const d = descriptorOf(this.type)?.params.find((x) => x.id === id);
    if (!d || !Number.isFinite(value)) return;
    this.p[id] = Math.min(d.max, Math.max(d.min, value));
    if (!this.disposed) this.update();
  }

  setTiming(secondsPerBeat: number, beats: number): void {
    if (secondsPerBeat > 0 && Number.isFinite(secondsPerBeat)) this.spb = secondsPerBeat;
    if (beats > 0 && Number.isFinite(beats)) this.beats = beats;
    if (!this.disposed) this.update();
  }

  setActive(on: boolean): void {
    this.active = on;
    if (!this.disposed) this.update();
  }

  /** Smoothly move an AudioParam to `v`. */
  protected set(param: AudioParam, v: number, tau = SMOOTH_TAU): void {
    param.setTargetAtTime(v, this.ctx.currentTime, tau);
  }

  protected node<T extends AudioNode>(n: T): T {
    this.nodes.push(n);
    return n;
  }

  protected source<T extends AudioScheduledSourceNode>(n: T): T {
    this.sources.push(n);
    this.nodes.push(n);
    n.start();
    return n;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } }
    for (const n of this.nodes) {
      try { n.disconnect(); } catch { /* not connected */ }
      if (typeof AudioWorkletNode !== 'undefined' && n instanceof AudioWorkletNode) n.port.postMessage('dispose');
    }
  }
}
