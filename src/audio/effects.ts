/**
 * IEffects: two FX units, each a chain of up to 3 FxInstances (from the
 * injected FxFactory). A unit is inserted at every assigned target (channel
 * pre/post fader, master, sampler bus); each target gets its own instance
 * chain so a unit on two decks never sums them together. Dry/wet, beat-sync
 * timing, momentary engage and tail spill-over are handled here.
 */
import { Emitter } from '../core/emitter';
import type { FxFactory, FxInstance } from '../core/fx-contract';
import type { DeckId, FxDescriptor, FxPreset, FxSlotState, FxTarget, FxType, FxUnitState, IEffects } from '../core/types';
import type { InsertStage } from './eq';
import { dryWetGains } from './mixmath';

export interface SettingsStore {
  getSetting<T>(key: string): Promise<T | undefined>;
  setSetting<T>(key: string, value: T): Promise<void>;
}

export interface FxHost {
  insertPoint(key: string): { add(s: InsertStage): void; remove(s: InsertStage): void } | null;
  /** bpm for the unit's tempo source (deck or master clock), null if unknown. */
  bpmFor(src: DeckId | 'master'): number | null;
}

const PRESET_KEY = 'fxPresets';
const TAU = 0.01;

const targetKey = (t: FxTarget, post: boolean) =>
  t.kind === 'channel' ? `ch${t.ch}${post ? 'post' : 'pre'}` : t.kind;

/** Effects whose output replaces the music (rather than adding repeats/colour on top of it). */
const INSERT_FX: ReadonlySet<string> = new Set(['hpf', 'lpf', 'distortion', 'bitcrush', 'brake', 'trans', 'roll']);

/** One chain of instances at one insert point. */
class Chain implements InsertStage {
  readonly input: GainNode;
  readonly output: GainNode;
  private send: GainNode;
  private dry: GainNode;
  private wet: GainNode;
  private insts: (FxInstance | null)[] = [null, null, null];

  constructor(private ctx: BaseAudioContext, readonly order: number) {
    this.input = new GainNode(ctx);
    this.output = new GainNode(ctx);
    this.send = new GainNode(ctx, { gain: 0 });
    this.dry = new GainNode(ctx, { gain: 1 });
    this.wet = new GainNode(ctx, { gain: 0 });
    this.input.connect(this.dry).connect(this.output);
    this.input.connect(this.send);
    this.wet.connect(this.output);
  }

  /** Rebuild instances to match slot types (reuses instances whose type is unchanged). */
  sync(slots: FxSlotState[], factory: FxFactory): void {
    for (let i = 0; i < 3; i++) {
      const want = slots[i] && slots[i].type !== 'none' ? slots[i].type : null;
      const cur = this.insts[i];
      if (cur && cur.type !== want) { try { cur.output.disconnect(); cur.dispose(); } catch { /* */ } this.insts[i] = null; }
      if (want && !this.insts[i]) {
        const inst = factory.create(this.ctx, want);
        for (const [k, v] of Object.entries(slots[i].params)) inst.setParam(k, v);
        this.insts[i] = inst;
      }
    }
    this.rewire(slots);
  }

  private rewire(slots: FxSlotState[]): void {
    try { this.send.disconnect(); } catch { /* */ }
    for (const inst of this.insts) if (inst) { try { inst.output.disconnect(); } catch { /* */ } }
    let prev: AudioNode = this.send;
    this.insert = false;
    for (let i = 0; i < 3; i++) {
      const inst = this.insts[i];
      if (inst && slots[i]?.on) { prev.connect(inst.input); prev = inst.output; if (INSERT_FX.has(inst.type)) this.insert = true; }
    }
    prev.connect(this.wet);
  }

  /** Force the next engage() to re-send setActive (after instances changed). */
  reset(): void { if (this.engaged) { for (const x of this.insts) x?.setActive(true); } }
  hasActive(slots: FxSlotState[]): boolean { return this.insts.some((x, i) => x && slots[i]?.on); }
  tail(): number { return Math.max(0, ...this.insts.map((x) => (x ? x.tailSec : 0))); }

  setParam(slot: number, id: string, v: number): void { this.insts[slot]?.setParam(id, v); }
  setTiming(spb: number, beats: number): void { for (const x of this.insts) x?.setTiming(spb, beats); }

