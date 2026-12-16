/** Import pipeline: fingerprint -> duplicate check -> metadata -> artwork -> atomic write. */
import type { TrackRecord, TrackSource } from '../core/types';
import type { Db } from './db';
import { fingerprintBlob, sha256Hex } from './fingerprint';
import { extensionOf, isSupportedFile, parseBlobMetadata, SUPPORTED_EXTENSIONS, type ParsedMetadata } from './meta/index';
import type { TrackIndex } from './query';
import { uuid, type ArtworkRecord, type BlobRecord, type HandleRecord } from './records';

export interface ImportInput {
  file?: File;
  handle?: FileSystemFileHandle;
  /** Relative path (display / relink hints). */
  path?: string;
  rootId?: string | null;
}

export interface ImportReport {
  imported: TrackRecord[];
  /** Files whose content is already in the library (not re-imported). */
  duplicates: { name: string; path: string; existingId: string; fingerprint: string }[];
  /** Files that matched a *missing* track by fingerprint: the track was relinked instead. */
  relinked: TrackRecord[];
  skipped: { name: string; reason: string }[];
  errors: { name: string; error: string }[];
}

export interface ImportOptions {
  onProgress?: (done: number, total: number) => void;
  /** Called for every duplicate as soon as it is found. */
  onDuplicate?: (d: ImportReport['duplicates'][number]) => void;
  /** Store a copy of File inputs in IndexedDB (default true; the only way to keep them without FS Access). */
  copyFiles?: boolean;
}

export interface ImportContext {
  db: Db;
  index: TrackIndex;
  artworkIds: Set<string>;
  handleCache: Map<string, FileSystemHandle>;
  saveTrack(t: TrackRecord): void; // updates in-memory index after a write
}

export function emptyReport(): ImportReport {
  return { imported: [], duplicates: [], relinked: [], skipped: [], errors: [] };
}

/** "Artist - Title.mp3" -> { artist, title } when tags are absent. */
export function titleFromFileName(name: string): { title: string; artist: string } {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const m = /^(?:\d{1,3}[\s.\-]+)?(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: '', title: base };
}

export function buildTrack(
  id: string, source: TrackSource, file: { name: string; size: number; lastModified: number },
  fingerprint: string, meta: ParsedMetadata, artworkId: string | null, now = Date.now(),
): TrackRecord {
  const fromName = titleFromFileName(file.name);
  const ext = extensionOf(file.name);
  return {
    id, source,
    title: meta.title || fromName.title,
    artist: meta.artist || (meta.title ? '' : fromName.artist),
    album: meta.album ?? '',
    genre: meta.genre ?? '',
    year: meta.year ?? null,
    comment: meta.comment ?? '',
    rating: Math.max(0, Math.min(5, Math.round(meta.rating ?? 0))),
    colorTag: null,
    bpm: meta.bpm ?? null,
    key: meta.key ?? null,
    duration: meta.duration && Number.isFinite(meta.duration) ? Math.round(meta.duration * 1000) / 1000 : null,
    artworkId,
    fileName: file.name,
    fileSize: file.size,
    fileLastModified: file.lastModified || 0,
    fingerprint,
    format: meta.format && meta.format !== 'unknown' ? meta.format : SUPPORTED_EXTENSIONS[ext] ?? ext,
    addedAt: now,
    lastPlayedAt: null,
    playCount: 0,
    analysisStatus: 'none',
    missing: false,
  };
}

/** Prepare the source + side records for a File / handle (not yet written). */
export function makeSource(input: ImportInput, file: File, copyFiles: boolean, now: number):
  { source: TrackSource; handleRec?: HandleRecord; blobRec?: BlobRecord } | null {
  if (input.handle) {
    const handleRec: HandleRecord = {
      id: uuid(), kind: 'file', handle: input.handle, name: input.handle.name,
      path: input.path ?? input.handle.name, rootId: input.rootId ?? null, addedAt: now,
    };
    return { source: { kind: 'handle', handleId: handleRec.id, path: handleRec.path }, handleRec };
  }
  if (!copyFiles) return null;
  const blobRec: BlobRecord = { id: uuid(), blob: file, name: file.name, type: file.type, size: file.size, addedAt: now };
  return { source: { kind: 'blob', blobId: blobRec.id }, blobRec };
}

export async function importInputs(ctx: ImportContext, inputs: ImportInput[], opts: ImportOptions = {}): Promise<ImportReport> {
  const report = emptyReport();
  const total = inputs.length;
  const copyFiles = opts.copyFiles !== false;
  let done = 0;
  const tick = () => { done++; opts.onProgress?.(done, total); };
  opts.onProgress?.(0, total);
  for (const input of inputs) {
    const name = input.handle?.name ?? input.file?.name ?? '?';
    try {
      if (!isSupportedFile(name)) { report.skipped.push({ name, reason: 'unsupported file type' }); continue; }
      const file = input.file ?? (await input.handle!.getFile());
      if (file.size === 0) { report.skipped.push({ name, reason: 'empty file' }); continue; }
      const fingerprint = await fingerprintBlob(file);
      const now = Date.now();
      const existing = [...(ctx.index.byFingerprint.get(fingerprint) ?? [])].map((id) => ctx.index.byId.get(id)!).filter(Boolean);
      if (existing.length) {
        const missing = existing.find((t) => t.missing);
        if (missing) {
          const src = makeSource(input, file, copyFiles, now);
          if (src) {
            const t: TrackRecord = { ...missing, source: src.source, missing: false, fileName: file.name, fileSize: file.size, fileLastModified: file.lastModified || 0 };
            await writeTrack(ctx, t, src.handleRec, src.blobRec, null);
            report.relinked.push(t);
            continue;
          }
        }
        const d = { name, path: input.path ?? name, existingId: existing[0].id, fingerprint };
        report.duplicates.push(d);
        opts.onDuplicate?.(d);
        continue;
      }
      const meta = await parseBlobMetadata(file, name);
      let art: ArtworkRecord | null = null;
      if (meta.picture?.data.length) {
        const id = await sha256Hex(meta.picture.data, 40);
        art = { id, mime: meta.picture.mime, data: meta.picture.data, bytes: meta.picture.data.length };
      }
      const src = makeSource(input, file, copyFiles, now);
      if (!src) { report.skipped.push({ name, reason: 'no persistent source (copyFiles disabled and no file handle)' }); continue; }
      const t = buildTrack(uuid(), src.source, file, fingerprint, meta, art?.id ?? null, now);
      await writeTrack(ctx, t, src.handleRec, src.blobRec, art);
      report.imported.push(t);
    } catch (e) {
      report.errors.push({ name, error: (e as Error)?.message ?? String(e) });
    } finally {
      tick();
    }
  }
  return report;
}

async function writeTrack(ctx: ImportContext, t: TrackRecord, h?: HandleRecord, b?: BlobRecord, art?: ArtworkRecord | null): Promise<void> {
  const stores = ['tracks', 'fileHandles', 'blobs', 'artwork'] as const;
  const newArt = art && !ctx.artworkIds.has(art.id) ? art : null;
  await ctx.db.write([...stores], (s) => {
    s('tracks').put(t);
    if (h) s('fileHandles').put(h);
    if (b) s('blobs').put(b);
    if (newArt) s('artwork').put(newArt);
  });
  if (newArt) ctx.artworkIds.add(newArt.id);
  if (h) ctx.handleCache.set(h.id, h.handle);
  ctx.saveTrack(t);
}
