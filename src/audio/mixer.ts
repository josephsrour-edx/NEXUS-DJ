/**
 * IMixer: 4 channel strips, crossfader, master/booth/phones sections,
 * PFL cue bus, sampler bus, mic, limiter, mono — all de-zippered.
 * State lives here independently of the AudioContext so it survives rebuilds.
 */
import { Emitter } from '../core/emitter';
import type { ChannelId, ChannelState, IMixer, MasterState, MixerMeters, XfCurve } from '../core/types';
import { ColourFilter, InsertPoint, IsolatorEq } from './eq';
import { EMPTY_READING, MeterBank } from './meters';
import { dbToGain, faderTaper, phonesMixGains, volumeTaper, xfGainFor, xfGains, XF_PRESET_AMOUNT } from './mixmath';

const TAU = 0.012;
/** DynamicsCompressor applies automatic makeup gain = (1/curve(0 dBFS))^0.6; undo it (thr −1 dB, ratio 20 → +0.57 dB). */
const LIMITER_MAKEUP_COMP = dbToGain(-0.6 * (1 - 1 / 20));

export const METER_INPUTS = 8; // ch1..4, master, booth, phones, sampler
export const M_MASTER = 4, M_BOOTH = 5, M_PHONES = 6, M_SAMPLER = 7;

export const defaultChannel = (ch: ChannelId): ChannelState => ({
  trim: 0, eqHigh: 0, eqMid: 0, eqLow: 0, killHigh: false, killMid: false, killLow: false,
  filter: 0, filterResonance: 0.3, fader: 1, cue: false, xfAssign: 'THRU', input: { kind: 'deck', deck: ch },
});
export const defaultMaster = (): MasterState => ({
  crossfader: 0, xfCurve: 'smooth', xfCurveAmount: XF_PRESET_AMOUNT.smooth, xfReverse: false,
  masterVolume: 0.8, boothVolume: 0.8, phonesVolume: 0.8, phonesMix: 0, phonesSplit: false,
  limiter: true, monoMaster: false, micVolume: 0.8, micEnabled: false,
});

export interface MixerSources {
  deck(i: number): AudioNode | null;
  sampler(): AudioNode | null;
  /** Stereo node for an external input pair, or null (not open yet → requested). */
  external(index: number): AudioNode | null;
}

interface ChNodes {
  input: GainNode; trim: GainNode; eq: IsolatorEq; filter: ColourFilter; pre: InsertPoint;
  pfl: GainNode; fader: GainNode; xf: GainNode; post: InsertPoint; src: AudioNode | null;
}

interface MasterNodes {
  sum: GainNode; ins: InsertPoint; limIn: GainNode; limOn: GainNode; comp: DynamicsCompressorNode; limOff: GainNode;
  postLim: GainNode; stereo: GainNode; monoSum: GainNode; mono: GainNode; postMono: GainNode;
  masterVol: GainNode; boothVol: GainNode;
  cueBus: GainNode; phCue: GainNode; phMaster: GainNode; phSplitCue: GainNode; phSplitMaster: GainNode; phSplitMerge: ChannelMergerNode;
  phSplitGain: GainNode; phSum: GainNode; phonesVol: GainNode;
  samplerIn: GainNode; samplerIns: InsertPoint; samplerVol: GainNode; samplerPfl: GainNode;
  micGain: GainNode; micSrc: AudioNode | null;
}

export class Mixer implements IMixer {
  private ch: ChannelState[] = [0, 1, 2, 3].map((i) => defaultChannel(i as ChannelId));
  private m: MasterState = defaultMaster();
  private xfContinuous = false;
  samplerVolume = 0.8;
  samplerCue = false;
  private ctx: AudioContext | null = null;
  private cn: ChNodes[] = [];
  private mn: MasterNodes | null = null;
  readonly meters = new MeterBank(METER_INPUTS);
  private sources: MixerSources | null = null;
  private ev = new Emitter<{ change: [] }>();
  /** Raised when an external input is needed but not open yet. */
  onNeedExternal: ((index: number) => void) | null = null;

