/** MP4 / M4A atoms: moov/mvhd (duration) and moov/udta/meta/ilst (iTunes-style tags). */
import { ascii, latin1, u16be, u32be, u64be, utf8, type ByteReader } from './bytes';
import { genreName, parseBpm, parseYear, type ParsedMetadata } from './types';
import { parseKey } from '../keys';

const MAX_META_BYTES = 32 * 1024 * 1024;

interface Box { type: string; start: number; dataStart: number; end: number }

/** Iterate boxes of a reader region without loading their payloads. */
async function readBoxes(r: ByteReader, start: number, end: number): Promise<Box[]> {
  const boxes: Box[] = [];
  let pos = start;
  while (pos + 8 <= end && boxes.length < 4096) {
    const h = await r.read(pos, 16);
    let size = u32be(h, 0);
    const type = latin1(h.subarray(4, 8));
    let hdr = 8;
    if (size === 1) { size = u64be(h, 8); hdr = 16; } else if (size === 0) size = end - pos;
    if (size < hdr) break;
    boxes.push({ type, start: pos, dataStart: pos + hdr, end: Math.min(end, pos + size) });
    pos += size;
  }
  return boxes;
}

/** Same as readBoxes for an in-memory buffer. */
function bufBoxes(b: Uint8Array, start = 0, end = b.length): Box[] {
  const boxes: Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = u32be(b, pos);
    const type = latin1(b.subarray(pos + 4, pos + 8));
    let hdr = 8;
    if (size === 1) { size = u64be(b, pos + 8); hdr = 16; } else if (size === 0) size = end - pos;
    if (size < hdr) break;
    boxes.push({ type, start: pos, dataStart: pos + hdr, end: Math.min(end, pos + size) });
    pos += size;
  }
  return boxes;
}

/** Parse the payload of a 'meta' box (with or without the full-box version header). */
export function parseIlstFromMeta(meta: Uint8Array, out: ParsedMetadata): void {
  // ISO 'meta' is a FullBox (4 bytes version/flags); QuickTime 'meta' is not.
  const start = ascii(meta, 4, 4) === 'hdlr' ? 0 : 4;
  const ilst = bufBoxes(meta, start).find((b) => b.type === 'ilst');
  if (!ilst) return;
  for (const item of bufBoxes(meta, ilst.dataStart, ilst.end)) {
    const kids = bufBoxes(meta, item.dataStart, item.end);
    const dataBox = kids.find((k) => k.type === 'data');
    if (!dataBox || dataBox.end - dataBox.dataStart < 8) continue;
    const kind = u32be(meta, dataBox.dataStart) & 0xffffff;
    const val = meta.subarray(dataBox.dataStart + 8, dataBox.end);
    const text = () => utf8(val).replace(/\0+$/, '').trim();
    switch (item.type) {
      case '©nam': out.title = text(); break;
      case '©ART': out.artist = text(); break;
      case '©alb': out.album = text(); break;
      case '©gen': out.genre = text(); break;
      case 'gnre': if (val.length >= 2 && !out.genre) out.genre = genreName(u16be(val, 0) - 1); break;
      case '©day': out.year = parseYear(text()); break;
      case '©cmt': out.comment = text(); break;
      case 'tmpo': if (val.length >= 2) out.bpm = parseBpm(u16be(val, 0)) ?? null; break;
      case 'covr': {
        const mime = kind === 14 ? 'image/png' : kind === 27 ? 'image/bmp' : 'image/jpeg';
        if (!out.picture && val.length) out.picture = { mime, data: val.slice(), type: 3 };
        break;
      }
      case '----': {
        const nameBox = kids.find((k) => k.type === 'name');
        if (!nameBox) break;
        const name = utf8(meta.subarray(nameBox.dataStart + 4, nameBox.end)).toUpperCase();
        if (name === 'INITIALKEY' || name === 'KEY') { out.keyText = text(); out.key = parseKey(out.keyText); }
        else if ((name === 'BPM' || name === 'TEMPO') && out.bpm == null) out.bpm = parseBpm(text());
        break;
      }
    }
  }
}

export async function parseMp4(r: ByteReader): Promise<ParsedMetadata> {
  const out: ParsedMetadata = { format: 'm4a' };
  const top = await readBoxes(r, 0, r.size);
  if (!top.some((b) => b.type === 'ftyp' || b.type === 'moov')) throw new Error('not an MP4 file');
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) { (out.warnings ??= []).push('no moov atom'); return out; }
  const kids = await readBoxes(r, moov.dataStart, moov.end);
  const mvhd = kids.find((b) => b.type === 'mvhd');
  if (mvhd) {
    const m = await r.read(mvhd.dataStart, 32);
    const v1 = m[0] === 1;
    const scale = v1 ? u32be(m, 20) : u32be(m, 12);
    const dur = v1 ? u64be(m, 24) : u32be(m, 16);
    if (scale > 0) out.duration = dur / scale;
  }
  const metas: Box[] = kids.filter((b) => b.type === 'meta');
  const udta = kids.find((b) => b.type === 'udta');
  if (udta) metas.unshift(...(await readBoxes(r, udta.dataStart, udta.end)).filter((b) => b.type === 'meta'));
  for (const mb of metas) {
    if (mb.end - mb.dataStart > MAX_META_BYTES) continue;
    parseIlstFromMeta(await r.read(mb.dataStart, mb.end - mb.dataStart), out);
    if (out.title || out.artist) break;
  }
  if (out.duration) out.bitrate = Math.round((r.size * 8) / out.duration / 1000);
  return out;
}
