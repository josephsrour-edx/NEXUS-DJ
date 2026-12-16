/**
 * Hybrid Transformer Demucs (htdemucs, 4 sources) chunked inference — pure TS, no ONNX import.
 *
 * The ONNX graph only holds the network: the STFT front end ("spec"), the inverse STFT of the
 * frequency branch ("ispec") and the overlap-add over 7.8 s segments run here. The maths follows
 * facebookresearch/demucs (htdemucs.py `_spec`/`_ispec`, apply.py `apply_model`) and the MIT
 * licensed JS port bakkot/demucs-js, reworked to be allocation-light and streaming: finished
 * samples are handed to a sink as soon as no later segment overlaps them, so a whole track never
 * needs 4 × stereo float32 copies in memory.
 *
 * Model tensors (batch 1):
 *   in  mix    [1, 2, SEG]            stereo time signal at 44.1 kHz
 *   in  spec   [1, 4, 2048, 336]      STFT, channels (L.re, L.im, R.re, R.im)
 *   out x      [1, 4, 4, 2048, 336]   per source complex spectrogram, same channel layout
 *   out xt     [1, 4, 2, SEG]         per source time-branch signal
 * Final source = xt + istft(x).
 */
import { ComplexFFT } from './fft';

export const HT_RATE = 44100;
/** Training segment: floor(7.8 s × 44.1 kHz). */
export const HT_SEGMENT = Math.floor(7.8 * HT_RATE);
/** Model output order. */
export const HT_SOURCES = ['drums', 'bass', 'other', 'vocals'] as const;
export type HtSource = (typeof HT_SOURCES)[number];

const NFFT = 4096;
const HOP = 1024;
const BINS = NFFT / 2; // the model drops the Nyquist bin
const FRAMES = Math.ceil(HT_SEGMENT / HOP); // 336
const PAD = (HOP / 2) * 3; // 1536
const PADDED = FRAMES * HOP + 2 * PAD; // 347136 — reflect-padded signal fed to the STFT
const NORM = 1 / Math.sqrt(NFFT); // torch.stft(normalized=True)

export interface HtInference {
  /** Run the network on one segment. Must not keep references to the inputs after resolving. */
  run(mix: Float32Array, spec: Float32Array): Promise<{ x: Float32Array; xt: Float32Array }>;
}

export interface SeparateOptions {
  /** Fraction of each segment that overlaps the next (demucs default 0.25). */
  overlap?: number;
  /** Source indices (into HT_SOURCES) to keep; others are not post-processed. Default: all. */
  keep?: number[];
  /** Receives finished samples, in order, per kept source and channel. `data` is reused after the call. */
  sink: (source: number, channel: number, start: number, data: Float32Array) => void;
  onProgress?: (done: number, total: number) => void;
  /** Checked between segments; throw from here (or return true) to cancel. */
  cancelled?: () => boolean;
}

/** torch 'reflect' padding index (edge sample not repeated). */
function reflect(i: number, n: number): number {
  if (n === 1) return 0;
  const period = 2 * (n - 1);
  i = ((i % period) + period) % period;
  return i < n ? i : period - i;
}

/** Reusable workspace for one segment's STFT / ISTFT. */
export class HtDsp {
  private readonly fft = new ComplexFFT(NFFT);
  private readonly win = new Float64Array(NFFT);
  private readonly re = new Float64Array(NFFT);
  private readonly im = new Float64Array(NFFT);
  private readonly padL = new Float32Array(PADDED);
  private readonly padR = new Float32Array(PADDED);
  /** 1 / Σ window² at each output sample of the segment (torch.istft normalisation). */
  private readonly invWsum = new Float32Array(HT_SEGMENT);
  private readonly ola = [new Float32Array(PADDED), new Float32Array(PADDED)];

