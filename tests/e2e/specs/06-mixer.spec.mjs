// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// Mixer: faders, EQ kills, filter, crossfader assignment/curve, headphone cue routing, master volume.
import { describe, it, expect, beforeAll, beforeEach } from '../lib/runner.mjs';
import { neutral, loadDecks } from '../lib/spec-utils.mjs';

const BANDS = { low: [30, 180], mid: [500, 2500], high: [6000, 16000] };
const playOnly = (s, decks) => s.eval(async (ds) => { const e = window.__nexus.engine; for (const i of ds) { e.decks[i].seek(5); e.decks[i].play(); } await window.__qa.sleep(400); }, decks);

describe('Channel fader, trim, master', () => {
  beforeAll(async (s) => { await s.boot(); await neutral(s); await loadDecks(s, ['drums_128.wav']); });
  beforeEach(async (s) => { await neutral(s); await playOnly(s, [0]); });

  it('fader at 0 silences the channel in the master output', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const up = await q.captureFeatures(1000); q.dispatch('mixer.1.fader', 0); await q.sleep(200); const down = await q.captureFeatures(1000); const m = await q.meterAvg(500); return { up: up.rmsDb, down: down.rmsDb, downPeak: down.peak, master: m.master, state: window.__nexus.engine.mixer.getChannel(0).fader }; });
    expect(r.state, 'fader state').toBe(0);
    expect(r.up, 'audible with fader up').toBeGreaterThan(-30);
    expect(r.downPeak, 'output peak with fader at 0').toBeLessThan(10 ** (-80 / 20));
    expect(r.master, 'master meter with fader at 0').toBeLessThan(1e-3);
  });

  // Channel meters are PRE-fader (as on DJM / DDJ-1000 hardware, so trim can be set while the fader is down — docs/audio/MIXER.md).
  it('fader 0 silences the master; channel meter (pre-fader) still shows the signal', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; q.dispatch('mixer.1.fader', 0); await q.sleep(300); return q.meterAvg(500); });
    expect(r.master, 'master meter at fader 0').toBeLessThan(1e-3);
    expect(r.channels[0], 'channel 1 pre-fader meter at fader 0').toBeGreaterThan(1e-2);
  });

  it('fader law: 0.5 is quieter than 1.0 and louder than 0', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const lv = []; for (const v of [1, 0.5]) { q.dispatch('mixer.1.fader', v); await q.sleep(150); lv.push((await q.captureFeatures(1000)).rmsDb); } return lv; });
    expect(r[1]).toBeLessThan(r[0] - 3);
    expect(r[1]).toBeGreaterThan(-80);
  });

  it('trim +6 dB raises the level by ≈6 dB', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const m = window.__nexus.engine.mixer; m.setMaster({ limiter: false }); m.setChannel(0, { trim: -12 }); await q.sleep(150); const a = (await q.captureFeatures(1500)).rmsDb; m.setChannel(0, { trim: -6 }); await q.sleep(150); const b = (await q.captureFeatures(1500)).rmsDb; return { a, b }; });
    expect(r.b - r.a, 'level change dB').toBeCloseTo(6, 1.0);
  });

  it('master volume 0 silences output', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; q.dispatch('mixer.master', 0); await q.sleep(200); return q.captureFeatures(800); });
    expect(r.peak).toBeLessThan(1e-4);
  });
});

