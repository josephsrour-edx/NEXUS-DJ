import type { AnalysisProgress, AnalysisResult, AnalyzeRequestOptions, IAnalyzer, PcmData, TrackId, WaveformData } from '../core/types';
import type { FromWorker, ToWorker, WireAnalyzeOpts, WirePcm } from './protocol';
import { DEFAULT_POINTS_PER_SECOND } from './waveform';
import { handleRequest } from './worker-handler';

/** Minimal Worker surface (lets tests inject fakes; Node falls back to in-thread). */
export interface WorkerLike {
  postMessage(msg: ToWorker, transfer: Transferable[]): void;
  terminate(): void;
  onmessage: ((ev: { data: FromWorker }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface AnalyzerOptions {
  /** Analysis workers (default min(2, hardwareConcurrency − 1), at least 1). */
  poolSize?: number;
  /** Worker factory; default spawns analysis.worker.ts, or an in-thread fallback when Worker is unavailable. */
  createWorker?: () => WorkerLike;
  /**
   * Transfer the caller's PCM buffers to the worker instead of copying them.
   * The caller's Float32Arrays become detached. Default false (copy), because
   * the same PCM is usually also playing on a deck. SharedArrayBuffer-backed
   * PCM is always passed without copying.
   */
  transferPcm?: boolean;
  /** Extra worker allowed for waveform() when all pool workers are busy (default true). */
  burstWorker?: boolean;
  /** Idle time before the burst worker is terminated (ms, default 15000). */
  burstIdleMs?: number;
  referenceLufs?: number;
  silenceThresholdDb?: number;
  pointsPerSecond?: number;
}

export class AnalysisCancelledError extends Error {
  constructor(public trackId: TrackId | null) {
    super(trackId ? `Analysis of ${trackId} cancelled` : 'Analysis cancelled');
    this.name = 'AnalysisCancelledError';
  }
}

interface Job {
  id: number;
  prio: 0 | 1; // 0 = waveform (fast path), 1 = full analysis
  trackId: TrackId | null;
  pcm: PcmData;
  pointsPerSecond: number;
  opts: WireAnalyzeOpts;
  onProgress?: (p: AnalysisProgress) => void;
  resolve: (v: never) => void;
  reject: (e: unknown) => void;
}

interface Slot { w: WorkerLike; job: Job | null; burst: boolean; idleTimer: ReturnType<typeof setTimeout> | null }

/** In-thread "worker" used where Web Workers are unavailable (Node tests). */
export class InlineWorker implements WorkerLike {
  onmessage: ((ev: { data: FromWorker }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  private dead = false;
  postMessage(msg: ToWorker): void {
    setTimeout(() => {
      if (this.dead) return;
      handleRequest(msg, (m) => { if (!this.dead) this.onmessage?.({ data: m }); });
    }, 0);
  }
  terminate(): void { this.dead = true; }
}

function defaultWorkerFactory(): () => WorkerLike {
  if (typeof Worker === 'undefined') return () => new InlineWorker();
  return () => new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: 'nexus-analysis' }) as unknown as WorkerLike;
}

/** Copy (or transfer / share) PCM for posting. Identical channel arrays are copied once. */
export function toWire(pcm: PcmData, transfer: boolean): { pcm: WirePcm; transfer: ArrayBuffer[] } {
  const len = Math.min(pcm.length, ...pcm.channels.map((c) => c.length));
  const seen = new Map<Float32Array, Float32Array>();
  const buffers = new Set<ArrayBuffer>();
  const channels = pcm.channels.map((ch) => {
    const prev = seen.get(ch);
    if (prev) return prev;
    let out: Float32Array;
    if (typeof SharedArrayBuffer !== 'undefined' && ch.buffer instanceof SharedArrayBuffer) out = ch;
    else if (transfer) { out = ch; buffers.add(ch.buffer as ArrayBuffer); }
    else { out = ch.slice(0, len); buffers.add(out.buffer as ArrayBuffer); }
    seen.set(ch, out);
    return out;
  });
  return { pcm: { sampleRate: pcm.sampleRate, channels, length: len, duration: len / pcm.sampleRate }, transfer: [...buffers] };
}

export class AnalyzerPool implements IAnalyzer {
  private readonly slots: Slot[] = [];
  private readonly queue: Job[] = [];
  private nextId = 1;
  private disposed = false;
  private readonly size: number;
  private readonly factory: () => WorkerLike;

  constructor(private readonly o: AnalyzerOptions = {}) {
    const hc = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
    this.size = Math.max(1, o.poolSize ?? Math.min(2, hc - 1));
    this.factory = o.createWorker ?? defaultWorkerFactory();
  }

  analyze(trackId: TrackId, pcm: PcmData, opts?: { onProgress?: (p: AnalysisProgress) => void } & AnalyzeRequestOptions): Promise<AnalysisResult> {
    return this.enqueue<AnalysisResult>({
      prio: 1, trackId, pcm, pointsPerSecond: this.o.pointsPerSecond ?? DEFAULT_POINTS_PER_SECOND, onProgress: opts?.onProgress,
      opts: { bpmRange: opts?.bpmRange, gridMode: opts?.gridMode, bpmRounding: opts?.bpmRounding, referenceLufs: this.o.referenceLufs, silenceThresholdDb: this.o.silenceThresholdDb, pointsPerSecond: this.o.pointsPerSecond },
    });
  }

  waveform(pcm: PcmData, pointsPerSecond = DEFAULT_POINTS_PER_SECOND): Promise<WaveformData> {
    return this.enqueue<WaveformData>({ prio: 0, trackId: null, pcm, pointsPerSecond, opts: {} });
  }

  cancel(trackId: TrackId): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i].trackId === trackId) this.queue.splice(i, 1)[0].reject(new AnalysisCancelledError(trackId));
    }
    for (const s of [...this.slots]) {
      if (s.job?.trackId === trackId) {
        const job = s.job;
        this.retire(s);
        job.reject(new AnalysisCancelledError(trackId));
      }
    }
    this.pump();
  }

  dispose(): void {
    this.disposed = true;
    for (const j of this.queue.splice(0)) j.reject(new AnalysisCancelledError(j.trackId));
    for (const s of [...this.slots]) { const j = s.job; this.retire(s); j?.reject(new AnalysisCancelledError(j.trackId)); }
  }

  /** Number of live workers (for diagnostics / tests). */
  get workerCount(): number { return this.slots.length; }
  get queued(): number { return this.queue.length; }

  private enqueue<T>(j: Omit<Job, 'id' | 'resolve' | 'reject'>): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('Analyzer disposed'));
    return new Promise<T>((resolve, reject) => {
      const job: Job = { ...j, id: this.nextId++, resolve: resolve as (v: never) => void, reject };
      // priority queue: waveform jobs before analysis jobs, FIFO within a priority
      let at = this.queue.length;
      while (at > 0 && this.queue[at - 1].prio > job.prio) at--;
      this.queue.splice(at, 0, job);
      this.pump();
    });
  }

  private pump(): void {
    while (this.queue.length > 0 && !this.disposed) {
      const job = this.queue[0];
      let slot = this.slots.find((s) => !s.job && !s.burst) ?? this.slots.find((s) => !s.job && s.burst && job.prio === 0);
      if (!slot && this.slots.filter((s) => !s.burst).length < this.size) slot = this.spawn(false);
      if (!slot && job.prio === 0 && this.o.burstWorker !== false && !this.slots.some((s) => s.burst)) slot = this.spawn(true);
      if (!slot) return;
      this.queue.shift();
      this.dispatch(slot, job);
    }
  }

  private spawn(burst: boolean): Slot {
    const s: Slot = { w: this.factory(), job: null, burst, idleTimer: null };
    s.w.onmessage = (ev) => this.onMessage(s, ev.data);
    s.w.onerror = (ev) => {
      const job = s.job;
      this.retire(s);
      job?.reject(new Error(`Analysis worker failed: ${String((ev as { message?: string })?.message ?? ev)}`));
      this.pump();
    };
    this.slots.push(s);
    return s;
  }

  private retire(s: Slot): void {
    if (s.idleTimer) clearTimeout(s.idleTimer);
    s.w.onmessage = null;
    s.w.onerror = null;
    s.w.terminate();
    s.job = null;
    const i = this.slots.indexOf(s);
    if (i >= 0) this.slots.splice(i, 1);
  }

  private dispatch(s: Slot, job: Job): void {
    if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
    s.job = job;
    try {
      const wire = toWire(job.pcm, !!this.o.transferPcm);
      const msg: ToWorker = job.prio === 0
        ? { id: job.id, kind: 'waveform', pcm: wire.pcm, pointsPerSecond: job.pointsPerSecond }
        : { id: job.id, kind: 'analyze', pcm: wire.pcm, opts: job.opts };
      s.w.postMessage(msg, wire.transfer);
      if (job.trackId) job.onProgress?.({ trackId: job.trackId, stage: 'waveform', progress: 0 });
    } catch (e) {
      s.job = null;
      job.reject(e);
    }
  }

  private onMessage(s: Slot, m: FromWorker): void {
    const job = s.job;
    if (!job || m.id !== job.id) return;
    if (m.type === 'progress') {
      if (job.trackId) job.onProgress?.({ trackId: job.trackId, stage: m.stage, progress: m.progress });
      return;
    }
    s.job = null;
    if (m.type === 'error') job.reject(new Error(m.message));
    else job.resolve(m.result as never);
    if (s.burst) s.idleTimer = setTimeout(() => { if (!s.job) this.retire(s); }, this.o.burstIdleMs ?? 15000);
    this.pump();
  }
}

/** Create the analysis worker pool (IAnalyzer). */
export function createAnalyzer(opts?: AnalyzerOptions): AnalyzerPool {
  return new AnalyzerPool(opts);
}
