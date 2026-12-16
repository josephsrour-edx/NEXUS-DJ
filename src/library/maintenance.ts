/** Backups, snapshot export/restore and integrity check/repair. Operates directly on the Db. */
import type { CuePoint, HistoryEntry, TrackRecord } from '../core/types';
import { BACKUP_STORES, SCHEMA_VERSION, type Db, type StoreName } from './db';
import { parseKey } from './keys';
import { validRules } from './playlists';
import {
  uuid, type AnalysisRecord, type BackupReason, type BackupRecord, type BlobRecord, type CueRecord,
  type HandleRecord, type LibPlaylistNode, type LibrarySnapshot,
} from './records';
import { decodeMaybeCompressed, encodeCompressed } from './serialize';

/** meta keys that describe the running instance and are never exported/restored. */
export const VOLATILE_META = new Set(['sessionOpen', 'lastAutoBackupAt']);

export async function createSnapshot(db: Db): Promise<LibrarySnapshot> {
  const have = new Set(db.storeNames());
  const stores: Record<string, unknown[]> = {};
  for (const s of BACKUP_STORES) {
    if (!have.has(s)) continue;
    let rows = await db.getAll<Record<string, unknown>>(s);
    if (s === 'meta') rows = rows.filter((r) => !VOLATILE_META.has(String(r.key)));
    stores[s] = rows;
  }
  return { format: 'nexus-dj-library', schemaVersion: db.raw.version, createdAt: Date.now(), stores };
}

export async function createBackup(db: Db, reason: BackupReason, keep: number): Promise<BackupRecord> {
  const snap = await createSnapshot(db);
  const { data, compression } = await encodeCompressed(snap);
  const handles = db.storeNames().includes('fileHandles') ? await db.getAll<HandleRecord>('fileHandles') : [];
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(snap.stores)) counts[k] = v.length;
  // strictly increasing timestamps keep list order deterministic
  const newest = (await listBackupMeta(db))[0]?.createdAt ?? 0;
  const rec: BackupRecord = {
    id: uuid(), createdAt: Math.max(Date.now(), newest + 1), reason, schemaVersion: snap.schemaVersion,
    compression, data, bytes: data.byteLength, handles, counts,
  };
  await db.put('backups', rec);
  await pruneBackups(db, keep);
  return rec;
}

export async function pruneBackups(db: Db, keep: number): Promise<number> {
  const all = await listBackupMeta(db);
  const doomed = all.slice(Math.max(1, keep)).map((b) => b.id);
  await db.delete('backups', doomed);
  return doomed.length;
}

/** Newest first, without the payload. */
export async function listBackupMeta(db: Db): Promise<Omit<BackupRecord, 'data' | 'handles'>[]> {
  const out: Omit<BackupRecord, 'data' | 'handles'>[] = [];
  await new Promise<void>((resolve, reject) => {
    const r = db.tx('backups').objectStore('backups').index('createdAt').openCursor(null, 'prev');
    r.onsuccess = () => {
      const c = r.result;
      if (!c) return resolve();
      const { data: _d, handles: _h, ...m } = c.value as BackupRecord;
      out.push(m);
      c.continue();
    };
    r.onerror = () => reject(r.error);
  });
  return out;
}

export async function decodeSnapshot(data: Uint8Array): Promise<LibrarySnapshot> {
  const snap = await decodeMaybeCompressed<LibrarySnapshot>(data);
  if (!snap || snap.format !== 'nexus-dj-library' || typeof snap.stores !== 'object') throw new Error('not a NEXUS DJ library snapshot');
  if (snap.schemaVersion > SCHEMA_VERSION) throw new Error(`snapshot is from a newer schema (${snap.schemaVersion} > ${SCHEMA_VERSION})`);
  return snap;
}

/**
 * Replace all backed-up stores with the snapshot (single transaction).
 * Audio copies (blobs) and file handles are kept; `handles` (from a backup) are merged in.
 */
export async function restoreSnapshot(db: Db, snap: LibrarySnapshot, handles: HandleRecord[] = []): Promise<void> {
  const stores = BACKUP_STORES.filter((s) => db.storeNames().includes(s));
  const keyOf: Partial<Record<StoreName, string>> = { analysis: 'trackId', cues: 'trackId', settings: 'key', meta: 'key' };
  const volatile = (await db.getAll<{ key: string; value: unknown }>('meta')).filter((m) => VOLATILE_META.has(m.key));
  await db.write([...stores, 'fileHandles'], (s) => {
    for (const name of stores) {
      const os = s(name);
      os.clear();
      const k = keyOf[name] ?? 'id';
      for (const row of snap.stores[name] ?? []) {
        if (row && typeof row === 'object' && (row as Record<string, unknown>)[k] !== undefined) os.put(row);
      }
    }
    for (const m of volatile) s('meta').put(m);
    for (const h of handles) s('fileHandles').put(h);
  });
}

// ───────────────────────────── integrity ─────────────────────────────

export interface IntegrityResult { ok: boolean; problems: string[]; repaired: number; notices: string[] }

