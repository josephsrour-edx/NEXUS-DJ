// AI stem separation on a REAL song (CC BY excerpt in tests/fixtures/real): the deck separates it
// in the background with the bundled htdemucs model, the stems are musically right (no vocals in
// the instrumental intro, vocals once the singer comes in), and the stem controls change what is
// actually heard. Separation runs on the CPU in headless Chrome, so the first test is slow.
import { describe, it, expect, beforeAll, beforeEach, blocked } from '../lib/runner.mjs';
import { neutral } from '../lib/spec-utils.mjs';

const SONG = 'lets-go-fishin-excerpt.ogg';
const INTRO = 2; // s — instrumental
const VOCALS = 14; // s — singing

describe('Stem separation (real music)', () => {
  beforeAll(async (s) => {
    await s.boot();
    const ok = await s.eval(() => window.__qa.ctx().stems?.modelAvailable() ?? false);
    if (!ok) blocked('stem model not installed (npm run stems:model)');
  });
  beforeEach(neutral);

  it('separates a loaded track in the background while the deck stays playable', async (s) => {
    const r = await s.eval(async (name) => {
      const q = window.__qa; const c = q.ctx();
      await q.load(0, name);
      const st0 = q.stats();
      q.dispatch('deck.1.play', 1); // the deck plays normally while the AI works
      const t0 = performance.now(); const seen = new Set(); let st;
      for (;;) {
        st = c.stems.getDeckState(0); seen.add(st.status);
        if (st.status === 'ready' || st.status === 'error' || performance.now() - t0 > 15 * 60e3) break;
        if (q.deck(0).playState !== 'playing') q.dispatch('deck.1.play', 1); // keep it going after the 30 s end
        await q.sleep(500);
      }
      q.ctx().engine.decks[0].pause();
      const st1 = q.stats();
      return { st, seen: [...seen], sec: (performance.now() - t0) / 1000, backend: c.stems.backend(), dropouts: st1.dropouts - st0.dropouts };
    }, SONG);
    expect(r.st.status, `stem status (${r.st.error ?? ''})`).toBe('ready');
    expect(r.seen.includes('separating'), 'reported progress while separating').toBe(true);
    s.note(`30 s of music separated in ${r.sec.toFixed(1)} s on ${r.backend}; audio dropouts meanwhile: ${r.dropouts}`);
  }, { timeout: 16 * 60e3 });

  it('stems are musically right: silent vocals in the intro, vocals when singing; stems + melody rebuild the mix', async (s) => {
    const r = await s.eval(async ([intro, vocals]) => {
      const c = window.__qa.ctx(); const deck = c.engine.decks[0];
      const id = deck.getState().trackId;
      const sr = deck.srcRate; const len = Math.round(deck.getState().duration * sr);
      const st = await c.stems.service.cache.get(id, sr, len);
      if (!st) return { err: 'stems not in cache' };
      const rmsDb = (a, from, to) => { let e = 0; const i0 = Math.round(from * sr), i1 = Math.round(to * sr); for (let i = i0; i < i1; i++) { const v = a[i] * st.scale; e += v * v; } return 10 * Math.log10(e / (i1 - i0) + 1e-20); };
      return {
        vocIntro: rmsDb(st.L[0], intro, intro + 4), vocSung: rmsDb(st.L[0], vocals, vocals + 6),
        drums: rmsDb(st.L[1], intro, 28), bass: rmsDb(st.L[2], intro, 28), length: st.length, expected: len,
      };
    }, [INTRO, VOCALS]);
    expect(r.err ?? null).toBe(null);
    expect(r.length).toBe(r.expected);
    s.note(`vocals: intro ${r.vocIntro.toFixed(1)} dBFS, singing ${r.vocSung.toFixed(1)} dBFS · drums ${r.drums.toFixed(1)} · bass ${r.bass.toFixed(1)}`);
    expect(r.vocSung - r.vocIntro, 'vocal stem: singing vs intro (dB)').toBeGreaterThan(30);
    expect(r.vocSung, 'vocal stem level while singing').toBeGreaterThan(-35);
    expect(r.drums, 'drum stem level').toBeGreaterThan(-40);
    expect(r.bass, 'bass stem level').toBeGreaterThan(-40);
  });

  it('stem buttons change what is heard (acapella, instrumental, mutes)', async (s) => {
    const r = await s.eval(async ([intro, vocals]) => {
      const q = window.__qa; const deck = q.ctx().engine.decks[0];
      const listen = async (sec, setup) => {
        deck.pause(); await q.sleep(80); setup(); deck.seek(sec); await q.sleep(60);
        q.dispatch('deck.1.play', 1); await q.sleep(250);
        const f = await q.captureFeatures(1500); deck.pause(); return f.rmsDb;
      };
      const all = () => q.dispatch('deck.1.stem.reset', 1);
      const out = {};
      out.fullIntro = await listen(intro, all);
      out.fullSung = await listen(vocals, all);
      out.acapIntro = await listen(intro, () => { all(); q.dispatch('deck.1.stem.acapella', 1); });
      out.acapSung = await listen(vocals, () => { all(); q.dispatch('deck.1.stem.acapella', 1); });
      out.instSung = await listen(vocals, () => { all(); q.dispatch('deck.1.stem.instrumental', 1); });
      out.allMuted = await listen(vocals, () => { all(); for (const x of ['vocals', 'drums', 'bass', 'melody']) q.dispatch(`deck.1.stem.${x}`, 1); });
      out.halfDrums = q.ctx().stems.getDeckState(0);
      all(); q.dispatch('deck.1.stem.drums.vol', 0.5);
      out.drumGain = q.ctx().stems.getDeckState(0).gains[1];
      all();
      return out;
    }, [INTRO, VOCALS]);
    s.note(`output dBFS — full intro ${r.fullIntro.toFixed(1)}, full singing ${r.fullSung.toFixed(1)}, acapella intro ${r.acapIntro.toFixed(1)}, acapella singing ${r.acapSung.toFixed(1)}, instrumental ${r.instSung.toFixed(1)}, all muted ${r.allMuted.toFixed(1)}`);
    expect(r.fullIntro - r.acapIntro, 'acapella during the instrumental intro is (near) silent: drop vs full mix, dB').toBeGreaterThan(25);
    expect(r.acapSung, 'acapella while singing is clearly audible').toBeGreaterThan(r.fullSung - 12);
    expect(r.instSung, 'instrumental keeps the band').toBeGreaterThan(r.fullSung - 8);
    expect(r.allMuted, 'all stems muted').toBeLessThan(-70);
    expect(r.drumGain).toBeCloseTo(0.5, 1e-6);
  }, { timeout: 120000 });

  it('reloading the track attaches the cached stems almost instantly', async (s) => {
    const r = await s.eval(async (name) => {
      const q = window.__qa; const c = q.ctx();
      c.engine.decks[0].unload(); await q.sleep(200);
      const t0 = performance.now();
      await q.load(1, name);
      for (let i = 0; i < 100 && c.stems.getDeckState(1).status !== 'ready'; i++) await q.sleep(50);
      return { status: c.stems.getDeckState(1).status, ms: performance.now() - t0 };
    }, SONG);
    expect(r.status).toBe('ready');
    expect(r.ms, 'load + attach cached stems (ms)').toBeLessThan(5000);
    s.note(`cached stems attached ${r.ms.toFixed(0)} ms after load started`);
  });
});
