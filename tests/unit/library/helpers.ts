import 'fake-indexeddb/auto';
import type { TrackRecord } from '../../../src/core/types';
import { createLibrary } from '../../../src/library/index';
import type { LibraryOptions } from '../../../src/library/library';
import { PNG, apic, cat, frame23, id3Tag, mp3Frames, txt } from './fixtures';

let n = 0;
export function newLib(opts: LibraryOptions = {}) {
  return createLibrary({ dbName: `test-lib-${process.pid}-${++n}-${Math.random()}`, autoBackup: false, ...opts });
}

export function mp3Bytes(title: string, artist: string, extra: Uint8Array[] = [], frames = 30): Uint8Array {
  return cat(id3Tag(3, [frame23('TIT2', txt(title, 0)), frame23('TPE1', txt(artist, 1)), ...extra]), mp3Frames(frames));
}

export function mp3File(name: string, title: string, artist: string, opts: { bpm?: string; key?: string; art?: boolean; frames?: number } = {}): File {
  const extra: Uint8Array[] = [];
  if (opts.bpm) extra.push(frame23('TBPM', txt(opts.bpm, 0)));
  if (opts.key) extra.push(frame23('TKEY', txt(opts.key, 0)));
  if (opts.art) extra.push(frame23('APIC', apic('image/png', 3, PNG)));
  return new File([mp3Bytes(title, artist, extra, opts.frames) as BlobPart], name, { type: 'audio/mpeg', lastModified: 1_700_000_000_000 });
}

/** Minimal FileSystemFileHandle stand-in (methods live on the prototype so the instance is structured-cloneable). */
export class FakeFileHandle {
  readonly kind = 'file' as const;
  gone = false;
  permission: PermissionState = 'granted';
  constructor(public name: string, public file: File) {}
  async getFile(): Promise<File> {
    if (this.gone) throw new DOMException('A requested file or directory could not be found', 'NotFoundError');
    return this.file;
  }
  async queryPermission(): Promise<PermissionState> { return this.permission; }
  async requestPermission(): Promise<PermissionState> { this.permission = 'granted'; return 'granted'; }
  async isSameEntry(o: unknown): Promise<boolean> { return o === this; }
}

export class FakeDirHandle {
  readonly kind = 'directory' as const;
  permission: PermissionState = 'granted';
  constructor(public name: string, public children: (FakeFileHandle | FakeDirHandle)[]) {}
  async *values() { for (const c of this.children) yield c; }
  async queryPermission(): Promise<PermissionState> { return this.permission; }
  async requestPermission(): Promise<PermissionState> { this.permission = 'granted'; return 'granted'; }
  async isSameEntry(o: unknown): Promise<boolean> { return o === this; }
}

export const asFileHandle = (h: FakeFileHandle) => h as unknown as FileSystemFileHandle;
export const asDirHandle = (h: FakeDirHandle) => h as unknown as FileSystemDirectoryHandle;

export function synth(i: number, patch: Partial<TrackRecord> = {}): TrackRecord {
  return {
    id: `t${i}`, source: { kind: 'native', path: `/music/${i}.mp3` },
    title: `Title ${i}`, artist: `Artist ${i % 100}`, album: `Album ${i % 500}`, genre: ['House', 'Techno', 'Disco', 'Trance'][i % 4],
    year: 1990 + (i % 30), comment: '', rating: i % 6, colorTag: null, bpm: 90 + (i % 60), key: { tonic: i % 12, mode: i % 2 ? 'minor' : 'major' },
    duration: 180 + (i % 120), artworkId: null, fileName: `${i}.mp3`, fileSize: 1000 + i, fileLastModified: 0,
    fingerprint: `fp${i}`, format: 'mp3', addedAt: 1_600_000_000_000 + i * 1000, lastPlayedAt: null, playCount: 0,
    analysisStatus: 'none', missing: false, ...patch,
  };
}
