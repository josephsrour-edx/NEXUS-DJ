/** NEXUS DJ library: ILibrary on IndexedDB with an in-memory track index. */
import { Emitter } from '../core/emitter';
import {
  MissingFileError, type AnalysisResult, type BeatGrid, type CuePoint, type DeckId, type HistoryEntry,
  type ILibrary, type PlaylistNode, type TrackId, type TrackQuery, type TrackRecord,
} from '../core/types';
import { Db, openRaw, probeVersion, SCHEMA_VERSION } from './db';
import { collectDataTransfer, ensurePermission, listAudioFiles, type AccessState } from './files';
import { emptyReport, importInputs, type ImportInput, type ImportOptions, type ImportReport } from './importer';
import { parseKey } from './keys';
import { checkIntegrity, createBackup, purgeOrphanedBlobs, type IntegrityResult } from './maintenance';
import { Maintenance } from './library-maintenance';
import { Playlists } from './playlists';
import { evalRules, sortTracks, tokenize, TrackIndex } from './query';
import {
  HISTORY_SESSION_PREFIX, MISSING_TRACKS_ID, RECENTLY_PLAYED_ID, uuid,
  type AnalysisRecord, type BlobRecord, type CueRecord, type HandleRecord, type LibPlaylistNode, type MetaRecord,
} from './records';

export interface LibraryOptions {
  dbName?: string;
  /** Automatic backups (default true). */
  autoBackup?: boolean;
  /** Interval between automatic backups (default 24 h). */
  autoBackupIntervalMs?: number;
  /** Backups to keep (default 10). */
  keepBackups?: number;
  /** A gap without plays longer than this starts a new history session (default 4 h). */
  sessionGapMs?: number;
  /** Request persistent storage on init (default true). */
  requestPersistence?: boolean;
}

export type ChangedEvent = { kind: 'tracks' | 'playlists' | 'history'; ids?: string[] };
type Events = { changed: [ChangedEvent]; setting: [key: string, value: unknown] };

export interface StorageInfo { persisted: boolean | null; usage: number | null; quota: number | null }
export interface SessionInfo { sessionId: string; startedAt: number; endedAt: number; plays: number }

export class Library implements ILibrary {
  readonly options: Required<LibraryOptions>;
  readonly index = new TrackIndex();
  readonly playlists = new Playlists(() => this.db);
  readonly events = new Emitter<Events>();
  readonly handleCache = new Map<string, FileSystemHandle>();
  readonly artworkIds = new Set<string>();
  private _db: Db | null = null;
  private initP: Promise<void> | null = null;
  private artworkUrls = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private maint = new Maintenance(this);
  sessionId = uuid();
  private lastPlayAt = 0;
  /** True when the previous run did not shut down cleanly (integrity check was run). */
  recoveredFromCrash = false;
  lastIntegrity: IntegrityResult | null = null;
  persisted: boolean | null = null;

  constructor(opts: LibraryOptions = {}) {
    this.options = {
      dbName: opts.dbName ?? 'nexus-dj',
      autoBackup: opts.autoBackup ?? true,
      autoBackupIntervalMs: opts.autoBackupIntervalMs ?? 24 * 3600_000,
      keepBackups: opts.keepBackups ?? 10,
      sessionGapMs: opts.sessionGapMs ?? 4 * 3600_000,
      requestPersistence: opts.requestPersistence ?? true,
    };
  }

  get db(): Db {
    if (!this._db) throw new Error('library not initialised: call init() first');
    return this._db;
  }

  // ───────────────────────────── lifecycle ─────────────────────────────
  init(): Promise<void> {
    return (this.initP ??= this.doInit().catch((e) => { this.initP = null; throw e; }));
  }

