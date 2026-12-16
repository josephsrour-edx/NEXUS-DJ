/** Crash/reload recovery helpers for background analysis. */
import type { ILibrary, TrackId } from '../core/types';

/**
 * Tracks whose analysis never finished (status none/queued/running) and whose audio is present.
 * The library resets transient 'queued'/'running' to 'none' when it opens; the app re-queues these on startup.
 */
export async function resumableAnalysis(library: Pick<ILibrary, 'queryTracks'>): Promise<TrackId[]> {
  const { tracks } = await library.queryTracks({});
  return tracks.filter((t) => !t.missing && (t.analysisStatus === 'none' || t.analysisStatus === 'queued' || t.analysisStatus === 'running')).map((t) => t.id);
}
