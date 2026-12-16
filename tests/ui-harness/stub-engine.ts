/**
 * DEV-ONLY in-memory engine stub for the UI harness. Synthetic waveform data
 * is generated here ONLY for visual verification; it never ships in src/.
 */
import type {
  AudioDeviceInfo, AudioSettings, BeatGrid, ChannelState, CuePoint, DeckId, DeckLoadInfo, DeckState, EngineStats, FxDescriptor, FxSlotState,
  FxUnitState, IAudioEngine, IDeck, IEffects, IMixer, IRecorder, ISampler, JogMode, MasterState, MeterReading, MixerMeters, PcmData,
  RecorderState, SamplerSlotState, TempoRange, WaveformData,
} from '../../src/core/types';
import { Emitter } from '../../src/core/emitter';

export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; };
}

/** Synthetic "track-like" waveform: kicks on beats, hats off-beat, phrase structure with breakdown. */
export function synthWaveform(seed: number, duration: number, bpm: number): WaveformData {
  const pps = 150;
  const n = Math.floor(duration * pps);
  const r = rng(seed);
  const peak = new Uint8Array(n), rms = new Uint8Array(n), low = new Uint8Array(n), mid = new Uint8Array(n), high = new Uint8Array(n);
  const spb = 60 / bpm;
  const bar = spb * 4;
  const breakStart = 64 * bar + 0.1, breakEnd = 80 * bar;
  for (let i = 0; i < n; i++) {
    const t = i / pps;
    const inIntro = t < 16 * bar;
    const inOutro = t > duration - 24 * bar;
    const inBreak = t > breakStart && t < breakEnd;
    const bp = ((t - 0.12) / spb) % 1;
    const kickEnv = bp >= 0 ? Math.exp(-bp * 9) : 0;
    const hatEnv = Math.exp(-Math.abs(bp - 0.5) * 30);
    const melody = 0.45 + 0.35 * Math.sin(t * 0.9 + seed) * Math.sin(t * 0.13);
    const fadeIn = Math.min(1, t / 2);
    const fadeOut = Math.min(1, (duration - t) / 4);
    const env = Math.max(0, fadeIn * fadeOut);
    let l = inBreak ? 0.08 : kickEnv * (inIntro ? 0.85 : 1);
    let m = (inBreak ? 0.65 + 0.2 * Math.sin(t * 2) : melody) * (inIntro || inOutro ? 0.55 : 1);
    let h = (inBreak ? 0.2 : hatEnv * 0.8 + 0.15) * (inIntro ? 0.6 : 1);
    l *= env; m *= env; h *= env;
    const jitter = 0.9 + r() * 0.2;
    const p = Math.min(1, (l * 0.9 + m * 0.5 + h * 0.3) * jitter);
    peak[i] = Math.round(p * 250);
    rms[i] = Math.round(p * 0.62 * 255);
    low[i] = Math.round(Math.min(1, l * 1.1) * 255);
    mid[i] = Math.round(Math.min(1, m * 0.8 * jitter) * 255);
    high[i] = Math.round(Math.min(1, h * jitter) * 255);
  }
  return { pointsPerSecond: pps, peak, rms, low, mid, high };
}

const zeroMeter = (): MeterReading => ({ peakL: 0, peakR: 0, rmsL: 0, rmsR: 0, clip: false });

