/**
 * WAV (RIFF) header + PCM encoders (16-bit with TPDF dither, 24-bit, 32-bit float).
 * Pure functions, unit-tested.
 */
export type WavFormat = 'wav16' | 'wav24' | 'wav32f';

export const WAV_HEADER_BYTES = 44;

export function bytesPerSample(f: WavFormat): number {
  return f === 'wav16' ? 2 : f === 'wav24' ? 3 : 4;
}

/** 44-byte canonical header. `dataBytes` = size of the PCM payload. */
export function wavHeader(dataBytes: number, sampleRate: number, channels: number, format: WavFormat): Uint8Array {
  const bps = bytesPerSample(format);
  const h = new Uint8Array(WAV_HEADER_BYTES);
  const v = new DataView(h.buffer);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) h[o + i] = s.charCodeAt(i); };
  const riffSize = Math.min(0xffffffff, 36 + dataBytes);
  str(0, 'RIFF');
  v.setUint32(4, riffSize, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, format === 'wav32f' ? 3 : 1, true); // 3 = IEEE float, 1 = PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * bps, true);
  v.setUint16(32, channels * bps, true);
  v.setUint16(34, bps * 8, true);
  str(36, 'data');
  v.setUint32(40, Math.min(0xffffffff, dataBytes), true);
  return h;
}

export interface ParsedWav { format: number; channels: number; sampleRate: number; bitsPerSample: number; dataBytes: number; dataOffset: number }

export function parseWavHeader(b: Uint8Array): ParsedWav {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file');
  let o = 12;
  let fmt: Omit<ParsedWav, 'dataBytes' | 'dataOffset'> | null = null;
  while (o + 8 <= b.length) {
    const id = tag(o);
    const size = v.getUint32(o + 4, true);
    if (id === 'fmt ') {
      fmt = { format: v.getUint16(o + 8, true), channels: v.getUint16(o + 10, true), sampleRate: v.getUint32(o + 12, true), bitsPerSample: v.getUint16(o + 22, true) };
    } else if (id === 'data') {
      if (!fmt) throw new Error('data before fmt');
      return { ...fmt, dataBytes: size, dataOffset: o + 8 };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('No data chunk');
}

/** Small fast PRNG for dither (no allocation, deterministic per encoder). */
export class Dither {
  private s = 0x9e3779b9;
  next(): number { // uniform in [-0.5, 0.5)
    let x = this.s;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 4294967296 - 0.5;
  }
  /** Triangular PDF in [-1, 1) LSB. */
  tpdf(): number { return this.next() + this.next(); }
}

/** Interleave + encode stereo float blocks. */
export function encodePcm(L: Float32Array, R: Float32Array, frames: number, format: WavFormat, dither: Dither | null = null): Uint8Array {
  const bps = bytesPerSample(format);
  const out = new Uint8Array(frames * 2 * bps);
  const v = new DataView(out.buffer);
  let o = 0;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < 2; c++) {
      const x = c === 0 ? L[i] : R[i];
      if (format === 'wav32f') {
        v.setFloat32(o, x, true);
      } else if (format === 'wav16') {
        let s = Math.round(x * 32767 + (dither ? dither.tpdf() : 0));
        s = s > 32767 ? 32767 : s < -32768 ? -32768 : s;
        v.setInt16(o, s, true);
      } else {
        let s = Math.round(x * 8388607);
        s = s > 8388607 ? 8388607 : s < -8388608 ? -8388608 : s;
        out[o] = s & 0xff;
        out[o + 1] = (s >> 8) & 0xff;
        out[o + 2] = (s >> 16) & 0xff;
      }
      o += bps;
    }
  }
  return out;
}

/** Decode interleaved PCM back to floats (tests / sampler import of recordings). */
export function decodePcm(data: Uint8Array, format: WavFormat): { L: Float32Array; R: Float32Array } {
  const bps = bytesPerSample(format);
  const frames = Math.floor(data.length / (2 * bps));
  const L = new Float32Array(frames);
  const R = new Float32Array(frames);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < 2; c++) {
      const o = (i * 2 + c) * bps;
      let x: number;
      if (format === 'wav32f') x = v.getFloat32(o, true);
      else if (format === 'wav16') x = v.getInt16(o, true) / 32767;
      else { let s = data[o] | (data[o + 1] << 8) | (data[o + 2] << 16); if (s & 0x800000) s |= ~0xffffff; x = s / 8388607; }
      (c === 0 ? L : R)[i] = x;
    }
  }
  return { L, R };
}
