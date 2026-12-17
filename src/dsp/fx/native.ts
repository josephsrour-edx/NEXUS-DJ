import type { FxType } from '../../core/types';
import { BaseFx } from './base';
import { beatTime, cutoffHz } from './descriptors';
import { generateImpulse } from './impulse';

const MAX_DELAY = 8;
const toneHz = (v: number) => 500 * Math.pow(40, Math.min(1, Math.max(0, v))); // 500 Hz .. 20 kHz

/**
 * Echo / Echo Freeze: input → inGain → Σ → delay → low-pass (tone) → feedback → Σ.
 * Wet = filtered repeats. Freeze (echoFreeze while active): input closes,
 * feedback → 1, tone opens fully, so the current echo buffer loops.
 */
export class EchoFx extends BaseFx {
  private readonly inGain: GainNode;
  private readonly delay: DelayNode;
  private readonly tone: BiquadFilterNode;
  private readonly fb: GainNode;

  constructor(ctx: BaseAudioContext, type: FxType) {
    super(ctx, type);
    this.inGain = this.node(ctx.createGain());
    const sum = this.node(ctx.createGain());
    this.delay = this.node(ctx.createDelay(MAX_DELAY));
    this.tone = this.node(ctx.createBiquadFilter());
    this.tone.type = 'lowpass';
    this.fb = this.node(ctx.createGain());
    this.input.connect(this.inGain).connect(sum).connect(this.delay).connect(this.tone);
    this.tone.connect(this.fb).connect(sum);
    this.tone.connect(this.output);
    this.update();
  }

  get tailSec(): number {
    const fb = Math.min(0.99, this.p.feedback ?? 0.5);
    const t = beatTime(this.spb, this.beats, 0.001, MAX_DELAY);
    return fb <= 0.001 ? t : Math.min(30, t * (1 + Math.log(0.001) / Math.log(fb)));
  }

  /** Context time at which the freeze closes the input (after one echo of fresh audio was captured). */
  private freezeAt = 0;

  protected update(): void {
    const want = this.type === 'echoFreeze' && this.active;
    const now = this.ctx.currentTime;
    const time = beatTime(this.spb, this.beats, 0.001, MAX_DELAY);
    this.set(this.delay.delayTime, time, 0.05);
    const toneOpen = Math.min(20000, this.ctx.sampleRate * 0.45);
    if (!want) {
      if (this.freezeAt) { for (const p of [this.inGain.gain, this.fb.gain, this.tone.frequency]) p.cancelScheduledValues(now); this.freezeAt = 0; }
      this.set(this.inGain.gain, 1, 0.005);
      this.set(this.fb.gain, Math.min(0.98, this.p.feedback));
      this.set(this.tone.frequency, toneHz(this.p.tone));
      return;
    }
    // The unit only feeds the FX while it is engaged, so the echo buffer is empty when Freeze is
    // pressed. Record one echo time of the music first, then close the input and loop it
    // (before this, Echo Freeze engaged from off froze silence: no audible effect).
    if (!this.freezeAt) this.freezeAt = now + time;
    if (now < this.freezeAt) {
      this.set(this.inGain.gain, 1, 0.005);
      this.set(this.fb.gain, 0);
      this.set(this.tone.frequency, toneOpen);
      this.inGain.gain.setTargetAtTime(0, this.freezeAt, 0.005);
      this.fb.gain.setTargetAtTime(1, this.freezeAt, 0.005);
    } else {
      this.set(this.inGain.gain, 0, 0.005);
      this.set(this.fb.gain, 1);
      this.set(this.tone.frequency, toneOpen);
    }
  }
}