export class StubDeck implements IDeck {
  private em = new Emitter<{ state: []; loaded: []; cues: []; grid: [] }>();
  st: DeckState;
  wf: WaveformData | null = null;
  grid: BeatGrid | null = null;
  cues: CuePoint[] = [];
  beatJumpBeats = 4;
  loopSizeBeats = 4;
  constructor(readonly id: DeckId) {
    this.st = {
      deck: id, trackId: null, playState: 'empty', position: 0, duration: 0, rate: 1, pitchFader: 0, tempoRange: 10, keyLock: true, keyShift: 0,
      originalBpm: null, bpm: null, sync: false, isMaster: false, quantize: true, slip: false, slipPosition: null, reverse: false, jogMode: 'vinyl',
      jogTouched: false, cuePoint: 0, loop: { active: false, inSec: null, outSec: null, beats: null, roll: false }, beatPhase: 0, beatInBar: 0, endWarning: false, censor: false,
    };
  }
  getState(): DeckState { return this.st as DeckState & { beatJumpBeats: number; loopSizeBeats: number }; }
  private set(p: Partial<DeckState>) { this.st = { ...this.st, ...p, ...{ beatJumpBeats: this.beatJumpBeats, loopSizeBeats: this.loopSizeBeats } } as DeckState; }
  async load(info: DeckLoadInfo): Promise<void> {
    const a = info.analysis;
    this.wf = a?.waveform ?? null;
    this.grid = a?.beatGrid ?? null;
    this.cues = info.cues ?? [];
    this.set({ trackId: info.trackId, playState: 'stopped', position: 0, duration: info.pcm.duration, originalBpm: a?.bpm ?? null, bpm: a?.bpm ?? null, cuePoint: this.grid?.anchors[0].sec ?? 0, loop: { active: false, inSec: null, outSec: null, beats: null, roll: false } });
    this.em.emit('loaded');
  }
  unload(): void { this.wf = null; this.grid = null; this.cues = []; this.set({ trackId: null, playState: 'empty', duration: 0, position: 0, bpm: null, originalBpm: null }); }
  setAnalysis(a: import('../../src/core/types').AnalysisResult): void { this.wf = a.waveform; this.grid = a.beatGrid; }
  setBeatGrid(g: BeatGrid): void { this.grid = g; this.set({ originalBpm: g.anchors[0].bpm }); this.em.emit('grid'); }
  getBeatGrid(): BeatGrid | null { return this.grid; }
  getWaveform(): WaveformData | null { return this.wf; }
  getCues(): CuePoint[] { return this.cues; }
  play(): void { if (this.st.trackId) this.set({ playState: 'playing' }); }
  pause(): void { if (this.st.trackId) this.set({ playState: 'stopped' }); }
  togglePlay(): void { if (this.st.playState === 'playing') this.pause(); else this.play(); }
  cue(down: boolean): void {
    if (!this.st.trackId) return;
    if (this.st.playState === 'playing') { this.set({ playState: 'stopped', position: this.st.cuePoint }); return; }
    if (down) { if (Math.abs(this.st.position - this.st.cuePoint) > 0.02) this.set({ cuePoint: this.st.position }); else this.set({ playState: 'cueing' }); }
    else if (this.st.playState === 'cueing') this.set({ playState: 'stopped', position: this.st.cuePoint });
  }
  setCuePoint(sec?: number): void { this.set({ cuePoint: sec ?? this.st.position }); }
  seek(sec: number): void { this.set({ position: Math.max(0, Math.min(this.st.duration, sec)) }); }
  restart(): void { this.seek(0); }
  setReverse(on: boolean): void { this.set({ reverse: on }); }
  brake(): void { this.pause(); }
  setStartTime(): void {}
  setPitchFader(v: number): void { this.set({ pitchFader: v, rate: 1 + v * this.st.tempoRange / 100 }); this.set({ bpm: this.st.originalBpm ? this.st.originalBpm * this.st.rate : null }); }
  setTempoRange(r: TempoRange): void { this.set({ tempoRange: r }); this.setPitchFader(this.st.pitchFader); }
  pitchBend(_a: number): void {}
  setKeyLock(on: boolean): void { this.set({ keyLock: on }); }
  setKeyShift(st: number): void { this.set({ keyShift: Math.max(-12, Math.min(12, st)) }); }
  setBpm(bpm: number): void { if (this.st.originalBpm) this.setPitchFader((bpm / this.st.originalBpm - 1) * 100 / this.st.tempoRange); }
  setSync(on: boolean): void { this.set({ sync: on }); }
  setMaster(): void { this.set({ isMaster: true }); }
  setQuantize(on: boolean): void { this.set({ quantize: on }); }
  beatJump(beats: number): void { if (this.st.originalBpm) this.seek(this.st.position + beats * 60 / this.st.originalBpm); }
  setJogMode(m: JogMode): void { this.set({ jogMode: m }); }
  jogTouch(t: boolean): void { this.set({ jogTouched: t }); }
  jogTurn(d: number): void { if (this.st.playState !== 'playing' || this.st.jogTouched) this.seek(this.st.position + d * 1.8); }
  jogSearch(d: number): void { this.seek(this.st.position + d * 20); }
  hotCue(slot: number, down: boolean): void {
    if (!down) return;
    const c = this.cues.find((x) => x.kind === 'hot' && x.slot === slot);
    if (c) this.seek(c.sec);
    else { this.cues = [...this.cues, { id: `h${Date.now()}`, kind: 'hot', slot, sec: this.st.position, color: '#2fcf5e' }]; this.em.emit('cues'); }
  }
  deleteHotCue(slot: number): void { this.cues = this.cues.filter((x) => !(x.kind === 'hot' && x.slot === slot)); this.em.emit('cues'); }
  addMemoryCue(): CuePoint | null { const c: CuePoint = { id: `m${Date.now()}`, kind: 'memory', sec: this.st.position, color: '#ff3d3d' }; this.cues = [...this.cues, c]; return c; }
  jumpToCue(id: string): void { const c = this.cues.find((x) => x.id === id); if (c) this.seek(c.sec); }
  deleteCue(id: string): void { this.cues = this.cues.filter((x) => x.id !== id); }
  private spb(): number { return 60 / (this.st.originalBpm ?? 120); }
  loopIn(): void { this.set({ loop: { ...this.st.loop, inSec: this.st.position, outSec: null, active: false } }); }
  loopOut(): void { if (this.st.loop.inSec != null) this.set({ loop: { ...this.st.loop, outSec: this.st.position, active: true } }); }
  reloop(): void { if (this.st.loop.outSec != null) this.set({ loop: { ...this.st.loop, active: !this.st.loop.active } }); }
  exitLoop(): void { this.set({ loop: { ...this.st.loop, active: false } }); }
  autoLoop(beats: number): void {
    if (this.st.loop.active && this.st.loop.beats === beats) { this.exitLoop(); return; }
    this.set({ loop: { active: true, inSec: this.st.position, outSec: this.st.position + beats * this.spb(), beats, roll: false } });
  }
  loopHalve(): void { this.loopSizeBeats = Math.max(1 / 32, this.loopSizeBeats / 2); if (this.st.loop.active && this.st.loop.inSec != null) this.autoLoop(this.loopSizeBeats); else this.set({}); }
  loopDouble(): void { this.loopSizeBeats = Math.min(32, this.loopSizeBeats * 2); if (this.st.loop.active && this.st.loop.inSec != null) this.autoLoop(this.loopSizeBeats); else this.set({}); }
  loopMove(beats: number): void { const l = this.st.loop; if (l.inSec != null && l.outSec != null) this.set({ loop: { ...l, inSec: l.inSec + beats * this.spb(), outSec: l.outSec + beats * this.spb() } }); }
  loopRoll(beats: number, down: boolean): void { if (down) this.set({ loop: { active: true, inSec: this.st.position, outSec: this.st.position + beats * this.spb(), beats, roll: true } }); else this.exitLoop(); }
  saveLoop(): CuePoint | null { return null; }
  setSlip(on: boolean): void { this.set({ slip: on, slipPosition: on ? this.st.position + 3.1 : null }); }
  setCensor(on: boolean): void { this.set({ censor: on }); }
  on(ev: 'state' | 'loaded' | 'cues' | 'grid', cb: () => void): () => void { return this.em.on(ev, cb); }

