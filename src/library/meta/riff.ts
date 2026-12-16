/** RIFF WAVE (fmt, data, LIST/INFO, id3 chunk) and AIFF/AIFC (COMM, NAME/AUTH/ANNO, ID3 chunk). */
import { ascii, clean, float80, latin1, u16be, u16le, u32be, u32le, utf8, type ByteReader } from './bytes';
import { mergeMissing, parseId3v2 } from './id3';
import { genreName, parseYear, type ParsedMetadata } from './types';

const MAX_CHUNK = 32 * 1024 * 1024;

interface Chunk { id: string; start: number; size: number }

async function chunks(r: ByteReader, from: number, le: boolean): Promise<Chunk[]> {
  const list: Chunk[] = [];
  let p = from;
  while (p + 8 <= r.size && list.length < 1024) {
    const h = await r.read(p, 8);
    const id = ascii(h, 0, 4);
    const size = le ? u32le(h, 4) : u32be(h, 4);
    list.push({ id, start: p + 8, size });
    p += 8 + size + (size & 1);
  }
  return list;
}

/** Text from a WAV INFO entry: usually Latin-1/ANSI, frequently UTF-8 in practice. */
function infoText(b: Uint8Array): string {
  try { return clean(new TextDecoder('utf-8', { fatal: true }).decode(b)); } catch { return clean(latin1(b)); }
}

export function parseInfoList(b: Uint8Array, out: ParsedMetadata): void {
  // b = LIST chunk payload, starting with list type
  if (ascii(b, 0, 4) !== 'INFO') return;
  let p = 4;
  while (p + 8 <= b.length) {
    const id = ascii(b, p, 4);
    const size = u32le(b, p + 4);
    const v = infoText(b.subarray(p + 8, p + 8 + size));
    p += 8 + size + (size & 1);
    if (!v) continue;
    switch (id) {
      case 'INAM': out.title = v; break;
      case 'IART': out.artist = v; break;
      case 'IPRD': out.album = v; break;
      case 'IGNR': out.genre = /^\d+$/.test(v) ? genreName(+v) ?? v : v; break;
      case 'ICRD': out.year = parseYear(v); break;
      case 'ICMT': out.comment = v; break;
    }
  }
}

export async function parseWav(r: ByteReader): Promise<ParsedMetadata> {
  const out: ParsedMetadata = { format: 'wav' };
  const h = await r.read(0, 12);
  if (ascii(h, 0, 4) !== 'RIFF' || ascii(h, 8, 4) !== 'WAVE') throw new Error('not a RIFF WAVE file');
  let byteRate = 0, dataSize = 0;
  let id3: ParsedMetadata | null = null;
  for (const c of await chunks(r, 12, true)) {
    if (c.id === 'fmt ') {
      const f = await r.read(c.start, 16);
      out.channels = u16le(f, 2);
      out.sampleRate = u32le(f, 4);
      byteRate = u32le(f, 8);
    } else if (c.id === 'data') {
      // A truncated/streamed file may claim more than is there.
      dataSize = Math.min(c.size, r.size - c.start);
    } else if (c.id === 'LIST' && c.size <= MAX_CHUNK) {
      parseInfoList(await r.read(c.start, c.size), out);
    } else if ((c.id === 'id3 ' || c.id === 'ID3 ') && c.size <= MAX_CHUNK) {
      id3 = { format: 'wav', ...(await parseId3v2(await r.read(c.start, c.size))) };
    }
  }
  if (byteRate > 0 && dataSize > 0) {
    out.duration = dataSize / byteRate;
    out.bitrate = Math.round((byteRate * 8) / 1000);
  }
  // ID3 (richer: bpm, key, artwork) wins over INFO.
  if (id3) { const info = { ...out }; Object.assign(out, id3, { format: 'wav' }); mergeMissing(out, info); }
  return out;
}

export async function parseAiff(r: ByteReader): Promise<ParsedMetadata> {
  const out: ParsedMetadata = { format: 'aiff' };
  const h = await r.read(0, 12);
  const form = ascii(h, 8, 4);
  if (ascii(h, 0, 4) !== 'FORM' || (form !== 'AIFF' && form !== 'AIFC')) throw new Error('not an AIFF file');
  let id3: ParsedMetadata | null = null;
  for (const c of await chunks(r, 12, false)) {
    if (c.id === 'COMM') {
      const b = await r.read(c.start, 18);
      out.channels = u16be(b, 0);
      const frames = u32be(b, 2);
      const sr = float80(b, 8);
      out.sampleRate = Math.round(sr);
      if (sr > 0) out.duration = frames / sr;
      const bits = u16be(b, 6);
      if (form === 'AIFF') out.bitrate = Math.round((sr * bits * out.channels) / 1000);
    } else if ((c.id === 'ID3 ' || c.id === 'id3 ') && c.size <= MAX_CHUNK) {
      id3 = { format: 'aiff', ...(await parseId3v2(await r.read(c.start, c.size))) };
    } else if ((c.id === 'NAME' || c.id === 'AUTH' || c.id === 'ANNO') && c.size <= 65536) {
      const t = clean(utf8(await r.read(c.start, c.size)));
      if (c.id === 'NAME') out.title = t;
      else if (c.id === 'AUTH') out.artist = t;
      else out.comment = t;
    }
  }
  if (id3) { const base = { ...out }; Object.assign(out, id3, { format: 'aiff' }); mergeMissing(out, base); }
  return out;
}
