// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// Cue / hot cue / loop accuracy measured on the OUTPUT AUDIO with the quadrature timecode fixture
// (L = sin, R = cos at 20.5 Hz → atan2 gives playback position mod 48.8 ms with sub-sample precision).
import { describe, it, expect, beforeAll, beforeEach } from '../lib/runner.mjs';
import { TOL, neutral, loadDecks } from '../lib/spec-utils.mjs';

const F = 20.5;
const GRID_120 = { anchors: [{ sec: 0, bpm: 120, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 0, locked: true };

/** In-page: run `action` on a paused deck 1 and return the output phase at the first audible sample. */
async function onsetPhase(s, action, arg) {
  return s.eval(async ([src, arg, F]) => {
    const q = window.__qa; const d = window.__nexus.engine.decks[0];
    const act = new Function('d', 'q', 'arg', `return (${src})(d, q, arg);`);
    await window.__qaTap.start(); await q.sleep(150);
    await act(d, q, arg); await q.sleep(350);
    const after = typeof arg?.release === 'string' ? new Function('d', 'q', `return (${arg.release})(d, q);`) : null; if (after) await after(d, q);
    d.pause(); await q.sleep(80); await window.__qaTap.stop();
    const cap = await window.__qaTap.get(); const [L, R] = cap.channels; const sr = cap.sampleRate;
    let j = -1; for (let i = 0; i < L.length; i++) if (Math.hypot(L[i], R[i]) > 1e-3) { j = i; break; }
    if (j < 0) return { error: 'no audio captured' };
    // phase at onset: median over 64 samples of (atan2 − expected advance) to reject noise
    const w = 2 * Math.PI * F / sr; const est = [];
    for (let k = 0; k < 64 && j + k < L.length; k++) { let p = Math.atan2(L[j + k], R[j + k]) - w * k; p -= 2 * Math.PI * Math.floor(p / (2 * Math.PI)); est.push(p); }
    est.sort((a, b) => a - b);
    return { phase: est[est.length >> 1], onsetSample: j, sr };
  }, [action.toString(), arg ?? null, F]);
}
/** Convert two onset phases into a position difference error (samples) vs an expected difference (s). */
function phaseErrorSamples(phA, phB, expectedDeltaSec, sr) {
  const period = 1 / F; const measured = (phB - phA) / (2 * Math.PI * F);
  let d = (measured - expectedDeltaSec) % period; if (d < -period / 2) d += period; if (d >= period / 2) d -= period;
  return d * sr;
}

describe('Cue and hot cue accuracy (output audio)', () => {
  let cal = null;
  beforeAll(async (s) => { await s.boot(); await neutral(s); await loadDecks(s, ['timecode_quadrature.wav']); await s.eval((g) => window.__nexus.engine.decks[0].setBeatGrid(g), GRID_120); });
  beforeEach(async (s) => { await s.eval(() => { const d = window.__nexus.engine.decks[0]; d.pause(); d.setQuantize(false); }); });

  it('calibration: play from a seek position starts exactly there', async (s) => {
    const a = await onsetPhase(s, (d) => { d.seek(10.0); d.play(); });
    const b = await onsetPhase(s, (d) => { d.seek(13.2104); d.play(); });
    expect(a.error ?? b.error).toBe(undefined);
    cal = a;
    const err = phaseErrorSamples(a.phase, b.phase, 3.2104, a.sr);
    s.note(`seek→play relative error ${err.toFixed(2)} samples`);
    expect(Math.abs(err), 'seek/play start error (samples)').toBeLessThanOrEqual(TOL.quantumSamples);
  });

  it('cue_set stores the current position (quantize off)', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.seek(12.3456); await q.sleep(50); q.dispatch('deck.1.cue_set', 1); await q.sleep(50); return q.deck(0).cuePoint; });
    expect(r).toBeCloseTo(12.3456, 0.001);
  });

  it('CUE button (CDJ): press returns to cue point, hold previews from it — audio starts at the cue point', async (s) => {
    expect(cal, 'calibration').toBeDefined();
    // CDJ semantics: CUE while paused away from the cue point SETS a new cue, so first play from 20 s and press CUE
    // while playing (returns to the cue point and stops). Done before the capture so only the preview is measured.
    await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.seek(20); d.play(); await q.sleep(150); q.dispatch('deck.1.cue', 1); await q.sleep(30); q.dispatch('deck.1.cue', 0); await q.sleep(150); });
    const r = await onsetPhase(s, async (d, q) => { q.dispatch('deck.1.cue', 1); }, { release: '(d, q) => q.dispatch("deck.1.cue", 0)' });
    expect(r.error).toBe(undefined);
    const err = phaseErrorSamples(cal.phase, r.phase, 12.3456 - 10.0, r.sr);
    s.note(`cue preview start error ${err.toFixed(2)} samples`);
    expect(Math.abs(err), 'cue preview start error (samples)').toBeLessThanOrEqual(TOL.quantumSamples);
  });

  it('hot cue 1: set at 17.777 s, trigger from elsewhere — audio starts at the hot cue', async (s) => {
    await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.deleteHotCue(0); d.seek(17.777); await q.sleep(30); q.dispatch('deck.1.hotcue.1', 1); q.dispatch('deck.1.hotcue.1', 0); await q.sleep(50); d.pause(); d.seek(30); await q.sleep(50); });
    const cues = await s.eval(() => window.__nexus.engine.decks[0].getCues().filter((c) => c.kind === 'hot'));
    expect(cues.find((c) => c.slot === 0)?.sec, 'hot cue 1 stored').toBeCloseTo(17.777, 0.001);
    const r = await onsetPhase(s, (d, q) => { q.dispatch('deck.1.hotcue.1', 1); }, { release: '(d, q) => q.dispatch("deck.1.hotcue.1", 0)' });
    const err = phaseErrorSamples(cal.phase, r.phase, 17.777 - 10.0, r.sr);
    s.note(`hot cue start error ${err.toFixed(2)} samples`);
    expect(Math.abs(err), 'hot cue jump error (samples)').toBeLessThanOrEqual(TOL.quantumSamples);
  });

  it('hot cue jump while playing lands on the cue (state)', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.seek(40); d.play(); await q.sleep(500); q.dispatch('deck.1.hotcue.1', 1); q.dispatch('deck.1.hotcue.1', 0); const t0 = performance.now(); await q.sleep(100); const p = q.deck(0).position; const el = (performance.now() - t0) / 1000; d.pause(); return { p, el }; });
    expect(r.p - 17.777, 'position after jump − cue').toBeWithin(0, r.el + 0.08);
  });

  it('quantized cue_set snaps to the beat grid', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.setQuantize(true); d.seek(5.13); await q.sleep(50); q.dispatch('deck.1.cue_set', 1); await q.sleep(50); const c = q.deck(0).cuePoint; d.setQuantize(false); return c; });
    expect(r, 'nearest beat of 5.13 s at 120 BPM').toBeCloseTo(5.0, 0.002);
  });

  it('hotcue.1.delete removes the hot cue', async (s) => {
    const r = await s.eval(async () => { window.__qa.dispatch('deck.1.hotcue.1.delete', 1); await window.__qa.sleep(50); return window.__nexus.engine.decks[0].getCues().some((c) => c.kind === 'hot' && c.slot === 0); });
    expect(r).toBe(false);
  });

  it('memory cue + cue_next / cue_prev navigation', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; for (const t of [8, 16, 24]) { d.seek(t); await q.sleep(30); q.dispatch('deck.1.memory_cue', 1); } d.seek(10); await q.sleep(30); q.dispatch('deck.1.cue_next', 1); await q.sleep(50); const n = q.deck(0).position; q.dispatch('deck.1.cue_prev', 1); await q.sleep(50); const p = q.deck(0).position; return { n, p, count: d.getCues().filter((c) => c.kind === 'memory').length }; });
    expect(r.count).toBeGreaterThanOrEqual(3);
    expect(r.n).toBeCloseTo(16, 0.01);
    expect(r.p).toBeCloseTo(8, 0.01);
  });
});

