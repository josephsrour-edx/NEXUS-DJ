import { describe, it, expect } from 'vitest';
import { SyncManager, type SyncDeckView } from '../../../src/audio/sync';
import { DropoutDetector } from '../../../src/audio/meters';
import type { DeckId } from '../../../src/core/types';

class FakeDeck implements SyncDeckView {
  loaded = true; playing = false; synced = false; bpm: number | null = 128; beat = 0;
  constructor(readonly id: DeckId) {}
  isLoaded() { return this.loaded; }
  isPlaying() { return this.playing; }
  isSynced() { return this.synced; }
  effectiveBpm() { return this.bpm; }
  beatAtFrame() { return this.beat; }
}

describe('SyncManager master selection', () => {
  const make = () => {
    const decks = [0, 1, 2, 3].map((i) => new FakeDeck(i as DeckId));
    return { decks, sm: new SyncManager(() => decks) };
  };

  it('first playing synced deck becomes master', () => {
    const { decks, sm } = make();
    decks[2].synced = true;
    decks[1].synced = true;
    sm.update();
    expect(sm.master).toBeNull();
    decks[2].playing = true;
    sm.update();
    expect(sm.master).toBe(2);
    expect(sm.leaderFor(decks[1])).toBe(decks[2]);
    expect(sm.leaderFor(decks[2])).toBeNull();
  });

  it('engaging sync with no master follows a playing deck', () => {
    const { decks, sm } = make();
    decks[0].playing = true;
    decks[1].synced = true;
    sm.onSyncEngaged(decks[1]);
    expect(sm.master).toBe(0);
  });

  it('hands master over when the auto master stops; explicit master stays', () => {
    const { decks, sm } = make();
    decks[0].synced = decks[1].synced = true;
    decks[0].playing = decks[1].playing = true;
    sm.update();
    expect(sm.master).toBe(0);
    decks[0].playing = false;
    sm.update();
    expect(sm.master).toBe(1);
    sm.setMaster(3, true);
    decks[3].playing = false;
    sm.update();
    expect(sm.master).toBe(3);
    decks[3].loaded = false;
    sm.update();
    expect(sm.master).toBe(1);
  });

  it('master clock reports bpm and beat phase', () => {
    const { decks, sm } = make();
    decks[1].bpm = 124;
    decks[1].beat = 33.25;
    sm.setMaster(1);
    expect(sm.clock(0)).toEqual({ bpm: 124, deck: 1, beatPhase: 0.25 });
    decks[1].bpm = null;
    sm.update();
    expect(sm.clock(0)).toBeNull();
  });
});

describe('DropoutDetector', () => {
  const SR = 48000;
  it('ignores delivery jitter and slow clock drift', () => {
    const d = new DropoutDetector(SR);
    let frame = 0;
    for (let t = 0; t <= 10000; t += 16) {
      frame = Math.round((t / 1000) * SR * 1.00005); // +50 ppm drift
      const jitter = t % 160 === 0 ? 40 : 0; // a late message every 10th tick
      d.observe(t + jitter, frame);
    }
    expect(d.dropouts).toBe(0);
  });

  it('counts a real underrun (lost render time)', () => {
    const d = new DropoutDetector(SR);
    let lost = 0;
    for (let t = 0; t <= 10000; t += 16) {
      if (t === 5008) lost += 2048; // ~43 ms of audio not rendered
      d.observe(t, Math.round((t / 1000) * SR) - lost);
    }
    expect(d.dropouts).toBeGreaterThanOrEqual(1);
    expect(d.lostFrames).toBeGreaterThan(1500);
  });
});