  private engaged = false;
  /** An active slot processes the music itself (see dryWetGains): use the insert law. */
  private insert = false;
  engage(on: boolean, dryWet: number): void {
    if (!on && !this.engaged) return; // already off (don't restart the tail)
    const t = this.ctx.currentTime;
    if (on !== this.engaged) for (const x of this.insts) x?.setActive(on);
    this.engaged = on;
    const g = dryWetGains(dryWet, this.insert);
    for (const p of [this.send.gain, this.dry.gain, this.wet.gain]) p.cancelScheduledValues(t);
    if (on) {
      this.send.gain.setTargetAtTime(1, t, TAU);
      this.dry.gain.setTargetAtTime(g.dry, t, TAU);
      this.wet.gain.setTargetAtTime(g.wet, t, TAU);
    } else {
      // tail spill-over: stop feeding, keep the wet return alive for the tail
      this.send.gain.setTargetAtTime(0, t, 0.004);
      this.dry.gain.setTargetAtTime(1, t, TAU);
      this.wet.gain.setTargetAtTime(0, t + this.tail(), 0.05);
    }
  }

  dispose(): void {
    for (const x of this.insts) { try { x?.output.disconnect(); x?.dispose(); } catch { /* */ } }
    this.insts = [null, null, null];
    for (const n of [this.input, this.output, this.send, this.dry, this.wet]) { try { n.disconnect(); } catch { /* */ } }
  }
}

interface UnitRuntime { chains: Map<string, Chain>; momentary: boolean; lastSpb: number }

export class Effects implements IEffects {
  readonly descriptors: FxDescriptor[];
  private units: FxUnitState[];
  private rt: UnitRuntime[] = [0, 1].map(() => ({ chains: new Map(), momentary: false, lastSpb: 0 }));
  private ctx: BaseAudioContext | null = null;
  private host: FxHost | null = null;
  private ev = new Emitter<{ change: [] }>();

  constructor(private factory: FxFactory, private store: SettingsStore | null = null) {
    this.descriptors = factory.descriptors();
    this.units = [0, 1].map((u) => ({
      unit: u, slots: [0, 1, 2].map(() => this.defaultSlot('none')), targets: [{ kind: 'channel', ch: u as DeckId }],
      dryWet: 0.5, beats: 1, bpmSource: 'master', enabled: false, postFader: false,
    }));
  }

  defaultSlot(type: FxType): FxSlotState {
    const d = this.descriptors.find((x) => x.type === type);
    const params: Record<string, number> = {};
    for (const p of d?.params ?? []) params[p.id] = p.default;
    return { type, params, on: true };
  }

  // ───────── IEffects ─────────
  getUnit(unit: number): FxUnitState {
    const u = this.units[unit];
    return { ...u, slots: u.slots.map((s) => ({ ...s, params: { ...s.params } })), targets: u.targets.map((t) => ({ ...t })) };
  }

  setUnit(unit: number, patch: Partial<Omit<FxUnitState, 'slots'>>): void {
    const u = this.units[unit];
    if (!u) return;
    const { unit: _ignore, ...rest } = patch;
    void _ignore;
    const routingChanged = rest.targets !== undefined || (rest.postFader !== undefined && rest.postFader !== u.postFader);
    if (rest.beats !== undefined) rest.beats = Math.max(1 / 32, Math.min(32, rest.beats));
    if (rest.dryWet !== undefined) rest.dryWet = Math.max(0, Math.min(1, rest.dryWet));
    Object.assign(u, rest);
    if (routingChanged) this.route(unit);
    this.engage(unit);
    this.retime(unit, true);
    this.ev.emit('change');
  }

  setSlot(unit: number, slot: number, patch: Partial<FxSlotState>): void {
    const u = this.units[unit];
    if (!u || slot < 0 || slot > 2) return;
    const cur = u.slots[slot];
    let next: FxSlotState;
    if (patch.type !== undefined && patch.type !== cur.type) {
      next = { ...this.defaultSlot(patch.type), on: patch.on ?? cur.on };
      if (patch.params) Object.assign(next.params, patch.params);
    } else {
      next = { ...cur, ...patch, params: { ...cur.params, ...(patch.params ?? {}) } };
    }
    u.slots[slot] = next;
    for (const ch of this.rt[unit].chains.values()) {
      if (patch.type !== undefined || patch.on !== undefined) { ch.sync(u.slots, this.factory); ch.reset(); }
      else if (patch.params) for (const [k, v] of Object.entries(patch.params)) ch.setParam(slot, k, v);
    }
    if (patch.type !== undefined || patch.on !== undefined) { this.engage(unit); this.retime(unit, true); }
    this.ev.emit('change');
  }

