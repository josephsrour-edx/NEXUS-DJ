// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// Effects: every FxType must audibly change the output when on, and the output must return to dry when off.
import { describe, it, expect, beforeAll, beforeEach } from '../lib/runner.mjs';
import { neutral, loadDecks, analyse } from '../lib/spec-utils.mjs';

const TYPES = ['echo', 'delay', 'pingpong', 'reverb', 'flanger', 'phaser', 'chorus', 'hpf', 'lpf', 'distortion', 'bitcrush', 'noise', 'roll', 'trans', 'brake', 'echoFreeze', 'spiral'];
const BANDS = { b1: [30, 150], b2: [150, 500], b3: [500, 1500], b4: [1500, 4000], b5: [4000, 9000], b6: [9000, 18000] };

/** Features: band energies + envelope (10 ms RMS) statistics, so both spectral and temporal FX are detected. */
const features = (s, ms = 2000) => s.eval(async ([B, ms]) => {
  const q = window.__qa; const cap = await window.__qaTap.record(ms); const m = q.dsp.mono(cap.channels); const sr = cap.sampleRate;
  const bands = Object.fromEntries(Object.entries(B).map(([k, [lo, hi]]) => [k, q.dsp.bandDb(m, sr, lo, hi)]));
  const hop = Math.round(sr / 100); const env = []; for (let i = 0; i + hop <= m.length; i += hop) env.push(q.dsp.rms(m.subarray(i, i + hop)));
  const sorted = [...env].sort((a, b) => a - b); const p10 = sorted[Math.floor(sorted.length * 0.1)], p90 = sorted[Math.floor(sorted.length * 0.9)];
  const side = q.dsp.rms(cap.channels[0].map((x, i) => x - cap.channels[1][i])); const mid = q.dsp.rms(m);
  return { bands, floorDb: q.dsp.db(p10 + 1e-9), crestDb: q.dsp.db(p90 + 1e-9) - q.dsp.db(p10 + 1e-9), rmsDb: q.dsp.db(mid), sideDb: q.dsp.db(side + 1e-9) - q.dsp.db(mid + 1e-9) };
}, [BANDS, ms]);
const distance = (a, b) => Math.max(...Object.keys(a.bands).map((k) => Math.abs(a.bands[k] - b.bands[k])), Math.abs(a.floorDb - b.floorDb), Math.abs(a.crestDb - b.crestDb), Math.abs(a.sideDb - b.sideDb) * 0.5);

