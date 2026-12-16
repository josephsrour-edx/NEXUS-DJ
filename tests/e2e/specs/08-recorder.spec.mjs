// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// Recorder: valid files of the expected duration and content; crash recovery.
import { describe, it, expect, beforeAll } from '../lib/runner.mjs';
import { neutral, loadDecks } from '../lib/spec-utils.mjs';

const recordFor = (s, format, ms) => s.eval(async ([format, ms]) => {
  const q = window.__qa; const rec = window.__nexus.engine.recorder; const d = window.__nexus.engine.decks[0];
  d.seek(1); d.play(); await q.sleep(300);
  await rec.start({ format, fileName: `qa-${format}` });
  const t0 = performance.now(); await q.sleep(ms);
  const st = rec.getState();
  const { blob, fileName } = await rec.stop(); const wall = (performance.now() - t0) / 1000;
  d.pause();
  const info = format.startsWith('wav') ? await q.inspectWav(blob) : { bytes: blob.size, head: Array.from(new Uint8Array(await blob.slice(0, 4).arrayBuffer())) };
  let decoded = null;
  try { const ac = new OfflineAudioContext(2, 1, 44100); const buf = await ac.decodeAudioData(await blob.arrayBuffer()); decoded = { duration: buf.duration, ch: buf.numberOfChannels, hz: q.dsp.zeroCrossHz(buf.getChannelData(0).subarray(0, Math.min(buf.length, buf.sampleRate * 2)), buf.sampleRate) }; } catch (e) { decoded = { error: String(e) }; }
  return { st: { recording: st.recording, elapsedSec: st.elapsedSec, bytes: st.bytes, format: st.format, error: st.error }, wall, fileName, type: blob.type, info, decoded, after: rec.getState().recording };
}, [format, ms]);

describe('Recorder', () => {
  beforeAll(async (s) => { await s.boot(); await neutral(s); await loadDecks(s, ['sine_440.wav']); });

  for (const [format, bits] of [['wav16', 16], ['wav24', 24], ['wav32f', 32]]) {
    it(`${format}: valid WAV, duration ≈ elapsed, content = 440 Hz`, async (s) => {
      const r = await recordFor(s, format, 5000);
      s.note(`state ${JSON.stringify(r.st)} wall ${r.wall.toFixed(2)} s file ${r.fileName}`);
      expect(r.st.recording, 'recording while running').toBe(true);
      expect(r.after, 'stopped').toBe(false);
      expect(r.info.valid, `valid RIFF/WAVE (${r.info.reason ?? ''} riffOk=${r.info.riffOk} dataOk=${r.info.dataOk})`).toBe(true);
      expect(r.info.fmt.bits).toBe(bits);
      expect(r.info.fmt.channels).toBe(2);
      expect(r.info.duration, 'file duration vs wall clock').toBeCloseTo(r.wall, 0.25);
      expect(r.info.duration, 'file duration vs reported elapsed').toBeCloseTo(r.st.elapsedSec, 0.25);
      expect(r.info.dominantHz, 'recorded content').toBeCloseTo(440, 2);
      expect(r.info.peak, 'not silent').toBeGreaterThan(0.1);
      expect(r.decoded.error, 'browser can decode the file').toBe(undefined);
      expect(r.fileName).toMatch(/\.wav$/i);
    }, { timeout: 30000 });
  }

  it('mp3 (if offered): decodable MPEG stream', async (s) => {
    const r = await recordFor(s, 'mp3', 4000).catch((e) => ({ err: String(e) }));
    if (r.err) { s.note(`mp3 recording not available: ${r.err}`); return; }
    expect(r.decoded.error, 'browser decodes recorded MP3').toBe(undefined);
    expect(r.decoded.duration).toBeCloseTo(4, 0.4);
  }, { timeout: 30000 });

  it('pause/resume excludes the paused time', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const rec = window.__nexus.engine.recorder; const d = window.__nexus.engine.decks[0]; d.seek(1); d.play(); await rec.start({ format: 'wav16' }); await q.sleep(2000); rec.pause(); await q.sleep(2000); rec.resume(); await q.sleep(2000); const { blob } = await rec.stop(); d.pause(); return q.inspectWav(blob); });
    expect(r.duration).toBeCloseTo(4, 0.3);
  }, { timeout: 30000 });

  it('app.record control toggles recording', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const rec = window.__nexus.engine.recorder; q.dispatch('app.record', 1); await q.sleep(1500); const on = rec.getState().recording; q.dispatch('app.record', 1); await q.sleep(1500); return { on, off: rec.getState().recording }; });
    expect(r.on).toBe(true); expect(r.off).toBe(false);
  });

  it('crash recovery: a recording interrupted by a page reload is recoverable', async (s) => {
    await s.eval(async () => { const q = window.__qa; const d = window.__nexus.engine.decks[0]; d.seek(1); d.play(); await window.__nexus.engine.recorder.start({ format: 'wav16' }); await q.sleep(4000); });
    await s.reload();
    const r = await s.eval(async () => { const rec = window.__nexus.engine.recorder; const list = await rec.listRecoverable(); if (!list.length) return { list }; const { blob } = await rec.recover(list[0].id); return { list, info: await window.__qa.inspectWav(blob) }; });
    expect(r.list.length, 'recoverable recordings').toBeGreaterThan(0);
    expect(r.info.valid, 'recovered WAV valid').toBe(true);
    expect(r.info.duration, 'recovered duration (≥ 4 s minus persistence interval)').toBeGreaterThan(2.5);
  }, { timeout: 40000 });
});
