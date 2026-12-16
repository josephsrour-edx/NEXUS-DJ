// NEXUS DJ QA — dependency-free audio container writers/readers (Node + browser safe).
// Used by tests/fixtures/generate.mjs, tests/unit/qa and (via fetch) e2e helpers.
// Writers: WAV (PCM 16/24, float 32, LIST/INFO + "id3 " chunk), AIFF (PCM 16/24, NAME/AUTH + "ID3 " chunk),
// FLAC (VERBATIM subframes, Vorbis comments, optional PICTURE), ID3v2.3, PNG (needs a deflate fn).
// Readers: parseWav, parseAiff, parseFlac, parseId3v2.

const te = new TextEncoder();

// ───────────── small byte builder ─────────────
class Bytes {
  constructor(cap = 1024) { this.buf = new Uint8Array(cap); this.len = 0; }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let c = this.buf.length * 2; while (c < this.len + n) c *= 2;
    const b = new Uint8Array(c); b.set(this.buf.subarray(0, this.len)); this.buf = b;
  }
  u8(v) { this.ensure(1); this.buf[this.len++] = v & 0xff; return this; }
  bytes(a) { this.ensure(a.length); this.buf.set(a, this.len); this.len += a.length; return this; }
  str(s) { return this.bytes(te.encode(s)); }
  latin1(s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i) & 0xff); return this; }
  u16le(v) { return this.u8(v).u8(v >>> 8); }
  u32le(v) { return this.u8(v).u8(v >>> 8).u8(v >>> 16).u8(v >>> 24); }
  u16be(v) { return this.u8(v >>> 8).u8(v); }
  u24be(v) { return this.u8(v >>> 16).u8(v >>> 8).u8(v); }
  u32be(v) { return this.u8(v >>> 24).u8(v >>> 16).u8(v >>> 8).u8(v); }
  out() { return this.buf.slice(0, this.len); }
}

function clamp1(x) { return x > 1 ? 1 : x < -1 ? -1 : x; }
/** Float → signed int with symmetric scaling (x * (2^(b-1) - 1)), rounding. */
function toInt(x, bits) { const m = 2 ** (bits - 1) - 1; return Math.round(clamp1(x) * m); }

