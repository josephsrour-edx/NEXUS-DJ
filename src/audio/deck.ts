/**
 * IDeck implementation (main thread). Transport, tempo, sync and jog logic;
 * cues/loops live in DeckCues (deck-cues.ts). Audio runs in the deck worklet.
 */
import { Emitter } from '../core/emitter';
import type {
  AnalysisResult, BeatGrid, CuePoint, DeckId, DeckLoadInfo, DeckState, IDeck, JogMode,
  StemName, StemPcm, TempoRange, TrackId, WaveformData,
} from '../core/types';
import { STEM_NAMES } from '../core/types';
import * as bg from './beatgrid';
import { DeckLink, adoptPcm, adoptStems, type OwnedPcm } from './deck-link';
import { S, type DeckCommand } from './dsp/protocol';
import { DeckCues } from './deck-cues';
import type { SyncDeckView, SyncManager } from './sync';

export interface DeckHost {
  /** Current context frame (ctx.currentTime × sampleRate), 0 when no context. */
  nowFrame(): number;
  readonly sync: SyncManager;
  error(e: unknown): void;
}

export const TEMPO_RANGES: TempoRange[] = [6, 10, 16, 25, 50, 100];
const BEND_MAX = 0.04;

type DeckEvents = { state: []; loaded: []; cues: []; grid: []; stems: [] };

export class Deck implements IDeck, SyncDeckView {
  readonly link = new DeckLink();
  private ev = new Emitter<DeckEvents>();
  private pcm: OwnedPcm | null = null;
  private pcmLost = false;
  trackId: TrackId | null = null;
  analysis: AnalysisResult | null = null;
  grid: BeatGrid | null = null;
  private loading = false;
  wantPlay = false;
  cueing = false;
  private lastEnded = 0;

  // tempo
  pitchFader = 0;
  tempoRange: TempoRange = 10;
  private bend = 0;
  private syncRateV: number | null = null;
  private phaseCorr = 1;
  /** Latched tempo relation to the sync leader (×0.5 / ×1 / ×2), decided once when locking on. */
  private syncLatch: { leader: DeckId; mult: number } | null = null;
  private lastSyncTickMs = 0;
  private sentRate = NaN;
  keyLock = false;
  keyShift = 0;
  sync = false;
  quantize = true;
  slip = false;
  reverse = false;
  censor = false;
  jogMode: JogMode = 'vinyl';
  jogTouched = false;
  startTimeSec = 0;
  stopTimeSec = 0;
  readonly cues: DeckCues;
  // stems
  private stems: StemPcm | null = null;
  private readonly stemGains = [1, 1, 1, 1];
  private readonly stemMuted = [false, false, false, false];

  constructor(readonly id: DeckId, private host: DeckHost) {
    this.cues = new DeckCues(this);
    this.link.onSnapshot = () => this.onSnapshot();
  }

  // ───────── engine plumbing ─────────
  attach(ctx: AudioContext): AudioWorkletNode {
    const node = this.link.attach(ctx);
    this.sentRate = NaN;
    this.pushAll();
    return node;
  }

  /** Before a context rebuild: remember position/transport, retrieve PCM. */
  async detach(): Promise<{ posSec: number; playing: boolean }> {
    const st = { posSec: this.getState().position, playing: this.wantPlay };
    const back = await this.link.detach(this.pcm);
    if (this.pcm && !back) {
      this.pcmLost = true;
      this.host.error({ kind: 'deck-reload-required', deck: this.id, trackId: this.trackId, message: 'Audio device was lost; the track must be reloaded on this deck' });
    }
    this.pcm = back;
    return st;
  }

  /** After attach() on the new context: restore the track and transport. */
  restore(st: { posSec: number; playing: boolean }): void {
    if (this.pcm) {
      this.link.sendPcm(this.pcm, st.posSec);
      if (this.stems) this.link.sendStems(this.stems);
      this.cues.pushLoop();
      if (st.playing) this.send({ t: 'transport', play: true });
    } else if (this.pcmLost) {
      this.wantPlay = false;
    }
  }

