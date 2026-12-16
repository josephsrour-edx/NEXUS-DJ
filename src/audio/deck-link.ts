/**
 * Main-thread side of one deck worklet: owns the AudioWorkletNode, the PCM
 * buffers (shared or transferred), and reads the published transport state
 * (SharedArrayBuffer seqlock, or posted snapshots).
 */
import type { PcmData, StemPcm } from '../core/types';
import { S, type DeckCommand, type DeckReply } from './dsp/protocol';

export interface OwnedPcm { L: Float32Array; R: Float32Array; length: number; sampleRate: number; shared: boolean }

export const sabAvailable = (): boolean =>
  typeof SharedArrayBuffer !== 'undefined' && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;

/** Take ownership of decoded PCM: copy into SharedArrayBuffers when possible (survives context rebuilds), else keep for transfer. */
export function adoptPcm(pcm: PcmData): OwnedPcm {
  const ch = pcm.channels;
  if (!ch.length) throw new Error('PCM has no channels');
  for (const c of ch) if (c.length < pcm.length) throw new Error('PCM buffers are detached or too short (was the PcmData already transferred elsewhere?)');
  const src0 = ch[0];
  const src1 = ch.length > 1 ? ch[1] : ch[0];
  if (sabAvailable()) {
    const isShared = (a: Float32Array) => a.buffer instanceof SharedArrayBuffer;
    const share = (a: Float32Array) => {
      if (isShared(a)) return a;
      const s = new Float32Array(new SharedArrayBuffer(pcm.length * 4));
      s.set(a.subarray(0, pcm.length));
      return s;
    };
    const L = share(src0);
    const R = src1 === src0 ? L : share(src1);
    return { L, R, length: pcm.length, sampleRate: pcm.sampleRate, shared: true };
  }
  return { L: src0, R: src1, length: pcm.length, sampleRate: pcm.sampleRate, shared: false };
}

/**
 * Keep stems in SharedArrayBuffers when cross-origin isolated (zero-copy to the worklet and they
 * survive audio-context rebuilds). Otherwise they are posted as copies so the main thread keeps
 * its own for re-sends.
 */
export function adoptStems(st: StemPcm): StemPcm {
  if (!sabAvailable()) return st;
  const share = (a: Int16Array) => {
    if (a.buffer instanceof SharedArrayBuffer) return a;
    const s = new Int16Array(new SharedArrayBuffer(a.length * 2));
    s.set(a);
    return s;
  };
  return { ...st, L: st.L.map(share), R: st.R.map(share) };
}

export class DeckLink {
  node: AudioWorkletNode | null = null;
  readonly snap = new Float64Array(S.COUNT);
  private sabView: Float64Array | null = null;
  private seq: Int32Array | null = null;
  private pcmWaiter: ((p: OwnedPcm | null) => void) | null = null;
  onSnapshot: (() => void) | null = null;

  constructor() {
    this.snap[S.SHADOW] = -1;
  }

  attach(ctx: AudioContext): AudioWorkletNode {
    const node = new AudioWorkletNode(ctx, 'nexus-deck', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    this.node = node;
    node.port.onmessage = (e: MessageEvent<DeckReply>) => this.onReply(e.data);
    if (sabAvailable()) {
      const sab = new SharedArrayBuffer(8 + 8 * S.COUNT);
      this.sabView = new Float64Array(sab, 8);
      this.seq = new Int32Array(sab, 0, 2);
      this.send({ t: 'state-sab', sab });
    } else {
      this.sabView = null;
      this.seq = null;
    }
    return node;
  }

  /** Detach from the graph; if the PCM was transferred, ask the worklet to hand it back. */
  async detach(pcm: OwnedPcm | null, timeoutMs = 1500): Promise<OwnedPcm | null> {
    const node = this.node;
    if (!node) return pcm;
    let result = pcm;
    if (pcm && !pcm.shared) {
      result = await new Promise<OwnedPcm | null>((resolve) => {
        const timer = setTimeout(() => { this.pcmWaiter = null; resolve(null); }, timeoutMs);
        this.pcmWaiter = (p) => { clearTimeout(timer); resolve(p); };
        this.send({ t: 'unload', returnPcm: true });
      });
    }
    try { node.port.postMessage({ t: 'dispose' }); } catch { /* closed */ }
    try { node.disconnect(); } catch { /* already */ }
    node.port.onmessage = null;
    this.node = null;
    return result;
  }

  send(cmd: DeckCommand, transfer?: Transferable[]): void {
    if (!this.node) return;
    if (transfer && transfer.length) this.node.port.postMessage(cmd, transfer);
    else this.node.port.postMessage(cmd);
  }

  /** Send PCM to the worklet (shared: zero-copy; otherwise transferred, detaching our arrays). */
  sendPcm(pcm: OwnedPcm, posSec: number): void {
    const transfer: Transferable[] = [];
    if (!pcm.shared) {
      transfer.push(pcm.L.buffer as ArrayBuffer);
      if (pcm.R.buffer !== pcm.L.buffer) transfer.push(pcm.R.buffer as ArrayBuffer);
    }
    this.send({ t: 'load', L: pcm.L, R: pcm.R, length: pcm.length, sampleRate: pcm.sampleRate, posSec }, transfer);
  }

  sendStems(stems: StemPcm): void {
    this.send({ t: 'stems', stems }); // structured clone: shared buffers are shared, others copied
  }

  private onReply(m: DeckReply): void {
    if (m.t === 'state') {
      this.snap.set(m.s);
      this.onSnapshot?.();
    } else if (m.t === 'pcm') {
      const w = this.pcmWaiter;
      this.pcmWaiter = null;
      w?.(m.L && m.R ? { L: m.L, R: m.R, length: m.length, sampleRate: m.sampleRate, shared: false } : null);
    }
  }

  /** Pull the latest SAB snapshot (seqlock; retries on torn reads). */
  poll(): void {
    const v = this.sabView;
    const q = this.seq;
    if (!v || !q) return;
    for (let tries = 0; tries < 4; tries++) {
      const a = Atomics.load(q, 0);
      if (a & 1) continue;
      this.snap.set(v);
      if (Atomics.load(q, 0) === a) return;
    }
  }

  /** Transport position (source frames) extrapolated to `nowFrame`. */
  positionAt(nowFrame: number): number {
    const s = this.snap;
    let p = s[S.POS];
    const dt = nowFrame - s[S.FRAME];
    if (s[S.SPEED] !== 0 && dt > 0 && dt < s[S.SRC_RATE]) p += s[S.SPEED] * dt;
    if (s[S.LOOP_ACTIVE] && s[S.SPEED] !== 0) {
      const i = s[S.LOOP_IN];
      const o = s[S.LOOP_OUT];
      const len = o - i;
      if (len > 0 && s[S.POS] >= i && s[S.POS] < o) {
        if (p >= o) p = i + ((p - i) % len);
        else if (p < i) p = o - ((i - p) % len);
      }
    }
    const len = s[S.LENGTH];
    return p < 0 ? 0 : p > len ? len : p;
  }
}
