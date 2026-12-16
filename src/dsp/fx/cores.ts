/**
 * Pure DSP cores for the worklet-based beat FX. They allocate only in their
 * constructors; `process()` is allocation-free so the same code runs inside
 * AudioWorkletProcessor.process() and in Node unit tests.
 *
 * Common signature: process(inL, inR, outL, outR, n) with block parameters
 * set beforehand through plain fields (already k-rate from AudioParams);
 * all audible parameter changes are smoothed per sample here.
 */

/** One-pole smoothing coefficient for a time constant (s) at sample rate sr. */
export function smoothCoef(tau: number, sr: number): number {
  return tau <= 0 ? 0 : Math.exp(-1 / (tau * sr));
}

/**
 * Beat roll: on activation, records `loopSec` of the input (passing it
 * through), then repeats that slice until deactivated. Loop length changes
 * apply at the next loop boundary (shorter, or back up to the recorded
 * length); each repeat can decay. 4 ms fades at the loop seam avoid clicks.
 */
export class RollCore {
  active = false;
  loopSec = 0.5;
  decay = 0; // 0..1 attenuation per repeat
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly max: number;
  private wasActive = false;
  private pos = 0; // position inside the loop
  private len = 0; // current loop length (samples)
  private recorded = 0;
  private gain = 1;
  private fade = 0; // output gain (smoothed on/off)
  private readonly fadeK: number;
  private readonly xf: number;

  constructor(private readonly sr: number, maxSec = 16) {
    this.max = Math.ceil(maxSec * sr);
    this.bufL = new Float32Array(this.max);
    this.bufR = new Float32Array(this.max);
    this.fadeK = smoothCoef(0.003, sr);
    this.xf = Math.max(1, Math.round(0.004 * sr));
  }

  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    if (this.active && !this.wasActive) {
      this.pos = 0; this.recorded = 0; this.gain = 1;
      this.len = Math.max(this.xf * 2, Math.min(this.max, Math.round(this.loopSec * this.sr)));
    }
    this.wasActive = this.active;
    const target = this.active ? 1 : 0;
    for (let i = 0; i < n; i++) {
      this.fade = target + (this.fade - target) * this.fadeK;
      const xl = inL[i], xr = inR[i];
      if (this.fade < 1e-4 && !this.active) { outL[i] = xl; outR[i] = xr; continue; }
      let yl: number, yr: number;
      const xf = this.xf;
      if (this.recorded < this.len) {
        // first pass: record and play live; fade out the last xf samples into the seam
        this.bufL[this.recorded] = xl; this.bufR[this.recorded] = xr;
        const rem = this.len - this.recorded;
        const g = rem < xf ? rem / xf : 1;
        yl = xl * g; yr = xr * g;
        this.recorded++;
      } else {
        const p = this.pos;
        const e = p < xf ? p / xf : this.len - p < xf ? (this.len - p) / xf : 1;
        const g = this.gain * e;
        yl = this.bufL[p] * g; yr = this.bufR[p] * g;
        this.pos++;
        if (this.pos >= this.len) {
          this.pos = 0;
          this.gain *= 1 - this.decay;
          const want = Math.max(xf * 2, Math.min(this.recorded, Math.round(this.loopSec * this.sr)));
          if (want !== this.len) this.len = want;
        }
      }
      // mix toward live input when releasing
      outL[i] = xl + (yl - xl) * this.fade;
      outR[i] = xr + (yr - xr) * this.fade;
    }
  }

}

/**
 * Trans (beat-synced gate): square gate with period `periodSec`, open for
 * `duty` of each period, phase reset on activation, edges smoothed with a
 * one-pole of `smoothMs`. Inactive = transparent.
 */
export class GateCore {
  active = false;
  periodSec = 0.25;
  duty = 0.5;
  smoothMs = 2;
  private wasActive = false;
  private phase = 0;
  private g = 1;