  private pushAll(): void {
    this.send({ t: 'keylock', on: this.keyLock });
    this.send({ t: 'keyshift', semitones: this.keyShift });
    this.send({ t: 'reverse', on: this.reverse });
    this.send({ t: 'slip', on: this.slip });
    this.send({ t: 'jog-mode', mode: this.jogMode });
    this.send({ t: 'start-time', sec: this.startTimeSec });
    this.send({ t: 'stop-time', sec: this.stopTimeSec });
    this.sendStemGains();
    this.applyRate();
  }

  send(cmd: DeckCommand): void { this.link.send(cmd); }

  private onSnapshot(): void {
    const ended = this.link.snap[S.ENDED];
    if (ended !== this.lastEnded) {
      this.lastEnded = ended;
      if (this.wantPlay) { this.wantPlay = false; this.cueing = false; this.host.sync.update(); }
    }
  }

  /** ~60 Hz from the engine: poll SAB, sync correction, emit state. */
  tick(): void {
    this.link.poll();
    this.onSnapshot();
    this.updateSync();
    if (this.trackId) this.ev.emit('state');
  }

  // ───────── SyncDeckView ─────────
  isLoaded() { return this.trackId !== null && !this.loading; }
  isPlaying() { return this.wantPlay; }
  isSynced() { return this.sync; }
  effectiveBpm(): number | null {
    const o = this.originalBpm();
    return o === null ? null : o * this.baseRate();
  }
  beatAtFrame(frame: number): number | null {
    if (!this.grid) return null;
    return bg.beatAt(this.grid, this.positionAtFrame(frame));
  }

  // ───────── state ─────────
  get srcRate(): number { return this.link.snap[S.SRC_RATE] || this.pcm?.sampleRate || 44100; }
  get duration(): number { return this.pcm ? this.pcm.length / this.pcm.sampleRate : (this.link.snap[S.LENGTH] / this.srcRate) || 0; }

  positionAtFrame(frame: number): number {
    return this.link.positionAt(frame) / this.srcRate;
  }
  position(): number { return this.positionAtFrame(this.host.nowFrame()); }

  originalBpm(): number | null {
    if (this.grid) return bg.bpmAt(this.grid, this.position());
    return this.analysis?.bpm ?? null;
  }

  /** Tempo multiplier excluding temporary bend / phase correction. */
  baseRate(): number {
    return this.syncRateV ?? bg.rateForFader(this.pitchFader, this.tempoRange);
  }
  rate(): number { return this.baseRate() * (1 + this.bend * BEND_MAX) * this.phaseCorr; }

  getState(): DeckState {
    const pos = this.position();
    const s = this.link.snap;
    const ob = this.originalBpm();
    const rate = this.rate();
    const dur = this.duration;
    const following = this.sync && this.syncRateV !== null;
    const loop = this.cues.loop;
    return {
      deck: this.id,
      trackId: this.trackId,
      playState: !this.trackId ? 'empty' : this.loading ? 'loading' : this.cueing ? 'cueing' : this.wantPlay ? 'playing' : 'stopped',
      position: pos,
      duration: dur,
      rate,
      pitchFader: following ? Math.max(-1, Math.min(1, bg.faderForRate(this.baseRate(), this.tempoRange))) : this.pitchFader,
      tempoRange: this.tempoRange,
      keyLock: this.keyLock,
      keyShift: this.keyShift,
      originalBpm: ob,
      bpm: ob === null ? null : ob * this.baseRate(),
      sync: this.sync,
      isMaster: this.host.sync.master === this.id,
      quantize: this.quantize,
      slip: this.slip,
      slipPosition: s[S.SHADOW] >= 0 ? s[S.SHADOW] / this.srcRate : null,
      reverse: this.reverse,
      jogMode: this.jogMode,
      jogTouched: this.jogTouched,
      cuePoint: this.cues.cuePoint,
      loop: { ...loop },
      beatPhase: this.grid ? bg.beatPhase(this.grid, pos) : 0,
      beatInBar: this.grid ? bg.beatInBar(this.grid, pos) : 0,
      endWarning: !!this.trackId && this.wantPlay && dur - pos < 30,
      censor: this.censor,
    };
  }

