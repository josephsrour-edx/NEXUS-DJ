/**
 * ID3v2.2 / 2.3 / 2.4 and ID3v1 parsers (from scratch, no dependencies).
 * Spec references: id3.org "ID3 tag version 2.3.0", "2.4.0-structure", "2.4.0-frames".
 */
import { ascii, clean, latin1, syncsafe, u16be, u24be, u32be, utf16, utf8 } from './bytes';
import { genreName, parseBpm, parseYear, popmToStars, type ParsedMetadata, type ParsedPicture } from './types';
import { parseKey } from '../keys';

export type Id3Fields = Omit<ParsedMetadata, 'format'>;

/** Bytes in the 10-byte ID3v2 header that give the total tag length (header + body + footer). */
export function id3v2TagLength(head: Uint8Array): number {
  if (head.length < 10 || ascii(head, 0, 3) !== 'ID3') return 0;
  const footer = head[5] & 0x10 ? 10 : 0;
  return 10 + syncsafe(head, 6) + footer;
}

/** Remove ID3 unsynchronisation (0xFF 0x00 -> 0xFF). */
export function deunsync(b: Uint8Array): Uint8Array {
  let n = 0;
  for (let i = 0; i < b.length - 1; i++) if (b[i] === 0xff && b[i + 1] === 0) n++;
  if (!n) return b;
  const out = new Uint8Array(b.length - n);
  let o = 0;
  for (let i = 0; i < b.length; i++) {
    out[o++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0) i++;
  }
  return out;
}

function decodeText(enc: number, b: Uint8Array): string {
  switch (enc) {
    case 0: return latin1(b);
    case 1: return utf16(b);
    case 2: return utf16(b, true);
    case 3: return utf8(b);
    default: return latin1(b);
  }
}

/** Find the end of a terminated string at `from` for the given encoding. Returns [end, next]. */
function termEnd(enc: number, b: Uint8Array, from: number): [number, number] {
  if (enc === 1 || enc === 2) {
    for (let i = from; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return [i, i + 2];
    return [b.length, b.length];
  }
  for (let i = from; i < b.length; i++) if (b[i] === 0) return [i, i + 1];
  return [b.length, b.length];
}

function textValues(data: Uint8Array): string[] {
  if (!data.length) return [];
  return decodeText(data[0], data.subarray(1)).split('\0').map((s) => s.trim()).filter(Boolean);
}

/** TCON: "(31)", "(31)Trance", "31", "Trance", "(4)(9)Eurodance", v2.4 null-separated values. */
export function parseGenreText(values: string[]): string {
  const out: string[] = [];
  for (const v of values) {
    let rest = v;
    const nums: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = /^\((\d+|RX|CR)\)/.exec(rest))) {
      if (m[1] === 'RX') nums.push('Remix');
      else if (m[1] === 'CR') nums.push('Cover');
      else { const g = genreName(+m[1]); if (g) nums.push(g); }
      rest = rest.slice(m[0].length);
    }
    rest = rest.trim();
    if (rest.startsWith('((')) rest = rest.slice(1);
    if (rest) {
      if (/^\d+$/.test(rest)) { const g = genreName(+rest); if (g) out.push(g); }
      else if (rest === 'RX') out.push('Remix');
      else if (rest === 'CR') out.push('Cover');
      else out.push(rest);
    } else out.push(...nums);
  }
  return [...new Set(out)].join(', ');
}

const V22_MAP: Record<string, string> = {
  TT2: 'TIT2', TP1: 'TPE1', TAL: 'TALB', TCO: 'TCON', TYE: 'TYER', TBP: 'TBPM', TKE: 'TKEY',
  COM: 'COMM', POP: 'POPM', PIC: 'PIC', TXX: 'TXXX', TDA: 'TDAT',
};

