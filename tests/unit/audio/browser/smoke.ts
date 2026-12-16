/**
 * Browser smoke test for src/audio (run by run-smoke.mjs in headless Chrome).
 * Exercises the real WebAudio graph + worklets end-to-end; results in window.__results.
 */
import { createAudioEngine, registerAudioControls } from '../../../../src/audio';
import { ControlRegistry } from '../../../../src/core/controls';
import type { FxFactory } from '../../../../src/core/fx-contract';
import type { AnalysisResult, PcmData } from '../../../../src/core/types';
import { encodePcm, wavHeader } from '../../../../src/audio/wav';

const out: Record<string, unknown> = {};
const errors: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fxFactory: FxFactory = {
  descriptors: () => [{ type: 'echo', label: 'Echo', beatSynced: true, params: [{ id: 'mix', label: 'Mix', min: 0, max: 1, default: 1 }] }],
  prepare: async () => undefined,
  create: (ctx, type) => {
    const g = new GainNode(ctx);
    return { type, input: g, output: g, tailSec: 0.5, setParam() {}, setTiming() {}, setActive() {}, dispose() { g.disconnect(); } };
  },
};

function sinePcm(sr: number, sec: number, f: number): PcmData {
  const n = Math.round(sr * sec);
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = 0.5 * Math.sin((2 * Math.PI * f * i) / sr);
  return { sampleRate: sr, channels: [L, L.slice()], length: n, duration: n / sr };
}
function analysis(bpm: number, dur: number): AnalysisResult {
  const z = new Uint8Array(1);
  return {
    version: 1, duration: dur, bpm, bpmConfidence: 1, beatGrid: { anchors: [{ sec: 0, bpm, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 0 },
    key: null, keyConfidence: 0, lufs: -14, peakDb: -6, autoGainDb: 0, silence: { startSec: 0, endSec: dur }, phrases: [], energy: 0.5,
    waveform: { pointsPerSecond: 1, peak: z, rms: z, low: z, mid: z, high: z },
  };
}

async function run() {
  out.crossOriginIsolated = crossOriginIsolated;
  const engine = createAudioEngine({ fxFactory });
  engine.on('error', (e) => errors.push(JSON.stringify(e)));
  await engine.init();
  await engine.resume();
  const sr = engine.ctx!.sampleRate;
  out.stats0 = engine.getStats();

  // decode a WAV produced by our own encoder
  const p = sinePcm(sr, 1, 440);
  const data = encodePcm(p.channels[0], p.channels[1], p.length, 'wav16');
  const wav = new Uint8Array(44 + data.length);
  wav.set(wavHeader(data.length, sr, 2, 'wav16'));
  wav.set(data, 44);
  const dec = await engine.decode(wav.buffer);
  out.decode = { length: dec.length, sr: dec.sampleRate, ch: dec.channels.length, sample: dec.channels[0][100] };

  const reg = new ControlRegistry(0);
  registerAudioControls(reg, engine);
  out.controls = reg.list().length;

  const d1 = engine.decks[0];
  const d2 = engine.decks[1];
  await d1.load({ trackId: 'a', pcm: sinePcm(sr, 60, 440), analysis: analysis(120, 60) });
  await d2.load({ trackId: 'b', pcm: sinePcm(sr, 60, 330), analysis: analysis(125, 60) });
  reg.dispatch('deck.1.play', { value: 1, source: 'ui' });
  await sleep(1000);
  const s1 = d1.getState();
  out.play = { pos: s1.position, state: s1.playState, bpm: s1.bpm };
  const m = engine.mixer.getMeters();
  out.meters = { ch1: m.channels[0].peakL, master: m.master.peakL, masterRms: m.master.rmsL };

  // tempo + key lock
  d1.setPitchFader(0.5); // +5 % on ±10 %
  d1.setKeyLock(true);
  await sleep(100);
  const pA = d1.getState().position;
  const tA = engine.ctx!.currentTime;
  await sleep(1000);
  out.keylock = { advancedPerSec: (d1.getState().position - pA) / (engine.ctx!.currentTime - tA), rate: d1.getState().rate, bpm: d1.getState().bpm };

  // sync: deck 2 follows deck 1
  reg.dispatch('deck.2.sync', { value: 1, source: 'ui' });
  d2.play();
  const phases: number[] = [];
  for (let i = 0; i < 12; i++) {
    await sleep(250);
    const x = d1.getState(), y = d2.getState();
    let q = x.beatPhase - y.beatPhase; q -= Math.round(q);
    phases.push(Math.round(q * 1000) / 1000);
  }
  out.phaseTrace = phases;
  const a = d1.getState(), b = d2.getState();
  let ph = a.beatPhase - b.beatPhase; ph -= Math.round(ph);
  out.sync = { masterIsDeck1: a.isMaster, bpm1: a.bpm, bpm2: b.bpm, phaseDiff: ph, clock: engine.getMasterClock() };

  // loop: 1 beat auto loop holds position inside
  d1.autoLoop(1);
  await sleep(1200);
  const ls = d1.getState();
  out.loop = { active: ls.loop.active, inside: ls.position >= ls.loop.inSec! - 0.01 && ls.position <= ls.loop.outSec! + 0.01, len: ls.loop.outSec! - ls.loop.inSec! };
  d1.exitLoop();

  // mixer: kills, crossfader cut, limiter, external input
  const mx = engine.mixer;
  d2.pause();
  await sleep(200);
  mx.setChannel(0, { killLow: true, killMid: true, killHigh: true });
  await sleep(300);
  const killed = mx.getMeters().channels[0].peakL;
  mx.setChannel(0, { killLow: false, killMid: false, killHigh: false, xfAssign: 'A' });
  mx.setMaster({ crossfader: 1, xfCurve: 'cut' });
  await sleep(300);
  const xfB = mx.getMeters().master.peakL;
  mx.setMaster({ crossfader: 0 });
  mx.setChannel(0, { trim: 12, xfAssign: 'THRU' });
  await sleep(400);
  const limited = mx.getMeters().master.peakL;
  const preLimiter = mx.getMeters().channels[0].peakL;
  mx.setMaster({ limiter: false });
  await sleep(300);
  const unlimited = mx.getMeters().master;
  const brakeStart = 0; void brakeStart;
  mx.setMaster({ limiter: true });
  mx.setChannel(0, { trim: 0 });
  mx.setChannel(2, { input: { kind: 'external', inputIndex: 0 } });
  let extMax = 0;
  for (let i = 0; i < 40; i++) { await sleep(50); extMax = Math.max(extMax, mx.getMeters().channels[2].peakL); }
  out.mixer = { extMax, killed, xfB, preLimiter, limited, unlimitedPeak: unlimited.peakL, unlimitedClip: unlimited.clip, external: mx.getMeters().channels[2].peakL };
  mx.setChannel(2, { input: { kind: 'deck', deck: 2 } });

  // transport details: reverse, brake, cue preview, hot cue gate
  d1.setReverse(true);
  const r0 = d1.getState().position;
  await sleep(300);
  const r1 = d1.getState().position;
  d1.setReverse(false);
  reg.dispatch('deck.1.brake', { value: 1, source: 'ui' });
  await sleep(1300);
  const braked = d1.getState();
  const bp = braked.position;
  await sleep(200);
  const bp2 = d1.getState().position;
  d1.setCuePoint(5);
  d1.cue(true);
  await sleep(300);
  const preview = d1.getState();
  d1.cue(false);
  await sleep(100);
  const afterCue = d1.getState();
  d1.hotCue(0, true); // set at 5 s
  d1.seek(20);
  await sleep(50);
  d1.hotCue(0, true); // gate play from 5 s
  await sleep(300);
  const gate = d1.getState();
  d1.hotCue(0, false);
  await sleep(100);
  out.transport = {
    reverseDelta: r1 - r0, brakedState: braked.playState, brakeStill: bp2 - bp,
    preview: [preview.playState, preview.position], afterCue: [afterCue.playState, afterCue.position],
    gate: [gate.playState, gate.position], afterGate: [d1.getState().playState, d1.getState().position], cues: d1.getCues().length,
  };
  d1.play();

  // FX unit engage on channel 1
  engine.effects.setSlot(0, 0, { type: 'echo' });
  engine.effects.setUnit(0, { enabled: true });
  await sleep(300);
  out.fx = { master: engine.mixer.getMeters().master.peakL };

  // recorder (continuity: only deck 1 plays a pure sine, FX off, key lock off)
  engine.effects.setUnit(0, { enabled: false });
  d1.setKeyLock(false);
  await sleep(800);
  await engine.recorder.start({ format: 'wav32f' });
  await sleep(1500);
  const rec = await engine.recorder.stop();
  const buf = await rec.blob.arrayBuffer();
  const hdr = new DataView(buf, 0, 44);
  const pcm = new Float32Array(buf.slice(44));
  let maxD2 = 0, peak = 0;
  for (let i = 4; i < pcm.length - 2; i += 2) {
    const d2v = Math.abs(pcm[i + 2] - 2 * pcm[i] + pcm[i - 2]);
    if (d2v > maxD2) maxD2 = d2v;
    peak = Math.max(peak, Math.abs(pcm[i]));
  }
  out.recorder = { bytes: rec.blob.size, dataBytes: hdr.getUint32(40, true), name: rec.fileName, maxSecondDiff: maxD2, peak };

  // mp3
  try {
    await engine.recorder.start({ format: 'mp3', mp3Bitrate: 192 });
    await sleep(1200);
    const r = await engine.recorder.stop();
    const head = new Uint8Array(await r.blob.slice(0, 4).arrayBuffer());
    out.mp3 = { bytes: r.blob.size, sync: head[0] === 0xff && (head[1] & 0xe0) === 0xe0 };
  } catch (e) { out.mp3 = { error: String(e) }; }

  // sampler record from master
  await engine.sampler.recordToSlot(0, 2);
  engine.sampler.trigger(0, true);
  await sleep(200);
  out.sampler = { slot: engine.sampler.getSlots()[0], meter: engine.mixer.getMeters().sampler.peakL };
  engine.sampler.stop(0);

  // context rebuild keeps deck state
  const before = d1.getState().position;
  await engine.applySettings({ latencyHint: 'playback' });
  await sleep(800);
  const after = d1.getState();
  out.rebuild = { before, after: after.position, playing: after.playState, stats: engine.getStats() };

  out.stats = engine.getStats();
  out.errors = errors;
  await engine.dispose();
}

run().then(() => { (window as unknown as { __results: unknown }).__results = out; }, (e) => {
  (window as unknown as { __results: unknown }).__results = { ...out, fatal: String(e && (e as Error).stack || e) };
});
