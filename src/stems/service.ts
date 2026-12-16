/**
 * StemService — queue of separation jobs on one worker, backed by the persistent StemCache.
 * Jobs are de-duplicated per track; deck jobs jump ahead of library batch jobs. PCM is
 * requested lazily (only when a job actually starts), so queued tracks hold no audio memory.
 */
import { Emitter } from '../core/emitter';
import type { PcmData, StemPcm, TrackId } from '../core/types';
import { StemCache } from './cache';
import type { StemBackend, StemsWorkerReply, StemsWorkerRequest } from './protocol';

export interface StemSettings {
  /** Separate automatically when a track is loaded onto a deck. */
  autoOnLoad: boolean;
  device: 'auto' | 'gpu' | 'cpu';
  /** CPU threads for the WASM backend (ignored on GPU). */
  threads: number;
  /** Segment overlap (quality ↔ speed): 0.1 fast, 0.25 standard, 0.5 best. */
  overlap: number;
  /** Cache budget in bytes. */
  cacheLimitBytes: number;
}

export const DEFAULT_STEM_SETTINGS: StemSettings = {
  autoOnLoad: true,
  device: 'auto',
  // one core stays free for the UI; the audio thread runs at real-time priority (measured: no extra dropouts)
  threads: Math.max(1, Math.min(4, ((globalThis.navigator?.hardwareConcurrency as number | undefined) ?? 4) - 1)),
  overlap: 0.25,
  cacheLimitBytes: 8 * 1024 ** 3,
};

export type JobStatus = 'queued' | 'separating' | 'ready' | 'error';
export interface JobInfo { trackId: TrackId; status: JobStatus; progress: number; backend?: StemBackend; error?: string; ms?: number }

type Events = { job: [info: JobInfo] };

interface Job {
  id: number;
  trackId: TrackId;
  priority: number;
  getPcm: () => Promise<PcmData>;
  waiters: { resolve: (s: StemPcm) => void; reject: (e: Error) => void }[];
  info: JobInfo;
}

export interface StemServiceOptions {
  modelUrl?: string;
  cache?: StemCache;
  createWorker?: () => Worker;
}

export class StemService {
  readonly events = new Emitter<Events>();
  readonly cache: StemCache;
  settings: StemSettings = { ...DEFAULT_STEM_SETTINGS };
  private readonly modelUrl: string;
  private readonly createWorker: () => Worker;
  private worker: Worker | null = null;
  private queue: Job[] = [];
  private current: Job | null = null;
  private nextId = 1;
  private readonly jobs = new Map<TrackId, Job>();
  lastBackend: StemBackend | null = null;

  constructor(opts: StemServiceOptions = {}) {
    this.modelUrl = opts.modelUrl ?? `${(import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'}models/htdemucs.onnx`;
    this.cache = opts.cache ?? new StemCache();
    this.createWorker = opts.createWorker ?? (() => new Worker(new URL('./stems.worker.ts', import.meta.url), { type: 'module', name: 'nexus-stems' }));
  }

  /** Is the model file present? (HEAD request against the local server). */
  async modelAvailable(): Promise<boolean> {
    try {
      const r = await fetch(this.modelUrl, { method: 'HEAD' });
      return r.ok && Number(r.headers.get('content-length') ?? '1') > 1_000_000;
    } catch { return false; }
  }

  info(trackId: TrackId): JobInfo | null { return this.jobs.get(trackId)?.info ?? null; }

  /**
   * Stems for a track: from the cache if present, else queued for separation.
   * `priority` higher = sooner (decks use 10, library batches 0).
   */
  async get(trackId: TrackId, sampleRate: number, length: number, getPcm: () => Promise<PcmData>, priority = 0): Promise<StemPcm> {
    const cached = await this.cache.get(trackId, sampleRate, length).catch(() => null);
    if (cached) return cached;
    return this.enqueue(trackId, getPcm, priority);
  }

  enqueue(trackId: TrackId, getPcm: () => Promise<PcmData>, priority = 0): Promise<StemPcm> {
    return new Promise<StemPcm>((resolve, reject) => {
      let job = this.jobs.get(trackId);
      if (job && job.info.status !== 'error' && job.info.status !== 'ready') {
        job.waiters.push({ resolve, reject });
        if (priority > job.priority && this.current !== job) {
          job.priority = priority;
          this.sortQueue();
        }
        return;
      }
      job = { id: this.nextId++, trackId, priority, getPcm, waiters: [{ resolve, reject }], info: { trackId, status: 'queued', progress: 0 } };
      this.jobs.set(trackId, job);
      this.queue.push(job);
      this.sortQueue();
      this.emit(job);
      this.pump();
    });
  }

