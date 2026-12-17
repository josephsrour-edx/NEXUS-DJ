// Real-music workflow (CC BY excerpt of "Vibe Ace" by Kevin MacLeod, see tests/fixtures/real/ATTRIBUTION-qa.md):
// tags + analysis (constant grid), sync, hot cue + click-free loops, every FX on/off with tails that
// end, a recorded 2-deck mix, library persistence, MIDI Learn surviving a reload (fake MIDI = tested in
// simulation) and stems. Synthetic fixtures prove the maths; this proves it on a real recording.
// Run on the production build too: node tests/e2e/run.mjs --preview --spec 13
import { describe, it, expect, beforeAll, blocked } from '../lib/runner.mjs';
import { neutral, circDiff, median } from '../lib/spec-utils.mjs';

const VIBE = 'vibe-ace-excerpt.ogg';
const VIBE_BPM = 130;
const CHOICE = 'qa/choice-drum-bass.ogg'; // optional, CC BY-NC: not committed
// Independent reference grids (offline, librosa 0.11 onset envelope, best constant grid): BPM and first beat.
const REF = { [VIBE]: { bpm: 130.0, t0: 0.042 }, [CHOICE]: { bpm: 136.0, t0: 0.024 } };
const DEV = 'QA Real Pad';
const refPhase = (name, pos) => { const r = REF[name]; const x = ((pos - r.t0) * r.bpm) / 60; return x - Math.floor(x); };

