/** Main thread ⇄ stems worker messages. */
import type { StemPcm } from '../core/types';

export type StemBackend = 'webgpu' | 'wasm';

export type StemsWorkerRequest =
  | {
      t: 'separate';
      id: number;
      modelUrl: string;
      device: 'auto' | 'gpu' | 'cpu';
      threads: number;
      overlap: number;
      shared: boolean;
      L: Float32Array;
      R: Float32Array;
      length: number;
      sampleRate: number;
    }
  | { t: 'cancel'; id: number };

export type StemsWorkerReply =
  | { t: 'progress'; id: number; progress: number; backend: StemBackend }
  | { t: 'done'; id: number; stems: StemPcm; backend: StemBackend; ms: number }
  | { t: 'error'; id: number; message: string; cancelled: boolean };