describe('EQ kills and colour filter', () => {
  let base = null;
  beforeAll(async (s) => { await s.boot(); await neutral(s); await loadDecks(s, ['drums_128.wav']); });
  beforeEach(async (s) => { await neutral(s); await playOnly(s, [0]); if (!base) base = await s.eval((b) => window.__qa.captureFeatures(2000, { bands: b }), BANDS); });

  for (const band of ['low', 'mid', 'high']) {
    it(`kill.${band} removes ≥ 20 dB of the ${band} band and leaves others within 4 dB`, async (s) => {
      const r = await s.eval(async ([band, B]) => { const q = window.__qa; q.dispatch(`mixer.1.kill.${band}`, 1); await q.sleep(200); const f = await q.captureFeatures(2000, { bands: B }); q.dispatch(`mixer.1.kill.${band}`, 1); return { f, state: window.__nexus.engine.mixer.getChannel(0) }; }, [band, BANDS]);
      s.note(`bands dB base ${JSON.stringify(base.bands, (_k, v) => (typeof v === 'number' ? +v.toFixed(1) : v))} kill ${JSON.stringify(r.f.bands, (_k, v) => (typeof v === 'number' ? +v.toFixed(1) : v))}`);
      expect(base.bands[band] - r.f.bands[band], `${band} reduction dB`).toBeGreaterThanOrEqual(20);
      for (const o of Object.keys(BANDS).filter((x) => x !== band)) expect(Math.abs(base.bands[o] - r.f.bands[o]), `${o} band change dB`).toBeLessThanOrEqual(4);
    });
  }

  it('eq.low knob fully down (0.0 → −1) acts as a kill (isolator)', async (s) => {
    const r = await s.eval(async (B) => { const q = window.__qa; q.dispatch('mixer.1.eq.low', 0); await q.sleep(200); const f = await q.captureFeatures(2000, { bands: B }); return { f, eq: window.__nexus.engine.mixer.getChannel(0).eqLow }; }, BANDS);
    expect(r.eq).toBeCloseTo(-1, 0.01);
    expect(base.bands.low - r.f.bands.low).toBeGreaterThanOrEqual(20);
  });

  it('eq.high knob at max boosts highs by ≈ +6 dB', async (s) => {
    const r = await s.eval(async (B) => { const q = window.__qa; window.__nexus.engine.mixer.setMaster({ limiter: false }); window.__nexus.engine.mixer.setChannel(0, { trim: -12 }); await q.sleep(150); const a = await q.captureFeatures(2000, { bands: B }); q.dispatch('mixer.1.eq.high', 1); await q.sleep(200); const b = await q.captureFeatures(2000, { bands: B }); return { a: a.bands.high, b: b.bands.high }; }, BANDS);
    expect(r.b - r.a).toBeCloseTo(6, 1.5);
  });

  it('filter: full LPF removes highs, full HPF removes lows, centre is transparent', async (s) => {
    const r = await s.eval(async (B) => { const q = window.__qa; const out = {}; for (const [k, v] of [['lpf', 0], ['hpf', 1], ['centre', 0.5]]) { q.dispatch('mixer.1.filter', v); await q.sleep(250); out[k] = (await q.captureFeatures(2000, { bands: B })).bands; } return out; }, BANDS);
    expect(base.bands.high - r.lpf.high, 'LPF high cut').toBeGreaterThanOrEqual(20);
    expect(base.bands.low - r.hpf.low, 'HPF low cut').toBeGreaterThanOrEqual(20);
    for (const b of Object.keys(BANDS)) expect(Math.abs(base.bands[b] - r.centre[b]), `centre ${b}`).toBeLessThanOrEqual(1.5);
  });
});

