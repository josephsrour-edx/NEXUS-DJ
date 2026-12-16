// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// Import (all containers/codecs, tags, artwork, broken files) and analysis accuracy vs tests/fixtures/audio/truth.json.
import { describe, it, expect, beforeAll } from '../lib/runner.mjs';
import { TOL, truth, fixtureNames, circDiff, keyStr, analyse } from '../lib/spec-utils.mjs';

const importable = fixtureNames((t) => t.kind !== 'broken' && t.format);
const tagged = fixtureNames((t) => t.tags);
const analysed = fixtureNames((t) => ['drums', 'tempo-change', 'key', 'loudness', 'silence', 'click'].includes(t.kind) && !(t.lossy && t.kind === 'tagged'));

describe('Import', () => {
  let recs = {};
  beforeAll(async (s) => {
    await s.boot();
    const list = await s.eval((names) => window.__qa.importFixtures(names), importable);
    for (const r of list) recs[r.fileName] = r;
  });

  it(`imports every valid fixture (${importable.length} files: wav/aiff/flac/mp3/m4a/ogg/opus)`, async () => {
    const missing = importable.filter((n) => !recs[n]);
    expect(missing, 'files not imported').toEqual([]);
  });

  it('reports durations within tolerance', async () => {
    const bad = [];
    for (const n of importable) { const r = recs[n]; const t = truth.files[n]; if (!r) continue; if (r.duration == null || Math.abs(r.duration - t.duration) > (t.durationTolerance ?? TOL.durationSec)) bad.push(`${n}: ${r.duration} vs ${t.duration}`); }
    expect(bad).toEqual([]);
  });

  for (const n of tagged) {
    it(`reads tags of ${n} (${truth.files[n].tagSource ?? truth.files[n].codec})`, async () => {
      const r = recs[n]; expect(r, 'imported').toBeDefined();
      const t = truth.files[n].tags;
      for (const k of ['title', 'artist', 'album', 'genre', 'comment']) if (t[k] != null) expect(r[k], k).toBe(t[k]);
      if (t.year != null) expect(r.year, 'year').toBe(t.year);
      if (t.bpm != null) expect(r.bpm, 'tag bpm').toBe(t.bpm);
      if (t.key != null) expect(keyStr(r.key), 'tag key').toBe(keyStr(t.key));
      if (truth.files[n].hasArtwork) expect(r.artworkId, 'artwork extracted').toBeTruthy();
    });
  }

  it('artwork URL resolves to a loadable image', async (s) => {
    const n = tagged.find((x) => truth.files[x].hasArtwork && recs[x]?.artworkId);
    expect(n, 'a fixture with extracted artwork').toBeDefined();
    const ok = await s.eval(async (id) => { const url = await window.__nexus.library.getArtworkUrl(id); if (!url) return 'no url'; const img = new Image(); img.src = url; try { await img.decode(); return img.naturalWidth === 16 ? 'ok' : `width ${img.naturalWidth}`; } catch (e) { return 'decode failed ' + e; } }, recs[n].artworkId);
    expect(ok).toBe('ok');
  });

  it('broken files are rejected or flagged without uncaught errors, and the app stays responsive', async (s) => {
    s.allowConsoleErrors(/decod|unsupported|corrupt|invalid|broken|empty|EncodingError|Unable to|failed to (import|read|parse)/i);
    const r = await s.eval(async (names) => { const out = {}; for (const n of names) { try { const recs = await window.__qa.importFixtures([n]); out[n] = recs.length ? `record(status=${recs[0].analysisStatus})` : 'rejected'; } catch (e) { out[n] = 'threw:' + e.message; } } return out; }, fixtureNames((t) => t.kind === 'broken'));
    s.note(JSON.stringify(r));
    for (const v of Object.values(r)) expect(v.startsWith('threw:') && /undefined|null|TypeError/.test(v), 'crash-like error').toBe(false);
    const alive = await s.eval(() => window.__nexus.library.queryTracks({ limit: 1 }).then((x) => x.total));
    expect(alive).toBeGreaterThan(0);
  });

  it('re-importing the same file does not create silent duplicates', async (s) => {
    const r = await s.eval(async () => { const before = (await window.__nexus.library.queryTracks({})).total; await window.__qa.importFixtures(['tagged_info.wav']); const after = (await window.__nexus.library.queryTracks({})).total; const dups = await window.__nexus.library.findDuplicates(); return { before, after, dups: dups.length }; });
    expect(r.after === r.before || r.dups > 0, `before ${r.before}, after ${r.after}, duplicate groups ${r.dups}`).toBe(true);
  });
});

