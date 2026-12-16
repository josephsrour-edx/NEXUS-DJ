/**
 * Browser IAudioEngine: owns the AudioContext and wires decks → mixer →
 * outputs. Handles device selection/changes, context loss + rebuild
 * (deck state preserved), watchdog stats, and the periodic control tick.
 */
import { Emitter } from '../core/emitter';
import type { FxFactory } from '../core/fx-contract';
import type {
  AudioDeviceInfo, AudioSettings, ChannelId, DeckId, EngineStats, IAudioEngine, PcmData,
} from '../core/types';
import { CaptureTap } from './capture';
import { Deck, type DeckHost } from './deck';
import { sabAvailable } from './deck-link';
import { S } from './dsp/protocol';
import { Effects, type SettingsStore } from './effects';
import { DropoutDetector } from './meters';
import { Mixer } from './mixer';
import { ExternalInput, OutputRouter } from './outputs';
import { Recorder } from './recorder';
import { Sampler } from './sampler';
import { SyncManager } from './sync';
import { loadWorklets } from './worklets/urls';

export interface AudioEngineOptions {
  fxFactory: FxFactory;
  /** Settings store for FX presets (ILibrary satisfies it). */
  settings?: SettingsStore;
  /** MP3 encoder worker factory (defaults to the bundled lamejs worker). */
  mp3Worker?: () => Worker;
}

export const defaultSettings = (): AudioSettings => ({
  sampleRate: null,
  latencyHint: 'interactive',
  routing: { deviceId: '', masterPair: 0, boothPair: null, phonesPair: null, phonesDeviceId: null, deckDirectPairs: null },
  inputDeviceId: null,
});

type EngineEvents = { stats: [unknown?]; 'device-change': [unknown?]; error: [unknown?] };

export class AudioEngine implements IAudioEngine {
  readonly decks: readonly Deck[];
  readonly mixer = new Mixer();
  readonly effects: Effects;
  readonly sampler: Sampler;
  readonly recorder: Recorder;
  readonly sync: SyncManager;
  private ev = new Emitter<EngineEvents>();
  private settings: AudioSettings = defaultSettings();
  ctx: AudioContext | null = null;
  private deckNodes: (AudioNode | null)[] = [null, null, null, null];
  private router = new OutputRouter();
  private ext = new ExternalInput();
  private recTap = new CaptureTap();
  private closing = false;
  private rebuilding: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private watchdog = new DropoutDetector(48000);
  private lastFrame = -1;
  private loadSample = { t: 0, frame: 0, ms: 0 };
  private dspLoad = 0;
  private renderCapacityLoad: number | null = null;
  private deviceLost = false;
  private onDeviceChange = () => void this.handleDeviceChange();

  constructor(private opts: AudioEngineOptions) {
    this.sync = new SyncManager(() => this.decks);
    const host: DeckHost = {
      nowFrame: () => (this.ctx ? this.ctx.currentTime * this.ctx.sampleRate : 0),
      sync: this.sync,
      error: (e) => this.ev.emit('error', e),
    };
    this.decks = ([0, 1, 2, 3] as DeckId[]).map((i) => new Deck(i, host));
    this.effects = new Effects(opts.fxFactory, opts.settings ?? null);
    this.sampler = new Sampler({
      masterBpm: () => this.getMasterClock()?.bpm ?? null,
      captureMaster: (sec) => this.captureMaster(sec),
      routeSampler: (out, target) => this.routeSampler(out, target),
      setSamplerVolume: (v) => this.mixer.setSamplerVolume(v),
    });
    this.recorder = new Recorder({
      sampleRate: () => this.ctx?.sampleRate ?? null,
      startTap: (source, sink) => {
        const node = source === 'booth' ? this.mixer.boothOut : this.mixer.masterOut;
        if (!this.ctx || !node) throw new Error('Audio engine is not running');
        this.recSource = source;
        this.recTap.attach(this.ctx, node);
        this.recTap.start(sink);
      },
      stopTap: async () => { await this.recTap.stop(); this.recTap.detach(); },
    }, { mp3Worker: opts.mp3Worker });
    this.mixer.onNeedExternal = () => void this.openExternal();
    this.mixer.on('change', () => this.syncMic());
  }
  private recSource: 'master' | 'booth' = 'master';

