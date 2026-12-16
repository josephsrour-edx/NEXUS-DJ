import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { StemService } from '../../../src/stems/service';
import { StemCache } from '../../../src/stems/cache';
import type { StemsWorkerReply, StemsWorkerRequest } from '../../../src/stems/protocol';
import type { PcmData } from '../../../src/core/types';

/** In-process stand-in for the stems worker: "separates" instantly into silent stems, in order. */
class FakeWorker {
  onmessage: ((e: MessageEvent<StemsWorkerReply>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  started: number[] = [];
  private hold: ((v?: unknown) => void)[] = [];
  autoFinish = true;
  postMessage(m: StemsWorkerRequest) {
    if (m.t === 'cancel') { this.reply({ t: 'error', id: m.id, message: 'Stem separation cancelled', cancelled: true }); return; }
    this.started.push(m.length);
    const finish = () => {
      const z = () => new Int16Array(m.length);
      this.reply({ t: 'progress', id: m.id, progress: 0.5, backend: 'wasm' });
      this.reply({ t: 'done', id: m.id, backend: 'wasm', ms: 1, stems: { sampleRate: m.sampleRate, length: m.length, scale: 1, L: [z(), z(), z()], R: [z(), z(), z()] } });
    };
    if (this.autoFinish) queueMicrotask(finish); else this.hold.push(finish);
  }
  release() { const f = this.hold.shift(); f?.(); }
  terminate() {}
  private reply(m: StemsWorkerReply) { queueMicrotask(() => this.onmessage?.({ data: m } as MessageEvent<StemsWorkerReply>)); }
}

const pcm = (len: number): PcmData => ({ sampleRate: 44100, length: len, duration: len / 44100, channels: [new Float32Array(len), new Float32Array(len)] });
const tick = () => new Promise((r) => setTimeout(r, 0));

function make() {
  const w = new FakeWorker();
  const svc = new StemService({ cache: new StemCache(new IDBFactory()), createWorker: () => w as unknown as Worker, modelUrl: '/m.onnx' });
  return { w, svc };
}

describe('StemService', () => {
  it('separates, de-duplicates concurrent requests, then serves from the cache', async () => {
    const { w, svc } = make();
    let decodes = 0;
    const get = async () => { decodes++; return pcm(1000); };
    w.autoFinish = false;
    const pa = svc.get('t', 44100, 1000, get);
    const pb = svc.get('t', 44100, 1000, get);
    for (let i = 0; i < 50 && !w.started.length; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    w.release();
    w.autoFinish = true;
    const [a, b] = await Promise.all([pa, pb]);
    expect(a.length).toBe(b.length);
    expect(decodes).toBe(1);
    expect(w.started).toEqual([1000]);
    for (let i = 0; i < 200 && (await svc.cache.usage()).tracks === 0; i++) await new Promise((r) => setTimeout(r, 10)); // background cache write
    const c = await svc.get('t', 44100, 1000, get);
    expect(c.length).toBe(1000);
    expect(w.started).toHaveLength(1);
  });

  it('runs deck jobs before library batch jobs and can cancel queued ones', async () => {
    const { w, svc } = make();
    w.autoFinish = false;
    const order: string[] = [];
    const p1 = svc.enqueue('lib1', async () => pcm(101), 0).then(() => order.push('lib1'));
    const p2 = svc.enqueue('lib2', async () => pcm(102), 0).then(() => order.push('lib2'), () => order.push('lib2-cancelled'));
    const p3 = svc.enqueue('deck', async () => pcm(103), 10).then(() => order.push('deck'));
    await tick();
    expect(w.started).toEqual([101]); // already running when the deck job arrived
    svc.cancel('lib2');
    w.release(); await tick(); await tick();
    w.release(); await tick(); await tick();
    await Promise.all([p1, p2, p3]);
    expect(order).toEqual(['lib2-cancelled', 'lib1', 'deck']);
    expect(w.started).toEqual([101, 103]);
    expect(svc.pending()).toBe(0);
  });

  it('reports decode failures as job errors', async () => {
    const { svc } = make();
    await expect(svc.enqueue('bad', async () => { throw new Error('file missing'); })).rejects.toThrow('file missing');
    expect(svc.info('bad')?.status).toBe('error');
  });
});
