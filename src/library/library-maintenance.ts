/** Library operations that span many records: history cache, missing files, relink, backups, export/import. */
import type { HistoryEntry, TrackId, TrackRecord } from '../core/types';
import { ensurePermission, listAudioFiles, type AccessState } from './files';
import { fingerprintBlob } from './fingerprint';
import { makeSource } from './importer';
import type { Library, SessionInfo } from './library';
import { checkIntegrity, createBackup, createSnapshot, decodeSnapshot, listBackupMeta, restoreSnapshot } from './maintenance';
import type { BackupRecord, HandleRecord } from './records';
import { toJson } from './serialize';

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

export class Maintenance {
  private history: HistoryEntry[] = []; // ascending playedAt
  readonly sessionTrackIds = new Map<string, TrackId[]>();

  constructor(private lib: Library) {}

  // ───────────── history ─────────────
  async loadHistory(): Promise<void> {
    this.history = (await this.lib.db.getAll<HistoryEntry>('history')).filter((h) => h && Number.isFinite(h.playedAt));
    this.history.sort((a, b) => a.playedAt - b.playedAt);
    this.sessionTrackIds.clear();
    for (const h of this.history) this.pushSession(h);
  }

  private pushSession(h: HistoryEntry): void {
    let l = this.sessionTrackIds.get(h.sessionId);
    if (!l) this.sessionTrackIds.set(h.sessionId, (l = []));
    l.push(h.trackId);
  }

  noteSessionPlay(h: HistoryEntry): void {
    this.history.push(h);
    this.pushSession(h);
  }

  historyNewestFirst(limit: number): HistoryEntry[] {
    const out: HistoryEntry[] = [];
    for (let i = this.history.length - 1; i >= 0 && out.length < limit; i--) out.push({ ...this.history[i] });
    return out;
  }