  // ───────── load ─────────
  async load(info: DeckLoadInfo): Promise<void> {
    this.loading = true;
    this.ev.emit('state');
    try {
      if (this.trackId) this.unloadInternal();
      const pcm = adoptPcm(info.pcm);
      this.pcm = pcm;
      this.pcmLost = false;
      this.trackId = info.trackId;
      this.syncLatch = null;
      this.analysis = info.analysis ?? null;
      this.grid = info.analysis?.beatGrid ?? null;
      this.cues.reset(info.cues ?? []);
      // a new track starts with every stem audible
      this.stems = null;
      this.stemGains.fill(1);
      this.stemMuted.fill(false);
      this.sendStemGains();
      const start = this.analysis ? Math.max(0, this.analysis.silence.startSec) : 0;
      this.cues.cuePoint = start;
      this.wantPlay = false;
      this.cueing = false;
      this.lastEnded = this.link.snap[S.ENDED];
      this.link.snap[S.POS] = start * pcm.sampleRate;
      this.link.snap[S.LENGTH] = pcm.length;
      this.link.snap[S.SRC_RATE] = pcm.sampleRate;
      this.link.snap[S.SPEED] = 0;
      this.link.sendPcm(pcm, start);
      if (this.sync) this.host.sync.update();
    } finally {
      this.loading = false;
    }
    this.applyRate();
    this.ev.emit('loaded');
    this.ev.emit('grid');
    this.ev.emit('cues');
    this.ev.emit('stems');
    this.ev.emit('state');
  }

  private unloadInternal(): void {
    this.send({ t: 'unload', returnPcm: false });
    this.pcm = null;
    this.stems = null;
    this.trackId = null;
    this.analysis = null;
    this.grid = null;
    this.wantPlay = false;
    this.cueing = false;
    this.cues.reset([]);
    this.link.snap.fill(0);
    this.link.snap[S.SHADOW] = -1;
    this.previewWaveform = null;
    this.host.sync.update();
  }

  unload(): void {
    if (!this.trackId) return;
    this.unloadInternal();
    this.syncRateV = null;
    this.applyRate();
    this.ev.emit('cues');
    this.ev.emit('grid');
    this.ev.emit('stems');
    this.ev.emit('state');
  }

  // ───────── stems ─────────
  setStems(stems: StemPcm | null): void {
    if (stems) {
      const pcm = this.pcm;
      if (!pcm || stems.length !== pcm.length || stems.sampleRate !== pcm.sampleRate) {
        throw new Error('Stems do not match the track loaded on this deck');
      }
      this.stems = adoptStems(stems);
      this.link.sendStems(this.stems);
    } else {
      this.stems = null;
      this.send({ t: 'stems', stems: null });
    }
    this.ev.emit('stems');
  }
  hasStems(): boolean { return this.stems !== null; }
  setStemGain(stem: StemName, gain: number): void {
    const i = STEM_NAMES.indexOf(stem);
    if (i < 0 || !Number.isFinite(gain)) return;
    this.stemGains[i] = Math.max(0, Math.min(1, gain));
    this.sendStemGains();
    this.ev.emit('stems');
  }
  setStemMute(stem: StemName, muted: boolean): void {
    const i = STEM_NAMES.indexOf(stem);
    if (i < 0) return;
    this.stemMuted[i] = muted;
    this.sendStemGains();
    this.ev.emit('stems');
  }
  getStemMix(): { gains: number[]; muted: boolean[] } {
    return { gains: [...this.stemGains], muted: [...this.stemMuted] };
  }
  private sendStemGains(): void {
    this.send({ t: 'stem-gains', g: this.stemGains.map((g, i) => (this.stemMuted[i] ? 0 : g)) });
  }

  setAnalysis(a: AnalysisResult): void {
    this.analysis = a;
    if (!this.grid || !this.grid.locked || a.beatGrid.locked) this.grid = a.beatGrid;
    this.ev.emit('grid');
    this.ev.emit('state');
  }
  setBeatGrid(g: BeatGrid): void { this.grid = g; this.ev.emit('grid'); this.ev.emit('state'); }
  getBeatGrid(): BeatGrid | null { return this.grid; }
  getWaveform(): WaveformData | null { return this.analysis?.waveform ?? this.previewWaveform; }
  /** Fast-path waveform shown while full analysis is still running (cleared on load/unload). */
  setWaveform(w: WaveformData | null): void { this.previewWaveform = w; this.ev.emit('state'); }
  private previewWaveform: WaveformData | null = null;
  getCues(): CuePoint[] { return this.cues.list(); }
  emitCues(): void { this.ev.emit('cues'); this.ev.emit('state'); }

