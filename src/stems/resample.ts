/**
 * Offline band-limited resampler (Kaiser-windowed sinc, table-driven). Used to bring decoded PCM
 * to the model's 44.1 kHz and stems back to the deck's rate. Quality target: > 80 dB stop-band from the new Nyquist,
 * flat to ~19.5 kHz at 44.1 ↔ 48 kHz. Pure TS so it runs in workers and in unit tests.
 */

const ZERO_CROSSINGS = 48; // per side, at the lower Nyquist
const PHASES = 512; // table resolution between input samples
const BETA = 9.0; // Kaiser β (~ 90 dB side lobes)

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 64; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

export class Resampler {
  readonly from: number;
  readonly to: number;
  private readonly ratio: number; // input samples per output sample
  private readonly cutoff: number; // fraction of input Nyquist kept
  private readonly half: number; // kernel half-width in input samples
  private readonly table: Float32Array;

  constructor(from: number, to: number) {
    if (!(from > 0 && to > 0)) throw new Error(`Bad sample rates ${from} → ${to}`);
    this.from = from;
    this.to = to;
    this.ratio = from / to;
    // pass band to ~19.5 kHz, stop band (> 90 dB) from the new Nyquist at 44.1/48 kHz
    this.cutoff = 0.94 * Math.min(1, to / from);
    this.half = Math.ceil(ZERO_CROSSINGS / this.cutoff);
    const n = this.half * PHASES + 2;
    this.table = new Float32Array(n);
    const i0b = besselI0(BETA);
    for (let i = 0; i < n; i++) {
      const x = i / PHASES; // distance in input samples
      const u = x / this.half;
      const win = u >= 1 ? 0 : besselI0(BETA * Math.sqrt(1 - u * u)) / i0b;
      const a = Math.PI * x * this.cutoff;
      this.table[i] = win * this.cutoff * (x === 0 ? 1 : Math.sin(a) / a);
    }
  }

  outputLength(inputLength: number): number {
    return Math.max(0, Math.round((inputLength * this.to) / this.from));
  }

  /** Resample one channel. `src` may be any numeric array; `scale` multiplies the input. */
  process(src: ArrayLike<number>, out?: Float32Array, scale = 1): Float32Array {
    const n = src.length;
    const m = this.outputLength(n);
    const dst = out ?? new Float32Array(m);
    if (this.from === this.to) {
      for (let i = 0; i < m; i++) dst[i] = src[i] * scale;
      return dst;
    }
    const { table, half, ratio } = this;
    for (let j = 0; j < m; j++) {
      const t = j * ratio;
      const c = Math.floor(t);
      const frac = t - c;
      let acc = 0;
      const lo = Math.max(0, c - half + 1);
      const hi = Math.min(n - 1, c + half);
      for (let i = lo; i <= hi; i++) {
        const d = Math.abs(i - c - frac) * PHASES;
        const k = d | 0;
        const f = d - k;
        const w = table[k] + (table[k + 1] - table[k]) * f;
        acc += src[i] * w;
      }
      dst[j] = acc * scale;
    }
    return dst;
  }
}
