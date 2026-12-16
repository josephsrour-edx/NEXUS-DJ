/**
 * Crash-safe recording storage: own IndexedDB database `nexus-dj-recorder`.
 * Chunks are appended while recording; an unfinished session can be
 * rebuilt after a crash (WAV header recomputed from the stored byte count).
 */
import type { RecordFormat } from '../core/types';

export const RECORDER_DB = 'nexus-dj-recorder';

export interface RecSession {
  id: string;
  startedAt: number;
  format: RecordFormat;
  sampleRate: number;
  channels: number;
  fileName: string;
  /** Payload bytes stored (excluding WAV header). */
  bytes: number;
  chunks: number;
  finished: boolean;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
function done(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
}

export class RecorderStore {
  private db: Promise<IDBDatabase> | null = null;
  constructor(private factory: IDBFactory | null = typeof indexedDB !== 'undefined' ? indexedDB : null) {}

  private open(): Promise<IDBDatabase> {
    if (!this.factory) return Promise.reject(new Error('IndexedDB unavailable'));
    if (!this.db) {
      const f = this.factory;
      this.db = new Promise((res, rej) => {
        const r = f.open(RECORDER_DB, 1);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: ['sessionId', 'index'] });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    }
    return this.db;
  }

  async create(s: RecSession): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('sessions', 'readwrite');
    tx.objectStore('sessions').put(s);
    await done(tx);
  }

  /** Append one chunk and update the session's byte count atomically. */
  async append(id: string, index: number, data: Uint8Array): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(['sessions', 'chunks'], 'readwrite');
    const copy = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer;
    tx.objectStore('chunks').put({ sessionId: id, index, data: copy });
    const ss = tx.objectStore('sessions');
    const s = await req(ss.get(id) as IDBRequest<RecSession | undefined>);
    if (s) { s.bytes += data.byteLength; s.chunks = Math.max(s.chunks, index + 1); ss.put(s); }
    await done(tx);
  }

  async get(id: string): Promise<RecSession | undefined> {
    const db = await this.open();
    return req(db.transaction('sessions').objectStore('sessions').get(id) as IDBRequest<RecSession | undefined>);
  }

  async list(): Promise<RecSession[]> {
    const db = await this.open();
    return req(db.transaction('sessions').objectStore('sessions').getAll() as IDBRequest<RecSession[]>);
  }

  async setFinished(id: string, finished: boolean): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('sessions', 'readwrite');
    const st = tx.objectStore('sessions');
    const s = await req(st.get(id) as IDBRequest<RecSession | undefined>);
    if (s) { s.finished = finished; st.put(s); }
    await done(tx);
  }

  /** All chunk payloads in order. */
  async chunks(id: string): Promise<ArrayBuffer[]> {
    const db = await this.open();
    const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
    const rows = await req(db.transaction('chunks').objectStore('chunks').getAll(range) as IDBRequest<{ index: number; data: ArrayBuffer }[]>);
    rows.sort((a, b) => a.index - b.index);
    return rows.map((r) => r.data);
  }

  async delete(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(['sessions', 'chunks'], 'readwrite');
    tx.objectStore('sessions').delete(id);
    tx.objectStore('chunks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    await done(tx);
  }

  close(): void {
    void this.db?.then((d) => d.close());
    this.db = null;
  }
}