// ───────────── ID3v2.3 ─────────────
function syncsafe(n) { return [(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f]; }
function utf16WithBom(s) {
  const b = new Bytes(); b.u8(0xff).u8(0xfe);
  for (let i = 0; i < s.length; i++) b.u16le(s.charCodeAt(i));
  return b.out();
}
function isLatin1(s) { return /^[\x00-\xff]*$/.test(s); }

/**
 * Build an ID3v2.3 tag. `tags` keys are frame ids (TIT2, TPE1, TALB, TCON, TYER, TBPM, TKEY, TRCK, COMM)
 * or friendly names (title, artist, album, genre, year, bpm, key, comment, track).
 * `picture` = { mime, data: Uint8Array, type?: 3 }.
 */
export function buildId3v23(tags, picture) {
  const alias = { title: 'TIT2', artist: 'TPE1', album: 'TALB', genre: 'TCON', year: 'TYER', bpm: 'TBPM', key: 'TKEY', track: 'TRCK', comment: 'COMM' };
  const frames = new Bytes();
  for (const [k, v] of Object.entries(tags)) {
    if (v == null) continue;
    const id = alias[k] ?? k;
    const text = String(v);
    const body = new Bytes();
    const enc = isLatin1(text) ? 0 : 1;
    body.u8(enc);
    if (id === 'COMM') { body.latin1('eng'); if (enc) body.bytes(utf16WithBom('')).u16le(0); else body.u8(0); }
    if (enc) body.bytes(utf16WithBom(text)); else body.latin1(text);
    const d = body.out();
    frames.latin1(id).u32be(d.length).u16be(0).bytes(d);
  }
  if (picture) {
    const body = new Bytes();
    body.u8(0).latin1(picture.mime).u8(0).u8(picture.type ?? 3).latin1('cover').u8(0).bytes(picture.data);
    const d = body.out();
    frames.latin1('APIC').u32be(d.length).u16be(0).bytes(d);
  }
  const f = frames.out();
  const pad = 64; // padding, like real taggers
  const out = new Bytes(f.length + 10 + pad);
  out.latin1('ID3').u8(3).u8(0).u8(0).bytes(syncsafe(f.length + pad)).bytes(f).bytes(new Uint8Array(pad));
  return out.out();
}

/** Parse ID3v2.2/2.3/2.4 text frames (+ APIC presence). Returns null if no tag at `offset`. */
export function parseId3v2(bytes, offset = 0) {
  const b = bytes;
  if (b[offset] !== 0x49 || b[offset + 1] !== 0x44 || b[offset + 2] !== 0x33) return null;
  const ver = b[offset + 3];
  const flags = b[offset + 5];
  const size = (b[offset + 6] << 21) | (b[offset + 7] << 14) | (b[offset + 8] << 7) | b[offset + 9];
  let p = offset + 10;
  const end = p + size;
  if (flags & 0x40) { // extended header
    const ext = ver === 4 ? ((b[p] << 21) | (b[p + 1] << 14) | (b[p + 2] << 7) | b[p + 3]) : ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) + 4;
    p += ext;
  }
  const frames = {};
  let picture = null;
  const idLen = ver === 2 ? 3 : 4;
  while (p + idLen * 2 < end) {
    const id = String.fromCharCode(...b.subarray(p, p + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    let sz;
    if (ver === 2) { sz = (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5]; p += 6; }
    else if (ver === 4) { sz = (b[p + 4] << 21) | (b[p + 5] << 14) | (b[p + 6] << 7) | b[p + 7]; p += 10; }
    else { sz = ((b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]) >>> 0; p += 10; }
    const d = b.subarray(p, p + sz);
    p += sz;
    if (id === 'APIC' || id === 'PIC') { picture = { bytes: sz }; continue; }
    if (id[0] !== 'T' && id !== 'COMM' && id !== 'COM') continue;
    let body = d;
    if (id === 'COMM' || id === 'COM') { // enc, lang(3), desc\0, text
      const enc = d[0]; let q = 4;
      if (enc === 1 || enc === 2) { while (q + 1 < d.length && !(d[q] === 0 && d[q + 1] === 0)) q += 2; q += 2; }
      else { while (q < d.length && d[q] !== 0) q++; q++; }
      body = new Uint8Array(d.length - q + 1); body[0] = enc; body.set(d.subarray(q), 1);
    }
    let key = id;
    if (id === 'TXXX') { // enc desc\0 value
      const s = decodeId3Text(body).split('\u0000');
      key = 'TXXX:' + s[0]; frames[key] = s.slice(1).join('');
      continue;
    }
    frames[key] = decodeId3Text(body).replace(/\u0000+$/, '');
  }
  return { version: ver, size: size + 10, frames, picture };
}
function decodeId3Text(d) {
  const enc = d[0]; const s = d.subarray(1);
  if (enc === 0) return String.fromCharCode(...s);
  if (enc === 3) return new TextDecoder('utf-8').decode(s);
  if (enc === 1) {
    let le = true, q = 0; if (s[0] === 0xfe && s[1] === 0xff) { le = false; q = 2; } else if (s[0] === 0xff && s[1] === 0xfe) q = 2;
    let out = '';
    for (; q + 1 < s.length; q += 2) {
      const c = le ? s[q] | (s[q + 1] << 8) : (s[q] << 8) | s[q + 1];
      if (c === 0 && q + 3 >= s.length) break;
      out += String.fromCharCode(c);
    }
    return out.replace(/\u0000﻿|﻿/g, '\u0000');
  }
  if (enc === 2) { let out = ''; for (let q = 0; q + 1 < s.length; q += 2) out += String.fromCharCode((s[q] << 8) | s[q + 1]); return out; }
  return '';
}

// ───────────── WAV ─────────────
/**
 * @param {Float32Array[]} channels de-interleaved -1..1
 * @param {{sampleRate:number,bits?:16|24|32,float?:boolean,info?:Record<string,string>,id3?:Uint8Array}} o
 * info keys: INAM title, IART artist, IPRD album, IGNR genre, ICRD year, ICMT comment, ITRK track
 */
export function writeWav(channels, o) {
  const nch = channels.length, frames = channels[0].length;
  const float = !!o.float; const bits = float ? 32 : (o.bits ?? 16);
  const bps = bits / 8; const dataBytes = frames * nch * bps;
  const b = new Bytes(dataBytes + 1024);
  b.latin1('RIFF').u32le(0).latin1('WAVE');
  b.latin1('fmt ').u32le(16).u16le(float ? 3 : 1).u16le(nch).u32le(o.sampleRate)
    .u32le(o.sampleRate * nch * bps).u16le(nch * bps).u16le(bits);
  if (float) b.latin1('fact').u32le(4).u32le(frames);
  b.latin1('data').u32le(dataBytes);
  b.ensure(dataBytes);
  const dv = new DataView(b.buf.buffer);
  let p = b.len;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < nch; c++) {
      const x = channels[c][i];
      if (float) { dv.setFloat32(p, x, true); p += 4; }
      else if (bits === 16) { dv.setInt16(p, toInt(x, 16), true); p += 2; }
      else { const v = toInt(x, 24); b.buf[p] = v & 0xff; b.buf[p + 1] = (v >> 8) & 0xff; b.buf[p + 2] = (v >> 16) & 0xff; p += 3; }
    }
  }
  b.len = p;
  if (dataBytes & 1) b.u8(0);
  if (o.info && Object.keys(o.info).length) {
    const l = new Bytes(); l.latin1('INFO');
    for (const [k, v] of Object.entries(o.info)) {
      const s = te.encode(v + '\u0000');
      l.latin1(k).u32le(s.length).bytes(s); if (s.length & 1) l.u8(0);
    }
    const lb = l.out(); b.latin1('LIST').u32le(lb.length).bytes(lb);
  }
  if (o.id3) { b.latin1('id3 ').u32le(o.id3.length).bytes(o.id3); if (o.id3.length & 1) b.u8(0); }
  const out = b.out();
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

/** Parse a WAV. decode=true also returns Float32Array channels. Throws on malformed headers. */
export function parseWav(bytes, { decode = false } = {}) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const id = (p) => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
  if (id(0) !== 'RIFF' || id(8) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  const riffSize = dv.getUint32(4, true);
  const res = { container: 'wav', riffSize, chunks: [], info: {}, id3: null, fmt: null, dataOffset: -1, dataBytes: 0 };
  let p = 12;
  while (p + 8 <= bytes.length) {
    const cid = id(p); const sz = dv.getUint32(p + 4, true); const body = p + 8;
    res.chunks.push(cid);
    if (cid === 'fmt ') {
      res.fmt = { format: dv.getUint16(body, true), channels: dv.getUint16(body + 2, true), sampleRate: dv.getUint32(body + 4, true), byteRate: dv.getUint32(body + 8, true), blockAlign: dv.getUint16(body + 12, true), bits: dv.getUint16(body + 14, true) };
      if (res.fmt.format === 0xfffe && sz >= 40) res.fmt.subFormat = dv.getUint16(body + 24, true);
    } else if (cid === 'data') {
      res.dataOffset = body; res.dataBytes = Math.min(sz, bytes.length - body);
      res.truncated = sz > bytes.length - body;
    } else if (cid === 'LIST' && id(body) === 'INFO') {
      let q = body + 4;
      while (q + 8 <= body + sz) {
        const k = id(q); const n = dv.getUint32(q + 4, true);
        res.info[k] = new TextDecoder().decode(bytes.subarray(q + 8, q + 8 + n)).replace(/\u0000+$/, '');
        q += 8 + n + (n & 1);
      }
    } else if (cid === 'id3 ' || cid === 'ID3 ') {
      res.id3 = parseId3v2(bytes, body);
    }
    p = body + sz + (sz & 1);
  }
  if (!res.fmt) throw new Error('missing fmt chunk');
  if (res.dataOffset < 0) throw new Error('missing data chunk');
  const f = res.fmt;
  const fmtCode = f.format === 0xfffe ? f.subFormat : f.format;
  res.float = fmtCode === 3;
  res.frames = Math.floor(res.dataBytes / f.blockAlign);
  res.duration = res.frames / f.sampleRate;
  if (decode) {
    const ch = Array.from({ length: f.channels }, () => new Float32Array(res.frames));
    const bps = f.bits / 8;
    let q = res.dataOffset;
    for (let i = 0; i < res.frames; i++) {
      for (let c = 0; c < f.channels; c++) {
        let v;
        if (res.float && f.bits === 32) v = dv.getFloat32(q, true);
        else if (f.bits === 16) v = dv.getInt16(q, true) / 32767;
        else if (f.bits === 24) { let x = bytes[q] | (bytes[q + 1] << 8) | (bytes[q + 2] << 16); if (x & 0x800000) x -= 0x1000000; v = x / 8388607; }
        else if (f.bits === 8) v = (bytes[q] - 128) / 127;
        else if (f.bits === 32) v = dv.getInt32(q, true) / 2147483647;
        else throw new Error('unsupported bit depth ' + f.bits);
        ch[c][i] = v; q += bps;
      }
    }
    res.channels = ch;
  }
  return res;
}

// ───────────── AIFF ─────────────
function ieee80(n) { // 80-bit IEEE 754 extended, big-endian (positive integers suffice for sample rates)
  const out = new Uint8Array(10);
  if (n === 0) return out;
  let exp = Math.floor(Math.log2(n)); let mant = n / 2 ** exp;
  const e = exp + 16383; out[0] = (e >> 8) & 0x7f; out[1] = e & 0xff;
  // 64-bit mantissa with explicit integer bit
  let hi = Math.floor(mant * 2 ** 31); let lo = Math.floor((mant * 2 ** 31 - hi) * 2 ** 32);
  out[2] = hi >>> 24; out[3] = (hi >>> 16) & 0xff; out[4] = (hi >>> 8) & 0xff; out[5] = hi & 0xff;
  out[6] = lo >>> 24; out[7] = (lo >>> 16) & 0xff; out[8] = (lo >>> 8) & 0xff; out[9] = lo & 0xff;
  return out;
}
function readIeee80(b, p) {
  const e = ((b[p] & 0x7f) << 8) | b[p + 1];
  const hi = ((b[p + 2] << 24) | (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5]) >>> 0;
  const lo = ((b[p + 6] << 24) | (b[p + 7] << 16) | (b[p + 8] << 8) | b[p + 9]) >>> 0;
  if (e === 0 && hi === 0 && lo === 0) return 0;
  return (hi * 2 ** -31 + lo * 2 ** -63) * 2 ** (e - 16383);
}

/** @param {{sampleRate:number,bits?:16|24,name?:string,author?:string,id3?:Uint8Array}} o */
export function writeAiff(channels, o) {
  const nch = channels.length, frames = channels[0].length, bits = o.bits ?? 16, bps = bits / 8;
  const dataBytes = frames * nch * bps;
  const b = new Bytes(dataBytes + 1024);
  b.latin1('FORM').u32be(0).latin1('AIFF');
  b.latin1('COMM').u32be(18).u16be(nch).u32be(frames).u16be(bits).bytes(ieee80(o.sampleRate));
  const text = (cid, s) => { const d = te.encode(s); b.latin1(cid).u32be(d.length).bytes(d); if (d.length & 1) b.u8(0); };
  if (o.name) text('NAME', o.name);
  if (o.author) text('AUTH', o.author);
  b.latin1('SSND').u32be(dataBytes + 8).u32be(0).u32be(0);
  b.ensure(dataBytes);
  let p = b.len;
  for (let i = 0; i < frames; i++) for (let c = 0; c < nch; c++) {
    const v = toInt(channels[c][i], bits);
    if (bits === 16) { b.buf[p] = (v >> 8) & 0xff; b.buf[p + 1] = v & 0xff; p += 2; }
    else { b.buf[p] = (v >> 16) & 0xff; b.buf[p + 1] = (v >> 8) & 0xff; b.buf[p + 2] = v & 0xff; p += 3; }
  }
  b.len = p; if (dataBytes & 1) b.u8(0);
  if (o.id3) { b.latin1('ID3 ').u32be(o.id3.length).bytes(o.id3); if (o.id3.length & 1) b.u8(0); }
  const out = b.out();
  new DataView(out.buffer).setUint32(4, out.length - 8, false);
  return out;
}

export function parseAiff(bytes, { decode = false } = {}) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const id = (p) => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
  if (id(0) !== 'FORM' || (id(8) !== 'AIFF' && id(8) !== 'AIFC')) throw new Error('not an AIFF file');
  const res = { container: id(8).toLowerCase(), chunks: [], text: {}, id3: null };
  let p = 12;
  while (p + 8 <= bytes.length) {
    const cid = id(p); const sz = dv.getUint32(p + 4, false); const body = p + 8;
    res.chunks.push(cid);
    if (cid === 'COMM') res.comm = { channels: dv.getUint16(body), frames: dv.getUint32(body + 2), bits: dv.getUint16(body + 6), sampleRate: readIeee80(bytes, body + 8) };
    else if (cid === 'SSND') { res.dataOffset = body + 8 + dv.getUint32(body); res.dataBytes = sz - 8; }
    else if (cid === 'NAME' || cid === 'AUTH' || cid === 'ANNO' || cid === '(c) ') res.text[cid] = new TextDecoder().decode(bytes.subarray(body, body + sz));
    else if (cid === 'ID3 ' || cid === 'id3 ') res.id3 = parseId3v2(bytes, body);
    p = body + sz + (sz & 1);
  }
  if (!res.comm || res.dataOffset == null) throw new Error('missing COMM/SSND');
  res.duration = res.comm.frames / res.comm.sampleRate;
  if (decode) {
    const { channels: nch, frames, bits } = res.comm; const bps = bits / 8;
    const ch = Array.from({ length: nch }, () => new Float32Array(frames));
    let q = res.dataOffset;
    for (let i = 0; i < frames; i++) for (let c = 0; c < nch; c++) {
      let x;
      if (bits === 16) x = dv.getInt16(q, false) / 32767;
      else { let v = (bytes[q] << 16) | (bytes[q + 1] << 8) | bytes[q + 2]; if (v & 0x800000) v -= 0x1000000; x = v / 8388607; }
      ch[c][i] = x; q += bps;
    }
    res.channels = ch;
  }
  return res;
}