  constructor(private readonly sr: number) {}

  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    if (this.active && !this.wasActive) this.phase = 0;
    this.wasActive = this.active;
    const inc = 1 / Math.max(64, this.periodSec * this.sr);
    const k = smoothCoef(Math.max(0.0002, this.smoothMs / 1000), this.sr);
    const duty = this.duty < 0.02 ? 0.02 : this.duty > 0.98 ? 0.98 : this.duty;
    for (let i = 0; i < n; i++) {
      const target = !this.active || this.phase < duty ? 1 : 0;
      this.g = target + (this.g - target) * k;
      this.phase += inc;
      if (this.phase >= 1) this.phase -= 1;
      outL[i] = inL[i] * this.g;
      outR[i] = inR[i] * this.g;
    }
  }
}

/**
 * Tape-stop brake: a ring buffer always records the input; on activation the
 * read head starts at the write head and advances at a rate falling from 1
 * to 0 over `stopSec` (shape: rate = (1 − t/T)^curveExp). Inactive = live.
 */
export class BrakeCore {
  active = false;
  stopSec = 1;
  curve = 0.5; // 0 = linear .. 1 = late, steep stop
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly size: number;
  private w = 0;
  private r = 0;
  private t = 0;
  private wasActive = false;
  private mix = 0;
  private readonly mixK: number;

  constructor(private readonly sr: number, maxSec = 8) {
    this.size = Math.ceil(maxSec * sr) + 4;
    this.bufL = new Float32Array(this.size);
    this.bufR = new Float32Array(this.size);
    this.mixK = smoothCoef(0.004, sr);
  }

  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    if (this.active && !this.wasActive) { this.r = this.w; this.t = 0; }
    this.wasActive = this.active;
    const T = Math.max(0.02, this.stopSec) * this.sr;
    const ex = 1 + this.curve * 2;
    const target = this.active ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const xl = inL[i], xr = inR[i];
      this.bufL[this.w] = xl; this.bufR[this.w] = xr;
      this.w = this.w + 1 >= this.size ? 0 : this.w + 1;
      this.mix = target + (this.mix - target) * this.mixK;
      let yl = 0, yr = 0;
      if (this.active || this.mix > 1e-4) {
        const rem = 1 - this.t / T;
        const rate = rem > 0 ? Math.pow(rem, ex) : 0;
        const i0 = Math.floor(this.r);
        const f = this.r - i0;
        const a = i0 % this.size, b = (i0 + 1) % this.size;
        // fade out the last 5 % of the stop to avoid a DC step
        const g = rem > 0.05 ? 1 : rem > 0 ? rem / 0.05 : 0;
        yl = (this.bufL[a] * (1 - f) + this.bufL[b] * f) * g;
        yr = (this.bufR[a] * (1 - f) + this.bufR[b] * f) * g;
        this.r += rate;
        if (this.r >= this.size) this.r -= this.size;
        this.t++;
      }
      outL[i] = xl + (yl - xl) * this.mix;
      outR[i] = xr + (yr - xr) * this.mix;
    }
  }
}

/**
 * Bit crusher: sample-and-hold downsampling by `factor` (fractional, so it
 * sweeps smoothly) and quantisation to `bits` (continuous) — both smoothed.
 */
export class CrushCore {
  bits = 8;
  factor = 4;
  private sBits = 8;
  private sFactor = 4;
  private acc = 0;
  private holdL = 0;
  private holdR = 0;
  private readonly k: number;

  constructor(sr: number) { this.k = smoothCoef(0.02, sr); }

  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      this.sBits = this.bits + (this.sBits - this.bits) * this.k;
      this.sFactor = this.factor + (this.sFactor - this.factor) * this.k;
      if (Math.abs(this.sBits - this.bits) < 1e-4) this.sBits = this.bits;
      if (Math.abs(this.sFactor - this.factor) < 1e-4) this.sFactor = this.factor;
      this.acc += 1;
      if (this.acc >= this.sFactor) {
        this.acc -= this.sFactor;
        const steps = Math.pow(2, Math.max(1, this.sBits) - 1);
        this.holdL = Math.round(inL[i] * steps) / steps;
        this.holdR = Math.round(inR[i] * steps) / steps;
      }
      outL[i] = this.holdL;
      outR[i] = this.holdR;
    }
  }
}

