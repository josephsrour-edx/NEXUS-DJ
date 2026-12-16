/**
 * Binary helpers shared by the metadata parsers. Parsers never need the whole
 * file: they ask a `ByteReader` for the slices they need.
 */

export interface ByteReader {
  readonly size: number;
  /** Returns up to `length` bytes starting at `offset` (shorter at EOF). */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** Reader over an in-memory buffer (tests, small files). */
export function bufferReader(buf: ArrayBuffer | Uint8Array): ByteReader {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return {
    size: u8.length,
    async read(offset, length) {
      const start = Math.max(0, Math.min(offset, u8.length));
      return u8.subarray(start, Math.min(u8.length, start + Math.max(0, length)));
    },
  };
}

/** Reader over a Blob/File: only the requested slice is loaded. */
export function blobReader(blob: Blob): ByteReader {
  return {
    size: blob.size,
    async read(offset, length) {
      const start = Math.max(0, Math.min(offset, blob.size));
      const end = Math.min(blob.size, start + Math.max(0, length));
      return new Uint8Array(await blob.slice(start, end).arrayBuffer());
    },
  };
}

export const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
export const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
export const u24be = (b: Uint8Array, o: number) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
export const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
export const u32le = (b: Uint8Array, o: number) => ((b[o + 3] << 24) >>> 0) + ((b[o + 2] << 16) | (b[o + 1] << 8) | b[o]);
export const u64be = (b: Uint8Array, o: number) => u32be(b, o) * 4294967296 + u32be(b, o + 4);
export const u64le = (b: Uint8Array, o: number) => u32le(b, o + 4) * 4294967296 + u32le(b, o);
/** ID3v2 "syncsafe" integer: 7 bits per byte. */
export const syncsafe = (b: Uint8Array, o: number) =>
  ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

export function ascii(b: Uint8Array, o: number, n: number): string {
  let s = '';
  for (let i = 0; i < n && o + i < b.length; i++) s += String.fromCharCode(b[o + i]);
  return s;
}

export function latin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

const utf8Dec = new TextDecoder('utf-8');
const utf16le = new TextDecoder('utf-16le');
const utf16be = new TextDecoder('utf-16be');
export const utf8 = (b: Uint8Array) => utf8Dec.decode(b);

/** Decode UTF-16 honouring a BOM (defaults to little endian when absent). */
export function utf16(b: Uint8Array, defaultBE = false): string {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return utf16le.decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return utf16be.decode(b.subarray(2));
  return (defaultBE ? utf16be : utf16le).decode(b);
}

/** Strip trailing NULs / whitespace. */
export const clean = (s: string) => s.replace(/\0+$/g, '').replace(/\0/g, '').trim();

export function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function indexOfBytes(hay: Uint8Array, needle: number[], from = 0): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** IEEE 754 80-bit extended (AIFF sample rate). */
export function float80(b: Uint8Array, o: number): number {
  const sign = b[o] & 0x80 ? -1 : 1;
  const exp = ((b[o] & 0x7f) << 8) | b[o + 1];
  const hi = u32be(b, o + 2);
  const lo = u32be(b, o + 6);
  if (exp === 0 && hi === 0 && lo === 0) return 0;
  if (exp === 0x7fff) return sign * Infinity;
  return sign * (hi * 2 ** (exp - 16383 - 31) + lo * 2 ** (exp - 16383 - 63));
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64R = new Int16Array(256).fill(-1);
for (let i = 0; i < 64; i++) B64R[B64.charCodeAt(i)] = i;
B64R['-'.charCodeAt(0)] = 62; B64R['_'.charCodeAt(0)] = 63;

export function toBase64(b: Uint8Array): string {
  const parts: string[] = [];
  let chunk = '';
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
    chunk += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    if (chunk.length > 8192) { parts.push(chunk); chunk = ''; }
  }
  if (i < b.length) {
    const n = (b[i] << 16) | ((i + 1 < b.length ? b[i + 1] : 0) << 8);
    chunk += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + '=';
  }
  parts.push(chunk);
  return parts.join('');
}

export function fromBase64(s: string): Uint8Array {
  const clean64 = s.replace(/[^A-Za-z0-9+/\-_]/g, '');
  const out = new Uint8Array(Math.floor((clean64.length * 3) / 4));
  let o = 0, acc = 0, bits = 0;
  for (let i = 0; i < clean64.length; i++) {
    const v = B64R[clean64.charCodeAt(i)];
    if (v < 0) continue;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 0xff; }
  }
  return out.subarray(0, o);
}
