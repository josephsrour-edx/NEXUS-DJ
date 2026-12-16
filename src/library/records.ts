/** Internal record shapes stored in IndexedDB (besides TrackRecord / PlaylistNode / HistoryEntry). */
import type { AnalysisResult, BeatGrid, CuePoint, PlaylistNode, TrackId } from '../core/types';

export interface HandleRecord {
  id: string;
  kind: 'file' | 'directory';
  handle: FileSystemHandle;
  name: string;
  /** Path relative to the import root ('' for roots). */
  path: string;
  /** Directory handle record this file was found under (permission is requested on roots). */
  rootId: string | null;
  addedAt: number;
}

export interface BlobRecord { id: string; blob: Blob; name: string; type: string; size: number; addedAt: number }
export interface ArtworkRecord { id: string; mime: string; data: Uint8Array; bytes: number }
export interface AnalysisRecord { trackId: TrackId; result: AnalysisResult | null; grid: BeatGrid | null; savedAt: number }
export interface CueRecord { trackId: TrackId; cues: CuePoint[] }
export interface SettingRecord { key: string; value: unknown }
export interface MetaRecord { key: string; value: unknown }

export type BackupReason = 'auto' | 'manual' | 'pre-migration' | 'pre-restore' | 'pre-import';

export interface BackupRecord {
  id: string;
  createdAt: number;
  reason: BackupReason;
  schemaVersion: number;
  compression: 'gzip' | 'none';
  /** Compressed JSON snapshot (see LibrarySnapshot). */
  data: Uint8Array;
  bytes: number;
  /** FS Access handles are structured-cloneable but not JSON: kept beside the snapshot. */
  handles: HandleRecord[];
  counts: Record<string, number>;
}

export interface LibrarySnapshot {
  format: 'nexus-dj-library';
  schemaVersion: number;
  createdAt: number;
  stores: Record<string, unknown[]>;
}

/** PlaylistNode plus library-local options. */
export interface LibPlaylistNode extends PlaylistNode {
  /** Manual playlists reject duplicate track ids unless this is true. */
  allowDuplicates?: boolean;
  createdAt?: number;
}

/** Pseudo playlist ids understood by queryTracks. */
export const RECENTLY_PLAYED_ID = '@recent';
export const HISTORY_SESSION_PREFIX = '@history:';
export const MISSING_TRACKS_ID = '@missing';

export const uuid = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