/** Clean digital delay; `spread` lengthens the right channel up to +25 % (default 0.25 → R lags by 1/16 of the delay: a wide stereo delay). */
export class DelayFx extends BaseFx {
  private readonly dL: DelayNode;
  private readonly dR: DelayNode;
  private readonly fbL: GainNode;
  private readonly fbR: GainNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx, 'delay');
    const split = this.node(ctx.createChannelSplitter(2));
    const merge = this.node(ctx.createChannelMerger(2));
    this.dL = this.node(ctx.createDelay(MAX_DELAY * 1.25));
    this.dR = this.node(ctx.createDelay(MAX_DELAY * 1.25));
    this.fbL = this.node(ctx.createGain());
    this.fbR = this.node(ctx.createGain());
    this.input.connect(split);
    split.connect(this.dL, 0);
    split.connect(this.dR, 1);
    this.dL.connect(this.fbL).connect(this.dL);
    this.dR.connect(this.fbR).connect(this.dR);
    this.dL.connect(merge, 0, 0);
    this.dR.connect(merge, 0, 1);
    merge.connect(this.output);
    this.update();
  }

  get tailSec(): number {
    const fb = Math.min(0.95, this.p.feedback);
    const t = beatTime(this.spb, this.beats, 0.001, MAX_DELAY) * 1.25;
    return fb <= 0.001 ? t : Math.min(30, t * (1 + Math.log(0.001) / Math.log(fb)));
  }

  protected update(): void {
    const t = beatTime(this.spb, this.beats, 0.001, MAX_DELAY);
    this.set(this.dL.delayTime, t, 0.05);
    this.set(this.dR.delayTime, t * (1 + 0.25 * this.p.spread), 0.05);
    this.set(this.fbL.gain, this.p.feedback);
    this.set(this.fbR.gain, this.p.feedback);
  }
}

/**
 * Ping-pong: mono sum → L delay → (feedback) → R delay → (feedback) → L …
 * Feedback is applied on every bounce, so repeat n has gain feedback^(n-1)
 * and the tail decays at the same per-repeat rate as Echo. `width` blends L/R.
 */
export class PingPongFx extends BaseFx {
  private readonly dL: DelayNode;
  private readonly dR: DelayNode;
  private readonly fbLR: GainNode;
  private readonly fbRL: GainNode;
  private readonly gLL: GainNode; private readonly gLR: GainNode;
  private readonly gRL: GainNode; private readonly gRR: GainNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx, 'pingpong');
    const mono = this.node(ctx.createGain());
    mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'speakers';
    this.dL = this.node(ctx.createDelay(MAX_DELAY));
    this.dR = this.node(ctx.createDelay(MAX_DELAY));
    this.fbLR = this.node(ctx.createGain());
    this.fbRL = this.node(ctx.createGain());
    const merge = this.node(ctx.createChannelMerger(2));
    this.gLL = this.node(ctx.createGain()); this.gLR = this.node(ctx.createGain());
    this.gRL = this.node(ctx.createGain()); this.gRR = this.node(ctx.createGain());
    this.input.connect(mono).connect(this.dL).connect(this.fbLR).connect(this.dR).connect(this.fbRL).connect(this.dL);
    this.dL.connect(this.gLL).connect(merge, 0, 0);
    this.dL.connect(this.gLR).connect(merge, 0, 1);
    this.dR.connect(this.gRL).connect(merge, 0, 0);
    this.dR.connect(this.gRR).connect(merge, 0, 1);
    merge.connect(this.output);
    this.update();
  }

  get tailSec(): number {
    const fb = Math.min(0.95, this.p.feedback);
    const t = beatTime(this.spb, this.beats, 0.001, MAX_DELAY);
    return fb <= 0.001 ? 2 * t : Math.min(30, t * (1 + Math.log(0.001) / Math.log(fb)));
  }

  protected update(): void {
    const t = beatTime(this.spb, this.beats, 0.001, MAX_DELAY);
    this.set(this.dL.delayTime, t, 0.05);
    this.set(this.dR.delayTime, t, 0.05);
    this.set(this.fbLR.gain, this.p.feedback);
    this.set(this.fbRL.gain, this.p.feedback);
    const w = this.p.width;
    this.set(this.gLL.gain, 0.5 + w / 2); this.set(this.gLR.gain, 0.5 - w / 2);
    this.set(this.gRL.gain, 0.5 - w / 2); this.set(this.gRR.gain, 0.5 + w / 2);
  }
}

/**
 * Convolution reverb with an algorithmically generated IR. Size changes
 * regenerate the IR (debounced, main thread) into the idle convolver and
 * crossfade (60 ms) so there are no clicks.
 */
