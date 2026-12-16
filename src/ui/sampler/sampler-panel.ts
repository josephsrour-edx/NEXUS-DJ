/** 16-slot sampler: triggers, mode, volume, pitch, sync, colour; load from browser selection or drag. */
import type { SamplerSlotState } from '../../core/types';
import { h, setClass, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { ctlButton, knob } from '../widgets/controls';
import { acceptTracks } from '../core/dnd';
import { vuMeter } from '../widgets/meter';
import { CUE_PALETTE } from '../deck/padinfo';
import type { MenuItem } from '../core/overlay';

const MODES: SamplerSlotState['mode'][] = ['oneshot', 'loop', 'gate'];
const MODE_LABEL: Record<SamplerSlotState['mode'], string> = { oneshot: 'One-shot', loop: 'Loop', gate: 'Gate' };

export function samplerPanel(u: Ui, scope: Scope): HTMLElement {
  const sp = u.app.engine.sampler;
  const slots = (): SamplerSlotState[] => { try { return sp.getSlots(); } catch { return []; } };
  let selected = 0;

  const loadSel = async (slot: number) => {
    const ids = u.app.getBrowserSelection();
    if (!ids.length) { u.toast('Select a track in the browser first', 'warn'); return; }
    await u.guard(`Sampler ${slot + 1}`, () => u.app.loadSample(slot, ids[0]));
  };

  const slotMenu = (slot: number, x: number, y: number) => {
    const s = slots()[slot];
    const items: MenuItem[] = [
      { label: 'Load browser selection', action: () => void loadSel(slot) },
      { label: 'Record master (4 beats)', action: () => void u.guard('Sampler record', () => sp.recordToSlot(slot, 4)) },
      { separator: true, label: '' },
      { label: 'Mode', submenu: MODES.map((m) => ({ label: MODE_LABEL[m], checked: s?.mode === m, action: () => sp.setSlot(slot, { mode: m }) })) },
      { label: 'Sync to master BPM', checked: !!s?.sync, action: () => sp.setSlot(slot, { sync: !s?.sync }) },
      { label: 'Colour', submenu: CUE_PALETTE.map((c) => ({ label: c, swatch: c, action: () => sp.setSlot(slot, { color: c }) })) },
      { separator: true, label: '' },
      { label: 'Stop', action: () => u.dispatch(`sampler.${slot + 1}.stop`, 1), disabled: !s?.playing },
      { label: 'Clear slot', danger: true, disabled: !s?.loaded, action: () => sp.clearSlot(slot) },
    ];
    u.overlays.menu(items, x, y);
  };

  const grid = h('div', { class: 'smp-grid' });
  for (let i = 0; i < 16; i++) {
    const name = h('span', { class: 'smp-name' });
    const meta = h('span', { class: 'smp-meta' });
    const b = ctlButton(u, scope, {
      id: `sampler.${i + 1}.trigger`,
      label: h('span', { class: 'pad-inner' }, h('span', { class: 'smp-num', text: String(i + 1) }), name, meta),
      title: `Sampler ${i + 1} — click to trigger, right-click for options, drop a track to load`,
      className: 'pad smp',
      lit: () => !!slots()[i]?.playing,
    });
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); selected = i; slotMenu(i, e.clientX, e.clientY); });
    b.addEventListener('focus', () => { selected = i; });
    b.addEventListener('pointerdown', () => { selected = i; });
    acceptTracks(scope, b, (ids) => { void u.guard(`Sampler ${i + 1}`, () => u.app.loadSample(i, ids[0])); });
    let sig = '';
    scope.add(u.loop.add(() => {
      const s = slots()[i];
      const sg = `${s?.loaded}|${s?.name}|${s?.mode}|${s?.sync}|${s?.color}|${selected === i}`;
      if (sg === sig) return;
      sig = sg;
      setText(name, s?.loaded ? s.name ?? 'Sample' : 'empty');
      setText(meta, s?.loaded ? `${MODE_LABEL[s.mode]}${s.sync ? ' · SYNC' : ''}` : '');
      b.style.setProperty('--pc', s?.loaded ? s.color || '#c06bff' : 'transparent');
      setClass(b, 'filled', !!s?.loaded);
      setClass(b, 'empty', !s?.loaded);
      setClass(b, 'selected', selected === i);
    }));
    grid.append(b);
  }

  // selected-slot editor (direct ISampler calls: these per-slot settings have no control ids)
  const selLabel = h('span', { class: 'smp-sel-label' });
  const modeSel = h('select', { class: 'nx-select xs', title: 'Playback mode' }, ...MODES.map((m) => h('option', { attrs: { value: m }, text: MODE_LABEL[m] })));
  modeSel.addEventListener('change', () => sp.setSlot(selected, { mode: modeSel.value as SamplerSlotState['mode'] }));
  const syncBtn = h('button', { class: 'nx-cbtn xs', text: 'SYNC', title: 'Stretch to master BPM', on: { click: () => sp.setSlot(selected, { sync: !slots()[selected]?.sync }) } });
  const loadBtn = h('button', { class: 'nx-btn xs', text: 'Load selection', title: 'Load the selected browser track into this slot', on: { click: () => void loadSel(selected) } });
  const editor = h('div', { class: 'smp-editor' },
    selLabel, modeSel, syncBtn,
    knob(u, scope, { id: 'sampler.slot.volume', label: 'VOL', size: 'xs', def: 0.8, format: (v) => `${Math.round(v * 100)}`, read: () => slots()[selected]?.volume ?? null, write: (v) => sp.setSlot(selected, { volume: v }) }),
    knob(u, scope, { id: 'sampler.slot.pitch', label: 'PITCH', size: 'xs', bipolar: true, format: (v) => { const st = Math.round(v * 24 - 12); return st > 0 ? `+${st}` : String(st); }, read: () => { const p = slots()[selected]?.pitch; return p == null ? null : (p + 12) / 24; }, write: (v) => sp.setSlot(selected, { pitch: Math.round(v * 24 - 12) }) }),
    loadBtn,
    h('span', { class: 'wf-spacer' }),
    knob(u, scope, { id: 'sampler.volume', label: 'SAMPLER', size: 'xs', def: 0.8, format: (v) => `${Math.round(v * 100)}` }),
    vuMeter(u, scope, { read: () => u.app.engine.mixer.getMeters().sampler, stereo: true, horizontal: false, className: 'smp-vu' }));
  scope.add(u.loop.add(() => {
    const s = slots()[selected];
    setText(selLabel, `Slot ${selected + 1}${s?.loaded && s.name ? ` · ${s.name}` : ''}${s?.bpm ? ` · ${s.bpm.toFixed(1)} BPM` : ''}`);
    if (s && document.activeElement !== modeSel && modeSel.value !== s.mode) modeSel.value = s.mode;
    setClass(syncBtn, 'lit', !!s?.sync);
  }));
  return h('section', { class: 'sampler-panel', aria: { label: 'Sampler' } }, editor, grid);
}