// ───────────── FLAC (verbatim encoder) ─────────────
const CRC8 = new Uint8Array(256), CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i; for (let k = 0; k < 8; k++) c = (c & 0x80) ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff; CRC8[i] = c;
  let d = i << 8; for (let k = 0; k < 8; k++) d = (d & 0x8000) ? ((d << 1) ^ 0x8005) & 0xffff : (d << 1) & 0xffff; CRC16[i] = d;
}
const crc8 = (a, s, e) => { let c = 0; for (let i = s; i < e; i++) c = CRC8[c ^ a[i]]; return c; };
const crc16 = (a, s, e) => { let c = 0; for (let i = s; i < e; i++) c = ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ a[i]]; return c; };
function utf8Num(b, n) {
  if (n < 0x80) return b.u8(n);
  if (n < 0x800) return b.u8(0xc0 | (n >> 6)).u8(0x80 | (n & 0x3f));
  if (n < 0x10000) return b.u8(0xe0 | (n >> 12)).u8(0x80 | ((n >> 6) & 0x3f)).u8(0x80 | (n & 0x3f));
  return b.u8(0xf0 | (n >> 18)).u8(0x80 | ((n >> 12) & 0x3f)).u8(0x80 | ((n >> 6) & 0x3f)).u8(0x80 | (n & 0x3f));
}