  // ───────── lifecycle ─────────
  async init(settings?: Partial<AudioSettings>): Promise<void> {
    this.settings = mergeSettings(this.settings, settings);
    await this.build();
    // tracks loaded before init (no context yet) are pushed to their worklets now
    this.decks.forEach((d) => d.restore({ posSec: d.cues.cuePoint, playing: false }));
    navigator.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange);
    this.timer = setInterval(() => this.tick(), 16);
    this.statsTimer = setInterval(() => this.statsTick(), 1000);
  }

  async resume(): Promise<void> {
    if (!this.ctx) await this.init();
    if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume();
  }

  private async build(): Promise<void> {
    const s = this.settings;
    const opts: AudioContextOptions = { latencyHint: s.latencyHint };
    if (s.sampleRate) opts.sampleRate = s.sampleRate;
    const ctx = new AudioContext(opts);
    this.ctx = ctx;
    this.closing = false;
    this.deviceLost = false;
    try {
      await loadWorklets(ctx);
      await this.opts.fxFactory.prepare(ctx);
    } catch (e) {
      this.ev.emit('error', { kind: 'init-failed', message: String(e) });
      throw e;
    }
    this.watchdog = new DropoutDetector(ctx.sampleRate);
    this.lastFrame = -1;
    this.deckNodes = this.decks.map((d) => d.attach(ctx));
    this.mixer.attach(ctx, {
      deck: (i) => this.deckNodes[i] ?? null,
      sampler: () => this.sampler.output,
      external: (i) => (this.ext.isOpen ? this.ext.pair(i) : null),
    });
    this.sampler.attach(ctx);
    this.mixer.reconnectSources(); // channels fed by the sampler
    this.effects.attach(ctx, {
      insertPoint: (k) => this.mixer.insertPoint(k),
      bpmFor: (src) => (src === 'master' ? this.fxMasterBpm() : this.decks[src]?.effectiveBpm() ?? null),
    });
    try {
      await this.router.setDevice(ctx, s.routing.deviceId);
    } catch (e) {
      this.ev.emit('error', { kind: 'device-unavailable', deviceId: s.routing.deviceId, message: String(e) });
      this.settings.routing.deviceId = '';
    }
    this.buildRouting();
    ctx.onstatechange = () => this.onStateChange(ctx);
    ctx.addEventListener('error', () => this.onContextError(ctx));
    const rc = (ctx as AudioContext & { renderCapacity?: EventTarget & { start(o?: { updateInterval: number }): void } }).renderCapacity;
    if (rc) {
      try {
        rc.addEventListener('update', (e: Event) => { this.renderCapacityLoad = (e as Event & { averageLoad: number }).averageLoad; });
        rc.start({ updateInterval: 1 });
      } catch { /* not supported */ }
    }
    this.syncMic();
  }

  private buildRouting(): void {
    if (!this.ctx) return;
    this.router.build(this.ctx, this.settings.routing, {
      master: this.mixer.masterOut, booth: this.mixer.boothOut, phones: this.mixer.phonesOut, decks: this.deckNodes,
    });
    for (const w of this.router.warnings) this.ev.emit('error', { kind: 'routing', message: w });
  }

  private async teardown(): Promise<{ posSec: number; playing: boolean }[]> {
    const states = await Promise.all(this.decks.map((d) => d.detach()));
    const wasRec = this.recorder.getState().recording;
    if (wasRec) this.recTap.detach();
    this.sampler.detach();
    this.effects.detach();
    this.mixer.detach();
    this.router.teardown();
    this.ext.close();
    const ctx = this.ctx;
    this.ctx = null;
    this.deckNodes = [null, null, null, null];
    if (ctx) {
      this.closing = true;
      ctx.onstatechange = null;
      if (ctx.state !== 'closed') await ctx.close().catch(() => undefined);
    }
    return states;
  }

  /** Rebuild the context (settings change or device loss) keeping deck/mixer/fx state. */
  rebuild(): Promise<void> {
    if (this.rebuilding) return this.rebuilding;
    this.rebuilding = (async () => {
      const wasRunning = this.ctx?.state === 'running';
      const states = await this.teardown();
      await this.build();
      this.decks.forEach((d, i) => d.restore(states[i]));
      await this.recorder.onContextChanged(this.ctx!.sampleRate);
      if (this.recorder.getState().recording) {
        const node = this.recSource === 'booth' ? this.mixer.boothOut : this.mixer.masterOut;
        if (node) this.recTap.attach(this.ctx!, node); // tap keeps its sink → continues the file
      }
      if (wasRunning) await this.ctx!.resume().catch(() => undefined);
      this.ev.emit('device-change', { kind: 'rebuilt', sampleRate: this.ctx!.sampleRate });
    })().finally(() => { this.rebuilding = null; });
    return this.rebuilding;
  }

  private onStateChange(ctx: AudioContext): void {
    if (ctx !== this.ctx) return;
    const st = ctx.state as string;
    if (st === 'closed' && !this.closing) {
      this.deviceLost = true;
      this.ev.emit('error', { kind: 'context-closed', message: 'Audio context closed unexpectedly; rebuilding' });
      void this.rebuild();
    } else if (st === 'interrupted') {
      this.ev.emit('error', { kind: 'interrupted', message: 'Audio was interrupted by the system; will resume when possible' });
      setTimeout(() => { if (this.ctx === ctx && (ctx.state as string) === 'interrupted') void ctx.resume().catch(() => undefined); }, 1000);
    }
    this.watchdog.reset();
    this.ev.emit('stats', this.getStats());
  }

  private onContextError(ctx: AudioContext): void {
    if (ctx !== this.ctx) return;
    this.deviceLost = true;
    this.ev.emit('error', { kind: 'device-error', message: 'Audio output device failed; falling back to the default device' });
    this.settings.routing.deviceId = '';
    void this.rebuild();
  }

  private async handleDeviceChange(): Promise<void> {
    const devices = await this.listDevices().catch(() => [] as AudioDeviceInfo[]);
    this.ev.emit('device-change', { kind: 'devices', devices });
    const r = this.settings.routing;
    const outs = new Set(devices.filter((d) => d.kind === 'output').map((d) => d.id));
    if (outs.size === 0) return; // labels/ids hidden (no permission) — can't judge
    if (r.deviceId && !outs.has(r.deviceId)) {
      this.ev.emit('error', { kind: 'device-removed', deviceId: r.deviceId, message: 'Output device disconnected; using the default device' });
      r.deviceId = '';
      if (this.ctx) await this.router.setDevice(this.ctx, '').catch(() => void this.rebuild());
      this.buildRouting();
    }
    if (r.phonesDeviceId && !outs.has(r.phonesDeviceId)) {
      this.ev.emit('error', { kind: 'device-removed', deviceId: r.phonesDeviceId, message: 'Headphones device disconnected' });
      this.buildRouting();
    }
  }

  async dispose(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.timer = this.statsTimer = null;
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange);
    if (this.recorder.getState().recording) await this.recorder.stop().catch(() => undefined);
    await this.teardown();
    this.ev.clear();
  }

  // ───────── periodic ─────────
  private tick(): void {
    this.mixer.meters.poll();
    for (const d of this.decks) d.link.poll();
    this.sync.update();
    for (const d of this.decks) d.tick();
    this.effects.tick();
    this.sampler.tick();
    const ctx = this.ctx;
    const f = this.mixer.meters.frame;
    if (ctx && ctx.state === 'running' && f > 0 && f !== this.lastFrame) {
      this.lastFrame = f;
      if (document.visibilityState !== 'hidden') this.watchdog.observe(performance.now(), f);
      else this.watchdog.reset();
    }
  }

  private statsTick(): void {
    const ctx = this.ctx;
    if (ctx) {
      const ms = this.decks.reduce((a, d) => a + d.link.snap[S.RENDER_MS], 0) + this.mixer.meters.renderMs;
      const frame = this.mixer.meters.frame;
      const dFrames = frame - this.loadSample.frame;
      if (this.loadSample.t > 0 && dFrames > 0) {
        const audioMs = (dFrames / ctx.sampleRate) * 1000;
        this.dspLoad = Math.max(0, Math.min(1, (ms - this.loadSample.ms) / audioMs));
      }
      this.loadSample = { t: performance.now(), frame, ms };
    }
    this.ev.emit('stats', this.getStats());
  }

  getStats(): EngineStats {
    const ctx = this.ctx;
    return {
      sampleRate: ctx?.sampleRate ?? 0,
      baseLatency: ctx?.baseLatency ?? 0,
      outputLatency: (ctx as AudioContext & { outputLatency?: number })?.outputLatency ?? 0,
      maxChannels: ctx?.destination.maxChannelCount ?? 0,
      dropouts: this.watchdog.dropouts,
      dspLoad: this.renderCapacityLoad ?? this.dspLoad,
      state: this.deviceLost && !ctx ? 'device-lost' : (ctx?.state ?? 'closed'),
      backend: 'webaudio',
    };
  }

  // ───────── settings / devices ─────────
  getSettings(): AudioSettings { return structuredClone(this.settings); }

  async applySettings(patch: Partial<AudioSettings>): Promise<void> {
    const prev = this.settings;
    const next = mergeSettings(prev, patch);
    this.settings = next;
    if (!this.ctx) return;
    if (next.sampleRate !== prev.sampleRate || next.latencyHint !== prev.latencyHint) {
      await this.rebuild();
      return;
    }
    if (next.routing.deviceId !== prev.routing.deviceId) {
      try { await this.router.setDevice(this.ctx, next.routing.deviceId); } catch (e) {
        this.ev.emit('error', { kind: 'device-unavailable', deviceId: next.routing.deviceId, message: String(e) });
        this.settings.routing.deviceId = prev.routing.deviceId;
      }
    }
    if (JSON.stringify(next.routing) !== JSON.stringify(prev.routing)) this.buildRouting();
    if (next.inputDeviceId !== prev.inputDeviceId && this.ext.isOpen) { this.ext.close(); await this.openExternal(); }
  }

  async listDevices(): Promise<AudioDeviceInfo[]> {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return [];
    const all = await md.enumerateDevices();
    return all
      .filter((d) => d.kind === 'audiooutput' || d.kind === 'audioinput')
      .map((d) => ({
        id: d.deviceId, label: d.label || (d.kind === 'audiooutput' ? 'Output' : 'Input'), kind: d.kind === 'audiooutput' ? 'output' : 'input',
        maxChannels: d.kind === 'audiooutput' && this.ctx && (d.deviceId === this.settings.routing.deviceId || (!this.settings.routing.deviceId && d.deviceId === 'default'))
          ? this.ctx.destination.maxChannelCount : undefined,
      }));
  }

  // ───────── inputs / routing helpers ─────────
  private async openExternal(): Promise<void> {
    if (!this.ctx || this.ext.isOpen) return;
    try {
      await this.ext.open(this.ctx, this.settings.inputDeviceId);
      this.mixer.reconnectSources();
      this.syncMic();
    } catch (e) {
      this.ev.emit('error', { kind: 'input-unavailable', message: `External input unavailable: ${String(e)}` });
    }
  }

  private syncMic(): void {
    const m = this.mixer.getMaster();
    if (m.micEnabled && !this.ext.isOpen) { void this.openExternal(); return; }
    this.mixer.setMicSource(m.micEnabled && this.ext.isOpen ? this.ext.pair(0) : null);
  }

  private routeSampler(out: AudioNode, target: ChannelId | 'sampler'): void {
    try { out.disconnect(); } catch { /* */ }
    const dest = target === 'sampler' ? this.mixer.samplerInput : this.mixer.channelInput(target);
    if (dest) out.connect(dest);
  }

  private captureMaster(sec: number): Promise<PcmData> {
    const ctx = this.ctx;
    const node = this.mixer.masterOut;
    if (!ctx || !node) return Promise.reject(new Error('Audio engine is not running'));
    const total = Math.max(1, Math.round(sec * ctx.sampleRate));
    const L = new Float32Array(total);
    const R = new Float32Array(total);
    let got = 0;
    const tap = new CaptureTap();
    tap.attach(ctx, node);
    return new Promise<PcmData>((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        void tap.stop().then(() => tap.detach());
        resolve({ sampleRate: ctx.sampleRate, channels: [L, R], length: total, duration: total / ctx.sampleRate });
      };
      tap.start((l, r, n) => {
        const take = Math.min(n, total - got);
        L.set(l.subarray(0, take), got);
        R.set(r.subarray(0, take), got);
        got += take;
        if (got >= total) finish();
      });
      setTimeout(finish, sec * 1000 + 2000); // safety if the context stalls
    });
  }

  // ───────── misc API ─────────
  async decode(data: ArrayBuffer): Promise<PcmData> {
    const ctx: BaseAudioContext = this.ctx ?? new OfflineAudioContext(1, 1, this.settings.sampleRate ?? 48000);
    const buf = await ctx.decodeAudioData(data.slice(0));
    const shared = sabAvailable();
    const channels: Float32Array[] = [];
    for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) {
      const a = shared ? new Float32Array(new SharedArrayBuffer(buf.length * 4)) : new Float32Array(buf.length);
      a.set(buf.getChannelData(c));
      channels.push(a);
    }
    return { sampleRate: buf.sampleRate, channels, length: buf.length, duration: buf.duration };
  }

  /** FX tempo: the sync master if there is one, else the first playing deck with a tempo, else any loaded deck. */
  private fxMasterBpm(): number | null {
    const m = this.getMasterClock()?.bpm;
    if (m && m > 0) return m;
    const playing = this.decks.find((d) => d.getState().playState === 'playing' && (d.effectiveBpm() ?? 0) > 0);
    const any = playing ?? this.decks.find((d) => (d.effectiveBpm() ?? 0) > 0);
    return any?.effectiveBpm() ?? null;
  }

  getMasterClock(): { bpm: number; deck: DeckId | null; beatPhase: number } | null {
    return this.sync.clock(this.ctx ? this.ctx.currentTime * this.ctx.sampleRate : 0);
  }

  on(ev: 'stats' | 'device-change' | 'error', cb: (e?: unknown) => void): () => void { return this.ev.on(ev, cb); }
}

function mergeSettings(a: AudioSettings, b?: Partial<AudioSettings>): AudioSettings {
  if (!b) return structuredClone(a);
  return { ...a, ...b, routing: { ...a.routing, ...(b.routing ?? {}) } };
}
