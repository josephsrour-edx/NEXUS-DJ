import { describe, it, expect, beforeEach } from 'vitest';
import { ControlRegistry, button, toggle, absolute } from '../../../src/core/controls';
import type { ControlInput, KeyBinding } from '../../../src/core/types';
import { KeyboardManager, defaultBindings, normKey, modsOf } from '../../../src/app/keyboard';

type Init = { key: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; repeat?: boolean; target?: unknown };
/** Node has EventTarget/Event but no KeyboardEvent: build an Event carrying the fields the manager reads. */
function key(type: 'keydown' | 'keyup', init: Init): Event {
  const e = new Event(type, { cancelable: true });
  const { target, ...rest } = init;
  Object.assign(e, { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false, code: '', ...rest });
  if (target) Object.defineProperty(e, 'target', { value: target });
  return e;
}

/**
 * Minimal DOM-faithful EventTarget: listeners are keyed by (type, fn, capture) like in browsers.
 * (Node's built-in EventTarget does not remove listeners registered with capture=true.)
 */
class FakeTarget {
  private l: { type: string; fn: EventListener; capture: boolean }[] = [];
  private cap = (o?: boolean | AddEventListenerOptions) => (typeof o === 'boolean' ? o : !!o?.capture);
  addEventListener(type: string, fn: EventListener, o?: boolean | AddEventListenerOptions) {
    const capture = this.cap(o);
    if (!this.l.some((x) => x.type === type && x.fn === fn && x.capture === capture)) this.l.push({ type, fn, capture });
  }
  removeEventListener(type: string, fn: EventListener, o?: boolean | EventListenerOptions) {
    const capture = this.cap(o);
    this.l = this.l.filter((x) => !(x.type === type && x.fn === fn && x.capture === capture));
  }
  dispatchEvent(e: Event) { for (const x of this.l.filter((y) => y.type === e.type)) x.fn(e); return !e.defaultPrevented; }
}

class MemStore {
  data = new Map<string, unknown>();
  async getSetting<T>(k: string) { return this.data.get(k) as T | undefined; }
  async setSetting(k: string, v: unknown) { this.data.set(k, JSON.parse(JSON.stringify(v))); }
}

describe('keyboard helpers', () => {
  it('normKey is layout/shift independent for letters and digits', () => {
    expect(normKey({ key: 'Q', code: 'KeyQ' })).toBe('q');
    expect(normKey({ key: '!', code: 'Digit1' })).toBe('1');
    expect(normKey({ key: 'F9', code: 'F9' })).toBe('F9');
    expect(normKey({ key: '/', code: 'Slash' })).toBe('/');
    expect(normKey({ key: 'ArrowUp', code: 'ArrowUp' })).toBe('ArrowUp');
  });
  it('modsOf lists active modifiers', () => {
    expect(modsOf({ shiftKey: true, ctrlKey: false, altKey: true, metaKey: false })).toEqual(['shift', 'alt']);
  });
  it('default bindings are unique per key combo and cover all four decks', () => {
    const b = defaultBindings();
    const combos = b.map((x) => `${[...x.mods].sort().join('+')}|${x.key.toLowerCase()}`);
    expect(new Set(combos).size).toBe(combos.length);
    for (let d = 1; d <= 4; d++) {
      for (const c of ['play', 'cue', 'sync', 'load']) expect(b.some((x) => x.control === `deck.${d}.${c}`), `deck.${d}.${c}`).toBe(true);
    }
    expect(new Set(b.map((x) => x.id)).size).toBe(b.length);
  });
});

