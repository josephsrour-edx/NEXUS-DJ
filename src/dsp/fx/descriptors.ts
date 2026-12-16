import type { FxDescriptor, FxParamDescriptor, FxType } from '../../core/types';

const p = (id: string, label: string, min: number, max: number, def: number, unit?: string): FxParamDescriptor =>
  (unit ? { id, label, min, max, default: def, unit } : { id, label, min, max, default: def });

/**
 * Descriptors for every FxType except 'none'. Time-based effects with
 * beatSynced = true take their time from setTiming(secondsPerBeat, beats).
 */
export const FX_DESCRIPTORS: FxDescriptor[] = [
  { type: 'echo', label: 'Echo', beatSynced: true, params: [p('feedback', 'Feedback', 0, 1, 0.5), p('tone', 'Tone', 0, 1, 0.6)] },
  { type: 'delay', label: 'Delay', beatSynced: true, params: [p('feedback', 'Feedback', 0, 0.95, 0.4), p('spread', 'Spread', 0, 1, 0.25)] },
  { type: 'pingpong', label: 'Ping Pong', beatSynced: true, params: [p('feedback', 'Feedback', 0, 0.95, 0.45), p('width', 'Width', 0, 1, 1)] },
  { type: 'reverb', label: 'Reverb', beatSynced: false, params: [p('size', 'Size', 0, 1, 0.5), p('damping', 'Damping', 0, 1, 0.4), p('predelay', 'Pre-delay', 0, 100, 10, 'ms')] },
  { type: 'flanger', label: 'Flanger', beatSynced: true, params: [p('depth', 'Depth', 0, 1, 0.7), p('feedback', 'Feedback', -0.95, 0.95, 0.8)] },
  { type: 'phaser', label: 'Phaser', beatSynced: true, params: [p('depth', 'Depth', 0, 1, 0.7), p('feedback', 'Feedback', 0, 0.9, 0.5)] },
  { type: 'chorus', label: 'Chorus', beatSynced: false, params: [p('depth', 'Depth', 0, 1, 0.5), p('rate', 'Rate', 0.05, 5, 0.8, 'Hz')] },
  { type: 'hpf', label: 'High-pass', beatSynced: false, params: [p('cutoff', 'Cutoff', 0, 1, 0.3), p('resonance', 'Resonance', 0, 1, 0.2)] },
  { type: 'lpf', label: 'Low-pass', beatSynced: false, params: [p('cutoff', 'Cutoff', 0, 1, 0.6), p('resonance', 'Resonance', 0, 1, 0.2)] },
  { type: 'distortion', label: 'Distortion', beatSynced: false, params: [p('drive', 'Drive', 0, 1, 0.5), p('tone', 'Tone', 0, 1, 0.6)] },
  { type: 'bitcrush', label: 'Bitcrusher', beatSynced: false, params: [p('bits', 'Bits', 1, 16, 8), p('downsample', 'Downsample', 1, 32, 4, 'x')] },
  { type: 'noise', label: 'Noise', beatSynced: false, params: [p('level', 'Level', 0, 1, 0.5), p('color', 'Colour', -1, 1, 0)] },
  { type: 'roll', label: 'Roll', beatSynced: true, params: [p('decay', 'Decay', 0, 1, 0)] },
  { type: 'trans', label: 'Trans', beatSynced: true, params: [p('duty', 'Duty', 0.05, 0.95, 0.5), p('smooth', 'Smooth', 0.2, 20, 2, 'ms')] },
  { type: 'brake', label: 'Brake', beatSynced: true, params: [p('curve', 'Curve', 0, 1, 0.5)] },
  { type: 'echoFreeze', label: 'Echo Freeze', beatSynced: true, params: [p('feedback', 'Feedback', 0, 1, 0.6), p('tone', 'Tone', 0, 1, 0.7)] },
  { type: 'spiral', label: 'Spiral', beatSynced: true, params: [p('feedback', 'Feedback', 0, 0.95, 0.6), p('pitch', 'Pitch', -12, 12, 2, 'st')] },
];

export function descriptorOf(type: FxType): FxDescriptor | undefined {
  return FX_DESCRIPTORS.find((d) => d.type === type);
}

/** Normalised 0..1 → 20 Hz..20 kHz (exponential). */
export function cutoffHz(v: number): number {
  const c = Math.min(1, Math.max(0, v));
  return 20 * Math.pow(1000, c);
}

/** Effect time from tempo: seconds per beat × beats, clamped to [min, max]. */
export function beatTime(secondsPerBeat: number, beats: number, min = 0.001, max = 8): number {
  const t = secondsPerBeat * beats;
  if (!(t > 0)) return 0.5;
  return Math.min(max, Math.max(min, t));
}
