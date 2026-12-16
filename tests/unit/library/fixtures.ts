/** Hand-built binary fixtures for the metadata parsers (no real audio files needed). */

export const enc = new TextEncoder();
export const latin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
export function cat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const arrs = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrs.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
export const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export const be16 = (n: number) => [(n >> 8) & 255, n & 255];
export const be24 = (n: number) => [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
export const le16 = (n: number) => [n & 255, (n >> 8) & 255];
export const ss32 = (n: number) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];

export function utf16bom(s: string): Uint8Array {
  const out = new Uint8Array(2 + s.length * 2);
  out[0] = 0xff; out[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[2 + i * 2] = c & 255; out[3 + i * 2] = c >> 8; }
  return out;
}

/** A small but valid 1x1 PNG. */
export const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
  0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 10, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0, 1, 0, 0, 5, 0, 1, 0x0d, 0x0a, 0x2d, 0xb4,
  0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

// ───────── ID3 ─────────
export const txt = (s: string, encoding: 0 | 1 | 3 = 3) =>
  cat([encoding], encoding === 0 ? latin(s) : encoding === 1 ? utf16bom(s) : enc.encode(s));
export function frame23(id: string, data: Uint8Array, flags = 0): Uint8Array {
  return cat(latin(id), be32(data.length), be16(flags), data);
}
export function frame24(id: string, data: Uint8Array, flags = 0): Uint8Array {
  return cat(latin(id), ss32(data.length), be16(flags), data);
}
export function frame22(id: string, data: Uint8Array): Uint8Array {
  return cat(latin(id), be24(data.length), data);
}
export function id3Tag(ver: 2 | 3 | 4, frames: Uint8Array[], opts: { flags?: number; padding?: number; ext?: Uint8Array } = {}): Uint8Array {
  const body = cat(opts.ext ?? new Uint8Array(0), ...frames, new Uint8Array(opts.padding ?? 32));
  return cat(latin('ID3'), [ver, 0, opts.flags ?? 0], ss32(body.length), body);
}
export const apic = (mime: string, type: number, data: Uint8Array, encoding = 0) =>
  cat([encoding], latin(mime), [0, type], latin('cover'), [0], data);
export const comm = (desc: string, text: string) => cat([0], latin('eng'), latin(desc), [0], latin(text));
export const popm = (rating: number) => cat(latin('me@example.org'), [0, rating], [0, 0, 0, 7]);

export function id3v1(title: string, artist: string, album: string, year: string, comment: string, genre: number): Uint8Array {
  const f = (s: string, n: number) => { const b = new Uint8Array(n); b.set(latin(s).subarray(0, n)); return b; };
  return cat(latin('TAG'), f(title, 30), f(artist, 30), f(album, 30), f(year, 4), f(comment, 28), [0, 5], [genre]);
}

// ───────── MPEG ─────────
/** MPEG-1 Layer III 128 kbps 44.1 kHz stereo frames (417 bytes each). */
export function mp3Frames(n: number, xingFrames?: number): Uint8Array {
  const FL = 417;
  const out = new Uint8Array(FL * n);
  for (let i = 0; i < n; i++) out.set([0xff, 0xfb, 0x90, 0x00], i * FL);
  if (xingFrames !== undefined) out.set(cat(latin('Xing'), be32(1), be32(xingFrames)), 4 + 32);
  return out;
}

// ───────── FLAC ─────────
export function vorbisComment(fields: string[]): Uint8Array {
  const vendor = enc.encode('nexus-test');
  return cat(le32(vendor.length), vendor, le32(fields.length), ...fields.map((f) => { const b = enc.encode(f); return cat(le32(b.length), b); }));
}
export function flacPicture(type: number, mime: string, data: Uint8Array): Uint8Array {
  return cat(be32(type), be32(mime.length), latin(mime), be32(0), be32(1), be32(1), be32(32), be32(0), be32(data.length), data);
}
export function flacFile(sampleRate: number, channels: number, totalSamples: number, comments: string[], pic?: Uint8Array): Uint8Array {
  const si = new Uint8Array(34);
  si.set(be16(4096), 0); si.set(be16(4096), 2);
  si[10] = (sampleRate >> 12) & 255; si[11] = (sampleRate >> 4) & 255;
  si[12] = ((sampleRate & 15) << 4) | ((channels - 1) << 1) | 0; // bps high bit 0
  si[13] = (15 << 4) | Math.floor(totalSamples / 2 ** 32); // bps low bits (16 bps -> 15)
  si.set(be32(totalSamples >>> 0), 14);
  const blocks: [number, Uint8Array][] = [[0, si], [4, vorbisComment(comments)]];
  if (pic) blocks.push([6, pic]);
  const enc2 = blocks.map(([t, b], i) => cat([(i === blocks.length - 1 ? 0x80 : 0) | t], be24(b.length), b));
  return cat(latin('fLaC'), ...enc2, new Uint8Array(64));
}