describe('Effects', () => {
  let dry = null, noise = 0;
  beforeAll(async (s) => {
    await s.boot(); await analyse(s, ['drums_128.wav']); await neutral(s); await loadDecks(s, ['drums_128.wav']);
    // 16-beat loop so the source runs for the whole suite (needs the analysed grid)
    await s.eval(async () => { const e = window.__nexus.engine; e.decks[0].seek(4); e.decks[0].autoLoop(16); e.decks[0].play(); e.effects.setUnit(0, { targets: [{ kind: 'channel', ch: 0 }], dryWet: 1, enabled: false }); await window.__qa.sleep(500); });
    const a = await features(s), b = await features(s);
    dry = a; noise = distance(a, b);
  });

  it('effect descriptors cover every FxType in the contract', async (s) => {
    const types = await s.eval(() => window.__nexus.engine.effects.descriptors.map((d) => d.type));
    const missing = TYPES.filter((t) => !types.includes(t));
    expect(missing, 'FxTypes without a descriptor').toEqual([]);
    s.note(`dry-vs-dry feature distance (noise floor): ${noise.toFixed(2)} dB`);
  });

  for (const type of TYPES.filter((t) => t !== 'echoFreeze')) {
    it(`${type}: on changes the output, off returns to dry`, async (s) => {
      // Noise-scaled threshold, clamped: a quiet dry-vs-dry pair made it as low as 2.3 dB, below the 1-2.6 dB
      // run-to-run spread of a correctly-off unit (flaky echoFreeze). Weakest real effect measures ~7.5 dB.
      const thr = Math.min(6.5, Math.max(4, noise * 3));
      await s.eval(async (t) => { const fx = window.__nexus.engine.effects; fx.setSlot(0, 0, { type: t, on: true }); /* roll at 1 beat on a 2-beat fixture pattern only shifts the snare; use 1/2 beat so the band metric sees it */ fx.setUnit(0, { enabled: true, dryWet: 1, beats: t === 'roll' ? 0.5 : 1 }); await window.__qa.sleep(600); }, type);
      const wet = await features(s);
      await s.eval(async () => { window.__nexus.engine.effects.setUnit(0, { enabled: false }); await window.__qa.sleep(4000); }); // tail spill-over
      const back = await features(s);
      const dOn = distance(dry, wet), dOff = distance(dry, back);
      s.note(`distance on ${dOn.toFixed(2)} dB, off ${dOff.toFixed(2)} dB (threshold ${thr.toFixed(2)})`);
      expect(dOn, `${type} audibly changes the output`).toBeGreaterThan(thr);
      expect(dOff, `${type} off → dry again`).toBeLessThan(thr);
    }, { timeout: 30000 });
  }

  it('echoFreeze holds the captured audio: it keeps sounding after the deck stops, then dies away when off', async (s) => {
    const r = await s.eval(async () => {
      const q = window.__qa; const e = window.__nexus.engine; const fx = e.effects;
      fx.setSlot(0, 0, { type: 'echoFreeze', on: true }); fx.setUnit(0, { enabled: true, dryWet: 0.5, beats: 1 });
      await q.sleep(900); // one beat (0.47 s) is captured, then frozen
      e.decks[0].pause(); await q.sleep(300);
      const frozen = (await q.captureFeatures(800)).rmsDb;
      fx.setUnit(0, { enabled: false }); await q.sleep(9000); // echo spill-over (~7 s at feedback 0.6) rings out
      const after = (await q.captureFeatures(400)).rmsDb;
      e.decks[0].play(); await q.sleep(300);
      return { frozen, after };
    });
    s.note(`deck paused: frozen echo ${r.frozen.toFixed(1)} dBFS, 9 s after off ${Number.isFinite(r.after) ? r.after.toFixed(1) : '-inf'}`);
    expect(r.frozen, 'frozen loop audible with the deck stopped').toBeGreaterThan(-30);
    expect(Number.isFinite(r.after) ? r.after : -200, 'silent again after off').toBeLessThan(-80);
  }, { timeout: 40000 });

  it('fx.1.on control toggles the unit; fx.1.drywet 0 = dry', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const fx = window.__nexus.engine.effects; fx.setSlot(0, 0, { type: 'lpf', on: true }); q.dispatch('fx.1.on', 1); await q.sleep(100); const en = fx.getUnit(0).enabled; q.dispatch('fx.1.drywet', 0); await q.sleep(50); const dw = fx.getUnit(0).dryWet; return { en, dw }; });
    expect(r.en).toBe(true); expect(r.dw).toBe(0);
    const f = await features(s);
    expect(distance(dry, f), 'dry/wet 0 is transparent').toBeLessThan(Math.max(1.5, noise * 3));
    await s.eval(() => { window.__qa.dispatch('fx.1.on', 1); window.__qa.dispatch('fx.1.drywet', 1); });
  });

  it('beat-synced FX follow BPM × beats (echo time changes with fx.1.beats_up)', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const fx = window.__nexus.engine.effects; const b0 = fx.getUnit(0).beats; q.dispatch('fx.1.beats_up', 1); const b1 = fx.getUnit(0).beats; q.dispatch('fx.1.beats_down', 1); return { b0, b1, b2: fx.getUnit(0).beats }; });
    expect(r.b1).toBeCloseTo(r.b0 * 2, 1e-9);
    expect(r.b2).toBeCloseTo(r.b0, 1e-9);
  });

  it('FX assigned to channel 2 does not affect channel 1', async (s) => {
    await s.eval(async () => { const fx = window.__nexus.engine.effects; fx.setSlot(0, 0, { type: 'lpf', on: true }); fx.setUnit(0, { targets: [{ kind: 'channel', ch: 1 }], enabled: true, dryWet: 1 }); await window.__qa.sleep(500); });
    const f = await features(s);
    await s.eval(() => window.__nexus.engine.effects.setUnit(0, { enabled: false, targets: [{ kind: 'channel', ch: 0 }] }));
    expect(distance(dry, f)).toBeLessThan(Math.max(1.5, noise * 3));
  });
});
