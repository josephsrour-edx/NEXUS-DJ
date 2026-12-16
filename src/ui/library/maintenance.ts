/** Library maintenance UI: backups/restore, export/import, integrity check, relink. */
import type { TrackId } from '../../core/types';
import { h, downloadBlob } from '../core/dom';
import type { Ui } from '../core/ui';
import { formatBytes } from '../util/format';

export async function backupNow(u: Ui): Promise<void> {
  const b = await u.guard('Backup', () => u.app.library.backup('manual'));
  if (b) u.toast(`Backup created (${formatBytes(b.bytes)})`, 'info');
}

/** Renders the backup list into `host` (used by the dialog and the settings tab). */
export async function renderBackups(u: Ui, host: HTMLElement): Promise<void> {
  host.replaceChildren(h('div', { class: 'muted', text: 'Loading backups…' }));
  const list = await u.guard('List backups', () => u.app.library.listBackups());
  host.replaceChildren();
  if (!list?.length) { host.append(h('div', { class: 'muted', text: 'No backups yet.' })); return; }
  for (const b of [...list].sort((a, c) => c.createdAt - a.createdAt)) {
    host.append(h('div', { class: 'list-row' },
      h('span', { text: `${new Date(b.createdAt).toLocaleString()} · ${b.reason} · ${formatBytes(b.bytes)}` }),
      h('button', { class: 'nx-btn danger', text: 'Restore', on: { click: async () => {
        if (!(await u.overlays.confirm('Restore backup', `Replace the current library database with the backup from ${new Date(b.createdAt).toLocaleString()}? Your audio files are not touched.`, 'Restore', true))) return;
        await u.guard('Restore', () => u.app.library.restoreBackup(b.id));
        u.toast('Library restored from backup', 'info');
      } } })));
  }
}

export async function exportLibrary(u: Ui): Promise<void> {
  const blob = await u.guard('Export library', () => u.app.library.exportLibrary());
  if (blob) downloadBlob(blob, `nexus-library-${new Date().toISOString().slice(0, 10)}.json`);
}

export function importLibrary(u: Ui): void {
  const input = h('input', { attrs: { type: 'file', accept: '.json,application/json' } });
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    if (!f) return;
    if (!(await u.overlays.confirm('Import library', `Merge/replace the library with "${f.name}"? A backup is recommended first.`, 'Import', true))) return;
    await u.guard('Import library', () => u.app.library.importLibrary(f));
    u.toast('Library imported', 'info');
  });
  input.click();
}

export async function integrityCheck(u: Ui): Promise<void> {
  const r = await u.guard('Integrity check', () => u.app.library.checkIntegrity());
  if (!r) return;
  const body = h('div', { class: 'list-dialog' },
    h('p', { text: r.ok ? 'No problems found.' : `${r.problems.length} problem(s) found, ${r.repaired} repaired.` }),
    ...r.problems.slice(0, 200).map((p) => h('div', { class: 'list-row mono', text: p })));
  u.overlays.modal('Library integrity', body, { buttons: [{ label: 'Close', primary: true, action: () => {} }] });
}

export async function relinkFromFolder(u: Ui): Promise<void> {
  if (!('showDirectoryPicker' in window)) { u.toast('Folder access is not available in this browser — relink tracks individually.', 'warn'); return; }
  let dir: FileSystemDirectoryHandle;
  try { dir = await window.showDirectoryPicker(); } catch { return; }
  const n = await u.guard('Relink', () => u.app.library.relinkFromDirectory(dir));
  if (n != null) u.toast(`Relinked ${n} track${n === 1 ? '' : 's'}`, n ? 'info' : 'warn');
}

export function relinkOne(u: Ui, id: TrackId): void {
  const pick = async () => {
    if ('showOpenFilePicker' in window) {
      try {
        const [hnd] = await window.showOpenFilePicker({ multiple: false });
        return hnd;
      } catch { return null; }
    }
    return new Promise<File | null>((res) => {
      const input = h('input', { attrs: { type: 'file', accept: 'audio/*' } });
      input.addEventListener('change', () => res(input.files?.[0] ?? null));
      input.click();
    });
  };
  void pick().then(async (f) => {
    if (!f) return;
    const t = await u.guard('Relink', () => u.app.library.relink(id, f));
    if (t) { u.tracks.put(t); u.toast(`Relinked "${t.title}"`, 'info'); }
  });
}

export function maintenanceDialog(u: Ui): void {
  const backups = h('div', { class: 'list-dialog' });
  const body = h('div', { class: 'maint' },
    h('div', { class: 'btn-row' },
      h('button', { class: 'nx-btn primary', text: 'Back up now', on: { click: async () => { await backupNow(u); void renderBackups(u, backups); } } }),
      h('button', { class: 'nx-btn', text: 'Export library (JSON)', on: { click: () => void exportLibrary(u) } }),
      h('button', { class: 'nx-btn', text: 'Import library…', on: { click: () => importLibrary(u) } }),
      h('button', { class: 'nx-btn', text: 'Integrity check', on: { click: () => void integrityCheck(u) } }),
      h('button', { class: 'nx-btn', text: 'Relink missing from folder…', on: { click: () => void relinkFromFolder(u) } })),
    h('h3', { text: 'Backups' }), backups);
  void renderBackups(u, backups);
  u.overlays.modal('Library maintenance', body, { wide: true, buttons: [{ label: 'Close', primary: true, action: () => {} }] });
}