  tick(dt: number, masterPhase: number | null): void {
    if (!this.st.trackId) return;
    let pos = this.st.position;
    if (this.st.playState === 'playing') {
      pos += dt * this.st.rate * (this.st.reverse ? -1 : 1);
      const l = this.st.loop;
      if (l.active && l.inSec != null && l.outSec != null && pos >= l.outSec) pos = l.inSec + (pos - l.outSec);
      if (pos >= this.st.duration) { pos = this.st.duration; this.set({ playState: 'stopped' }); }
    }
    const g = this.grid;
    let beatPhase = 0, beatInBar = 0;
    if (g) {
      const b = (pos - g.anchors[0].sec) * g.anchors[0].bpm / 60;
      beatPhase = ((b % 1) + 1) % 1;
      beatInBar = ((Math.floor(b) - g.downbeatPhase) % 4 + 4) % 4;
    }
    void masterPhase;
    this.set({ position: pos, beatPhase, beatInBar, endWarning: this.st.duration - pos < 30, slipPosition: this.st.slip ? pos + 3.1 : null });
  }
  levelAt(): number {
    if (!this.wf || this.st.playState !== 'playing') return 0;
    const i = Math.floor(this.st.position * this.wf.pointsPerSecond);
    return (this.wf.peak[i] ?? 0) / 255;
  }
}

