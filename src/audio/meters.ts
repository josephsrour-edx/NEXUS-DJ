/**
 * Meter worklet wrapper + clip hold, and the dropout watchdog (pure logic,
 * unit-tested).
 */
import type { MeterReading } from '../core/types';
import { sabAvailable } from './deck-link';

export const CLIP_LEVEL = 0.999;
export const CLIP_HOLD_MS = 1500;

export class MeterBank {
  node: AudioWorkletNode | null = null;
  private data: Float64Array;
  private sabView: Float64Array | null = null;
  private seq: Int32Array | null = null;
  private clipUntil: number[];
  /** Called whenever a new block of readings is available (posted or polled). */
  onUpdate: (() => void) | null = null;

  constructor(readonly inputs: number) {
    this.data = new Float64Array(inputs * 4 + 3);
    this.clipUntil = new Array(inputs).fill(0);
  }

  attach(ctx: AudioContext): AudioWorkletNode {
    const node = new AudioWorkletNode(ctx, 'nexus-meter', { numberOfInputs: this.inputs, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
    this.node = node;
    if (sabAvailable()) {
      const sab = new SharedArrayBuffer(8 + 8 * this.data.length);
      this.sabView = new Float64Array(sab, 8);
      this.seq = new Int32Array(sab, 0, 2);
      node.port.postMessage({ t: 'state-sab', sab });
    } else {
      this.sabView = null;
      this.seq = null;
      node.port.onmessage = (e: MessageEvent<Float64Array>) => { this.data.set(e.data); this.onUpdate?.(); };
    }
    return node;
  }

  detach(): void {
    if (!this.node) return;
    try { this.node.port.postMessage({ t: 'dispose' }); } catch { /* */ }
    try { this.node.disconnect(); } catch { /* */ }
    this.node.port.onmessage = null;
    this.node = null;
    this.data.fill(0);
  }

  poll(): void {
    const v = this.sabView;
    const q = this.seq;
    if (!v || !q) return;
    for (let i = 0; i < 4; i++) {
      const a = Atomics.load(q, 0);
      if (a & 1) continue;
      this.data.set(v);
      if (Atomics.load(q, 0) === a) break;
    }
    this.onUpdate?.();
  }

  reading(k: number, now = performance.now()): MeterReading {
    const d = this.data;
    const pL = d[4 * k];
    const pR = d[4 * k + 1];
    if (pL >= CLIP_LEVEL || pR >= CLIP_LEVEL) this.clipUntil[k] = now + CLIP_HOLD_MS;
    return { peakL: pL, peakR: pR, rmsL: d[4 * k + 2], rmsR: d[4 * k + 3], clip: now < this.clipUntil[k] };
  }

  get frame(): number { return this.data[this.inputs * 4]; }
  get renderMs(): number { return this.data[this.inputs * 4 + 1]; }
}

export const EMPTY_READING: MeterReading = { peakL: 0, peakR: 0, rmsL: 0, rmsR: 0, clip: false };

/**
 * Dropout detector: compares audio frames rendered (from a worklet frame
 * counter) with wall-clock time. Message/poll jitter only makes the deficit
 * look temporarily larger, so we take the minimum deficit per window; a real
 * underrun makes the minimum step up permanently by ≥ one render quantum.
 */
export class DropoutDetector {
  dropouts = 0;
  lostFrames = 0;
  private t0 = -1;
  private f0 = 0;
  private winStart = 0;
  private winMin = Infinity;
  private baseline: number | null = null;

  constructor(private sampleRate: number, private windowMs = 1000, private thresholdFrames = 256) {}

  reset(): void { this.t0 = -1; this.baseline = null; this.winMin = Infinity; }

  /** Feed one observation: wall time (ms) and frames rendered so far. Returns dropouts newly detected. */
  observe(wallMs: number, frame: number): number {
    if (this.t0 < 0) { this.t0 = wallMs; this.f0 = frame; this.winStart = wallMs; return 0; }
    const expected = ((wallMs - this.t0) / 1000) * this.sampleRate;
    const deficit = expected - (frame - this.f0);
    if (deficit < this.winMin) this.winMin = deficit;
    if (wallMs - this.winStart < this.windowMs) return 0;
    const m = this.winMin;
    this.winMin = Infinity;
    this.winStart = wallMs;
    if (this.baseline === null) { this.baseline = m; return 0; }
    const step = m - this.baseline;
    if (step > this.thresholdFrames) {
      const n = Math.max(1, Math.round(step / 1024));
      this.dropouts += n;
      this.lostFrames += step;
      this.baseline = m;
      return n;
    }
    this.baseline = m; // follow slow device-vs-system clock drift without counting it
    return 0;
  }
}
