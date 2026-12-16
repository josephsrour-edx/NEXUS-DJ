/**
 * Cue access for the UI with colour/label edits.
 * IDeck has no "update cue" method yet (see docs/INTERFACE_REQUESTS.md), so
 * edits are persisted via ILibrary.saveCues and overlaid on deck.getCues()
 * until the deck reloads them. If the deck implements an optional
 * `updateCue(id, patch)` it is used directly.
 */
import type { CuePoint, DeckId, IDeck } from '../../core/types';
import type { Ui } from './ui';

type Patch = Partial<Pick<CuePoint, 'color' | 'label'>>;
const overrides = new Map<string, Patch>();
let version = 0;
const memo = new Map<DeckId, { src: CuePoint[]; ver: number; out: CuePoint[] }>();

export function deckCues(u: Ui, deck: DeckId): CuePoint[] {
  const d = u.app.engine.decks[deck];
  const src = d?.getCues() ?? [];
  const m = memo.get(deck);
  if (m && m.src === src && m.ver === version) return m.out;
  const out = overrides.size === 0 ? src : src.map((c) => (overrides.has(c.id) ? { ...c, ...overrides.get(c.id) } : c));
  memo.set(deck, { src, ver: version, out });
  return out;
}

type DeckWithUpdate = IDeck & { updateCue?: (id: string, patch: Patch) => void };

export async function editCue(u: Ui, deck: DeckId, cueId: string, patch: Patch): Promise<void> {
  const d = u.app.engine.decks[deck] as DeckWithUpdate | undefined;
  const st = d?.getState();
  if (!d || !st?.trackId) return;
  if (typeof d.updateCue === 'function') {
    d.updateCue(cueId, patch);
  } else {
    overrides.set(cueId, { ...overrides.get(cueId), ...patch });
    version++;
  }
  const cues = deckCues(u, deck).map((c) => (c.id === cueId ? { ...c, ...patch } : c));
  await u.app.library.saveCues(st.trackId, cues);
}
