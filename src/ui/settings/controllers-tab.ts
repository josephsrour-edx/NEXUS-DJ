/** Controllers: devices + profile binding, MIDI/HID inspector, profile manager, mapping editor. */
import type { ControllerDeviceInfo, ControllerProfile, HidReport, MidiMessage } from '../../core/types';
import { h, setText, Scope, downloadBlob, clear, append } from '../core/dom';
import type { Ui } from '../core/ui';
import { section } from './settings';
import { mappingEditor } from './mapping-editor';

const hex = (d: Uint8Array) => [...d].map((b) => b.toString(16).padStart(2, '0')).join(' ');

/** Pure: one-line description of an inspector message. */
export function describeMessage(m: MidiMessage | HidReport): string {
  if ('type' in m) {
    const ch = m.channel >= 0 ? `ch ${m.channel + 1}` : '';
    const num = m.number >= 0 ? `#${m.number}` : '';
    return `${m.type.padEnd(9)} ${ch.padEnd(6)} ${num.padEnd(5)} val ${String(m.value).padStart(5)}${m.hiRes ? ' (14-bit)' : ''}  [${hex(m.data)}]`;
  }
  return `hid report ${m.reportId}  [${hex(m.data)}]`;
}

export function controllersTab(u: Ui, scope: Scope): HTMLElement {
  const cm = u.app.controllers;
  const caps = u.app.capabilities;
  const devHost = h('div', { class: 'dev-list' });
  const profSel = h('select', { class: 'nx-select', title: 'Profile to edit' });
  const profMeta = h('div', { class: 'prof-meta' });
  const editorHost = h('div', { class: 'map-host' });
  let editing: string | null = null;
  const editorScope = { s: scope.child() };

  const profiles = (): ControllerProfile[] => { try { return cm.listProfiles(); } catch { return []; } };

  const renderDevices = (list?: ControllerDeviceInfo[]) => {
    let devs = list;
    if (!devs) { try { devs = cm.listDevices(); } catch { devs = []; } }
    clear(devHost);
    if (!devs.length) {
      devHost.append(h('div', { class: 'muted', text: caps.webMidi || caps.webHid ? 'No controllers detected. Connect a device (MIDI devices appear automatically; HID devices must be added with the button below).' : 'This browser supports neither Web MIDI nor WebHID.' }));
      return;
    }
    const profs = profiles();
    for (const d of devs) {
      const sel = h('select', { class: 'nx-select', title: 'Mapping profile for this device' },
        h('option', { attrs: { value: '' }, text: '— no profile —' }),
        ...profs.filter((p) => p.transport === (d.transport.includes('hid') ? 'hid' : 'midi')).map((p) => h('option', { attrs: { value: p.id }, text: `${p.name} (${p.support})` })));
      sel.value = d.profileId ?? '';
      sel.addEventListener('change', () => { try { cm.bindProfile(d.id, sel.value || null); u.toast(`${d.name}: ${sel.value ? 'profile bound' : 'profile removed'}`, 'info'); } catch (e) { u.toast(String(e), 'error'); } });
      devHost.append(h('div', { class: 'dev-row' },
        h('span', { class: `dot ${d.connected ? 'on' : ''}`, title: d.connected ? 'connected' : 'disconnected' }),
        h('span', { class: 'dev-name', text: d.name }),
        h('span', { class: 'muted', text: `${d.manufacturer || '—'} · ${d.transport.toUpperCase()} · ${d.direction}${d.vendorId != null ? ` · ${d.vendorId.toString(16).padStart(4, '0')}:${(d.productId ?? 0).toString(16).padStart(4, '0')}` : ''}` }),
        sel));
    }
  };
  try { scope.add(cm.onDevicesChanged((d) => renderDevices(d))); } catch { /* not ready */ }
  renderDevices();

  // clock out
  const clockSel = h('select', { class: 'nx-select', title: 'Send MIDI clock (master tempo) to an output' });
  const fillClock = () => {
    let outs: ControllerDeviceInfo[] = [];
    try { outs = cm.listDevices().filter((d) => d.direction !== 'input' && d.transport.includes('midi')); } catch { /* */ }
    clockSel.replaceChildren(h('option', { attrs: { value: '' }, text: 'Off' }), ...outs.map((d) => h('option', { attrs: { value: d.id }, text: d.name })));
  };
  fillClock();
  clockSel.addEventListener('change', () => { try { cm.setClockOut(clockSel.value || null); } catch (e) { u.toast(String(e), 'error'); } });

  // ───── inspector ─────
  const log = h('pre', { class: 'insp-log', aria: { live: 'off' } });
  const filter = h('input', { class: 'nx-input', attrs: { type: 'search', placeholder: 'Filter (device, type, ch, number…)' } });
  const hideClock = h('input', { attrs: { type: 'checkbox', checked: true } });
  let paused = false;
  const pauseBtn = h('button', { class: 'nx-btn', text: 'Pause', on: { click: () => { paused = !paused; setText(pauseBtn, paused ? 'Resume' : 'Pause'); pauseBtn.classList.toggle('lit', paused); } } });
  const lines: string[] = [];
  let pending: string[] = [];
  try {
    scope.add(cm.onMessage((m) => {
      if (paused) return;
      if (hideClock.checked && 'type' in m && (m.type === 'clock')) return;
      const t = (m.time / 1000).toFixed(3).padStart(9);
      const line = `${t}  ${m.deviceName.slice(0, 22).padEnd(22)}  ${describeMessage(m)}`;
      const f = filter.value.trim().toLowerCase();
      if (f && !line.toLowerCase().includes(f)) return;
      pending.push(line);
    }));
  } catch { /* controllers not ready */ }
  scope.add(u.loop.add(() => {
    if (!pending.length) return;
    lines.push(...pending);
    pending = [];
    if (lines.length > 400) lines.splice(0, lines.length - 400);
    log.textContent = lines.join('\n');
    log.scrollTop = log.scrollHeight;
  }));

  // ───── profiles ─────
  const fillProfiles = () => {
    const ps = profiles();
    profSel.replaceChildren(...ps.map((p) => h('option', { attrs: { value: p.id }, text: `${p.name} · ${p.transport.toUpperCase()} · ${p.mappings.length} mappings` })));
    if (!ps.length) profSel.append(h('option', { attrs: { value: '' }, text: 'No profiles — create one' }));
    if (editing && ps.some((p) => p.id === editing)) profSel.value = editing;
    editing = profSel.value || null;
    showProfile();
  };
  const showProfile = () => {
    editorScope.s.dispose();
    editorScope.s = scope.child();
    const p = editing ? cm.getProfile(editing) : undefined;
    clear(profMeta);
    clear(editorHost);
    if (!p) return;
    append(profMeta, h('span', { text: `Support level: ${p.support}` }), h('span', { text: `Author: ${p.author || '—'}` }),
      h('span', { text: `Matches: ${p.match.namePatterns.join(', ') || '—'}${p.match.vendorId != null ? ` · VID ${p.match.vendorId.toString(16)}` : ''}` }),
      h('span', { text: `Layers: ${p.modifiers.map((m) => m.layer).join(', ') || 'base only'}` }),
      p.notes ? h('span', { class: 'muted', text: p.notes }) : null);
    editorHost.append(mappingEditor(u, editorScope.s, p, () => { fillProfiles(); renderDevices(); }));
  };
  profSel.addEventListener('change', () => { editing = profSel.value || null; showProfile(); });

  const newProfile = async () => {
    const name = await u.overlays.prompt('New controller profile', 'Name', 'My controller');
    if (!name?.trim()) return;
    const now = Date.now();
    const p: ControllerProfile = {
      id: `user-${now.toString(36)}`, name: name.trim(), version: 1, author: 'user', match: { namePatterns: [] }, transport: 'midi',
      modifiers: [], mappings: [], support: 'generic', createdAt: now, updatedAt: now,
    };
    await u.guard('Create profile', () => cm.saveProfile(p));
    editing = p.id;
    fillProfiles();
  };
  const dup = async () => {
    if (!editing) return;
    const src = cm.getProfile(editing);
    const name = await u.overlays.prompt('Duplicate profile', 'Name', `${src?.name ?? 'Profile'} (copy)`);
    if (!name?.trim()) return;
    const p = await u.guard('Duplicate', () => cm.duplicateProfile(editing!, name.trim()));
    if (p) { editing = p.id; fillProfiles(); }
  };
  const imp = () => {
    const input = h('input', { attrs: { type: 'file', accept: '.json,application/json' } });
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (!f) return;
      const p = await u.guard('Import profile', async () => cm.importProfile(await f.text()));
      if (p) { editing = p.id; fillProfiles(); u.toast(`Imported "${p.name}"`, 'info'); }
    });
    input.click();
  };
  const exp = () => {
    if (!editing) return;
    try {
      const json = cm.exportProfile(editing);
      const p = cm.getProfile(editing);
      downloadBlob(new Blob([json], { type: 'application/json' }), `${(p?.name ?? 'profile').replace(/[^\w.-]+/g, '_')}.nexus-profile.json`);
    } catch (e) { u.toast(`Export failed: ${e instanceof Error ? e.message : e}`, 'error'); }
  };
  const del = async () => {
    if (!editing) return;
    const p = cm.getProfile(editing);
    if (!(await u.overlays.confirm('Delete profile', `Delete "${p?.name}"? This cannot be undone (export it first to keep a copy).`, 'Delete', true))) return;
    await u.guard('Delete profile', () => cm.deleteProfile(editing!));
    editing = null;
    fillProfiles();
  };
  fillProfiles();

  return h('div', { class: 'st-tab-body' },
    section('Devices',
      h('div', { class: 'caps-line' },
        h('span', { class: caps.webMidi ? 'ok' : 'bad', text: `Web MIDI ${caps.webMidi ? '✓' : '✗'}` }),
        h('span', { class: caps.webMidiSysex ? 'ok' : 'bad', text: `SysEx ${caps.webMidiSysex ? '✓' : '✗'}` }),
        h('span', { class: caps.webHid ? 'ok' : 'bad', text: `WebHID ${caps.webHid ? '✓' : '✗'}` })),
      devHost,
      h('div', { class: 'btn-row' },
        h('button', { class: 'nx-btn', text: 'Add HID device…', title: 'Grant access to a HID controller (browser permission prompt)', attrs: { disabled: !caps.webHid }, on: { click: async () => {
          const d = await u.guard('HID', () => cm.requestHidDevice());
          if (d) { u.toast(`Added ${d.name}`, 'info'); renderDevices(); } else if (d === null) u.toast('No HID device selected', 'info');
        } } }),
        h('span', { class: 'st-label', text: 'MIDI clock out' }), clockSel)),
    section('Custom MIDI mapping',
      h('p', { class: 'st-hint', text: 'Pick or create a profile, then press MIDI Learn and move a knob, fader or button on your controller to assign it to any function. Profiles can be exported and imported as files.' }),
      h('div', { class: 'btn-row' }, profSel,
        h('button', { class: 'nx-btn', text: 'New', on: { click: () => void newProfile() } }),
        h('button', { class: 'nx-btn', text: 'Duplicate', on: { click: () => void dup() } }),
        h('button', { class: 'nx-btn', text: 'Import…', on: { click: imp } }),
        h('button', { class: 'nx-btn', text: 'Export', on: { click: exp } }),
        h('button', { class: 'nx-btn danger', text: 'Delete', on: { click: () => void del() } })),
      profMeta, editorHost),
    section('MIDI / HID inspector',
      h('div', { class: 'btn-row' }, filter, pauseBtn, h('label', { class: 'inline' }, hideClock, h('span', { text: 'Hide clock' })),
        h('button', { class: 'nx-btn', text: 'Clear', on: { click: () => { lines.length = 0; log.textContent = ''; } } })),
      log));
}
