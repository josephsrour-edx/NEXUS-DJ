/** Metadata entry point: detects the container (magic bytes, then extension) and dispatches. */
import { ascii, blobReader, bufferReader, type ByteReader } from './bytes';
import { id3v2TagLength } from './id3';
import { parseFlac } from './flac';
import { findFirstFrame, parseMp3 } from './mp3';
import { parseMp4 } from './mp4';
import { parseOgg } from './ogg';
import { parseAiff, parseWav } from './riff';
import type { ParsedMetadata } from './types';

export type { ParsedMetadata, ParsedPicture } from './types';
export { blobReader, bufferReader, type ByteReader } from './bytes';
export { parseId3v1, parseId3v2 } from './id3';
export { parseMp3 } from './mp3';
export { parseFlac } from './flac';
export { parseOgg } from './ogg';
export { parseMp4 } from './mp4';
export { parseWav, parseAiff } from './riff';

/** Extensions the library imports (lower case, without dot) -> canonical format. */
export const SUPPORTED_EXTENSIONS: Record<string, string> = {
  mp3: 'mp3', wav: 'wav', wave: 'wav', aiff: 'aiff', aif: 'aiff', aifc: 'aiff', flac: 'flac',
  m4a: 'm4a', aac: 'aac', mp4: 'm4a', ogg: 'ogg', oga: 'ogg', opus: 'opus',
};

export function extensionOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
}

export function isSupportedFile(name: string): boolean {
  return extensionOf(name) in SUPPORTED_EXTENSIONS;
}

export type Container = 'mp3' | 'flac' | 'ogg' | 'mp4' | 'wav' | 'aiff' | 'adts' | 'unknown';

/** Identify the container from the first bytes (ID3-prefixed FLAC/ADTS handled). */
export async function detectContainer(r: ByteReader, fileName = ''): Promise<Container> {
  const head = await r.read(0, 12);
  const s4 = ascii(head, 0, 4);
  if (s4 === 'fLaC') return 'flac';
  if (s4 === 'OggS') return 'ogg';
  if (s4 === 'RIFF' && ascii(head, 8, 4) === 'WAVE') return 'wav';
  if (s4 === 'FORM' && /^AIF[FC]$/.test(ascii(head, 8, 4))) return 'aiff';
  if (ascii(head, 4, 4) === 'ftyp') return 'mp4';
  const tagLen = id3v2TagLength(head);
  const after = await r.read(tagLen, 8 * 1024);
  if (tagLen && ascii(after, 0, 4) === 'fLaC') return 'flac';
  if (after.length >= 2 && after[0] === 0xff && (after[1] & 0xf6) === 0xf0) return 'adts';
  if (findFirstFrame(after)) return 'mp3';
  const ext = SUPPORTED_EXTENSIONS[extensionOf(fileName)];
  if (ext === 'mp3') return 'mp3';
  return 'unknown';
}

/** Parse tags + duration. Never throws: failures yield a minimal record with warnings. */
export async function parseMetadata(r: ByteReader, fileName = ''): Promise<ParsedMetadata> {
  const ext = SUPPORTED_EXTENSIONS[extensionOf(fileName)] ?? (extensionOf(fileName) || 'unknown');
  try {
    const c = await detectContainer(r, fileName);
    switch (c) {
      case 'mp3': return await parseMp3(r);
      case 'flac': return await parseFlac(r);
      case 'ogg': return await parseOgg(r);
      case 'mp4': { const m = await parseMp4(r); if (ext === 'aac' || ext === 'm4a') m.format = ext; return m; }
      case 'wav': return await parseWav(r);
      case 'aiff': return await parseAiff(r);
      case 'adts': {
        // Raw AAC: tags only from a leading ID3v2 (handled by the mp3 path), no cheap duration.
        const m = await parseMp3(r);
        return { ...m, format: 'aac', duration: null, bitrate: undefined, warnings: ['raw AAC: duration unknown until decode'] };
      }
      default: return { format: ext, warnings: ['unrecognised container'] };
    }
  } catch (e) {
    return { format: ext, warnings: [(e as Error).message] };
  }
}

export function parseBlobMetadata(blob: Blob, fileName = (blob as File).name ?? ''): Promise<ParsedMetadata> {
  return parseMetadata(blobReader(blob), fileName);
}

export function parseBufferMetadata(buf: ArrayBuffer | Uint8Array, fileName = ''): Promise<ParsedMetadata> {
  return parseMetadata(bufferReader(buf), fileName);
}
