/**
 * Main-thread side of the capture worklet. Delivers stereo blocks to a sink.
 * SAB mode: polls a lock-free ring (power-of-two capacity, ~6 s) every 16 ms.
 * Fallback: receives transferred blocks and returns them to the worklet pool.
 */
import { sabAvailable } from './deck-link';

export type BlockSink = (L: Float32Array, R: Float32Array, frames: number) => void;

const RING_FRAMES = 1 << 18; // power of two so the wrapping Int32 counter stays consistent
const POLL_MS = 16;

export class CaptureTap {
  node: AudioWorkletNode | null = null;
  private sink: BlockSink | null = null;
  private source: AudioNode | null = null;
  dropped = 0;
  private disarmWaiter: (() => void) | null = null;
  private ring: Float32Array | null = null;
  private ctr: Int32Array | null = null;
  private readPos = 0;
  private outL = new Float32Array(0);
  private outR = new Float32Array(0);
  private timer: ReturnType<typeof setInterval> | null = null;

  attach(ctx: AudioContext, source: AudioNode): void {
    this.detach();
    const node = new AudioWorkletNode(ctx, 'nexus-capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
    node.port.onmessage = (e: MessageEvent<{ t: string; L?: Float32Array; R?: Float32Array; frames?: number; dropped?: number }>) => {
      const m = e.data;
      if (m.t === 'block' && m.L && m.R) {
        this.dropped = m.dropped ?? this.dropped;
        try { this.sink?.(m.L, m.R, m.frames ?? m.L.length); } finally {
          node.port.postMessage({ t: 'return', L: m.L, R: m.R }, [m.L.buffer as ArrayBuffer, m.R.buffer as ArrayBuffer]);
        }
      } else if (m.t === 'disarmed') {
        this.dropped = m.dropped ?? this.dropped;
        this.poll();
        const w = this.disarmWaiter;
        this.disarmWaiter = null;
        w?.();
      }
    };
    if (sabAvailable()) {
      const sab = new SharedArrayBuffer(8 + RING_FRAMES * 2 * 4);
      this.ctr = new Int32Array(sab, 0, 2);
      this.ring = new Float32Array(sab, 8);
      node.port.postMessage({ t: 'ring', sab });
    } else {
      this.ctr = null;
      this.ring = null;
    }
    source.connect(node);
    this.node = node;
    this.source = source;
    if (this.sink) this.arm();
  }

  detach(): void {
    this.stopTimer();
    if (!this.node) return;
    this.poll();
    try { this.source?.disconnect(this.node); } catch { /* */ }
    try { this.node.port.postMessage({ t: 'dispose' }); } catch { /* */ }
    this.node.port.onmessage = null;
    this.node = null;
    this.source = null;
    const w = this.disarmWaiter;
    this.disarmWaiter = null;
    w?.();
  }

  get armed(): boolean { return this.sink !== null; }

  private arm(): void {
    if (this.ctr) {
      this.readPos = Atomics.load(this.ctr, 0);
      this.stopTimer();
      this.timer = setInterval(() => this.poll(), POLL_MS);
    }
    this.node?.port.postMessage({ t: 'arm' });
  }
  private stopTimer(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  start(sink: BlockSink): void {
    this.sink = sink;
    if (this.node) this.arm();
  }

  /** Drain the SAB ring into the sink. */
  poll(): void {
    const ctr = this.ctr;
    const ring = this.ring;
    const sink = this.sink;
    if (!ctr || !ring || !sink) return;
    const w = Atomics.load(ctr, 0);
    let avail = (w - this.readPos) | 0;
    if (avail <= 0) return;
    if (avail > RING_FRAMES) { this.dropped += avail - RING_FRAMES; this.readPos = (w - RING_FRAMES) | 0; avail = RING_FRAMES; }
    if (this.outL.length < avail) { this.outL = new Float32Array(avail); this.outR = new Float32Array(avail); }
    let p = this.readPos & (RING_FRAMES - 1);
    for (let i = 0; i < avail; i++) {
      this.outL[i] = ring[2 * p];
      this.outR[i] = ring[2 * p + 1];
      p = (p + 1) & (RING_FRAMES - 1);
    }
    this.readPos = w;
    sink(this.outL, this.outR, avail);
  }

  /** Stop capturing; resolves after the final frames were delivered. */
  stop(): Promise<void> {
    const node = this.node;
    if (!node || !this.sink) { this.sink = null; this.stopTimer(); return Promise.resolve(); }
    return new Promise<void>((resolve) => {
      const done = () => { this.stopTimer(); this.sink = null; resolve(); };
      const timer = setTimeout(() => { this.disarmWaiter = null; this.poll(); done(); }, 1000);
      this.disarmWaiter = () => { clearTimeout(timer); done(); };
      node.port.postMessage({ t: 'disarm' });
    });
  }
}
