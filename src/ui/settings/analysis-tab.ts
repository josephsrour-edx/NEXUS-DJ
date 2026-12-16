/** Analysis settings tab: BPM range, constant/dynamic grid, BPM rounding, key notation, re-analyse. */
import type { AnalysisSettings, BpmRounding, GridMode, KeyNotation } from '../../core/types';
import { h, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { formatKey } from '../util/format';
import { row, section, select } from './settings';

/** BPM range presets (Rekordbox-style). The default (70–180) relies on half/double-time detection. */
export const BPM_RANGES: { range: [number, number]; label: string }[] = [
  { range: [70, 180], label: '70 – 180 (default, most genres)' },
  { range: [58, 115], label: '58 – 115 (hip-hop, downtempo, reggaeton)' },
  { range: [68, 135], label: '68 – 135 (house, R&B, pop)' },
  { range: [78, 150], label: '78 – 150 (house, techno, trance)' },
  { range: [88, 175], label: '88 – 175 (techno, trance, drum & bass)' },
  { range: [98, 190], label: '98 – 190 (hardstyle, drum & bass, footwork)' },
];

const rangeKey = (r: [number, number]) => `${r[0]}-${r[1]}`;

export function analysisTab(u: Ui, _scope: Scope): HTMLElement {
  const app = u.app;
  const set = (p: Partial<AnalysisSettings>) => { app.setAnalysisSettings(p); u.toast('Saved. Applies to the next analysis — use “Re-analyse” to update existing tracks.', 'info'); };
  const s = app.getAnalysisSettings();

  const ranges = BPM_RANGES.some((r) => rangeKey(r.range) === rangeKey(s.bpmRange))
    ? BPM_RANGES
    : [...BPM_RANGES, { range: s.bpmRange, label: `${s.bpmRange[0]} – ${s.bpmRange[1]} (custom)` }];

  const auto = h('input', { attrs: { type: 'checkbox', checked: s.autoAnalyze } });
  auto.addEventListener('change', () => set({ autoAnalyze: auto.checked }));

  const sample = { tonic: 9, mode: 'minor' as const };
  const status = h('span', { class: 'muted' });
  const reanalyseAll = async () => {
    const ok = await u.overlays.confirm('Re-analyse library', 'Re-analyse every track with the current settings? Tracks whose beat grid you edited and locked keep their grid. Playback is not interrupted.', 'Re-analyse', false);
    if (!ok) return;
    const { tracks } = await app.library.queryTracks({});
    const ids = tracks.filter((t) => !t.missing).map((t) => t.id);
    app.analyze(ids, true);
    status.textContent = `Queued ${ids.length} track(s).`;
  };
  const reanalyseSel = () => {
    const ids = app.getBrowserSelection();
    if (!ids.length) { u.toast('Select tracks in the browser first', 'warn'); return; }
    app.analyze(ids, true);
    status.textContent = `Queued ${ids.length} selected track(s).`;
  };

  return h('div', { class: 'st-tab-body' },
    section('Tempo & beat grid',
      row('BPM range', select(ranges.map((r) => ({ v: rangeKey(r.range), label: r.label })), rangeKey(s.bpmRange), (v) => {
        const r = ranges.find((x) => rangeKey(x.range) === v);
        if (r) set({ bpmRange: [...r.range] as [number, number] });
      }, 'Tempo search range. Pick a narrower range if tracks come out at half or double tempo.')),
      row('Grid mode', select<GridMode>([
        { v: 'constant', label: 'Constant — one BPM for the whole track (recommended)' },
        { v: 'dynamic', label: 'Dynamic — follow tempo changes (live drums, old records)' },
      ], s.gridMode, (v) => set({ gridMode: v as GridMode }), 'Constant keeps one tempo and one straight grid from start to end.')),
      row('BPM display', select<BpmRounding>([
        { v: 'auto', label: 'Snap to whole BPM when within 0.03, else 0.01 (recommended)' },
        { v: 'exact', label: 'Always 0.01 precision' },
        { v: 'whole', label: 'Always whole numbers (can drift on 127.35-type tracks)' },
      ], s.bpmRounding, (v) => set({ bpmRounding: v as BpmRounding }))),
      row('On import', h('label', { class: 'inline' }, auto, h('span', { text: 'Analyse new tracks automatically' })))),
    section('Key',
      row('Key notation', select((['camelot', 'openkey', 'musical'] as KeyNotation[]).map((n) => ({ v: n, label: `${n === 'camelot' ? 'Camelot' : n === 'openkey' ? 'Open Key' : 'Musical'} (A minor = ${formatKey(sample, n)})` })), u.settings.keyNotation, (v) => u.setSettings({ keyNotation: v as KeyNotation })))),
    section('Re-analyse',
      h('p', { class: 'muted', text: 'Settings apply to tracks analysed from now on. Re-analyse to apply them to tracks already in the library. Edited (locked) beat grids are never overwritten.' }),
      h('div', { class: 'btn-row' },
        h('button', { class: 'nx-btn', text: 'Re-analyse selected', on: { click: reanalyseSel } }),
        h('button', { class: 'nx-btn primary', text: 'Re-analyse whole library…', on: { click: () => void reanalyseAll() } })),
      status));
}