async function inflate(b: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream('deflate');
    const stream = new Blob([b as BlobPart]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch { return null; }
}

const validId = (b: Uint8Array, o: number, n: number) => {
  for (let i = 0; i < n; i++) {
    const c = b[o + i];
    if (!((c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39))) return false;
  }
  return true;
};

/**
 * Parse a complete ID3v2 tag (`tag` begins with "ID3"). Async only because
 * compressed frames are inflated with DecompressionStream.
 */
export async function parseId3v2(tag: Uint8Array): Promise<Id3Fields | null> {
  if (tag.length < 10 || ascii(tag, 0, 3) !== 'ID3') return null;
  const ver = tag[3];
  if (ver < 2 || ver > 4) return null;
  const flags = tag[5];
  const size = syncsafe(tag, 6);
  let body = tag.subarray(10, Math.min(tag.length, 10 + size));
  const tagUnsync = (flags & 0x80) !== 0;
  if (tagUnsync && ver < 4) body = deunsync(body);
  let pos = 0;
  if (flags & 0x40 && ver >= 3) {
    // Extended header: v2.3 size excludes itself; v2.4 syncsafe size includes itself.
    pos = ver === 3 ? 4 + u32be(body, 0) : syncsafe(body, 0);
  }
  const idLen = ver === 2 ? 3 : 4;
  const hdrLen = ver === 2 ? 6 : 10;
  const out: Id3Fields = { warnings: [] };
  const pictures: ParsedPicture[] = [];
  let comment: string | undefined;

  while (pos + hdrLen <= body.length) {
    if (body[pos] === 0) break; // padding
    if (!validId(body, pos, idLen)) { out.warnings!.push(`invalid frame id at ${pos}`); break; }
    let id = ascii(body, pos, idLen);
    let fsize: number;
    if (ver === 2) fsize = u24be(body, pos + 3);
    else if (ver === 3) fsize = u32be(body, pos + 4);
    else {
      fsize = syncsafe(body, pos + 4);
      // iTunes historically wrote plain (non-syncsafe) sizes in v2.4 tags.
      const raw = u32be(body, pos + 4);
      const hasHigh = (body[pos + 4] | body[pos + 5] | body[pos + 6] | body[pos + 7]) & 0x80;
      if (hasHigh) fsize = raw;
      else if (raw !== fsize) {
        const nSync = pos + 10 + fsize, nRaw = pos + 10 + raw;
        const okSync = nSync + 4 > body.length || body[nSync] === 0 || validId(body, nSync, 4);
        const okRaw = nRaw <= body.length && (nRaw + 4 > body.length || body[nRaw] === 0 || validId(body, nRaw, 4));
        if (!okSync && okRaw) fsize = raw;
      }
    }
    const fflags = ver === 2 ? 0 : u16be(body, pos + 8);
    const start = pos + hdrLen;
    pos = start + fsize;
    if (pos > body.length) { out.warnings!.push(`truncated frame ${id}`); break; }
    let data = body.subarray(start, start + fsize);
    if (ver === 2) id = V22_MAP[id] ?? id;

    if (ver === 3) {
      if (fflags & 0x0040) continue; // encrypted
      let skip = 0;
      const compressed = (fflags & 0x0080) !== 0;
      if (compressed) skip += 4;
      if (fflags & 0x0020) skip += 1;
      data = data.subarray(skip);
      if (compressed) { const d = await inflate(data); if (!d) continue; data = d; }
    } else if (ver === 4) {
      if (fflags & 0x0004) continue; // encrypted
      let skip = 0;
      if (fflags & 0x0040) skip += 1; // grouping id
      if (fflags & 0x0001) skip += 4; // data length indicator
      data = data.subarray(skip);
      if (fflags & 0x0002 || tagUnsync) data = deunsync(data);
      if (fflags & 0x0008) { const d = await inflate(data); if (!d) continue; data = d; }
    }
    if (!data.length) continue;

    try {
      switch (id) {
        case 'TIT2': out.title = textValues(data).join(' / '); break;
        case 'TPE1': out.artist = textValues(data).join(', '); break;
        case 'TALB': out.album = textValues(data).join(' / '); break;
        case 'TCON': out.genre = parseGenreText(textValues(data)); break;
        case 'TYER': case 'TDRC': case 'TORY': case 'TDOR': {
          const y = parseYear(textValues(data)[0]);
          if (y && (out.year == null || id === 'TDRC' || id === 'TYER')) out.year = y;
          break;
        }
        case 'TBPM': out.bpm = parseBpm(textValues(data)[0]); break;
        case 'TKEY': {
          const t = textValues(data)[0];
          if (t) { out.keyText = t; out.key = parseKey(t); }
          break;
        }
        case 'TXXX': {
          const enc = data[0];
          const [dEnd, vStart] = termEnd(enc, data, 1);
          const desc = clean(decodeText(enc, data.subarray(1, dEnd))).toUpperCase();
          const val = clean(decodeText(enc, data.subarray(vStart)));
          if ((desc === 'INITIALKEY' || desc === 'KEY') && !out.keyText) { out.keyText = val; out.key = parseKey(val); }
          if ((desc === 'BPM' || desc === 'TEMPO') && out.bpm == null) out.bpm = parseBpm(val);
          break;
        }
        case 'COMM': {
          const enc = data[0];
          const [dEnd, tStart] = termEnd(enc, data, 4);
          const desc = clean(decodeText(enc, data.subarray(4, dEnd)));
          const text = clean(decodeText(enc, data.subarray(tStart)));
          if (/^itun/i.test(desc)) break; // iTunNORM / iTunSMPB etc.
          if (comment === undefined || desc === '') comment = text;
          break;
        }
        case 'POPM': {
          const [, rStart] = termEnd(0, data, 0);
          if (rStart < data.length && out.rating === undefined) out.rating = popmToStars(data[rStart]);
          break;
        }
        case 'APIC': {
          const enc = data[0];
          const [mEnd, typePos] = termEnd(0, data, 1);
          const mime = latin1(data.subarray(1, mEnd)) || 'image/jpeg';
          const type = data[typePos];
          const [, dataStart] = termEnd(enc, data, typePos + 1);
          pictures.push({ mime: normaliseMime(mime), type, data: data.slice(dataStart) });
          break;
        }
        case 'PIC': {
          const enc = data[0];
          const fmt = ascii(data, 1, 3).toUpperCase();
          const type = data[4];
          const [, dataStart] = termEnd(enc, data, 5);
          pictures.push({ mime: fmt === 'PNG' ? 'image/png' : 'image/jpeg', type, data: data.slice(dataStart) });
          break;
        }
      }
    } catch (e) {
      out.warnings!.push(`frame ${id}: ${(e as Error).message}`);
    }
  }
  if (comment !== undefined) out.comment = comment;
  if (pictures.length) out.picture = pictures.find((p) => p.type === 3) ?? pictures[0];
  if (!out.warnings!.length) delete out.warnings;
  return out;
}

export function normaliseMime(m: string): string {
  const s = m.trim().toLowerCase();
  if (s === 'jpg' || s === 'image/jpg') return 'image/jpeg';
  if (s === 'png') return 'image/png';
  return s || 'image/jpeg';
}

/** ID3v1 / v1.1 (last 128 bytes of the file). */
export function parseId3v1(b: Uint8Array): Id3Fields | null {
  if (b.length < 128 || ascii(b, 0, 3) !== 'TAG') return null;
  const txt = (o: number, n: number) => clean(latin1(b.subarray(o, o + n)));
  const out: Id3Fields = {};
  const title = txt(3, 30), artist = txt(33, 30), album = txt(63, 30), year = txt(93, 4);
  const comment = b[125] === 0 && b[126] !== 0 ? txt(97, 28) : txt(97, 30);
  if (title) out.title = title;
  if (artist) out.artist = artist;
  if (album) out.album = album;
  const y = parseYear(year);
  if (y) out.year = y;
  if (comment) out.comment = comment;
  const g = genreName(b[127]);
  if (g) out.genre = g;
  return out;
}

/** Fill only the fields that `into` lacks. */
export function mergeMissing<T extends object>(into: T, from: Partial<T> | null | undefined): T {
  if (!from) return into;
  for (const k of Object.keys(from) as (keyof T)[]) {
    const cur = into[k] as unknown;
    if ((cur === undefined || cur === null || cur === '') && from[k] !== undefined) into[k] = from[k] as T[keyof T];
  }
  return into;
}