export class StubMixer implements IMixer {
  private em = new Emitter<{ change: [] }>();
  ch: ChannelState[] = [0, 1, 2, 3].map((d) => ({ trim: 0, eqHigh: 0, eqMid: 0, eqLow: 0, killHigh: false, killMid: false, killLow: false, filter: 0, filterResonance: 0.3, fader: 0.85, cue: d === 1, xfAssign: d === 0 ? 'A' : d === 1 ? 'B' : 'THRU', input: { kind: 'deck', deck: d as DeckId } }));
  m: MasterState = { crossfader: 0, xfCurve: 'smooth', xfCurveAmount: 0.5, xfReverse: false, masterVolume: 0.8, boothVolume: 0.7, phonesVolume: 0.6, phonesMix: 0.5, phonesSplit: false, limiter: true, monoMaster: false, micVolume: 0, micEnabled: false };
  meters: MixerMeters = { channels: [zeroMeter(), zeroMeter(), zeroMeter(), zeroMeter()], master: zeroMeter(), booth: zeroMeter(), phones: zeroMeter(), sampler: zeroMeter() };
  getChannel(c: DeckId): ChannelState { return this.ch[c]; }
  setChannel(c: DeckId, p: Partial<ChannelState>): void { this.ch[c] = { ...this.ch[c], ...p }; this.em.emit('change'); }
  getMaster(): MasterState { return this.m; }
  setMaster(p: Partial<MasterState>): void { this.m = { ...this.m, ...p }; this.em.emit('change'); }
  getMeters(): MixerMeters { return this.meters; }
  on(ev: 'change', cb: () => void): () => void { return this.em.on(ev, cb); }
}

const P = (id: string, label: string, min: number, max: number, def: number, unit?: string) => ({ id, label, min, max, default: def, unit });
export const FX_DESCRIPTORS: FxDescriptor[] = [
  { type: 'none', label: '— none —', beatSynced: false, params: [] },
  { type: 'echo', label: 'Echo', beatSynced: true, params: [P('feedback', 'Feedback', 0, 1, 0.5), P('tone', 'Tone', -1, 1, 0), P('spread', 'Spread', 0, 1, 0.3)] },
  { type: 'reverb', label: 'Reverb', beatSynced: false, params: [P('size', 'Size', 0, 1, 0.6), P('damp', 'Damping', 0, 1, 0.4), P('predelay', 'Pre-delay', 0, 200, 20, 'ms')] },
  { type: 'flanger', label: 'Flanger', beatSynced: true, params: [P('depth', 'Depth', 0, 1, 0.7), P('feedback', 'Feedback', 0, 0.95, 0.5)] },
  { type: 'phaser', label: 'Phaser', beatSynced: true, params: [P('depth', 'Depth', 0, 1, 0.6), P('stages', 'Stages', 2, 12, 6)] },
  { type: 'hpf', label: 'High-pass', beatSynced: false, params: [P('freq', 'Cutoff', 20, 8000, 200, 'Hz'), P('res', 'Resonance', 0, 1, 0.3)] },
  { type: 'bitcrush', label: 'Bit crusher', beatSynced: false, params: [P('bits', 'Bits', 2, 16, 8), P('rate', 'Rate', 0, 1, 0.5)] },
  { type: 'roll', label: 'Roll', beatSynced: true, params: [] },
  { type: 'spiral', label: 'Spiral', beatSynced: true, params: [P('feedback', 'Feedback', 0, 1, 0.6), P('pitch', 'Pitch', -12, 12, 0, 'st')] },
];

