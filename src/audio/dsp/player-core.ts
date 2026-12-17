/**
 * Deck playback DSP core — plain class, no Web Audio dependencies, so it runs
 * (and is unit-tested) in Node. Wrapped by deck.worklet.ts.
 *
 * Responsibilities (per output frame): transport speed (tempo, reverse,
 * motor ramps for brake / vinyl start, spin-back, jog bend, scratch),
 * sample-accurate loops, slip shadow playhead, censor, de-click cross-fades,
 * and rendering through either 4-point Hermite resampling or the WSOLA
 * time-stretcher (key lock / key shift).
 *
 * Nothing in process() allocates.
 */
import type { JogMode, StemPcm } from '../../core/types';
import { WsolaStretcher, hermite, type StretchSource } from './stretch';
import { StemMix } from './stem-mix';

const EMPTY = new Float32Array(0);

export const SLIP_TOUCH = 1;
export const SLIP_LOOP = 2;
export const SLIP_REVERSE = 4;
export const SLIP_CENSOR = 8; // forced
export const SLIP_HOLD = 16; // forced (loop roll, hot-cue slip)

/** 33⅓ rpm: one platter revolution = 1.8 s of audio. */
export const SECONDS_PER_REV = 1.8;
/** Search (shift+jog): seconds of track per revolution. */
export const SEARCH_SECONDS_PER_REV = 10;

/** Remove float noise from seconds→frames conversion so grid-exact loops wrap bit-exactly. */
function snapFrame(f: number): number {
  const r = Math.round(f);
  return Math.abs(f - r) < 1e-6 ? r : f;
}

export class PlayerCore implements StretchSource {
  readonly outRate: number;
  L: Float32Array = EMPTY;
  R: Float32Array = EMPTY;
  length = 0;
  srcRate = 44100;
  ratio = 1;

  pos = 0;
  /** Last applied speed (source frames per output frame, signed). */
  speed = 0;
  playing = false;
  motor = 0;
  private upRate = 1; // motor increment per frame
  private downRate = 1;
  private defaultDownRate = 1;
  startTimeSec = 0;
  stopTimeSec = 0;
  spinning = false;
  private spinVel = 0;
  private spinInc = 0;

  tempo = 1;
  reverse = false;
  censor = false;
  keyLock = false;
  keyShift = 0;
  private pitchRatio = 1;

  loopOn = false;
  loopIn = 0;
  loopOut = 0;
  /**
   * Cross-fade length at loop wrap (frames). 0 = hard, bit-exact wrap. 64 frames (≈ 1.5 ms): the
   * incoming audio still starts exactly at the loop-in point at the wrap instant (sample-accurate);
   * the outgoing audio just fades out over 1.5 ms instead of being cut. Measured on real music
   * (tests/unit/audio/loop-seam.test.ts): with 4 frames the seam carried 13–25× the normal
   * high-frequency energy (an audible click on every wrap); with 64 frames it is ≈ 1.5×.
   */
  loopXfade = 64;
  seekXfade = 128;

  slipEnabled = false;
  private slipReasons = 0;
  shadowActive = false;
  shadow = 0;

  jogMode: JogMode = 'vinyl';
  touched = false;
  private scrubPending = false;
  private scratchTarget = 0;
  private scratchVel = 0;
  private jogBend = 0;

  private xfOld = 0;
  private xfRemain = 0;
  private xfLen = 1;

  private blend = 0;
  private readonly blendStep: number;
  /**
   * Output gate: 1 while the playhead moves, ramps to 0 over ~3 ms once it is stationary,
   * so a paused / held deck outputs silence instead of the DC value of the sample under the
   * playhead. Opens instantly (no fade-in) so starts are sample-exact.
   */
  private gate = 0;
  private readonly gateStep: number;
  readonly stretcher: WsolaStretcher;
  /** Stem re-mixer (inactive = plain mix, zero overhead beyond one flag test). */
  readonly stems: StemMix;

  endedCount = 0;
  peak = 0;
  stretchAudible = false;

  constructor(outRate: number) {
    this.outRate = outRate;
    this.stretcher = new WsolaStretcher(outRate);
    this.stems = new StemMix(outRate);
    this.blendStep = 1 / Math.round(outRate * 0.006);
    this.gateStep = 1 / Math.round(outRate * 0.003);
    this.setStartTime(0);
    this.setStopTime(0);
  }

  // ───────── loading ─────────
  load(L: Float32Array, R: Float32Array, length: number, srcRate: number, posSec = 0): void {
    this.stems.clear(); // stems belong to the previous track
    this.L = L;
    this.R = R;
    this.length = length;
    this.srcRate = srcRate;
    this.ratio = srcRate / this.outRate;
    this.pos = Math.max(0, Math.min(length, posSec * srcRate));
    this.playing = false;
    this.motor = 0;
    this.spinning = false;
    this.loopOn = false;
    this.slipReasons = 0;
    this.shadowActive = false;
    this.xfRemain = 0;
    this.scrubPending = false;
    this.scratchVel = 0;
    this.jogBend = 0;
    this.blend = 0;
    this.stretcher.setSource(this);
  }

