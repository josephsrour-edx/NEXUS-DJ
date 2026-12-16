import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { StemCache } from '../../../src/stems/cache';
import type { StemPcm } from '../../../src/core/types';

function stems(n: number, seed: number, shared = false): StemPcm {
  const mk = (k: number) => {
    const a = shared ? new Int16Array(new SharedArrayBuffer(n * 2)) : new Int16Array(n);
    for (let i = 0; i < n; i++) a[i] = ((i * 31 + k * 7 + seed) % 2000) - 1000;
    return a;
  };
  return { sampleRate: 48000, length: n, scale: 1e-4, L: [mk(0), mk(2), mk(4)], R: [mk(1), mk(3), mk(5)] };
}

describe('StemCache', () => {
  it('round-trips stems (including shared-memory ones) and validates rate/length', async () => {
    const c = new StemCache(new IDBFactory());
    const s = stems(1000, 1, true);
    await c.put('t1', s, 1e9);
    expect(await c.has('t1')).toBe(true);
    const g = await c.get('t1', 48000, 1000);
    expect(g).not.toBeNull();
    expect(g!.scale).toBe(1e-4);
    for (let k = 0; k < 3; k++) {
      expect(Array.from(g!.L[k])).toEqual(Array.from(s.L[k]));
      expect(Array.from(g!.R[k])).toEqual(Array.from(s.R[k]));
    }
    expect(await c.get('t1', 44100, 1000)).toBeNull();
    expect(await c.get('t1', 48000, 999)).toBeNull();
    expect(await c.usage()).toEqual({ tracks: 1, bytes: 12000 });
  });

  it('evicts least-recently-used tracks beyond the size limit', async () => {
    const c = new StemCache(new IDBFactory());
    await c.put('a', stems(1000, 1), 30000);
    await new Promise((r) => setTimeout(r, 5));
    await c.put('b', stems(1000, 2), 30000);
    await new Promise((r) => setTimeout(r, 5));
    await c.get('a', 48000, 1000); // a becomes most recent
    await new Promise((r) => setTimeout(r, 20));
    await c.put('c', stems(1000, 3), 30000); // 3 × 12 kB > 30 kB → drop b
    expect(await c.has('a')).toBe(true);
    expect(await c.has('b')).toBe(false);
    expect(await c.has('c')).toBe(true);
    await c.clear();
    expect((await c.usage()).tracks).toBe(0);
  });
});
