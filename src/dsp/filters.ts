/**
 * IIR filters for offline analysis (pure TS, Direct Form I with float64 state).
 */

/** Normalised biquad coefficients (a0 = 1). */
export interface Biquad {
  b0: number; b1: number; b2: number; a1: number; a2: number;
}

const BUTTER_Q = Math.SQRT1_2;

/**
 * IIR states decaying through digital silence reach subnormal floats, which
 * are ~10-100x slower on x86. Hot loops periodically flush states below this.
 */
export const DENORMAL = 1e-30;
export const tiny = (v: number) => v < DENORMAL && v > -DENORMAL;

/** RBJ cookbook low-pass. */
export function lowpass(fc: number, sr: number, q = BUTTER_Q): Biquad {
  const w = (2 * Math.PI * fc) / sr;
  const cw = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return { b0: (1 - cw) / 2 / a0, b1: (1 - cw) / a0, b2: (1 - cw) / 2 / a0, a1: (-2 * cw) / a0, a2: (1 - alpha) / a0 };
}

/** RBJ cookbook high-pass. */
export function highpass(fc: number, sr: number, q = BUTTER_Q): Biquad {
  const w = (2 * Math.PI * fc) / sr;
  const cw = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return { b0: (1 + cw) / 2 / a0, b1: -(1 + cw) / a0, b2: (1 + cw) / 2 / a0, a1: (-2 * cw) / a0, a2: (1 - alpha) / a0 };
}

/**
 * ITU-R BS.1770-4 K-weighting (stage 1 high-shelf + stage 2 RLB high-pass),
 * re-derived for any sample rate (same analog prototype as libebur128). At
 * 48 kHz these reproduce the coefficients tabulated in the standard.
 */
export function kWeighting(sr: number): [Biquad, Biquad] {
  let f0 = 1681.974450955533;
  const G = 3.999843853973347;
  let Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / sr);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf: Biquad = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / sr);
  a0 = 1 + K / Q + K * K;
  const hp: Biquad = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  return [shelf, hp];
}

/** Magnitude response of a biquad at frequency f. */
export function biquadGain(c: Biquad, f: number, sr: number): number {
  const w = (2 * Math.PI * f) / sr;
  const cr = Math.cos(w), ci = -Math.sin(w);
  const c2r = Math.cos(2 * w), c2i = -Math.sin(2 * w);
  const nr = c.b0 + c.b1 * cr + c.b2 * c2r;
  const ni = c.b1 * ci + c.b2 * c2i;
  const dr = 1 + c.a1 * cr + c.a2 * c2r;
  const di = c.a1 * ci + c.a2 * c2i;
  return Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
}

/**
 * Filters `x` through a cascade of biquads into `out` (may alias x).
 * State is local: each call starts from rest.
 */
export function filterCascade(x: ArrayLike<number>, out: Float32Array, stages: Biquad[]): Float32Array {
  const n = x.length;
  if (out !== x) for (let i = 0; i < n; i++) out[i] = x[i];
  for (const c of stages) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const { b0, b1, b2, a1, a2 } = c;
    for (let i = 0; i < n; i++) {
      const xi = out[i];
      const y = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = y;
      out[i] = y;
      if ((i & 63) === 0 && tiny(y1) && tiny(y2)) { y1 = 0; y2 = 0; }
    }
  }
  return out;
}

/** Linkwitz-Riley 4th order = two cascaded Butterworth 2nd order sections. */
export function lr4Lowpass(fc: number, sr: number): Biquad[] {
  const c = lowpass(fc, sr);
  return [c, c];
}
export function lr4Highpass(fc: number, sr: number): Biquad[] {
  const c = highpass(fc, sr);
  return [c, c];
}

/** Mono downmix of 1..n channels (average). */
export function mixToMono(channels: Float32Array[], length: number): Float32Array {
  if (channels.length === 1) return channels[0].subarray(0, length);
  const out = new Float32Array(length);
  const g = 1 / channels.length;
  for (const ch of channels) for (let i = 0; i < length; i++) out[i] += ch[i] * g;
  return out;
}

/**
 * Anti-aliased integer-factor decimation to roughly `targetRate` (never
 * below it) of the mono mix of `channels`. Uses an 8th-order Butterworth
 * low-pass (4 cascaded biquads, unrolled) at 0.8 x the new Nyquist, applied
 * at the source rate.
 */
export function decimateMix(channels: Float32Array[], length: number, sr: number, targetRate: number): { y: Float32Array; sr: number } {
  const d = Math.max(1, Math.floor(sr / targetRate));
  if (d === 1) return { y: mixToMono(channels, length).slice(), sr };
  const newSr = sr / d;
  const fc = 0.4 * newSr;
  const [c1, c2, c3, c4] = [0.5098, 0.6013, 0.9, 2.5629].map((q) => lowpass(fc, sr, q)); // 8th-order Butterworth pole Qs
  const n = Math.floor(length / d);
  const y = new Float32Array(n);
  const A = channels[0];
  const B = channels.length > 1 ? channels[1] : channels[0];
  const extra = channels.slice(2);
  const g = 1 / Math.max(1, channels.length === 1 ? 2 : channels.length);
  let a1 = 0, a2 = 0, a3 = 0, a4 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, e1 = 0, e2 = 0, e3 = 0, e4 = 0, f1 = 0, f2 = 0, f3 = 0, f4 = 0;
  let k = 0;
  const N = n * d;
  for (let i = 0; i < N; i++) {
    let v = A[i] + B[i];
    for (let j = 0; j < extra.length; j++) v += extra[j][i];
    v *= g;
    let o = c1.b0 * v + c1.b1 * a1 + c1.b2 * a2 - c1.a1 * a3 - c1.a2 * a4;
    a2 = a1; a1 = v; a4 = a3; a3 = o; v = o;
    o = c2.b0 * v + c2.b1 * b1 + c2.b2 * b2 - c2.a1 * b3 - c2.a2 * b4;
    b2 = b1; b1 = v; b4 = b3; b3 = o; v = o;
    o = c3.b0 * v + c3.b1 * e1 + c3.b2 * e2 - c3.a1 * e3 - c3.a2 * e4;
    e2 = e1; e1 = v; e4 = e3; e3 = o; v = o;
    o = c4.b0 * v + c4.b1 * f1 + c4.b2 * f2 - c4.a1 * f3 - c4.a2 * f4;
    f2 = f1; f1 = v; f4 = f3; f3 = o;
    if (i % d === 0) y[k++] = o;
    if ((i & 63) === 0) {
      if (tiny(a3) && tiny(a4)) a3 = a4 = 0;
      if (tiny(b3) && tiny(b4)) b3 = b4 = 0;
      if (tiny(e3) && tiny(e4)) e3 = e4 = 0;
      if (tiny(f3) && tiny(f4)) f3 = f4 = 0;
    }
  }
  return { y, sr: newSr };
}

/** Decimate a mono signal (see decimateMix). */
export function decimate(x: Float32Array, sr: number, targetRate: number): { y: Float32Array; sr: number } {
  return decimateMix([x], x.length, sr, targetRate);
}
