/** Keyboard shortcut editor (ctx.keyboard) with key capture. */
import type { KeyBinding } from '../../core/types';
import { h, Scope, clear } from '../core/dom';
import type { Ui } from '../core/ui';
import { controlPicker } from './control-picker';
import { section } from './settings';

/** Pure: "ctrl+shift+K" style label. */
export function comboLabel(b: Pick<KeyBinding, 'key' | 'mods'>): string {
  const order = ['ctrl', 'alt', 'shift', 'meta'] as const;
  const k = b.key === ' ' ? 'Space' : b.key.length === 1 ? b.key.toUpperCase() : b.key;
  return [...order.filter((m) => b.mods.includes(m)).map((m) => m[0].toUpperCase() + m.slice(1)), k].join(' + ');
}

export function keyboardTab(u: Ui, scope: Scope): HTMLElement {
  const kb = u.app.keyboard;
  let list: KeyBinding[] = (() => { try { return kb.getBindings().map((b) => ({ ...b, mods: [...b.mods] })); } catch { return []; } })();
  const labels = new Map(u.app.controls.list().map((d) => [d.id, d.label]));
  const table = h('div', { class: 'kb-table' });
  const filter = h('input', { class: 'nx-input', attrs: { type: 'search', placeholder: 'Filter shortcuts…' } });
  const editor = h('div', { class: 'kb-editor' });
  let dirty = false;
  const saveBtn = h('button', { class: 'nx-btn primary', text: 'Save shortcuts', attrs: { disabled: true }, on: { click: async () => {
    await u.guard('Save shortcuts', () => kb.setBindings(list));
    dirty = false; saveBtn.disabled = true; u.toast('Keyboard shortcuts saved', 'info');
  } } });
  const markDirty = () => { dirty = true; saveBtn.disabled = false; render(); };
  scope.add(() => { if (dirty) u.toast('Unsaved keyboard changes were discarded', 'warn'); });

  const capture = async (btn: HTMLButtonElement): Promise<Pick<KeyBinding, 'key' | 'mods'> | null> => {
    const old = btn.textContent;
    btn.textContent = 'Press a key… (Esc cancels)';
    btn.classList.add('lit');
    try {
      const c = await kb.capture();
      if (c.key === 'Escape') return null;
      return c;
    } catch { return null; } finally { btn.textContent = old; btn.classList.remove('lit'); kb.setEnabled(true); }
  };

  const render = () => {
    clear(table);
    const f = filter.value.trim().toLowerCase();
    const seen = new Map<string, number>();
    for (const b of list) { const k = comboLabel(b); seen.set(k, (seen.get(k) ?? 0) + 1); }
    for (const b of list) {
      const lbl = labels.get(b.control) ?? b.control;
      const combo = comboLabel(b);
      if (f && !`${combo} ${lbl} ${b.control}`.toLowerCase().includes(f)) continue;
      const keyBtn = h('button', { class: 'nx-btn kbd', text: combo, title: 'Click to assign a new key' });
      keyBtn.addEventListener('click', async () => { const c = await capture(keyBtn); if (c) { b.key = c.key; b.mods = c.mods; markDirty(); } });
      const dupe = (seen.get(combo) ?? 0) > 1;
      table.append(h('div', { class: `kb-row${dupe ? ' conflict' : ''}${labels.has(b.control) ? '' : ' unknown'}`, title: dupe ? 'This key is bound more than once' : '' },
        keyBtn, h('span', { text: lbl }), h('span', { class: 'muted mono', text: `${b.control}${b.value != null ? ` = ${b.value}` : ''}` }),
        h('button', { class: 'nx-btn xs danger', text: '✕', title: 'Remove', on: { click: () => { list = list.filter((x) => x !== b); markDirty(); } } })));
    }
    if (!list.length) table.append(h('div', { class: 'muted pad', text: 'No shortcuts defined.' }));
  };

  const add = () => {
    clear(editor);
    let picked: string | null = null;
    let kind: string | null = null;
    const val = h('input', { class: 'nx-input num', attrs: { type: 'number', step: 0.1, value: 1 } });
    const keyBtn = h('button', { class: 'nx-btn kbd', text: 'Click, then press a key' });
    let combo: Pick<KeyBinding, 'key' | 'mods'> | null = null;
    keyBtn.addEventListener('click', async () => { const c = await capture(keyBtn); if (c) { combo = c; keyBtn.textContent = comboLabel(c); } });
    const picker = controlPicker(u, null, (d) => { picked = d.id; kind = d.kind; val.parentElement!.style.display = kind === 'relative' || kind === 'absolute' || kind === 'jog' ? '' : 'none'; });
    editor.append(h('div', { class: 'learn' }, h('div', { class: 'btn-row' }, keyBtn), picker.el,
      h('label', { class: 'inline', style: { display: 'none' } }, h('span', { text: 'Value sent (relative steps / absolute 0..1)' }), val),
      h('div', { class: 'btn-row' }, h('button', { class: 'nx-btn', text: 'Cancel', on: { click: () => clear(editor) } }),
        h('button', { class: 'nx-btn primary', text: 'Add shortcut', on: { click: () => {
          if (!combo) { u.toast('Press a key combination first', 'warn'); return; }
          if (!picked) { u.toast('Choose a function', 'warn'); return; }
          list.push({ id: `kb-${Date.now().toString(36)}`, key: combo.key, mods: combo.mods, control: picked, value: kind === 'relative' || kind === 'absolute' || kind === 'jog' ? Number(val.value) : undefined });
          clear(editor);
          markDirty();
        } } }))));
  };

  filter.addEventListener('input', render);
  render();
  return h('div', { class: 'st-tab-body' }, section('Keyboard shortcuts',
    h('p', { class: 'muted', text: 'Shortcuts drive the same functions as MIDI and on-screen controls. They are disabled while typing in a text field.' }),
    h('div', { class: 'btn-row' }, filter, h('button', { class: 'nx-btn', text: '+ Add shortcut', on: { click: add } }),
      h('button', { class: 'nx-btn', text: 'Reset to defaults', on: { click: async () => {
        if (!(await u.overlays.confirm('Reset shortcuts', 'Replace all keyboard shortcuts with the defaults?', 'Reset', true))) return;
        await u.guard('Reset', () => kb.resetDefaults());
        list = kb.getBindings().map((b) => ({ ...b, mods: [...b.mods] }));
        dirty = false; saveBtn.disabled = true; render();
      } } }), saveBtn),
    editor, table));
}
