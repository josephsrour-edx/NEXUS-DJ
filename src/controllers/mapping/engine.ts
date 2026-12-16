/**
 * Mapping engine (pure; no browser APIs). One instance per bound device.
 * Turns MIDI messages / HID field changes into ControlInputs according to a
 * profile: layers & modifiers, deck remapping, button modes, encoders, jogs,
 * soft takeover; and drives LED / value feedback from registry.watch.
 */
import type { ControlInput, ControlKind, IControlRegistry, MidiMatch, MidiMessage, ModifierDef } from '../../core/types';
import { deckOf, withDeck } from '../../core/controls';
import { realScheduler, type Scheduler } from '../util/scheduler';
import { encodeMidi, rawMax } from '../midi/encode';
import { matchKey, messageKeys, midiMatches, sourceMax, sourceTypeOf } from './match';
import { absoluteValue, decodeRelative, jogRevolutions, SoftTakeover, wrapDelta } from './transform';
import { FeedbackQueue, type FeedbackQueueOptions } from './feedback';
import type { ExtMappingEntry, ExtProfile } from './types';

export type HidFieldKind = 'button' | 'absolute' | 'relative' | 'jog';

export interface EngineIO {
  sendMidi?(bytes: number[]): void;
  /** Field values to encode through the HID driver (LEDs). */
  sendHid?(fields: Record<string, number>): void;
}

export interface EngineOptions {
  sched?: Scheduler;
  feedback?: FeedbackQueueOptions;
  softTakeoverThreshold?: number;
  source?: ControlInput['source'];
}

interface SourceEvent {
  key: string;
  kind: 'note' | 'cc' | 'cc14' | 'pitchbend' | 'program' | 'hid-button' | 'hid-absolute' | 'hid-relative' | 'hid-jog';
  raw: number;
  max: number;
  pressed: boolean;
}

const BUTTON_KINDS: ControlKind[] = ['trigger', 'momentary', 'toggle'];

export class MappingEngine {
  private active = new Set<string>();
  private held = new Map<string, { target: string; kind: ControlKind; release: number }[]>();
  private btnState = new Map<string, boolean>();
  private latch = new Map<string, boolean>();
  private lastRaw = new Map<string, number>();
  private touch = new Map<string, boolean>();
  private soft: SoftTakeover;
  private midiIndex = new Map<string, ExtMappingEntry[]>();
  private hidIndex = new Map<string, ExtMappingEntry[]>();
  private touchIndexMidi: { match: MidiMatch; entry: ExtMappingEntry }[] = [];
  private touchIndexHid = new Map<string, ExtMappingEntry[]>();
  private fbUnsubs: (() => void)[] = [];
  private fbQueue: FeedbackQueue<() => void>;
  private started = false;
  private readonly sourceName: ControlInput['source'];
  /** Number of dispatches performed (diagnostics). */
  dispatched = 0;
  onLayersChanged?: (layers: string[]) => void;

  constructor(private registry: IControlRegistry, readonly profile: ExtProfile, readonly deviceId: string, private io: EngineIO, opts: EngineOptions = {}) {
    this.soft = new SoftTakeover(opts.softTakeoverThreshold);
    const sched: Scheduler = opts.sched ?? realScheduler;
    this.fbQueue = new FeedbackQueue<() => void>((fn) => fn(), { ...opts.feedback, sched: opts.feedback?.sched ?? sched });
    this.sourceName = opts.source ?? (profile.transport === 'hid' ? 'hid' : 'midi');
    for (const e of profile.mappings) {
      if (e.midi) push(this.midiIndex, matchKey(e.midi), e);
      if (e.hid) push(this.hidIndex, e.hid.field, e);
      if (e.touch) this.touchIndexMidi.push({ match: e.touch, entry: e });
      if (e.hidTouch) push(this.touchIndexHid, e.hidTouch.field, e);
    }
    for (const m of profile.modifiers) if (m.mode === 'toggle' && m.layer && (m as ModifierDef & { initiallyActive?: boolean }).initiallyActive) this.active.add(m.layer);
  }