  unload(): void {
    this.stems.clear();
    this.L = EMPTY;
    this.R = EMPTY;
    this.length = 0;
    this.pos = 0;
    this.playing = false;
    this.motor = 0;
    this.loopOn = false;
    this.stretcher.setSource(null);
  }

  // ───────── transport ─────────
  setPlaying(on: boolean): void {
    if (on === this.playing && !this.spinning) return;
    if (on && this.length === 0) return;
    this.spinning = false;
    this.playing = on;
    if (on) {
      this.downRate = this.defaultDownRate;
      if (this.upRate >= 1) this.motor = 1;
      if (this.pos >= this.length && !this.isReverse()) this.pos = 0;
    } else if (this.downRate >= 1) {
      this.motor = 0;
    }
  }

  setStartTime(sec: number): void {
    this.startTimeSec = Math.max(0, sec);
    this.upRate = sec > 0 ? 1 / (sec * this.outRate) : 1;
  }

  setStopTime(sec: number): void {
    this.stopTimeSec = Math.max(0, sec);
    this.defaultDownRate = sec > 0 ? 1 / (sec * this.outRate) : 1;
    this.downRate = this.defaultDownRate;
  }

  /** Motor brake: decelerate to a stop over `sec`. */
  brake(sec: number): void {
    if (!this.playing && this.motor === 0) return;
    this.playing = false;
    this.downRate = sec > 0 ? 1 / (sec * this.outRate) : 1;
    if (this.downRate >= 1) this.motor = 0;
  }

  /** Spin-back: fast reverse spin that decays to a stop over `sec`. */
  spinback(sec: number): void {
    if (this.length === 0) return;
    const v0 = 3 * this.ratio;
    this.spinning = true;
    this.spinVel = -v0;
    this.spinInc = v0 / (Math.max(0.05, sec) * this.outRate);
    this.playing = false;
  }

  seek(sec: number, instant = false): void {
    this.jumpTo(sec * this.srcRate, instant ? 0 : this.seekXfade);
  }
  seekRel(sec: number): void {
    this.jumpTo(this.pos + sec * this.srcRate, this.seekXfade);
    if (this.shadowActive) this.shadow += sec * this.srcRate; // relative moves (sync/beatjump) also move the shadow
  }

  setTempo(rate: number): void {
    this.tempo = rate > 0 && isFinite(rate) ? rate : 1;
  }

  setReverse(on: boolean): void {
    this.reverse = on;
    this.setSlipReason(SLIP_REVERSE, on);
  }

  setCensor(on: boolean): void {
    this.censor = on;
    this.setSlipReason(SLIP_CENSOR, on);
  }

  setKeyLock(on: boolean): void { this.keyLock = on; }
  setKeyShift(semi: number): void {
    this.keyShift = semi;
    this.pitchRatio = Math.pow(2, semi / 12);
  }

  // ───────── loops ─────────
  setLoop(inSec: number, outSec: number, active: boolean, jumpInside = false): void {
    const i = snapFrame(inSec * this.srcRate);
    const o = snapFrame(outSec * this.srcRate);
    if (!(o > i)) return;
    this.loopIn = i;
    this.loopOut = o;
    this.loopOn = active;
    this.setSlipReason(SLIP_LOOP, active);
    if (active && jumpInside && (this.pos < i || this.pos >= o)) {
      const len = o - i;
      let p = this.pos;
      if (p >= o) p = i + ((p - i) % len);
      else p = i;
      this.jumpTo(p, this.loopXfade);
    }
  }

  exitLoop(): void {
    this.loopOn = false;
    this.setSlipReason(SLIP_LOOP, false);
  }

  // ───────── slip ─────────
  setSlip(on: boolean): void {
    this.slipEnabled = on;
    this.updateSlip();
  }
  setSlipHold(on: boolean): void { this.setSlipReason(SLIP_HOLD, on); }
  slipReturn(): void {
    if (this.shadowActive) {
      this.shadowActive = false;
      this.jumpTo(this.shadow, this.seekXfade);
    }
  }
  private setSlipReason(bit: number, on: boolean): void {
    this.slipReasons = on ? this.slipReasons | bit : this.slipReasons & ~bit;
    this.updateSlip();
  }
  private updateSlip(): void {
    const r = this.slipReasons;
    const active = (this.slipEnabled && (r & (SLIP_TOUCH | SLIP_LOOP | SLIP_REVERSE)) !== 0) || (r & (SLIP_CENSOR | SLIP_HOLD)) !== 0;
    if (active && !this.shadowActive) {
      this.shadow = this.pos;
      this.shadowActive = true;
    } else if (!active && this.shadowActive) {
      this.slipReturn();
    }
  }

