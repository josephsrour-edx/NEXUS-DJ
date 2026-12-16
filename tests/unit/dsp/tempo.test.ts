import { describe, expect, it } from 'vitest';
import { decimate } from '../../../src/dsp/filters';
import { beatTime, roundBpm } from '../../../src/dsp/grid';
import { analyzeRhythm } from '../../../src/dsp/rhythm';
import { drumTrack, kicksAt, type DrumOpts } from './signals';

function run(o: DrumOpts, range?: [number, number]) {
  const { x, sr, beats } = drumTrack(o);
  const d = decimate(x, sr, 11025);
  const r = analyzeRhythm(d.y, d.sr, range);
  let maxErr = 0;
  // grid index 0 = first beat >= 0 s = truth beat 0 (offset < one period)
  beats.forEach((b, k) => { maxErr = Math.max(maxErr, Math.abs(beatTime(r.grid, k) - b)); });
  return { r, maxErr };
}

const variants: [string, Partial<DrumOpts>][] = [
  ['kick', {}],
  ['click', { sound: 'click' }],
  ['kick + swung 16th hats', { hats: '16th', swing: 0.2 }],
  ['kick + 8th hats + snare', { hats: '8th', snare: true }],
];

describe('tempo, beat phase and grid', () => {
  for (const bpm of [90, 120, 128, 140, 174]) {
    for (const [name, v] of variants) {
      it(`${bpm} BPM ${name}: ±0.1 BPM, every beat within ±10 ms`, () => {
        const { r, maxErr } = run({ bpm, seconds: 45, offset: 0.237, ...v });
        expect(Math.abs(r.bpm - bpm)).toBeLessThanOrEqual(0.1);
        expect(r.grid.anchors).toHaveLength(1);
        expect(maxErr).toBeLessThan(0.010);
        expect(r.confidence).toBeGreaterThan(0.8);
      });
    }
  }

  for (const bpm of [93.4, 127.35, 171.8]) {
    it(`non-integer ${bpm} BPM is kept to 0.01 (not snapped)`, () => {
      const { r, maxErr } = run({ bpm, seconds: 60, offset: 0.11, hats: '16th', swing: 0.15 });
      expect(Math.abs(r.bpm - bpm)).toBeLessThanOrEqual(0.02);
      expect(maxErr).toBeLessThan(0.010);
    });
  }

  for (const db of [0, 1, 2, 3]) {
    it(`downbeat from accented beat 1 (bar starts at beat ${db})`, () => {
      const { r } = run({ bpm: 124, seconds: 40, accent: true, downbeatAt: db, hats: '8th' });
      expect(r.grid.downbeatPhase).toBe(db);
    });
  }

  it('respects a custom bpmRange (half tempo when range excludes the real one)', () => {
    const { r } = run({ bpm: 174, seconds: 40 }, [60, 100]);
    expect(Math.abs(r.bpm - 87)).toBeLessThanOrEqual(0.1);
  });

  it('constant mode (default): tempo step still gives ONE anchor and one BPM', () => {
    const beats: number[] = [];
    let t = 0.2;
    while (t < 120) { beats.push(t); t += 60 / (t < 60 ? 128 : 132); }
    const d = decimate(kicksAt(beats, 120), 44100, 11025);
    const r = analyzeRhythm(d.y, d.sr);
    expect(r.grid.anchors).toHaveLength(1);
    expect(r.bpm).toBe(r.grid.anchors[0].bpm);
    expect(r.bpm).toBeGreaterThan(127.5);
    expect(r.bpm).toBeLessThan(132.5);
  });

  it('constant mode (default): gradual drift 120 → 126 BPM gives ONE anchor', () => {
    const beats: number[] = [];
    let t = 0.2;
    while (t < 178) { beats.push(t); t += 60 / (120 + (6 * t) / 180); }
    const d = decimate(kicksAt(beats, 180), 44100, 11025);
    const r = analyzeRhythm(d.y, d.sr, undefined, undefined, { gridMode: 'constant' });
    expect(r.grid.anchors).toHaveLength(1);
    expect(r.bpm).toBeGreaterThan(119.5);
    expect(r.bpm).toBeLessThan(126.5);
  });

  it('BPM rounding option: whole / exact', () => {
    const { x, sr } = drumTrack({ bpm: 127.35, seconds: 60, offset: 0.11 });
    const d = decimate(x, sr, 11025);
    expect(analyzeRhythm(d.y, d.sr, undefined, undefined, { bpmRounding: 'whole' }).bpm).toBe(127);
    expect(Math.abs(analyzeRhythm(d.y, d.sr, undefined, undefined, { bpmRounding: 'exact' }).bpm - 127.35)).toBeLessThanOrEqual(0.02);
  });

  it('dynamic mode: tempo step → two anchors, all beats within ±10 ms', () => {
    const beats: number[] = [];
    let t = 0.2;
    while (t < 120) { beats.push(t); t += 60 / (t < 60 ? 128 : 132); }
    const d = decimate(kicksAt(beats, 120), 44100, 11025);
    const r = analyzeRhythm(d.y, d.sr, undefined, undefined, { gridMode: 'dynamic' });
    expect(r.grid.anchors.length).toBe(2);
    expect(r.grid.anchors.map((a) => a.bpm)).toEqual([128, 132]);
    let maxErr = 0;
    beats.forEach((b, k) => { maxErr = Math.max(maxErr, Math.abs(beatTime(r.grid, k) - b)); });
    expect(maxErr).toBeLessThan(0.010);
  });

  it('dynamic mode: gradual drift 120 → 126 BPM → multiple anchors, beats within ±25 ms', () => {
    const beats: number[] = [];
    let t = 0.2;
    while (t < 178) { beats.push(t); t += 60 / (120 + (6 * t) / 180); }
    const d = decimate(kicksAt(beats, 180), 44100, 11025);
    const r = analyzeRhythm(d.y, d.sr, undefined, undefined, { gridMode: 'dynamic' });
    expect(r.grid.anchors.length).toBeGreaterThan(2);
    let maxErr = 0;
    beats.forEach((b, k) => { maxErr = Math.max(maxErr, Math.abs(beatTime(r.grid, k) - b)); });
    expect(maxErr).toBeLessThan(0.025);
  });

  it('roundBpm snaps within 0.03 and otherwise rounds to 0.01', () => {
    expect(roundBpm(127.98)).toBe(128);
    expect(roundBpm(128.03)).toBe(128);
    expect(roundBpm(128.04)).toBe(128.04);
    expect(roundBpm(93.456)).toBe(93.46);
  });
});