  /** Cancel a queued or running job (waiters are rejected). */
  cancel(trackId: TrackId): void {
    const job = this.jobs.get(trackId);
    if (!job) return;
    if (this.current === job) {
      this.worker?.postMessage({ t: 'cancel', id: job.id } satisfies StemsWorkerRequest);
    } else {
      this.queue = this.queue.filter((j) => j !== job);
      this.finish(job, new Error('Stem separation cancelled'));
    }
  }

  pending(): number { return this.queue.length + (this.current ? 1 : 0); }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const j of [...this.queue, ...(this.current ? [this.current] : [])]) this.finish(j, new Error('Stem service stopped'));
    this.queue = [];
    this.current = null;
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => b.priority - a.priority || a.id - b.id);
  }

  private emit(job: Job): void { this.events.emit('job', { ...job.info }); }

  private finish(job: Job, result: StemPcm | Error): void {
    if (result instanceof Error) {
      job.info = { ...job.info, status: 'error', error: result.message };
      for (const w of job.waiters) w.reject(result);
    } else {
      job.info = { ...job.info, status: 'ready', progress: 1 };
      for (const w of job.waiters) w.resolve(result);
    }
    job.waiters = [];
    this.emit(job);
    // keep 'error' so the UI can show it; drop 'ready' (the cache is the source of truth)
    if (job.info.status === 'ready' && this.jobs.get(job.trackId) === job) this.jobs.delete(job.trackId);
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = this.createWorker();
      this.worker.onmessage = (e: MessageEvent<StemsWorkerReply>) => this.onReply(e.data);
      this.worker.onerror = (e) => {
        const job = this.current;
        this.current = null;
        this.worker?.terminate();
        this.worker = null;
        if (job) this.finish(job, new Error(`Stem worker crashed: ${e.message || 'unknown error'}`));
        this.pump();
      };
    }
    return this.worker;
  }

  private pump(): void {
    if (this.current || !this.queue.length) return;
    const job = this.queue.shift()!;
    this.current = job;
    job.info = { ...job.info, status: 'separating', progress: 0 };
    this.emit(job);
    void this.start(job);
  }

  private async start(job: Job): Promise<void> {
    let pcm: PcmData;
    try {
      pcm = await job.getPcm();
    } catch (e) {
      this.current = null;
      this.finish(job, e instanceof Error ? e : new Error(String(e)));
      this.pump();
      return;
    }
    if (this.current !== job) return; // cancelled meanwhile
    const shared = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
    const ch0 = pcm.channels[0];
    const ch1 = pcm.channels[1] ?? ch0;
    // shared PCM is read in place; otherwise send copies (the caller may still be using its arrays)
    const L = ch0.buffer instanceof SharedArrayBuffer ? ch0 : ch0.slice(0, pcm.length);
    const R = ch1 === ch0 ? L : ch1.buffer instanceof SharedArrayBuffer ? ch1 : ch1.slice(0, pcm.length);
    const transfer: Transferable[] = [];
    if (L.buffer instanceof ArrayBuffer) transfer.push(L.buffer);
    if (R !== L && R.buffer instanceof ArrayBuffer) transfer.push(R.buffer);
    const s = this.settings;
    const msg: StemsWorkerRequest = {
      t: 'separate', id: job.id, modelUrl: this.modelUrl, device: s.device, threads: s.threads, overlap: s.overlap, shared,
      L, R, length: pcm.length, sampleRate: pcm.sampleRate,
    };
    this.ensureWorker().postMessage(msg, transfer);
  }

  private onReply(m: StemsWorkerReply): void {
    const job = this.current;
    if (!job || job.id !== m.id) return;
    if (m.t === 'progress') {
      job.info = { ...job.info, progress: m.progress, backend: m.backend };
      this.lastBackend = m.backend;
      this.emit(job);
      return;
    }
    this.current = null;
    if (m.t === 'error') {
      this.finish(job, new Error(m.cancelled ? 'Stem separation cancelled' : m.message));
    } else {
      job.info = { ...job.info, backend: m.backend, ms: m.ms };
      this.lastBackend = m.backend;
      const stems = m.stems;
      this.finish(job, stems);
      this.cache.put(job.trackId, stems, this.settings.cacheLimitBytes)
        .catch((e) => console.warn('[stems] could not cache stems', e));
    }
    this.pump();
  }
}
