/** Settings & hardware dialog with tabs. Each tab has its own scope (disposed on switch/close). */
import { h, setClass, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { analysisTab } from './analysis-tab';
import { audioTab } from './audio-tab';
import { controllersTab } from './controllers-tab';
import { keyboardTab } from './keyboard-tab';
import { interfaceTab, libraryTab, capabilitiesTab } from './misc-tabs';
import { stemsTab } from './stems-tab';

export type SettingsTab = 'audio' | 'analysis' | 'controllers' | 'keyboard' | 'stems' | 'interface' | 'library' | 'capabilities';
const TABS: { id: SettingsTab; label: string; build: (u: Ui, s: Scope) => HTMLElement }[] = [
  { id: 'audio', label: 'Audio', build: audioTab },
  { id: 'analysis', label: 'Analysis', build: analysisTab },
  { id: 'controllers', label: 'MIDI & Controllers', build: controllersTab },
  { id: 'keyboard', label: 'Keyboard', build: keyboardTab },
  { id: 'stems', label: 'Stems', build: stemsTab },
  { id: 'interface', label: 'Interface', build: interfaceTab },
  { id: 'library', label: 'Library', build: libraryTab },
  { id: 'capabilities', label: 'Capabilities', build: capabilitiesTab },
];

export function openSettings(u: Ui, initial: string = 'audio'): void {
  let tabScope = new Scope();
  const content = h('div', { class: 'st-content' });
  const nav = h('div', { class: 'st-nav', role: 'tablist' });
  const btns = new Map<SettingsTab, HTMLElement>();
  const show = (id: SettingsTab) => {
    tabScope.dispose();
    tabScope = new Scope();
    for (const [k, b] of btns) { setClass(b, 'on', k === id); b.setAttribute('aria-selected', String(k === id)); }
    const t = TABS.find((x) => x.id === id) ?? TABS[0];
    try { content.replaceChildren(t.build(u, tabScope)); } catch (e) {
      content.replaceChildren(h('div', { class: 'error-box', text: `This tab failed to load: ${e instanceof Error ? e.message : String(e)}` }));
    }
  };
  for (const t of TABS) {
    const b = h('button', { class: 'st-tab', role: 'tab', text: t.label, on: { click: () => show(t.id) } });
    btns.set(t.id, b);
    nav.append(b);
  }
  u.overlays.modal('Settings & hardware', h('div', { class: 'settings' }, nav, content), {
    wide: true, className: 'settings-modal', onClose: () => tabScope.dispose(),
  });
  show((TABS.some((t) => t.id === initial) ? initial : 'audio') as SettingsTab);
}

/** Small form helpers shared by tabs. */
export function row(label: string, ...c: (Node | null)[]): HTMLElement {
  return h('div', { class: 'st-row' }, h('span', { class: 'st-label', text: label }), h('div', { class: 'st-ctl' }, ...c));
}
export function section(title: string, ...c: (Node | null)[]): HTMLElement {
  return h('section', { class: 'st-sec' }, h('h3', { text: title }), ...c);
}
export function select<T extends string | number>(opts: { v: T; label: string }[], value: T, onChange: (v: string) => void, title = ''): HTMLSelectElement {
  const s = h('select', { class: 'nx-select', title }, ...opts.map((o) => h('option', { attrs: { value: String(o.v) }, text: o.label })));
  s.value = String(value);
  s.addEventListener('change', () => onChange(s.value));
  return s;
}