export class StubEffects implements IEffects {
  private em = new Emitter<{ change: [] }>();
  readonly descriptors = FX_DESCRIPTORS;
  units: FxUnitState[] = [0, 1].map((u) => ({
    unit: u, dryWet: 0.5, beats: 1, bpmSource: 'master', enabled: u === 0, postFader: false, targets: u === 0 ? [{ kind: 'channel', ch: 0 }] : [{ kind: 'master' }],
    slots: [this.slot(u === 0 ? 'echo' : 'reverb', true), this.slot(u === 0 ? 'flanger' : 'hpf', false), this.slot('none', false)],
  }));
  private slot(type: FxSlotState['type'], on: boolean): FxSlotState {
    const d = FX_DESCRIPTORS.find((x) => x.type === type)!;
    return { type, on, params: Object.fromEntries(d.params.map((p) => [p.id, p.default])) };
  }
  getUnit(u: number): FxUnitState { return this.units[u]; }
  setUnit(u: number, p: Partial<FxUnitState>): void { this.units[u] = { ...this.units[u], ...p }; this.em.emit('change'); }
  setSlot(u: number, s: number, p: Partial<FxSlotState>): void {
    const slots = [...this.units[u].slots];
    const next = { ...slots[s], ...p };
    if (p.type && p.type !== slots[s].type && !p.params) next.params = this.slot(p.type, next.on).params;
    slots[s] = next;
    this.units[u] = { ...this.units[u], slots };
    this.em.emit('change');
  }
  momentary(_u: number, _d: boolean): void {}
  on(ev: 'change', cb: () => void): () => void { return this.em.on(ev, cb); }
}

export class StubSampler implements ISampler {
  private em = new Emitter<{ change: [] }>();
  slots: SamplerSlotState[] = Array.from({ length: 16 }, (_, i) => ({
    slot: i, name: i < 6 ? ['Air Horn', 'Vox Hey', 'Snare Roll', 'Riser 8', 'Laser', 'Crowd'][i] : null, loaded: i < 6, playing: false,
    mode: i === 2 || i === 3 ? 'loop' : 'oneshot', volume: 0.8, pitch: 0, sync: i === 3, bpm: i === 3 ? 126 : null, color: ['#ff4f81', '#ffb21f', '#22c3e6', '#9ad13d', '#c84dff', '#ff6a1f'][i] ?? '#c06bff',
  }));
  getSlots(): SamplerSlotState[] { return this.slots; }
  loadSlot(slot: number, _pcm: PcmData, name: string, bpm?: number | null): void { this.slots[slot] = { ...this.slots[slot], name, loaded: true, bpm: bpm ?? null }; }
  clearSlot(slot: number): void { this.slots[slot] = { ...this.slots[slot], name: null, loaded: false, playing: false }; }
  trigger(slot: number, down: boolean): void { const s = this.slots[slot]; if (!s.loaded) return; this.slots[slot] = { ...s, playing: s.mode === 'gate' ? down : down ? !s.playing || s.mode === 'oneshot' : s.playing }; if (s.mode === 'oneshot' && down) setTimeout(() => { this.slots[slot] = { ...this.slots[slot], playing: false }; }, 900); }
  stop(slot: number): void { this.slots[slot] = { ...this.slots[slot], playing: false }; }
  setSlot(slot: number, p: Partial<SamplerSlotState>): void { this.slots[slot] = { ...this.slots[slot], ...p }; }
  async recordToSlot(): Promise<void> {}
  setOutputChannel(): void {}
  setMasterVolume(): void {}
  on(ev: 'change', cb: () => void): () => void { return this.em.on(ev, cb); }
}

