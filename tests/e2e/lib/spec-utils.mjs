// Shared helpers & tolerances for e2e specs.
import { loadTruth } from './harness.mjs';

/** Acceptance tolerances (single place; referenced by docs/TEST_PLAN.md). */
export const TOL = {
  bpm: 0.1, // constant-tempo synthetic loops: a pro analyser should be essentially exact
  gridPhaseSec: 0.010, // first beat position (mod beat period)
  lufs: 0.5,
  silenceSec: 0.25,
  durationSec: 0.06,
  rateRel: 0.01, // position advance vs reported rate over 10 s
  pitchRel: 0.005, // measured output frequency vs expected
  syncBpm: 0.01,
  syncPhaseBeats: 0.02, // median phase difference after sync
  quantumSamples: 128, // one Web Audio render quantum
};

export const truth = loadTruth();
export const fixtureNames = (pred) => Object.entries(truth?.files ?? {}).filter(([, t]) => pred(t)).map(([n]) => n);

/** Circular difference in [-period/2, period/2). */
export const circDiff = (a, b, period) => { let d = (a - b) % period; if (d < -period / 2) d += period; if (d >= period / 2) d -= period; return d; };

/** Beat phase (0..1) of `pos` on a constant-tempo truth grid. */
export function truthPhase(pos, grid) { const a = grid.anchors[grid.anchors.length - 1].sec <= pos ? grid.anchors[grid.anchors.length - 1] : grid.anchors[0]; const x = ((pos - a.sec) * a.bpm) / 60; return x - Math.floor(x); }

export const keyStr = (k) => (k ? `${['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][k.tonic]}${k.mode === 'minor' ? 'm' : ''}` : 'null');

/** Reset mixer/decks to a neutral, measurable state (all channels THRU, flat EQ, faders up, decks paused). */
export async function neutral(s) {
  await s.eval(async () => {
    const c = window.__qa.ctx(); const e = c.engine;
    for (const d of e.decks) { try { d.pause(); d.exitLoop(); d.setSync(false); d.setKeyLock(false); d.setKeyShift(0); d.setPitchFader(0); d.setQuantize(false); d.setSlip(false); d.setReverse(false); } catch { /* deck may be empty */ } }
    for (let ch = 0; ch < 4; ch++) e.mixer.setChannel(ch, { trim: 0, eqHigh: 0, eqMid: 0, eqLow: 0, killHigh: false, killMid: false, killLow: false, filter: 0, fader: 1, cue: false, xfAssign: 'THRU' });
    e.mixer.setMaster({ crossfader: 0, xfReverse: false, masterVolume: 0.8, phonesMix: 0.5, phonesVolume: 0.8, monoMaster: false });
    for (let u = 0; u < 2; u++) { try { e.effects.setUnit(u, { enabled: false }); } catch { /* */ } }
    await window.__qa.sleep(150);
  });
}

/** Load fixtures onto decks: names[i] → deck i (skips null). Returns trackIds. */
export async function loadDecks(s, names) {
  const ids = [];
  for (let i = 0; i < names.length; i++) {
    if (!names[i]) { ids.push(null); continue; }
    s.fixture(names[i]);
    const r = await s.eval(([d, n]) => window.__qa.load(d, n), [i, names[i]]);
    ids.push(r.trackId);
  }
  return ids;
}

/** Import + analyse fixtures; returns { name: {ok, analysis|error} }. */
export async function analyse(s, names, timeoutMs = 300000) {
  return s.eval(async ([ns, to]) => {
    const ids = []; for (const n of ns) ids.push(await window.__qa.trackId(n));
    const r = await window.__qa.waitAnalysis(ids, to);
    return Object.fromEntries(ns.map((n, i) => [n, r[ids[i]]]));
  }, [names, timeoutMs]);
}

export const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