/**
 * Two-tap granular pitch shifter (delay-line based, Hann crossfade between
 * taps); ratio > 1 raises pitch. Mono, allocation-free.
 */
export class PitchShifter {
  ratio = 1;
  private readonly buf: Float32Array;
  private readonly size: number;
  private w = 0;
  private phase = 0;
  private readonly win: number;

  constructor(sr: number, windowSec = 0.06) {
    this.win = Math.max(64, Math.round(windowSec * sr));
    this.size = this.win * 4;
    this.buf = new Float32Array(this.size);
  }

  tick(x: number): number {
    this.buf[this.w] = x;
    // delay of each tap shrinks (ratio > 1) or grows over a window
    this.phase += (1 - this.ratio) / this.win;
    if (this.phase >= 1) this.phase -= 1;
    if (this.phase < 0) this.phase += 1;
    let y = 0;
    for (let k = 0; k < 2; k++) {
      let p = this.phase + k * 0.5;
      if (p >= 1) p -= 1;
      const d = p * this.win + 1;
      let rp = this.w - d;
      if (rp < 0) rp += this.size;
      const i0 = Math.floor(rp);
      const f = rp - i0;
      const v = this.buf[i0 % this.size] * (1 - f) + this.buf[(i0 + 1) % this.size] * f;
      const g = Math.sin(Math.PI * p);
      y += v * g * g;
    }
    this.w = this.w + 1 >= this.size ? 0 : this.w + 1;
    return y;
  }
}

/**
 * Spiral: echo whose feedback path is pitch-shifted upward by `semitones`, so
 * each repeat climbs. Delay time is smoothed (≈ 50 ms) to avoid jumps.
 * Output is wet only (the echoes).
 */
export class SpiralCore {
  delaySec = 0.375;
  feedback = 0.6;
  semitones = 2;
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly size: number;
  private readonly psL: PitchShifter;
  private readonly psR: PitchShifter;
  private w = 0;
  private d: number;
  private fb = 0.6;
  private readonly k: number;

  constructor(private readonly sr: number, maxSec = 8) {
    this.size = Math.ceil(maxSec * sr) + 4;
    this.bufL = new Float32Array(this.size);
    this.bufR = new Float32Array(this.size);
    this.psL = new PitchShifter(sr);
    this.psR = new PitchShifter(sr);
    this.d = this.delaySec * sr;
    this.k = smoothCoef(0.05, sr);
  }

  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    const ratio = Math.pow(2, this.semitones / 12);
    this.psL.ratio = ratio; this.psR.ratio = ratio;
    const target = Math.min(this.size - 4, Math.max(1, this.delaySec * this.sr));
    const fbT = Math.min(0.98, Math.max(0, this.feedback));
    for (let i = 0; i < n; i++) {
      this.d = target + (this.d - target) * this.k;
      this.fb = fbT + (this.fb - fbT) * this.k;
      let rp = this.w - this.d;
      if (rp < 0) rp += this.size;
      const i0 = Math.floor(rp);
      const f = rp - i0;
      const a = i0 % this.size, b = (i0 + 1) % this.size;
      const yl = this.bufL[a] * (1 - f) + this.bufL[b] * f;
      const yr = this.bufR[a] * (1 - f) + this.bufR[b] * f;
      // soft-clip the loop to keep it bounded
      const fl = Math.tanh(inL[i] + this.fb * this.psL.tick(yl));
      const fr = Math.tanh(inR[i] + this.fb * this.psR.tick(yr));
      this.bufL[this.w] = fl; this.bufR[this.w] = fr;
      this.w = this.w + 1 >= this.size ? 0 : this.w + 1;
      outL[i] = yl;
      outR[i] = yr;
    }
  }
}
