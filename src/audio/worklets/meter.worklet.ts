/**
 * Multi-input peak/RMS meter + render watchdog. Each input is one stereo
 * signal. Publishes at ~30 Hz: [peakL, peakR, rmsL, rmsR] per input followed
 * by [frame, renderMs, quanta]. SAB (seqlock) when available, else postMessage.
 * No outputs (actively processed as an automatic-pull node).
 */
import { scope, nowMs } from './scope';

const PUBLISH_HZ = 30;

class MeterProcessor extends scope.AudioWorkletProcessor {
  private readonly nIn: number;
  private peak: Float64Array;
  private sq: Float64Array;
  private count = 0;
  private readonly interval = Math.round(scope.sampleRate / PUBLISH_HZ);
  private out: Float64Array;
  private sab: Float64Array | null = null;
  private seq: Int32Array | null = null;
  private renderMs = 0;
  private quanta = 0;
  private alive = true;

  constructor(options?: { numberOfInputs?: number }) {
    super();
    this.nIn = options?.numberOfInputs ?? 1;
    this.peak = new Float64Array(this.nIn * 2);
    this.sq = new Float64Array(this.nIn * 2);
    this.out = new Float64Array(this.nIn * 4 + 3);
    this.port.onmessage = (e: MessageEvent<{ t: string; sab?: SharedArrayBuffer }>) => {
      if (e.data.t === 'state-sab' && e.data.sab) {
        this.sab = new Float64Array(e.data.sab, 8);
        this.seq = new Int32Array(e.data.sab, 0, 2);
      } else if (e.data.t === 'dispose') this.alive = false;
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const t0 = nowMs();
    let n = 128;
    for (let k = 0; k < this.nIn; k++) {
      const inp = inputs[k];
      if (!inp || inp.length === 0) continue;
      const L = inp[0];
      const R = inp.length > 1 ? inp[1] : inp[0];
      n = L.length;
      let pL = this.peak[2 * k];
      let pR = this.peak[2 * k + 1];
      let sL = 0;
      let sR = 0;
      for (let i = 0; i < n; i++) {
        const l = L[i];
        const r = R[i];
        const al = l < 0 ? -l : l;
        const ar = r < 0 ? -r : r;
        if (al > pL) pL = al;
        if (ar > pR) pR = ar;
        sL += l * l;
        sR += r * r;
      }
      this.peak[2 * k] = pL;
      this.peak[2 * k + 1] = pR;
      this.sq[2 * k] += sL;
      this.sq[2 * k + 1] += sR;
    }
    this.count += n;
    this.quanta++;
    if (this.count >= this.interval) this.publish();
    this.renderMs += nowMs() - t0;
    return this.alive;
  }

  private publish(): void {
    const o = this.sab ?? this.out;
    if (this.seq) Atomics.add(this.seq, 0, 1);
    for (let k = 0; k < this.nIn; k++) {
      o[4 * k] = this.peak[2 * k];
      o[4 * k + 1] = this.peak[2 * k + 1];
      o[4 * k + 2] = Math.sqrt(this.sq[2 * k] / this.count);
      o[4 * k + 3] = Math.sqrt(this.sq[2 * k + 1] / this.count);
      this.peak[2 * k] = 0;
      this.peak[2 * k + 1] = 0;
      this.sq[2 * k] = 0;
      this.sq[2 * k + 1] = 0;
    }
    const b = this.nIn * 4;
    o[b] = scope.currentFrame + 128;
    o[b + 1] = this.renderMs;
    o[b + 2] = this.quanta;
    this.count = 0;
    if (this.seq) Atomics.add(this.seq, 0, 1);
    else this.port.postMessage(this.out);
  }
}

scope.registerProcessor('nexus-meter', MeterProcessor);
