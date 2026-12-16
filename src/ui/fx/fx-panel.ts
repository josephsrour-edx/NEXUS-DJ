/** Two FX units × 3 slots: type, params, on; dry/wet, beats, assignment, momentary; presets. */
import type { FxDescriptor, FxPreset, FxType, FxUnitState } from '../../core/types';
import { h, setText, setClass, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { ctlButton, knob } from '../widgets/controls';
import { formatBeats } from '../util/format';
import type { MenuItem } from '../core/overlay';

function unitState(u: Ui, unit: number): FxUnitState | null {
  try { return u.app.engine.effects.getUnit(unit); } catch { return null; }
}

function descriptorFor(u: Ui, type: FxType | undefined): FxDescriptor | undefined {
  return u.app.engine.effects.descriptors.find((d) => d.type === type);
}

function fmtParam(d: FxDescriptor | undefined, p: number, v: number): string {
  const pd = d?.params[p];
  if (!pd) return '';
  const val = pd.min + v * (pd.max - pd.min);
  const digits = Math.abs(pd.max - pd.min) <= 2 ? 2 : Math.abs(pd.max - pd.min) <= 20 ? 1 : 0;
  return `${val.toFixed(digits)}${pd.unit ? ' ' + pd.unit : ''}`;
}

function slotView(u: Ui, scope: Scope, unit: number, slot: number): HTMLElement {
  const U = unit + 1;
  const K = slot + 1;
  const fx = u.app.engine.effects;
  const sel = h('select', { class: 'nx-select fx-type', title: `FX ${U} slot ${K} effect type` },
    ...fx.descriptors.map((d) => h('option', { attrs: { value: d.type }, text: d.label })));
  if (!fx.descriptors.some((d) => d.type === 'none')) sel.prepend(h('option', { attrs: { value: 'none' }, text: '— none —' }));
  sel.addEventListener('change', () => fx.setSlot(unit, slot, { type: sel.value as FxType }));
  const knobs: HTMLElement[] = [];
  const labels: HTMLElement[] = [];
  for (let p = 0; p < 3; p++) {
    const k = knob(u, scope, {
      id: `fx.${U}.slot.${K}.param.${p + 1}`, label: `P${p + 1}`, size: 'sm',
      def: (() => { const d = descriptorFor(u, unitState(u, unit)?.slots[slot]?.type); const pd = d?.params[p]; return pd ? (pd.default - pd.min) / (pd.max - pd.min || 1) : 0.5; })(),
      format: (v) => fmtParam(descriptorFor(u, unitState(u, unit)?.slots[slot]?.type), p, v),
    });
    knobs.push(k);
    labels.push(k.querySelector('.k-label') as HTMLElement);
  }
  const el = h('div', { class: 'fx-slot' },
    h('div', { class: 'fx-slot-head' },
      ctlButton(u, scope, { id: `fx.${U}.slot.${K}.on`, label: 'ON', title: `FX ${U} slot ${K} on/off`, className: 'xs', lit: () => !!unitState(u, unit)?.slots[slot]?.on }),
      ctlButton(u, scope, { id: `fx.${U}.slot.${K}.type`, label: '◂', title: 'Previous effect', className: 'xs', lit: () => false, press: (d) => { if (d) u.dispatch(`fx.${U}.slot.${K}.type`, -1); } }),
      sel,
      ctlButton(u, scope, { id: `fx.${U}.slot.${K}.type`, label: '▸', title: 'Next effect', className: 'xs', lit: () => false, press: (d) => { if (d) u.dispatch(`fx.${U}.slot.${K}.type`, 1); } })),
    h('div', { class: 'fx-params' }, ...knobs));
  let lastType = '';
  scope.add(u.loop.add(() => {
    const t = unitState(u, unit)?.slots[slot]?.type ?? 'none';
    if (t === lastType) return;
    lastType = t;
    if (document.activeElement !== sel) sel.value = t;
    const d = descriptorFor(u, t);
    for (let p = 0; p < 3; p++) {
      const pd = d?.params[p];
      setText(labels[p], pd ? pd.label : '—');
      setClass(knobs[p], 'disabled', !pd);
      knobs[p].title = pd ? `${pd.label} (${pd.min}–${pd.max}${pd.unit ? ' ' + pd.unit : ''})` : 'No parameter';
    }
    setClass(el, 'off-type', t === 'none');
  }));
  return el;
}

async function loadPresets(u: Ui): Promise<FxPreset[]> {
  return (await u.app.library.getSetting<FxPreset[]>('fxPresets')) ?? [];
}

function presetMenu(u: Ui, unit: number, x: number, y: number): void {
  void loadPresets(u).then((presets) => {
    const fx = u.app.engine.effects;
    const items: MenuItem[] = [
      {
        label: 'Save current as preset…',
        action: async () => {
          const s = unitState(u, unit);
          if (!s) return;
          const name = await u.overlays.prompt('Save FX preset', 'Preset name', `FX ${unit + 1} ${new Date().toLocaleDateString()}`);
          if (!name) return;
          const p: FxPreset = {
            id: `fxp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name,
            unit: { slots: s.slots.map((x) => ({ ...x, params: { ...x.params } })), dryWet: s.dryWet, beats: s.beats, bpmSource: s.bpmSource, postFader: s.postFader },
          };
          await u.guard('Save preset', () => u.app.library.setSetting('fxPresets', [...presets, p]));
          u.toast(`Preset "${name}" saved`, 'info');
        },
      },
      { separator: true, label: '' },
      ...(presets.length ? presets.map((p) => ({
        label: p.name,
        submenu: [
          { label: `Load into FX ${unit + 1}`, action: () => {
            fx.setUnit(unit, { dryWet: p.unit.dryWet, beats: p.unit.beats, bpmSource: p.unit.bpmSource, postFader: p.unit.postFader });
            p.unit.slots.forEach((sl, i) => fx.setSlot(unit, i, { type: sl.type, params: { ...sl.params }, on: sl.on }));
            u.toast(`Loaded preset "${p.name}"`, 'info');
          } },
          { label: 'Delete preset', danger: true, action: () => { void u.guard('Delete preset', () => u.app.library.setSetting('fxPresets', presets.filter((q) => q.id !== p.id))); } },
        ],
      })) : [{ label: 'No saved presets', disabled: true }]),
    ];
    u.overlays.menu(items, x, y);
  });
}

function unitView(u: Ui, scope: Scope, unit: number): HTMLElement {
  const U = unit + 1;
  const beats = h('span', { class: 'mini-readout wide', title: 'Beat length' });
  const assign = h('div', { class: 'fx-assign' }, h('span', { class: 'row-label', text: 'TO' }),
    ...[1, 2, 3, 4].map((c) => ctlButton(u, scope, { id: `fx.${U}.assign.${c}`, label: String(c), title: `Apply FX ${U} to channel ${c}`, className: 'xs' })),
    ctlButton(u, scope, { id: `fx.${U}.assign.master`, label: 'MST', title: `Apply FX ${U} to master`, className: 'xs' }));
  const el = h('div', { class: 'fx-unit', data: { unit: String(unit) } },
    h('div', { class: 'fx-unit-head' },
      h('span', { class: 'fx-name', text: `FX ${U}` }),
      ctlButton(u, scope, { id: `fx.${U}.on`, label: 'ON', title: `FX ${U} on/off`, className: 'sm fx-on', lit: () => !!unitState(u, unit)?.enabled }),
      ctlButton(u, scope, { id: `fx.${U}.momentary`, label: 'HOLD', title: `FX ${U} momentary (hold)`, className: 'sm', lit: () => false }),
      h('span', { class: 'fx-beats' },
        ctlButton(u, scope, { id: `fx.${U}.beats_down`, label: '◂', title: 'Shorter beat', className: 'xs', lit: () => false }),
        beats,
        ctlButton(u, scope, { id: `fx.${U}.beats_up`, label: '▸', title: 'Longer beat', className: 'xs', lit: () => false })),
      assign,
      h('button', { class: 'nx-btn xs', text: 'Presets ▾', title: 'Save / load FX presets', on: { click: (e) => presetMenu(u, unit, e.clientX, e.clientY) } })),
    h('div', { class: 'fx-unit-body' },
      slotView(u, scope, unit, 0), slotView(u, scope, unit, 1), slotView(u, scope, unit, 2),
      h('div', { class: 'fx-drywet' }, knob(u, scope, { id: `fx.${U}.drywet`, label: 'DRY/WET', size: 'md', def: 0.5, format: (v) => `${Math.round(v * 100)}%`, read: () => unitState(u, unit)?.dryWet ?? null }))));
  scope.add(u.loop.add(() => {
    const s = unitState(u, unit);
    setText(beats, s ? formatBeats(s.beats) : '—');
    setClass(el, 'enabled', !!s?.enabled);
  }));
  return el;
}

export function fxPanel(u: Ui, scope: Scope): HTMLElement {
  return h('section', { class: 'fx-panel', aria: { label: 'Effects' } }, unitView(u, scope, 0), unitView(u, scope, 1));
}