  private async doInit(): Promise<void> {
    const name = this.options.dbName;
    const onDisk = await probeVersion(name);
    if (onDisk > 0 && onDisk < SCHEMA_VERSION) {
      // Snapshot the old schema before migrating (backups store exists since v1).
      const old = new Db(await openRaw(name, onDisk));
      try { await createBackup(old, 'pre-migration', this.options.keepBackups); } finally { old.close(); }
    }
    this._db = new Db(await openRaw(name));
    this._db.raw.onversionchange = () => this._db?.close();
    const marker = await this.db.get<MetaRecord>('meta', 'sessionOpen');
    if (marker) {
      this.recoveredFromCrash = true;
      this.lastIntegrity = await checkIntegrity(this.db, true);
    }
    await this.db.put('meta', { key: 'sessionOpen', value: { at: Date.now(), sessionId: this.sessionId } });
    await this.reloadCaches();
    if (this.options.requestPersistence) this.persisted = await requestPersist();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', () => { void this.markClean(); });
    }
    if (this.options.autoBackup) {
      await this.maybeAutoBackup();
      this.timer = setInterval(() => void this.maybeAutoBackup().catch(() => {}), Math.min(this.options.autoBackupIntervalMs, 3600_000));
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  /** Reload in-memory caches from IndexedDB (after restore/import/repair). */
  async reloadCaches(): Promise<void> {
    this.index.clear();
    this.index.setMany(await this.db.getAll<TrackRecord>('tracks'));
    await this.playlists.load();
    this.artworkIds.clear();
    for (const k of await this.db.getAllKeys('artwork')) this.artworkIds.add(String(k));
    await this.maint.loadHistory();
    const last = this.maint.historyNewestFirst(1)[0];
    if (last) this.lastPlayAt = last.playedAt;
  }

  private async markClean(): Promise<void> {
    try { await this.db.delete('meta', 'sessionOpen'); } catch { /* closing */ }
  }

  /** Clean shutdown: clears the crash marker and closes the database. */
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this._db) return;
    await this.markClean();
    for (const u of this.artworkUrls.values()) if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(u);
    this.artworkUrls.clear();
    this._db.close();
    this._db = null;
    this.initP = null;
  }

  private async maybeAutoBackup(): Promise<void> {
    const last = (await this.db.get<MetaRecord>('meta', 'lastAutoBackupAt'))?.value as number | undefined;
    if (this.index.size === 0 && this.playlists.nodes.size === 0) return;
    if (last && Date.now() - last < this.options.autoBackupIntervalMs) return;
    await this.doBackup('auto');
  }

  emit(kind: ChangedEvent['kind'], ids?: string[]): void { this.events.emit('changed', { kind, ids }); }

  on(ev: 'changed', cb: (e: ChangedEvent) => void): () => void { return this.events.on(ev, cb); }

  // ───────────────────────────── import ─────────────────────────────
  private importCtx() {
    return { db: this.db, index: this.index, artworkIds: this.artworkIds, handleCache: this.handleCache, saveTrack: (t: TrackRecord) => this.index.set(t) };
  }

  /** Import and return the full report (duplicates, relinked, skipped, errors). */
  async importDetailed(inputs: ImportInput[], opts?: ImportOptions): Promise<ImportReport> {
    await this.init();
    const report = await importInputs(this.importCtx(), inputs, opts);
    const changed = [...report.imported, ...report.relinked].map((t) => t.id);
    if (changed.length) this.emit('tracks', changed);
    return report;
  }

  async importFiles(files: File[] | FileSystemFileHandle[], opts?: ImportOptions): Promise<TrackRecord[]> {
    const inputs: ImportInput[] = (files as (File | FileSystemFileHandle)[]).map((f) =>
      isFileHandle(f) ? { handle: f, path: f.name } : { file: f as File, path: (f as File).webkitRelativePath || (f as File).name });
    const r = await this.importDetailed(inputs, opts);
    // Duplicates are not re-imported, but callers asked for these files: hand back the existing records.
    const out = [...r.imported];
    const seen = new Set(out.map((t) => t.id));
    for (const t of [...r.relinked.map((x) => x.id), ...r.duplicates.map((d) => d.existingId)]) {
      if (!t || seen.has(t)) continue;
      const rec = await this.getTrack(t);
      if (rec) { out.push(rec); seen.add(t); }
    }
    return out;
  }

  /** Recursively import a directory (stores the directory handle for permission re-prompts). */
  async importDirectoryDetailed(dir: FileSystemDirectoryHandle, opts?: ImportOptions): Promise<ImportReport> {
    await this.init();
    const root = await this.registerRootHandle(dir);
    const found = await listAudioFiles(dir);
    return this.importDetailed(found.map((f) => ({ handle: f.handle, path: `${dir.name}/${f.path}`, rootId: root.id })), opts);
  }

  async importDirectory(dir: FileSystemDirectoryHandle, opts?: ImportOptions): Promise<TrackRecord[]> {
    return (await this.importDirectoryDetailed(dir, opts)).imported;
  }

  async registerRootHandle(dir: FileSystemDirectoryHandle): Promise<HandleRecord> {
    const roots = (await this.db.getAll<HandleRecord>('fileHandles')).filter((h) => h.kind === 'directory');
    for (const r of roots) {
      const same = await (r.handle as FileSystemDirectoryHandle).isSameEntry?.(dir).catch(() => false);
      if (same) { this.handleCache.set(r.id, dir); return r; }
    }
    const rec: HandleRecord = { id: uuid(), kind: 'directory', handle: dir, name: dir.name, path: '', rootId: null, addedAt: Date.now() };
    await this.db.put('fileHandles', rec);
    this.handleCache.set(rec.id, dir);
    return rec;
  }

  /**
   * Drag & drop. Call synchronously from the `drop` handler (items expire after the event).
   * Uses FileSystemHandles where available (Chromium), else stores File copies.
   */
  importDataTransfer(dt: DataTransfer, opts?: ImportOptions): Promise<ImportReport> {
    const collected = collectDataTransfer(dt);
    return (async () => {
      const items = await collected;
      const total = emptyReport();
      const merge = (r: ImportReport) => { for (const k of Object.keys(total) as (keyof ImportReport)[]) (total[k] as unknown[]).push(...(r[k] as unknown[])); };
      const plain: ImportInput[] = [];
      for (const it of items) {
        if (it.kind === 'directoryHandle') merge(await this.importDirectoryDetailed(it.handle, opts));
        else if (it.kind === 'fileHandle') plain.push({ handle: it.handle, path: it.handle.name });
        else plain.push({ file: it.file, path: it.path });
      }
      if (plain.length) merge(await this.importDetailed(plain, opts));
      return total;
    })();
  }

  // ───────────────────────────── tracks ─────────────────────────────
  async getTrack(id: TrackId): Promise<TrackRecord | undefined> {
    await this.init();
    const t = this.index.byId.get(id);
    return t && { ...t };
  }

  /** Synchronous read from the in-memory index (UI hot paths). */
  peekTrack(id: TrackId): TrackRecord | undefined { return this.index.byId.get(id); }

  async queryTracks(q: TrackQuery): Promise<{ tracks: TrackRecord[]; total: number }> {
    await this.init();
    return this.querySync(q);
  }

  /** Synchronous query against the in-memory index. */
  querySync(q: TrackQuery, now = Date.now()): { tracks: TrackRecord[]; total: number } {
    let base: TrackRecord[];
    let presorted = false;
    if (q.playlistId) {
      base = this.playlistBase(q.playlistId, now);
    } else if (q.sort) {
      base = this.index.sorted(q.sort.field, q.sort.dir);
      presorted = true;
    } else base = this.index.all();
    const tokens = tokenize(q.text);
    const filter = q.filter?.rules?.length ? q.filter : null;
    let list = tokens.length || filter
      ? base.filter((t) => this.index.matchesText(t.id, tokens) && (!filter || evalRules(t, filter, now)))
      : base;
    if (q.sort && !presorted) list = sortTracks(list, q.sort.field, q.sort.dir);
    if (filter?.sort && !q.sort) list = sortTracks(list, filter.sort.field, filter.sort.dir);
    if (filter?.limit) list = list.slice(0, filter.limit);
    const total = list.length;
    const offset = Math.max(0, q.offset ?? 0);
    const end = q.limit !== undefined ? offset + Math.max(0, q.limit) : undefined;
    return { tracks: list.slice(offset, end).map((t) => ({ ...t })), total };
  }

  private playlistBase(pid: string, now: number): TrackRecord[] {
    const byId = this.index.byId;
    if (pid === RECENTLY_PLAYED_ID) return sortTracks(this.index.all().filter((t) => t.lastPlayedAt != null), 'lastPlayedAt', 'desc');
    if (pid === MISSING_TRACKS_ID) return this.index.all().filter((t) => t.missing);
    if (pid.startsWith(HISTORY_SESSION_PREFIX)) {
      const ids = this.maint.sessionTrackIds.get(pid.slice(HISTORY_SESSION_PREFIX.length)) ?? [];
      return ids.map((id) => byId.get(id)).filter((t): t is TrackRecord => !!t);
    }
    const node = this.playlists.nodes.get(pid);
    if (!node) return [];
    if (node.kind === 'playlist') return (node.trackIds ?? []).map((id) => byId.get(id)).filter((t): t is TrackRecord => !!t);
    if (node.kind === 'smart') {
      const r = node.rules;
      let list = this.index.all().filter((t) => evalRules(t, r, now));
      if (r?.sort) list = sortTracks(list, r.sort.field, r.sort.dir);
      if (r?.limit) list = list.slice(0, r.limit);
      return list;
    }
    return [];
  }

  async updateTrack(id: TrackId, patch: Partial<TrackRecord>): Promise<TrackRecord> {
    await this.init();
    const cur = this.index.byId.get(id);
    if (!cur) throw new Error(`track ${id} not found`);
    const next: TrackRecord = { ...cur, ...patch, id: cur.id };
    if ('userKey' in patch && patch.userKey != null) next.userKey = parseKey(patch.userKey);
    if ('key' in patch && patch.key != null) next.key = parseKey(patch.key);
    if (typeof next.rating === 'number') next.rating = Math.max(0, Math.min(5, Math.round(next.rating)));
    await this.db.put('tracks', next);
    this.index.set(next);
    this.emit('tracks', [id]);
    return { ...next };
  }

  /** Bulk insert/replace raw records (migration from other software, tests, Stage B scanners). */
  async putTrackRecords(records: TrackRecord[]): Promise<void> {
    await this.init();
    await this.db.putMany('tracks', records);
    this.index.setMany(records);
    this.emit('tracks', records.map((t) => t.id));
  }

  /** Removes library records only. Audio files on disk are never touched. */
  async removeTracks(ids: TrackId[]): Promise<void> {
    await this.init();
    const set = new Set(ids.filter((id) => this.index.byId.has(id)));
    if (!set.size) return;
    const handleIds = [...set].map((id) => this.index.byId.get(id)!.source).filter((s) => s.kind === 'handle').map((s) => (s as { handleId: string }).handleId);
    await this.db.write(['tracks', 'analysis', 'cues', 'fileHandles'], (s) => {
      for (const id of set) { s('tracks').delete(id); s('analysis').delete(id); s('cues').delete(id); }
      for (const h of handleIds) s('fileHandles').delete(h);
    });
    for (const id of set) this.index.delete(id);
    for (const h of handleIds) this.handleCache.delete(h);
    const changedPl = await this.playlists.purgeTracks(set);
    this.emit('tracks', [...set]);
    if (changedPl.length) this.emit('playlists', changedPl);
  }

  async getAudioBlob(id: TrackId): Promise<Blob> {
    await this.init();
    const t = this.index.byId.get(id);
    if (!t) throw new MissingFileError(id);
    try {
      if (t.source.kind === 'blob') {
        const rec = await this.db.get<BlobRecord>('blobs', t.source.blobId);
        if (!rec) throw new MissingFileError(id);
        if (t.missing) await this.setMissing([t.id], false);
        return rec.blob instanceof File || !rec.name ? rec.blob : new File([rec.blob], rec.name, { type: rec.type });
      }
      if (t.source.kind === 'handle') {
        const h = await this.getHandle(t.source.handleId);
        if (!h) throw new MissingFileError(id);
        const state = await ensurePermission(h, true);
        if (state !== 'granted') throw new FilePermissionError(id, state);
        const f = await (h as FileSystemFileHandle).getFile();
        if (t.missing) await this.setMissing([t.id], false);
        return f;
      }
    } catch (e) {
      if (e instanceof FilePermissionError) throw e;
      if (!t.missing) await this.setMissing([t.id], true);
      throw e instanceof MissingFileError ? e : new MissingFileError(id);
    }
    throw new MissingFileError(id); // 'native' sources need the Stage B backend
  }

  async getHandle(handleId: string): Promise<FileSystemHandle | undefined> {
    const c = this.handleCache.get(handleId);
    if (c) return c;
    const rec = await this.db.get<HandleRecord>('fileHandles', handleId);
    if (rec?.handle) this.handleCache.set(handleId, rec.handle);
    return rec?.handle;
  }

  async setMissing(ids: TrackId[], missing: boolean): Promise<void> {
    const changed = ids.map((id) => this.index.byId.get(id)).filter((t): t is TrackRecord => !!t && t.missing !== missing).map((t) => ({ ...t, missing }));
    if (!changed.length) return;
    await this.db.putMany('tracks', changed);
    this.index.setMany(changed);
    this.emit('tracks', changed.map((t) => t.id));
  }

  async getArtworkUrl(artworkId: string): Promise<string | null> {
    await this.init();
    const cached = this.artworkUrls.get(artworkId);
    if (cached) return cached;
    const blob = await this.getArtworkBlob(artworkId);
    if (!blob || typeof URL.createObjectURL !== 'function') return null;
    const url = URL.createObjectURL(blob);
    this.artworkUrls.set(artworkId, url);
    return url;
  }

  async getArtworkBlob(artworkId: string): Promise<Blob | null> {
    const rec = await this.db.get<{ mime: string; data: Uint8Array }>('artwork', artworkId);
    return rec ? new Blob([rec.data as BlobPart], { type: rec.mime }) : null;
  }

  // ───────────────────────────── analysis / cues / grid ─────────────────────────────
  async getAnalysis(id: TrackId): Promise<AnalysisResult | undefined> {
    await this.init();
    const rec = await this.db.get<AnalysisRecord>('analysis', id);
    if (!rec?.result) return undefined;
    return rec.grid ? { ...rec.result, beatGrid: rec.grid } : rec.result;
  }

  /** A user-saved grid (even when no analysis exists yet). */
  async getBeatGrid(id: TrackId): Promise<BeatGrid | undefined> {
    await this.init();
    const rec = await this.db.get<AnalysisRecord>('analysis', id);
    return rec?.grid ?? rec?.result?.beatGrid ?? undefined;
  }

  /** Persists analysis. A locked user grid is preserved; userBpm/userKey keep winning (see effectiveBpm/Key). */
  async saveAnalysis(id: TrackId, a: AnalysisResult): Promise<void> {
    await this.init();
    const t = this.index.byId.get(id);
    if (!t) throw new Error(`track ${id} not found`);
    const prev = await this.db.get<AnalysisRecord>('analysis', id);
    const lockedGrid = prev?.grid?.locked ? prev.grid : prev?.result?.beatGrid?.locked ? prev.result.beatGrid : null;
    const result: AnalysisResult = lockedGrid ? { ...a, beatGrid: lockedGrid } : a;
    const rec: AnalysisRecord = { trackId: id, result, grid: lockedGrid, savedAt: Date.now() };
    const bpm = lockedGrid ? lockedGrid.anchors[0]?.bpm ?? a.bpm : a.bpm;
    const next: TrackRecord = {
      ...t,
      bpm: Number.isFinite(bpm) && bpm > 0 ? Math.round(bpm * 100) / 100 : t.bpm,
      key: a.key ?? t.key,
      duration: Number.isFinite(a.duration) && a.duration > 0 ? a.duration : t.duration,
      analysisStatus: 'done',
    };
    delete next.analysisError;
    await this.db.write(['analysis', 'tracks'], (s) => { s('analysis').put(rec); s('tracks').put(next); });
    this.index.set(next);
    this.emit('tracks', [id]);
  }

  async saveBeatGrid(id: TrackId, grid: BeatGrid): Promise<void> {
    await this.init();
    if (!grid?.anchors?.length) throw new Error('beat grid needs at least one anchor');
    const t = this.index.byId.get(id);
    if (!t) throw new Error(`track ${id} not found`);
    const prev = await this.db.get<AnalysisRecord>('analysis', id);
    const rec: AnalysisRecord = {
      trackId: id, result: prev?.result ? { ...prev.result, beatGrid: grid } : null, grid, savedAt: Date.now(),
    };
    const bpm = Math.round(grid.anchors[0].bpm * 100) / 100;
    const next = { ...t, bpm };
    await this.db.write(['analysis', 'tracks'], (s) => { s('analysis').put(rec); s('tracks').put(next); });
    this.index.set(next);
    this.emit('tracks', [id]);
  }

  async getCues(id: TrackId): Promise<CuePoint[]> {
    await this.init();
    return (await this.db.get<CueRecord>('cues', id))?.cues ?? [];
  }

  async saveCues(id: TrackId, cues: CuePoint[]): Promise<void> {
    await this.init();
    if (!this.index.byId.has(id)) throw new Error(`track ${id} not found`);
    const clean = cues.filter((c) => c && typeof c.id === 'string' && Number.isFinite(c.sec));
    await this.db.put('cues', { trackId: id, cues: clean } satisfies CueRecord);
  }

  // ───────────────────────────── playlists ─────────────────────────────
  async listPlaylists(): Promise<PlaylistNode[]> { await this.init(); return this.playlists.list(); }

  async createPlaylist(node: Omit<PlaylistNode, 'id' | 'order'> & { allowDuplicates?: boolean }): Promise<PlaylistNode> {
    await this.init();
    const n = await this.playlists.create(node);
    this.emit('playlists', [n.id]);
    return n;
  }

  async updatePlaylist(id: string, patch: Partial<LibPlaylistNode>): Promise<PlaylistNode> {
    await this.init();
    const n = await this.playlists.update(id, patch);
    this.emit('playlists', [id]);
    return n;
  }

  /** Move a node to another folder (null = root) at a sibling index. */
  movePlaylist(id: string, parentId: string | null, index?: number): Promise<PlaylistNode> {
    return this.updatePlaylist(id, { parentId, ...(index !== undefined ? { order: index } : {}) });
  }

  async deletePlaylist(id: string): Promise<void> {
    await this.init();
    const ids = await this.playlists.delete(id);
    this.emit('playlists', ids);
  }

  async addToPlaylist(id: string, trackIds: TrackId[], index?: number): Promise<void> {
    await this.init();
    const known = trackIds.filter((t) => this.index.byId.has(t));
    await this.playlists.add(id, known, index);
    this.emit('playlists', [id]);
  }

  async removeFromPlaylist(id: string, trackIds: TrackId[]): Promise<void> {
    await this.init();
    await this.playlists.remove(id, trackIds);
    this.emit('playlists', [id]);
  }

  async moveInPlaylist(id: string, fromIndexes: number[], toIndex: number): Promise<void> {
    await this.init();
    await this.playlists.moveEntries(id, fromIndexes, toIndex);
    this.emit('playlists', [id]);
  }

  // ───────────────────────────── history ─────────────────────────────
  async recordPlay(trackId: TrackId, deck: DeckId): Promise<void> {
    await this.init();
    const t = this.index.byId.get(trackId);
    if (!t) throw new Error(`track ${trackId} not found`);
    const now = Math.max(Date.now(), this.lastPlayAt + 1);
    if (this.lastPlayAt && now - this.lastPlayAt > this.options.sessionGapMs) this.sessionId = uuid();
    this.lastPlayAt = now;
    const entry: HistoryEntry = { id: uuid(), trackId, deck, playedAt: now, sessionId: this.sessionId };
    const next: TrackRecord = { ...t, playCount: (t.playCount || 0) + 1, lastPlayedAt: now };
    await this.db.write(['history', 'tracks'], (s) => { s('history').put(entry); s('tracks').put(next); });
    this.index.set(next);
    this.maint.noteSessionPlay(entry);
    this.emit('history', [entry.id]);
    this.emit('tracks', [trackId]);
  }

  async getHistory(limit = 500): Promise<HistoryEntry[]> {
    await this.init();
    return this.maint.historyNewestFirst(limit);
  }

  getSessions(): Promise<SessionInfo[]> { return this.init().then(() => this.maint.sessions()); }

  /** Distinct tracks, most recently played first. */
  async getRecentlyPlayed(limit = 100): Promise<TrackRecord[]> {
    return (await this.queryTracks({ playlistId: RECENTLY_PLAYED_ID, limit })).tracks;
  }

  // ───────────────────────────── maintenance (delegated) ─────────────────────────────
  findDuplicates(): Promise<TrackId[][]> { return this.init().then(() => this.maint.findDuplicates()); }
  checkMissing(): Promise<TrackId[]> { return this.init().then(() => this.maint.checkAvailability()).then((r) => r.missing); }
  checkAvailability(): Promise<{ missing: TrackId[]; needsPermission: TrackId[] }> { return this.init().then(() => this.maint.checkAvailability()); }
  /** Handles whose permission must be re-granted (after a browser restart). */
  pendingPermissions(): Promise<{ handleId: string; name: string; kind: 'file' | 'directory'; state: AccessState; tracks: number }[]> {
    return this.init().then(() => this.maint.pendingPermissions());
  }
  /** Ask for permission on roots + loose files. Must be called from a user gesture. */
  requestPermissions(handleIds?: string[]): Promise<{ granted: number; denied: number }> {
    return this.init().then(() => this.maint.requestPermissions(handleIds));
  }
  relink(id: TrackId, file: File | FileSystemFileHandle): Promise<TrackRecord> { return this.init().then(() => this.maint.relink(id, file)); }
  relinkFromDirectory(dir: FileSystemDirectoryHandle): Promise<number> { return this.init().then(() => this.maint.relinkFromDirectory(dir)); }

  async backup(reason: 'auto' | 'manual'): Promise<{ id: string; createdAt: number; bytes: number }> {
    await this.init();
    return this.doBackup(reason);
  }

  private async doBackup(reason: 'auto' | 'manual'): Promise<{ id: string; createdAt: number; bytes: number }> {
    const rec = await createBackup(this.db, reason, this.options.keepBackups);
    if (reason === 'auto') await this.db.put('meta', { key: 'lastAutoBackupAt', value: rec.createdAt });
    return { id: rec.id, createdAt: rec.createdAt, bytes: rec.bytes };
  }

  listBackups(): Promise<{ id: string; createdAt: number; bytes: number; reason: string }[]> { return this.init().then(() => this.maint.listBackups()); }
  restoreBackup(id: string): Promise<void> { return this.init().then(() => this.maint.restoreBackup(id)); }
  exportLibrary(): Promise<Blob> { return this.init().then(() => this.maint.exportLibrary()); }
  importLibrary(blob: Blob): Promise<void> { return this.init().then(() => this.maint.importLibrary(blob)); }

  async checkIntegrity(opts: { repair?: boolean } = {}): Promise<IntegrityResult> {
    await this.init();
    const r = await checkIntegrity(this.db, opts.repair !== false);
    this.lastIntegrity = r;
    if (r.repaired) { await this.reloadCaches(); this.emit('tracks'); this.emit('playlists'); }
    return r;
  }

  /** Free space taken by IndexedDB audio copies that no track references. Explicit action only. */
  async purgeOrphanedBlobs(): Promise<{ removed: number; bytes: number }> {
    await this.init();
    return purgeOrphanedBlobs(this.db);
  }

  async getStorageInfo(): Promise<StorageInfo> {
    const s = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    const est = s?.estimate ? await s.estimate().catch(() => null) : null;
    const persisted = s?.persisted ? await s.persisted().catch(() => null) : this.persisted;
    return { persisted, usage: est?.usage ?? null, quota: est?.quota ?? null };
  }

  // ───────────────────────────── settings ─────────────────────────────
  async getSetting<T>(key: string): Promise<T | undefined> {
    await this.init();
    return (await this.db.get<{ key: string; value: T }>('settings', key))?.value;
  }

  async setSetting<T>(key: string, value: T): Promise<void> {
    await this.init();
    await this.db.put('settings', { key, value });
    this.events.emit('setting', key, value);
  }

  async deleteSetting(key: string): Promise<void> {
    await this.init();
    await this.db.delete('settings', key);
    this.events.emit('setting', key, undefined);
  }

  /** Settings change notifications (ILibrary 'changed' has no 'settings' kind). key '*' = all keys. */
  onSetting(key: string, cb: (value: unknown, key: string) => void): () => void {
    return this.events.on('setting', (k, v) => { if (key === '*' || k === key) cb(v, k); });
  }
}

export class FilePermissionError extends MissingFileError {
  constructor(trackId: TrackId, public state: AccessState) {
    super(trackId);
    this.name = 'FilePermissionError';
    this.message = `Permission to read the audio file for track ${trackId} is ${state}; re-grant access from a user gesture`;
  }
}

function isFileHandle(f: unknown): f is FileSystemFileHandle {
  return !!f && typeof (f as FileSystemFileHandle).getFile === 'function' && (f as FileSystemHandle).kind === 'file';
}

async function requestPersist(): Promise<boolean | null> {
  try {
    const s = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!s?.persist) return null;
    if (s.persisted && (await s.persisted())) return true;
    return await s.persist();
  } catch { return null; }
}
