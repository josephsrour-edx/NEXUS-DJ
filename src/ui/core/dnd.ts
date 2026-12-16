/** Drag-and-drop of library tracks between browser, decks, sampler and playlists. */
import type { TrackId } from '../../core/types';
import type { Scope } from './dom';

export const TRACK_MIME = 'application/x-nexus-tracks';

export function startTrackDrag(e: DragEvent, ids: TrackId[], label: string): void {
  if (!e.dataTransfer) return;
  e.dataTransfer.setData(TRACK_MIME, JSON.stringify(ids));
  e.dataTransfer.setData('text/plain', label);
  e.dataTransfer.effectAllowed = 'copy';
}

export function hasTracks(e: DragEvent): boolean {
  return !!e.dataTransfer && [...e.dataTransfer.types].includes(TRACK_MIME);
}

export function readTracks(e: DragEvent): TrackId[] {
  try {
    const v = JSON.parse(e.dataTransfer?.getData(TRACK_MIME) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}

/** Make an element a drop target for tracks (adds .drop-over while hovering). */
export function acceptTracks(scope: Scope, el: HTMLElement, onDrop: (ids: TrackId[], e: DragEvent) => void): void {
  let depth = 0;
  scope.listen(el, 'dragenter', (e: DragEvent) => { if (!hasTracks(e)) return; depth++; el.classList.add('drop-over'); e.preventDefault(); });
  scope.listen(el, 'dragover', (e: DragEvent) => { if (!hasTracks(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  scope.listen(el, 'dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) el.classList.remove('drop-over'); });
  scope.listen(el, 'drop', (e: DragEvent) => {
    depth = 0;
    el.classList.remove('drop-over');
    if (!hasTracks(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = readTracks(e);
    if (ids.length) onDrop(ids, e);
  });
}
