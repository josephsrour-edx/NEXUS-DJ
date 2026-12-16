/**
 * Radix-2 FFTs (pure TS, allocation-free after construction).
 * - `FFT`: in-place complex transform of size n (power of two).
 * - `RealFFT`: n-point real transform computed with an n/2 complex FFT.
 */

export function isPow2(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export class FFT {
  readonly n: number;
  private readonly rev: Uint32Array;
  private readonly cosT: Float64Array;
  private readonly sinT: Float64Array;

  constructor(n: number) {
    if (!isPow2(n)) throw new Error(`FFT size must be a power of two, got ${n}`);
    this.n = n;
    this.rev = new Uint32Array(n);
    let bits = 0;
    while (1 << bits < n) bits++;
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    const h = Math.max(1, n >> 1);
    this.cosT = new Float64Array(h);
    this.sinT = new Float64Array(h);
    for (let i = 0; i < h; i++) {
      this.cosT[i] = Math.cos((2 * Math.PI * i) / n);
      this.sinT[i] = Math.sin((2 * Math.PI * i) / n);
    }
  }

  /** In-place forward transform (sign -1). Pass inverse=true for the unscaled inverse. */
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.n;
    const rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? -1 : 1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const c = this.cosT[k];
          const s = sgn * this.sinT[k];
          const a = i + j;
          const b = a + half;
          const xr = re[b];
          const xi = im[b];
          // multiply by e^{-i theta} (forward) : (c - i s)
          const tr = xr * c + xi * s;
          const ti = xi * c - xr * s;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
}

/** Real-input FFT of size n using one complex FFT of size n/2. */
export class RealFFT {
  readonly n: number;
  private readonly half: number;
  private readonly fft: FFT;
  private readonly zr: Float64Array;
  private readonly zi: Float64Array;
  private readonly wc: Float64Array;
  private readonly ws: Float64Array;

  constructor(n: number) {
    if (!isPow2(n) || n < 4) throw new Error(`RealFFT size must be a power of two >= 4, got ${n}`);
    this.n = n;
    this.half = n >> 1;
    this.fft = new FFT(this.half);
    this.zr = new Float64Array(this.half);
    this.zi = new Float64Array(this.half);
    this.wc = new Float64Array(this.half + 1);
    this.ws = new Float64Array(this.half + 1);
    for (let k = 0; k <= this.half; k++) {
      this.wc[k] = Math.cos((2 * Math.PI * k) / n);
      this.ws[k] = Math.sin((2 * Math.PI * k) / n);
    }
  }

  /**
   * Forward transform of x[0..n) (values beyond x.length are treated as 0).
   * Writes bins 0..n/2 into outRe/outIm (length >= n/2+1).
   */
  forward(x: ArrayLike<number>, outRe: Float64Array, outIm: Float64Array): void {
    const h = this.half;
    const zr = this.zr;
    const zi = this.zi;
    const len = x.length;
    for (let k = 0; k < h; k++) {
      const i0 = 2 * k;
      zr[k] = i0 < len ? x[i0] : 0;
      zi[k] = i0 + 1 < len ? x[i0 + 1] : 0;
    }
    this.fft.transform(zr, zi);
    for (let k = 0; k <= h; k++) {
      const a = k === h ? 0 : k;
      const m = k === 0 ? 0 : h - k;
      const er = 0.5 * (zr[a] + zr[m]);
      const ei = 0.5 * (zi[a] - zi[m]);
      const or = 0.5 * (zi[a] + zi[m]);
      const oi = -0.5 * (zr[a] - zr[m]);
      const c = this.wc[k];
      const s = this.ws[k];
      outRe[k] = er + or * c + oi * s;
      outIm[k] = ei + oi * c - or * s;
    }
  }
}

/** Periodic Hann window. */
export function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}
