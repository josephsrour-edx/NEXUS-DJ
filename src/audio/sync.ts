/**
 * Sync master selection + master clock. Pure logic over a minimal deck view
 * (unit-tested with fakes).
 *
 * Rules: an explicitly chosen master stays master while loaded. With no
 * master, the first playing synced deck becomes master; if a deck engages
 * sync while no synced deck plays, a playing deck (synced or not) is used.
 * When the master stops, another playing synced deck takes over (tempo kept).
 */
import type { DeckId } from '../core/types';

export interface SyncDeckView {
  readonly id: DeckId;
  isLoaded(): boolean;
  isPlaying(): boolean;
  isSynced(): boolean;
  /** Effective bpm (original × rate) or null if unknown. */
  effectiveBpm(): number | null;
  /** Absolute fractional beat at the given frame, null without a grid. */
  beatAtFrame(frame: number): number | null;
}

export class SyncManager {
  private masterId: DeckId | null = null;
  private explicit = false;
  onChange: (() => void) | null = null;

  constructor(private decks: () => readonly SyncDeckView[]) {}

  get master(): DeckId | null { return this.masterId; }

  setMaster(id: DeckId | null, explicit = true): void {
    if (this.masterId === id) { this.explicit = explicit && id !== null; return; }
    this.masterId = id;
    this.explicit = explicit && id !== null;
    this.onChange?.();
  }

  masterDeck(): SyncDeckView | null {
    if (this.masterId === null) return null;
    return this.decks().find((d) => d.id === this.masterId) ?? null;
  }

  /** Re-evaluate master selection. Call on play/stop/load/sync changes and periodically. */
  update(): void {
    const decks = this.decks();
    const m = this.masterDeck();
    if (m && (!m.isLoaded() || m.effectiveBpm() === null)) {
      this.setMaster(null, false);
    } else if (m && !m.isPlaying() && !this.explicit) {
      const other = decks.find((d) => d !== m && d.isSynced() && d.isPlaying() && d.effectiveBpm() !== null);
      if (other) this.setMaster(other.id, false);
    }
    if (this.masterId === null) {
      const first = decks.find((d) => d.isSynced() && d.isPlaying() && d.effectiveBpm() !== null);
      if (first) this.setMaster(first.id, false);
    }
  }

  /** A deck engaged sync: make sure there is someone to follow. */
  onSyncEngaged(deck: SyncDeckView): void {
    this.update();
    if (this.masterId !== null) return;
    const decks = this.decks();
    const playing = decks.find((d) => d !== deck && d.isPlaying() && d.effectiveBpm() !== null);
    if (playing) this.setMaster(playing.id, false);
    else if (deck.effectiveBpm() !== null) this.setMaster(deck.id, false);
  }

  /** Deck the given deck should follow, or null when it is the master / nothing to follow. */
  leaderFor(deck: SyncDeckView): SyncDeckView | null {
    const m = this.masterDeck();
    if (!m || m === deck || m.id === deck.id) return null;
    return m.effectiveBpm() !== null ? m : null;
  }

  clock(frame: number): { bpm: number; deck: DeckId | null; beatPhase: number } | null {
    const m = this.masterDeck();
    if (!m) return null;
    const bpm = m.effectiveBpm();
    if (bpm === null) return null;
    const b = m.beatAtFrame(frame);
    return { bpm, deck: m.id, beatPhase: b === null ? 0 : b - Math.floor(b) };
  }
}