  // ───────── jog ─────────
  setJogMode(m: JogMode): void { this.jogMode = m; }

  jogTouch(on: boolean): void {
    if (on === this.touched) return;
    this.touched = on;
    if (this.jogMode === 'vinyl') {
      if (on) {
        this.scratchTarget = this.pos;
        this.scratchVel = this.speed;
      } else {
        this.scrubPending = !this.playing; // let a paused scrub settle
        if (this.playing && this.upRate < 1) this.motor = 0; // restart with vinyl start ramp
      }
      this.setSlipReason(SLIP_TOUCH, on);
    }
  }

  jogTurn(revs: number): void {
    if (this.length === 0) return;
    const scrub = (this.jogMode === 'vinyl' && this.touched) || (!this.playing && this.motor === 0 && !this.spinning);
    if (scrub) {
      if (!this.touched && !this.scrubPending) {
        this.scratchTarget = this.pos;
        this.scratchVel = 0;
      }
      this.scrubPending = true;
      this.scratchTarget += revs * SECONDS_PER_REV * this.srcRate;
    } else {
      // platter edge / CDJ jog wheel: temporary pitch bend
      const b = this.jogBend + revs * 2;
      this.jogBend = b > 0.9 ? 0.9 : b < -0.9 ? -0.9 : b;
    }
  }

  jogSearch(revs: number): void {
    if (this.length === 0) return;
    this.jumpTo(this.pos + revs * SEARCH_SECONDS_PER_REV * this.srcRate, this.seekXfade);
  }

  // ───────── internals ─────────
  private isReverse(): boolean { return this.reverse !== this.censor; }

  private jumpTo(p: number, xf: number): void {
    if (p < 0) p = 0;
    if (p > this.length) p = this.length;
    if (xf > 0 && (this.playing || this.motor > 0 || this.scrubPending || this.touched)) {
      this.xfOld = this.pos;
      this.xfRemain = xf;
      this.xfLen = xf;
    } else {
      this.xfRemain = 0;
    }
    this.pos = p;
    if (this.touched || this.scrubPending) this.scratchTarget += p - this.xfOld;
    this.stretcher.softReset();
  }

  private readL = 0;
  private readR = 0;
  private read(x: number): void {
    const len = this.length;
    const i0 = Math.floor(x);
    const t = x - i0;
    if (i0 < 0 || i0 >= len) { this.readL = 0; this.readR = 0; return; }
    const L = this.L;
    const R = this.R;
    const im1 = i0 > 0 ? i0 - 1 : 0;
    const i1 = i0 + 1 < len ? i0 + 1 : i0;
    const i2 = i0 + 2 < len ? i0 + 2 : i1;
    const m = this.stems;
    if (m.active) {
      this.readL = hermite(m.l(L, im1), m.l(L, i0), m.l(L, i1), m.l(L, i2), t);
      this.readR = hermite(m.r(R, im1), m.r(R, i0), m.r(R, i1), m.r(R, i2), t);
      return;
    }
    this.readL = hermite(L[im1], L[i0], L[i1], L[i2], t);
    this.readR = hermite(R[im1], R[i0], R[i1], R[i2], t);
  }

  /** Attach stems for the loaded track (must match its length). Returns false if rejected. */
  setStems(stems: StemPcm | null): boolean {
    return this.stems.set(stems, this.length);
  }

