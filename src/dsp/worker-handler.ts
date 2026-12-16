import type { AnalysisResult } from '../core/types';
import { analyzePcm } from './analyze';
import type { FromWorker, ToWorker } from './protocol';
import { waveformTransfer } from './protocol';
import { computeWaveform } from './waveform';

type Post = (msg: FromWorker, transfer?: Transferable[]) => void;

/**
 * Handles one request (shared by the real worker and the in-thread fallback).
 * Progress is throttled to ≥ 1 % steps per stage.
 */
export function handleRequest(msg: ToWorker, post: Post): void {
  try {
    if (msg.kind === 'waveform') {
      const w = computeWaveform(msg.pcm, msg.pointsPerSecond);
      post({ id: msg.id, type: 'waveform', result: w }, waveformTransfer(w));
      return;
    }
    let lastStage = '';
    let last = -1;
    const full = analyzePcm(msg.pcm, {
      ...msg.opts,
      onProgress: (stage, p) => {
        if (stage !== lastStage || p - last >= 0.01 || p === 1) {
          lastStage = stage; last = p;
          post({ id: msg.id, type: 'progress', stage, progress: p });
        }
      },
    });
    const { details: _details, ...result } = full;
    post({ id: msg.id, type: 'analysis', result: result as AnalysisResult }, waveformTransfer(result.waveform));
  } catch (e) {
    post({ id: msg.id, type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}