export class ReverbFx extends BaseFx {
  private readonly pre: DelayNode;
  private readonly conv: [ConvolverNode, ConvolverNode];
  private readonly xg: [GainNode, GainNode];
  private readonly damp: BiquadFilterNode;
  private cur = 0;
  private irKey = '';
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: BaseAudioContext) {
    super(ctx, 'reverb');
    this.pre = this.node(ctx.createDelay(0.2));
    this.conv = [this.node(ctx.createConvolver()), this.node(ctx.createConvolver())];
    this.xg = [this.node(ctx.createGain()), this.node(ctx.createGain())];
    this.damp = this.node(ctx.createBiquadFilter());
    this.damp.type = 'lowpass';
    this.input.connect(this.pre);
    for (let i = 0; i < 2; i++) { this.pre.connect(this.conv[i]).connect(this.xg[i]).connect(this.damp); }
    this.damp.connect(this.output);
    this.xg[1].gain.value = 0;
    this.loadIr(true);
    this.update();
  }

  private decaySec(): number { return 0.4 * Math.pow(20, this.p.size); } // 0.4 .. 8 s

  get tailSec(): number { return this.decaySec() * 1.1 + this.p.predelay / 1000; }

  private loadIr(immediate: boolean): void {
    const key = `${this.p.size.toFixed(3)}|${this.p.damping.toFixed(3)}`;
    if (key === this.irKey) return;
    const go = () => {
      this.timer = null;
      this.irKey = key;
      const sr = this.ctx.sampleRate;
      const [L, R] = generateImpulse(sr, this.decaySec(), this.p.damping, 0x9e3779b9);
      const buf = this.ctx.createBuffer(2, L.length, sr);
      buf.copyToChannel(L as Float32Array<ArrayBuffer>, 0);
      buf.copyToChannel(R as Float32Array<ArrayBuffer>, 1);
      const next = immediate ? this.cur : 1 - this.cur;
      this.conv[next].buffer = buf;
      if (!immediate) {
        this.set(this.xg[this.cur].gain, 0, 0.02);
        this.set(this.xg[next].gain, 1, 0.02);
        this.cur = next;
      }
    };
    if (immediate) { go(); return; }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(go, 120);
  }

  protected update(): void {
    this.set(this.pre.delayTime, this.p.predelay / 1000, 0.05);
    this.set(this.damp.frequency, 18000 - 15000 * this.p.damping);
    this.loadIr(false);
  }

  override dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    super.dispose();
  }
}

/**
 * Stereo flanger: per channel a short modulated delay with feedback; LFO
 * period = beats × beat length. The delay sweeps from FLANGE_MIN up to
 * FLANGE_MIN + FLANGE_RANGE × depth (0.3 .. 7.3 ms at depth 1), so the comb
 * notches travel through bass and mids (the "jet"). The right channel's sweep
 * runs in anti-phase to the left (classic stereo flange width).
 * Wet = dry + modulated copy (the flanged sound).
 */
const FLANGE_MIN = 0.0003;
const FLANGE_RANGE = 0.007;
export class FlangerFx extends BaseFx {
  private readonly delays: DelayNode[] = [];
  private readonly fbs: GainNode[] = [];
  private readonly depths: GainNode[] = [];
  private readonly lfo: OscillatorNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx, 'flanger');
    const st = this.node(ctx.createGain()); // up-mix mono sources so both sides flange
    st.channelCount = 2; st.channelCountMode = 'explicit'; st.channelInterpretation = 'speakers';
    const split = this.node(ctx.createChannelSplitter(2));
    const merge = this.node(ctx.createChannelMerger(2));
    this.lfo = this.node(ctx.createOscillator());
    this.lfo.type = 'triangle';
    const mix = this.node(ctx.createGain());
    mix.gain.value = 0.5;
    this.input.connect(st).connect(split);
    for (let c = 0; c < 2; c++) {
      const sum = this.node(ctx.createGain());
      const d = this.node(ctx.createDelay(0.02));
      d.delayTime.value = FLANGE_MIN;
      const fb = this.node(ctx.createGain());
      const depth = this.node(ctx.createGain());
      split.connect(sum, c).connect(d);
      d.connect(fb).connect(sum);
      d.connect(merge, 0, c);
      this.lfo.connect(depth).connect(d.delayTime);
      this.delays.push(d); this.fbs.push(fb); this.depths.push(depth);
    }
    st.connect(mix);
    merge.connect(mix);
    mix.connect(this.output);
    this.source(this.lfo);
    this.update();
  }

  get tailSec(): number { return 0.1; }

  protected update(): void {
    const half = 0.5 * FLANGE_RANGE * this.p.depth; // triangle LFO is ±1
    this.set(this.lfo.frequency, 1 / beatTime(this.spb, this.beats, 0.05, 64), 0.05);
    for (let c = 0; c < 2; c++) {
      this.set(this.delays[c].delayTime, FLANGE_MIN + half);
      this.set(this.depths[c].gain, c === 0 ? half : -half);
      this.set(this.fbs[c].gain, this.p.feedback);
    }
  }
}