  /** Render n frames. Never allocates. */
  process(outL: Float32Array, outR: Float32Array, n: number): void {
    if (this.length === 0) {
      for (let i = 0; i < n; i++) { outL[i] = 0; outR[i] = 0; }
      this.speed = 0;
      return;
    }
    // per-block scratch velocity targets
    const scrubbing = (this.jogMode === 'vinyl' && this.touched) || this.scrubPending;
    let vA = this.scratchVel;
    let vB = vA;
    if (scrubbing) {
      const err = this.scratchTarget - this.pos;
      const desired = err / (0.012 * this.outRate);
      vB = vA + (desired - vA) * 0.5;
      if (!this.touched && Math.abs(err) < 0.5 && Math.abs(vB) < 1e-3) { this.scrubPending = false; vB = 0; }
      this.scratchVel = vB;
    }
    // jog bend decays (τ ≈ 80 ms)
    const bend = this.jogBend;
    this.jogBend *= Math.exp(-n / (0.08 * this.outRate));
    if (Math.abs(this.jogBend) < 1e-4) this.jogBend = 0;

    const dir = this.isReverse() ? -1 : 1;
    const useStretchBase = (this.keyLock || this.keyShift !== 0) && !scrubbing;
    let peak = this.peak;
    let stretchAudible = false;

    const stems = this.stems;
    for (let i = 0; i < n; i++) {
      stems.tick();
      let v: number;
      if (scrubbing) {
        v = vA + ((vB - vA) * (i + 1)) / n;
      } else if (this.spinning) {
        v = this.spinVel;
        this.spinVel += this.spinInc;
        if (this.spinVel >= 0) {
          this.spinning = false;
          this.motor = 0;
          v = 0;
        }
      } else {
        if (this.playing) {
          if (this.motor < 1) { this.motor += this.upRate; if (this.motor > 1) this.motor = 1; }
        } else if (this.motor > 0) {
          this.motor -= this.downRate;
          if (this.motor < 0) this.motor = 0;
        }
        v = this.motor * dir * this.tempo * (1 + bend) * this.ratio;
      }

      // ── render at current position ──
      const absV = v < 0 ? -v : v;
      const stretchOk = useStretchBase && !this.spinning && this.motor >= 1 && this.tempo >= 0.25 && this.tempo <= 4;
      if (stretchOk) {
        if (this.blend === 0) this.primeStretch(v < 0 ? -1 : 1);
        this.blend += this.blendStep;
        if (this.blend > 1) this.blend = 1;
      } else if (this.blend > 0) {
        this.blend -= this.blendStep;
        if (this.blend < 0) this.blend = 0;
      }
      let l = 0;
      let r = 0;
      const b = this.blend;
      if (b < 1) {
        this.read(this.pos);
        l = this.readL;
        r = this.readR;
        if (this.xfRemain > 0) {
          const g = this.xfRemain / this.xfLen;
          this.read(this.xfOld);
          l = l * (1 - g) + this.readL * g;
          r = r * (1 - g) + this.readR * g;
          this.xfOld += v;
          this.xfRemain--;
        }
        if (b > 0) { l *= 1 - b; r *= 1 - b; }
      }
      if (b > 0) {
        const step = this.pitchRatio * (this.keyLock ? this.ratio : absV);
        this.stretcher.next(this.pos, v < 0 ? -1 : 1, step);
        l += this.stretcher.outL * b;
        r += this.stretcher.outR * b;
        stretchAudible = true;
      }
      if (v !== 0 || this.xfRemain > 0) this.gate = 1;
      else if (this.gate > 0) { this.gate -= this.gateStep; if (this.gate < 0) this.gate = 0; }
      if (this.gate < 1) { l *= this.gate; r *= this.gate; }
      outL[i] = l;
      outR[i] = r;
      const al = l < 0 ? -l : l;
      const ar = r < 0 ? -r : r;
      if (al > peak) peak = al;
      if (ar > peak) peak = ar;

      // ── advance ──
      const prev = this.pos;
      let p = prev + v;
      if (this.loopOn) {
        const len = this.loopOut - this.loopIn;
        if (v > 0 && p >= this.loopOut && prev < this.loopOut) {
          p -= len;
          this.wrapXfade(p + len);
        } else if (v < 0 && p < this.loopIn && prev >= this.loopIn) {
          p += len;
          this.wrapXfade(p - len);
        }
      }
      if (p >= this.length) {
        p = this.length;
        if (v > 0 && !scrubbing) { this.playing = false; this.motor = 0; this.spinning = false; this.endedCount++; }
      } else if (p < 0) {
        p = 0;
        if (v < 0 && !scrubbing) { this.spinning = false; if (this.playing) { this.playing = false; this.motor = 0; this.endedCount++; } }
      }
      this.pos = p;
      if (this.shadowActive && (this.playing || this.motor > 0 || this.touched || this.spinning)) {
        const s = this.shadow + this.tempo * this.ratio * (this.playing ? 1 : this.motor);
        this.shadow = s > this.length ? this.length : s;
      }
      this.speed = v;
    }
    this.peak = peak;
    this.stretchAudible = stretchAudible;
  }

  private wrapXfade(oldPos: number): void {
    if (this.loopXfade > 0) {
      this.xfOld = oldPos;
      this.xfRemain = this.loopXfade;
      this.xfLen = this.loopXfade;
    }
    this.stretcher.softReset();
  }

  private primeStretch(dir: number): void {
    // Pre-roll one grain behind the playhead so the overlap buffer is full on entry.
    this.stretcher.hardReset();
    const step = this.pitchRatio * (this.keyLock ? this.ratio : this.tempo * this.ratio);
    const H = this.stretcher.H;
    const back = this.pos - dir * H * this.tempo * this.ratio;
    this.stretcher.next(back, dir, step);
    for (let k = 1; k < H; k++) this.stretcher.next(back, dir, step);
  }
}
