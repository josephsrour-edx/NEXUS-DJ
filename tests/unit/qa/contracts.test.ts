// QA cross-module contract checks that run in Node:
//  • audio registers exactly the catalog's audio control ids (against a stub engine, no WebAudio needed)
//  • every controller profile (built-in JSON + public/profiles) is valid and only targets real control ids
//  • no profile claims hardware testing (no hardware evidence exists yet)
//  • key notation agrees between dsp and library (Camelot / parse / format) and with the fixture truth
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ControlRegistry } from '../../../src/core/controls';
import { expectedControls, diffControls } from '../../e2e/lib/control-catalog.mjs';
import { ROOT, tryImport, isLoadError } from './lib/fixtures';

const load = async (p: string) => { const m = await tryImport(p); return { m: m && !isLoadError(m) ? (m as Record<string, any>) : null, err: isLoadError(m) ? m.__loadError : null, missing: m === null }; };
const audio = await load('src/audio/index.ts');
const ctrl = await load('src/controllers/index.ts');
const dsp = await load('src/dsp/index.ts');
const lib = await load('src/library/index.ts');

describe('module entries load in Node', () => {
  for (const [name, x] of Object.entries({ audio, controllers: ctrl, dsp, library: lib })) {
    it.skipIf(x.missing)(`src/${name}/index.ts imports without throwing`, () => { if (x.err) throw new Error(x.err); expect(x.m).toBeTruthy(); });
  }
});

/** A permissive stand-in for IAudioEngine: every method exists and returns harmless values. */
function stubEngine() {
  const state = () => ({ deck: 0, trackId: null, playState: 'empty', position: 0, duration: 0, rate: 1, pitchFader: 0, tempoRange: 10, keyLock: false, keyShift: 0, originalBpm: null, bpm: null, sync: false, isMaster: false, quantize: false, slip: false, slipPosition: null, reverse: false, jogMode: 'vinyl', jogTouched: false, cuePoint: 0, loop: { active: false, inSec: null, outSec: null, beats: null, roll: false }, beatPhase: 0, beatInBar: 0, endWarning: false, censor: false });
  const ch = () => ({ trim: 0, eqHigh: 0, eqMid: 0, eqLow: 0, killHigh: false, killMid: false, killLow: false, filter: 0, filterResonance: 0, fader: 1, cue: false, xfAssign: 'THRU', input: { kind: 'deck', deck: 0 } });
  const master = { crossfader: 0, xfCurve: 'smooth', xfCurveAmount: 0.5, xfReverse: false, masterVolume: 0.8, boothVolume: 0.8, phonesVolume: 0.8, phonesMix: 0.5, phonesSplit: false, limiter: true, monoMaster: false, micVolume: 0, micEnabled: false };
  const unit = (u: number) => ({ unit: u, slots: [0, 1, 2].map(() => ({ type: 'none', params: {}, on: false })), targets: [], dryWet: 0.5, beats: 1, bpmSource: 'master', enabled: false, postFader: false });
  const any = (base: Record<string, unknown>): any => new Proxy(base, { get: (t, k) => (k in t ? (t as any)[k] : k === 'then' ? undefined : () => undefined) });
  const decks = [0, 1, 2, 3].map((i) => any({ id: i, getState: () => ({ ...state(), deck: i }), getCues: () => [], getBeatGrid: () => null, getWaveform: () => null, on: () => () => {} }));
  return any({
    decks, mixer: any({ getChannel: ch, getMaster: () => master, getMeters: () => ({}), on: () => () => {} }),
    effects: any({ descriptors: [], getUnit: unit, on: () => () => {} }),
    sampler: any({ getSlots: () => Array.from({ length: 16 }, (_, s) => ({ slot: s, name: null, loaded: false, playing: false, mode: 'oneshot', volume: 1, pitch: 0, sync: false, bpm: null, color: '#fff' })), on: () => () => {} }),
    recorder: any({ getState: () => ({ recording: false, paused: false, elapsedSec: 0, bytes: 0, format: 'wav16', mp3Bitrate: 320, level: {}, remainingSec: null, fileName: null, error: null }), on: () => () => {} }),
    getStats: () => ({}), getMasterClock: () => null, getSettings: () => ({}), on: () => () => {},
  });
}