  constructor() {
    for (let i = 0; i < NFFT; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT);
    // ISTFT frames k = 0..FRAMES+3 sit at k*HOP - NFFT/2 in the (centre-trimmed) output; the
    // segment we keep starts at PAD.
    const totalFrames = FRAMES + 4;
    for (let j = 0; j < HT_SEGMENT; j++) {
      const y = j + PAD;
      let s = 0;
      const kMin = Math.max(0, Math.ceil((y - NFFT / 2 - NFFT + 1) / HOP));
      const kMax = Math.min(totalFrames - 1, Math.floor((y + NFFT / 2) / HOP));
      for (let k = kMin; k <= kMax; k++) {
        const i = y - (k * HOP - NFFT / 2);
        if (i >= 0 && i < NFFT) s += this.win[i] * this.win[i];
      }
      this.invWsum[j] = s > 1e-8 ? 1 / s : 0;
    }
  }

  /**
   * STFT of a stereo segment (each HT_SEGMENT long) into `out` [4, 2048, 336]
   * (L.re, L.im, R.re, R.im). Both channels share one complex FFT per frame.
   */
  spec(L: Float32Array, R: Float32Array, out: Float32Array): void {
    const n = HT_SEGMENT;
    const { padL, padR, re, im, win, fft } = this;
    for (let m = 0; m < PADDED; m++) {
      const j = reflect(m - PAD, n);
      padL[m] = L[j];
      padR[m] = R[j];
    }
    const plane = BINS * FRAMES;
    for (let t = 0; t < FRAMES; t++) {
      const o = t * HOP;
      for (let i = 0; i < NFFT; i++) {
        const w = win[i] * NORM;
        re[i] = padL[o + i] * w;
        im[i] = padR[o + i] * w;
      }
      fft.transform(re, im);
      for (let k = 0; k < BINS; k++) {
        const nk = (NFFT - k) & (NFFT - 1);
        const zr = re[k], zi = im[k], cr = re[nk], ci = im[nk];
        const idx = k * FRAMES + t;
        out[idx] = 0.5 * (zr + cr); // L.re
        out[plane + idx] = 0.5 * (zi - ci); // L.im
        out[2 * plane + idx] = 0.5 * (zi + ci); // R.re
        out[3 * plane + idx] = -0.5 * (zr - cr); // R.im
      }
    }
  }

  /**
   * Inverse STFT of source `s` from the model's `x` output, added to the time branch `xt`.
   * Writes the finished stereo segment into outL / outR (HT_SEGMENT long).
   */
  ispecAdd(x: Float32Array, xt: Float32Array, s: number, outL: Float32Array, outR: Float32Array): void {
    const plane = BINS * FRAMES;
    const base = s * 4 * plane;
    const { re, im, win, fft, ola } = this;
    const yL = ola[0];
    const yR = ola[1];
    yL.fill(0);
    yR.fill(0);
    const scale = Math.sqrt(NFFT) / NFFT; // normalized istft, unscaled inverse FFT
    for (let t = 0; t < FRAMES; t++) {
      // pack A (left) + i·B (right) into one complex spectrum
      for (let k = 0; k < BINS; k++) {
        const idx = base + k * FRAMES + t;
        const ar = x[idx];
        const ai = k === 0 ? 0 : x[idx + plane];
        const br = x[idx + 2 * plane];
        const bi = k === 0 ? 0 : x[idx + 3 * plane];
        re[k] = ar - bi;
        im[k] = ai + br;
        if (k > 0) {
          const nk = NFFT - k;
          re[nk] = ar + bi;
          im[nk] = -ai + br;
        }
      }
      re[BINS] = 0; // padded Nyquist bin
      im[BINS] = 0;
      fft.transform(re, im, true);
      // padded frame t+2 sits at (t+2)*HOP - NFFT/2 = t*HOP in the centre-trimmed signal
      const o = t * HOP;
      for (let i = 0; i < NFFT; i++) {
        const w = win[i] * scale;
        yL[o + i] += re[i] * w;
        yR[o + i] += im[i] * w;
      }
    }
    const n = HT_SEGMENT;
    const tOff = s * 2 * n;
    const inv = this.invWsum;
    for (let j = 0; j < n; j++) {
      outL[j] = yL[PAD + j] * inv[j] + xt[tOff + j];
      outR[j] = yR[PAD + j] * inv[j] + xt[tOff + n + j];
    }
  }
}