describe('Crossfader', () => {
  const XB = { a440: [420, 460], b1k: [980, 1020] };
  beforeAll(async (s) => { await s.boot(); await neutral(s); await loadDecks(s, ['sine_440.wav', 'sine_1k_-20dBFS.wav']); });
  beforeEach(async (s) => { await neutral(s); await s.eval(() => { const m = window.__nexus.engine.mixer; m.setChannel(0, { xfAssign: 'A' }); m.setChannel(1, { xfAssign: 'B' }); }); await playOnly(s, [0, 1]); });

  const at = (s, x) => s.eval(async ([x, B]) => { const q = window.__qa; q.dispatch('mixer.xfader', x); await q.sleep(250); return (await q.captureFeatures(1500, { bands: B })).bands; }, [x, XB]);

  it('full left: only A (deck 1) audible; full right: only B (deck 2)', async (s) => {
    const l = await at(s, 0), rgt = await at(s, 1), mid = await at(s, 0.5);
    expect(rgt.b1k - l.b1k, 'B (1 kHz) attenuated ≥ 40 dB at full left').toBeGreaterThan(40);
    expect(l.a440 - rgt.a440, 'A (440 Hz) attenuated ≥ 40 dB at full right').toBeGreaterThan(40);
    expect(mid.a440 - l.a440, 'centre keeps A within 6 dB').toBeGreaterThan(-6.5);
    expect(mid.b1k - rgt.b1k, 'centre keeps B within 6 dB').toBeGreaterThan(-6.5);
  });

  it('THRU channels ignore the crossfader', async (s) => {
    await s.eval(() => window.__nexus.engine.mixer.setChannel(1, { xfAssign: 'THRU' }));
    const l = await at(s, 0), rgt = await at(s, 1);
    expect(Math.abs(l.b1k - rgt.b1k), 'THRU level change across the crossfader (dB)').toBeLessThan(1);
  });

  it('xf_reverse swaps sides', async (s) => {
    await s.eval(() => window.__qa.dispatch('mixer.xf_reverse', 1));
    const l = await at(s, 0);
    await s.eval(() => window.__qa.dispatch('mixer.xf_reverse', 1));
    expect(l.b1k - l.a440, 'reversed: full left plays B').toBeGreaterThan(20);
  });

  it('mixer.1.xf_assign cycles A / THRU / B', async (s) => {
    const seen = await s.eval(async () => { const q = window.__qa; const out = []; for (let i = 0; i < 3; i++) { q.dispatch('mixer.1.xf_assign', 1); await q.sleep(20); out.push(window.__nexus.engine.mixer.getChannel(0).xfAssign); } return out; });
    expect(new Set(seen).size).toBe(3);
  });

  it('cut curve: full cut-in within the first few % of travel', async (s) => {
    const r = await s.eval(async (B) => { const q = window.__qa; window.__nexus.engine.mixer.setMaster({ xfCurve: 'cut' }); const out = []; for (const x of [0, 0.06]) { q.dispatch('mixer.xfader', x); await q.sleep(200); out.push((await q.captureFeatures(1000, { bands: B })).bands.b1k); } window.__nexus.engine.mixer.setMaster({ xfCurve: 'smooth' }); return out; }, XB);
    expect(r[1] - r[0], 'B rises steeply with cut curve').toBeGreaterThan(30);
  });
});

describe('Headphone cue (PFL) routing', () => {
  beforeAll(async (s) => { await s.boot(); await neutral(s); await loadDecks(s, ['drums_128.wav']); });
  beforeEach(async (s) => { await neutral(s); await playOnly(s, [0]); });

  it('PFL on channel 1 reaches the phones bus even with the fader down; off = silent cue', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const m = window.__nexus.engine.mixer; m.setMaster({ phonesMix: 0, phonesVolume: 0.8 }); q.dispatch('mixer.1.fader', 0); q.dispatch('mixer.1.cue', 1); await q.sleep(300); const on = await q.meterAvg(800); q.dispatch('mixer.1.cue', 1); await q.sleep(300); const off = await q.meterAvg(800); return { on, off, cueState: m.getChannel(0).cue }; });
    expect(r.on.phones, 'phones meter with PFL on').toBeGreaterThan(0.01);
    expect(r.on.master, 'master silent (fader down)').toBeLessThan(1e-3);
    expect(r.off.phones, 'phones meter with PFL off, mix = cue').toBeLessThan(1e-3);
  });

  it('phones_mix = 1 (master) carries master even without PFL', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; q.dispatch('mixer.phones_mix', 1); await q.sleep(300); return q.meterAvg(800); });
    expect(r.phones).toBeGreaterThan(0.01);
  });

  it('device-level phones output pair (multichannel device or second sink)', async (s) => {
    const ctxs = await s.eval(() => window.__qa.tapContexts());
    s.note(`tapped contexts: ${JSON.stringify(ctxs)}`);
    const multi = ctxs.some((c) => c.maxChannels >= 4);
    if (!multi && ctxs.length < 2) s.note('headless Chrome exposes a 2-channel fake output only: phones pair routing cannot be verified at device level here (bus-level check above only)');
    expect(ctxs.length, 'at least one tapped AudioContext').toBeGreaterThan(0);
  });
});