const STATUSES = new Set(['none', 'queued', 'running', 'done', 'error']);
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Normalise a possibly-corrupt track record. Returns the fixed record and the issues found. */
export function sanitizeTrack(raw: Record<string, unknown>, handles: Set<string>, blobs: Set<string>, artwork: Set<string>): { t: TrackRecord; issues: string[] } {
  const issues: string[] = [];
  const t = { ...raw } as unknown as TrackRecord & Record<string, unknown>;
  const fix = (field: string, value: unknown) => { issues.push(field); (t as Record<string, unknown>)[field] = value; };
  for (const f of ['artist', 'album', 'genre', 'comment', 'fileName', 'fingerprint', 'format'] as const) if (typeof t[f] !== 'string') fix(f, '');
  if (typeof t.title !== 'string' || !t.title) fix('title', t.fileName || 'Unknown');
  if (t.year !== null && num(t.year) === null) fix('year', null);
  const rating = num(t.rating);
  if (rating === null || rating < 0 || rating > 5) fix('rating', Math.max(0, Math.min(5, rating ?? 0)));
  if (t.colorTag !== null && typeof t.colorTag !== 'string') fix('colorTag', null);
  if (t.bpm !== null && !(num(t.bpm)! > 0)) fix('bpm', null);
  if (t.key !== null && !parseKey(t.key)) fix('key', null);
  if (t.duration !== null && !(num(t.duration)! >= 0)) fix('duration', null);
  if (t.userBpm != null && !(num(t.userBpm)! > 0)) fix('userBpm', null);
  if (t.userKey != null && !parseKey(t.userKey)) fix('userKey', null);
  if (num(t.fileSize) === null) fix('fileSize', 0);
  if (num(t.fileLastModified) === null) fix('fileLastModified', 0);
  if (num(t.addedAt) === null) fix('addedAt', Date.now());
  if (t.lastPlayedAt !== null && num(t.lastPlayedAt) === null) fix('lastPlayedAt', null);
  if (!Number.isInteger(t.playCount) || t.playCount < 0) fix('playCount', Math.max(0, Math.floor(num(t.playCount) ?? 0)));
  if (!STATUSES.has(t.analysisStatus)) fix('analysisStatus', 'none');
  // queued/running cannot survive a restart: the worker that owned them is gone.
  else if (t.analysisStatus === 'queued' || t.analysisStatus === 'running') fix('analysisStatus', 'none');
  if (t.artworkId !== null && (typeof t.artworkId !== 'string' || !artwork.has(t.artworkId))) fix('artworkId', null);
  if (typeof t.missing !== 'boolean') fix('missing', false);
  const src = t.source as TrackRecord['source'] | undefined;
  const srcOk = !!src && ((src.kind === 'handle' && handles.has(src.handleId)) || (src.kind === 'blob' && blobs.has(src.blobId)) || (src.kind === 'native' && typeof src.path === 'string'));
  if (!srcOk && !t.missing) fix('missing', true);
  if (!src || typeof src !== 'object') fix('source', { kind: 'native', path: '' });
  return { t, issues };
}