describe('Loop accuracy (output audio)', () => {
  beforeAll(async (s) => { await s.boot(); await neutral(s); await loadDecks(s, ['timecode_quadrature.wav']); await s.eval((g) => window.__nexus.engine.decks[0].setBeatGrid(g), GRID_120); });
  beforeEach(async (s) => { await s.eval(() => { const d = window.__nexus.engine.decks[0]; d.pause(); d.exitLoop(); d.setQuantize(false); d.setPitchFader(0); }); });

  /** Capture while looping; return wrap clusters (sample index, phase deviation) and the loop state. */
  const captureLoop = (s, setup, ms = 3000) => s.eval(async ([src, ms, F]) => {
    const q = window.__qa; const d = window.__nexus.engine.decks[0];
    await new Function('d', 'q', `return (${src})(d, q);`)(d, q);
    await q.sleep(300);
    const st = q.deck(0);
    const cap = await window.__qaTap.record(ms); d.pause();
    const [L, R] = cap.channels; const { medianStep } = q.dsp.phaseJumps(L, R, 0.05, 0.02);
    // The wrap has a short de-click cross-fade (~64 samples), so the phase jump is spread over it:
    // look at the total phase deviation across a 96-sample window instead of per-sample steps.
    const W = 96; const n = L.length; const raw = new Float64Array(n); for (let i = 0; i < n; i++) raw[i] = Math.atan2(L[i], R[i]);
    const devW = (i) => { let d = raw[i + W] - raw[i] - medianStep * W; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); return d; };
    const clusters = [];
    for (let i = 16; i + W < n - 16; i++) {
      const d = devW(i); if (Math.abs(d) <= 0.05) continue;
      const c = clusters.at(-1);
      if (c && i - c.last < 512) { c.last = i; if (Math.abs(d) > Math.abs(c.dev)) c.dev = d; } else clusters.push({ sample: i + W, last: i, dev: d });
    }
    return { loop: st.loop, rate: st.rate, position: st.position, sr: cap.sampleRate, medianStep, clusters: clusters.filter((c) => c.last + 2 * W < n).map((c) => ({ sample: c.sample, dev: c.dev })), frames: cap.frames };
  }, [setup.toString(), ms, F]);

  function checkWraps(s, r, lenSec) {
    const w = 2 * Math.PI * F; const sr = r.sr;
    let expDev = -w * lenSec; expDev -= 2 * Math.PI * Math.round(expDev / (2 * Math.PI));
    if (Math.abs(expDev) < 0.1) { s.note(`loop length ${lenSec}s gives an (almost) phase-continuous seam at ${F} Hz — wrap detection inconclusive`); return; }
    const expected = Math.floor((r.frames / sr) / lenSec);
    expect(r.clusters.length, `wraps found in ${(r.frames / sr).toFixed(2)} s for a ${lenSec}s loop`).toBeWithin(expected - 1, expected + 1);
    const errs = r.clusters.map((c) => { let e = c.dev - expDev; e -= 2 * Math.PI * Math.round(e / (2 * Math.PI)); return (e / w) * sr; });
    const intervals = r.clusters.slice(1).map((c, i) => c.sample - r.clusters[i].sample - lenSec * sr);
    s.note(`seam errors (samples): ${errs.map((e) => e.toFixed(1)).join(', ')}; interval errors: ${intervals.map((e) => e.toFixed(0)).join(', ')}`);
    for (const e of errs) expect(Math.abs(e), 'loop seam position error (samples)').toBeLessThanOrEqual(TOL.quantumSamples);
    for (const e of intervals) expect(Math.abs(e), 'loop period error (samples)').toBeLessThanOrEqual(TOL.quantumSamples);
  }

  it('autoloop 1 beat (0.5 s @120): wraps land within 1 render quantum', async (s) => {
    const r = await captureLoop(s, (d) => { d.seek(20); d.autoLoop(1); d.play(); });
    expect(r.loop.active, 'loop active').toBe(true);
    expect(r.loop.outSec - r.loop.inSec, 'loop length').toBeCloseTo(0.5, 1e-4);
    expect(r.loop.inSec).toBeCloseTo(20, 1e-3);
    checkWraps(s, r, 0.5);
  });

  it('autoloop.1_4 (0.125 s): wraps land within 1 render quantum', async (s) => {
    const r = await captureLoop(s, (d, q) => { d.seek(21); q.dispatch('deck.1.autoloop.1_4', 1); d.play(); }, 2000);
    expect(r.loop.outSec - r.loop.inSec).toBeCloseTo(0.125, 1e-4);
    checkWraps(s, r, 0.125);
  });

  it('manual loop_in / loop_out at arbitrary points: period and seam match the stored loop points', async (s) => {
    const r = await captureLoop(s, async (d, q) => { d.seek(30); d.play(); await q.sleep(200); q.dispatch('deck.1.loop_in', 1); await q.sleep(437); q.dispatch('deck.1.loop_out', 1); });
    expect(r.loop.active).toBe(true);
    checkWraps(s, r, r.loop.outSec - r.loop.inSec);
  });

  it('loop at +6 % tempo still wraps exactly (positions in track time)', async (s) => {
    const r = await captureLoop(s, (d) => { d.setTempoRange(10); d.setPitchFader(0.6); d.seek(25); d.autoLoop(1); d.play(); });
    expect(r.rate).toBeCloseTo(1.06, 1e-3);
    // in output samples the loop period shrinks by the rate; phase jump stays −2πf·L (track time)
    const adj = { ...r, sr: r.sr / r.rate }; // express output samples in track-time samples
    checkWraps(s, adj, 0.5);
  });

  it('quantized loop_in snaps to the grid', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.setQuantize(true); d.seek(40.13); d.play(); await q.sleep(100); q.dispatch('deck.1.loop_in', 1); await q.sleep(700); q.dispatch('deck.1.loop_out', 1); await q.sleep(50); const l = q.deck(0).loop; d.pause(); d.exitLoop(); d.setQuantize(false); return l; });
    const off = (x) => Math.abs(x * 2 - Math.round(x * 2)) / 2;
    expect(off(r.inSec), 'loop in on a beat').toBeLessThanOrEqual(0.002);
    expect(off(r.outSec), 'loop out on a beat').toBeLessThanOrEqual(0.002);
  });

  it('loop_halve / loop_double change length; reloop / loop_exit toggle', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.seek(10); d.autoLoop(4); const L = () => { const l = q.deck(0).loop; return +(l.outSec - l.inSec).toFixed(4); }; const a = L(); q.dispatch('deck.1.loop_halve', 1); const b = L(); q.dispatch('deck.1.loop_double', 1); q.dispatch('deck.1.loop_double', 1); const c = L(); q.dispatch('deck.1.loop_exit', 1); const off = q.deck(0).loop.active; q.dispatch('deck.1.reloop', 1); const on = q.deck(0).loop.active; return { a, b, c, off, on }; });
    expect([r.a, r.b, r.c]).toEqual([2, 1, 4]);
    expect(r.off).toBe(false); expect(r.on).toBe(true);
  });

  it('loop roll (roll.1_4) returns to the slip position on release', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.seek(12); d.play(); await q.sleep(300); const p0 = q.deck(0).position; const t0 = performance.now(); q.dispatch('deck.1.roll.1_4', 1); await q.sleep(1000); const inLoop = q.deck(0).loop.active; q.dispatch('deck.1.roll.1_4', 0); await q.sleep(50); const p1 = q.deck(0).position; const el = (performance.now() - t0) / 1000; d.pause(); return { p0, p1, el, inLoop }; });
    expect(r.inLoop, 'rolling').toBe(true);
    expect(r.p1 - (r.p0 + r.el), 'position after roll vs where it would have been').toBeWithin(-0.08, 0.08);
  });

  it('beatjump_fwd / beatjump_back move by whole beats', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.seek(20); await q.sleep(30); q.dispatch('deck.1.beatjump_fwd', 1); await q.sleep(30); const f = q.deck(0).position; q.dispatch('deck.1.beatjump_back', 1); await q.sleep(30); return { f, b: q.deck(0).position }; });
    const beats = (r.f - 20) / 0.5;
    expect(beats, 'jump size (beats)').toBeGreaterThanOrEqual(1);
    expect(Math.abs(beats - Math.round(beats)), 'whole beats').toBeLessThanOrEqual(0.004);
    expect(r.b).toBeCloseTo(20, 0.002);
  });

  it('reverse plays backwards; brake slows to a stop', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.seek(30); d.play(); q.dispatch('deck.1.reverse', 1); await q.sleep(200); const a = q.deck(0).position; await q.sleep(500); const b = q.deck(0).position; q.dispatch('deck.1.reverse', 1); q.dispatch('deck.1.brake', 1); await q.sleep(2500); const c = q.deck(0).position; await q.sleep(500); const e = q.deck(0).position; q.dispatch('deck.1.brake', 0); d.pause(); return { a, b, c, e }; });
    expect(r.b, 'reverse decreases position').toBeLessThan(r.a);
    expect(Math.abs(r.e - r.c), 'stopped after brake').toBeLessThan(0.02);
  });
});
