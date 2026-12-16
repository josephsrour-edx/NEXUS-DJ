/** Ogg Vorbis / Opus: identification header, comment header, duration from last granule position. */
import { ascii, concat, u16le, u32le, type ByteReader } from './bytes';
import { applyVorbisFields, parseVorbisComment } from './flac';
import type { ParsedMetadata } from './types';

const MAX_HEADER_BYTES = 16 * 1024 * 1024;

export async function parseOgg(r: ByteReader): Promise<ParsedMetadata> {
  const out: ParsedMetadata = { format: 'ogg' };
  const packets: Uint8Array[] = [];
  let cur: Uint8Array[] = [];
  let serial: number | null = null;
  let off = 0;
  while (packets.length < 2 && off + 27 <= r.size && off < MAX_HEADER_BYTES) {
    const h = await r.read(off, 27);
    if (ascii(h, 0, 4) !== 'OggS') throw new Error(`bad Ogg page at ${off}`);
    const nseg = h[26];
    const lacing = await r.read(off + 27, nseg);
    let bodyLen = 0;
    for (let i = 0; i < nseg; i++) bodyLen += lacing[i];
    const pageSerial = u32le(h, 14);
    const body = await r.read(off + 27 + nseg, bodyLen);
    off += 27 + nseg + bodyLen;
    if (serial === null) serial = pageSerial;
    if (pageSerial !== serial) continue; // other multiplexed stream
    let p = 0;
    for (let i = 0; i < nseg; i++) {
      cur.push(body.subarray(p, p + lacing[i]));
      p += lacing[i];
      if (lacing[i] < 255) {
        packets.push(concat(cur));
        cur = [];
        if (packets.length >= 2) break;
      }
    }
  }
  if (!packets.length) throw new Error('no Ogg packets');
  const id = packets[0];
  let rate = 0, preskip = 0;
  if (ascii(id, 0, 7) === '\x01vorbis') {
    out.format = 'ogg';
    out.channels = id[11];
    rate = u32le(id, 12);
    out.sampleRate = rate;
  } else if (ascii(id, 0, 8) === 'OpusHead') {
    out.format = 'opus';
    out.channels = id[9];
    preskip = u16le(id, 10);
    rate = 48000; // Opus granule positions are always 48 kHz
    out.sampleRate = u32le(id, 12) || 48000;
  } else {
    (out.warnings ??= []).push('unsupported Ogg codec');
  }
  const tags = packets[1];
  if (tags) {
    if (ascii(tags, 0, 7) === '\x03vorbis') applyVorbisFields(out, parseVorbisComment(tags.subarray(7)));
    else if (ascii(tags, 0, 8) === 'OpusTags') applyVorbisFields(out, parseVorbisComment(tags.subarray(8)));
  }
  // Duration: granule position of the last page of our stream.
  if (rate > 0) {
    const tailLen = Math.min(r.size, 65536 + 27);
    const tail = await r.read(r.size - tailLen, tailLen);
    for (let i = tail.length - 27; i >= 0; i--) {
      if (tail[i] !== 0x4f || ascii(tail, i, 4) !== 'OggS') continue;
      if (serial !== null && u32le(tail, i + 14) !== serial) continue;
      const lo = u32le(tail, i + 6), hi = u32le(tail, i + 10);
      if (hi === 0xffffffff) continue; // -1: no packet ends on this page
      const granule = hi * 4294967296 + lo;
      out.duration = Math.max(0, granule - preskip) / rate;
      break;
    }
  }
  if (out.duration) out.bitrate = Math.round((r.size * 8) / out.duration / 1000);
  return out;
}