export class StubRecorder implements IRecorder {
  private em = new Emitter<{ change: [] }>();
  st: RecorderState = { recording: false, paused: false, elapsedSec: 0, bytes: 0, format: 'wav16', mp3Bitrate: 320, level: zeroMeter(), remainingSec: 3 * 3600 + 25 * 60, fileName: null, error: null };
  getState(): RecorderState { return this.st; }
  async start(o: { format: RecorderState['format'] }): Promise<void> { this.st = { ...this.st, recording: true, elapsedSec: 0, bytes: 0, format: o.format }; }
  pause(): void {}
  resume(): void {}
  async stop(): Promise<{ blob: Blob; fileName: string }> { this.st = { ...this.st, recording: false }; return { blob: new Blob([new Uint8Array(44)], { type: 'audio/wav' }), fileName: 'nexus-mix.wav' }; }
  async listRecoverable() { return []; }
  async recover(): Promise<{ blob: Blob; fileName: string }> { throw new Error('nothing to recover'); }
  on(ev: 'change', cb: () => void): () => void { return this.em.on(ev, cb); }
  tick(dt: number, level: MeterReading): void { if (this.st.recording) this.st = { ...this.st, elapsedSec: this.st.elapsedSec + dt, bytes: this.st.bytes + dt * 176400, level }; }
}

export class StubEngine implements IAudioEngine {
  readonly decks = [0, 1, 2, 3].map((d) => new StubDeck(d as DeckId));
  readonly mixer = new StubMixer();
  readonly effects = new StubEffects();
  readonly sampler = new StubSampler();
  readonly recorder = new StubRecorder();
  private em = new Emitter<{ stats: [unknown?]; 'device-change': [unknown?]; error: [unknown?] }>();
  state: AudioContextState = 'suspended';
  settings: AudioSettings = { sampleRate: null, latencyHint: 'interactive', routing: { deviceId: '', masterPair: 0, boothPair: null, phonesPair: 1, phonesDeviceId: null, deckDirectPairs: null }, inputDeviceId: null };
  private last = performance.now();
  constructor() {
    const loop = () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      const mc = this.getMasterClock();
      for (const d of this.decks) d.tick(dt, mc?.beatPhase ?? null);
      const m = this.mixer;
      let master = 0;
      this.decks.forEach((d, i) => {
        const lv = d.levelAt() * m.ch[i].fader * (1 + m.ch[i].eqLow * 0.2);
        master = Math.max(master, lv * 0.95);
        m.meters.channels[i] = { peakL: lv, peakR: lv * 0.97, rmsL: lv * 0.6, rmsR: lv * 0.58, clip: lv > 0.995 };
      });
      m.meters.master = { peakL: master * m.m.masterVolume * 1.2, peakR: master * m.m.masterVolume * 1.15, rmsL: master * 0.6, rmsR: master * 0.6, clip: false };
      m.meters.sampler = { peakL: this.sampler.slots.some((s) => s.playing) ? 0.6 : 0, peakR: this.sampler.slots.some((s) => s.playing) ? 0.55 : 0, rmsL: 0, rmsR: 0, clip: false };
      this.recorder.tick(dt, m.meters.master);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  async init(): Promise<void> {}
  async resume(): Promise<void> { this.state = 'running'; }
  async decode(): Promise<PcmData> { throw new Error('stub'); }
  getSettings(): AudioSettings { return this.settings; }
  async applySettings(s: Partial<AudioSettings>): Promise<void> { this.settings = { ...this.settings, ...s }; }
  async listDevices(): Promise<AudioDeviceInfo[]> {
    return [{ id: 'dev-a', label: 'Built-in Output', kind: 'output', maxChannels: 2 }, { id: 'dev-b', label: 'USB Audio Interface 4x4', kind: 'output', maxChannels: 4 }, { id: 'in-a', label: 'Built-in Microphone', kind: 'input' }];
  }
  getStats(): EngineStats { return { sampleRate: 48000, baseLatency: 0.0027, outputLatency: 0.0083, maxChannels: 4, dropouts: 0, dspLoad: 0.18 + 0.04 * Math.sin(performance.now() / 900), state: this.state, backend: 'webaudio' }; }
  getMasterClock(): { bpm: number; deck: DeckId | null; beatPhase: number } | null {
    const m = this.decks.find((d) => d.st.isMaster && d.st.bpm);
    return m ? { bpm: m.st.bpm!, deck: m.id, beatPhase: m.st.beatPhase } : null;
  }
  on(ev: 'stats' | 'device-change' | 'error', cb: (e?: unknown) => void): () => void { return this.em.on(ev, cb); }
  async dispose(): Promise<void> {}
}
