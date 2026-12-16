/**
 * IRecorder: master/booth capture → WAV (16/24/32f) or MP3 (lamejs worker),
 * streamed as chunks into IndexedDB (`nexus-dj-recorder`) so a crash leaves
 * a recoverable recording.
 */
import { Emitter } from '../core/emitter';
import type { IRecorder, MeterReading, RecordFormat, RecorderState } from '../core/types';
import type { BlockSink } from './capture';
import { RecorderStore, type RecSession } from './recorder-store';
import { Dither, encodePcm, wavHeader, type WavFormat } from './wav';

export interface RecorderHost {
  sampleRate(): number | null;
  startTap(source: 'master' | 'booth', sink: BlockSink): void;
  stopTap(): Promise<void>;
}

export interface RecorderOptions {
  store?: RecorderStore | null;
  /** Creates the MP3 encoder worker (injected so the module stays Node-testable). */
  mp3Worker?: () => Worker;
}

const FLUSH_BYTES = 1 << 20; // write to IndexedDB every ~1 MB
const FLUSH_MS = 500; // …or every 0.5 s (bounds the audio lost in a crash; runs on the main thread, not the audio thread)

const mime = (f: RecordFormat) => (f === 'mp3' ? 'audio/mpeg' : 'audio/wav');
const ext = (f: RecordFormat) => (f === 'mp3' ? 'mp3' : 'wav');
const bytesPerSec = (f: RecordFormat, sr: number, kbps: number) =>
  f === 'mp3' ? (kbps * 1000) / 8 : sr * 2 * (f === 'wav16' ? 2 : f === 'wav24' ? 3 : 4);

/** Ensure the file name ends with the format's extension (`qa-wav16` → `qa-wav16.wav`). */
export function withExtension(name: string, f: RecordFormat): string {
  const e = ext(f);
  const n = name.trim() || defaultName(f);
  return n.toLowerCase().endsWith(`.${e}`) ? n : `${n}.${e}`;
}

function defaultName(f: RecordFormat): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `NEXUS-DJ ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}.${ext(f)}`;
}

export class Recorder implements IRecorder {
  private st: RecorderState = {
    recording: false, paused: false, elapsedSec: 0, bytes: 0, format: 'wav24', mp3Bitrate: 320,
    level: { peakL: 0, peakR: 0, rmsL: 0, rmsR: 0, clip: false }, remainingSec: null, fileName: null, error: null,
  };
  private ev = new Emitter<{ change: [] }>();
  private store: RecorderStore | null;
  private session: RecSession | null = null;
  private memChunks: Uint8Array[] = [];
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private lastFlush = 0;
  private chunkIndex = 0;
  private writeQueue: Promise<void> = Promise.resolve();
  private frames = 0;
  private sampleRate = 48000;
  private dither = new Dither();
  private worker: Worker | null = null;
  private workerDone: (() => void) | null = null;
  private estimateTimer: ReturnType<typeof setInterval> | null = null;
  private lastEmit = 0;

  constructor(private host: RecorderHost, private opts: RecorderOptions = {}) {
    this.store = opts.store === undefined ? new RecorderStore() : opts.store;
  }

  getState(): RecorderState { return { ...this.st, level: { ...this.st.level } }; }
  on(ev: 'change', cb: () => void): () => void { return this.ev.on(ev, cb); }
  private changed(force = false): void {
    const now = Date.now();
    if (force || now - this.lastEmit > 100) { this.lastEmit = now; this.ev.emit('change'); }
  }