  // ───────── transport ─────────
  play(): void {
    if (!this.trackId || this.loading) return;
    if (this.cueing) { this.cueing = false; this.wantPlay = true; this.ev.emit('state'); return; }
    if (this.wantPlay) return;
    this.wantPlay = true;
    const rel = this.phaseAlignOffset();
    this.send({ t: 'transport', play: true, seekRelSec: rel || undefined });
    this.host.sync.update();
    this.ev.emit('state');
  }
  pause(): void {
    if (!this.wantPlay && !this.cueing) return;
    this.wantPlay = false;
    this.cueing = false;
    this.send({ t: 'transport', play: false });
    this.host.sync.update();
    this.ev.emit('state');
  }
  togglePlay(): void { if (this.wantPlay && !this.cueing) this.pause(); else this.play(); }

  /** Internal transport used by cue logic. */
  transport(play: boolean | undefined, seekSec?: number, cueing = false): void {
    if (play !== undefined) { this.wantPlay = play; this.cueing = play && cueing; }
    this.send({ t: 'transport', play, seekSec });
    this.host.sync.update();
    this.ev.emit('state');
  }

  cue(down: boolean): void { this.cues.cdjCue(down); }
  setCuePoint(sec?: number): void { this.cues.setCuePoint(sec); }

  seek(sec: number): void {
    if (!this.trackId) return;
    const t = Math.max(0, Math.min(this.duration, sec));
    this.send({ t: 'transport', seekSec: t });
    this.link.snap[S.POS] = t * this.srcRate; // optimistic until the worklet publishes
    this.link.snap[S.FRAME] = this.host.nowFrame();
    this.ev.emit('state');
  }
  seekRel(sec: number): void { if (this.trackId) this.send({ t: 'transport', seekRelSec: sec }); }
  restart(): void { this.seek(0); }

  setReverse(on: boolean): void { this.reverse = on; this.send({ t: 'reverse', on }); this.ev.emit('state'); }
  brake(stopSec: number): void {
    if (!this.wantPlay) return;
    this.wantPlay = false;
    this.cueing = false;
    this.send({ t: 'brake', sec: Math.max(0, stopSec) });
    this.host.sync.update();
    this.ev.emit('state');
  }
  /** Spin-back (extension beyond IDeck): reverse spin that decays to a stop over `sec`. */
  spinback(sec = 1): void {
    if (!this.trackId) return;
    this.wantPlay = false;
    this.cueing = false;
    this.send({ t: 'spinback', sec });
    this.host.sync.update();
    this.ev.emit('state');
  }
  setStartTime(sec: number): void { this.startTimeSec = Math.max(0, sec); this.send({ t: 'start-time', sec: this.startTimeSec }); }
  /** Pause ramp-down time (extension; 0 = instant CDJ stop). */
  setStopTime(sec: number): void { this.stopTimeSec = Math.max(0, sec); this.send({ t: 'stop-time', sec: this.stopTimeSec }); }

  // ───────── tempo ─────────
  setPitchFader(v: number): void {
    this.pitchFader = Math.max(-1, Math.min(1, v));
    this.applyRate();
    this.ev.emit('state');
  }
  setTempoRange(r: TempoRange): void {
    const rate = bg.rateForFader(this.pitchFader, this.tempoRange);
    this.tempoRange = r;
    // keep the tempo, move the fader (clamped to the new range)
    this.pitchFader = Math.max(-1, Math.min(1, bg.faderForRate(rate, r)));
    this.applyRate();
    this.ev.emit('state');
  }
  cycleTempoRange(): void {
    const i = TEMPO_RANGES.indexOf(this.tempoRange);
    this.setTempoRange(TEMPO_RANGES[(i + 1) % TEMPO_RANGES.length]);
  }
  pitchBend(amount: number): void {
    this.bend = Math.max(-1, Math.min(1, amount));
    this.applyRate();
  }
  setKeyLock(on: boolean): void { this.keyLock = on; this.send({ t: 'keylock', on }); this.ev.emit('state'); }
  setKeyShift(semitones: number): void {
    this.keyShift = Math.max(-12, Math.min(12, Math.round(semitones * 100) / 100));
    this.send({ t: 'keyshift', semitones: this.keyShift });
    this.ev.emit('state');
  }
  setBpm(bpm: number): void {
    const ob = this.originalBpm();
    if (!ob || !(bpm > 0)) return;
    if (this.sync && this.host.sync.leaderFor(this)) this.setSync(false);
    const rate = bpm / ob;
    let f = bg.faderForRate(rate, this.tempoRange);
    if (Math.abs(f) > 1) {
      const r = TEMPO_RANGES.find((x) => Math.abs(bg.faderForRate(rate, x)) <= 1) ?? 100;
      this.tempoRange = r;
      f = bg.faderForRate(rate, r);
    }
    this.pitchFader = Math.max(-1, Math.min(1, f));
    this.applyRate();
    this.ev.emit('state');
  }

