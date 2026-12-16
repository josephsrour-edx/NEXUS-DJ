/**
 * Stereo capture tap (recorder / sampler recording).
 *
 * SAB mode (cross-origin isolated): lock-free single-producer ring buffer —
 * process() writes interleaved frames and publishes the total-frames counter
 * with Atomics.store; the main thread polls. Zero allocation, no messages.
 *
 * Fallback: a pool of pre-allocated blocks; a full block is transferred to the
 * main thread and handed back ('return'). The only per-block allocation is the
 * postMessage envelope (~6 Hz), which is unavoidable without SharedArrayBuffer.
 */
import { scope } from './scope';

const BLOCK = 8192;
const POOL = 12;

interface Block { L: Float32Array; R: Float32Array }

class CaptureProcessor extends scope.AudioWorkletProcessor {
  private free: Block[] = [];
  private cur: Block | null = null;
  private fill = 0;
  private armed = false;
  private dropped = 0;
  private alive = true;
  private ring: Float32Array | null = null;
  private ctr: Int32Array | null = null;
  private cap = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<{ t: string; L?: Float32Array; R?: Float32Array; sab?: SharedArrayBuffer }>) => {
      const m = e.data;
      if (m.t === 'ring' && m.sab) {
        this.ctr = new Int32Array(m.sab, 0, 2);
        this.ring = new Float32Array(m.sab, 8);
        this.cap = this.ring.length >> 1;
      } else if (m.t === 'arm') {
        if (!this.ring && this.free.length === 0 && !this.cur) {
          for (let i = 0; i < POOL; i++) this.free.push({ L: new Float32Array(BLOCK), R: new Float32Array(BLOCK) });
        }
        this.armed = true;
      } else if (m.t === 'disarm') {
        this.flush();
        this.armed = false;
        this.port.postMessage({ t: 'disarmed', dropped: this.dropped });
      } else if (m.t === 'return' && m.L && m.R && m.L.length === BLOCK) this.free.push({ L: m.L, R: m.R });
      else if (m.t === 'dispose') this.alive = false;
    };
  }

  private flush(): void {
    if (this.cur && this.fill > 0) {
      const c = this.cur;
      this.port.postMessage({ t: 'block', L: c.L, R: c.R, frames: this.fill, dropped: this.dropped }, [c.L.buffer as ArrayBuffer, c.R.buffer as ArrayBuffer]);
    }
    this.cur = null;
    this.fill = 0;
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.armed) return this.alive;
    const inp = inputs[0];
    const has = !!(inp && inp.length);
    const L = has ? inp[0] : null;
    const R = has ? (inp.length > 1 ? inp[1] : inp[0]) : null;
    const n = L ? L.length : 128;
    if (this.ring && this.ctr) {
      const ring = this.ring;
      const cap = this.cap;
      const w = Atomics.load(this.ctr, 0);
      let pos = ((w % cap) + cap) % cap;
      for (let i = 0; i < n; i++) {
        ring[2 * pos] = L ? L[i] : 0;
        ring[2 * pos + 1] = R ? R[i] : 0;
        pos++;
        if (pos === cap) pos = 0;
      }
      Atomics.store(this.ctr, 0, (w + n) | 0);
      return this.alive;
    }
    let off = 0;
    while (off < n) {
      if (!this.cur) {
        this.cur = this.free.pop() ?? null;
        this.fill = 0;
        if (!this.cur) { this.dropped += n - off; return this.alive; }
      }
      const take = Math.min(n - off, BLOCK - this.fill);
      const c = this.cur;
      for (let i = 0; i < take; i++) {
        c.L[this.fill + i] = L ? L[off + i] : 0;
        c.R[this.fill + i] = R ? R[off + i] : 0;
      }
      this.fill += take;
      off += take;
      if (this.fill === BLOCK) this.flush();
    }
    return this.alive;
  }
}

scope.registerProcessor('nexus-capture', CaptureProcessor);