  // ───────── IMixer ─────────
  getChannel(ch: ChannelId): ChannelState { const c = this.ch[ch]; return { ...c, input: { ...c.input } as ChannelState['input'] }; }
  getMaster(): MasterState { return { ...this.m }; }

  setChannel(ch: ChannelId, patch: Partial<ChannelState>): void {
    const prevInput = JSON.stringify(this.ch[ch].input);
    this.ch[ch] = { ...this.ch[ch], ...patch };
    if (patch.input && JSON.stringify(patch.input) !== prevInput) this.connectSource(ch);
    this.applyChannel(ch);
    if ('fader' in patch || 'xfAssign' in patch) this.applyXf();
    this.ev.emit('change');
  }

  setMaster(patch: Partial<MasterState>): void {
    if (patch.xfCurve !== undefined) {
      this.xfContinuous = false;
      if (patch.xfCurveAmount === undefined) patch = { ...patch, xfCurveAmount: XF_PRESET_AMOUNT[patch.xfCurve] };
    } else if (patch.xfCurveAmount !== undefined) {
      this.xfContinuous = true;
    }
    this.m = { ...this.m, ...patch };
    this.applyMaster();
    this.ev.emit('change');
  }

  getMeters(): MixerMeters {
    if (!this.meters.node) return { channels: [0, 1, 2, 3].map(() => EMPTY_READING), master: EMPTY_READING, booth: EMPTY_READING, phones: EMPTY_READING, sampler: EMPTY_READING };
    const now = performance.now();
    return {
      channels: [0, 1, 2, 3].map((k) => this.meters.reading(k, now)),
      master: this.meters.reading(M_MASTER, now),
      booth: this.meters.reading(M_BOOTH, now),
      phones: this.meters.reading(M_PHONES, now),
      sampler: this.meters.reading(M_SAMPLER, now),
    };
  }

  on(ev: 'change', cb: () => void): () => void { return this.ev.on(ev, cb); }

  setSamplerVolume(v: number): void { this.samplerVolume = Math.max(0, Math.min(1, v)); this.applyMaster(); this.ev.emit('change'); }
  setSamplerCue(on: boolean): void { this.samplerCue = on; this.applyMaster(); this.ev.emit('change'); }
  /** Continuous curve currently in effect? */
  get xfCurveMode(): XfCurve | 'continuous' { return this.xfContinuous ? 'continuous' : this.m.xfCurve; }

  // ───────── graph ─────────
  get masterOut(): AudioNode | null { return this.mn?.masterVol ?? null; }
  get boothOut(): AudioNode | null { return this.mn?.boothVol ?? null; }
  get phonesOut(): AudioNode | null { return this.mn?.phonesVol ?? null; }
  get samplerInput(): AudioNode | null { return this.mn?.samplerIn ?? null; }
  channelInput(ch: number): AudioNode | null { return this.cn[ch]?.input ?? null; }
  insertPoint(key: string): InsertPoint | null {
    const m = /^ch(\d)(pre|post)$/.exec(key);
    if (m) { const c = this.cn[Number(m[1])]; return c ? (m[2] === 'pre' ? c.pre : c.post) : null; }
    if (key === 'master') return this.mn?.ins ?? null;
    if (key === 'sampler') return this.mn?.samplerIns ?? null;
    return null;
  }

