/**
 * File System Access helpers: directory walking, drag & drop collection and
 * the permission query/request flow (handles lose permission across restarts).
 */
import { isSupportedFile } from './meta/index';

export type AccessState = 'granted' | 'prompt' | 'denied' | 'unsupported';

/** Anything with the FS Access permission methods (FileSystemHandle in Chromium). */
interface PermissionCapable {
  queryPermission?: (d?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (d?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

export function hasFileSystemAccess(): boolean {
  return typeof globalThis !== 'undefined' && typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

/**
 * Query (and optionally request — needs a user gesture) read permission on a handle.
 * Handles without the permission API (e.g. Safari/OPFS) are treated as granted.
 */
export async function ensurePermission(handle: unknown, request = false): Promise<AccessState> {
  const h = handle as PermissionCapable;
  if (!h || typeof h.queryPermission !== 'function') return 'granted';
  let s: PermissionState;
  try { s = await h.queryPermission({ mode: 'read' }); } catch { return 'unsupported'; }
  if (s === 'prompt' && request && typeof h.requestPermission === 'function') {
    // Throws (SecurityError) when not called from a user gesture: stay 'prompt'.
    try { s = await h.requestPermission({ mode: 'read' }); } catch { /* keep 'prompt' */ }
  }
  return s;
}

export interface FoundFile {
  handle: FileSystemFileHandle;
  /** Path relative to the scanned root, using '/' */
  path: string;
}

/** Recursively list supported audio files below `dir`. */
export async function listAudioFiles(dir: FileSystemDirectoryHandle, prefix = '', out: FoundFile[] = [], depth = 0): Promise<FoundFile[]> {
  if (depth > 32) return out;
  const it = (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values();
  const entries: FileSystemHandle[] = [];
  for await (const h of it) entries.push(h);
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const h of entries) {
    const path = prefix ? `${prefix}/${h.name}` : h.name;
    if (h.kind === 'directory') {
      if (h.name.startsWith('.')) continue; // hidden / system folders
      await listAudioFiles(h as FileSystemDirectoryHandle, path, out, depth + 1);
    } else if (isSupportedFile(h.name) && !h.name.startsWith('._')) {
      out.push({ handle: h as FileSystemFileHandle, path });
    }
  }
  return out;
}

export type DroppedItem =
  | { kind: 'fileHandle'; handle: FileSystemFileHandle }
  | { kind: 'directoryHandle'; handle: FileSystemDirectoryHandle }
  | { kind: 'file'; file: File; path: string };

function entryFile(e: FileSystemFileEntry): Promise<File> {
  return new Promise((res, rej) => e.file(res, rej));
}

async function readEntryDir(dir: FileSystemDirectoryEntry, out: DroppedItem[], prefix: string, depth = 0): Promise<void> {
  if (depth > 32) return;
  const reader = dir.createReader();
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const e of batch) {
      const path = `${prefix}/${e.name}`;
      if (e.isDirectory) await readEntryDir(e as FileSystemDirectoryEntry, out, path, depth + 1);
      else if (isSupportedFile(e.name)) out.push({ kind: 'file', file: await entryFile(e as FileSystemFileEntry), path });
    }
  }
}

/**
 * Collect dropped items. MUST be called synchronously inside the `drop` event
 * handler: DataTransfer items are only readable during the event, so every
 * item is converted to a promise before the first await.
 * Chromium: FileSystemHandles (persistable, relinkable). Firefox/Safari: Files
 * (via webkitGetAsEntry for folders) which the library stores as blob copies.
 */
export function collectDataTransfer(dt: DataTransfer): Promise<DroppedItem[]> {
  const pending: Promise<DroppedItem[]>[] = [];
  const items = Array.from(dt.items ?? []).filter((i) => i.kind === 'file');
  for (const item of items) {
    const anyItem = item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };
    if (typeof anyItem.getAsFileSystemHandle === 'function') {
      const p = anyItem.getAsFileSystemHandle();
      const fallback = item.getAsFile();
      pending.push(p.then((h): DroppedItem[] => {
        if (h?.kind === 'directory') return [{ kind: 'directoryHandle', handle: h as FileSystemDirectoryHandle }];
        if (h?.kind === 'file') return isSupportedFile(h.name) ? [{ kind: 'fileHandle', handle: h as FileSystemFileHandle }] : [];
        return fallback && isSupportedFile(fallback.name) ? [{ kind: 'file', file: fallback, path: fallback.name }] : [];
      }).catch(() => (fallback && isSupportedFile(fallback.name) ? [{ kind: 'file' as const, file: fallback, path: fallback.name }] : [])));
      continue;
    }
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (entry?.isDirectory) {
      const out: DroppedItem[] = [];
      pending.push(readEntryDir(entry as FileSystemDirectoryEntry, out, entry.name).then(() => out));
      continue;
    }
    const f = item.getAsFile();
    if (f && isSupportedFile(f.name)) pending.push(Promise.resolve([{ kind: 'file', file: f, path: f.name }]));
  }
  if (!items.length && dt.files?.length) {
    for (const f of Array.from(dt.files)) if (isSupportedFile(f.name)) pending.push(Promise.resolve([{ kind: 'file', file: f, path: f.name }]));
  }
  return Promise.all(pending).then((l) => l.flat());
}
