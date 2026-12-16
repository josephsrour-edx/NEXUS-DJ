import { describe, it, expect } from 'vitest';
import type { TrackRecord } from '../../../src/core/types';
import { resumableAnalysis } from '../../../src/app/resume';

describe('resumableAnalysis', () => {
  it('re-queues unfinished analysis for present tracks only', async () => {
    const t = (id: string, analysisStatus: TrackRecord['analysisStatus'], missing = false) => ({ id, analysisStatus, missing }) as TrackRecord;
    const tracks = [t('a', 'none'), t('b', 'queued'), t('c', 'running'), t('d', 'done'), t('e', 'error'), t('f', 'none', true)];
    const ids = await resumableAnalysis({ queryTracks: async () => ({ tracks, total: tracks.length }) });
    expect(ids).toEqual(['a', 'b', 'c']);
  });
});
