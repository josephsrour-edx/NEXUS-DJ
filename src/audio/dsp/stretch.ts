/**
 * WSOLA time-stretch / pitch-shift renderer with random access to the whole
 * decoded track (the deck holds all PCM, so no input FIFO is needed).
 *
 * Every hop (H output frames) a grain of N output frames is synthesised:
 * grain k reads the source starting near the transport position, at
 * `step` source frames per output frame (step = pitch ratio × srcRate/outRate),
 * and the start is refined (±S frames) to maximise the normalised
 * cross-correlation with the natural continuation of grain k-1. Periodic
 * Hann windows at 50 % overlap sum to exactly 1.
 *
 * Tempo is controlled by the caller (how fast it moves `pos`), pitch by `step`.
 * All buffers are allocated in the constructor; next() never allocates.
 */

import type { StemMix } from './stem-mix';

export interface StretchSource {
  L: Float32Array;
  R: Float32Array;
  /** Optional stem re-mixer; when active, source samples are read through it. */
  readonly stems?: StemMix;
  length: number;
  loopOn: boolean;
  loopIn: number; // frames
  loopOut: number;
}

/** 4-point, 3rd-order Hermite interpolation (x in [x0, x1)). */
export function hermite(xm1: number, x0: number, x1: number, x2: number, t: number): number {
  const c = (x1 - xm1) * 0.5;
  const v = x0 - x1;
  const w = c + v;
  const a = w + v + (x2 - x0) * 0.5;
  const b = w + a;
  return (((a * t - b) * t + c) * t) + x0;
}

const MAX_STEP = 8;

export class WsolaStretcher {
  readonly N: number;
  readonly H: number;
  readonly S: number;
  outL = 0;
  outR = 0;
  private win: Float32Array;
  private bufL: Float32Array;
  private bufR: Float32Array;
  private ref: Float32Array;
  private readIdx: number;
  private havePrev = false;
  private prevStart = 0;
  private prevStep = 1;
  private prevDir = 1;
  /** Loop wrap allowed for the grain being read (grain started inside the loop). */
  private wrapOk = false;
  private src: StretchSource | null = null;

