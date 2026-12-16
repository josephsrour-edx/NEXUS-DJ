/**
 * ISampler: 16 slots played with AudioBufferSourceNodes into a sampler
 * output that feeds either the sampler bus (master + optional cue) or a
 * mixer channel. Pitch in semitones and BPM sync are applied as playback
 * rate (sync changes pitch together with tempo, like a turntable).
 */
import { Emitter } from '../core/emitter';
import type { ChannelId, ISampler, PcmData, SamplerSlotState } from '../core/types';
import { semitonesToRate } from './mixmath';

export interface SamplerHost {
  masterBpm(): number | null;
  /** Record the master output for `sec` seconds. */
  captureMaster(sec: number): Promise<PcmData>;
  /** Route the sampler output to the sampler bus or a channel input. */
  routeSampler(out: AudioNode, target: ChannelId | 'sampler'): void;
  setSamplerVolume(v: number): void;
}

const COLORS = ['#e8413b', '#f08b2c', '#f2d43a', '#4fd46c', '#36c5d9', '#3a6ff2', '#9c4ff2', '#f24fb6'];

interface SlotAudio { channels: Float32Array[]; sampleRate: number; length: number; buffer: AudioBuffer | null; voice: AudioBufferSourceNode | null; gain: GainNode | null }

export class Sampler implements ISampler {
  private slots: SamplerSlotState[] = Array.from({ length: 16 }, (_, i) => ({
    slot: i, name: null, loaded: false, playing: false, mode: 'oneshot', volume: 0.8, pitch: 0, sync: false, bpm: null, color: COLORS[i % 8],
  }));
  private audio: (SlotAudio | null)[] = new Array(16).fill(null);
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  target: ChannelId | 'sampler' = 'sampler';
  private ev = new Emitter<{ change: [] }>();
  private lastBpm: number | null = null;

  constructor(private host: SamplerHost) {}

  attach(ctx: AudioContext): GainNode {
    this.ctx = ctx;
    this.out = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.host.routeSampler(this.out, this.target);
    for (const a of this.audio) if (a) { a.buffer = null; a.voice = null; a.gain = null; }
    for (const s of this.slots) s.playing = false;
    return this.out;
  }
  detach(): void {
    for (let i = 0; i < 16; i++) this.stopVoice(i);
    try { this.out?.disconnect(); } catch { /* */ }
    this.out = null;
    this.ctx = null;
  }
  get output(): AudioNode | null { return this.out; }

  getSlots(): SamplerSlotState[] { return this.slots.map((s) => ({ ...s })); }

  loadSlot(slot: number, pcm: PcmData, name: string, bpm?: number | null): void {
    if (slot < 0 || slot > 15) return;
    this.stopVoice(slot);
    const channels = pcm.channels.slice(0, 2).map((c) => c.slice(0, pcm.length)); // own copy; caller keeps theirs
    this.audio[slot] = { channels, sampleRate: pcm.sampleRate, length: pcm.length, buffer: null, voice: null, gain: null };
    Object.assign(this.slots[slot], { name, loaded: true, playing: false, bpm: bpm ?? null });
    this.ev.emit('change');
  }

  clearSlot(slot: number): void {
    if (!this.audio[slot]) return;
    this.stopVoice(slot);
    this.audio[slot] = null;
    Object.assign(this.slots[slot], { name: null, loaded: false, playing: false, bpm: null });
    this.ev.emit('change');
  }

  private bufferFor(slot: number): AudioBuffer | null {
    const a = this.audio[slot];
    if (!a || !this.ctx) return null;
    if (!a.buffer) {
      const b = this.ctx.createBuffer(2, a.length, a.sampleRate);
      b.copyToChannel(a.channels[0] as Float32Array<ArrayBuffer>, 0);
      b.copyToChannel((a.channels[1] ?? a.channels[0]) as Float32Array<ArrayBuffer>, 1);
      a.buffer = b;
    }
    return a.buffer;
  }

  private rateFor(slot: number): number {
    const s = this.slots[slot];
    let r = semitonesToRate(s.pitch);
    const mb = this.host.masterBpm();
    if (s.sync && s.bpm && mb) r *= mb / s.bpm;
    return r;
  }

