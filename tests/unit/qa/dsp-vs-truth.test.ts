// QA cross-check: src/dsp analysis (in-thread analyzePcm) against fixture ground truth + reference DSP.
// Guarded: skipped while src/dsp/index.ts does not exist; a load error is reported as a failure.
import { describe, it, expect, beforeAll } from 'vitest';
import { ensureFixtures, readPcm, tryImport, isLoadError, type Truth } from './lib/fixtures';
import { lufsBs1770 } from './lib/reference-dsp';

const TOL = { bpm: 0.1, gridSec: 0.010, lufs: 0.5, silence: 0.25 };
const mod = await tryImport('src/dsp/index.ts');
const dsp = mod && !isLoadError(mod) ? (mod as Record<string, any>) : null;
const circ = (a: number, b: number, p: number) => { let d = (a - b) % p; if (d < -p / 2) d += p; if (d >= p / 2) d -= p; return d; };

describe('dsp module entry', () => {
  it.runIf(isLoadError(mod))('loads without errors', () => { throw new Error((mod as { __loadError: string }).__loadError); });
  it.skipIf(mod !== null)('src/dsp/index.ts not present yet (skipping dsp cross-checks)', () => {});
});

describe.skipIf(!dsp?.analyzePcm)('dsp.analyzePcm vs ground truth', () => {
  let truth: Truth;
  const cache = new Map<string, any>();
  const analyse = (n: string) => { if (!cache.has(n)) cache.set(n, dsp!.analyzePcm(readPcm(n))); return cache.get(n); };
  beforeAll(() => { truth = ensureFixtures().truth; });
  const wavs = (kind: string) => Object.entries(ensureFixtures().truth.files).filter(([, t]) => t.kind === kind && t.format === 'wav').map(([n]) => n);

  for (const n of [...wavs('drums'), ...wavs('click'), ...wavs('silence')]) {
    it(`${n}: BPM ±${TOL.bpm}, grid phase ±${TOL.gridSec * 1000} ms, downbeat`, () => {
      const t = truth.files[n]; const a = analyse(n);
      expect(a.bpm, 'bpm').toBeGreaterThan(t.bpm! - TOL.bpm); expect(a.bpm, 'bpm').toBeLessThan(t.bpm! + TOL.bpm);
      const a0 = a.beatGrid.anchors[0]; const spb = 60 / t.bpm!;
      expect(Math.abs(circ(a0.sec, t.grid!.firstBeatSec, spb)), 'first beat phase (s)').toBeLessThanOrEqual(TOL.gridSec);
      const idx = a0.beatIndex + Math.round((t.grid!.downbeatSec - a0.sec) / spb);
      expect((((idx - a.beatGrid.downbeatPhase) % a.beatGrid.beatsPerBar) + a.beatGrid.beatsPerBar) % a.beatGrid.beatsPerBar, 'downbeat').toBe(0);
    }, 120000);
  }

  for (const n of wavs('key')) {
    it(`${n}: key`, () => {
      const t = truth.files[n]; const a = analyse(n);
      expect(a.key, 'key').not.toBeNull();
      expect(`${a.key.tonic}/${a.key.mode}`, `expected ${t.key!.name}${t.relativeKey ? ` (relative: ${t.relativeKey})` : ''}`).toBe(`${t.key!.tonic}/${t.key!.mode}`);
    }, 120000);
  }

  it('tempo change 120 → 126: default (constant) grid keeps ONE bpm for the whole track', () => {
    const a = analyse('tempo_change_120_126.wav');
    expect(a.beatGrid.anchors).toHaveLength(1);
    expect(a.bpm).toBe(a.beatGrid.anchors[0].bpm);
  }, 120000);

  it('tempo change 120 → 126 in dynamic mode produces a variable grid', () => {
    const a = dsp!.analyzePcm(readPcm('tempo_change_120_126.wav'), { gridMode: 'dynamic' }); const t = truth.files['tempo_change_120_126.wav'];
    expect(a.beatGrid.anchors.length).toBeGreaterThanOrEqual(2);
    const change = a.beatGrid.anchors.find((x: { bpm: number }) => x.bpm > 123);
    expect(change, 'anchor with ~126 BPM').toBeDefined();
    expect(Math.abs(change.sec - t.tempoChangeSec!)).toBeLessThanOrEqual(0.5);
    expect(a.beatGrid.anchors[0].bpm).toBeCloseTo(120, 0);
  }, 120000);

  it('1 kHz −20 dBFS: LUFS, peak, auto-gain', () => {
    const a = analyse('sine_1k_-20dBFS.wav');
    expect(Math.abs(a.lufs - -20)).toBeLessThanOrEqual(TOL.lufs);
    expect(Math.abs(a.peakDb - -20)).toBeLessThanOrEqual(0.2);
    expect(a.autoGainDb).toBeCloseTo(-14 - a.lufs, 1);
  }, 60000);

  it('loudness of drum loops agrees with the BS.1770 reference within 0.5 LU', () => {
    for (const n of wavs('drums').slice(0, 3)) { const p = readPcm(n); expect(Math.abs(analyse(n).lufs - lufsBs1770(p.channels, p.sampleRate)), n).toBeLessThanOrEqual(0.5); }
  }, 120000);

  it('silence detection on the padded track', () => {
    const t = truth.files['silence_padded.wav']; const a = analyse('silence_padded.wav');
    expect(Math.abs(a.silence.startSec - t.audioStartSec!)).toBeLessThanOrEqual(TOL.silence);
    expect(Math.abs(a.silence.endSec - t.audioEndSec!)).toBeLessThanOrEqual(TOL.silence);
  }, 60000);

  it('waveform summary length ≈ duration × pointsPerSecond and non-empty', () => {
    const a = analyse('drums_128.wav'); const w = a.waveform;
    expect(Math.abs(w.peak.length - a.duration * w.pointsPerSecond)).toBeLessThanOrEqual(2);
    for (const k of ['peak', 'rms', 'low', 'mid', 'high']) expect(w[k].length, k).toBe(w.peak.length);
    expect(Math.max(...w.low), 'kick energy in low band').toBeGreaterThan(Math.max(...w.high) * 0.5);
  }, 60000);

  it('mono input (1 channel) is analysed like stereo', () => {
    const a = dsp!.analyzePcm(readPcm('variant_mono.wav')); expect(Math.abs(a.bpm - 124)).toBeLessThan(TOL.bpm);
  }, 60000);
});

describe.skipIf(!dsp?.FX_DESCRIPTORS)('dsp FX descriptors (contract with audio/effects)', () => {
  const ALL = ['echo', 'delay', 'pingpong', 'reverb', 'flanger', 'phaser', 'chorus', 'hpf', 'lpf', 'distortion', 'bitcrush', 'noise', 'roll', 'trans', 'brake', 'echoFreeze', 'spiral'];
  it('cover every FxType and have sane parameter ranges', () => {
    const d = dsp!.FX_DESCRIPTORS as { type: string; params: { id: string; min: number; max: number; default: number }[] }[];
    expect(ALL.filter((t) => !d.some((x) => x.type === t))).toEqual([]);
    for (const x of d) for (const p of x.params) { expect(p.min, `${x.type}.${p.id}`).toBeLessThan(p.max); expect(p.default).toBeGreaterThanOrEqual(p.min); expect(p.default).toBeLessThanOrEqual(p.max); }
    expect(d.filter((x) => x.type !== 'none').every((x) => x.params.length <= 3), 'fx.U.slot.K.param.P exposes at most 3 params').toBe(true);
  });
});
