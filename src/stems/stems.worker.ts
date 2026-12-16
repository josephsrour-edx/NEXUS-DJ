/**
 * Stem separation worker: owns the ONNX Runtime session (WebGPU when available, else
 * multi-threaded WASM) and runs one job at a time. Everything is local; the model file is
 * served by the app itself (public/models), never fetched from the internet.
 */
/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm?url';
// The runtime's JS glue must be loaded as its own file: its WASM threads start workers from the glue's
// own URL. If it is bundled into this worker (production build), those threads start *this* script
// instead and separation hangs at 0 % forever.
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.mjs?url';
import { HT_SEGMENT } from './htdemucs';
import { separateTrack } from './pipeline';
import type { StemsWorkerReply, StemsWorkerRequest, StemBackend } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

let session: ort.InferenceSession | null = null;
let backend: StemBackend | null = null;
let loading: Promise<void> | null = null;
let modelUrlLoaded = '';
const cancelled = new Set<number>();

function post(m: StemsWorkerReply, transfer: Transferable[] = []): void {
  self.postMessage(m, transfer);
}

async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try { return !!(await gpu.requestAdapter()); } catch { return false; }
}

async function loadModel(url: string, prefer: 'auto' | 'gpu' | 'cpu', threads: number): Promise<void> {
  if (session && modelUrlLoaded === url) return;
  ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
  ort.env.wasm.numThreads = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated ? threads : 1;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Stem model not found at ${url} (HTTP ${res.status}). Run "npm run stems:model" once, then reload.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const tryGpu = prefer !== 'cpu' && (await hasWebGpu());
  if (tryGpu) {
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' });
      backend = 'webgpu';
    } catch (e) {
      console.warn('[stems] WebGPU session failed, falling back to CPU', e);
      session = null;
    }
  }
  if (!session) {
    session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    backend = 'wasm';
  }
  modelUrlLoaded = url;
}

function makeModel(s: ort.InferenceSession) {
  return {
    async run(mix: Float32Array, spec: Float32Array) {
      const feeds: Record<string, ort.Tensor> = {
        [s.inputNames[0]]: new ort.Tensor('float32', mix, [1, 2, HT_SEGMENT]),
        [s.inputNames[1]]: new ort.Tensor('float32', spec, [1, 4, 2048, spec.length / (4 * 2048)]),
      };
      const out = await s.run(feeds);
      const x = out[s.outputNames[0]];
      const xt = out[s.outputNames[1]];
      const res = { x: (await x.getData()) as Float32Array, xt: (await xt.getData()) as Float32Array };
      x.dispose();
      xt.dispose();
      return res;
    },
  };
}

self.onmessage = async (e: MessageEvent<StemsWorkerRequest>) => {
  const m = e.data;
  if (m.t === 'cancel') { cancelled.add(m.id); return; }
  if (m.t !== 'separate') return;
  const t0 = performance.now();
  try {
    if (!loading || modelUrlLoaded !== m.modelUrl) loading = loadModel(m.modelUrl, m.device, m.threads);
    try { await loading; } catch (err) { loading = null; throw err; }
    post({ t: 'progress', id: m.id, progress: 0, backend: backend! });
    let lastPost = 0;
    let stems;
    const run = () => separateTrack(
      { L: m.L, R: m.R, length: m.length, sampleRate: m.sampleRate },
      makeModel(session!),
      {
        overlap: m.overlap,
        shared: m.shared,
        cancelled: () => cancelled.has(m.id),
        onProgress: (p) => {
          const now = performance.now();
          if (now - lastPost > 250 || p >= 1) { lastPost = now; post({ t: 'progress', id: m.id, progress: p, backend: backend! }); }
        },
      },
    );
    try {
      stems = await run();
    } catch (err) {
      // a GPU that fails mid-run (lost device, unsupported kernel) gets one CPU retry
      if (backend !== 'webgpu' || cancelled.has(m.id)) throw err;
      console.warn('[stems] WebGPU run failed, retrying on CPU', err);
      session = null;
      loading = loadModel(m.modelUrl, 'cpu', m.threads);
      await loading;
      stems = await run();
    }
    const transfer: Transferable[] = [];
    for (const a of [...stems.L, ...stems.R]) if (a.buffer instanceof ArrayBuffer) transfer.push(a.buffer);
    post({ t: 'done', id: m.id, stems, backend: backend!, ms: performance.now() - t0 }, transfer);
  } catch (err) {
    post({ t: 'error', id: m.id, message: err instanceof Error ? err.message : String(err), cancelled: cancelled.has(m.id) });
  } finally {
    cancelled.delete(m.id);
  }
};