/**
 * Lossless FLAC with VERBATIM subframes (valid, just not compressed).
 * @param {{sampleRate:44100|48000,bits?:16|24,comments?:Record<string,string>,picture?:{mime:string,data:Uint8Array,width:number,height:number}}} o
 */
export function writeFlac(channels, o) {
  const nch = channels.length, frames = channels[0].length, bits = o.bits ?? 16, BS = 4096;
  const srCode = { 44100: 0b1001, 48000: 0b1010, 96000: 0b1011 }[o.sampleRate];
  if (srCode == null) throw new Error('unsupported FLAC sample rate');
  const b = new Bytes(frames * nch * (bits / 8) + 4096);
  b.latin1('fLaC');
  const blocks = [];
  { // STREAMINFO
    const s = new Bytes(); s.u16be(BS).u16be(BS).u24be(0).u24be(0);
    // 20 bits sr, 3 bits ch-1, 5 bits bps-1, 36 bits total samples
    const sr = o.sampleRate, hiTotal = Math.floor(frames / 2 ** 32), loTotal = frames >>> 0;
    s.u8(sr >>> 12).u8((sr >>> 4) & 0xff).u8(((sr & 0xf) << 4) | ((nch - 1) << 1) | ((bits - 1) >> 4));
    s.u8((((bits - 1) & 0xf) << 4) | (hiTotal & 0xf)).u32be(loTotal);
    s.bytes(new Uint8Array(16)); // MD5 unknown (allowed)
    blocks.push([0, s.out()]);
  }
  { // VORBIS_COMMENT
    const c = new Bytes(); const vendor = te.encode('nexus-dj-qa verbatim encoder');
    const entries = Object.entries(o.comments ?? {});
    c.u32le(vendor.length).bytes(vendor).u32le(entries.length);
    for (const [k, v] of entries) { const e = te.encode(`${k}=${v}`); c.u32le(e.length).bytes(e); }
    blocks.push([4, c.out()]);
  }
  if (o.picture) {
    const pc = new Bytes(); const mime = te.encode(o.picture.mime);
    pc.u32be(3).u32be(mime.length).bytes(mime).u32be(0).u32be(o.picture.width).u32be(o.picture.height).u32be(24).u32be(0).u32be(o.picture.data.length).bytes(o.picture.data);
    blocks.push([6, pc.out()]);
  }
  blocks.forEach(([type, d], i) => { b.u8((i === blocks.length - 1 ? 0x80 : 0) | type).u24be(d.length).bytes(d); });
  const ssCode = bits === 16 ? 0b100 : 0b110;
  for (let f = 0, start = 0; start < frames; f++, start += BS) {
    const n = Math.min(BS, frames - start);
    const h = b.len;
    b.u8(0xff).u8(0xf8);
    b.u8(((n === BS ? 0b1100 : 0b0111) << 4) | srCode);
    b.u8(((nch === 2 ? 0b0001 : 0b0000) << 4) | (ssCode << 1));
    utf8Num(b, f);
    if (n !== BS) b.u16be(n - 1);
    b.u8(crc8(b.buf, h, b.len));
    for (let c = 0; c < nch; c++) {
      b.u8(0x02); // VERBATIM, no wasted bits
      const ch = channels[c];
      for (let i = 0; i < n; i++) {
        const v = toInt(ch[start + i], bits);
        if (bits === 16) b.u16be(v & 0xffff); else b.u24be(v & 0xffffff);
      }
    }
    b.u16be(crc16(b.buf, h, b.len));
  }
  return b.out();
}

