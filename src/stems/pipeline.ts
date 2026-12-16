/**
 * Track → stems pipeline (pure TS; runs in the stems worker and in Node tests):
 *   deck-rate PCM → 44.1 kHz → htdemucs (vocals, drums, bass) → 16-bit → back to the deck rate.
 * Output is sample-aligned with the input (same rate and length), ready for StemPcm.
 */
import type { StemPcm } from '../core/types';
import { HT_RATE, HT_SOURCES, separate, type HtInference } from './htdemucs';
import { Resampler } from './resample';

/** Stored stems, in StemPcm order. */
export const STORED_STEMS = ['vocals', 'drums', 'bass'] as const;
const MODEL_INDEX = STORED_STEMS.map((n) => HT_SOURCES.indexOf(n));

export interface PipelineInput {
  L: Float32Array;
  R: Float32Array;
  length: number;
  sampleRate: number;
}

export interface PipelineOptions {
  overlap?: number;
  /** Progress 0..1 over the whole pipeline. */
  onProgress?: (p: number) => void;
  cancelled?: () => boolean;
  /** Allocate outputs in SharedArrayBuffers (when cross-origin isolated). */
  shared?: boolean;
}

function alloc16(n: number, shared: boolean): Int16Array {
  return shared ? new Int16Array(new SharedArrayBuffer(n * 2)) : new Int16Array(n);
}

function peakOf(...chs: Float32Array[]): number {
  let p = 0;
  for (const c of chs) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > p) p = a; }
  return p;
}

export async function separateTrack(input: PipelineInput, model: HtInference, opts: PipelineOptions = {}): Promise<StemPcm> {
  const { length: n, sampleRate: rate } = input;
  const L = input.L.subarray(0, n);
  const R = input.R.subarray(0, n);
  const shared = !!opts.shared && typeof SharedArrayBuffer !== 'undefined';
  const needResample = rate !== HT_RATE;
  const report = opts.onProgress ?? (() => {});
  // progress budget: model dominates; resampling is a few percent each way
  const pIn = needResample ? 0.03 : 0;
  const pOut = needResample ? 0.04 : 0;

  // 1. to 44.1 kHz
  let mL = L;
  let mR = R;
  if (needResample) {
    const rs = new Resampler(rate, HT_RATE);
    mL = rs.process(L);
    mR = rs.process(R);
  }
  report(pIn);
  const m = mL.length;

  // 2. separation → 16-bit at 44.1 kHz. Headroom: stems can exceed the mix where they cancel,
  //    so one LSB = 2 × mix peak / 32767 (≈ 90 dB below the stem's own full scale).
  const peak = Math.max(peakOf(L, R), 1e-4);
  const scale = (2 * peak) / 32767;
  const inv = 1 / scale;
  const direct = !needResample; // same rate: write straight into the final buffers
  const mid = STORED_STEMS.map(() => [alloc16(m, direct && shared), alloc16(m, direct && shared)]);
  await separate(mL, mR, model, {
    overlap: opts.overlap,
    keep: MODEL_INDEX,
    cancelled: opts.cancelled,
    onProgress: (d, t) => report(pIn + (1 - pIn - pOut) * (d / t)),
    sink: (src, ch, start, data) => {
      const k = MODEL_INDEX.indexOf(src);
      const dst = mid[k][ch];
      for (let j = 0; j < data.length; j++) {
        const v = Math.round(data[j] * inv);
        dst[start + j] = v > 32767 ? 32767 : v < -32767 ? -32767 : v;
      }
    },
  });
  if (opts.cancelled?.()) throw new Error('Stem separation cancelled');

  // 3. back to the deck rate, exactly n frames
  if (!needResample) {
    return { sampleRate: rate, length: n, scale, L: mid.map((c) => c[0]), R: mid.map((c) => c[1]) };
  }
  const back = new Resampler(HT_RATE, rate);
  const tmp = new Float32Array(back.outputLength(m));
  const outL: Int16Array[] = [];
  const outR: Int16Array[] = [];
  let doneCh = 0;
  for (let k = 0; k < STORED_STEMS.length; k++) {
    for (let ch = 0; ch < 2; ch++) {
      back.process(mid[k][ch], tmp);
      const out = alloc16(n, shared);
      const lim = Math.min(n, tmp.length);
      for (let j = 0; j < lim; j++) {
        const v = Math.round(tmp[j]);
        out[j] = v > 32767 ? 32767 : v < -32767 ? -32767 : v;
      }
      (ch === 0 ? outL : outR).push(out);
      mid[k][ch] = new Int16Array(0); // release early
      report(1 - pOut + pOut * (++doneCh / 6));
    }
  }
  return { sampleRate: rate, length: n, scale, L: outL, R: outR };
}
