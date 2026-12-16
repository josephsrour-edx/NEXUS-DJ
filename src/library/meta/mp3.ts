/** MPEG audio (MP3) container: ID3v2 + frame header duration (Xing/Info/VBRI/CBR) + ID3v1 fallback. */
import { ascii, u32be, type ByteReader } from './bytes';
import { id3v2TagLength, mergeMissing, parseId3v1, parseId3v2 } from './id3';
import type { ParsedMetadata } from './types';

const BR = {
  v1l1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  v1l2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  v1l3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2l1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  v2l23: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SR: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

export interface MpegFrameHeader {
  version: 1 | 2 | 2.5;
  layer: 1 | 2 | 3;
  bitrate: number; // kbps
  sampleRate: number;
  padding: number;
  mono: boolean;
  frameLength: number;
  samplesPerFrame: number;
}

export function parseFrameHeader(b: Uint8Array, i: number): MpegFrameHeader | null {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const vBits = (b[i + 1] >> 3) & 3;
  const lBits = (b[i + 1] >> 1) & 3;
  if (vBits === 1 || lBits === 0) return null;
  const brIdx = b[i + 2] >> 4;
  const srIdx = (b[i + 2] >> 2) & 3;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const version = vBits === 3 ? 1 : vBits === 2 ? 2 : 2.5;
  const layer = (4 - lBits) as 1 | 2 | 3;
  const table = version === 1 ? (layer === 1 ? BR.v1l1 : layer === 2 ? BR.v1l2 : BR.v1l3) : layer === 1 ? BR.v2l1 : BR.v2l23;
  const bitrate = table[brIdx];
  const sampleRate = SR[vBits][srIdx];
  const padding = (b[i + 2] >> 1) & 1;
  const mono = b[i + 3] >> 6 === 3;
  let frameLength: number, samplesPerFrame: number;
  if (layer === 1) { frameLength = (Math.floor((12000 * bitrate) / sampleRate) + padding) * 4; samplesPerFrame = 384; }
  else if (layer === 2 || version === 1) { frameLength = Math.floor((144000 * bitrate) / sampleRate) + padding; samplesPerFrame = 1152; }
  else { frameLength = Math.floor((72000 * bitrate) / sampleRate) + padding; samplesPerFrame = layer === 3 ? 576 : 1152; }
  return { version, layer, bitrate, sampleRate, padding, mono, frameLength, samplesPerFrame };
}

/** Locate the first plausible frame (validated against the following frame when possible). */
export function findFirstFrame(b: Uint8Array, from = 0): { offset: number; header: MpegFrameHeader } | null {
  for (let i = from; i + 4 <= b.length; i++) {
    if (b[i] !== 0xff) continue;
    const h = parseFrameHeader(b, i);
    if (!h) continue;
    const next = i + h.frameLength;
    if (next + 4 <= b.length) {
      const h2 = parseFrameHeader(b, next);
      if (!h2 || h2.sampleRate !== h.sampleRate || h2.layer !== h.layer) continue;
    }
    return { offset: i, header: h };
  }
  return null;
}

/** Duration from a Xing/Info or VBRI header inside the first frame, else null. */
export function vbrDuration(b: Uint8Array, off: number, h: MpegFrameHeader): number | null {
  const side = h.version === 1 ? (h.mono ? 17 : 32) : h.mono ? 9 : 17;
  const x = off + 4 + side;
  const tag = ascii(b, x, 4);
  if ((tag === 'Xing' || tag === 'Info') && x + 12 <= b.length) {
    const flags = u32be(b, x + 4);
    if (flags & 1) {
      const frames = u32be(b, x + 8);
      if (frames > 0) return (frames * h.samplesPerFrame) / h.sampleRate;
    }
  }
  const v = off + 36;
  if (ascii(b, v, 4) === 'VBRI' && v + 18 <= b.length) {
    const frames = u32be(b, v + 14);
    if (frames > 0) return (frames * h.samplesPerFrame) / h.sampleRate;
  }
  return null;
}

export async function parseMp3(r: ByteReader): Promise<ParsedMetadata> {
  const out: ParsedMetadata = { format: 'mp3' };
  const head = await r.read(0, 10);
  let audioStart = 0;
  const tagLen = id3v2TagLength(head);
  if (tagLen) {
    const tag = await r.read(0, tagLen);
    Object.assign(out, await parseId3v2(tag));
    audioStart = tagLen;
  }
  let v1 = false;
  if (r.size >= 128 + audioStart) {
    const tail = await r.read(r.size - 128, 128);
    const t = parseId3v1(tail);
    if (t) { v1 = true; mergeMissing(out, t); }
  }
  const scan = await r.read(audioStart, 64 * 1024);
  const f = findFirstFrame(scan);
  if (f) {
    const h = f.header;
    out.sampleRate = h.sampleRate;
    out.channels = h.mono ? 1 : 2;
    const vbr = vbrDuration(scan, f.offset, h);
    const audioBytes = r.size - audioStart - f.offset - (v1 ? 128 : 0);
    if (vbr != null) {
      out.duration = vbr;
      out.bitrate = Math.round((audioBytes * 8) / vbr / 1000);
    } else {
      out.bitrate = h.bitrate;
      out.duration = (audioBytes * 8) / (h.bitrate * 1000);
    }
  } else {
    (out.warnings ??= []).push('no MPEG frame found');
  }
  return out;
}
