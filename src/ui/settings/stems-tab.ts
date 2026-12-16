/** Stems settings: when to separate, quality/speed, processor, cache. */
import { h, type Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { row, section, select } from './settings';

const GB = 1024 ** 3;

export function stemsTab(u: Ui, _scope: Scope): HTMLElement {
  const stems = u.app.stems;
  if (!stems) return h('div', { class: 'st-tab-body' }, h('p', { class: 'muted', text: 'Stem separation is not available in this build.' }));
  const s = stems.getSettings();
  const set = (p: Parameters<typeof stems.setSettings>[0]) => { void stems.setSettings(p); };

  const model = h('span', { class: 'muted', text: 'Checking…' });
  void stems.modelAvailable().then((ok) => {
    model.textContent = ok
      ? `Installed (Demucs v4 “htdemucs”, runs on this computer${stems.backend() ? ` · last run on ${stems.backend() === 'webgpu' ? 'GPU' : 'CPU'}` : ''})`
      : 'Not installed — run “npm run stems:model” once in the nexus-dj folder (needs internet once), then reload.';
    model.className = ok ? 'muted' : 'warn-text';
  });
  const usage = h('span', { class: 'muted' });
  const refresh = () => void stems.usage().then((x) => { usage.textContent = `${x.tracks} track${x.tracks === 1 ? '' : 's'} · ${(x.bytes / GB).toFixed(2)} GB`; }).catch(() => { usage.textContent = '—'; });
  refresh();
  const auto = h('input', { attrs: { type: 'checkbox', checked: s.autoOnLoad } });
  auto.addEventListener('change', () => set({ autoOnLoad: auto.checked }));
  const cores = navigator.hardwareConcurrency || 4;

  return h('div', { class: 'st-tab-body' },
    section('Stem separation',
      row('AI model', model),
      row('Separate on load', h('label', { class: 'inline' }, auto, h('span', { text: 'Split a track into stems automatically when it is loaded on a deck' }))),
      row('Quality', select([
        { v: 0.1, label: 'Fast (≈ 20 % quicker, rare seams)' },
        { v: 0.25, label: 'Standard (recommended)' },
        { v: 0.5, label: 'Best (≈ 50 % slower)' },
      ], s.overlap, (v) => set({ overlap: Number(v) }))),
      row('Processor', select([
        { v: 'auto', label: 'Automatic (graphics card when available)' },
        { v: 'gpu', label: 'Graphics card (WebGPU)' },
        { v: 'cpu', label: 'CPU only' },
      ], s.device, (v) => set({ device: v as typeof s.device }))),
      row('CPU threads', select(Array.from({ length: Math.max(1, Math.min(8, cores)) }, (_, i) => ({ v: i + 1, label: String(i + 1) })), s.threads, (v) => set({ threads: Number(v) }), 'Fewer threads keep the rest of the computer responsive while separating on the CPU')),
      h('p', { class: 'muted', text: 'Stems are computed once per track and cached. While a track separates, the deck plays normally; the stem buttons light up when they are ready. Changes to processor or threads apply after a reload.' })),
    section('Stem cache',
      row('Stored', usage),
      row('Size limit', select([2, 4, 8, 16, 32].map((g) => ({ v: g * GB, label: `${g} GB` })), s.cacheLimitBytes, (v) => set({ cacheLimitBytes: Number(v) }), 'Least recently used stems are removed beyond this size')),
      h('div', { class: 'btn-row' }, h('button', { class: 'nx-btn danger', text: 'Delete all cached stems', on: { click: async () => {
        if (await u.overlays.confirm('Delete stems', 'Delete every cached stem? They will be recomputed when needed.', 'Delete', true)) { await stems.clearCache(); refresh(); }
      } } }))));
}
