import { describe, expect, it } from 'vitest';
import { AnalysisCancelledError, AnalyzerPool, InlineWorker, toWire, type WorkerLike } from '../../../src/dsp/analyzer';
import type { AnalysisProgress, PcmData } from '../../../src/core/types';
import { drumTrack } from './signals';

const pcmOf = (seconds: number, bpm = 120): PcmData => {
  const { x, sr } = drumTrack({ bpm, seconds, sr: 22050 });
  return { sampleRate: sr, channels: [x, x], length: x.length, duration: seconds };
};

function trackingFactory() {
  const created: InlineWorker[] = [];
  const order: string[] = [];
  const f = (): WorkerLike => {
    const w = new InlineWorker();
    const post = w.postMessage.bind(w);
    w.postMessage = (m) => { order.push(m.kind); post(m); };
    created.push(w);
    return w;
  };
  return { f, created, order };
}

describe('AnalyzerPool', () => {
  it('runs a full analysis in-thread when Worker is unavailable, reporting stage progress', async () => {
    const pool = new AnalyzerPool({ poolSize: 1 });
    const seen: AnalysisProgress[] = [];
    const r = await pool.analyze('t1', pcmOf(20), { onProgress: (p) => seen.push(p) });
    expect(r.bpm).toBe(120);
    expect('details' in r).toBe(false);
    const stages = [...new Set(seen.map((p) => p.stage))];
    expect(stages).toEqual(['waveform', 'tempo', 'key', 'loudness', 'phrase', 'done']);
    expect(seen.every((p) => p.trackId === 't1' && p.progress >= 0 && p.progress <= 1)).toBe(true);
    pool.dispose();
  });

  it('waveform jobs jump the queue; a burst worker serves them when the pool is busy', async () => {
    const { f, created, order } = trackingFactory();
    const pool = new AnalyzerPool({ poolSize: 1, createWorker: f, burstIdleMs: 10 });
    const a1 = pool.analyze('a', pcmOf(8));
    const a2 = pool.analyze('b', pcmOf(8));
    const w = pool.waveform(pcmOf(8));
    expect(created.length).toBe(2); // 1 pool worker + 1 burst worker for the waveform
    expect(order).toEqual(['analyze', 'waveform']);
    const wf = await w;
    expect(wf.peak.length).toBe(8 * 150);
    await Promise.all([a1, a2]);
    expect(order).toEqual(['analyze', 'waveform', 'analyze']);
    pool.dispose();
  });

  it('without burst workers, queued waveform runs before queued analysis', async () => {
    const { f, order } = trackingFactory();
    const pool = new AnalyzerPool({ poolSize: 1, createWorker: f, burstWorker: false });
    const p = [pool.analyze('a', pcmOf(5)), pool.analyze('b', pcmOf(5)), pool.waveform(pcmOf(5))];
    await Promise.all(p);
    expect(order).toEqual(['analyze', 'waveform', 'analyze']);
    pool.dispose();
  });

  it('cancel rejects queued and running jobs and replaces the running worker', async () => {
    const { f, created } = trackingFactory();
    const pool = new AnalyzerPool({ poolSize: 1, createWorker: f });
    const running = pool.analyze('x', pcmOf(5));
    const queued = pool.analyze('x', pcmOf(5));
    const other = pool.analyze('y', pcmOf(5));
    pool.cancel('x');
    await expect(running).rejects.toBeInstanceOf(AnalysisCancelledError);
    await expect(queued).rejects.toBeInstanceOf(AnalysisCancelledError);
    expect((await other).bpm).toBe(120);
    expect(created.length).toBe(2);
    pool.dispose();
    await expect(pool.analyze('z', pcmOf(1))).rejects.toThrow();
  });

  it('copies PCM by default (caller keeps its buffers) and shares identical channels', () => {
    const x = new Float32Array(1000).fill(0.5);
    const w = toWire({ sampleRate: 1000, channels: [x, x], length: 1000, duration: 1 }, false);
    expect(w.pcm.channels[0]).not.toBe(x);
    expect(w.pcm.channels[0]).toBe(w.pcm.channels[1]);
    expect(w.transfer).toHaveLength(1);
    const t = toWire({ sampleRate: 1000, channels: [x], length: 1000, duration: 1 }, true);
    expect(t.pcm.channels[0]).toBe(x);
    expect(t.transfer[0]).toBe(x.buffer);
  });
});