export function parseFlac(bytes) {
  const id = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  let p = 0;
  let id3 = null;
  if (id.startsWith('ID3')) { id3 = parseId3v2(bytes, 0); p = id3.size; }
  if (String.fromCharCode(...bytes.subarray(p, p + 4)) !== 'fLaC') throw new Error('not a FLAC file');
  p += 4;
  const res = { container: 'flac', comments: {}, picture: null, id3 };
  for (;;) {
    const hdr = bytes[p]; const last = hdr & 0x80; const type = hdr & 0x7f;
    const len = (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3];
    const d = bytes.subarray(p + 4, p + 4 + len);
    if (type === 0) {
      res.sampleRate = (d[10] << 12) | (d[11] << 4) | (d[12] >> 4);
      res.channels = ((d[12] >> 1) & 7) + 1;
      res.bits = (((d[12] & 1) << 4) | (d[13] >> 4)) + 1;
      res.frames = (d[13] & 0xf) * 2 ** 32 + (((d[14] << 24) | (d[15] << 16) | (d[16] << 8) | d[17]) >>> 0);
      res.duration = res.frames / res.sampleRate;
    } else if (type === 4) {
      const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
      let q = 4 + dv.getUint32(0, true); const n = dv.getUint32(q, true); q += 4;
      for (let i = 0; i < n; i++) {
        const l = dv.getUint32(q, true); const s = new TextDecoder().decode(d.subarray(q + 4, q + 4 + l)); q += 4 + l;
        const eq = s.indexOf('='); res.comments[s.slice(0, eq).toUpperCase()] = s.slice(eq + 1);
      }
    } else if (type === 6) res.picture = { bytes: len };
    p += 4 + len;
    if (last) break;
  }
  res.firstFrameOffset = p;
  return res;
}