  sessions(): SessionInfo[] {
    const m = new Map<string, SessionInfo>();
    for (const h of this.history) {
      const s = m.get(h.sessionId);
      if (!s) m.set(h.sessionId, { sessionId: h.sessionId, startedAt: h.playedAt, endedAt: h.playedAt, plays: 1 });
      else { s.endedAt = h.playedAt; s.plays++; }
    }
    return [...m.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  findDuplicates(): TrackId[][] {
    const out: TrackId[][] = [];
    for (const ids of this.lib.index.byFingerprint.values()) if (ids.size > 1) out.push([...ids]);
    return out;
  }

  // ───────────── availability / permissions ─────────────
  async checkAvailability(): Promise<{ missing: TrackId[]; needsPermission: TrackId[] }> {
    const db = this.lib.db;
    const blobKeys = new Set((await db.getAllKeys('blobs')).map(String));
    const missing: TrackId[] = [];
    const ok: TrackId[] = [];
    const needsPermission: TrackId[] = [];
    await pool(this.lib.index.all(), 16, async (t) => {
      const s = t.source;
      if (s.kind === 'blob') { (blobKeys.has(s.blobId) ? ok : missing).push(t.id); return; }
      if (s.kind !== 'handle') { missing.push(t.id); return; }
      const h = await this.lib.getHandle(s.handleId);
      if (!h) { missing.push(t.id); return; }
      const state = await ensurePermission(h, false);
      if (state !== 'granted') { needsPermission.push(t.id); return; }
      try { await (h as FileSystemFileHandle).getFile(); ok.push(t.id); }
      catch (e) {
        const name = (e as DOMException)?.name;
        if (name === 'NotAllowedError' || name === 'SecurityError') needsPermission.push(t.id);
        else missing.push(t.id);
      }
    });
    await this.lib.setMissing(missing, true);
    await this.lib.setMissing(ok, false);
    return { missing, needsPermission };
  }

  async pendingPermissions(): Promise<{ handleId: string; name: string; kind: 'file' | 'directory'; state: AccessState; tracks: number }[]> {
    const handles = await this.lib.db.getAll<HandleRecord>('fileHandles');
    const byId = new Map(handles.map((h) => [h.id, h]));
    const counts = new Map<string, number>();
    for (const t of this.lib.index.all()) {
      if (t.source.kind !== 'handle') continue;
      const h = byId.get(t.source.handleId);
      if (!h) continue;
      const key = h.rootId && byId.has(h.rootId) ? h.rootId : h.id;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const out: { handleId: string; name: string; kind: 'file' | 'directory'; state: AccessState; tracks: number }[] = [];
    for (const [id, n] of counts) {
      const h = byId.get(id)!;
      const state = await ensurePermission(this.lib.handleCache.get(id) ?? h.handle, false);
      if (state !== 'granted') out.push({ handleId: id, name: h.name, kind: h.kind, state, tracks: n });
    }
    return out;
  }

  async requestPermissions(handleIds?: string[]): Promise<{ granted: number; denied: number }> {
    const ids = handleIds ?? (await this.pendingPermissions()).map((p) => p.handleId);
    let granted = 0, denied = 0;
    for (const id of ids) {
      const h = await this.lib.getHandle(id);
      if (!h) { denied++; continue; }
      (await ensurePermission(h, true)) === 'granted' ? granted++ : denied++;
    }
    return { granted, denied };
  }

  // ───────────── relink ─────────────
  private async applyRelink(t: TrackRecord, file: File, input: { file?: File; handle?: FileSystemFileHandle; path?: string; rootId?: string | null }, fingerprint?: string): Promise<TrackRecord> {
    const src = makeSource(input, file, true, Date.now())!;
    const fp = fingerprint ?? (await fingerprintBlob(file));
    const oldHandle = t.source.kind === 'handle' ? t.source.handleId : null;
    const next: TrackRecord = {
      ...t, source: src.source, missing: false, fileName: file.name, fileSize: file.size,
      fileLastModified: file.lastModified || 0, fingerprint: fp,
    };
    await this.lib.db.write(['tracks', 'fileHandles', 'blobs'], (s) => {
      s('tracks').put(next);
      if (src.handleRec) s('fileHandles').put(src.handleRec);
      if (src.blobRec) s('blobs').put(src.blobRec);
      if (oldHandle) s('fileHandles').delete(oldHandle);
    });
    if (oldHandle) this.lib.handleCache.delete(oldHandle);
    if (src.handleRec) this.lib.handleCache.set(src.handleRec.id, src.handleRec.handle);
    this.lib.index.set(next);
    return next;
  }

  /** Point a track at a new file. Metadata, analysis, cues, playlists and history are kept (track id is stable). */
  async relink(id: TrackId, f: File | FileSystemFileHandle): Promise<TrackRecord> {
    const t = this.lib.index.byId.get(id);
    if (!t) throw new Error(`track ${id} not found`);
    const isHandle = typeof (f as FileSystemFileHandle).getFile === 'function';
    const file = isHandle ? await (f as FileSystemFileHandle).getFile() : (f as File);
    const next = await this.applyRelink(t, file, isHandle ? { handle: f as FileSystemFileHandle, path: f.name } : { file });
    this.lib.emit('tracks', [id]);
    return { ...next };
  }

  /** Scan a folder; relink missing tracks by fingerprint, then by file name + size. Returns relinked count. */
  async relinkFromDirectory(dir: FileSystemDirectoryHandle): Promise<number> {
    const { missing } = await this.checkAvailability();
    if (!missing.length) return 0;
    const want = new Map<number, TrackRecord[]>();
    for (const id of missing) {
      const t = this.lib.index.byId.get(id)!;
      const l = want.get(t.fileSize) ?? [];
      l.push(t);
      want.set(t.fileSize, l);
    }
    const root = await this.lib.registerRootHandle(dir);
    const found = await listAudioFiles(dir);
    const done = new Set<TrackId>();
    const leftovers: { handle: FileSystemFileHandle; path: string; file: File; fp: string }[] = [];
    for (const f of found) {
      let file: File;
      try { file = await f.handle.getFile(); } catch { continue; }
      const cands = want.get(file.size);
      if (!cands) continue;
      const fp = await fingerprintBlob(file);
      const hit = cands.find((t) => !done.has(t.id) && t.fingerprint === fp);
      if (hit) {
        await this.applyRelink(hit, file, { handle: f.handle, path: `${dir.name}/${f.path}`, rootId: root.id }, fp);
        done.add(hit.id);
      } else leftovers.push({ ...f, file, fp });
    }
    for (const f of leftovers) {
      const hit = (want.get(f.file.size) ?? []).find((t) => !done.has(t.id) && t.fileName === f.file.name);
      if (!hit) continue;
      await this.applyRelink(hit, f.file, { handle: f.handle, path: `${dir.name}/${f.path}`, rootId: root.id }, f.fp);
      done.add(hit.id);
    }
    if (done.size) this.lib.emit('tracks', [...done]);
    return done.size;
  }

  // ───────────── backups / export / import ─────────────
  async listBackups(): Promise<{ id: string; createdAt: number; bytes: number; reason: string }[]> {
    return (await listBackupMeta(this.lib.db)).map(({ id, createdAt, bytes, reason }) => ({ id, createdAt, bytes, reason }));
  }

  private async afterReplace(): Promise<void> {
    this.lib.handleCache.clear();
    await checkIntegrity(this.lib.db, true);
    await this.lib.reloadCaches();
    this.lib.emit('tracks');
    this.lib.emit('playlists');
    this.lib.emit('history');
  }

  async restoreBackup(id: string): Promise<void> {
    const rec = await this.lib.db.get<BackupRecord>('backups', id);
    if (!rec) throw new Error(`backup ${id} not found`);
    const snap = await decodeSnapshot(rec.data);
    await createBackup(this.lib.db, 'pre-restore', Math.max(this.lib.options.keepBackups, 2));
    await restoreSnapshot(this.lib.db, snap, rec.handles ?? []);
    await this.afterReplace();
  }

  async exportLibrary(): Promise<Blob> {
    const snap = await createSnapshot(this.lib.db);
    return new Blob([toJson(snap)], { type: 'application/json' });
  }

  /** Replace the library with an exported snapshot (JSON or gzip JSON). A 'pre-import' backup is taken first. */
  async importLibrary(blob: Blob): Promise<void> {
    const snap = await decodeSnapshot(new Uint8Array(await blob.arrayBuffer()));
    await createBackup(this.lib.db, 'pre-import', Math.max(this.lib.options.keepBackups, 2));
    await restoreSnapshot(this.lib.db, snap);
    await this.afterReplace();
  }
}