// ───────── MP4 ─────────
export const box = (type: string, ...payload: Uint8Array[]) => { const p = cat(...payload); return cat(be32(p.length + 8), latin(type), p); };
export const dataBox = (kind: number, value: Uint8Array) => box('data', Uint8Array.from(be32(kind)), new Uint8Array(4), value);
export function m4aFile(items: Uint8Array[], timescale: number, duration: number): Uint8Array {
  const mvhd = box('mvhd', new Uint8Array(4), new Uint8Array(8), Uint8Array.from(be32(timescale)), Uint8Array.from(be32(duration)), new Uint8Array(80));
  const hdlr = box('hdlr', new Uint8Array(8), latin('mdirappl'), new Uint8Array(13));
  const meta = box('meta', new Uint8Array(4), hdlr, box('ilst', ...items));
  return cat(box('ftyp', latin('M4A '), new Uint8Array(4), latin('M4A mp42isom')), box('moov', mvhd, box('udta', meta)), box('mdat', new Uint8Array(256)));
}

// ───────── RIFF / AIFF ─────────
const pad = (b: Uint8Array) => (b.length & 1 ? cat(b, [0]) : b);
export const riffChunk = (id: string, data: Uint8Array) => cat(latin(id), le32(data.length), pad(data));
export function wavFile(sampleRate: number, channels: number, frames: number, info: [string, string][], id3?: Uint8Array): Uint8Array {
  const fmt = cat(le16(1), le16(channels), le32(sampleRate), le32(sampleRate * channels * 2), le16(channels * 2), le16(16));
  const list = cat(latin('INFO'), ...info.map(([k, v]) => riffChunk(k, cat(latin(v), [0]))));
  const chunks = [riffChunk('fmt ', fmt), riffChunk('LIST', list), riffChunk('data', new Uint8Array(frames * channels * 2))];
  if (id3) chunks.push(riffChunk('id3 ', id3));
  const body = cat(latin('WAVE'), ...chunks);
  return cat(latin('RIFF'), le32(body.length), body);
}
/** 80-bit extended float encoding of an integer sample rate. */
export function ext80(n: number): number[] {
  const e = Math.floor(Math.log2(n));
  const mant = n * 2 ** (63 - e); // as float; exact for integer rates
  const hi = Math.floor(mant / 2 ** 32);
  return [...be16(16383 + e), ...be32(hi), ...be32(0)];
}
export const aiffChunk = (id: string, data: Uint8Array) => cat(latin(id), be32(data.length), pad(data));
export function aiffFile(sampleRate: number, channels: number, frames: number, id3?: Uint8Array, name?: string): Uint8Array {
  const comm2 = cat(be16(channels), be32(frames), be16(16), ext80(sampleRate));
  const chunks = [aiffChunk('COMM', comm2)];
  if (name) chunks.push(aiffChunk('NAME', latin(name)));
  chunks.push(aiffChunk('SSND', new Uint8Array(8 + 64)));
  if (id3) chunks.push(aiffChunk('ID3 ', id3));
  const body = cat(latin('AIFF'), ...chunks);
  return cat(latin('FORM'), be32(body.length), body);
}

// ───────── Ogg ─────────
function oggPage(serial: number, seq: number, granule: number, packets: Uint8Array[], headerType = 0): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) { let n = p.length; while (n >= 255) { lacing.push(255); n -= 255; } lacing.push(n); }
  return cat(latin('OggS'), [0, headerType], le32(granule >>> 0), le32(Math.floor(granule / 2 ** 32)), le32(serial), le32(seq), le32(0), [lacing.length], lacing, ...packets);
}
export function oggVorbisFile(sampleRate: number, totalSamples: number, comments: string[]): Uint8Array {
  const idh = cat([1], latin('vorbis'), le32(0), [2], le32(sampleRate), le32(0), le32(128000), le32(0), [0xb8, 1]);
  const ch = cat([3], latin('vorbis'), vorbisComment(comments), [1]);
  return cat(oggPage(7, 0, 0, [idh], 2), oggPage(7, 1, 0, [ch]), oggPage(7, 2, totalSamples, [new Uint8Array(100)], 4));
}
export function oggOpusFile(totalGranule: number, preskip: number, comments: string[]): Uint8Array {
  const head = cat(latin('OpusHead'), [1, 2], le16(preskip), le32(44100), le16(0), [0]);
  const tags = cat(latin('OpusTags'), vorbisComment(comments));
  return cat(oggPage(9, 0, 0, [head], 2), oggPage(9, 1, 0, [tags]), oggPage(9, 2, totalGranule, [new Uint8Array(50)], 4));
}
