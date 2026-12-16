// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// Keyboard shortcuts: every default binding reaches its control; text fields suppress shortcuts; custom bindings persist.
import { describe, it, expect, beforeAll } from '../lib/runner.mjs';
import { neutral, loadDecks } from '../lib/spec-utils.mjs';

const MOD = { shift: 'Shift', ctrl: 'Control', alt: 'Alt', meta: 'Meta' };
function combo(b) {
  let k = b.key;
  if (k === ' ') k = 'Space';
  else if (/^[a-z]$/i.test(k)) k = `Key${k.toUpperCase()}`;
  else if (/^[0-9]$/.test(k)) k = `Digit${k}`;
  return [...b.mods.map((m) => MOD[m]), k].join('+');
}
/** Wrap every control's apply() to count calls (in-page spy). */
const installSpy = (s) => s.eval(() => { const c = window.__nexus.controls; window.__qaCalls = {}; for (const d of c.list()) { const h = c.get(d.id); if (h.__qaWrapped) continue; const orig = h.apply.bind(h); h.apply = (i) => { (window.__qaCalls[d.id] ??= []).push({ v: i.value, src: i.source }); return orig(i); }; h.__qaWrapped = true; } });

describe('Keyboard shortcuts', () => {
  let bindings = [];
  beforeAll(async (s) => { await s.boot(); await neutral(s); await loadDecks(s, ['drums_120.wav', 'drums_124.wav']); bindings = await s.eval(() => window.__nexus.keyboard.getBindings()); await installSpy(s); });

  it('has default bindings for core deck controls', async (s) => {
    const ids = bindings.map((b) => b.control);
    s.note(`${bindings.length} bindings`);
    for (const id of ['deck.1.play', 'deck.2.play', 'deck.1.cue', 'deck.2.cue']) expect(ids, 'default bindings').toContain(id);
  });

  it('every default binding dispatches its control with source "keyboard"', async (s) => {
    const failed = [];
    for (const b of bindings) {
      if (b.control === 'app.fullscreen') continue;
      await s.eval(() => { window.__qaCalls = {}; });
      await s.page.keyboard.press(combo(b));
      await s.sleep(60);
      const calls = await s.eval((id) => window.__qaCalls[id] ?? [], b.control);
      if (!calls.some((c) => c.src === 'keyboard')) failed.push(`${combo(b)} → ${b.control}`);
      await s.eval(async () => { const e = window.__nexus.engine; for (const d of e.decks) d.pause(); });
    }
    expect(failed, 'bindings that did not reach their control').toEqual([]);
  }, { timeout: 120000 });

  it('play shortcut toggles deck 1', async (s) => {
    const b = bindings.find((x) => x.control === 'deck.1.play'); expect(b).toBeDefined();
    await s.page.keyboard.press(combo(b)); await s.sleep(150);
    const a = await s.eval(() => window.__qa.deck(0).playState);
    await s.page.keyboard.press(combo(b)); await s.sleep(150);
    const c = await s.eval(() => window.__qa.deck(0).playState);
    expect([a, c]).toEqual(['playing', 'stopped']);
  });

  it('shortcuts are suppressed while typing in a text field', async (s) => {
    const b = bindings.find((x) => x.control === 'deck.1.play');
    await s.eval(() => { let i = document.querySelector('input[type="search"], input[type="text"], input:not([type])'); if (!i) { i = document.createElement('input'); i.id = 'qa-text'; document.body.appendChild(i); } i.focus(); });
    await s.page.keyboard.press(combo(b)); await s.sleep(150);
    const st = await s.eval(() => { document.activeElement?.blur(); document.getElementById('qa-text')?.remove(); return window.__qa.deck(0).playState; });
    expect(st, 'deck must not start while typing').toBe('stopped');
  });

  it('custom binding works and persists across reload', async (s) => {
    const nb = { id: 'qa-b', key: 'F9', mods: ['shift'], control: 'deck.2.play' };
    await s.eval((nb) => window.__nexus.keyboard.setBindings([...window.__nexus.keyboard.getBindings(), nb]), nb);
    await s.reload();
    await loadDecks(s, ['drums_120.wav', 'drums_124.wav']);
    const has = await s.eval(() => window.__nexus.keyboard.getBindings().some((b) => b.id === 'qa-b' || (b.key === 'F9' && b.control === 'deck.2.play')));
    expect(has, 'binding persisted').toBe(true);
    await s.page.keyboard.press('Shift+F9'); await s.sleep(200);
    expect(await s.eval(() => window.__qa.deck(1).playState)).toBe('playing');
    await s.eval(() => window.__nexus.keyboard.resetDefaults());
  });
});