  momentary(unit: number, down: boolean): void {
    if (!this.units[unit]) return;
    this.rt[unit].momentary = down;
    this.engage(unit);
    this.ev.emit('change');
  }

  on(ev: 'change', cb: () => void): () => void { return this.ev.on(ev, cb); }

  isEngaged(unit: number): boolean { return this.units[unit].enabled || this.rt[unit].momentary; }

  // ───────── graph ─────────
  attach(ctx: BaseAudioContext, host: FxHost): void {
    this.ctx = ctx;
    this.host = host;
    for (let u = 0; u < this.units.length; u++) { this.route(u); this.engage(u); this.retime(u, true); }
  }

  detach(): void {
    for (const rt of this.rt) { for (const c of rt.chains.values()) c.dispose(); rt.chains.clear(); }
    this.ctx = null;
    this.host = null;
  }

  /** Called periodically: follow tempo changes of the bpm source. */
  tick(): void { for (let u = 0; u < this.units.length; u++) this.retime(u, false); }

  private route(unit: number): void {
    const ctx = this.ctx;
    const host = this.host;
    if (!ctx || !host) return;
    const u = this.units[unit];
    const rt = this.rt[unit];
    const want = new Set(u.targets.map((t) => targetKey(t, u.postFader)));
    for (const [k, c] of rt.chains) {
      if (!want.has(k)) { host.insertPoint(k)?.remove(c); c.dispose(); rt.chains.delete(k); }
    }
    for (const k of want) {
      if (rt.chains.has(k)) continue;
      const p = host.insertPoint(k);
      if (!p) continue;
      const c = new Chain(ctx, unit);
      c.sync(u.slots, this.factory);
      p.add(c);
      rt.chains.set(k, c);
    }
  }

  private engage(unit: number): void {
    const u = this.units[unit];
    const on = this.isEngaged(unit);
    for (const c of this.rt[unit].chains.values()) c.engage(on && c.hasActive(u.slots), u.dryWet);
  }

  private retime(unit: number, force: boolean): void {
    const u = this.units[unit];
    const bpm = this.host?.bpmFor(u.bpmSource) ?? null;
    const spb = 60 / (bpm && bpm > 0 ? bpm : 120);
    const rt = this.rt[unit];
    if (!force && Math.abs(spb - rt.lastSpb) < 1e-5) return;
    rt.lastSpb = spb;
    for (const c of rt.chains.values()) c.setTiming(spb, u.beats);
  }

  // ───────── presets ─────────
  async listPresets(): Promise<FxPreset[]> {
    return (await this.store?.getSetting<FxPreset[]>(PRESET_KEY)) ?? [];
  }
  async savePreset(unit: number, name: string): Promise<FxPreset> {
    if (!this.store) throw new Error('No settings store injected for FX presets');
    const u = this.getUnit(unit);
    const p: FxPreset = {
      id: (globalThis.crypto && 'randomUUID' in globalThis.crypto) ? globalThis.crypto.randomUUID() : `fx-${Date.now()}`,
      name, unit: { slots: u.slots, dryWet: u.dryWet, beats: u.beats, bpmSource: u.bpmSource, postFader: u.postFader },
    };
    const all = await this.listPresets();
    await this.store.setSetting(PRESET_KEY, [...all.filter((x) => x.name !== name), p]);
    return p;
  }
  async deletePreset(id: string): Promise<void> {
    if (!this.store) return;
    await this.store.setSetting(PRESET_KEY, (await this.listPresets()).filter((x) => x.id !== id));
  }
  async applyPreset(unit: number, id: string): Promise<boolean> {
    const p = (await this.listPresets()).find((x) => x.id === id);
    if (!p) return false;
    p.unit.slots.slice(0, 3).forEach((s, i) => this.setSlot(unit, i, { type: s.type }));
    p.unit.slots.slice(0, 3).forEach((s, i) => this.setSlot(unit, i, { on: s.on, params: s.params }));
    this.setUnit(unit, { dryWet: p.unit.dryWet, beats: p.unit.beats, bpmSource: p.unit.bpmSource, postFader: p.unit.postFader });
    return true;
  }
}
