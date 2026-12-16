import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { decodePcm, encodePcm, parseWavHeader, wavHeader, Dither } from '../../../src/audio/wav';
import { Recorder, type RecorderHost } from '../../../src/audio/recorder';
import { RecorderStore } from '../../../src/audio/recorder-store';
import type { BlockSink } from '../../../src/audio/capture';

const SR = 48000;

function sineBlock(n: number, offset: number, amp = 0.5) {
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = amp * Math.sin((2 * Math.PI * 440 * (offset + i)) / SR);
    R[i] = -L[i];
  }
  return { L, R };
}

describe('WAV encoder / header', () => {
  it('writes a valid 44-byte header for each format', () => {
    for (const [f, bits, code] of [['wav16', 16, 1], ['wav24', 24, 1], ['wav32f', 32, 3]] as const) {
      const h = wavHeader(1200, SR, 2, f);
      expect(h.length).toBe(44);
      const p = parseWavHeader(h);
      expect(p).toMatchObject({ format: code, channels: 2, sampleRate: SR, bitsPerSample: bits, dataBytes: 1200, dataOffset: 44 });
      const v = new DataView(h.buffer);
      expect(v.getUint32(4, true)).toBe(36 + 1200);
      expect(v.getUint32(28, true)).toBe(SR * 2 * (bits / 8));
    }
  });

  it('round-trips PCM within quantisation error', () => {
    const { L, R } = sineBlock(1000, 0, 0.9);
    for (const [f, tol] of [['wav16', 1 / 32767 + 1e-6], ['wav24', 1 / 8388607 + 1e-7], ['wav32f', 1e-7]] as const) {
      const bytes = encodePcm(L, R, 1000, f);
      expect(bytes.length).toBe(1000 * 2 * (f === 'wav16' ? 2 : f === 'wav24' ? 3 : 4));
      const d = decodePcm(bytes, f);
      for (let i = 0; i < 1000; i++) {
        expect(Math.abs(d.L[i] - L[i])).toBeLessThanOrEqual(tol);
        expect(Math.abs(d.R[i] - R[i])).toBeLessThanOrEqual(tol);
      }
    }
  });

  it('clips out-of-range samples and dithers 16-bit within ±1 LSB', () => {
    const L = new Float32Array([2, -2, 0.25]);
    const d = decodePcm(encodePcm(L, L, 3, 'wav24'), 'wav24');
    expect(d.L[0]).toBeCloseTo(1, 6);
    expect(d.L[1]).toBeLessThanOrEqual(-1);
    const dd = decodePcm(encodePcm(L, L, 3, 'wav16', new Dither()), 'wav16');
    expect(Math.abs(dd.L[2] - 0.25)).toBeLessThanOrEqual(1.5 / 32767);
  });
});

function host(): RecorderHost & { sink: BlockSink | null } {
  const h = {
    sink: null as BlockSink | null,
    sampleRate: () => SR,
    startTap: (_s: 'master' | 'booth', sink: BlockSink) => { h.sink = sink; },
    stopTap: async () => { h.sink = null; },
  };
  return h;
}

async function feed(h: ReturnType<typeof host>, seconds: number) {
  const B = 8192;
  let off = 0;
  const total = seconds * SR;
  while (off < total) {
    const n = Math.min(B, total - off);
    const b = sineBlock(n, off);
    h.sink!(b.L, b.R, n);
    off += n;
  }
}

describe('Recorder (IndexedDB-backed)', () => {
  it('records WAV and produces a valid file', async () => {
    const h = host();
    const rec = new Recorder(h, { store: new RecorderStore(indexedDB) });
    await rec.start({ format: 'wav16', fileName: 'test.wav' });
    await feed(h, 2);
    expect(rec.getState().elapsedSec).toBeCloseTo(2);
    rec.pause();
    await feed(h, 1); // ignored while paused
    rec.resume();
    const { blob, fileName } = await rec.stop();
    expect(fileName).toBe('test.wav');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const p = parseWavHeader(bytes);
    expect(p.dataBytes).toBe(2 * SR * 4);
    expect(bytes.length).toBe(44 + 2 * SR * 4);
    const d = decodePcm(bytes.subarray(44), 'wav16');
    expect(d.L[100]).toBeCloseTo(0.5 * Math.sin((2 * Math.PI * 440 * 100) / SR), 3);
    expect(await rec.listRecoverable()).toEqual([]);
  });

  it('a crash leaves recoverable chunks that rebuild into a valid WAV', async () => {
    const h = host();
    const store = new RecorderStore(indexedDB);
    const rec = new Recorder(h, { store });
    await rec.start({ format: 'wav24', fileName: 'set.wav' });
    await feed(h, 5); // > 1 MB → at least one chunk flushed to IDB
    // wait for the async IDB write
    for (let i = 0; i < 50 && !((await store.list()).some((s) => s.bytes > 0)); i++) await new Promise((r) => setTimeout(r, 10));
    clearInterval((rec as unknown as { estimateTimer: ReturnType<typeof setInterval> }).estimateTimer);
    // "crash": a fresh recorder instance on the same database
    const rec2 = new Recorder(host(), { store: new RecorderStore(indexedDB) });
    const list = await rec2.listRecoverable();
    expect(list.length).toBe(1);
    expect(list[0].bytes).toBeGreaterThan(1 << 20);
    const { blob, fileName } = await rec2.recover(list[0].id);
    expect(fileName).toBe('set (recovered).wav');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const p = parseWavHeader(bytes);
    expect(p.bitsPerSample).toBe(24);
    expect(p.dataBytes % 6).toBe(0);
    expect(bytes.length).toBe(44 + p.dataBytes);
    const d = decodePcm(bytes.subarray(44), 'wav24');
    expect(d.L[12345]).toBeCloseTo(0.5 * Math.sin((2 * Math.PI * 440 * 12345) / SR), 5);
    expect(await rec2.listRecoverable()).toEqual([]);
  });

  it('refuses to start without a running engine', async () => {
    const rec = new Recorder({ sampleRate: () => null, startTap: () => undefined, stopTap: async () => undefined }, { store: null });
    await expect(rec.start({ format: 'wav16' })).rejects.toThrow();
  });
});

describe('recorder file names', () => {
  it('appends the format extension when missing', async () => {
    const { withExtension } = await import('../../../src/audio/recorder');
    expect(withExtension('qa-wav16', 'wav16')).toBe('qa-wav16.wav');
    expect(withExtension('set.WAV', 'wav24')).toBe('set.WAV');
    expect(withExtension('mix', 'mp3')).toBe('mix.mp3');
    expect(withExtension('mix.wav', 'mp3')).toBe('mix.wav.mp3');
  });
});
