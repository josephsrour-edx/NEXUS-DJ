/** Searchable, grouped picker over ctx.controls.list() (used by MIDI learn and keyboard editor). */
import type { ControlDescriptor } from '../../core/types';
import { h } from '../core/dom';
import type { Ui } from '../core/ui';

const GROUP_LABEL: Record<ControlDescriptor['group'], string> = {
  deck: 'Deck', mixer: 'Mixer', fx: 'Effects', sampler: 'Sampler', pads: 'Pads', browser: 'Browser', recorder: 'Recorder', app: 'Application',
};

/** Pure: filter + group descriptors by a search string (matches id and label, all words). */
export function filterControls(list: ControlDescriptor[], q: string): Map<string, ControlDescriptor[]> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = new Map<string, ControlDescriptor[]>();
  for (const d of list) {
    const hay = `${d.id} ${d.label} ${d.kind}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    const g = GROUP_LABEL[d.group] ?? d.group;
    if (!out.has(g)) out.set(g, []);
    out.get(g)!.push(d);
  }
  return out;
}

export function controlPicker(u: Ui, initial: string | null, onPick: (d: ControlDescriptor) => void): { el: HTMLElement; value: () => string | null } {
  const all = u.app.controls.list();
  const search = h('input', { class: 'nx-input', attrs: { type: 'search', placeholder: `Search ${all.length} functions… (e.g. "deck 1 play", "eq low")` } });
  const sel = h('select', { class: 'nx-select picker-list', attrs: { size: 10 } });
  const info = h('div', { class: 'picker-info' });
  const render = () => {
    const groups = filterControls(all, search.value);
    sel.replaceChildren();
    for (const [g, ds] of groups) {
      const og = h('optgroup', { attrs: { label: `${g} (${ds.length})` } });
      for (const d of ds.slice(0, 400)) og.append(h('option', { attrs: { value: d.id }, text: `${d.label}  —  ${d.id}` }));
      sel.append(og);
    }
    if (initial && [...sel.options].some((o) => o.value === initial)) sel.value = initial;
  };
  const show = () => {
    const d = all.find((x) => x.id === sel.value);
    info.textContent = d ? `${d.id} · ${d.kind}${d.bipolar ? ' (bipolar)' : ''}${d.feedback ? ' · has feedback' : ''}` : all.length ? 'Select a function' : 'No controls registered yet (engine not ready?)';
    if (d) onPick(d);
  };
  search.addEventListener('input', render);
  sel.addEventListener('change', show);
  render();
  show();
  return { el: h('div', { class: 'picker' }, search, sel, info), value: () => sel.value || null };
}
