/**
 * Persistent stem cache (own IndexedDB database, so stems never bloat the library DB or its
 * backups). One record per track; least-recently-used tracks are evicted past `limitBytes`.
 * Audio is stored as a single Blob of six 16-bit planes (vocals L/R, drums L/R, bass L/R).
 */
import type { StemPcm, TrackId } from '../core/types';

const DB_NAME = 'nexus-dj-stems';
const DB_VERSION = 1;
/** Bump when the model or pipeline changes in a way that invalidates stored stems. */
export const STEMS_VERSION = 1;

interface DataRecord { trackId: TrackId; blob: Blob }
interface MetaRecord {
  trackId: TrackId;
  version: number;
  sampleRate: number;
  length: number;
  scale: number;
  bytes: number;
  created: number;
  lastUsed: number;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
function done(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error ?? new Error('aborted')); });
}

export class StemCache {
  private dbp: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory | undefined = globalThis.indexedDB) {}

  private db(): Promise<IDBDatabase> {
    if (!this.dbp) {
      const f = this.factory;
      if (!f) return Promise.reject(new Error('IndexedDB is not available'));
      this.dbp = new Promise((res, rej) => {
        const r = f.open(DB_NAME, DB_VERSION);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('data')) db.createObjectStore('data', { keyPath: 'trackId' });
          if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'trackId' });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => { this.dbp = null; rej(r.error); };
      });
    }
    return this.dbp;
  }

  /** Metadata only (cheap): is a valid entry stored for this track? */
  async has(trackId: TrackId, sampleRate?: number, length?: number): Promise<boolean> {
    const db = await this.db();
    const m = await req<MetaRecord | undefined>(db.transaction('meta').objectStore('meta').get(trackId));
    return !!m && m.version === STEMS_VERSION && (sampleRate === undefined || m.sampleRate === sampleRate) && (length === undefined || m.length === length);
  }

  async get(trackId: TrackId, sampleRate: number, length: number): Promise<StemPcm | null> {
    const db = await this.db();
    const tx = db.transaction(['meta', 'data']);
    const [m, d] = await Promise.all([
      req<MetaRecord | undefined>(tx.objectStore('meta').get(trackId)),
      req<DataRecord | undefined>(tx.objectStore('data').get(trackId)),
    ]);
    if (!m || !d || m.version !== STEMS_VERSION || m.sampleRate !== sampleRate || m.length !== length) return null;
    const buf = await d.blob.arrayBuffer();
    if (buf.byteLength !== length * 2 * 6) return null;
    const plane = (k: number) => new Int16Array(buf, k * length * 2, length);
    this.touch(trackId).catch(() => {});
    return { sampleRate, length, scale: m.scale, L: [plane(0), plane(2), plane(4)], R: [plane(1), plane(3), plane(5)] };
  }

  async put(trackId: TrackId, s: StemPcm, limitBytes: number): Promise<void> {
    // Blob parts must not be shared memory: copy one plane at a time
    let blob = new Blob([]);
    for (let k = 0; k < 3; k++) {
      for (const a of [s.L[k], s.R[k]]) {
        const own = a.buffer instanceof SharedArrayBuffer ? a.slice(0, s.length) : a.subarray(0, s.length);
        blob = new Blob([blob, own as Int16Array<ArrayBuffer>]);
      }
    }
    const now = Date.now();
    const meta: MetaRecord = { trackId, version: STEMS_VERSION, sampleRate: s.sampleRate, length: s.length, scale: s.scale, bytes: blob.size, created: now, lastUsed: now };
    await this.evict(limitBytes - blob.size, trackId);
    const db = await this.db();
    const tx = db.transaction(['meta', 'data'], 'readwrite');
    tx.objectStore('data').put({ trackId, blob } satisfies DataRecord);
    tx.objectStore('meta').put(meta);
    await done(tx);
  }

  async delete(trackId: TrackId): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(['meta', 'data'], 'readwrite');
    tx.objectStore('data').delete(trackId);
    tx.objectStore('meta').delete(trackId);
    await done(tx);
  }

  async clear(): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(['meta', 'data'], 'readwrite');
    tx.objectStore('data').clear();
    tx.objectStore('meta').clear();
    await done(tx);
  }

  async usage(): Promise<{ tracks: number; bytes: number }> {
    const all = await this.metas();
    return { tracks: all.length, bytes: all.reduce((a, m) => a + m.bytes, 0) };
  }

  private async metas(): Promise<MetaRecord[]> {
    const db = await this.db();
    return req<MetaRecord[]>(db.transaction('meta').objectStore('meta').getAll());
  }

  private async touch(trackId: TrackId): Promise<void> {
    const db = await this.db();
    const tx = db.transaction('meta', 'readwrite');
    const st = tx.objectStore('meta');
    const m = await req<MetaRecord | undefined>(st.get(trackId));
    if (m) { m.lastUsed = Date.now(); st.put(m); }
    await done(tx);
  }

  /** Drop least-recently-used entries (and stale versions) until at most `budget` bytes remain. */
  private async evict(budget: number, keep: TrackId): Promise<void> {
    const all = (await this.metas()).filter((m) => m.trackId !== keep);
    const stale = all.filter((m) => m.version !== STEMS_VERSION);
    const fresh = all.filter((m) => m.version === STEMS_VERSION).sort((a, b) => a.lastUsed - b.lastUsed);
    let used = fresh.reduce((a, m) => a + m.bytes, 0);
    const drop = [...stale];
    while (used > Math.max(0, budget) && fresh.length) {
      const m = fresh.shift()!;
      drop.push(m);
      used -= m.bytes;
    }
    for (const m of drop) await this.delete(m.trackId);
  }
}
