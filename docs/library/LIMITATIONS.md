# Library — limitations, browser behaviour and the Stage B plan

Module: `src/library/` (public entry `src/library/index.ts`, `createLibrary()`).

## Storage and quotas
- Everything is stored in the IndexedDB database `nexus-dj` (schema v2). The stores are: tracks, fileHandles, blobs, artwork, analysis, cues, playlists, history, settings, backups and meta.
- On `init()` the library calls `navigator.storage.persist()`. If the browser does not grant it, the browser may evict the origin's data under storage pressure. The result is in `library.persisted`, and `getStorageInfo()` returns `{ persisted, usage, quota }` from `navigator.storage.estimate()`. The UI should warn when `persisted === false`.
- Typical quotas: Chromium allows up to about 60% of the disk per origin. Firefox allows about 10% of the disk (or 10 GiB per eTLD+1) in best-effort mode, and up to 50% when persisted. Safari allows about 60% of the disk (Safari 17+). Before Safari 17, script-written data could be evicted after 7 days without user interaction, unless the app is installed as a PWA.
- **Blob copies use a lot of space.** If FS Access is not available (Firefox, Safari), or a File is imported without a handle, the library stores a full copy of the audio in the `blobs` store. That is the only way such a track can still be played after a reload. A 10 MB MP3 takes about 10 MB of quota.
- `removeTracks()` deletes only database records. The user's files are never touched. Blob copies of removed tracks are kept as orphans, so a restored backup can still play them. `checkIntegrity()` reports them as a *notice*, and `purgeOrphanedBlobs()` (an explicit user action) frees the space.
- Backups exclude `blobs` (the audio) and the `backups` store itself. They are gzip-compressed JSON, using `CompressionStream`. Without it they are stored as plain JSON. Analysis waveforms make up most of a backup's size. The default is to keep the newest 10 backups (`keepBackups`).

## File System Access availability
- **Chromium only** (Chrome, Edge, Opera, Brave on desktop) supports `showOpenFilePicker`, `showDirectoryPicker` and `DataTransferItem.getAsFileSystemHandle()`. Only on these browsers does the library store *handles*: no copy is made, tracks can be relinked, and `importDirectory` works.
- Firefox and Safari: there is no handle API for user files. Use `<input type=file multiple webkitdirectory>` or drag and drop. `importDataTransfer()` falls back to `webkitGetAsEntry()` to walk dropped folders. The files are stored as blob copies (see quotas above). `importDirectory()` needs a `FileSystemDirectoryHandle`, so it is Chromium-only.
- Chromium only: `importDataTransfer(dt)` must be called **synchronously** inside the `drop` handler, because DataTransfer items expire after the event. The helper turns every item into a promise before it awaits anything.

## Permission re-prompt after a restart
- Stored handles keep their identity but **lose read permission** when the browser restarts (Chrome 122+ can remember it if the user picks "Allow on every visit"). After a restart, `queryPermission()` returns `'prompt'`.
- `checkAvailability()` returns `{ missing, needsPermission }`. A track that only needs permission is **not** flagged as missing.
- `pendingPermissions()` groups the affected tracks by the directory root they were imported from, so the user gets one prompt per folder and not one per file. `requestPermissions()` must be called from a user gesture, for example a "Re-grant access to N folders" button.
- If `getAudioBlob()` is called without permission, it tries `requestPermission()`, which works when the call comes from a click, such as the load button. If that fails, it throws `FilePermissionError` (a subclass of `MissingFileError`, with a `state` field). It does not mark the track missing.
- A track is marked `missing` only when `getFile()` fails with something other than a permission error (usually `NotFoundError`), or when its handle or blob record is gone.

## Relinking
- The track id is stable. Relinking replaces only `source`, `fileName`, `fileSize`, `fileLastModified` and `fingerprint`. Tags, user edits, analysis, cues, grid, playlists and history are kept.
- `relinkFromDirectory()` first matches by fingerprint, which includes the file size, so only files with a matching size get hashed. It then falls back to file name plus size.
- A file whose tags were edited elsewhere changes size, so it gets a new fingerprint. It will **not** auto-relink. Use `relink(id, file)` manually.
- Importing a file whose fingerprint matches a *missing* track relinks that track and does not report a duplicate (`ImportReport.relinked`).

