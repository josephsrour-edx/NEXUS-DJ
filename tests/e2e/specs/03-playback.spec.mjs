// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// 4-deck simultaneous playback, transport rate, pitch fader, key lock, key shift — verified on state AND on captured output audio.
import { describe, it, expect, beforeAll, beforeEach } from '../lib/runner.mjs';
import { TOL, neutral, loadDecks, analyse } from '../lib/spec-utils.mjs';

describe('Four decks play simultaneously', () => {
  beforeAll(async (s) => { await s.boot(); await analyse(s, ['drums_120.wav', 'drums_124.wav', 'drums_128.wav', 'drums_140.wav']); });
  beforeEach(neutral);

  it('loads a track on each of the 4 decks', async (s) => {
    const ids = await loadDecks(s, ['drums_120.wav', 'drums_124.wav', 'drums_128.wav', 'drums_140.wav']);
    const st = await s.eval(() => window.__qa.decks());
    st.forEach((d, i) => { expect(d.trackId, `deck ${i + 1} trackId`).toBe(ids[i]); expect(d.playState, `deck ${i + 1}`).toBe('stopped'); expect(d.duration).toBeCloseTo(60, 0.05); });
  });

  it('all 4 decks advance at their rate for 10 s, meters non-zero, no dropouts', async (s) => {
    const r = await s.eval(async () => {
      const q = window.__qa; const st0 = q.stats();
      for (let n = 1; n <= 4; n++) q.dispatch(`deck.${n}.play`, 1);
      await q.sleep(1000);
      const samples = await q.sampleDecks(10000, 250);
      const meters = await q.meterAvg(1000);
      const cap = await q.captureFeatures(1000);
      const st1 = q.stats();
      return { samples, meters, cap, dropouts: st1.dropouts - st0.dropouts, dspLoad: st1.dspLoad };
    });
    const a = r.samples[0], b = r.samples.at(-1); const wall = (b.t - a.t) / 1000;
    for (let i = 0; i < 4; i++) {
      expect(b.decks[i].playState, `deck ${i + 1} playState`).toBe('playing');
      const adv = (b.decks[i].position - a.decks[i].position) / wall;
      expect(adv, `deck ${i + 1} position advance / wall clock`).toBeCloseTo(b.decks[i].rate, TOL.rateRel);
      const back = r.samples.some((x, k) => k && x.decks[i].position < r.samples[k - 1].decks[i].position - 1e-3);
      expect(back, `deck ${i + 1} position went backwards`).toBe(false);
      expect(r.meters.channels[i], `channel ${i + 1} meter`).toBeGreaterThan(0.01);
    }
    expect(r.meters.master, 'master meter').toBeGreaterThan(0.01);
    expect(r.cap.rmsDb, 'captured output RMS dBFS').toBeGreaterThan(-40);
    expect(r.dropouts, 'engine-reported dropouts during 11 s of 4-deck playback').toBe(0);
    s.note(`dspLoad ${r.dspLoad}`);
  }, { timeout: 60000 });

  it('pause stops position and output', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; for (let n = 1; n <= 4; n++) if (q.deck(n - 1).playState === 'playing') q.dispatch(`deck.${n}.play`, 1); await q.sleep(300); const p0 = q.decks().map((d) => d.position); await q.sleep(1000); const p1 = q.decks().map((d) => d.position); const cap = await q.captureFeatures(500); return { p0, p1, states: q.decks().map((d) => d.playState), cap }; });
    r.states.forEach((x, i) => expect(x, `deck ${i + 1}`).toBe('stopped'));
    r.p0.forEach((p, i) => expect(r.p1[i], `deck ${i + 1} position frozen`).toBeCloseTo(p, 1e-3));
    expect(r.cap.peak, 'output silent when all paused').toBeLessThan(1e-3);
  });
});