  /** Send init messages and subscribe feedback. */
  start(): void {
    if (this.started) return;
    this.started = true;
    for (const msg of this.profile.initMessages ?? []) this.io.sendMidi?.(msg);
    this.fbQueue.invalidate();
    this.subscribeFeedback();
  }

  activeLayers(): string[] { return [...this.active]; }

  setLayer(layer: string, on: boolean): void {
    if (on === this.active.has(layer)) return;
    if (on) this.active.add(layer); else this.active.delete(layer);
    this.layersChanged();
  }

  // ───────────── input ─────────────
  handleMidi(m: MidiMessage): number {
    const t = sourceTypeOf(m);
    if (!t) return 0;
    const before = this.dispatched;
    const ev: SourceEvent = {
      key: `midi:${t}:${m.channel}:${t === 'pitchbend' ? -1 : m.number}`,
      kind: t,
      raw: m.value,
      max: sourceMax(t),
      pressed: t === 'note' ? m.type === 'noteon' : t === 'program' ? true : m.value >= (sourceMax(t) + 1) / 2,
    };
    // modifiers
    for (const mod of this.profile.modifiers) {
      if ('type' in mod.source && midiMatches(mod.source, m)) { this.applyModifier(mod, ev); return this.dispatched - before; }
    }
    // jog touch sources
    for (const { match, entry } of this.touchIndexMidi) if (midiMatches(match, m)) this.applyTouch(entry, ev);
    const cands: ExtMappingEntry[] = [];
    for (const k of messageKeys(m)) for (const e of this.midiIndex.get(k) ?? []) if (!cands.includes(e)) cands.push(e);
    this.route(cands, ev);
    return this.dispatched - before;
  }

  handleHid(fields: Record<string, number>, kinds: Record<string, HidFieldKind>): number {
    const before = this.dispatched;
    for (const [field, value] of Object.entries(fields)) {
      const fk = kinds[field] ?? 'absolute';
      const ev: SourceEvent = {
        key: `hid:${field}`,
        kind: fk === 'button' ? 'hid-button' : fk === 'absolute' ? 'hid-absolute' : fk === 'jog' ? 'hid-jog' : 'hid-relative',
        raw: value,
        max: 1,
        pressed: value >= 0.5,
      };
      const mod = this.profile.modifiers.find((md) => 'hidField' in md.source && md.source.hidField === field);
      if (mod) { this.applyModifier(mod, ev); continue; }
      for (const e of this.touchIndexHid.get(field) ?? []) this.applyTouch(e, ev);
      this.route(this.hidIndex.get(field) ?? [], ev);
    }
    return this.dispatched - before;
  }

  // ───────────── routing ─────────────
  private route(cands: ExtMappingEntry[], ev: SourceEvent) {
    // A release always goes to whatever the press engaged (layer may have changed meanwhile).
    const isButtonish = ev.kind === 'note' || ev.kind === 'hid-button' || ev.kind === 'cc' || ev.kind === 'cc14' || ev.kind === 'pitchbend' || ev.kind === 'hid-absolute';
    if (isButtonish && !ev.pressed && this.held.has(ev.key)) {
      if (this.btnState.get(ev.key) !== false) {
        for (const h of this.held.get(ev.key)!) this.dispatch(h.target, { value: h.release });
        this.held.delete(ev.key);
      }
    }
    const visible = this.visible(cands);
    for (const e of visible) this.applyEntry(e, ev);
    this.btnState.set(ev.key, ev.pressed);
  }

  /** Entries active under the current layers: non-base layers shadow base-layer entries. */
  private visible(cands: ExtMappingEntry[]): ExtMappingEntry[] {
    const layered = cands.filter((e) => e.layer && this.active.has(e.layer));
    return layered.length ? layered : cands.filter((e) => !e.layer);
  }

  /** Apply deck remapping of active modifiers (keys are 1-based deck numbers). */
  remap(id: string): string {
    const d = deckOf(id);
    if (d === null) return id;
    for (const mod of this.profile.modifiers) {
      if (!mod.deckRemap || !this.active.has(mod.layer)) continue;
      const to = mod.deckRemap[d + 1];
      if (to !== undefined && to !== d + 1) return withDeck(id, to - 1);
    }
    return id;
  }

