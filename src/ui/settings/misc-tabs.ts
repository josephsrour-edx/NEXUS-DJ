/** Interface, Library and Capabilities settings tabs. */
import type { Capabilities } from '../../app/context';
import type { KeyNotation, LayoutMode, UiSettings } from '../../core/types';
import { h, Scope } from '../core/dom';
import { DEFAULT_UI, type Ui } from '../core/ui';
import { row, section, select } from './settings';
import { LAYOUTS, PAIRS } from '../layout/workspace';
import { ZOOM_LEVELS } from '../waveform/wavemath';
import { formatKey } from '../util/format';
import { backupNow, exportLibrary, importLibrary, integrityCheck, relinkFromFolder, renderBackups } from '../library/maintenance';

export function interfaceTab(u: Ui, _scope: Scope): HTMLElement {
  const s = u.settings;
  const set = (p: Partial<UiSettings>) => u.setSettings(p);
  const colour = (value: string, on: (v: string) => void, title: string) => {
    const i = h('input', { class: 'nx-colour', attrs: { type: 'color', value, title } });
    i.addEventListener('input', () => on(i.value));
    return i;
  };
  const deckColours = [0, 1, 2, 3].map((d) => h('label', { class: 'inline' }, h('span', { text: `Deck ${d + 1}` }),
    colour(s.deckColors[d], (v) => { const c = [...u.settings.deckColors] as UiSettings['deckColors']; c[d] = v; set({ deckColors: c }); }, `Deck ${d + 1} colour`)));
  const sample = { tonic: 9, mode: 'minor' as const };
  return h('div', { class: 'st-tab-body' },
    section('Appearance',
      row('Interface', select([{ v: 'simple', label: 'Simple (two decks, essential controls)' }, { v: 'pro', label: 'Professional (all layouts and controls)' }], s.uiMode, (v) => set({ uiMode: v as UiSettings['uiMode'] }))),
      row('Theme', select([{ v: 'dark', label: 'Dark' }, { v: 'darker', label: 'Darker (club)' }, { v: 'high-contrast', label: 'High contrast' }], s.theme, (v) => set({ theme: v as UiSettings['theme'] }))),
      row('Accent colour', colour(s.accent, (v) => set({ accent: v }), 'Accent colour')),
      row('Deck colours', ...deckColours),
      row('Layout (Pro)', select(LAYOUTS.map((l) => ({ v: l.mode, label: l.title })), s.layout, (v) => set({ layout: v as LayoutMode }))),
      row('Decks in 2-deck view (Pro)', select(PAIRS.map((p) => ({ v: p.join(','), label: `Deck ${p[0] + 1} + Deck ${p[1] + 1}` })), s.twoDeckPair.join(','), (v) => set({ twoDeckPair: v.split(',').map(Number) as UiSettings['twoDeckPair'] }))),
      row('Panels', h('label', { class: 'inline' }, checkbox(s.showFxPanel, (v) => set({ showFxPanel: v })), h('span', { text: 'FX panel' })),
        h('label', { class: 'inline' }, checkbox(s.showSampler, (v) => set({ showSampler: v })), h('span', { text: 'Sampler (Pro)' })),
        h('button', { class: 'nx-btn', text: 'Reset panel sizes', on: { click: () => set({ panelSizes: {} }) } }))),
    section('Waveforms & notation',
      row('Waveform colours', select([{ v: 'rgb', label: 'RGB (low red · mid green · high blue)' }, { v: '3band', label: '3-band (layered)' }, { v: 'mono', label: 'Mono (deck colour)' }], s.waveformStyle, (v) => set({ waveformStyle: v as UiSettings['waveformStyle'] }))),
      row('Default zoom', select(ZOOM_LEVELS.map((z) => ({ v: z, label: `±${z} s` })), s.waveformZoom, (v) => set({ waveformZoom: Number(v) }))),
      row('Key notation', select((['camelot', 'openkey', 'musical'] as KeyNotation[]).map((n) => ({ v: n, label: `${n === 'camelot' ? 'Camelot' : n === 'openkey' ? 'Open Key' : 'Musical'} (A minor = ${formatKey(sample, n)})` })), s.keyNotation, (v) => set({ keyNotation: v as KeyNotation })))),
    section('Reset', h('button', { class: 'nx-btn danger', text: 'Restore default interface settings', on: { click: async () => {
      if (await u.overlays.confirm('Reset interface', 'Restore default layout, colours and panel sizes?', 'Reset', true)) set({ ...DEFAULT_UI });
    } } })));
}