describe('Pitch fader, key lock, key shift', () => {
  beforeAll(async (s) => { await s.boot(); });
  beforeEach(neutral);

  it('pitch fader (deck.1.pitch) sets rate = 1 + fader × range; output frequency follows', async (s) => {
    await loadDecks(s, ['timecode_quadrature.wav']);
    const r = await s.eval(async () => {
      const q = window.__qa; const d = window.__nexus.engine.decks[0];
      q.dispatch('deck.1.pitch', 0.75); // bipolar: 0.5 = centre → pitchFader +0.5
      d.seek(5); d.play(); await q.sleep(500);
      const st = q.deck(0);
      const a = q.deck(0); const t0 = performance.now(); await q.sleep(3000); const b = q.deck(0); const wall = (performance.now() - t0) / 1000;
      const cap = await window.__qaTap.record(2000); const hz = q.dsp.zeroCrossHz(cap.channels[0], cap.sampleRate);
      d.pause();
      return { st, adv: (b.position - a.position) / wall, hz };
    });
    expect(r.st.pitchFader, 'pitchFader').toBeCloseTo(0.5, 0.01);
    const expected = 1 + r.st.pitchFader * r.st.tempoRange / 100;
    expect(r.st.rate, `rate (range ±${r.st.tempoRange}%)`).toBeCloseTo(expected, 1e-3);
    expect(r.adv, 'position advance').toBeCloseTo(r.st.rate, TOL.rateRel);
    expect(r.hz / 20.5, 'output frequency ratio (20.5 Hz timecode)').toBeCloseTo(r.st.rate, TOL.pitchRel * r.st.rate);
  });

  it('tempo_range cycles through the allowed ranges', async (s) => {
    const seen = await s.eval(async () => { const q = window.__qa; const out = []; for (let i = 0; i < 7; i++) { out.push(q.deck(0).tempoRange); q.dispatch('deck.1.tempo_range', 1); await q.sleep(20); } return out; });
    for (const v of seen) expect([6, 10, 16, 25, 50, 100].includes(v), `range ${v}`).toBe(true);
    expect(new Set(seen).size, 'cycles through several ranges').toBeGreaterThan(2);
  });

  const measure = async (s, { keyLock, keyShift = 0 }) => s.eval(async ([kl, ks]) => {
    const q = window.__qa; const d = window.__nexus.engine.decks[0];
    d.setTempoRange(10); d.setPitchFader(0.8); // +8 %
    if (kl) q.dispatch('deck.1.keylock', 1); // toggle on (neutral() turned it off)
    d.setKeyShift(ks);
    d.seek(2); d.play(); await q.sleep(700);
    const a = q.deck(0); const t0 = performance.now(); await q.sleep(2000); const b = q.deck(0); const wall = (performance.now() - t0) / 1000;
    const f = await q.captureFeatures(1500, { dominant: [200, 1000] });
    d.pause();
    return { keyLock: b.keyLock, rate: b.rate, adv: (b.position - a.position) / wall, hz: f.dominantHz, rms: f.rmsDb };
  }, [keyLock, keyShift]);

  it('without key lock, +8 % tempo raises 440 Hz to 475.2 Hz', async (s) => {
    await loadDecks(s, ['sine_440.wav']);
    const r = await measure(s, { keyLock: false });
    expect(r.rate).toBeCloseTo(1.08, 1e-3);
    expect(r.hz, 'output Hz').toBeCloseTo(440 * 1.08, 440 * 1.08 * TOL.pitchRel);
  });

  it('with key lock, +8 % tempo keeps 440 Hz (and still plays 8 % faster)', async (s) => {
    const r = await measure(s, { keyLock: true });
    expect(r.keyLock, 'keyLock state').toBe(true);
    expect(r.rate).toBeCloseTo(1.08, 1e-3);
    expect(r.hz, 'output Hz').toBeCloseTo(440, 440 * TOL.pitchRel);
    expect(r.rms, 'time-stretched output is not silent').toBeGreaterThan(-30);
    expect(r.adv, 'position advance with key lock').toBeCloseTo(1.08, 1.08 * TOL.rateRel);
  });

  it('key shift +1 semitone with key lock → 466.16 Hz', async (s) => {
    const r = await measure(s, { keyLock: true, keyShift: 1 });
    expect(r.hz, 'output Hz').toBeCloseTo(466.16, 466.16 * TOL.pitchRel);
  });

  it('keyshift_up / keyshift_down / keyshift_reset controls change keyShift state', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; q.dispatch('deck.1.keyshift_reset', 1); const a = q.deck(0).keyShift; q.dispatch('deck.1.keyshift_up', 1); q.dispatch('deck.1.keyshift_up', 1); const b = q.deck(0).keyShift; q.dispatch('deck.1.keyshift_down', 1); const c = q.deck(0).keyShift; q.dispatch('deck.1.keyshift_reset', 1); return [a, b, c, q.deck(0).keyShift]; });
    expect(r).toEqual([0, 2, 1, 0]);
  });

  it('pitch bend is temporary', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.setPitchFader(0); d.play(); await q.sleep(200); q.dispatch('deck.1.pitch_bend_up', 1); await q.sleep(200); const during = q.deck(0).rate; q.dispatch('deck.1.pitch_bend_up', 0); await q.sleep(300); const after = q.deck(0).rate; d.pause(); return { during, after }; });
    expect(r.during, 'rate while bending').toBeGreaterThan(1.0);
    expect(r.after, 'rate after release').toBeCloseTo(1, 1e-4);
  });
});
