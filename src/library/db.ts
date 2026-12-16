/**
 * Thin promise wrapper over IndexedDB + versioned schema with migrations.
 * No dependencies. Works with fake-indexeddb in Node tests.
 */

export const SCHEMA_VERSION = 2;

export const STORES = [
  'tracks', 'fileHandles', 'blobs', 'artwork', 'analysis', 'cues',
  'playlists', 'history', 'settings', 'backups', 'meta',
] as const;
export type StoreName = (typeof STORES)[number];

/** Stores included in backups / exports (no audio copies, no backups-of-backups). */
export const BACKUP_STORES: StoreName[] = ['tracks', 'artwork', 'analysis', 'cues', 'playlists', 'history', 'settings', 'meta'];

type Migration = (db: IDBDatabase, tx: IDBTransaction) => void;

/**
 * migrations[n] upgrades from version n to n+1. Never edit a shipped migration;
 * append a new one and bump SCHEMA_VERSION.
 */
export const MIGRATIONS: Migration[] = [
  // 0 -> 1: initial schema
  (db) => {
    const tracks = db.createObjectStore('tracks', { keyPath: 'id' });
    tracks.createIndex('fingerprint', 'fingerprint');
    tracks.createIndex('artist', 'artist');
    tracks.createIndex('title', 'title');
    tracks.createIndex('bpm', 'bpm');
    tracks.createIndex('addedAt', 'addedAt');
    tracks.createIndex('lastPlayedAt', 'lastPlayedAt');
    db.createObjectStore('fileHandles', { keyPath: 'id' });
    db.createObjectStore('blobs', { keyPath: 'id' });
    db.createObjectStore('artwork', { keyPath: 'id' });
    db.createObjectStore('analysis', { keyPath: 'trackId' });
    db.createObjectStore('cues', { keyPath: 'trackId' });
    db.createObjectStore('playlists', { keyPath: 'id' });
    const h = db.createObjectStore('history', { keyPath: 'id' });
    h.createIndex('playedAt', 'playedAt');
    db.createObjectStore('settings', { keyPath: 'key' });
    const b = db.createObjectStore('backups', { keyPath: 'id' });
    b.createIndex('createdAt', 'createdAt');
    db.createObjectStore('meta', { keyPath: 'key' });
  },
  // 1 -> 2: history by session / track, tracks by format
  (_db, tx) => {
    const h = tx.objectStore('history');
    h.createIndex('sessionId', 'sessionId');
    h.createIndex('trackId', 'trackId');
    tx.objectStore('tracks').createIndex('format', 'format');
  },
];

export function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}

function idb(): IDBFactory {
  if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is not available in this environment');
  return indexedDB;
}

/** Open the database at `version` (default: latest), running every pending migration. */
export function openRaw(name: string, version = SCHEMA_VERSION): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = idb().open(name, version);
    r.onupgradeneeded = (ev) => {
      const db = r.result;
      const tx = r.transaction!;
      for (let v = ev.oldVersion; v < version; v++) MIGRATIONS[v](db, tx);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('database upgrade blocked by another open tab'));
  });
}

/** Current on-disk version without creating/upgrading the database (0 = does not exist). */
export function probeVersion(name: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const r = idb().open(name);
    let created = false;
    r.onupgradeneeded = () => { created = true; r.transaction!.abort(); };
    r.onsuccess = () => { const v = r.result.version; r.result.close(); resolve(v); };
    r.onerror = (e) => {
      if (created) { e.preventDefault(); resolve(0); } else reject(r.error);
    };
  });
}

/** Convenience wrapper with typed helpers. */
export class Db {
  constructor(public readonly raw: IDBDatabase) {}

  tx(stores: StoreName | StoreName[], mode: IDBTransactionMode = 'readonly'): IDBTransaction {
    return this.raw.transaction(stores, mode);
  }

  get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
    return req(this.tx(store).objectStore(store).get(key)) as Promise<T | undefined>;
  }

  getAll<T>(store: StoreName): Promise<T[]> {
    return req(this.tx(store).objectStore(store).getAll()) as Promise<T[]>;
  }

  getAllKeys(store: StoreName): Promise<IDBValidKey[]> {
    return req(this.tx(store).objectStore(store).getAllKeys());
  }

  getAllByIndex<T>(store: StoreName, index: string, key: IDBValidKey | IDBKeyRange): Promise<T[]> {
    return req(this.tx(store).objectStore(store).index(index).getAll(key)) as Promise<T[]>;
  }

  async put(store: StoreName, value: unknown): Promise<void> {
    const tx = this.tx(store, 'readwrite');
    tx.objectStore(store).put(value);
    await txDone(tx);
  }

  async putMany(store: StoreName, values: unknown[]): Promise<void> {
    if (!values.length) return;
    const tx = this.tx(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const v of values) os.put(v);
    await txDone(tx);
  }

  async delete(store: StoreName, keys: IDBValidKey | IDBValidKey[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    if (!list.length) return;
    const tx = this.tx(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const k of list) os.delete(k);
    await txDone(tx);
  }

  async clear(stores: StoreName[]): Promise<void> {
    const tx = this.tx(stores, 'readwrite');
    for (const s of stores) tx.objectStore(s).clear();
    await txDone(tx);
  }

  /** Run several writes atomically. */
  async write(stores: StoreName[], fn: (s: (name: StoreName) => IDBObjectStore) => void): Promise<void> {
    const tx = this.tx(stores, 'readwrite');
    fn((n) => tx.objectStore(n));
    await txDone(tx);
  }

  storeNames(): string[] {
    return Array.from(this.raw.objectStoreNames);
  }

  close(): void { this.raw.close(); }
}