  async start(opts: { format: RecordFormat; mp3Bitrate?: number; fileName?: string; source?: 'master' | 'booth' }): Promise<void> {
    if (this.st.recording) throw new Error('Already recording');
    const sr = this.host.sampleRate();
    if (!sr) throw new Error('Audio engine is not running');
    this.sampleRate = sr;
    const format = opts.format;
    const kbps = opts.mp3Bitrate ?? 320;
    const fileName = opts.fileName ? withExtension(opts.fileName, format) : defaultName(format);
    this.st = { ...this.st, recording: true, paused: false, elapsedSec: 0, bytes: 0, format, mp3Bitrate: kbps, fileName, error: null };
    this.frames = 0;
    this.chunkIndex = 0;
    this.memChunks = [];
    this.pending = [];
    this.pendingBytes = 0;
    this.lastFlush = Date.now();
    this.writeQueue = Promise.resolve();
    this.session = {
      id: (globalThis.crypto && 'randomUUID' in globalThis.crypto) ? globalThis.crypto.randomUUID() : `rec-${Date.now()}`,
      startedAt: Date.now(), format, sampleRate: sr, channels: 2, fileName, bytes: 0, chunks: 0, finished: false,
    };
    if (this.store) {
      try { await this.store.create(this.session); } catch (e) { this.store = null; this.st.error = `Crash-safe storage unavailable (${String(e)}); recording in memory`; }
    }
    if (format === 'mp3') await this.startMp3(sr, kbps);
    this.host.startTap(opts.source ?? 'master', (L, R, n) => this.onBlock(L, R, n));
    void this.updateEstimate();
    this.estimateTimer = setInterval(() => void this.updateEstimate(), 5000);
    globalThis.addEventListener?.('pagehide', this.onPageHide);
    this.changed(true);
  }

  private startMp3(sr: number, kbps: number): Promise<void> {
    if (!this.opts.mp3Worker) throw new Error('MP3 encoder unavailable');
    const w = this.opts.mp3Worker();
    this.worker = w;
    w.onmessage = (e: MessageEvent<{ t: string; bytes?: Uint8Array; message?: string }>) => {
      const m = e.data;
      if (m.t === 'data' && m.bytes) this.addBytes(m.bytes);
      else if (m.t === 'done') { const d = this.workerDone; this.workerDone = null; d?.(); }
      else if (m.t === 'error') { this.st.error = m.message ?? 'MP3 encoder error'; this.changed(true); const d = this.workerDone; this.workerDone = null; d?.(); }
    };
    w.postMessage({ t: 'init', sampleRate: sr, kbps });
    return Promise.resolve();
  }

