/** Mapping table + MIDI Learn wizard for one controller profile. */
import type { ControllerProfile, ControlDescriptor, EncoderMode, LearnCapture, MappingEntry, MappingTransform, MidiMatch, MidiMessage } from '../../core/types';
import { h, setText, Scope, clear } from '../core/dom';
import type { Ui } from '../core/ui';
import { controlPicker } from './control-picker';

/** Pure: MIDI message → match (note on/off → note, etc.). */
export function matchFromMessage(m: MidiMessage): MidiMatch | null {
  switch (m.type) {
    case 'noteon': case 'noteoff': return { type: 'note', channel: m.channel, number: m.number };
    case 'cc': return m.hiRes ? { type: 'cc14', channel: m.channel, number: m.number, lsbNumber: m.number + 32 } : { type: 'cc', channel: m.channel, number: m.number };
    case 'pitchbend': return { type: 'pitchbend', channel: m.channel, number: -1 };
    case 'program': return { type: 'program', channel: m.channel, number: m.number };
    default: return null;
  }
}

/** Pure: human description of a mapping source. */
export function describeSource(e: Pick<MappingEntry, 'midi' | 'hid'>): string {
  if (e.midi) {
    const ch = e.midi.channel < 0 ? 'any ch' : `ch ${e.midi.channel + 1}`;
    const t = { note: 'Note', cc: 'CC', cc14: 'CC14', pitchbend: 'Pitch bend', program: 'Program' }[e.midi.type];
    return `${t} ${ch}${e.midi.number >= 0 ? ` #${e.midi.number}` : ''}`;
  }
  if (e.hid) return `HID ${e.hid.field}`;
  return '—';
}

function describeTransform(t?: MappingTransform): string {
  if (!t) return '';
  const o: string[] = [];
  if (t.invert) o.push('invert');
  if (t.sensitivity != null && t.sensitivity !== 1) o.push(`sens ×${t.sensitivity}`);
  if (t.encoder) o.push(t.encoder);
  if (t.ticksPerRev) o.push(`${t.ticksPerRev} ticks/rev`);
  if (t.buttonMode) o.push(t.buttonMode);
  if (t.softTakeover) o.push('soft takeover');
  return o.join(' · ');
}

const ENCODERS: EncoderMode[] = ['twos-complement', 'sign-bit', 'offset-64', 'binary-offset', 'inc-dec-notes'];