export async function checkIntegrity(db: Db, repair = true): Promise<IntegrityResult> {
  const problems: string[] = [];
  const notices: string[] = [];
  let repaired = 0;
  const [trackKeys, trackRows] = await Promise.all([db.getAllKeys('tracks'), db.getAll<Record<string, unknown>>('tracks')]);
  const handles = await db.getAll<HandleRecord>('fileHandles');
  const handleIds = new Set(handles.map((h) => h.id));
  const blobKeys = new Set((await db.getAllKeys('blobs')).map(String));
  const artKeys = new Set((await db.getAllKeys('artwork')).map(String));

  const putTracks: TrackRecord[] = [];
  const delTracks: IDBValidKey[] = [];
  const trackIds = new Set<string>();
  trackRows.forEach((raw, i) => {
    const key = trackKeys[i];
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) {
      problems.push(`corrupt track record ${String(key)} (no id) — removed`);
      delTracks.push(key);
      return;
    }
    const { t, issues } = sanitizeTrack(raw, handleIds, blobKeys, artKeys);
    trackIds.add(t.id);
    if (issues.length) { problems.push(`track ${t.id}: fixed ${issues.join(', ')}`); putTracks.push(t); }
  });

  const analysis = await db.getAll<AnalysisRecord>('analysis');
  const delAnalysis = analysis.filter((a) => !trackIds.has(a.trackId) || (!a.result && !a.grid)).map((a) => a.trackId);
  if (delAnalysis.length) problems.push(`${delAnalysis.length} orphaned/empty analysis record(s)`);

  const cues = await db.getAll<CueRecord>('cues');
  const delCues: string[] = [];
  const putCues: CueRecord[] = [];
  for (const c of cues) {
    if (!trackIds.has(c.trackId)) { delCues.push(c.trackId); continue; }
    const valid = Array.isArray(c.cues) ? c.cues.filter((q: CuePoint) => q && typeof q.id === 'string' && Number.isFinite(q.sec)) : [];
    if (!Array.isArray(c.cues) || valid.length !== c.cues.length) { putCues.push({ trackId: c.trackId, cues: valid }); }
  }
  if (delCues.length) problems.push(`${delCues.length} orphaned cue record(s)`);
  if (putCues.length) problems.push(`${putCues.length} cue list(s) with corrupt entries`);

  const usedArt = new Set<string>();
  for (const t of trackRows) if (t && typeof t.artworkId === 'string') usedArt.add(t.artworkId);
  for (const t of putTracks) if (t.artworkId) usedArt.add(t.artworkId);
  const delArt = [...artKeys].filter((k) => !usedArt.has(k));
  if (delArt.length) problems.push(`${delArt.length} unreferenced artwork record(s)`);

  const usedHandles = new Set<string>();
  for (const t of [...trackRows, ...putTracks]) {
    const s = (t as TrackRecord)?.source;
    if (s?.kind === 'handle') usedHandles.add(s.handleId);
  }
  const delHandles = handles.filter((h) => h.kind === 'file' && !usedHandles.has(h.id)).map((h) => h.id);
  if (delHandles.length) problems.push(`${delHandles.length} unreferenced file handle(s)`);

  const usedBlobs = new Set<string>();
  for (const t of trackRows) { const s = (t as unknown as TrackRecord)?.source; if (s?.kind === 'blob') usedBlobs.add(s.blobId); }
  const orphanBlobs = [...blobKeys].filter((k) => !usedBlobs.has(k));
  if (orphanBlobs.length) notices.push(`${orphanBlobs.length} audio copy/copies not referenced by any track (kept; use purgeOrphanedBlobs to free space)`);

  const nodes = await db.getAll<LibPlaylistNode>('playlists');
  const nodeIds = new Map(nodes.map((n) => [n.id, n]));
  const putNodes: LibPlaylistNode[] = [];
  const delNodes: string[] = [];
  for (const n of nodes) {
    if (!['folder', 'playlist', 'smart'].includes(n.kind)) { delNodes.push(n.id); problems.push(`playlist ${n.id}: invalid kind — removed`); continue; }
    let changed = false;
    const issue = (s: string) => { problems.push(`playlist "${n.name}": ${s}`); changed = true; };
    if (typeof n.name !== 'string' || !n.name) { n.name = 'Untitled'; issue('missing name'); }
    if (typeof n.order !== 'number') { n.order = 0; issue('missing order'); }
    if (n.parentId != null && nodeIds.get(n.parentId)?.kind !== 'folder') { n.parentId = null; issue('parent folder missing — moved to root'); }
    if (n.kind === 'playlist') {
      const ids = Array.isArray(n.trackIds) ? n.trackIds : [];
      let next = ids.filter((id) => trackIds.has(id));
      if (next.length !== ids.length) issue(`${ids.length - next.length} reference(s) to deleted tracks removed`);
      if (!n.allowDuplicates && new Set(next).size !== next.length) { next = [...new Set(next)]; issue('duplicate entries removed'); }
      if (!Array.isArray(n.trackIds) || changed) n.trackIds = next;
    }
    if (n.kind === 'smart' && !validRules(n.rules)) { n.rules = { match: 'all', rules: [] }; issue('invalid smart rules reset'); }
    if (changed) putNodes.push(n);
  }

  const history = await db.getAll<HistoryEntry>('history');
  const delHistory = history.filter((h) => !h || typeof h.trackId !== 'string' || !Number.isFinite(h.playedAt)).map((h) => h.id);
  if (delHistory.length) problems.push(`${delHistory.length} corrupt history entr(y/ies)`);

  if (repair) {
    await db.write(['tracks', 'analysis', 'cues', 'artwork', 'fileHandles', 'playlists', 'history'], (s) => {
      for (const k of delTracks) s('tracks').delete(k);
      for (const t of putTracks) s('tracks').put(t);
      for (const k of delAnalysis) s('analysis').delete(k);
      for (const k of delCues) s('cues').delete(k);
      for (const c of putCues) s('cues').put(c);
      for (const k of delArt) s('artwork').delete(k);
      for (const k of delHandles) s('fileHandles').delete(k);
      for (const n of putNodes) s('playlists').put(n);
      for (const k of delNodes) s('playlists').delete(k);
      for (const k of delHistory) s('history').delete(k);
    });
    repaired = delTracks.length + putTracks.length + delAnalysis.length + delCues.length + putCues.length +
      delArt.length + delHandles.length + putNodes.length + delNodes.length + delHistory.length;
  }
  return { ok: problems.length === 0, problems, repaired, notices };
}

/** Remove IndexedDB audio copies no track references. Explicit user action only. */
export async function purgeOrphanedBlobs(db: Db): Promise<{ removed: number; bytes: number }> {
  const tracks = await db.getAll<TrackRecord>('tracks');
  const used = new Set(tracks.map((t) => (t.source?.kind === 'blob' ? t.source.blobId : '')));
  const blobs = await db.getAll<BlobRecord>('blobs');
  const doomed = blobs.filter((b) => !used.has(b.id));
  await db.delete('blobs', doomed.map((b) => b.id));
  return { removed: doomed.length, bytes: doomed.reduce((a, b) => a + (b.size || 0), 0) };
}