  constructor(outRate: number) {
    // ≈46 ms grains at 44.1 kHz, scaled to the output rate (power of two not required).
    this.N = Math.max(256, Math.round((2048 * outRate) / 44100) & ~1);
    this.H = this.N >> 1;
    this.S = Math.round((512 * outRate) / 44100);
    this.win = new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.N);
    this.bufL = new Float32Array(this.N);
    this.bufR = new Float32Array(this.N);
    this.ref = new Float32Array(this.H * MAX_STEP + 8);
    this.readIdx = this.H;
  }

  setSource(src: StretchSource | null): void {
    this.src = src;
    this.hardReset();
  }

  /** Forget alignment (after a jump); the existing overlap tail cross-fades naturally into the new grain. */
  softReset(): void {
    this.havePrev = false;
  }

  hardReset(): void {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.readIdx = this.H;
    this.havePrev = false;
  }

  /** Produce one output frame into outL/outR. `pos` = transport position (source frames). */
  next(pos: number, dir: number, step: number): void {
    if (this.readIdx >= this.H) {
      this.synth(pos, dir, step > MAX_STEP ? MAX_STEP : step);
      this.readIdx = 0;
    }
    this.outL = this.bufL[this.readIdx];
    this.outR = this.bufR[this.readIdx];
    this.readIdx++;
  }

  private rawIdx(i: number): number {
    const s = this.src!;
    if (this.wrapOk) {
      const len = s.loopOut - s.loopIn;
      if (len >= 4) {
        if (i >= s.loopOut) i = s.loopIn + ((i - s.loopIn) % len);
        else if (i < s.loopIn) i = s.loopOut - ((s.loopIn - i) % len);
      }
    }
    return i;
  }

  private mono(i: number): number {
    const s = this.src!;
    i = this.rawIdx(i);
    if (i < 0 || i >= s.length) return 0;
    const m = s.stems;
    if (m && m.active) return m.l(s.L, i) + m.r(s.R, i);
    return s.L[i] + s.R[i];
  }

  private synth(pos: number, dir: number, step: number): void {
    const { N, H, bufL, bufR, win } = this;
    // shift out the finished hop
    bufL.copyWithin(0, H, N);
    bufR.copyWithin(0, H, N);
    bufL.fill(0, N - H);
    bufR.fill(0, N - H);
    const s = this.src;
    if (!s || s.length === 0) return;
    this.wrapOk = s.loopOn && pos >= s.loopIn && pos < s.loopOut;

    let start = pos;
    if (this.havePrev && this.prevDir === dir) {
      const natural = this.prevStart + dir * H * this.prevStep;
      start = pos + this.search(natural, pos, dir, step);
    }
    // overlap-add grain
    const L = s.L;
    const R = s.R;
    const len = s.length;
    const m = s.stems && s.stems.active ? s.stems : null;
    if (m) {
      this.synthStems(m, L, R, len, start, dir, step);
    } else for (let i = 0; i < N; i++) {
      const x = start + dir * i * step;
      let i0 = Math.floor(x);
      const t = x - i0;
      i0 = this.rawIdx(i0);
      const im1 = this.rawIdx(i0 - 1);
      const i1 = this.rawIdx(i0 + 1);
      const i2 = this.rawIdx(i0 + 2);
      const w = win[i];
      if (i0 >= 1 && i2 < len && im1 >= 0) {
        bufL[i] += w * hermite(L[im1], L[i0], L[i1], L[i2], t);
        bufR[i] += w * hermite(R[im1], R[i0], R[i1], R[i2], t);
      } else if (i0 >= 0 && i0 < len) {
        bufL[i] += w * L[i0];
        bufR[i] += w * R[i0];
      }
    }
    this.prevStart = start;
    this.prevStep = step;
    this.prevDir = dir;
    this.havePrev = true;
  }

  /** Grain overlap-add reading through the stem re-mixer (same maths as the plain path). */
  private synthStems(m: StemMix, L: Float32Array, R: Float32Array, len: number, start: number, dir: number, step: number): void {
    const { N, bufL, bufR, win } = this;
    for (let i = 0; i < N; i++) {
      const x = start + dir * i * step;
      let i0 = Math.floor(x);
      const t = x - i0;
      i0 = this.rawIdx(i0);
      const im1 = this.rawIdx(i0 - 1);
      const i1 = this.rawIdx(i0 + 1);
      const i2 = this.rawIdx(i0 + 2);
      const w = win[i];
      if (i0 >= 1 && i2 < len && im1 >= 0) {
        bufL[i] += w * hermite(m.l(L, im1), m.l(L, i0), m.l(L, i1), m.l(L, i2), t);
        bufR[i] += w * hermite(m.r(R, im1), m.r(R, i0), m.r(R, i1), m.r(R, i2), t);
      } else if (i0 >= 0 && i0 < len) {
        bufL[i] += w * m.l(L, i0);
        bufR[i] += w * m.r(R, i0);
      }
    }
  }

  /** Returns the integer offset (relative to `target`) that best continues `natural`. */
  private search(natural: number, target: number, dir: number, step: number): number {
    const L = Math.min(this.ref.length, Math.max(16, Math.round(this.H * step)));
    const ref = this.ref;
    const n0 = Math.round(natural);
    for (let k = 0; k < L; k++) ref[k] = this.mono(n0 + dir * k);
    const t0 = Math.round(target);
    const S = this.S;
    // coarse pass
    let best = 0;
    let bestScore = -Infinity;
    for (let off = -S; off <= S; off += 4) {
      const sc = this.score(t0 + off, dir, L, 8);
      if (sc > bestScore) { bestScore = sc; best = off; }
    }
    // fine pass
    const c0 = best;
    bestScore = -Infinity;
    for (let off = c0 - 3; off <= c0 + 3; off++) {
      if (off < -S || off > S) continue;
      const sc = this.score(t0 + off, dir, L, 2);
      if (sc > bestScore) { bestScore = sc; best = off; }
    }
    return best + (t0 - target);
  }

  private score(c: number, dir: number, L: number, stride: number): number {
    const ref = this.ref;
    let xy = 0;
    let yy = 1e-9;
    for (let k = 0; k < L; k += stride) {
      const y = this.mono(c + dir * k);
      xy += ref[k] * y;
      yy += y * y;
    }
    return xy / Math.sqrt(yy);
  }
}