/**
 * Stereo 6-stage all-pass phaser with feedback; LFO period = beats × beat
 * length. The notches sweep exponentially (LFO → biquad detune) around
 * PHASE_CENTER: ±2 octaves at depth 1 (200 Hz .. 3.2 kHz), ±1.4 octaves at the
 * default 0.7. The right channel sweeps in anti-phase to the left (stereo swirl).
 */
const PHASE_CENTER = 800;
export class PhaserFx extends BaseFx {
  private readonly fbs: GainNode[] = [];
  private readonly depths: GainNode[] = [];
  private readonly lfo: OscillatorNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx, 'phaser');
    const st = this.node(ctx.createGain()); // up-mix mono sources so both sides phase
    st.channelCount = 2; st.channelCountMode = 'explicit'; st.channelInterpretation = 'speakers';
    const split = this.node(ctx.createChannelSplitter(2));
    const merge = this.node(ctx.createChannelMerger(2));
    this.lfo = this.node(ctx.createOscillator());
    this.lfo.type = 'sine';
    const mix = this.node(ctx.createGain());
    mix.gain.value = 0.5;
    this.input.connect(st).connect(split);
    for (let c = 0; c < 2; c++) {
      const sum = this.node(ctx.createGain());
      const fb = this.node(ctx.createGain());
      const depth = this.node(ctx.createGain());
      split.connect(sum, c);
      this.lfo.connect(depth);
      let prev: AudioNode = sum;
      for (let i = 0; i < 6; i++) {
        const ap = this.node(ctx.createBiquadFilter());
        ap.type = 'allpass';
        ap.Q.value = 0.5;
        ap.frequency.value = PHASE_CENTER;
        depth.connect(ap.detune);
        prev = prev.connect(ap);
      }
      prev.connect(fb).connect(sum);
      prev.connect(merge, 0, c);
      this.fbs.push(fb); this.depths.push(depth);
    }
    st.connect(mix);
    merge.connect(mix);
    mix.connect(this.output);
    this.source(this.lfo);
    this.update();
  }

  get tailSec(): number { return 0.05; }

  protected update(): void {
    const cents = 2400 * this.p.depth;
    this.set(this.lfo.frequency, 1 / beatTime(this.spb, this.beats, 0.05, 64), 0.05);
    for (let c = 0; c < 2; c++) {
      this.set(this.depths[c].gain, c === 0 ? cents : -cents);
      this.set(this.fbs[c].gain, this.p.feedback);
    }
  }
}

/** 3-voice chorus (12/18/24 ms base delays, detuned LFOs, voices panned L/C/R). Wet = voices. */
export class ChorusFx extends BaseFx {
  private readonly lfos: OscillatorNode[] = [];
  private readonly depths: GainNode[] = [];

  constructor(ctx: BaseAudioContext) {
    super(ctx, 'chorus');
    const base = [0.012, 0.018, 0.024];
    const pans = [-0.7, 0, 0.7];
    for (let i = 0; i < 3; i++) {
      const d = this.node(ctx.createDelay(0.05));
      d.delayTime.value = base[i];
      const lfo = this.node(ctx.createOscillator());
      const g = this.node(ctx.createGain());
      const pan = this.node(ctx.createStereoPanner());
      pan.pan.value = pans[i];
      const vg = this.node(ctx.createGain());
      vg.gain.value = 0.5;
      lfo.connect(g).connect(d.delayTime);
      this.input.connect(d).connect(pan).connect(vg).connect(this.output);
      this.lfos.push(lfo);
      this.depths.push(g);
      this.source(lfo);
    }
    this.update();
  }

  get tailSec(): number { return 0.05; }

