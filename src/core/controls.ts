import type { ControlDescriptor, ControlHandler, ControlId, ControlInput, IControlRegistry } from './types';

/**
 * Central registry of everything that can be controlled.
 * Owners register handlers; MIDI / HID / keyboard / UI dispatch into it.
 * Feedback: watchers are notified on notify(id) and by a low-rate poll
 * (so owners that forget to notify still get LEDs updated).
 */
export class ControlRegistry implements IControlRegistry {
  private handlers = new Map<ControlId, ControlHandler>();
  private watchers = new Map<ControlId, Set<(v: number) => void>>();
  private last = new Map<ControlId, number>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(pollMs = 50) {
    if (pollMs > 0 && typeof setInterval !== 'undefined') {
      this.pollTimer = setInterval(() => this.poll(), pollMs);
    }
  }

  register(h: ControlHandler): () => void {
    if (this.handlers.has(h.descriptor.id)) {
      console.warn(`[controls] duplicate registration for ${h.descriptor.id}; replacing`);
    }
    this.handlers.set(h.descriptor.id, h);
    return () => { if (this.handlers.get(h.descriptor.id) === h) this.handlers.delete(h.descriptor.id); };
  }

  get(id: ControlId) { return this.handlers.get(id); }

  list(): ControlDescriptor[] {
    return [...this.handlers.values()].map((h) => h.descriptor).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  }

  dispatch(id: ControlId, input: ControlInput): boolean {
    const h = this.handlers.get(id);
    if (!h) return false;
    try { h.apply(input); } catch (e) { console.error(`[controls] ${id} failed`, e); return false; }
    this.notify(id);
    return true;
  }

  watch(id: ControlId, cb: (v: number) => void): () => void {
    let s = this.watchers.get(id);
    if (!s) this.watchers.set(id, (s = new Set()));
    s.add(cb);
    const h = this.handlers.get(id);
    if (h?.getValue) cb(h.getValue());
    return () => s!.delete(cb);
  }

  notify(id: ControlId): void {
    const s = this.watchers.get(id);
    if (!s || s.size === 0) return;
    const h = this.handlers.get(id);
    if (!h?.getValue) return;
    const v = h.getValue();
    if (this.last.get(id) === v) return;
    this.last.set(id, v);
    for (const cb of s) cb(v);
  }

  private poll() { for (const id of this.watchers.keys()) this.notify(id); }

  dispose() { if (this.pollTimer) clearInterval(this.pollTimer); this.handlers.clear(); this.watchers.clear(); }
}

/** Helpers to build ids consistently (1-based indices in ids). */
export const cid = {
  deck: (deck: number, name: string) => `deck.${deck + 1}.${name}`,
  mixer: (ch: number, name: string) => `mixer.${ch + 1}.${name}`,
  master: (name: string) => `mixer.${name}`,
  fx: (unit: number, name: string) => `fx.${unit + 1}.${name}`,
  sampler: (slot: number, name: string) => `sampler.${slot + 1}.${name}`,
  app: (name: string) => `app.${name}`,
};

/** Parse deck index (0-based) from an id like deck.3.play → 2. */
export function deckOf(id: ControlId): number | null {
  const m = /^(deck|mixer|pads)\.(\d+)\./.exec(id);
  return m ? Number(m[2]) - 1 : null;
}

/** Replace the deck index of an id (used by deck-layer remapping on 2-deck controllers). */
export function withDeck(id: ControlId, deck0: number): ControlId {
  return id.replace(/^(deck|mixer|pads)\.(\d+)\./, (_m, g) => `${g}.${deck0 + 1}.`);
}

/** Standard helpers for owners registering controls. */
export function button(id: ControlId, label: string, group: ControlDescriptor['group'], onPress: (down: boolean, i: ControlInput) => void, getValue?: () => number, kind: 'trigger' | 'momentary' = 'momentary'): ControlHandler {
  return {
    descriptor: { id, label, group, kind, feedback: !!getValue },
    apply: (i) => { if (kind === 'trigger' && i.value <= 0) return; onPress(i.value > 0, i); },
    getValue,
  };
}
export function toggle(id: ControlId, label: string, group: ControlDescriptor['group'], get: () => boolean, set: (v: boolean) => void): ControlHandler {
  return {
    descriptor: { id, label, group, kind: 'toggle', feedback: true },
    apply: (i) => { if (i.value > 0) set(!get()); },
    getValue: () => (get() ? 1 : 0),
  };
}
export function absolute(id: ControlId, label: string, group: ControlDescriptor['group'], get: () => number, set: (v01: number, i: ControlInput) => void, bipolar = false): ControlHandler {
  return {
    descriptor: { id, label, group, kind: 'absolute', bipolar, feedback: true },
    apply: (i) => set(Math.min(1, Math.max(0, i.value)), i),
    getValue: get,
  };
}
export function relative(id: ControlId, label: string, group: ControlDescriptor['group'], onDelta: (steps: number, i: ControlInput) => void): ControlHandler {
  return { descriptor: { id, label, group, kind: 'relative' }, apply: (i) => onDelta(i.value, i) };
}