  attach(ctx: AudioContext, sources: MixerSources): void {
    this.ctx = ctx;
    this.sources = sources;
    const g = (opts?: GainOptions) => new GainNode(ctx, opts);
    const stereo = { channelCount: 2, channelCountMode: 'explicit' as ChannelCountMode, channelInterpretation: 'speakers' as ChannelInterpretation };
    const mn: MasterNodes = {
      sum: g(stereo), ins: new InsertPoint(ctx), limIn: g(), limOn: g(), limOff: g(),
      comp: new DynamicsCompressorNode(ctx, { threshold: -1, knee: 0, ratio: 20, attack: 0.001, release: 0.08 }),
      postLim: g(), stereo: g(), monoSum: g({ channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' }), mono: g(),
      postMono: g(stereo), masterVol: g(stereo), boothVol: g(stereo),
      cueBus: g(stereo), phCue: g(), phMaster: g(),
      phSplitCue: g({ channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' }),
      phSplitMaster: g({ channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' }),
      phSplitMerge: new ChannelMergerNode(ctx, { numberOfInputs: 2 }), phSplitGain: g(), phSum: g(stereo), phonesVol: g(stereo),
      samplerIn: g(stereo), samplerIns: new InsertPoint(ctx), samplerVol: g(), samplerPfl: g(), micGain: g(), micSrc: null,
    };
    mn.sum.connect(mn.ins.input);
    mn.ins.output.connect(mn.limIn);
    mn.limIn.connect(mn.limOn).connect(mn.comp).connect(mn.postLim);
    mn.limIn.connect(mn.limOff).connect(mn.postLim);
    mn.postLim.connect(mn.stereo).connect(mn.postMono);
    mn.postLim.connect(mn.monoSum).connect(mn.mono).connect(mn.postMono);
    mn.postMono.connect(mn.masterVol);
    mn.postMono.connect(mn.boothVol);
    // phones
    mn.cueBus.connect(mn.phCue).connect(mn.phSum);
    mn.postMono.connect(mn.phMaster).connect(mn.phSum);
    mn.cueBus.connect(mn.phSplitCue).connect(mn.phSplitMerge, 0, 0);
    mn.postMono.connect(mn.phSplitMaster).connect(mn.phSplitMerge, 0, 1);
    mn.phSplitMerge.connect(mn.phSplitGain).connect(mn.phSum);
    mn.phSum.connect(mn.phonesVol);
    // sampler bus
    mn.samplerIn.connect(mn.samplerIns.input);
    mn.samplerIns.output.connect(mn.samplerVol);
    mn.samplerVol.connect(mn.sum);
    mn.samplerVol.connect(mn.samplerPfl).connect(mn.cueBus);
    mn.micGain.connect(mn.sum);
    this.mn = mn;

    this.cn = [0, 1, 2, 3].map(() => {
      const c: ChNodes = {
        input: g(stereo), trim: g(), eq: new IsolatorEq(ctx), filter: new ColourFilter(ctx), pre: new InsertPoint(ctx),
        pfl: g(), fader: g(), xf: g(), post: new InsertPoint(ctx), src: null,
      };
      c.input.connect(c.trim).connect(c.eq.input);
      c.eq.output.connect(c.filter.input);
      c.filter.output.connect(c.pre.input);
      c.pre.output.connect(c.pfl).connect(mn.cueBus);
      c.pre.output.connect(c.fader).connect(c.xf).connect(c.post.input);
      c.post.output.connect(mn.sum);
      return c;
    });

    // meters — channel meters are PRE-fader (post trim/EQ/filter/pre-fader FX), like DJM/DDJ channel level
    // indicators: you can set gain with the fader down or while cueing. See docs/audio/MIXER.md.
    const meter = this.meters.attach(ctx);
    this.cn.forEach((c, k) => c.pre.output.connect(meter, 0, k));
    mn.masterVol.connect(meter, 0, M_MASTER);
    mn.boothVol.connect(meter, 0, M_BOOTH);
    mn.phonesVol.connect(meter, 0, M_PHONES);
    mn.samplerVol.connect(meter, 0, M_SAMPLER);

    for (let k = 0; k < 4; k++) { this.connectSource(k as ChannelId); this.applyChannel(k as ChannelId, true); }
    this.applyXf(true);
    this.applyMaster(true);
  }

  detach(): void {
    this.meters.detach();
    for (const c of this.cn) { try { c.src?.disconnect(c.input); } catch { /* */ } }
    this.cn = [];
    this.mn = null;
    this.ctx = null;
    this.sources = null;
  }

  /** (Re)connect each channel's input source. Call after sources change (deck nodes rebuilt, external opened). */
  reconnectSources(): void { for (let k = 0; k < 4; k++) this.connectSource(k as ChannelId); }

  private connectSource(ch: ChannelId): void {
    const c = this.cn[ch];
    if (!c || !this.sources) return;
    if (c.src) { try { c.src.disconnect(c.input); } catch { /* */ } c.src = null; }
    const inp = this.ch[ch].input;
    let src: AudioNode | null = null;
    if (inp.kind === 'deck') src = this.sources.deck(inp.deck);
    else if (inp.kind === 'sampler') src = this.sources.sampler();
    else {
      src = this.sources.external(inp.inputIndex);
      if (!src) this.onNeedExternal?.(inp.inputIndex);
    }
    if (src) { src.connect(c.input); c.src = src; }
  }

  /** Mic channel (external input 0) into the master sum. */
  setMicSource(node: AudioNode | null): void {
    const mn = this.mn;
    if (!mn) return;
    if (mn.micSrc) { try { mn.micSrc.disconnect(mn.micGain); } catch { /* */ } }
    mn.micSrc = node;
    if (node) node.connect(mn.micGain);
  }

  private set(p: AudioParam, v: number, instant = false): void {
    if (!this.ctx) return;
    if (instant) { p.cancelScheduledValues(0); p.value = v; }
    else p.setTargetAtTime(v, this.ctx.currentTime, TAU);
  }

  private applyChannel(ch: ChannelId, instant = false): void {
    const c = this.cn[ch];
    if (!c) return;
    const s = this.ch[ch];
    this.set(c.trim.gain, dbToGain(s.trim), instant);
    c.eq.set(s.eqLow, s.eqMid, s.eqHigh, { low: s.killLow, mid: s.killMid, high: s.killHigh }, instant);
    c.filter.set(s.filter, s.filterResonance, instant);
    this.set(c.pfl.gain, s.cue ? 1 : 0, instant);
    this.set(c.fader.gain, faderTaper(s.fader), instant);
  }

  private applyXf(instant = false): void {
    const g = xfGains(this.m.crossfader, this.xfCurveMode, this.m.xfCurveAmount, this.m.xfReverse);
    this.cn.forEach((c, k) => this.set(c.xf.gain, xfGainFor(this.ch[k].xfAssign, g), instant));
  }

  private applyMaster(instant = false): void {
    const mn = this.mn;
    if (!mn) return;
    const m = this.m;
    this.applyXf(instant);
    this.set(mn.limOn.gain, m.limiter ? LIMITER_MAKEUP_COMP : 0, instant);
    this.set(mn.limOff.gain, m.limiter ? 0 : 1, instant);
    this.set(mn.stereo.gain, m.monoMaster ? 0 : 1, instant);
    this.set(mn.mono.gain, m.monoMaster ? 1 : 0, instant);
    this.set(mn.masterVol.gain, volumeTaper(m.masterVolume), instant);
    this.set(mn.boothVol.gain, volumeTaper(m.boothVolume), instant);
    this.set(mn.phonesVol.gain, volumeTaper(m.phonesVolume), instant);
    const pm = phonesMixGains(m.phonesMix);
    this.set(mn.phCue.gain, m.phonesSplit ? 0 : pm.cue, instant);
    this.set(mn.phMaster.gain, m.phonesSplit ? 0 : pm.master, instant);
    this.set(mn.phSplitGain.gain, m.phonesSplit ? 1 : 0, instant);
    this.set(mn.micGain.gain, m.micEnabled ? volumeTaper(m.micVolume) : 0, instant);
    this.set(mn.samplerVol.gain, volumeTaper(this.samplerVolume), instant);
    this.set(mn.samplerPfl.gain, this.samplerCue ? 1 : 0, instant);
  }
}
