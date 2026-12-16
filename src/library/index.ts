/**
 * NEXUS DJ library module — public entry.
 * `createLibrary()` returns an ILibrary (plus library-specific extras) backed by IndexedDB.
 */
import { Library, type LibraryOptions } from './library';

export function createLibrary(opts?: LibraryOptions): Library {
  return new Library(opts);
}

export { Library, FilePermissionError, type LibraryOptions, type StorageInfo, type SessionInfo, type ChangedEvent } from './library';
export type { ImportReport, ImportOptions, ImportInput } from './importer';
export type { IntegrityResult } from './maintenance';
export { PlaylistError } from './playlists';
export { RECENTLY_PLAYED_ID, HISTORY_SESSION_PREFIX, MISSING_TRACKS_ID, type LibPlaylistNode } from './records';
export { parseKey, formatKey, keysCompatible, keyToCamelot, camelotToKey } from './keys';
export { normalize, effectiveBpm, effectiveKey, evalRule, evalRules } from './query';
export { hasFileSystemAccess, ensurePermission, collectDataTransfer, type AccessState } from './files';
export { SCHEMA_VERSION } from './db';
export {
  parseMetadata, parseBlobMetadata, parseBufferMetadata, isSupportedFile, SUPPORTED_EXTENSIONS,
  type ParsedMetadata, type ParsedPicture,
} from './meta/index';