// ───────────── PNG (tiny solid/gradient artwork) ─────────────
const CRC32 = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC32[i] = c >>> 0; }
export function crc32(a) { let c = 0xffffffff; for (let i = 0; i < a.length; i++) c = CRC32[(c ^ a[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** @param deflate (Uint8Array)=>Uint8Array zlib stream (node:zlib deflateSync) */
export function writePng(w, h, rgbAt, deflate) {
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) { raw[y * (1 + w * 3)] = 0; for (let x = 0; x < w; x++) { const [r, g, bl] = rgbAt(x, y); const o = y * (1 + w * 3) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = bl; } }
  const b = new Bytes();
  b.bytes(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
  const chunk = (type, d) => { const t = new Bytes().latin1(type).bytes(d).out(); b.u32be(d.length).bytes(t).u32be(crc32(t)); };
  chunk('IHDR', new Bytes().u32be(w).u32be(h).u8(8).u8(2).u8(0).u8(0).u8(0).out());
  chunk('IDAT', deflate(raw));
  chunk('IEND', new Uint8Array(0));
  return b.out();
}

/** Detect container by magic bytes. */
export function sniff(bytes) {
  const s = String.fromCharCode(...bytes.subarray(0, 12));
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WAVE') return 'wav';
  if (s.startsWith('FORM') && (s.slice(8, 12) === 'AIFF' || s.slice(8, 12) === 'AIFC')) return 'aiff';
  if (s.startsWith('fLaC')) return 'flac';
  if (s.startsWith('OggS')) return 'ogg';
  if (s.slice(4, 8) === 'ftyp') return 'mp4';
  if (s.startsWith('ID3')) { const t = parseId3v2(bytes); const q = t ? t.size : 0; const r = String.fromCharCode(...bytes.subarray(q, q + 4)); return r === 'fLaC' ? 'flac' : 'mp3'; }
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'mp3';
  return 'unknown';
}
