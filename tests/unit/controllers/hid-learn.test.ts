import { describe, expect, it } from 'vitest';
import type { HidReport, MidiMessage } from '../../../src/core/types';
import { GenericHidDriver, GenericHidLearner, LayoutHidDriver, validateLayout, type HidLayout } from '../../../src/controllers/hid/drivers';
import { BUILTIN_HID_LAYOUTS } from '../../../src/controllers/hid/layouts';
import { LearnAnalyzer, classifyCcValues } from '../../../src/controllers/learn/heuristics';
import { LearnSession } from '../../../src/controllers/learn/session';
import type { ExtProfile } from '../../../src/controllers/mapping/types';
import { makeRegistry, msg } from './helpers';

const rep = (reportId: number, bytes: number[], time = 0): HidReport => ({ deviceId: 'h', deviceName: 'H', time, reportId, data: Uint8Array.from(bytes) });

describe('GenericHidDriver', () => {
  it('baseline first, then byte / counter / bit fields', () => {
    const d = new GenericHidDriver();
    expect(d.parse(rep(1, [0, 0, 250]), {})).toEqual({});
    const f = d.parse(rep(1, [0b100, 0, 3]), {});
    expect(f['r1.b0.2']).toBe(1);
    expect(f['r1.b0']).toBeCloseTo(4 / 255);
    expect(f['r1.c2']).toBe(9); // 250 → 3 wraps forward by 9
    expect(Object.keys(f).some((k) => k.startsWith('r1.b1'))).toBe(false);
    expect(d.fields().find((x) => x.name === 'r1.b2.7')?.kind).toBe('button');
  });
  it('learner: one toggling bit → button, smooth byte → absolute, fast counter → jog', () => {
    const d = new GenericHidDriver();
    const L = new GenericHidLearner();
    d.parse(rep(1, [0, 0]), {});
    let best = L.push(d.parse(rep(1, [1, 0], 1), {}), 1);
    best = L.push(d.parse(rep(1, [0, 0], 2), {}), 2);
    expect(best).toMatchObject({ field: 'r1.b0.0', kind: 'button' });
    for (let v = 10; v < 60; v += 3) best = L.push(d.parse(rep(1, [0, v], v * 50), {}), v * 50);
    expect(best).toMatchObject({ field: 'r1.b1', kind: 'absolute' });
    const L2 = new GenericHidLearner();
    let t = 0;
    for (let i = 0; i < 20; i++) { t += 5; best = L2.push(d.parse(rep(1, [0, (60 + i * 4) & 255], t), {}), t); }
    expect(best).toMatchObject({ field: 'r1.c1', kind: 'jog' });
  });
});

describe('LayoutHidDriver', () => {
  const layout: HidLayout = {
    id: 't', name: 'T', support: 'documented-protocol', sources: [], filters: [],
    inputs: [
      { name: 'play', report: 1, offset: 0, mask: 0x08, kind: 'button' },
      { name: 'enc', report: 1, offset: 1, mask: 0xf0, kind: 'relative', bits: 4 },
      { name: 'jog', report: 1, offset: 2, width: 32, mask: 0x3ff, kind: 'jog', bits: 10 },
      { name: 'vol', report: 2, offset: 0, width: 16, mask: 0xffff, max: 4095, kind: 'absolute' },
    ],
    outputs: [{ report: 0x80, length: 4, fields: [{ name: 'play', offset: 2, on: 0x7e, off: 0x7c }] }],
  };
  it('parses bits, nibble counters, 10-bit jog counter in a 32-bit word, 12-bit knobs', () => {
    const d = new LayoutHidDriver(layout);
    const jogWord = (ticks: number, ts: number) => { const v = (ts << 10) | ticks; return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; };
    expect(d.parse(rep(1, [0, 0xf0, ...jogWord(1020, 5)]), {})).toEqual({});
    const f = d.parse(rep(1, [0x08, 0x00, ...jogWord(4, 9)]), {});
    expect(f).toEqual({ play: 1, enc: 1, jog: 8 });
    expect(d.parse(rep(2, [0xff, 0x0f]), {})).toEqual({ vol: 1 });
  });
  it('encodes LED output reports with persistent state', () => {
    const d = new LayoutHidDriver(layout);
    const out = d.encodeOutput({ play: 1, unknown: 1 });
    expect(out).toHaveLength(1);
    expect(out[0].reportId).toBe(0x80);
    expect([...out[0].data]).toEqual([0, 0, 0x7e, 0]);
    expect([...d.encodeOutput({ play: 0 })[0].data]).toEqual([0, 0, 0x7c, 0]);
  });
  it('built-in documented layouts are valid', () => {
    for (const l of BUILTIN_HID_LAYOUTS) {
      expect(validateLayout(l)).toEqual([]);
      expect(l.support).not.toBe('tested-on-hardware');
      expect(() => new LayoutHidDriver(l)).not.toThrow();
    }
  });
});

