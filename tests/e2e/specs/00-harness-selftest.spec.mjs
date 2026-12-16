// Harness self-test: validates the measurement tools themselves (output tap, timecode phase decoding,
// loop-seam detection, spectral helpers, WAV inspection, fake Web MIDI) WITHOUT the app, on a page served
// by the harness at /__qa_selftest.html. If these fail, app-level results cannot be trusted.
import { describe, it, expect, beforeAll } from '../lib/runner.mjs';

const HTML = '<!doctype html><meta charset="utf-8"><title>qa selftest</title><body>selftest</body>';

describe('Harness self-test (no app)', () => {
  beforeAll(async (s) => {
    await s.newContext({ midi: { devices: [{ name: 'Selftest Dev' }] } });
    await s.context.route('**/__qa_selftest.html', (r) => r.fulfill({ status: 200, body: HTML, headers: { 'Content-Type': 'text/html', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } }));
    await s.page.goto(s.baseUrl + '/__qa_selftest.html');
    await s.page.evaluate(async () => {
      const ac = new AudioContext(); await ac.resume(); window.__st = { ac, bufs: {} };
      for (const n of ['timecode_quadrature.wav', 'sine_440.wav']) window.__st.bufs[n] = await ac.decodeAudioData(await (await window.__qa.fixtureFile(n)).arrayBuffer());
      window.__st.play = (name, { offset = 0, loop = null, rate = 1 } = {}) => { const src = new AudioBufferSourceNode(ac, { buffer: window.__st.bufs[name], playbackRate: rate }); if (loop) { src.loop = true; src.loopStart = loop[0]; src.loopEnd = loop[1]; } const g = new GainNode(ac); src.connect(g); g.connect(ac.destination); src.start(0, offset); return src; };
    });
  });

  it('page is cross-origin isolated and the tap sees the destination connection', async (s) => {
    const r = await s.page.evaluate(async () => { const src = window.__st.play('sine_440.wav'); await window.__qa.sleep(100); const c = window.__qaTap.contexts(); src.stop(); return { coi: crossOriginIsolated, c }; });
    expect(r.coi).toBe(true);
    expect(r.c.length).toBe(1);
    expect(r.c[0].tapped).toBeGreaterThan(0);
  });

  it('tap capture + dominantHz/zeroCrossHz measure a 440 Hz sine and its 1.08× resampling', async (s) => {
    const r = await s.page.evaluate(async () => { const q = window.__qa; const out = []; for (const rate of [1, 1.08]) { const src = window.__st.play('sine_440.wav', { rate }); await q.sleep(200); const f = await q.captureFeatures(1500, { dominant: [200, 1000], zeroCross: true, bands: { a: [420, 460], b: [980, 1020] } }); src.stop(); out.push(f); } return out; });
    expect(r[0].dominantHz).toBeCloseTo(440, 0.5);
    expect(r[0].zeroCrossHz).toBeCloseTo(440, 0.05);
    expect(r[1].zeroCrossHz).toBeCloseTo(475.2, 0.1);
    expect(r[0].bands.a - r[0].bands.b, 'band separation').toBeGreaterThan(60);
    expect(r[0].rmsDb).toBeCloseTo(-6 - 3.01, 0.2);
  });

  it('timecode onset phase recovers start offsets with < 2 samples error', async (s) => {
    const r = await s.page.evaluate(async () => {
      const q = window.__qa; const F = 20.5; const res = [];
      for (const off of [10.0, 13.2104]) {
        await window.__qaTap.start(); await q.sleep(100); const src = window.__st.play('timecode_quadrature.wav', { offset: off }); await q.sleep(300); src.stop(); await q.sleep(50); await window.__qaTap.stop();
        const cap = await window.__qaTap.get(); const [L, R] = cap.channels; let j = -1; for (let i = 0; i < L.length; i++) if (Math.hypot(L[i], R[i]) > 1e-3) { j = i; break; }
        res.push({ phase: Math.atan2(L[j], R[j]), sr: cap.sampleRate });
      }
      const measured = (res[1].phase - res[0].phase) / (2 * Math.PI * F); const period = 1 / F;
      let d = (measured - 3.2104) % period; if (d < -period / 2) d += period; if (d >= period / 2) d -= period;
      return d * res[0].sr;
    });
    expect(Math.abs(r), 'offset error (samples)').toBeLessThan(2);
  });

  it('loop-seam detector finds every wrap of a native 0.5 s loop with < 1 sample error', async (s) => {
    const r = await s.page.evaluate(async () => {
      const q = window.__qa; const F = 20.5; const src = window.__st.play('timecode_quadrature.wav', { offset: 20, loop: [20, 20.5] }); await q.sleep(200);
      const cap = await window.__qaTap.record(3000); src.stop();
      const [L, R] = cap.channels; const { jumps } = q.dsp.phaseJumps(L, R, 0.05, 0.02);
      const w = 2 * Math.PI * F; let exp = -w * 0.5; exp -= 2 * Math.PI * Math.round(exp / (2 * Math.PI));
      const errs = jumps.map((j) => { let e = j.deviation - exp; e -= 2 * Math.PI * Math.round(e / (2 * Math.PI)); return (e / w) * cap.sampleRate; });
      const intervals = jumps.slice(1).map((j, i) => j.sample - jumps[i].sample - 0.5 * cap.sampleRate);
      return { n: jumps.length, errs, intervals, secs: cap.frames / cap.sampleRate };
    });
    expect(r.n, `wraps in ${r.secs.toFixed(2)} s`).toBeWithin(5, 6);
    for (const e of r.errs) expect(Math.abs(e)).toBeLessThan(1);
    for (const e of r.intervals) expect(Math.abs(e)).toBeLessThan(1);
  });

  it('inspectWav parses a fixture and reports duration/content', async (s) => {
    const r = await s.page.evaluate(async () => window.__qa.inspectWav(await window.__qa.fixtureFile('sine_440.wav')));
    expect(r.valid).toBe(true);
    expect(r.duration).toBeCloseTo(s.truth.files['sine_440.wav'].duration, 1e-6);
    expect(r.dominantHz).toBeCloseTo(440, 0.5);
  });

  it('fake Web MIDI: access, input messages, output capture, unplug/replug state changes', async (s) => {
    const r = await s.page.evaluate(async () => {
      const a = await navigator.requestMIDIAccess({ sysex: true }); const ins = [...a.inputs.values()], outs = [...a.outputs.values()];
      const got = []; ins[0].onmidimessage = (e) => got.push(Array.from(e.data));
      const states = []; a.onstatechange = (e) => states.push(`${e.port.type}:${e.port.state}`);
      window.__fakeMidi.send('Selftest Dev', [0x90, 60, 100]);
      outs[0].send([0xb0, 1, 2]); outs[0].send([0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]);
      window.__fakeMidi.unplug('Selftest Dev'); const live = a.inputs.size; window.__fakeMidi.replug('Selftest Dev');
      window.__fakeMidi.addDevice({ name: 'Second Dev', output: false });
      return { nIn: ins.length, nOut: outs.length, sysex: a.sysexEnabled, got, sent: window.__fakeMidi.sent().map((m) => m.data), states, live, inputsAfter: a.inputs.size, inState: ins[0].state };
    });
    expect(r.nIn).toBe(1); expect(r.nOut).toBe(1); expect(r.sysex).toBe(true);
    expect(r.got).toEqual([[0x90, 60, 100]]);
    expect(r.sent).toEqual([[0xb0, 1, 2], [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]]);
    expect(r.states).toContain('input:disconnected');
    expect(r.states).toContain('input:connected');
    expect(r.live, 'Chrome keeps disconnected ports in the map').toBe(1);
    expect(r.inputsAfter, 'hot-plugged second device appears in the live map').toBe(2);
    expect(r.inState).toBe('connected');
  }, { simulation: true });
});