  applyRate(): void {
    const r = this.rate();
    if (!(Math.abs(r - this.sentRate) <= 1e-9)) { // NaN-safe: first call always sends
      this.sentRate = r;
      this.send({ t: 'tempo', rate: r });
    }
  }

  // ───────── sync ─────────
  setSync(on: boolean): void {
    if (on === this.sync) return;
    if (!on) {
      // keep the current tempo: move the fader (expanding the range if needed)
      const rate = this.baseRate();
      this.sync = false;
      this.syncRateV = null;
      this.syncLatch = null;
      this.phaseCorr = 1;
      let f = bg.faderForRate(rate, this.tempoRange);
      if (Math.abs(f) > 1) {
        this.tempoRange = TEMPO_RANGES.find((x) => Math.abs(bg.faderForRate(rate, x)) <= 1) ?? 100;
        f = bg.faderForRate(rate, this.tempoRange);
      }
      this.pitchFader = Math.max(-1, Math.min(1, f));
      if (this.host.sync.master === this.id) {
        const sm = this.host.sync;
        sm.setMaster(null, false);
        sm.update();
      }
      this.applyRate();
    } else {
      this.sync = true;
      this.host.sync.onSyncEngaged(this);
      this.updateSync();
      const rel = this.wantPlay ? this.phaseAlignOffset() : 0;
      if (rel) this.seekRel(rel);
    }
    this.ev.emit('state');
  }
  setMaster(): void {
    if (!this.trackId || this.effectiveBpm() === null) return;
    if (this.sync) {
      // freeze our current tempo as the master tempo
      const r = this.baseRate();
      this.syncRateV = null;
      this.pitchFader = Math.max(-1, Math.min(1, bg.faderForRate(r, this.tempoRange)));
    }
    this.host.sync.setMaster(this.id, true);
    this.applyRate();
    this.ev.emit('state');
  }
  setQuantize(on: boolean): void { this.quantize = on; this.ev.emit('state'); }

  /** Phase error (beats, follower units) against the leader right now; null when n/a. */
  private phaseNow(): { err: number; spb: number } | null {
    if (!this.sync || !this.grid) return null;
    const leader = this.host.sync.leaderFor(this);
    if (!leader || !leader.isPlaying()) return null;
    const lb = leader.effectiveBpm();
    const ob = this.originalBpm();
    if (!lb || !ob) return null;
    const f = this.host.nowFrame();
    const mb = leader.beatAtFrame(f);
    if (mb === null) return null;
    const pos = this.positionAtFrame(f);
    const mult = this.syncLatch?.leader === leader.id ? this.syncLatch.mult : bg.syncMultiplier(lb, ob); // 0.5 / 1 / 2 tempo relation
    return { err: bg.phaseError(mb * mult, bg.beatAt(this.grid, pos)), spb: bg.secondsPerBeatAt(this.grid, pos) };
  }

  /** Track seconds to jump so this deck's beat phase matches the leader (0 when n/a). */
  phaseAlignOffset(): number {
    const p = this.phaseNow();
    if (!p || Math.abs(p.err) < 0.002) return 0;
    this.lastPhaseSeek = performance.now();
    return p.err * p.spb;
  }
  private lastPhaseSeek = 0;