describe('learn heuristics', () => {
  const feed = (msgs: MidiMessage[]) => { const a = new LearnAnalyzer(); return msgs.map((m) => a.push(m)).filter(Boolean).at(-1)!; };
  const t = (bytes: number[], time: number) => msg(bytes, time);

  it('note on/off → button', () => {
    const c = feed([t([0x90, 5, 127], 0), t([0x80, 5, 0], 100)]);
    expect(c.suggestion.midi).toEqual({ type: 'note', channel: 0, number: 5 });
    expect(c.analysis.kind).toBe('button');
    expect(c.analysis.confidence).toBeGreaterThan(0.9);
  });
  it('CC 127/0 → button', () => {
    expect(feed([t([0xb0, 9, 127], 0), t([0xb0, 9, 0], 80)]).analysis.kind).toBe('button');
  });
  it('14-bit pair (MSB, LSB within a few ms) → cc14', () => {
    const msgs: MidiMessage[] = [];
    for (let i = 0; i < 5; i++) { msgs.push(t([0xb1, 2, 40 + i], i * 20)); msgs.push(t([0xb1, 34, i * 10], i * 20 + 1)); }
    const c = feed(msgs);
    expect(c.suggestion.midi).toEqual({ type: 'cc14', channel: 1, number: 2, lsbNumber: 34 });
    expect(c.analysis.kind).toBe('absolute14');
  });
  it('absolute knob vs encoders of every encoding', () => {
    expect(classifyCcValues([40, 41, 42, 44, 45], 20).kind).toBe('absolute');
    expect(classifyCcValues([61, 62, 63, 65, 66], 20).kind).toBe('absolute'); // smooth run across 64
    expect(classifyCcValues([1, 1, 2, 1, 127, 127], 10)).toMatchObject({ kind: 'encoder', encoder: 'twos-complement' });
    expect(classifyCcValues([65, 65, 66, 63, 63], 10)).toMatchObject({ kind: 'encoder', encoder: 'offset-64' });
    expect(classifyCcValues([1, 1, 65, 65, 66], 10)).toMatchObject({ kind: 'encoder', encoder: 'sign-bit' });
  });
  it('high-rate relative stream after a touch note → jog with touch suggestion', () => {
    const msgs: MidiMessage[] = [t([0x90, 0x3b, 127], 0)];
    for (let i = 0; i < 30; i++) msgs.push(t([0xb2, 0x10, i % 3 ? 0x41 : 0x42], 10 + i * 4));
    const c = feed(msgs);
    expect(c.analysis.kind).toBe('jog');
    expect(c.suggestion.transform).toMatchObject({ encoder: 'offset-64', ticksPerRev: 128 });
    expect(c.suggestion.touch).toBeUndefined(); // touch note was on another channel than the jog CC
    const msgs2: MidiMessage[] = [t([0x92, 0x3b, 127], 0), ...msgs.slice(1)];
    expect(feed(msgs2).suggestion.touch).toEqual({ type: 'note', channel: 2, number: 0x3b });
  });
  it('pitch bend and clock handling', () => {
    const a = new LearnAnalyzer();
    expect(a.push(t([0xf8], 0))).toBeNull();
    expect(a.push(t([0xe3, 0, 64], 0))!.suggestion.midi).toEqual({ type: 'pitchbend', channel: 3, number: -1 });
  });
});

describe('LearnSession', () => {
  function host() {
    const { reg, state, log } = makeRegistry();
    let profile: ExtProfile = { id: 'p', name: 'P', version: 1, match: { namePatterns: [] }, transport: 'midi', modifiers: [], support: 'generic', createdAt: 0, updatedAt: 0,
      mappings: [{ id: 'old', midi: { type: 'note', channel: 0, number: 5 }, layer: '', control: 'deck.2.play' }] };
    const learners = new Set<(c: never) => void>();
    const analyzer = new LearnAnalyzer();
    const h = {
      registry: reg,
      getProfile: (id: string) => (id === 'p' ? profile : undefined),
      saveProfile: async (p: ExtProfile) => { profile = p; },
      startLearn: (cb: (c: never) => void) => { learners.add(cb); return () => learners.delete(cb); },
    };
    const send = (bytes: number[], time = 0) => { const c = analyzer.push(msg(bytes, time)); if (c) for (const l of learners) l(c as never); };
    return { h, send, state, log, saved: () => profile, learners };
  }
  it('capture → pick control → conflicts → assign → test → save', async () => {
    const { h, send, state, saved, learners } = host();
    const s = new LearnSession(h, 'p');
    s.listen();
    send([0x90, 5, 127], 0); send([0x90, 5, 0], 50);
    expect(s.state).toBe('captured');
    const { conflicts } = s.selectControl('deck.1.play', { feedback: true });
    expect(conflicts[0].entryIds).toContain('old');
    s.assign({ replaceConflicting: true });
    expect(s.working.mappings.map((m) => m.control)).toEqual(['deck.1.play']);
    expect(s.working.mappings[0].feedback).toMatchObject({ kind: 'led', onValue: 127 });
    const seen: string[] = [];
    const stop = s.test((id, i) => seen.push(`${id}=${i.value}`));
    send([0x90, 5, 127], 100);
    expect(seen).toEqual(['deck.1.play=1']);
    expect(state['deck.1.play']).toBe(0); // dry run
    stop();
    await s.save();
    expect(saved().mappings).toHaveLength(1);
    expect(learners.size).toBe(0);
  });
});