describe.skipIf(!audio.m?.registerAudioControls)('audio registers the control catalog', () => {
  it('registers every audio-owned id with the right kind (stub engine)', () => {
    const reg = new ControlRegistry(0);
    audio.m!.registerAudioControls(reg, stubEngine());
    const listed = reg.list().map((d) => ({ id: d.id, kind: d.kind, bipolar: !!d.bipolar }));
    const d = diffControls(listed);
    const missingAudio = d.missing.filter((m) => m.owner === 'audio').map((m) => m.id);
    expect(missingAudio, 'audio-owned ids missing').toEqual([]);
    expect(d.wrongKind, 'wrong kinds').toEqual([]);
    expect(d.wrongBipolar, 'bipolar flags').toEqual([]);
    reg.dispose();
  });
});

describe('controller profiles target real controls', () => {
  const dirs = [join(ROOT, 'src/controllers/profiles'), join(ROOT, 'public/profiles')].filter(existsSync);
  const files = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => join(d, f)));
  const ids = new Set(expectedControls().map((c) => c.id));
  const known = (id: string) => ids.has(id) || /^(deck|mixer)\.\d+\./.test(id) && ids.has(id.replace(/^(deck|mixer)\.\d+\./, (_m, g) => `${g}.1.`));
  it.skipIf(!files.length)(`${files.length} profile JSON files found`, () => expect(files.length).toBeGreaterThan(0));
  for (const f of files) {
    it(`${f.replace(ROOT + '/', '')}: valid, real control ids, honest support level`, () => {
      const p = JSON.parse(readFileSync(f, 'utf8'));
      if (ctrl.m?.validateProfile) expect(ctrl.m.validateProfile(p), 'validateProfile errors').toEqual([]);
      const unknown = (p.mappings ?? []).map((m: { control: string }) => m.control).filter((c: string) => !known(c));
      expect(unknown, 'mappings to control ids not in the ARCHITECTURE catalog').toEqual([]);
      expect(p.support, 'support level (no hardware evidence exists yet)').not.toBe('tested-on-hardware');
    });
  }
});

describe.skipIf(!(dsp.m?.camelot && lib.m?.keyToCamelot))('key notation is consistent across dsp and library', () => {
  it('Camelot numbers/letters agree for all 24 keys', () => {
    for (let tonic = 0; tonic < 12; tonic++) for (const mode of ['major', 'minor'] as const) {
      const a = dsp.m!.camelot({ tonic, mode }); const b = lib.m!.keyToCamelot({ tonic, mode });
      expect(`${b.num ?? b.number}${b.letter}`, `${tonic}/${mode}`).toBe(`${a.num}${a.letter}`);
    }
  });
  it('each module parses the other one\'s formatted keys (camelot, openkey, musical)', () => {
    for (let tonic = 0; tonic < 12; tonic++) for (const mode of ['major', 'minor'] as const) for (const n of ['camelot', 'openkey', 'musical']) {
      const k = { tonic, mode };
      expect(lib.m!.parseKey(dsp.m!.formatKey(k, n)), `library.parseKey(dsp.formatKey(${tonic}/${mode}, ${n}))`).toEqual(k);
      expect(dsp.m!.parseKey(lib.m!.formatKey(k, n)), `dsp.parseKey(library.formatKey(${tonic}/${mode}, ${n}))`).toEqual(k);
    }
  });
  it('fixture truth Camelot strings match dsp.formatKey', async () => {
    const { ensureFixtures } = await import('./lib/fixtures');
    for (const t of Object.values(ensureFixtures().truth.files)) if (t.key) expect(dsp.m!.formatKey({ tonic: t.key.tonic, mode: t.key.mode }, 'camelot')).toBe(t.key.camelot);
  }, 120000); // first call may generate the fixtures
});