export function mappingEditor(u: Ui, scope: Scope, profile: ControllerProfile, onSaved: () => void): HTMLElement {
  const cm = u.app.controllers;
  const table = h('div', { class: 'map-table' });
  const filter = h('input', { class: 'nx-input', attrs: { type: 'search', placeholder: 'Filter mappings…' } });
  const wizardHost = h('div', { class: 'learn-host' });
  const controls = new Map(u.app.controls.list().map((d) => [d.id, d]));

  const save = async (p: ControllerProfile) => {
    p.updatedAt = Date.now();
    await u.guard('Save profile', () => cm.saveProfile(p));
    const conf = cm.findConflicts(p.id);
    if (conf.length) u.toast(`${conf.length} mapping conflict(s): ${conf[0].reason}`, 'warn');
    onSaved();
  };

  const render = () => {
    clear(table);
    let conflicts: { entryIds: string[]; reason: string }[] = [];
    try { conflicts = cm.findConflicts(profile.id); } catch { /* */ }
    const conflictOf = new Map<string, string>();
    for (const c of conflicts) for (const id of c.entryIds) conflictOf.set(id, c.reason);
    table.append(h('div', { class: 'map-row head' }, ...['Source', 'Layer', 'Function', 'Options', ''].map((t) => h('span', { text: t }))));
    const f = filter.value.trim().toLowerCase();
    const list = profile.mappings.filter((m) => !f || `${describeSource(m)} ${m.control} ${m.layer} ${m.comment ?? ''}`.toLowerCase().includes(f));
    if (!list.length) table.append(h('div', { class: 'muted pad', text: profile.mappings.length ? 'No mappings match the filter.' : 'No mappings yet — click "MIDI Learn" and move a control on your device.' }));
    for (const m of list.slice(0, 1000)) {
      const d = controls.get(m.control);
      const warn = conflictOf.get(m.id);
      table.append(h('div', { class: `map-row${warn ? ' conflict' : ''}${d ? '' : ' unknown'}`, title: warn ? `Conflict: ${warn}` : d ? '' : 'Function not registered in this build' },
        h('span', { class: 'mono', text: describeSource(m) }),
        h('span', { text: m.layer || 'base' }),
        h('span', { text: d ? `${d.label} (${m.control})` : m.control }),
        h('span', { class: 'muted', text: `${describeTransform(m.transform)}${m.feedback ? ' · LED' : ''}${warn ? ' ⚠ ' + warn : ''}` }),
        h('span', { class: 'row-actions' },
          h('button', { class: 'nx-btn xs', text: 'Edit', on: { click: () => wizard(m) } }),
          h('button', { class: 'nx-btn xs', text: 'Test', title: 'Send this function a press/release (or centre value) now', on: { click: () => test(m.control) } }),
          h('button', { class: 'nx-btn xs danger', text: '✕', title: 'Delete mapping', on: { click: async () => { profile.mappings = profile.mappings.filter((x) => x.id !== m.id); await save(profile); render(); } } }))));
    }
  };

  const test = (control: string) => {
    const d = controls.get(control) ?? u.app.controls.get(control)?.descriptor;
    if (!d) { u.toast(`"${control}" is not registered`, 'warn'); return; }
    const ok = d.kind === 'absolute' ? u.dispatch(control, d.bipolar ? 0.5 : (u.ctlValue(control) ?? 0.5))
      : d.kind === 'relative' || d.kind === 'jog' ? u.dispatch(control, 1)
      : u.dispatch(control, 1);
    if (d.kind === 'momentary' || d.kind === 'trigger' || d.kind === 'toggle') setTimeout(() => u.dispatch(control, 0), 150);
    u.toast(ok ? `Tested ${d.label}` : `Test failed for ${control}`, ok ? 'info' : 'warn');
  };

  /** Learn / edit wizard. Existing entry → edit; otherwise learn a new one. */
  const wizard = (existing?: MappingEntry) => {
    clear(wizardHost);
    const ws = scope.child();
    let midi: MidiMatch | undefined = existing?.midi;
    let hid: { field: string } | undefined = existing?.hid;
    let control: ControlDescriptor | null = existing ? controls.get(existing.control) ?? null : null;
    const capInfo = h('div', { class: 'learn-cap' });
    const showCap = () => setText(capInfo, midi || hid ? `Captured: ${describeSource({ midi, hid })}` : 'Waiting for input — move a knob, fader or press a button on your controller…');
    let stopLearn: (() => void) | null = null;
    const startLearn = () => {
      stopLearn?.();
      try {
        stopLearn = cm.startLearn((cap: LearnCapture) => {
          if (cap.message) {
            const mm = cap.suggestion.midi ?? matchFromMessage(cap.message);
            if (mm) { midi = mm; hid = undefined; }
            setText(capInfo, `Captured: ${describeSource({ midi })} · type ${cap.message.type} · value ${cap.message.value} · from ${cap.message.deviceName}`);
          } else if (cap.hidField) {
            hid = { field: cap.hidField.field };
            midi = undefined;
            setText(capInfo, `Captured: HID ${cap.hidField.field} = ${cap.hidField.value}`);
          }
          if (cap.suggestion.transform) Object.assign(tr, cap.suggestion.transform);
          syncOpts();
        });
      } catch (e) { setText(capInfo, `Learn unavailable: ${e instanceof Error ? e.message : e}`); }
    };
    ws.add(() => stopLearn?.());
    const tr: MappingTransform = { ...(existing?.transform ?? {}) };
    const picker = controlPicker(u, existing?.control ?? null, (d) => { control = d; syncOpts(); });
    const chk = (label: string, key: 'invert' | 'softTakeover') => {
      const c = h('input', { attrs: { type: 'checkbox' } });
      c.addEventListener('change', () => { tr[key] = c.checked || undefined; });
      return { el: h('label', { class: 'inline' }, c, h('span', { text: label })), c };
    };
    const inv = chk('Invert', 'invert');
    const soft = chk('Soft takeover', 'softTakeover');
    const sens = h('input', { class: 'nx-input num', attrs: { type: 'number', step: 0.1, min: 0.05, max: 20 } });
    sens.addEventListener('change', () => { tr.sensitivity = Number(sens.value) || undefined; });
    const enc = h('select', { class: 'nx-select' }, h('option', { attrs: { value: '' }, text: 'absolute (not an encoder)' }), ...ENCODERS.map((e) => h('option', { attrs: { value: e }, text: e })));
    enc.addEventListener('change', () => { tr.encoder = (enc.value || undefined) as EncoderMode | undefined; });
    const ticks = h('input', { class: 'nx-input num', attrs: { type: 'number', step: 1, min: 1, placeholder: 'e.g. 2048' } });
    ticks.addEventListener('change', () => { tr.ticksPerRev = Number(ticks.value) || undefined; });
    const btnMode = h('select', { class: 'nx-select' }, ...['', 'momentary', 'toggle', 'trigger'].map((v) => h('option', { attrs: { value: v }, text: v || 'default' })));
    btnMode.addEventListener('change', () => { tr.buttonMode = (btnMode.value || undefined) as MappingTransform['buttonMode']; });
    const layer = h('select', { class: 'nx-select' }, h('option', { attrs: { value: '' }, text: 'base' }), ...profile.modifiers.map((m) => h('option', { attrs: { value: m.layer }, text: m.layer })));
    layer.value = existing?.layer ?? '';
    const led = h('input', { attrs: { type: 'checkbox', checked: !!existing?.feedback } });
    const comment = h('input', { class: 'nx-input', attrs: { type: 'text', placeholder: 'Comment (optional)', value: existing?.comment ?? '' } });
    const syncOpts = () => {
      inv.c.checked = !!tr.invert; soft.c.checked = !!tr.softTakeover;
      sens.value = tr.sensitivity != null ? String(tr.sensitivity) : '';
      enc.value = tr.encoder ?? ''; ticks.value = tr.ticksPerRev ? String(tr.ticksPerRev) : ''; btnMode.value = tr.buttonMode ?? '';
      const k = control?.kind;
      const show = (el: HTMLElement, on: boolean) => { (el.closest('.opt') as HTMLElement | null)?.style.setProperty('display', on ? '' : 'none'); };
      show(inv.el, k === 'absolute' || k == null); show(soft.el, k === 'absolute' || k == null);
      show(sens, k === 'relative' || k === 'jog' || k == null); show(enc, k === 'relative' || k === 'jog' || k == null);
      show(ticks, k === 'jog' || k == null); show(btnMode, k === 'trigger' || k === 'momentary' || k === 'toggle' || k == null);
      show(led, !!control?.feedback || k == null);
    };
    const opt = (label: string, el: HTMLElement) => h('div', { class: 'opt' }, h('span', { text: label }), el);
    const panel = h('div', { class: 'learn' },
      h('div', { class: 'learn-step' }, h('b', { text: '1 · Source' }), capInfo,
        h('div', { class: 'btn-row' }, h('button', { class: 'nx-btn', text: existing ? 'Re-learn source' : 'Listening… (restart)', on: { click: startLearn } }))),
      h('div', { class: 'learn-step' }, h('b', { text: '2 · Function' }), picker.el),
      h('div', { class: 'learn-step' }, h('b', { text: '3 · Options' }),
        h('div', { class: 'opts' }, opt('Layer', layer), opt('', inv.el), opt('', soft.el), opt('Sensitivity', sens), opt('Encoder', enc), opt('Ticks / rev', ticks), opt('Button mode', btnMode),
          opt('LED feedback', led), opt('Comment', comment))),
      h('div', { class: 'btn-row' },
        h('button', { class: 'nx-btn', text: 'Test function', on: { click: () => { if (control) test(control.id); else u.toast('Choose a function first', 'warn'); } } }),
        h('span', { class: 'wf-spacer' }),
        h('button', { class: 'nx-btn', text: 'Cancel', on: { click: () => { ws.dispose(); clear(wizardHost); } } }),
        h('button', { class: 'nx-btn primary', text: 'Save mapping', on: { click: async () => {
          if (!midi && !hid) { u.toast('No source captured yet — move a control on the device', 'warn'); return; }
          if (!control) { u.toast('Choose a function', 'warn'); return; }
          const clean = Object.fromEntries(Object.entries(tr).filter(([, v]) => v !== undefined)) as MappingTransform;
          const entry: MappingEntry = {
            id: existing?.id ?? `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            midi, hid, layer: layer.value, control: control.id,
            transform: Object.keys(clean).length ? clean : undefined,
            feedback: led.checked && midi ? { midi, onValue: 127, offValue: 0, kind: control.kind === 'absolute' ? 'value' : 'led' } : undefined,
            comment: comment.value.trim() || undefined,
          };
          const dupSrc = profile.mappings.find((x) => x.id !== entry.id && x.layer === entry.layer && describeSource(x) === describeSource(entry));
          if (dupSrc && !(await u.overlays.confirm('Mapping conflict', `${describeSource(entry)} (layer ${entry.layer || 'base'}) is already mapped to ${dupSrc.control}. Keep both (both functions will fire)?`, 'Keep both'))) return;
          profile.mappings = existing ? profile.mappings.map((x) => (x.id === entry.id ? entry : x)) : [...profile.mappings, entry];
          await save(profile);
          ws.dispose();
          clear(wizardHost);
          render();
          u.toast(`Mapped ${describeSource(entry)} → ${control.label}`, 'info');
        } } })));
    wizardHost.append(panel);
    showCap();
    syncOpts();
    if (!existing) startLearn();
  };

  filter.addEventListener('input', render);
  render();
  return h('div', { class: 'map-editor' },
    h('div', { class: 'btn-row' }, h('button', { class: 'nx-btn primary', text: 'MIDI Learn', title: 'Add a mapping by moving a control on your device', on: { click: () => wizard() } }), filter),
    wizardHost, table);
}