function checkbox(v: boolean, on: (v: boolean) => void): HTMLInputElement {
  const c = h('input', { attrs: { type: 'checkbox', checked: v } });
  c.addEventListener('change', () => on(c.checked));
  return c;
}

export function libraryTab(u: Ui, _scope: Scope): HTMLElement {
  const backups = h('div', { class: 'list-dialog' });
  void renderBackups(u, backups);
  const storage = h('span', { class: 'muted' });
  if (navigator.storage?.estimate) {
    void navigator.storage.estimate().then((e) => { storage.textContent = `Browser storage used: ${((e.usage ?? 0) / 1e6).toFixed(1)} MB of ${((e.quota ?? 0) / 1e9).toFixed(1)} GB`; });
  }
  return h('div', { class: 'st-tab-body' },
    section('Maintenance',
      h('div', { class: 'btn-row' },
        h('button', { class: 'nx-btn', text: 'Integrity check', on: { click: () => void integrityCheck(u) } }),
        h('button', { class: 'nx-btn', text: 'Relink missing from folder…', on: { click: () => void relinkFromFolder(u) } }),
        h('button', { class: 'nx-btn', text: 'Export library (JSON)', on: { click: () => void exportLibrary(u) } }),
        h('button', { class: 'nx-btn', text: 'Import library…', on: { click: () => importLibrary(u) } }),
        h('button', { class: 'nx-btn', text: 'Request persistent storage', title: 'Ask the browser not to evict the library database', on: { click: async () => {
          const ok = await navigator.storage?.persist?.();
          u.toast(ok ? 'Storage is persistent' : 'The browser did not grant persistent storage', ok ? 'info' : 'warn');
        } } })),
      storage),
    section('Backups',
      h('div', { class: 'btn-row' }, h('button', { class: 'nx-btn primary', text: 'Back up now', on: { click: async () => { await backupNow(u); void renderBackups(u, backups); } } })),
      backups));
}

const CAP_TEXT: Record<keyof Capabilities, [string, string]> = {
  audioWorklet: ['AudioWorklet', 'Sample-accurate deck playback. Without it the engine cannot run.'],
  setSinkId: ['Output device selection', 'Choose the sound card. Without it audio goes to the system default output.'],
  sharedArrayBuffer: ['SharedArrayBuffer', 'Lock-free meters / state from the audio thread (requires cross-origin isolation).'],
  webMidi: ['Web MIDI', 'MIDI controllers. Not available in Safari / Firefox without add-ons.'],
  webMidiSysex: ['MIDI SysEx', 'Needed by some controllers for initialisation and displays.'],
  webHid: ['WebHID', 'HID controllers (jog displays, high-resolution platters). Chromium only.'],
  fileSystemAccess: ['File System Access', 'Reference music files in place and relink folders. Without it files are copied into browser storage.'],
  offscreenCanvas: ['OffscreenCanvas', 'Waveform tiles rendered off the visible canvas (falls back to hidden canvases).'],
  persistentStorage: ['Persistent storage', 'Protects the library database from browser storage eviction.'],
};

export function capabilitiesTab(u: Ui, _scope: Scope): HTMLElement {
  const c = u.app.capabilities;
  const rows = (Object.keys(CAP_TEXT) as (keyof Capabilities)[]).map((k) => h('div', { class: `cap-row ${c[k] ? 'ok' : 'bad'}` },
    h('span', { class: 'cap-mark', text: c[k] ? '✓' : '✗' }), h('b', { text: CAP_TEXT[k][0] }), h('span', { class: 'muted', text: CAP_TEXT[k][1] })));
  return h('div', { class: 'st-tab-body' },
    section('Browser capabilities', ...rows),
    section('Known browser limitations',
      h('ul', { class: 'limits' },
        h('li', { text: 'Output latency depends on the browser and OS audio stack; ASIO / CoreAudio exclusive modes are only available in the planned desktop build.' }),
        h('li', { text: 'Multichannel routing requires a device that exposes more than 2 output channels to the browser.' }),
        h('li', { text: 'Audio starts only after a click / key press (browser autoplay policy).' }),
        h('li', { text: 'Controller support depends on Web MIDI / WebHID; profiles marked "generic" or "community" are not verified on hardware.' }))));
}
