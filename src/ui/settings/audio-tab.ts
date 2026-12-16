/** Audio settings: device, sample rate, latency, output-pair routing, live engine stats. */
import type { AudioDeviceInfo, AudioOutputRouting, AudioSettings } from '../../core/types';
import { h, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { row, section, select } from './settings';

export function audioTab(u: Ui, scope: Scope): HTMLElement {
  const eng = u.app.engine;
  const host = h('div', { class: 'st-tab-body' });
  const stats = h('div', { class: 'stats-grid' });
  const statCells: Record<string, HTMLElement> = {};
  for (const [k, label] of [['state', 'Engine state'], ['backend', 'Backend'], ['sr', 'Sample rate'], ['base', 'Base latency'], ['out', 'Output latency'], ['total', 'Total output latency'], ['ch', 'Device channels'], ['drop', 'Dropouts'], ['load', 'DSP load']] as const) {
    statCells[k] = h('span', { class: 'stat-v' });
    stats.append(h('span', { class: 'stat-k', text: label }), statCells[k]);
  }
  const apply = async (patch: Partial<AudioSettings>) => {
    await u.guard('Audio settings', () => eng.applySettings(patch));
    void build();
  };
  const routing = (p: Partial<AudioOutputRouting>) => apply({ routing: { ...eng.getSettings().routing, ...p } });

  const build = async () => {
    let devices: AudioDeviceInfo[] = [];
    try { devices = await eng.listDevices(); } catch (e) { u.toast(`Device list failed: ${e instanceof Error ? e.message : e}`, 'warn'); }
    if (scope.isDisposed) return;
    const s = eng.getSettings();
    let maxCh = 2;
    try { maxCh = Math.max(2, eng.getStats().maxChannels || 2); } catch { /* ignore */ }
    const pairs = Array.from({ length: Math.max(1, Math.floor(maxCh / 2)) }, (_, i) => ({ v: i, label: `Outputs ${i * 2 + 1}/${i * 2 + 2}` }));
    const pairOrNone = [{ v: -1, label: 'Off / not routed' }, ...pairs];
    const outs = devices.filter((d) => d.kind === 'output');
    const ins = devices.filter((d) => d.kind === 'input');
    const devOpts = [{ v: '', label: 'System default' }, ...outs.map((d) => ({ v: d.id, label: `${d.label || 'Output ' + d.id.slice(0, 6)}${d.maxChannels ? ` (${d.maxChannels} ch)` : ''}` }))];
    const lat = typeof s.latencyHint === 'number' ? 'custom' : s.latencyHint;
    const latMs = h('input', { class: 'nx-input num', attrs: { type: 'number', min: 1, max: 200, step: 1, value: typeof s.latencyHint === 'number' ? Math.round(s.latencyHint * 1000) : 10 } });
    latMs.style.display = lat === 'custom' ? '' : 'none';
    latMs.addEventListener('change', () => void apply({ latencyHint: Math.max(0.001, Number(latMs.value) / 1000) }));
    const direct = (s.routing.deckDirectPairs ?? [null, null, null, null]);
    host.replaceChildren(
      section('Output device',
        row('Main output', select(devOpts, s.routing.deviceId, (v) => void routing({ deviceId: v }), 'Audio output device'),
          u.app.capabilities.setSinkId ? null : h('small', { class: 'warn-text', text: 'This browser cannot select output devices (no setSinkId) — the system default is used.' })),
        row('Sample rate', select([{ v: 'auto', label: 'Device default' }, ...[44100, 48000, 88200, 96000].map((r) => ({ v: String(r), label: `${r} Hz` }))], s.sampleRate == null ? 'auto' : String(s.sampleRate), (v) => void apply({ sampleRate: v === 'auto' ? null : Number(v) }))),
        row('Latency', select([{ v: 'interactive', label: 'Lowest (interactive)' }, { v: 'balanced', label: 'Balanced' }, { v: 'playback', label: 'Safe (playback)' }, { v: 'custom', label: 'Custom (ms)…' }], lat, (v) => {
          if (v === 'custom') { latMs.style.display = ''; latMs.focus(); } else void apply({ latencyHint: v as AudioSettings['latencyHint'] });
        }), latMs),
        row('Input (mic / line)', select([{ v: '', label: 'None' }, ...ins.map((d) => ({ v: d.id, label: d.label || d.id }))], s.inputDeviceId ?? '', (v) => void apply({ inputDeviceId: v || null })))),
      section('Output routing',
        h('p', { class: 'muted', text: `The current device reports ${maxCh} output channels. Multichannel interfaces expose extra stereo pairs for booth / headphones / direct outs.` }),
        row('Master', select(pairs, s.routing.masterPair, (v) => void routing({ masterPair: Number(v) }))),
        row('Booth', select(pairOrNone, s.routing.boothPair ?? -1, (v) => void routing({ boothPair: Number(v) < 0 ? null : Number(v) }))),
        row('Headphones', select(pairOrNone, s.routing.phonesPair ?? -1, (v) => void routing({ phonesPair: Number(v) < 0 ? null : Number(v) }))),
        row('Headphones device (fallback)', select([{ v: '', label: 'None (same device)' }, ...outs.map((d) => ({ v: d.id, label: d.label || d.id }))], s.routing.phonesDeviceId ?? '', (v) => void routing({ phonesDeviceId: v || null })),
          h('small', { class: 'muted', text: 'Second device for cueing when the main device is stereo-only (adds latency).' })),
        row('Direct outs (external mixer)', ...[0, 1, 2, 3].map((d) => h('label', { class: 'inline' }, h('span', { text: `Deck ${d + 1}` }),
          select(pairOrNone.map((p) => (p.v === -1 ? { v: -1, label: 'Internal mixer' } : p)), direct[d] ?? -1, (v) => {
            const next = [...direct];
            next[d] = Number(v) < 0 ? null : Number(v);
            void routing({ deckDirectPairs: next.every((x) => x == null) ? null : next });
          }))))),
      section('Engine statistics', stats,
        h('div', { class: 'btn-row' },
          h('button', { class: 'nx-btn', text: 'Refresh devices', on: { click: () => void build() } }),
          h('button', { class: 'nx-btn', text: 'Resume audio', title: 'Resume the AudioContext (needed after the browser suspends it)', on: { click: () => void u.guard('Resume', () => eng.resume()) } }))));
  };
  void build();
  try { scope.add(eng.on('device-change', () => void build())); } catch { /* optional */ }
  scope.add(u.loop.add((_n, _d, f) => {
    if (f % 15) return;
    try {
      const st = eng.getStats();
      setText(statCells.state, st.state);
      setText(statCells.backend, st.backend);
      setText(statCells.sr, `${st.sampleRate} Hz`);
      setText(statCells.base, `${(st.baseLatency * 1000).toFixed(1)} ms`);
      setText(statCells.out, `${(st.outputLatency * 1000).toFixed(1)} ms`);
      setText(statCells.total, `${((st.baseLatency + st.outputLatency) * 1000).toFixed(1)} ms`);
      setText(statCells.ch, String(st.maxChannels));
      setText(statCells.drop, String(st.dropouts));
      setText(statCells.load, `${Math.round(st.dspLoad * 100)}%`);
    } catch { /* engine not ready */ }
  }));
  return host;
}