  private applyModifier(mod: ModifierDef, ev: SourceEvent) {
    const was = this.btnState.get(ev.key) ?? false;
    this.btnState.set(ev.key, ev.pressed);
    if (mod.mode === 'momentary') this.setLayer(mod.layer, ev.pressed);
    else if (ev.pressed && !was) this.setLayer(mod.layer, !this.active.has(mod.layer));
  }

  private applyTouch(entry: ExtMappingEntry, ev: SourceEvent) {
    const jog = this.remap(entry.control);
    const touchKey = `touch:${ev.key}`;
    if (ev.pressed) {
      this.touch.set(jog, true);
      const sib = jog.endsWith('.jog') ? `${jog}_touch` : null;
      const held: { target: string; kind: ControlKind; release: number }[] = [{ target: `__touch__${jog}`, kind: 'momentary', release: 0 }];
      if (sib && this.registry.get(sib)) { this.dispatch(sib, { value: 1, touch: true }); held.push({ target: sib, kind: 'momentary', release: 0 }); }
      this.held.set(touchKey, held);
    } else {
      for (const h of this.held.get(touchKey) ?? [{ target: `__touch__${jog}`, kind: 'momentary' as ControlKind, release: 0 }]) {
        if (h.target.startsWith('__touch__')) this.touch.set(h.target.slice(9), false);
        else this.dispatch(h.target, { value: 0, touch: false });
      }
      this.held.delete(touchKey);
    }
  }

  private applyEntry(e: ExtMappingEntry, ev: SourceEvent) {
    const target = this.remap(e.control);
    const h = this.registry.get(target);
    if (!h) return;
    const kind = h.descriptor.kind;
    const t = e.transform ?? {};
    const relSrc = ev.kind === 'hid-relative' || ev.kind === 'hid-jog' || (ev.kind === 'cc' && !!t.encoder && t.encoder !== 'inc-dec-notes');

    if (BUTTON_KINDS.includes(kind)) {
      if (relSrc) {
        const steps = this.steps(e, ev, target);
        if (steps !== 0 && (steps > 0) !== !!t.invert) { this.dispatch(target, { value: 1 }); this.dispatch(target, { value: 0 }); }
        return;
      }
      const wasPressed = ev.kind !== 'program' && (this.btnState.get(ev.key) ?? false);
      if (!ev.pressed || wasPressed) return; // press edge only; releases handled via `held`
      const mode = t.buttonMode ?? (kind === 'toggle' ? 'toggle' : kind);
      if (mode === 'trigger') { this.dispatch(target, { value: 1 }); return; }
      if (mode === 'momentary' && ev.kind !== 'program') {
        this.dispatch(target, { value: 1 });
        // momentary on a toggle control: flip again on release
        this.addHeld(ev.key, { target, kind, release: kind === 'toggle' ? 1 : 0 });
        return;
      }
      // toggle mode
      if (kind === 'toggle') { this.dispatch(target, { value: 1 }); return; }
      const lk = `${e.id}|${target}`;
      const on = !this.latch.get(lk);
      this.latch.set(lk, on);
      this.dispatch(target, { value: on ? 1 : 0 });
      return;
    }

    if (kind === 'absolute') {
      let v: number;
      if (relSrc) {
        const cur = h.getValue?.() ?? 0.5;
        v = Math.min(1, Math.max(0, cur + (this.steps(e, ev, target) * (t.sensitivity ?? 1)) / 128));
      } else {
        v = absoluteValue(ev.raw, ev.max, t);
        if (t.softTakeover && !this.soft.accept(`${target}|${this.deviceId}`, v, h.getValue?.())) return;
      }
      this.dispatch(target, { value: v });
      return;
    }

    if (kind === 'relative' || kind === 'jog') {
      const steps = this.steps(e, ev, target);
      if (steps === 0) return;
      if (kind === 'relative') { this.dispatch(target, { value: steps * (t.sensitivity ?? 1) }); return; }
      // jogRevolutions applies sensitivity and ticksPerRev calibration
      this.dispatch(target, { value: jogRevolutions(steps, t), touch: this.touch.get(target) ?? false });
    }
  }