  /** Capture sink (also used directly by tests). */
  onBlock(L: Float32Array, R: Float32Array, n: number): void {
    if (!this.st.recording || this.st.paused) return;
    let pL = 0, pR = 0, sL = 0, sR = 0;
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      const al = Math.abs(l), ar = Math.abs(r);
      if (al > pL) pL = al;
      if (ar > pR) pR = ar;
      sL += l * l; sR += r * r;
    }
    const lv = this.st.level;
    const clip = pL >= 0.999 || pR >= 0.999;
    this.st.level = { peakL: pL, peakR: pR, rmsL: Math.sqrt(sL / n), rmsR: Math.sqrt(sR / n), clip: clip || (lv.clip && this.st.elapsedSec - this.clipAt < 1.5) };
    if (clip) this.clipAt = this.st.elapsedSec;
    this.frames += n;
    this.st.elapsedSec = this.frames / this.sampleRate;
    if (this.st.format === 'mp3') {
      const l = L.slice(0, n), r = R.slice(0, n); // the capture buffers are recycled; worker gets its own copy
      this.worker?.postMessage({ t: 'pcm', L: l, R: r, frames: n }, [l.buffer, r.buffer]);
    } else {
      this.addBytes(encodePcm(L, R, n, this.st.format as WavFormat, this.st.format === 'wav16' ? this.dither : null));
    }
    this.changed();
  }
  private clipAt = -10;
  /** Page is going away (reload / close): push what we have to IndexedDB right now. */
  private onPageHide = (): void => { if (this.st.recording) this.flush(); };

  private addBytes(b: Uint8Array): void {
    this.pending.push(b);
    this.pendingBytes += b.byteLength;
    this.st.bytes += b.byteLength;
    if (this.pendingBytes >= FLUSH_BYTES || Date.now() - this.lastFlush >= FLUSH_MS) this.flush();
  }

  private flush(): void {
    if (!this.pendingBytes || !this.session) return;
    const data = new Uint8Array(this.pendingBytes);
    let o = 0;
    for (const p of this.pending) { data.set(p, o); o += p.byteLength; }
    this.pending = [];
    this.pendingBytes = 0;
    this.lastFlush = Date.now();
    const id = this.session.id;
    const idx = this.chunkIndex++;
    if (!this.store) { this.memChunks.push(data); return; }
    const store = this.store;
    this.writeQueue = this.writeQueue.then(() => store.append(id, idx, data)).catch((e) => {
      this.memChunks.push(data); // keep the audio even if IDB fails (quota)
      this.st.error = `Storage write failed: ${String(e)}`;
      this.changed(true);
    });
  }

  pause(): void { if (this.st.recording) { this.st.paused = true; this.changed(true); } }
  resume(): void { if (this.st.recording) { this.st.paused = false; this.changed(true); } }

  async stop(): Promise<{ blob: Blob; fileName: string }> {
    if (!this.st.recording || !this.session) throw new Error('Not recording');
    await this.host.stopTap();
    if (this.worker) {
      await new Promise<void>((res) => { this.workerDone = res; this.worker!.postMessage({ t: 'flush' }); setTimeout(res, 5000); });
      this.worker.terminate();
      this.worker = null;
    }
    this.st.recording = false;
    this.flush();
    await this.writeQueue;
    if (this.estimateTimer) clearInterval(this.estimateTimer);
    this.estimateTimer = null;
    globalThis.removeEventListener?.('pagehide', this.onPageHide);
    const s = this.session;
    this.session = null;
    let parts: BlobPart[];
    if (this.store) {
      parts = (await this.store.chunks(s.id)) as BlobPart[];
      parts.push(...(this.memChunks as BlobPart[]));
    } else parts = this.memChunks as BlobPart[];
    const total = parts.reduce((a, p) => a + ((p as ArrayBuffer).byteLength ?? 0), 0);
    if (s.format !== 'mp3') parts.unshift(wavHeader(total, s.sampleRate, 2, s.format as WavFormat) as BlobPart);
    const blob = new Blob(parts, { type: mime(s.format) });
    this.memChunks = [];
    if (this.store) await this.store.delete(s.id).catch(() => undefined);
    this.changed(true);
    return { blob, fileName: s.fileName };
  }

  async listRecoverable(): Promise<{ id: string; startedAt: number; bytes: number }[]> {
    if (!this.store) return [];
    const all = await this.store.list();
    return all
      .filter((s) => !s.finished && s.id !== this.session?.id)
      .map((s) => ({ id: s.id, startedAt: s.startedAt, bytes: s.bytes }));
  }

  /** Rebuild a crashed recording (valid header from the stored byte count). Removes it from storage afterwards. */
  async recover(id: string): Promise<{ blob: Blob; fileName: string }> {
    if (!this.store) throw new Error('No recording storage');
    const s = await this.store.get(id);
    if (!s) throw new Error(`No recoverable recording ${id}`);
    const chunks = await this.store.chunks(id);
    let total = chunks.reduce((a, c) => a + c.byteLength, 0);
    const parts: BlobPart[] = chunks;
    if (s.format !== 'mp3') {
      const frameBytes = 2 * (s.format === 'wav16' ? 2 : s.format === 'wav24' ? 3 : 4);
      total -= total % frameBytes; // drop a torn trailing frame
      parts.unshift(wavHeader(total, s.sampleRate, 2, s.format as WavFormat) as BlobPart);
    }
    const blob = new Blob(parts, { type: mime(s.format) });
    const sliced = s.format !== 'mp3' ? blob.slice(0, 44 + total, mime(s.format)) : blob;
    await this.store.delete(id);
    return { blob: sliced, fileName: s.fileName.replace(/(\.\w+)$/, ' (recovered)$1') };
  }

  private async updateEstimate(): Promise<void> {
    const nav = globalThis.navigator as Navigator | undefined;
    if (!nav?.storage?.estimate) { this.st.remainingSec = null; return; }
    try {
      const e = await nav.storage.estimate();
      if (e.quota !== undefined && e.usage !== undefined) {
        this.st.remainingSec = Math.max(0, (e.quota - e.usage) / bytesPerSec(this.st.format, this.sampleRate, this.st.mp3Bitrate));
        this.changed(true);
      }
    } catch { this.st.remainingSec = null; }
  }

  /** Engine context rebuilt: keep recording only if the sample rate is unchanged. */
  async onContextChanged(newRate: number | null): Promise<void> {
    if (!this.st.recording) return;
    if (newRate !== this.sampleRate) {
      this.st.error = 'Sample rate changed: recording was stopped and kept as recoverable';
      this.st.recording = false;
      globalThis.removeEventListener?.('pagehide', this.onPageHide);
      this.flush();
      await this.writeQueue;
      this.session = null;
      this.changed(true);
    }
  }
}
