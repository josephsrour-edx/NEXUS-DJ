/** FLAC (STREAMINFO, VORBIS_COMMENT, PICTURE) + Vorbis comment parsing shared with Ogg. */
import { ascii, fromBase64, u24be, u32be, u32le, utf8, type ByteReader } from './bytes';
import { id3v2TagLength } from './id3';
import { genreName, parseBpm, parseYear, type ParsedMetadata, type ParsedPicture } from './types';
import { parseKey } from '../keys';

/** Parse a Vorbis comment block (little-endian lengths). `b` starts at vendor length. */
export function parseVorbisComment(b: Uint8Array): Map<string, string[]> {
  const map = new Map<string, string[]>();
  let p = 0;
  if (b.length < 8) return map;
  const vlen = u32le(b, p); p += 4 + vlen;
  if (p + 4 > b.length) return map;
  const n = u32le(b, p); p += 4;
  for (let i = 0; i < n && p + 4 <= b.length; i++) {
    const len = u32le(b, p); p += 4;
    if (p + len > b.length) break;
    const s = utf8(b.subarray(p, p + len)); p += len;
    const eq = s.indexOf('=');
    if (eq <= 0) continue;
    const k = s.slice(0, eq).toUpperCase();
    const list = map.get(k) ?? [];
    list.push(s.slice(eq + 1));
    map.set(k, list);
  }
  return map;
}

/** FLAC PICTURE block body (also the payload of METADATA_BLOCK_PICTURE). */
export function parseFlacPicture(b: Uint8Array): ParsedPicture | null {
  if (b.length < 32) return null;
  let p = 0;
  const type = u32be(b, p); p += 4;
  const mlen = u32be(b, p); p += 4;
  const mime = ascii(b, p, mlen); p += mlen;
  const dlen = u32be(b, p); p += 4 + dlen;
  p += 16; // width, height, depth, colours
  const len = u32be(b, p); p += 4;
  if (p + len > b.length) return null;
  return { type, mime: mime || 'image/jpeg', data: b.slice(p, p + len) };
}

/** Map Vorbis comment fields onto ParsedMetadata. */
export function applyVorbisFields(out: ParsedMetadata, c: Map<string, string[]>): void {
  const first = (...keys: string[]) => { for (const k of keys) { const v = c.get(k); if (v && v[0]?.trim()) return v[0].trim(); } return undefined; };
  const all = (k: string) => (c.get(k) ?? []).map((s) => s.trim()).filter(Boolean);
  const title = first('TITLE'); if (title) out.title = title;
  const artists = all('ARTIST'); if (artists.length) out.artist = artists.join(', ');
  const album = first('ALBUM'); if (album) out.album = album;
  const genres = all('GENRE').map((g) => (/^\d+$/.test(g) ? genreName(+g) ?? g : g));
  if (genres.length) out.genre = genres.join(', ');
  const y = parseYear(first('DATE', 'YEAR', 'ORIGINALDATE')); if (y) out.year = y;
  const cm = first('COMMENT', 'DESCRIPTION'); if (cm) out.comment = cm;
  const bpm = parseBpm(first('BPM', 'TEMPO', 'TBPM')); if (bpm) out.bpm = bpm;
  const key = first('INITIALKEY', 'KEY', 'INITIAL_KEY');
  if (key) { out.keyText = key; out.key = parseKey(key); }
  const rating = first('RATING', 'FMPS_RATING');
  if (rating) {
    const n = parseFloat(rating);
    if (Number.isFinite(n)) out.rating = n <= 1 ? Math.round(n * 5) : n <= 5 ? Math.round(n) : Math.round(Math.min(100, n) / 20);
  }
  for (const pic of c.get('METADATA_BLOCK_PICTURE') ?? []) {
    const p = parseFlacPicture(fromBase64(pic));
    if (p && (!out.picture || p.type === 3)) out.picture = p;
  }
}

export async function parseFlac(r: ByteReader): Promise<ParsedMetadata> {
  const out: ParsedMetadata = { format: 'flac' };
  let p = id3v2TagLength(await r.read(0, 10)); // some taggers prepend ID3
  if (ascii(await r.read(p, 4), 0, 4) !== 'fLaC') throw new Error('not a FLAC stream');
  p += 4;
  const pictures: ParsedPicture[] = [];
  for (let guard = 0; guard < 128 && p + 4 <= r.size; guard++) {
    const h = await r.read(p, 4);
    const last = (h[0] & 0x80) !== 0;
    const type = h[0] & 0x7f;
    const len = u24be(h, 1);
    p += 4;
    if (type === 0 || type === 4 || type === 6) {
      const b = await r.read(p, len);
      if (type === 0 && b.length >= 18) {
        const sr = (b[10] << 12) | (b[11] << 4) | (b[12] >> 4);
        const ch = ((b[12] >> 1) & 7) + 1;
        const total = (b[13] & 0x0f) * 4294967296 + u32be(b, 14);
        out.sampleRate = sr;
        out.channels = ch;
        if (sr > 0 && total > 0) out.duration = total / sr;
      } else if (type === 4) {
        applyVorbisFields(out, parseVorbisComment(b));
      } else if (type === 6) {
        const pic = parseFlacPicture(b);
        if (pic) pictures.push(pic);
      }
    }
    p += len;
    if (last) break;
  }
  if (pictures.length) out.picture = pictures.find((x) => x.type === 3) ?? pictures[0];
  if (out.duration) out.bitrate = Math.round((r.size * 8) / out.duration / 1000);
  return out;
}