  /** Signed steps (before sensitivity) from any source: encoders decoded, absolute sources differentiated. */
  private steps(e: ExtMappingEntry, ev: SourceEvent, target: string): number {
    const t = e.transform ?? {};
    let s = 0;
    const edge = ev.pressed && !(this.btnState.get(ev.key) ?? false);
    if (ev.kind === 'hid-relative' || ev.kind === 'hid-jog') s = ev.raw;
    else if (ev.kind === 'note' || ev.kind === 'hid-button' || ev.kind === 'program') s = edge || ev.kind === 'program' ? 1 : 0;
    else if (ev.kind === 'cc' && t.encoder) s = t.encoder === 'inc-dec-notes' ? (edge ? 1 : 0) : decodeRelative(ev.raw, t.encoder);
    else {
      // absolute source driving a relative target → differentiate
      const k = `${ev.key}|${target}`;
      const prev = this.lastRaw.get(k);
      this.lastRaw.set(k, ev.raw);
      if (prev === undefined) return 0;
      if (ev.kind === 'hid-absolute') s = (ev.raw - prev) * 128;
      else if (ev.kind === 'cc14' || ev.kind === 'pitchbend') s = wrapDelta(prev, ev.raw, 14) / 128;
      else s = ev.raw - prev;
    }
    return t.invert ? -s : s;
  }

  private addHeld(key: string, h: { target: string; kind: ControlKind; release: number }) {
    const arr = this.held.get(key) ?? [];
    arr.push(h);
    this.held.set(key, arr);
  }

  private dispatch(target: string, partial: Pick<ControlInput, 'value'> & Partial<ControlInput>) {
    const input: ControlInput = { source: this.sourceName, deviceId: this.deviceId, ...partial };
    if (this.active.has('fine')) input.fine = true;
    if (this.registry.dispatch(target, input)) this.dispatched++;
  }

  // ───────────── feedback ─────────────
  private layersChanged() {
    if (this.started) this.subscribeFeedback();
    this.onLayersChanged?.(this.activeLayers());
  }

  private subscribeFeedback() {
    for (const u of this.fbUnsubs) u();
    this.fbUnsubs = [];
    // one entry per physical output: layered entries shadow base entries
    const byOut = new Map<string, ExtMappingEntry[]>();
    for (const e of this.profile.mappings) {
      if (e.feedback) push(byOut, `m:${matchKey(e.feedback.midi)}`, e);
      if (e.hidFeedback) push(byOut, `h:${e.hidFeedback.field}`, e);
    }
    for (const [outKey, entries] of byOut) {
      const vis = this.visible(entries);
      const e = vis[0];
      if (!e) continue;
      const target = this.remap(e.control);
      this.fbUnsubs.push(this.registry.watch(target, (v) => this.emitFeedback(outKey, e, v)));
    }
  }

  private emitFeedback(outKey: string, e: ExtMappingEntry, v: number) {
    if (outKey.startsWith('m:') && e.feedback) {
      const fb = e.feedback;
      const val = e.transform?.invert && fb.kind === 'value' ? 1 - v : v;
      const raw = fb.kind === 'led' ? (val >= 0.5 ? fb.onValue : fb.offValue) : Math.round(Math.min(1, Math.max(0, val)) * rawMax(fb.midi));
      const msgs = encodeMidi(fb.midi, raw);
      this.fbQueue.push(outKey, () => { for (const b of msgs) this.io.sendMidi?.(b); }, msgs.map((b) => b.join(',')).join(';'));
    } else if (e.hidFeedback) {
      const fb = e.hidFeedback;
      const val = fb.kind === 'led' ? (v >= 0.5 ? fb.onValue ?? 1 : fb.offValue ?? 0) : Math.min(1, Math.max(0, v));
      this.fbQueue.push(outKey, () => this.io.sendHid?.({ [fb.field]: val }), String(val));
    }
  }

  /** Re-send all feedback (e.g. after the device reconnected). */
  refreshFeedback(): void { this.fbQueue.invalidate(); if (this.started) this.subscribeFeedback(); }

  dispose(): void {
    for (const u of this.fbUnsubs) u();
    this.fbUnsubs = [];
    this.fbQueue.dispose();
    this.started = false;
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const a = m.get(k);
  if (a) a.push(v); else m.set(k, [v]);
}
