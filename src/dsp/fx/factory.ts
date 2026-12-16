import type { FxDescriptor, FxType } from '../../core/types';
import type { FxFactory, FxInstance } from '../../core/fx-contract';
import { BaseFx } from './base';
import { FX_DESCRIPTORS, beatTime } from './descriptors';
import { ChorusFx, DelayFx, DistortionFx, EchoFx, FilterFx, FlangerFx, NoiseFx, PhaserFx, PingPongFx, ReverbFx } from './native';
import fxWorkletUrl from './fx.worklet.ts?worker&url';

type WorkletKind = 'roll' | 'trans' | 'brake' | 'bitcrush' | 'spiral';
const PROCESSOR: Record<WorkletKind, string> = {
  roll: 'nexus-fx-roll', trans: 'nexus-fx-gate', brake: 'nexus-fx-brake', bitcrush: 'nexus-fx-crush', spiral: 'nexus-fx-spiral',
};

/** FX running in an AudioWorklet (see fx.worklet.ts / cores.ts). */
export class WorkletFx extends BaseFx {
  private readonly wn: AudioWorkletNode;

  constructor(ctx: BaseAudioContext, type: WorkletKind) {
    super(ctx, type);
    this.wn = this.node(new AudioWorkletNode(ctx, PROCESSOR[type], {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
    }));
    this.input.connect(this.wn).connect(this.output);
    this.update();
  }

  private param(name: string): AudioParam | undefined {
    return (this.wn.parameters as unknown as Map<string, AudioParam>).get(name);
  }

  private put(name: string, v: number): void {
    const p = this.param(name);
    if (p) p.setValueAtTime(v, this.ctx.currentTime); // cores smooth internally
  }

  get tailSec(): number {
    if (this.type === 'spiral') {
      const fb = Math.min(0.95, this.p.feedback);
      const t = beatTime(this.spb, this.beats);
      return fb <= 0.001 ? t : Math.min(30, t * (1 + Math.log(0.001) / Math.log(fb)));
    }
    return 0.01;
  }

  protected update(): void {
    switch (this.type as WorkletKind) {
      case 'roll':
        this.put('time', beatTime(this.spb, this.beats, 0.001, 16));
        this.put('decay', this.p.decay);
        this.put('active', this.active ? 1 : 0);
        break;
      case 'trans':
        this.put('time', beatTime(this.spb, this.beats, 0.005, 32));
        this.put('duty', this.p.duty);
        this.put('smooth', this.p.smooth);
        this.put('active', this.active ? 1 : 0);
        break;
      case 'brake':
        this.put('time', beatTime(this.spb, this.beats, 0.02, 8));
        this.put('curve', this.p.curve);
        this.put('active', this.active ? 1 : 0);
        break;
      case 'bitcrush':
        this.put('bits', this.p.bits);
        this.put('factor', this.p.downsample);
        break;
      case 'spiral':
        this.put('time', beatTime(this.spb, this.beats));
        this.put('feedback', this.p.feedback);
        this.put('semitones', this.p.pitch);
        break;
    }
  }
}

class NexusFxFactory implements FxFactory {
  private readonly ready = new WeakMap<BaseAudioContext, Promise<void>>();
  private readonly loaded = new WeakSet<BaseAudioContext>();

  descriptors(): FxDescriptor[] {
    return FX_DESCRIPTORS.map((d) => ({ ...d, params: d.params.map((p) => ({ ...p })) }));
  }

  prepare(ctx: BaseAudioContext): Promise<void> {
    let p = this.ready.get(ctx);
    if (!p) {
      p = ctx.audioWorklet.addModule(fxWorkletUrl).then(() => { this.loaded.add(ctx); });
      p.catch(() => this.ready.delete(ctx));
      this.ready.set(ctx, p);
    }
    return p;
  }

  create(ctx: BaseAudioContext, type: FxType): FxInstance {
    switch (type) {
      case 'echo': case 'echoFreeze': return new EchoFx(ctx, type);
      case 'delay': return new DelayFx(ctx);
      case 'pingpong': return new PingPongFx(ctx);
      case 'reverb': return new ReverbFx(ctx);
      case 'flanger': return new FlangerFx(ctx);
      case 'phaser': return new PhaserFx(ctx);
      case 'chorus': return new ChorusFx(ctx);
      case 'hpf': case 'lpf': return new FilterFx(ctx, type);
      case 'distortion': return new DistortionFx(ctx);
      case 'noise': return new NoiseFx(ctx);
      case 'roll': case 'trans': case 'brake': case 'bitcrush': case 'spiral':
        if (!this.loaded.has(ctx)) throw new Error(`fxFactory.prepare(ctx) must resolve before creating '${type}'`);
        return new WorkletFx(ctx, type);
      case 'none':
      default:
        throw new Error(`No effect implementation for FxType '${type}'`);
    }
  }
}

/** The FxFactory implementation (src/core/fx-contract.ts). */
export const fxFactory: FxFactory = new NexusFxFactory();
