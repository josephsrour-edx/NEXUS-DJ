// STATUS: written against contracts before integration. Expected BLOCKED until the app exposes window.__nexus.
import { describe, it, expect, blocked } from '../lib/runner.mjs';
import { diffControls } from '../lib/control-catalog.mjs';

describe('Boot', () => {
  it('serves an index page with HTTP 200 and cross-origin isolation headers', async (s) => {
    let r;
    try { r = await s.page.goto(s.baseUrl + '/'); } catch (e) { blocked(`index not served: ${e.message.split('\n')[0]}`); }
    if (r.status() === 404) blocked('index.html not present yet (HTTP 404)');
    expect(r.status(), 'HTTP status').toBe(200);
    const h = r.headers();
    expect(h['cross-origin-opener-policy'], 'COOP').toBe('same-origin');
    expect(h['cross-origin-embedder-policy'], 'COEP').toBe('require-corp');
  });

  it('boots without console errors or uncaught exceptions and exposes window.__nexus', async (s) => {
    await s.boot();
    await s.sleep(2000); // let late init (workers, MIDI, IDB) settle; afterTest hook fails on any console error
    const ok = await s.eval(() => ['engine', 'library', 'analyzer', 'controllers', 'controls', 'keyboard', 'events', 'loadTrack', 'capabilities'].filter((k) => !(k in window.__nexus)));
    expect(ok, 'missing AppContext members').toEqual([]);
  });

  it('is cross-origin isolated (SharedArrayBuffer available)', async (s) => {
    const r = await s.eval(() => ({ coi: self.crossOriginIsolated, sab: typeof SharedArrayBuffer }));
    expect(r.coi).toBe(true);
    expect(r.sab).toBe('function');
  });

  it('audio engine is running with sane stats', async (s) => {
    const st = await s.eval(() => window.__qa.stats());
    expect(st.state, 'AudioContext state').toBe('running');
    expect(st.sampleRate).toBeOneOf([44100, 48000, 88200, 96000]);
    expect(st.backend).toBe('webaudio');
    expect(st.dropouts, 'dropouts right after boot').toBe(0);
    s.note(`sr=${st.sampleRate} baseLatency=${st.baseLatency} outputLatency=${st.outputLatency} maxChannels=${st.maxChannels}`);
  });

  it('capabilities report matches the browser', async (s) => {
    const r = await s.eval(() => ({ cap: window.__nexus.capabilities, real: { audioWorklet: typeof AudioWorkletNode !== 'undefined', webHid: 'hid' in navigator, fileSystemAccess: 'showOpenFilePicker' in window, sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined', setSinkId: 'setSinkId' in AudioContext.prototype } }));
    for (const k of Object.keys(r.real)) expect(r.cap[k], `capabilities.${k}`).toBe(r.real[k]);
    expect(r.cap.webMidi, 'webMidi (fake shim installed → true)').toBe(true);
  });

  it('registers every control id from the ARCHITECTURE catalog with the right kind', async (s) => {
    const listed = await s.eval(() => window.__nexus.controls.list().map((d) => ({ id: d.id, kind: d.kind, bipolar: !!d.bipolar })));
    const d = diffControls(listed);
    s.note(`${listed.length} controls registered; catalog expects ${d.expected}; extras: ${d.extra.length}`);
    const byOwner = {}; for (const m of d.missing) (byOwner[m.owner] ??= []).push(m.id);
    const summary = Object.entries(byOwner).map(([o, ids]) => `${o}: ${ids.length} missing (e.g. ${ids.slice(0, 6).join(', ')})`).join('; ');
    expect(d.missing.length, `missing controls — ${summary}`).toBe(0);
    expect(d.wrongKind, 'controls with wrong kind').toEqual([]);
    expect(d.wrongBipolar, 'bipolar flag missing').toEqual([]);
  });

  it('every registered control can be dispatched without throwing (smoke, decks empty)', async (s) => {
    const failures = await s.eval(async () => {
      const c = window.__nexus.controls; const bad = [];
      const skip = new Set(['app.fullscreen', 'app.record']);
      const initial = new Map(c.list().filter((d) => d.kind === 'toggle').map((d) => [d.id, c.get(d.id)?.getValue?.()]));
      const errs = []; const orig = console.error; console.error = (...a) => { errs.push(a.map(String).join(' ')); };
      try {
        for (const d of c.list()) {
          if (skip.has(d.id)) continue; // side effects outside the page / covered elsewhere
          const v = d.kind === 'absolute' ? 0.5 : d.kind === 'relative' || d.kind === 'jog' ? 0 : 1;
          errs.length = 0;
          const ok = c.dispatch(d.id, { value: v, source: 'ui' });
          if (d.kind === 'momentary') c.dispatch(d.id, { value: 0, source: 'ui' });
          if (!ok || errs.length) bad.push(`${d.id}: ${ok ? '' : 'dispatch=false '}${errs.join(' | ')}`.slice(0, 200));
        }
      } finally { console.error = orig; }
      // restore toggles we flipped
      for (const [id, v0] of initial) if (!skip.has(id) && c.get(id)?.getValue?.() !== v0) c.dispatch(id, { value: 1, source: 'ui' });
      return bad;
    });
    expect(failures, 'controls that failed on an empty deck').toEqual([]);
  });
});