  private startVoice(slot: number): void {
    const ctx = this.ctx;
    const buf = this.bufferFor(slot);
    if (!ctx || !buf || !this.out) return;
    this.stopVoice(slot);
    const s = this.slots[slot];
    const a = this.audio[slot]!;
    const gain = new GainNode(ctx, { gain: s.volume });
    const v = new AudioBufferSourceNode(ctx, { buffer: buf, loop: s.mode === 'loop', playbackRate: this.rateFor(slot) });
    v.connect(gain).connect(this.out);
    v.onended = () => {
      if (a.voice === v) { a.voice = null; a.gain = null; s.playing = false; this.ev.emit('change'); }
      try { gain.disconnect(); } catch { /* */ }
    };
    v.start();
    a.voice = v;
    a.gain = gain;
    s.playing = true;
  }

  private stopVoice(slot: number): void {
    const a = this.audio[slot];
    if (!a?.voice || !this.ctx) return;
    const v = a.voice;
    const g = a.gain;
    const t = this.ctx.currentTime;
    // 5 ms fade to avoid clicks
    g?.gain.setTargetAtTime(0, t, 0.005);
    try { v.stop(t + 0.03); } catch { /* */ }
    a.voice = null;
    a.gain = null;
    this.slots[slot].playing = false;
  }

  trigger(slot: number, down: boolean): void {
    const s = this.slots[slot];
    if (!s?.loaded) return;
    if (s.mode === 'gate') {
      if (down) this.startVoice(slot); else this.stopVoice(slot);
    } else if (down) {
      if (s.mode === 'loop' && s.playing) this.stopVoice(slot);
      else this.startVoice(slot); // one-shot retriggers
    }
    this.ev.emit('change');
  }

  stop(slot: number): void { this.stopVoice(slot); this.ev.emit('change'); }

  setSlot(slot: number, patch: Partial<Pick<SamplerSlotState, 'mode' | 'volume' | 'pitch' | 'sync' | 'color'>>): void {
    const s = this.slots[slot];
    if (!s) return;
    if (patch.pitch !== undefined) patch.pitch = Math.max(-12, Math.min(12, patch.pitch));
    if (patch.volume !== undefined) patch.volume = Math.max(0, Math.min(1, patch.volume));
    Object.assign(s, patch);
    const a = this.audio[slot];
    if (a?.voice && this.ctx) {
      const t = this.ctx.currentTime;
      a.voice.playbackRate.setTargetAtTime(this.rateFor(slot), t, 0.01);
      a.gain?.gain.setTargetAtTime(s.volume, t, 0.01);
      if (patch.mode !== undefined) a.voice.loop = s.mode === 'loop';
    }
    this.ev.emit('change');
  }

  /** Follow master tempo changes for synced voices. */
  tick(): void {
    const mb = this.host.masterBpm();
    if (mb === this.lastBpm || !this.ctx) return;
    this.lastBpm = mb;
    for (let i = 0; i < 16; i++) {
      const a = this.audio[i];
      if (a?.voice && this.slots[i].sync) a.voice.playbackRate.setTargetAtTime(this.rateFor(i), this.ctx.currentTime, 0.02);
    }
  }

  async recordToSlot(slot: number, beats: number): Promise<void> {
    if (slot < 0 || slot > 15 || !(beats > 0)) throw new Error('Invalid sampler slot or beat count');
    const bpm = this.host.masterBpm() ?? 120;
    const pcm = await this.host.captureMaster((beats * 60) / bpm);
    this.loadSlot(slot, pcm, `Rec ${beats} beats @ ${bpm.toFixed(1)}`, bpm);
    this.setSlot(slot, { mode: 'loop' });
  }

  setOutputChannel(ch: ChannelId | 'sampler'): void {
    this.target = ch;
    if (this.out) this.host.routeSampler(this.out, ch);
    this.ev.emit('change');
  }

  setMasterVolume(v: number): void { this.host.setSamplerVolume(v); this.ev.emit('change'); }

  on(ev: 'change', cb: () => void): () => void { return this.ev.on(ev, cb); }
}