## Metadata parser limits
- The parsers are written from scratch and read only the slices they need. They cover ID3v2.2/2.3/2.4 (compressed frames need `DecompressionStream`), ID3v1, FLAC, MP4/M4A ilst, RIFF WAVE, AIFF/AIFC and Ogg Vorbis/Opus.
- Not supported:
  - encrypted ID3 frames
  - APEv2 tags
  - RF64/BW64 (WAV files over 4 GB)
  - FLAC inside Ogg
  - chapter frames
  - MP4 sample rate and channel count (no `stsd` parsing)
- Raw ADTS `.aac` files get tags from a leading ID3, but have **no duration** until they are decoded.
- MP3 duration without a Xing/Info/VBRI header is a CBR estimate. It can be wrong for VBR files that have no header. The decoder or analysis then fixes it, because `saveAnalysis` replaces `duration`.
- WAV INFO text is decoded as UTF-8 when it is valid UTF-8, and as Latin-1 otherwise.

## Integrity, backups and crash recovery
- A `sessionOpen` marker is written to `meta` on `init()`. It is cleared by `close()` and, as a best effort, on `pagehide`. If the marker is still there on the next `init()`, the previous run crashed: `checkIntegrity()` runs automatically, `recoveredFromCrash` is set, and stale `queued`/`running` analysis states are reset.
- If a tab is killed, the marker remains, so the next start runs an extra integrity check. This is harmless.
- Migrations: before upgrading an existing database, the old version is opened and a `pre-migration` backup is written. A newer tab that holds the database open blocks the upgrade, and `init()` rejects with "upgrade blocked".
- `exportLibrary()` / `importLibrary()` use plain JSON (gzip is auto-detected on import). FS Access handles cannot be serialised to JSON. After importing on another machine or profile, handle-based and blob-based tracks are flagged missing until they are relinked (`relinkFromDirectory`). Internal backups *do* keep the handles, because they are stored as structured clones next to the snapshot.
- `importLibrary` and `restoreBackup` **replace** the library (a `pre-import` or `pre-restore` backup is taken first). There is no merge mode yet.

## Performance
- All track records are kept in memory after `init()`, along with a normalised search string per track, a fingerprint map and per-field sort caches that are invalidated on writes. IndexedDB indexes exist for future paged access, but queries do not use them.
- Measured in Node with fake-indexeddb on 50,000 synthetic tracks (`tests/unit/library/perf.test.ts`):
  - text search: about 12 ms
  - text plus 3 smart rules plus sort: about 45–50 ms
  - cold sort: about 40 ms
  - cached sort page: about 0.1 ms
  - init (load into memory): about 350 ms

  Real browser IndexedDB numbers will differ; they have not been measured yet.
- Memory: roughly 1–2 KB per track, so about 100 MB at 50,000 tracks including the caches. Artwork and analysis are not kept in memory.

## Stage B (desktop / native) plan
- `TrackSource.kind = 'native'` with absolute paths. A native backend reads files directly: no handles, no permission prompts, no blob copies. `getAudioBlob()` currently throws `MissingFileError` for native sources. The Electron bridge will add a file reader to replace it.
- Optional SQLite (better-sqlite3 in the main process) would take over the same record shapes. `TrackIndex` and the query and smart-rule code are storage-agnostic and are reused. `putTrackRecords()` already accepts bulk records from an external scanner.
- File watching (chokidar / FSEvents / ReadDirectoryChangesW) on the library roots would update `missing` live, auto-relink moved files by fingerprint (same algorithm as `relinkFromDirectory`), and offer new files for import.
- Fingerprinting and tag parsing can move to a worker thread or the native side without API changes, because the parsers take a `ByteReader`.