describe('Real music workflow', () => {
  beforeAll(async (s) => {
    await s.newContext({ midi: { devices: [{ name: DEV }] } });
    await s.boot();
    await s.eval(async () => { await window.__qa.ctx().stems?.setSettings({ autoOnLoad: false }); });
    await neutral(s);
  });

  it('import reads the tags; analysis gives a constant 130 BPM grid on the beat and a plausible key', async (s) => {
    const r = await s.eval(async (n) => {
      const q = window.__qa; const id = await q.trackId(n); const a = (await q.waitAnalysis([id], 180000))[id];
      const t = await q.ctx().library.getTrack(id);
      return { a, t: { title: t.title, artist: t.artist, genre: t.genre, year: t.year, bpm: t.bpm } };
    }, VIBE);
    expect(r.a.ok, `analysis (${r.a.error ?? ''})`).toBe(true);
    const g = r.a.analysis.beatGrid;
    s.note(`tags ${JSON.stringify(r.t)} · BPM ${r.a.analysis.bpm} (conf ${r.a.analysis.bpmConfidence}) · key ${JSON.stringify(r.a.analysis.key)} · grid ${JSON.stringify(g.anchors)}`);
    expect(r.t.title).toBe('Vibe Ace');
    expect(r.t.artist).toBe('Kevin MacLeod');
    expect(r.a.analysis.bpm, 'BPM (file tag and independent analysis: 130)').toBeCloseTo(VIBE_BPM, 0.1);
    expect(g.anchors.length, 'constant grid by default: one anchor').toBe(1);
    // first beat vs the independent reference (onset envelopes lag attacks by ~10–30 ms; allow 40 ms)
    const per = 60 / VIBE_BPM;
    expect(Math.abs(circDiff(g.anchors[0].sec, REF[VIBE].t0, per)), 'grid offset vs reference (s)').toBeLessThanOrEqual(0.04);
    expect(r.a.analysis.key.tonic === 4 && r.a.analysis.key.mode === 'major', 'key E major (chroma: E, A, B dominant)').toBe(true);
  }, { timeout: 200000 });

  it('sync: deck 2 (same track, other bar, +4 % pitch) locks to deck 1 in tempo and beat phase, and holds 15 s', async (s) => {
    const smp = await s.eval(async (n) => {
      const q = window.__qa; const e = window.__nexus.engine;
      await q.load(0, n); await q.load(1, n);
      e.decks[1].setTempoRange(10); e.decks[1].setPitchFader(0.4);
      q.dispatch('deck.1.master', 1); e.decks[0].seek(3); e.decks[0].play(); e.decks[1].seek(9.77); e.decks[1].play();
      await q.sleep(500); q.dispatch('deck.2.sync', 1); await q.sleep(1500);
      const out = []; const t0 = performance.now();
      while (performance.now() - t0 < 15000) { const a = q.deck(0), b = q.deck(1); out.push({ pa: a.position, pb: b.position, bpm: b.bpm, sync: b.sync }); await q.sleep(250); }
      e.decks[0].pause(); e.decks[1].pause(); e.decks[1].setPitchFader(0); return out;
    }, VIBE);
    // same recording on both decks: the phase difference needs no reference grid at all
    const d = smp.map((x) => circDiff(((x.pa - x.pb) * VIBE_BPM) / 60, 0, 1));
    s.note(`phase diff (beats) median ${median(d).toFixed(4)} max |d| ${Math.max(...d.map(Math.abs)).toFixed(4)} over ${smp.length} samples`);
    expect(smp.at(-1).sync).toBe(true);
    expect(smp.at(-1).bpm).toBeCloseTo(VIBE_BPM, 0.01);
    expect(Math.abs(median(d)), 'median phase difference (beats)').toBeLessThanOrEqual(0.02);
    expect(Math.abs(median(d.slice(-10))), 'phase after 15 s (no drift)').toBeLessThanOrEqual(0.02);
  }, { timeout: 60000 });

  it('sync between two different real tracks (Choice 136 → Vibe Ace 130), phase vs independent grids', async (s) => {
    const have = await s.eval(async (n) => (await fetch('/__fixtures/' + encodeURIComponent(n))).ok, CHOICE);
    if (!have) blocked(`optional NC fixture ${CHOICE} not present (see tests/fixtures/real/ATTRIBUTION-qa.md)`);
    const smp = await s.eval(async ([a, b]) => {
      const q = window.__qa; const e = window.__nexus.engine; const id = await q.trackId(b); await q.waitAnalysis([id], 120000);
      await q.load(0, a); await q.load(1, b);
      q.dispatch('deck.1.master', 1); e.decks[0].seek(5); e.decks[0].play(); e.decks[1].seek(3.3); e.decks[1].play();
      await q.sleep(500); q.dispatch('deck.2.sync', 1); await q.sleep(1500);
      const out = []; for (let i = 0; i < 40; i++) { out.push({ pa: q.deck(0).position, pb: q.deck(1).position, bpm: q.deck(1).bpm }); await q.sleep(250); }
      e.decks[0].pause(); e.decks[1].pause(); return out;
    }, [VIBE, CHOICE]);
    const d = smp.map((x) => circDiff(refPhase(VIBE, x.pa), refPhase(CHOICE, x.pb), 1));
    s.note(`phase vs reference grids: median ${median(d).toFixed(4)} beats (${(median(d) * 60000 / VIBE_BPM).toFixed(1)} ms)`);
    expect(smp.at(-1).bpm).toBeCloseTo(VIBE_BPM, 0.01);
    expect(Math.abs(median(d)), 'audible offset between the two tracks (beats; 0.05 ≈ 23 ms)').toBeLessThanOrEqual(0.05);
  }, { timeout: 90000 });

  it('hot cue set on real audio lands exactly; a 1/2-beat loop at an arbitrary point does not click at the seam', async (s) => {
    await neutral(s);
    const r = await s.eval(async (n) => {
      const q = window.__qa; const e = window.__nexus.engine; const d = e.decks[0]; await q.load(0, n);
      d.setQuantize(false); d.deleteHotCue(0); d.seek(12.3456, true); await q.sleep(100); d.hotCue(0, true); d.hotCue(0, false);
      const stored = (await q.ctx().library.getCues(q.deck(0).trackId)).find((c) => c.kind === 'hot' && c.slot === 0)?.sec;
      d.seek(20, true); d.play(); await q.sleep(300); d.hotCue(0, true); const landed = q.deck(0).position; d.hotCue(0, false); d.pause();
      // HF burst metric: energy of the 2nd difference in 2 ms windows; loop vs straight play of the same audio
      const top = (L) => { const w = 96; let m = 0; for (let i = 4800; i + w < L.length; i += w / 2) { let s = 0; for (let j = i; j < i + w; j++) { const v = L[j] - 2 * L[j - 1] + L[j - 2]; s += v * v; } if (s > m) m = s; } return m; };
      const take = async (loop) => { d.pause(); d.exitLoop(); d.seek(17.4321, true); await q.sleep(80); d.play(); if (loop) d.autoLoop(0.5); const cap = await window.__qaTap.record(2200, {}); d.pause(); d.exitLoop(); return top(cap.channels[0]); };
      const play = await take(false); const loop = await take(true);
      return { stored, landed, play, loop };
    }, VIBE);
    s.note(`hot cue landed at ${r.landed.toFixed(4)} s · seam HF burst: loop/play max ratio ${(r.loop / r.play).toFixed(2)}`);
    expect(r.stored, 'stored hot cue (s)').toBeCloseTo(12.3456, 1e-6);
    expect(r.landed, 'position right after the jump (s; state is published at 60 Hz)').toBeCloseTo(12.3456, 0.02);
    expect(r.loop / r.play, 'loop seams add no high-frequency burst beyond the music itself').toBeLessThan(1.5);
  }, { timeout: 60000 });

  it('every FX type changes the sound and its tail ends after FX off (no stuck tails)', async (s) => {
    await neutral(s);
    const r = await s.eval(async (n) => {
      const q = window.__qa; const e = window.__nexus.engine; const d = e.decks[0]; await q.load(0, n);
      d.seek(15); d.play(); await q.sleep(300); const dry = await q.captureFeatures(800, { bands: { lo: [20, 250], hi: [4000, 16000] } }); d.pause();
      const out = {};
      for (const t of e.effects.descriptors.map((x) => x.type)) {
        e.effects.setUnit(0, { enabled: true, targets: [{ kind: 'channel', ch: 0 }] }); e.effects.setSlot(0, 0, { type: t, on: true });
        d.seek(15); d.play(); await q.sleep(1200);
        const wet = await q.captureFeatures(800, { bands: { lo: [20, 250], hi: [4000, 16000] } });
        e.effects.setUnit(0, { enabled: false }); await q.sleep(200); d.pause(); await q.sleep(7000);
        const tail = await q.captureFeatures(300);
        out[t] = { dHi: wet.bands.hi - dry.bands.hi, dLo: wet.bands.lo - dry.bands.lo, dRms: wet.rmsDb - dry.rmsDb, tail: tail.rmsDb };
      }
      e.effects.setSlot(0, 0, { type: 'echo', on: false }); return out;
    }, VIBE);
    s.note(Object.entries(r).map(([t, v]) => `${t}: Δhi ${v.dHi.toFixed(1)} Δlo ${v.dLo.toFixed(1)} tail ${Number.isFinite(v.tail) ? v.tail.toFixed(0) : '-inf'}`).join(' · '));
    // insert effects replace the music at the default 50 % (they were inaudible under a full-level dry before)
    expect(r.lpf.dHi, 'LPF cuts the treble (dB)').toBeLessThan(-6);
    expect(r.hpf.dLo, 'HPF cuts the bass (dB)').toBeLessThan(-4);
    expect(r.brake.dRms, 'Brake stops the music (dB)').toBeLessThan(-10);
    for (const [t, v] of Object.entries(r)) {
      expect(Math.max(Math.abs(v.dHi), Math.abs(v.dLo), Math.abs(v.dRms)), `${t}: audible change vs dry (dB)`).toBeGreaterThan(0.5);
      expect(Number.isFinite(v.tail) ? v.tail : -200, `${t}: output 7 s after FX off with the deck paused (dBFS)`).toBeLessThan(-90);
    }
  }, { timeout: 240000 });

  it('recording a 15 s two-deck mix gives a clean, decodable WAV of the right length', async (s) => {
    await neutral(s);
    const r = await s.eval(async (n) => {
      const q = window.__qa; const e = window.__nexus.engine; await q.load(0, n); await q.load(1, n);
      e.mixer.setChannel(0, { xfAssign: 'A' }); e.mixer.setChannel(1, { xfAssign: 'B' });
      q.dispatch('deck.1.master', 1); e.decks[0].seek(2); e.decks[0].play(); e.decks[1].seek(14); e.decks[1].play(); q.dispatch('deck.2.sync', 1);
      await e.recorder.start({ format: 'wav16', fileName: 'qa-real-mix' }); const t0 = performance.now();
      for (let i = 0; i <= 14; i++) { e.mixer.setMaster({ crossfader: -1 + (2 * i) / 14 }); await q.sleep(1000); }
      const { blob } = await e.recorder.stop(); const wall = (performance.now() - t0) / 1000; e.decks[0].pause(); e.decks[1].pause();
      const info = await q.inspectWav(blob);
      const buf = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(await blob.arrayBuffer());
      const m = buf.getChannelData(0); let pk = 0, run = 0, gaps = 0;
      for (let i = 0; i < m.length; i++) { const a = Math.abs(m[i]); if (a > pk) pk = a; if (m[i] === 0) { if (++run === Math.round(buf.sampleRate / 100)) gaps++; } else run = 0; }
      return { wall, dur: info.duration, valid: info.valid, decoded: buf.duration, peak: pk, gaps };
    }, VIBE);
    s.note(`wall ${r.wall.toFixed(2)} s · file ${r.dur.toFixed(2)} s · peak ${r.peak.toFixed(3)} · 10 ms silent gaps ${r.gaps}`);
    expect(r.valid).toBe(true);
    expect(r.dur, 'file duration vs wall clock').toBeCloseTo(r.wall, 0.25);
    expect(r.decoded).toBeCloseTo(r.dur, 0.01);
    expect(r.peak, 'audible').toBeGreaterThan(0.1);
    expect(r.peak, 'no clipping').toBeLessThan(1);
    expect(r.gaps, 'no dropouts written to the file (10 ms runs of digital silence)').toBe(0);
  }, { timeout: 60000 });

  it('playlist, search, rating and a MIDI-learned fader all survive a reload [SIM]', async (s) => {
    await s.eval(async ([n, DEV]) => {
      const q = window.__qa; const L = q.ctx().library; const id = await q.trackId(n);
      const pl = await L.createPlaylist({ name: 'QA Real Set', kind: 'playlist', parentId: null }); await L.addToPlaylist(pl.id, [id]);
      await L.updateTrack(id, { rating: 4, comment: 'opener' });
      const cm = window.__nexus.controllers; await cm.init();
      let cap = null; const stop = cm.startLearn((c) => { cap ??= c; }); await q.sleep(50); window.__fakeMidi.send(DEV, [0xb0, 0x07, 0x40]); await q.sleep(150); stop();
      const dev = cm.listDevices().find((d) => d.name === DEV && d.direction !== 'output'); const now = Date.now();
      await cm.saveProfile({ id: 'qa-real-learn', name: 'QA learned', version: 1, match: { namePatterns: [`^${DEV}$`] }, transport: 'midi', modifiers: [], mappings: [{ id: 'm1', layer: '', ...cap.suggestion, control: 'mixer.2.fader' }], support: 'generic', createdAt: now, updatedAt: now });
      cm.bindProfile(dev.id, 'qa-real-learn');
    }, [VIBE, DEV]);
    await s.reload();
    const r = await s.eval(async (DEV) => {
      const q = window.__qa; const L = q.ctx().library; await q.sleep(1000);
      const p = (await L.listPlaylists()).find((x) => x.name === 'QA Real Set');
      const found = (await L.queryTracks({ text: 'macleod', limit: 10 })).tracks.map((t) => ({ title: t.title, rating: t.rating, comment: t.comment }));
      const m = window.__nexus.engine.mixer;
      window.__fakeMidi.send(DEV, [0xb0, 0x07, 0x00]); await q.sleep(200); const lo = m.getChannel(1).fader;
      window.__fakeMidi.send(DEV, [0xb0, 0x07, 0x7f]); await q.sleep(200); const hi = m.getChannel(1).fader;
      return { pl: p?.trackIds?.length ?? 0, found, lo, hi };
    }, DEV);
    expect(r.pl, 'playlist kept its track').toBe(1);
    expect(r.found.some((t) => t.title === 'Vibe Ace' && t.rating === 4 && t.comment === 'opener'), `search by artist after reload: ${JSON.stringify(r.found)}`).toBe(true);
    expect(r.lo, 'learned CC moves the fader after reload (0)').toBeCloseTo(0, 0.01);
    expect(r.hi, 'learned CC moves the fader after reload (127)').toBeCloseTo(1, 0.01);
  }, { timeout: 60000 });

  it('stems on the real track: separated in the background, no vocals in this instrumental, stem buttons work', async (s) => {
    const ok = await s.eval(() => window.__qa.ctx().stems?.modelAvailable() ?? false);
    if (!ok) blocked('stem model not installed (npm run stems:model)');
    await neutral(s);
    const r = await s.eval(async (n) => {
      const q = window.__qa; const c = q.ctx(); const deck = c.engine.decks[0];
      await q.load(0, n); const t0 = performance.now(); c.stems.separateDeck(0);
      let st; for (;;) { st = c.stems.getDeckState(0); if (st.status === 'ready' || st.status === 'error' || performance.now() - t0 > 12 * 60e3) break; await q.sleep(500); }
      const sec = (performance.now() - t0) / 1000;
      if (st.status !== 'ready') return { st, sec };
      const sr = deck.srcRate; const len = Math.round(deck.getState().duration * sr);
      const p = await c.stems.service.cache.get(deck.getState().trackId, sr, len);
      const db = (a) => { let e = 0, k = 0; for (let i = 0; i < a.length; i += 5) { const v = a[i] * p.scale; e += v * v; k++; } return 10 * Math.log10(e / k + 1e-20); };
      const listen = async (setup) => { deck.pause(); setup(); deck.seek(12); await q.sleep(60); deck.play(); await q.sleep(250); const f = await q.captureFeatures(1200); deck.pause(); return f.rmsDb; };
      const all = () => q.dispatch('deck.1.stem.reset', 1);
      const full = await listen(all);
      const drums = await listen(() => { all(); for (const x of ['vocals', 'bass', 'melody']) q.dispatch(`deck.1.stem.${x}`, 1); });
      const none = await listen(() => { all(); for (const x of ['vocals', 'drums', 'bass', 'melody']) q.dispatch(`deck.1.stem.${x}`, 1); });
      all(); await c.stems.setSettings({ autoOnLoad: false });
      return { st, sec, backend: c.stems.backend(), vocals: db(p.L[0]), drumsDb: db(p.L[1]), bass: db(p.L[2]), full, drums, none };
    }, VIBE);
    expect(r.st.status, `stems (${r.st.error ?? ''})`).toBe('ready');
    s.note(`30 s separated in ${r.sec.toFixed(0)} s on ${r.backend} · stems dBFS vocals ${r.vocals.toFixed(1)} drums ${r.drumsDb.toFixed(1)} bass ${r.bass.toFixed(1)} · out full ${r.full.toFixed(1)} drums-only ${r.drums.toFixed(1)} muted ${r.none.toFixed(1)}`);
    expect(r.drumsDb - r.vocals, 'instrumental track: vocal stem far below drums (dB)').toBeGreaterThan(15);
    expect(r.drums, 'drums-only is audible').toBeGreaterThan(r.full - 20);
    expect(r.none, 'all stems muted is silent').toBeLessThan(-70);
  }, { timeout: 13 * 60e3 });
});
