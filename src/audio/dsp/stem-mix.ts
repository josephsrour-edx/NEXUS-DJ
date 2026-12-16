/**
 * Real-time stem re-mixing at the source-sample level (audio thread, no allocation).
 *
 * The deck stores the original mix (float) plus vocals / drums / bass as 16-bit stems; melody is
 * the residual. With per-stem gains g = (vocals, drums, bass, melody):
 *     out = g_m·mix + Σ_{s∈v,d,b} (g_s − g_m)·stem_s
 * which is exact (all gains 1 ⇒ the untouched mix) and costs 4 reads per sample. Because both
 * the Hermite reader and the WSOLA time-stretcher are linear in the source, mixing per source
 * sample is equivalent to rendering every stem separately — at a quarter of the cost.
 *
 * Gains glide linearly over `rampSec` so mutes never click.
 */
import type { StemPcm } from '../../core/types';

const EMPTY16 = new Int16Array(0);

export class StemMix {
  /** True while the output differs from the plain mix (any gain ≠ 1, or ramping). */
  active = false;
  private loaded = false;
  // monomorphic fields for the hot path
  private v0: Int16Array = EMPTY16; private v1: Int16Array = EMPTY16;
  private d0: Int16Array = EMPTY16; private d1: Int16Array = EMPTY16;
  private b0: Int16Array = EMPTY16; private b1: Int16Array = EMPTY16;
  private length = 0;
  private scale = 0;
  /** Coefficients for the current frame. */
  cMix = 1;
  private cV = 0;
  private cD = 0;
  private cB = 0;
  readonly target = new Float64Array([1, 1, 1, 1]);
  readonly cur = new Float64Array([1, 1, 1, 1]);
  private readonly step: number;
  private ramping = false;

  constructor(outRate: number, rampSec = 0.012) {
    this.step = 1 / Math.max(1, Math.round(outRate * rampSec));
  }

  /** Attach stems (null detaches). Length must match the deck PCM; mismatches are rejected. */
  set(stems: StemPcm | null, mixLength: number): boolean {
    if (!stems || stems.L.length < 3 || stems.R.length < 3 || stems.length !== mixLength) {
      this.clear();
      return !stems;
    }
    for (let i = 0; i < 3; i++) if (stems.L[i].length < mixLength || stems.R[i].length < mixLength) { this.clear(); return false; }
    this.v0 = stems.L[0]; this.v1 = stems.R[0];
    this.d0 = stems.L[1]; this.d1 = stems.R[1];
    this.b0 = stems.L[2]; this.b1 = stems.R[2];
    this.length = mixLength;
    this.scale = stems.scale;
    this.loaded = true;
    this.ramping = true; // recompute coefficients against the new stems
    this.update();
    return true;
  }

  clear(): void {
    this.v0 = this.v1 = this.d0 = this.d1 = this.b0 = this.b1 = EMPTY16;
    this.length = 0;
    this.loaded = false;
    this.active = false;
    this.cMix = 1;
    this.cV = this.cD = this.cB = 0;
  }

  get hasStems(): boolean { return this.loaded; }

  setGains(g: ArrayLike<number>): void {
    for (let i = 0; i < 4; i++) {
      const v = g[i];
      this.target[i] = Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 1;
    }
    this.ramping = true;
    if (this.loaded) this.active = true;
  }

  /** Advance the gain ramps by one output frame. Call once per frame before reading. */
  tick(): void {
    if (!this.ramping) return;
    const t = this.target;
    const c = this.cur;
    const st = this.step;
    let moving = false;
    for (let i = 0; i < 4; i++) {
      const d = t[i] - c[i];
      if (d > st) { c[i] += st; moving = true; } else if (d < -st) { c[i] -= st; moving = true; } else c[i] = t[i];
    }
    this.ramping = moving;
    this.update();
  }

  private update(): void {
    const c = this.cur;
    const m = c[3];
    this.cMix = m;
    this.cV = (c[0] - m) * this.scale;
    this.cD = (c[1] - m) * this.scale;
    this.cB = (c[2] - m) * this.scale;
    this.active = this.loaded && (this.ramping || c[0] !== 1 || c[1] !== 1 || c[2] !== 1 || c[3] !== 1);
  }

  /** Re-mixed left sample at integer index i (caller guarantees 0 ≤ i < length). */
  l(mix: Float32Array, i: number): number {
    return mix[i] * this.cMix + this.v0[i] * this.cV + this.d0[i] * this.cD + this.b0[i] * this.cB;
  }

  r(mix: Float32Array, i: number): number {
    return mix[i] * this.cMix + this.v1[i] * this.cV + this.d1[i] * this.cD + this.b1[i] * this.cB;
  }
}