describe('KeyboardManager', () => {
  let controls: ControlRegistry;
  let store: MemStore;
  let km: KeyboardManager;
  let target: FakeTarget;
  let calls: { id: string; i: ControlInput }[];
  let playing: boolean;

  beforeEach(async () => {
    controls = new ControlRegistry();
    store = new MemStore();
    calls = [];
    playing = false;
    const spy = (id: string) => (_d: boolean, i: ControlInput) => calls.push({ id, i });
    controls.register(toggle('deck.1.play', 'play', 'deck', () => playing, (v) => { playing = v; calls.push({ id: 'deck.1.play', i: { value: v ? 1 : 0, source: 'keyboard' } }); }));
    controls.register(button('deck.1.cue', 'cue', 'deck', spy('deck.1.cue')));
    controls.register(button('deck.3.cue', 'cue', 'deck', spy('deck.3.cue')));
    controls.register(button('deck.1.load', 'load', 'deck', spy('deck.1.load'), undefined, 'trigger'));
    controls.register(absolute('mixer.xfader', 'xf', 'mixer', () => 0, (v, i) => calls.push({ id: 'mixer.xfader', i: { ...i, value: v } }), true));
    km = new KeyboardManager(controls, store);
    await km.load();
    target = new FakeTarget();
    km.attach(target as unknown as EventTarget);
  });

  it('dispatches a toggle on keydown with source "keyboard" and prevents default', () => {
    const e = key('keydown', { key: 'q', code: 'KeyQ' });
    target.dispatchEvent(e);
    expect(playing).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    target.dispatchEvent(key('keyup', { key: 'q', code: 'KeyQ' }));
    target.dispatchEvent(key('keydown', { key: 'q', code: 'KeyQ' }));
    expect(playing).toBe(false);
  });

  it('momentary controls get press and release; shift selects decks 3/4', () => {
    target.dispatchEvent(key('keydown', { key: 'A', code: 'KeyA', shiftKey: true }));
    target.dispatchEvent(key('keyup', { key: 'A', code: 'KeyA', shiftKey: true }));
    expect(calls.map((c) => [c.id, c.i.value, c.i.source])).toEqual([['deck.3.cue', 1, 'keyboard'], ['deck.3.cue', 0, 'keyboard']]);
  });

  it('absolute bindings send their configured value', () => {
    target.dispatchEvent(key('keydown', { key: '/', code: 'Slash' }));
    target.dispatchEvent(key('keydown', { key: ',', code: 'Comma' }));
    expect(calls.filter((c) => c.id === 'mixer.xfader').map((c) => c.i.value)).toEqual([1, 0]);
  });

  it('auto-repeat does not re-trigger', () => {
    target.dispatchEvent(key('keydown', { key: 'F1', code: 'F1' }));
    target.dispatchEvent(key('keydown', { key: 'F1', code: 'F1', repeat: true }));
    expect(calls.filter((c) => c.id === 'deck.1.load')).toHaveLength(1);
  });

  it('ignores keys typed into text fields and while disabled; leaves unbound keys alone', () => {
    target.dispatchEvent(key('keydown', { key: 'q', code: 'KeyQ', target: { tagName: 'INPUT', isContentEditable: false } }));
    expect(playing).toBe(false);
    km.setEnabled(false);
    target.dispatchEvent(key('keydown', { key: 'q', code: 'KeyQ' }));
    expect(playing).toBe(false);
    km.setEnabled(true);
    const e = key('keydown', { key: 'g', code: 'KeyG' });
    target.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it('bindings to unregistered controls are not swallowed', () => {
    const e = key('keydown', { key: 'F10', code: 'F10' }); // app.layout.next is not registered here
    target.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it('disabling releases held momentary controls; blur too', () => {
    target.dispatchEvent(key('keydown', { key: 'a', code: 'KeyA' }));
    km.setEnabled(false);
    expect(calls.map((c) => c.i.value)).toEqual([1, 0]);
    km.setEnabled(true);
    target.dispatchEvent(key('keydown', { key: 'a', code: 'KeyA' }));
    target.dispatchEvent(new Event('blur'));
    expect(calls.map((c) => c.i.value)).toEqual([1, 0, 1, 0]);
  });

  it('capture() returns the next combo without dispatching', async () => {
    const p = km.capture();
    target.dispatchEvent(key('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true })); // bare modifier ignored
    target.dispatchEvent(key('keydown', { key: 'Q', code: 'KeyQ', shiftKey: true, ctrlKey: true }));
    expect(await p).toEqual({ key: 'q', mods: ['shift', 'ctrl'] });
    expect(playing).toBe(false);
  });

  it('setBindings persists, load restores, resetDefaults restores defaults', async () => {
    const custom: KeyBinding[] = [{ id: 'x', key: 'F9', mods: ['shift'], control: 'deck.1.play' }];
    await km.setBindings(custom);
    const km2 = new KeyboardManager(controls, store);
    await km2.load();
    expect(km2.getBindings()).toEqual(custom);
    km.detach();
    km2.attach(target as unknown as EventTarget);
    target.dispatchEvent(key('keydown', { key: 'F9', code: 'F9', shiftKey: true }));
    expect(playing).toBe(true);
    await km2.resetDefaults();
    expect(km2.getBindings().map((b) => [b.key, b.control])).toEqual(defaultBindings().map((b) => [b.key, b.control]));
  });

  it('getBindings returns copies', () => {
    const b = km.getBindings();
    b[0].mods.push('alt');
    expect(km.getBindings()[0].mods).not.toContain('alt');
  });

  it('detach stops handling', () => {
    km.detach();
    target.dispatchEvent(key('keydown', { key: 'q', code: 'KeyQ' }));
    expect(playing).toBe(false);
  });
});
