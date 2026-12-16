import type { FxDescriptor, FxType } from './types';

/**
 * Contract between dsp/fx (effect algorithms, owned by DSP) and
 * audio/effects (FX units, routing, chaining, owned by Audio).
 *
 * An FxInstance is a self-contained WebAudio sub-graph (native nodes and/or
 * AudioWorkletNodes) with ONE stereo input and ONE stereo output carrying
 * the 100% WET signal. Dry/wet mixing, chaining and routing are done by the
 * FX unit in audio/effects. Instances must never allocate or block on the
 * audio thread after construction.
 */
export interface FxInstance {
  readonly type: FxType;
  readonly input: AudioNode;
  readonly output: AudioNode;
  /** Normalised or unit-valued param per its descriptor. Smooth internally (no zipper noise). */
  setParam(id: string, value: number): void;
  /** Musical timing: seconds per beat of the tempo source, and the beat multiplier (e.g. 0.5, 1, 2). */
  setTiming(secondsPerBeat: number, beats: number): void;
  /** Engage / disengage (e.g. freeze, brake, roll capture). Called with the unit's on/momentary state. */
  setActive(on: boolean): void;
  /** Tail length in seconds (unit keeps the wet path alive this long after off, for echo/reverb spill-over). */
  readonly tailSec: number;
  dispose(): void;
}

export interface FxFactory {
  descriptors(): FxDescriptor[];
  /** Must be called once per AudioContext before create() (loads worklet modules). */
  prepare(ctx: BaseAudioContext): Promise<void>;
  create(ctx: BaseAudioContext, type: FxType): FxInstance;
}