  protected update(): void {
    const mult = [1, 1.13, 0.87];
    this.lfos.forEach((l, i) => this.set(l.frequency, this.p.rate * mult[i], 0.05));
    this.depths.forEach((g) => this.set(g.gain, 0.004 * this.p.depth));
  }
}

/** 24 dB/oct resonant HPF / LPF (two biquads; resonance on the second). */
export class FilterFx extends BaseFx {
  private readonly f1: BiquadFilterNode;
  private readonly f2: BiquadFilterNode;

  constructor(ctx: BaseAudioContext, type: 'hpf' | 'lpf') {
    super(ctx, type);
    this.f1 = this.node(ctx.createBiquadFilter());
    this.f2 = this.node(ctx.createBiquadFilter());
    this.f1.type = this.f2.type = type === 'hpf' ? 'highpass' : 'lowpass';
    this.f1.Q.value = 0.7071;
    this.input.connect(this.f1).connect(this.f2).connect(this.output);
    this.update();
  }

  get tailSec(): number { return 0.05; }

  protected update(): void {
    const f = Math.min(cutoffHz(this.p.cutoff), this.ctx.sampleRate * 0.45);
    this.set(this.f1.frequency, f);
    this.set(this.f2.frequency, f);
    this.set(this.f2.Q, 0.7071 + this.p.resonance * 11);
  }
}

/** Drive → tanh WaveShaper (4× oversampling) → level compensation → tone LPF. */
export class DistortionFx extends BaseFx {
  private readonly pre: GainNode;
  private readonly post: GainNode;
  private readonly tone: BiquadFilterNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx, 'distortion');
    this.pre = this.node(ctx.createGain());
    const shaper = this.node(ctx.createWaveShaper());
    const n = 4096;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = Math.tanh(((i / (n - 1)) * 2 - 1) * 3) / Math.tanh(3);
    shaper.curve = curve;
    shaper.oversample = '4x';
    this.post = this.node(ctx.createGain());
    this.tone = this.node(ctx.createBiquadFilter());
    this.tone.type = 'lowpass';
    this.input.connect(this.pre).connect(shaper).connect(this.post).connect(this.tone).connect(this.output);
    this.update();
  }

  get tailSec(): number { return 0.02; }

  protected update(): void {
    const drive = Math.pow(30, this.p.drive); // 1 .. 30 (pre-gain into a ±3 tanh curve)
    this.set(this.pre.gain, drive / 3);
    this.set(this.post.gain, 1 / (1 + 0.15 * (drive - 1)));
    this.set(this.tone.frequency, toneHz(this.p.tone));
  }
}

/**
 * Noise: looped stereo white noise added to the input, both through a
 * sweepable filter (colour < 0: low-pass sweeping down; > 0: high-pass
 * sweeping up; 0: open). Noise fades in only while active.
 */
export class NoiseFx extends BaseFx {
  private readonly noiseGain: GainNode;
  private readonly lp: BiquadFilterNode;
  private readonly hp: BiquadFilterNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx, 'noise');
    const len = Math.round(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    let s = 0x2545f491;
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; d[i] = (s / 4294967296) * 2 - 1; }
    }
    const src = this.node(ctx.createBufferSource());
    src.buffer = buf;
    src.loop = true;
    this.noiseGain = this.node(ctx.createGain());
    this.noiseGain.gain.value = 0;
    const sum = this.node(ctx.createGain());
    this.lp = this.node(ctx.createBiquadFilter()); this.lp.type = 'lowpass'; this.lp.Q.value = 2;
    this.hp = this.node(ctx.createBiquadFilter()); this.hp.type = 'highpass'; this.hp.Q.value = 2;
    src.connect(this.noiseGain).connect(sum);
    this.input.connect(sum);
    sum.connect(this.hp).connect(this.lp).connect(this.output);
    this.source(src);
    this.update();
  }

  get tailSec(): number { return 0.05; }

  protected update(): void {
    const c = this.p.color;
    const nyq = this.ctx.sampleRate * 0.45;
    this.set(this.lp.frequency, c < 0 ? Math.min(nyq, cutoffHz(1 + c * 0.75)) : nyq, 0.03);
    this.set(this.hp.frequency, c > 0 ? cutoffHz(c * 0.75) : 20, 0.03);
    this.set(this.noiseGain.gain, this.active ? 0.5 * this.p.level : 0, 0.03);
  }
}