describe('Analysis accuracy vs ground truth', () => {
  let res = {};
  beforeAll(async (s) => { await s.boot(); res = await analyse(s, analysed, 600000); });

  for (const n of analysed) {
    const t = truth.files[n];
    it(`${n}: analysis completes`, async () => {
      expect(res[n]?.ok, `analysis error: ${res[n]?.error}`).toBe(true);
      const a = res[n].analysis;
      expect(Math.abs(a.duration - t.duration), 'duration').toBeLessThanOrEqual(TOL.durationSec);
      expect(a.waveform?.len, 'waveform points').toBeGreaterThan(0);
      expect(a.waveform.nonZero, 'waveform has content').toBe(t.kind !== 'silence-only');
      expect(Math.abs(a.waveform.len - a.duration * a.waveform.pps), 'waveform length ≈ duration × pps').toBeLessThanOrEqual(a.waveform.pps * 0.1 + 2);
    }, { timeout: 30000 });

    if (t.bpm && t.kind !== 'loudness' && t.kind !== 'tempo-change') {
      it(`${n}: BPM ${t.bpm} ±${TOL.bpm}`, async (s) => {
        const a = res[n]?.analysis; expect(a, 'analysis').toBeDefined();
        const ratio = a.bpm / t.bpm;
        if (Math.abs(ratio - 2) < 0.02 || Math.abs(ratio - 0.5) < 0.01) s.note(`octave error: detected ${a.bpm}`);
        expect(a.bpm, 'bpm').toBeCloseTo(t.bpm, TOL.bpm);
      });
      if (t.kind === 'drums' || t.kind === 'click' || t.kind === 'silence') {
        it(`${n}: beat grid phase within ${TOL.gridPhaseSec * 1000} ms and downbeat correct`, async () => {
          const g = res[n]?.analysis?.beatGrid; expect(g?.anchors?.length, 'grid anchors').toBeGreaterThan(0);
          const spb = 60 / t.bpm; const a0 = g.anchors[0];
          const d = circDiff(a0.sec, t.grid.firstBeatSec, spb);
          expect(Math.abs(d), `first anchor ${a0.sec}s vs truth beat ${t.grid.firstBeatSec}s (mod ${spb.toFixed(4)}s)`).toBeLessThanOrEqual(TOL.gridPhaseSec);
          const k = Math.round((t.grid.downbeatSec - a0.sec) / spb);
          const idx = a0.beatIndex + k;
          expect((((idx - g.downbeatPhase) % g.beatsPerBar) + g.beatsPerBar) % g.beatsPerBar, 'downbeat (beat "1") position').toBe(0);
        });
      }
    }
    if (t.kind === 'tempo-change') {
      it(`${n}: default constant grid — one BPM for the whole track`, async () => {
        const g = res[n]?.analysis?.beatGrid; expect(g?.anchors?.length, 'anchors (constant mode)').toBe(1);
        const bpm = res[n].analysis.bpm;
        expect(bpm, 'track BPM equals the grid BPM').toBe(g.anchors[0].bpm);
        expect(bpm > 119.5 && bpm < 126.5, `constant BPM ${bpm} between the two tempos`).toBe(true);
      });
      it(`${n}: dynamic mode (Settings › Analysis) gives a variable-tempo grid (120 → 126 at ${t.tempoChangeSec.toFixed(2)} s)`, async (s) => {
        const g = await s.eval(async ([name]) => {
          const app = window.__nexus; const id = await window.__qa.trackId(name);
          app.setAnalysisSettings({ gridMode: 'dynamic' });
          try {
            app.analyze([id], true);
            const t0 = performance.now();
            for (;;) {
              const a = await app.library.getAnalysis(id);
              if (a && a.beatGrid.anchors.length >= 2) return a.beatGrid;
              if (performance.now() - t0 > 120000) return a?.beatGrid ?? null;
              await new Promise((r) => setTimeout(r, 250));
            }
          } finally { app.setAnalysisSettings({ gridMode: 'constant' }); }
        }, [n]);
        expect(g?.anchors?.length, 'needs ≥2 anchors').toBeGreaterThanOrEqual(2);
        const before = g.anchors.filter((x) => x.sec < t.tempoChangeSec - 1); const after = g.anchors.filter((x) => x.sec > t.tempoChangeSec + 1 || (x.sec >= t.tempoChangeSec - 0.6 && x.bpm > 123));
        expect(before.at(-1)?.bpm, 'bpm before change').toBeCloseTo(120, 0.2);
        expect(after[0]?.bpm, 'bpm after change').toBeCloseTo(126, 0.2);
        const change = g.anchors.find((x) => x.bpm > 123);
        expect(Math.abs(change.sec - t.tempoChangeSec), 'change point (s)').toBeLessThanOrEqual(0.5);
      }, { timeout: 150000 });
    }
    if (t.key) {
      it(`${n}: key ${t.key.name} (${t.key.camelot})`, async (s) => {
        const a = res[n]?.analysis; expect(a?.key, 'key').toBeDefined();
        if (keyStr(a.key) !== keyStr(t.key) && t.relativeKey && keyStr(a.key) === t.relativeKey) s.note(`relative-key confusion: got ${t.relativeKey}`);
        expect(keyStr(a.key)).toBe(keyStr(t.key));
      });
    }
    if (t.kind === 'loudness') {
      it(`${n}: loudness ${t.lufs} LUFS ±${TOL.lufs}, peak −20 dBFS, auto-gain`, async () => {
        const a = res[n]?.analysis;
        expect(a.lufs, 'LUFS').toBeCloseTo(t.lufs, TOL.lufs);
        expect(a.peakDb, 'peak dBFS').toBeCloseTo(-20, 0.2);
        expect(a.autoGainDb, 'auto gain to −14 LUFS').toBeCloseTo(-14 - a.lufs, 0.05);
      });
    }
    if (t.kind === 'silence') {
      it(`${n}: leading/trailing silence (${t.audioStartSec} s / ${t.audioEndSec} s)`, async () => {
        const sil = res[n]?.analysis?.silence;
        expect(sil.startSec, 'audio starts').toBeCloseTo(t.audioStartSec, TOL.silenceSec);
        expect(sil.endSec, 'audio ends').toBeCloseTo(t.audioEndSec, TOL.silenceSec);
      });
    }
  }

  it('analysis results persist (library.getAnalysis after re-query)', async (s) => {
    const n = analysed[0];
    const a = await s.eval(async (name) => { const id = await window.__qa.trackId(name); return window.__qa.slimAnalysis(await window.__nexus.library.getAnalysis(id)); }, n);
    expect(a?.bpm).toBeDefined();
  });
});
