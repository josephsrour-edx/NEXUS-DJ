// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// Beat sync: tempo match AND phase alignment, measured against the fixtures' ground-truth grids.
import { describe, it, expect, beforeAll } from '../lib/runner.mjs';
import { TOL, truth, neutral, loadDecks, analyse, truthPhase, circDiff, median } from '../lib/spec-utils.mjs';

async function phaseSamples(s, n = 25, every = 200) {
  return s.eval(async ([n, every]) => { const q = window.__qa; const out = []; for (let i = 0; i < n; i++) { const [a, b] = [q.deck(0), q.deck(1)]; out.push({ a: { pos: a.position, bpm: a.bpm, rate: a.rate, phase: a.beatPhase }, b: { pos: b.position, bpm: b.bpm, rate: b.rate, phase: b.beatPhase, sync: b.sync } }); await q.sleep(every); } return out; }, [n, every]);
}

describe('Sync', () => {
  beforeAll(async (s) => { await s.boot(); const r = await analyse(s, ['drums_128.wav', 'drums_124.wav', 'drums_90.wav']); for (const [n, v] of Object.entries(r)) if (!v?.ok) throw new Error(`analysis failed for ${n}: ${v?.error}`); });
  // NOTE: tests 1→4 are a sequence on the same playing decks (no per-test reset).

  it('deck 2 (124) syncs to master deck 1 (128): BPM and beat phase', async (s) => {
    await neutral(s);
    await loadDecks(s, ['drums_128.wav', 'drums_124.wav']);
    await s.eval(async () => { const q = window.__qa; const e = window.__nexus.engine; q.dispatch('deck.1.master', 1); e.decks[0].seek(4.0); e.decks[0].play(); e.decks[1].seek(7.31); e.decks[1].play(); await q.sleep(500); q.dispatch('deck.2.sync', 1); await q.sleep(2500); });
    const smp = await phaseSamples(s);
    const g1 = truth.files['drums_128.wav'].grid, g2 = truth.files['drums_124.wav'].grid;
    const last = smp.at(-1);
    expect(last.b.sync, 'deck 2 sync flag').toBe(true);
    expect(last.b.bpm, 'deck 2 effective BPM').toBeCloseTo(128, TOL.syncBpm);
    expect(last.b.rate, 'deck 2 rate').toBeCloseTo(128 / 124, 5e-4);
    // phase from positions & truth grids (independent of the app's own grid)
    const diffs = smp.map((x) => circDiff(truthPhase(x.a.pos, g1), truthPhase(x.b.pos, g2), 1));
    s.note(`phase diff (beats): median ${median(diffs).toFixed(4)}, max |d| ${Math.max(...diffs.map(Math.abs)).toFixed(4)}`);
    expect(Math.abs(median(diffs)), 'median beat-phase difference (beats)').toBeLessThanOrEqual(TOL.syncPhaseBeats);
    expect(Math.max(...diffs.map(Math.abs)), 'worst sampled phase difference (beats; includes state publish jitter)').toBeLessThanOrEqual(0.06);
    // the app's own phase meter must agree
    const own = smp.map((x) => circDiff(x.a.phase, x.b.phase, 1));
    expect(Math.abs(median(own)), 'DeckState.beatPhase difference').toBeLessThanOrEqual(TOL.syncPhaseBeats);
  }, { timeout: 60000 });

  it('sync holds over 20 s (no drift)', async (s) => {
    await s.sleep(20000);
    const smp = await phaseSamples(s, 10);
    const g1 = truth.files['drums_128.wav'].grid, g2 = truth.files['drums_124.wav'].grid;
    const diffs = smp.map((x) => circDiff(truthPhase(x.a.pos, g1), truthPhase(x.b.pos, g2), 1));
    expect(Math.abs(median(diffs)), 'phase after 20 s').toBeLessThanOrEqual(TOL.syncPhaseBeats);
  }, { timeout: 60000 });

  it('pitch change on master propagates to synced deck', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const e = window.__nexus.engine; e.decks[0].setTempoRange(10); e.decks[0].setPitchFader(0.2); await q.sleep(800); return [q.deck(0).bpm, q.deck(1).bpm]; });
    expect(r[0]).toBeCloseTo(128 * 1.02, 0.02);
    expect(r[1], 'synced deck follows master').toBeCloseTo(r[0], TOL.syncBpm);
  });

  it('turning sync off keeps the current tempo (no jump)', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const before = q.deck(1).bpm; q.dispatch('deck.2.sync', 1); await q.sleep(300); return { before, after: q.deck(1).bpm, sync: q.deck(1).sync }; });
    expect(r.sync).toBe(false);
    expect(r.after).toBeCloseTo(r.before, 0.01);
  });

  it('half/double tempo: 90 BPM deck syncs to 128? (documents behaviour; expects rate within tempo range or refusal)', async (s) => {
    await neutral(s);
    await loadDecks(s, ['drums_128.wav', 'drums_90.wav']);
    const r = await s.eval(async () => { const q = window.__qa; const e = window.__nexus.engine; e.decks[0].setPitchFader(0); q.dispatch('deck.1.master', 1); e.decks[0].play(); e.decks[1].play(); q.dispatch('deck.2.sync', 1); await q.sleep(1500); const b = q.deck(1); e.decks[0].pause(); e.decks[1].pause(); return { bpm: b.bpm, rate: b.rate, sync: b.sync }; });
    s.note(`90→128 sync result: ${JSON.stringify(r)}`);
    if (r.sync) expect([128, 64, 256].some((x) => Math.abs(r.bpm - x) < 0.05), `synced bpm ${r.bpm} should be 128 or a half/double multiple`).toBe(true);
  });
});