/**
 * Separate a stereo 44.1 kHz signal. Segments of HT_SEGMENT samples overlap by `overlap` and are
 * blended with a triangular window (demucs apply.py). Finished samples stream to `opts.sink`.
 */
export async function separate(L: Float32Array, R: Float32Array, model: HtInference, opts: SeparateOptions): Promise<void> {
  const total = Math.min(L.length, R.length);
  if (total === 0) return;
  const seg = HT_SEGMENT;
  const overlap = Math.min(0.9, Math.max(0, opts.overlap ?? 0.25));
  const stride = Math.max(1, Math.floor((1 - overlap) * seg));
  const keep = opts.keep ?? HT_SOURCES.map((_, i) => i);

  const weight = new Float32Array(seg);
  const half = Math.floor(seg / 2);
  for (let i = 0; i <= half; i++) weight[i] = i + 1;
  for (let i = half + 1; i < seg; i++) weight[i] = seg - i;
  let wMax = 0;
  for (let i = 0; i < seg; i++) wMax = Math.max(wMax, weight[i]);
  for (let i = 0; i < seg; i++) weight[i] /= wMax;

  const dsp = new HtDsp();
  const mix = new Float32Array(2 * seg);
  const mixL = mix.subarray(0, seg);
  const mixR = mix.subarray(seg);
  const spec = new Float32Array(4 * BINS * FRAMES);
  const srcL = new Float32Array(seg);
  const srcR = new Float32Array(seg);
  const acc = keep.map(() => [new Float32Array(seg), new Float32Array(seg)]);
  const wsum = new Float32Array(seg);
  const flushBuf = new Float32Array(seg);

  const chunks = Math.ceil(total / stride);
  opts.onProgress?.(0, chunks);
  let done = 0;
  for (let offset = 0; offset < total; offset += stride) {
    if (opts.cancelled?.()) throw new Error('Stem separation cancelled');
    const len = Math.min(seg, total - offset);
    // centre the (possibly short) chunk in a full segment, using real neighbouring audio when present
    const delta = seg - len;
    const start = offset - Math.floor(delta / 2);
    for (let j = 0; j < seg; j++) {
      const i = start + j;
      const inside = i >= 0 && i < total;
      mixL[j] = inside ? L[i] : 0;
      mixR[j] = inside ? R[i] : 0;
    }
    dsp.spec(mixL, mixR, spec);
    const { x, xt } = await model.run(mix, spec);
    const trim = Math.floor(delta / 2);
    for (let k = 0; k < keep.length; k++) {
      dsp.ispecAdd(x, xt, keep[k], srcL, srcR);
      const [aL, aR] = acc[k];
      for (let j = 0; j < len; j++) {
        const w = weight[j];
        aL[j] += w * srcL[trim + j];
        aR[j] += w * srcR[trim + j];
      }
    }
    for (let j = 0; j < len; j++) wsum[j] += weight[j];

    // everything before the next segment's start is final
    const last = offset + stride >= total;
    const ready = last ? len : stride;
    for (let k = 0; k < keep.length; k++) {
      for (let c = 0; c < 2; c++) {
        const a = acc[k][c];
        for (let j = 0; j < ready; j++) flushBuf[j] = wsum[j] > 0 ? a[j] / wsum[j] : 0;
        opts.sink(keep[k], c, offset, flushBuf.subarray(0, ready));
        a.copyWithin(0, stride);
        a.fill(0, seg - stride);
      }
    }
    wsum.copyWithin(0, stride);
    wsum.fill(0, seg - stride);
    done++;
    opts.onProgress?.(done, chunks);
  }
}
