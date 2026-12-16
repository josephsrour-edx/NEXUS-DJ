import type { ControlHandler, ControlInput, MidiMessage } from '../../../src/core/types';
import { ControlRegistry, absolute, button, relative, toggle } from '../../../src/core/controls';
import { classifyMidi } from '../../../src/controllers/midi/parser';
import type { Scheduler } from '../../../src/controllers/util/scheduler';

/** Deterministic scheduler for time-dependent logic. */
export class FakeSched implements Scheduler {
  t = 0;
  private timers: { id: number; at: number; fn: () => void }[] = [];
  private seq = 0;
  now() { return this.t; }
  setTimeout(fn: () => void, ms: number) { const id = ++this.seq; this.timers.push({ id, at: this.t + ms, fn }); return id; }
  clearTimeout(h: unknown) { this.timers = this.timers.filter((x) => x.id !== h); }
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.t = Math.max(this.t, next.at);
      next.fn();
    }
    this.t = end;
  }
  pending() { return this.timers.length; }
}

export function msg(bytes: number[], time = 0, deviceId = 'dev'): MidiMessage {
  return classifyMidi(Uint8Array.from(bytes), { deviceId, deviceName: 'Test', time });
}

/** Registry with a realistic subset of the catalog that records every input. */
export function makeRegistry() {
  const reg = new ControlRegistry(0);
  const log: { id: string; input: ControlInput }[] = [];
  const state: Record<string, number> = {};
  const rec = (h: ControlHandler): ControlHandler => ({ ...h, apply: (i) => { log.push({ id: h.descriptor.id, input: i }); h.apply(i); } });
  for (let d = 1; d <= 4; d++) {
    const k = (n: string) => `deck.${d}.${n}`;
    for (const n of ['play', 'sync', 'keylock', 'slip', 'reverse']) {
      state[k(n)] = 0;
      reg.register(rec(toggle(k(n), n, 'deck', () => state[k(n)] > 0, (v) => { state[k(n)] = v ? 1 : 0; })));
    }
    for (const n of ['cue', 'hotcue.1', 'hotcue.2', 'jog_touch']) {
      state[k(n)] = 0;
      reg.register(rec(button(k(n), n, 'deck', (down) => { state[k(n)] = down ? 1 : 0; }, () => state[k(n)], 'momentary')));
    }
    for (const n of ['cue_set', 'restart', 'hotcue.1.delete', 'loop_halve']) reg.register(rec(button(k(n), n, 'deck', () => undefined, undefined, 'trigger')));
    state[k('pitch')] = 0.5;
    reg.register(rec(absolute(k('pitch'), 'pitch', 'deck', () => state[k('pitch')], (v) => { state[k('pitch')] = v; }, true)));
    reg.register(rec(relative(k('loop_size'), 'loop size', 'deck', () => undefined)));
    reg.register(rec({ descriptor: { id: k('jog'), label: 'jog', group: 'deck', kind: 'jog' }, apply: () => undefined }));
  }
  for (let c = 1; c <= 4; c++) {
    const id = `mixer.${c}.fader`;
    state[id] = 0;
    reg.register(rec(absolute(id, 'fader', 'mixer', () => state[id], (v) => { state[id] = v; })));
  }
  state['mixer.xfader'] = 0.5;
  reg.register(rec(absolute('mixer.xfader', 'xf', 'mixer', () => state['mixer.xfader'], (v) => { state['mixer.xfader'] = v; }, true)));
  reg.register(rec(relative('app.browser.scroll', 'scroll', 'browser', () => undefined)));
  state['fx.1.momentary'] = 0;
  reg.register(rec(button('fx.1.momentary', 'fx mom', 'fx', (d) => { state['fx.1.momentary'] = d ? 1 : 0; }, () => state['fx.1.momentary'], 'momentary')));
  return { reg, log, state, clear: () => { log.length = 0; } };
}

/** In-memory KV storage (JSON round-trips like IndexedDB settings). */
export function memStorage() {
  const m = new Map<string, unknown>();
  return { m, get: async <T,>(k: string) => m.get(k) as T | undefined, set: async <T,>(k: string, v: T) => { m.set(k, JSON.parse(JSON.stringify(v))); } };
}