  private updateSync(): void {
    const nowMs = performance.now();
    const tickSec = this.lastSyncTickMs ? (nowMs - this.lastSyncTickMs) / 1000 : 0.016;
    this.lastSyncTickMs = nowMs;
    if (!this.sync || !this.trackId) {
      this.syncLatch = null;
      if (this.syncRateV !== null || this.phaseCorr !== 1) { this.syncRateV = null; this.phaseCorr = 1; this.applyRate(); }
      return;
    }
    const leader = this.host.sync.leaderFor(this);
    const ob = this.originalBpm();
    const lb = leader?.effectiveBpm() ?? null;
    if (!leader || lb === null || !ob) {
      // we are master (or nothing to follow): fader-controlled tempo
      this.syncLatch = null;
      if (this.syncRateV !== null) {
        this.pitchFader = Math.max(-1, Math.min(1, bg.faderForRate(this.syncRateV, this.tempoRange)));
        this.syncRateV = null;
      }
      this.phaseCorr = 1;
      this.applyRate();
      return;
    }
    if (this.syncLatch?.leader !== leader.id) this.syncLatch = { leader: leader.id, mult: bg.syncMultiplier(lb, ob) };
    this.syncRateV = bg.syncRate(lb, ob, true, this.syncLatch.mult);
    // continuous phase lock (needs grids on both sides and both playing)
    let corr = 1;
    const p = this.wantPlay ? this.phaseNow() : null;
    if (p) {
      if (Math.abs(p.err) > 0.1) {
        if (!this.jogTouched && performance.now() - this.lastPhaseSeek > 150) {
          this.lastPhaseSeek = performance.now();
          this.seekRel(p.err * p.spb);
        }
      } else corr = bg.phaseCorrection(p.err, p.spb, this.syncRateV, bg.phaseConvergeSec(tickSec));
    }
    this.phaseCorr = corr;
    this.applyRate();
  }

  beatJump(beats: number): void { this.cues.beatJump(beats); }

  // ───────── jog ─────────
  setJogMode(m: JogMode): void { this.jogMode = m; this.send({ t: 'jog-mode', mode: m }); this.ev.emit('state'); }
  jogTouch(touched: boolean): void {
    if (touched === this.jogTouched) return;
    this.jogTouched = touched;
    this.send({ t: 'jog-touch', on: touched });
    this.ev.emit('state');
  }
  jogTurn(deltaRevolutions: number): void { if (deltaRevolutions) this.send({ t: 'jog-turn', revs: deltaRevolutions }); }
  jogSearch(deltaRevolutions: number): void { if (deltaRevolutions) this.send({ t: 'jog-search', revs: deltaRevolutions }); }

  // ───────── cues & loops (delegated) ─────────
  hotCue(slot: number, down: boolean): void { this.cues.hotCue(slot, down); }
  deleteHotCue(slot: number): void { this.cues.deleteHotCue(slot); }
  addMemoryCue(): CuePoint | null { return this.cues.addMemoryCue(); }
  jumpToCue(id: string): void { this.cues.jumpToCue(id); }
  deleteCue(id: string): void { this.cues.deleteCue(id); }
  loopIn(): void { this.cues.loopIn(); }
  loopOut(): void { this.cues.loopOut(); }
  reloop(): void { this.cues.reloop(); }
  exitLoop(): void { this.cues.exitLoop(); }
  autoLoop(beats: number): void { this.cues.autoLoop(beats); }
  loopHalve(): void { this.cues.resize(0.5); }
  loopDouble(): void { this.cues.resize(2); }
  loopMove(beats: number): void { this.cues.move(beats); }
  loopRoll(beats: number, down: boolean): void { this.cues.roll(beats, down); }
  saveLoop(slot?: number): CuePoint | null { return this.cues.saveLoop(slot); }
  setSlip(on: boolean): void { this.slip = on; this.send({ t: 'slip', on }); this.ev.emit('state'); }
  setCensor(on: boolean): void { this.censor = on; this.send({ t: 'censor', on }); this.ev.emit('state'); }

  on(ev: 'state' | 'loaded' | 'cues' | 'grid' | 'stems', cb: () => void): () => void { return this.ev.on(ev, cb); }
  emitState(): void { this.ev.emit('state'); }
}
