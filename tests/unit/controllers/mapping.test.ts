import { describe, expect, it } from 'vitest';
import type { ControllerProfile } from '../../../src/core/types';
import { absoluteValue, decodeRelative, JogCalibrator, jogRevolutions, SoftTakeover, wrapDelta } from '../../../src/controllers/mapping/transform';
import { MappingEngine } from '../../../src/controllers/mapping/engine';
import { findConflicts } from '../../../src/controllers/mapping/conflicts';
import type { ExtMappingEntry, ExtProfile } from '../../../src/controllers/mapping/types';
import { FakeSched, makeRegistry, msg } from './helpers';

const note = (ch: number, n: number) => ({ type: 'note' as const, channel: ch, number: n });
const cc = (ch: number, n: number) => ({ type: 'cc' as const, channel: ch, number: n });

function profile(mappings: ExtMappingEntry[], modifiers: ControllerProfile['modifiers'] = [], extra: Partial<ExtProfile> = {}): ExtProfile {
  return { id: 'p', name: 'P', version: 1, match: { namePatterns: [] }, transport: 'midi', modifiers, mappings, support: 'generic', createdAt: 0, updatedAt: 0, ...extra };
}

describe('relative encoder decoding', () => {
  it('twos-complement', () => {
    expect([1, 5, 63, 127, 126, 64].map((v) => decodeRelative(v, 'twos-complement'))).toEqual([1, 5, 63, -1, -2, -64]);
  });
  it('sign-bit', () => {
    expect([1, 5, 65, 70, 0].map((v) => decodeRelative(v, 'sign-bit'))).toEqual([1, 5, -1, -6, 0]);
  });
  it('offset-64 and binary-offset alias', () => {
    expect([65, 70, 63, 60, 64].map((v) => decodeRelative(v, 'offset-64'))).toEqual([1, 6, -1, -4, 0]);
    expect([65, 63].map((v) => decodeRelative(v, 'binary-offset'))).toEqual([1, -1]);
  });
  it('inc-dec-notes', () => {
    expect(decodeRelative(127, 'inc-dec-notes')).toBe(1);
    expect(decodeRelative(0, 'inc-dec-notes')).toBe(0);
  });
});

describe('absolute transform', () => {
  it('ranges, invert, custom in/out', () => {
    expect(absoluteValue(127, 127)).toBe(1);
    expect(absoluteValue(0, 127, { invert: true })).toBe(1);
    expect(absoluteValue(8192, 16383)).toBeCloseTo(0.5, 3);
    expect(absoluteValue(10, 127, { inMin: 10, inMax: 110 })).toBe(0);
    expect(absoluteValue(120, 127, { inMin: 10, inMax: 110 })).toBe(1);
    expect(absoluteValue(127, 127, { outMin: 0.2, outMax: 0.6 })).toBeCloseTo(0.6);
    expect(absoluteValue(0, 127, { outMin: 0.2, outMax: 0.6, invert: true })).toBeCloseTo(0.6);
  });
  it('wrapDelta', () => {
    expect(wrapDelta(1020, 3, 10)).toBe(7);
    expect(wrapDelta(3, 1020, 10)).toBe(-7);
    expect(wrapDelta(15, 0, 4)).toBe(1);
  });
});

describe('jog', () => {
  it('ticks → revolutions with calibration and sensitivity', () => {
    expect(jogRevolutions(128, { ticksPerRev: 128 })).toBe(1);
    expect(jogRevolutions(-300, { ticksPerRev: 600, sensitivity: 2 })).toBe(-1);
  });
  it('calibrator', () => {
    const c = new JogCalibrator();
    expect(c.finish(1)).toBeNull();
    for (let i = 0; i < 720; i++) c.feed(2);
    expect(c.finish(4)).toBe(360);
  });
});

describe('soft takeover', () => {
  it('waits for pickup, then follows; re-arms when moved elsewhere', () => {
    const s = new SoftTakeover(0.03);
    expect(s.accept('k', 0.1, 0.5)).toBe(false);
    expect(s.accept('k', 0.3, 0.5)).toBe(false);
    expect(s.accept('k', 0.6, 0.5)).toBe(true); // crossed
    expect(s.accept('k', 0.7, 0.6)).toBe(true);
    expect(s.accept('k', 0.72, 0.2)).toBe(false); // value changed by someone else
    expect(s.accept('k', 0.21, 0.2)).toBe(true); // near
  });
});

describe('MappingEngine', () => {
  it('note-on/off drives momentary and toggle controls; velocity 0 = off', () => {
    const { reg, log, state } = makeRegistry();
    const e = new MappingEngine(reg, profile([
      { id: 'a', midi: note(0, 1), layer: '', control: 'deck.1.cue' },
      { id: 'b', midi: note(0, 2), layer: '', control: 'deck.1.play' },
    ]), 'dev', {});
    e.handleMidi(msg([0x90, 1, 127]));
    expect(state['deck.1.cue']).toBe(1);
    e.handleMidi(msg([0x90, 1, 0]));
    expect(state['deck.1.cue']).toBe(0);
    e.handleMidi(msg([0x90, 2, 127])); e.handleMidi(msg([0x80, 2, 0]));
    expect(state['deck.1.play']).toBe(1);
    e.handleMidi(msg([0x90, 2, 127])); e.handleMidi(msg([0x80, 2, 0]));
    expect(state['deck.1.play']).toBe(0);
    expect(log.every((l) => l.input.source === 'midi' && l.input.deviceId === 'dev')).toBe(true);
  });

  it('button mode overrides: toggle on momentary, momentary on toggle, trigger', () => {
    const { reg, state, log } = makeRegistry();
    const e = new MappingEngine(reg, profile([
      { id: 'a', midi: note(0, 1), layer: '', control: 'fx.1.momentary', transform: { buttonMode: 'toggle' } },
      { id: 'b', midi: note(0, 2), layer: '', control: 'deck.1.slip', transform: { buttonMode: 'momentary' } },
      { id: 'c', midi: note(0, 3), layer: '', control: 'deck.1.cue', transform: { buttonMode: 'trigger' } },
    ]), 'dev', {});
    e.handleMidi(msg([0x90, 1, 127])); e.handleMidi(msg([0x90, 1, 0]));
    expect(state['fx.1.momentary']).toBe(1); // latched
    e.handleMidi(msg([0x90, 1, 127])); e.handleMidi(msg([0x90, 1, 0]));
    expect(state['fx.1.momentary']).toBe(0);
    e.handleMidi(msg([0x90, 2, 127]));
    expect(state['deck.1.slip']).toBe(1);
    e.handleMidi(msg([0x90, 2, 0]));
    expect(state['deck.1.slip']).toBe(0); // flipped back on release
    log.length = 0;
    e.handleMidi(msg([0x90, 3, 127])); e.handleMidi(msg([0x90, 3, 0]));
    expect(log.map((l) => l.input.value)).toEqual([1]); // no release
  });

  it('CC buttons use press edges (≥64)', () => {
    const { reg, log } = makeRegistry();
    const e = new MappingEngine(reg, profile([{ id: 'a', midi: cc(0, 20), layer: '', control: 'deck.1.cue' }]), 'dev', {});
    for (const v of [127, 127, 0, 0]) e.handleMidi(msg([0xb0, 20, v]));
    expect(log.map((l) => l.input.value)).toEqual([1, 0]);
  });

  it('absolute: 7-bit, 14-bit (pitch bend) and invert', () => {
    const { reg, state } = makeRegistry();
    const e = new MappingEngine(reg, profile([
      { id: 'a', midi: cc(0, 7), layer: '', control: 'mixer.1.fader', transform: { invert: true } },
      { id: 'b', midi: { type: 'pitchbend', channel: 0, number: -1 }, layer: '', control: 'deck.1.pitch' },
    ]), 'dev', {});
    e.handleMidi(msg([0xb0, 7, 0]));
    expect(state['mixer.1.fader']).toBe(1);
    e.handleMidi(msg([0xe0, 0x7f, 0x7f]));
    expect(state['deck.1.pitch']).toBe(1);
  });

  it('every encoder mode drives relative controls; absolute knob → deltas', () => {
    const { reg, log } = makeRegistry();
    const e = new MappingEngine(reg, profile([
      { id: 'a', midi: cc(0, 1), layer: '', control: 'app.browser.scroll', transform: { encoder: 'twos-complement' } },
      { id: 'b', midi: cc(0, 2), layer: '', control: 'app.browser.scroll', transform: { encoder: 'sign-bit', sensitivity: 2 } },
      { id: 'c', midi: cc(0, 3), layer: '', control: 'app.browser.scroll', transform: { encoder: 'offset-64', invert: true } },
      { id: 'd', midi: cc(0, 4), layer: '', control: 'app.browser.scroll', transform: { encoder: 'binary-offset' } },
      { id: 'e', midi: note(0, 10), layer: '', control: 'app.browser.scroll', transform: { encoder: 'inc-dec-notes' } },
      { id: 'f', midi: note(0, 11), layer: '', control: 'app.browser.scroll', transform: { encoder: 'inc-dec-notes', invert: true } },
      { id: 'g', midi: cc(0, 5), layer: '', control: 'app.browser.scroll' },
    ]), 'dev', {});
    e.handleMidi(msg([0xb0, 1, 127]));
    e.handleMidi(msg([0xb0, 2, 66]));
    e.handleMidi(msg([0xb0, 3, 66]));
    e.handleMidi(msg([0xb0, 4, 61]));
    e.handleMidi(msg([0x90, 10, 127])); e.handleMidi(msg([0x90, 10, 0]));
    e.handleMidi(msg([0x90, 11, 127]));
    e.handleMidi(msg([0xb0, 5, 40])); e.handleMidi(msg([0xb0, 5, 43]));
    expect(log.map((l) => l.input.value)).toEqual([-1, -4, -2, -3, 1, -1, 3]);
  });

  it('jog: ticks → revolutions, touch from a separate note, sibling jog_touch control', () => {
    const { reg, log } = makeRegistry();
    const e = new MappingEngine(reg, profile([
      { id: 'j', midi: cc(2, 0x10), layer: '', control: 'deck.1.jog', transform: { encoder: 'offset-64', ticksPerRev: 32, sensitivity: 2 }, touch: note(0, 0x3b) },
    ]), 'dev', {});
    e.handleMidi(msg([0xb2, 0x10, 0x48]));
    expect(log.at(-1)).toMatchObject({ id: 'deck.1.jog', input: { value: 0.5, touch: false } });
    e.handleMidi(msg([0x90, 0x3b, 127]));
    expect(log.at(-1)).toMatchObject({ id: 'deck.1.jog_touch', input: { value: 1 } });
    e.handleMidi(msg([0xb2, 0x10, 0x3f]));
    expect(log.at(-1)).toMatchObject({ id: 'deck.1.jog', input: { value: -1 / 16, touch: true } });
    e.handleMidi(msg([0x90, 0x3b, 0]));
    expect(log.at(-1)).toMatchObject({ id: 'deck.1.jog_touch', input: { value: 0 } });
  });

  it('shift layer shadows base; release goes to what the press engaged', () => {
    const { reg, log } = makeRegistry();
    const e = new MappingEngine(reg, profile([
      { id: 'a', midi: note(0, 1), layer: '', control: 'deck.1.cue' },
      { id: 'b', midi: note(0, 1), layer: 'shift', control: 'deck.1.restart' },
      { id: 'c', midi: note(0, 5), layer: '', control: 'deck.1.hotcue.1' },
    ], [{ layer: 'shift', source: note(0, 64), mode: 'momentary' }]), 'dev', {});
    e.handleMidi(msg([0x90, 64, 127]));
    expect(e.activeLayers()).toEqual(['shift']);
    e.handleMidi(msg([0x90, 1, 127]));
    expect(log.map((l) => l.id)).toEqual(['deck.1.restart']);
    e.handleMidi(msg([0x90, 5, 127])); // no shift entry: falls back to base
    e.handleMidi(msg([0x90, 64, 0])); // shift released before the pad
    e.handleMidi(msg([0x90, 5, 0]));
    expect(log.slice(1).map((l) => [l.id, l.input.value])).toEqual([['deck.1.hotcue.1', 1], ['deck.1.hotcue.1', 0]]);
    expect(e.activeLayers()).toEqual([]);
  });

  it('toggle modifiers + deck remapping (2-deck controller → 4 decks)', () => {
    const { reg, state } = makeRegistry();
    const e = new MappingEngine(reg, profile([
      { id: 'a', midi: note(0, 1), layer: '', control: 'deck.1.play' },
      { id: 'b', midi: cc(0, 7), layer: '', control: 'mixer.1.fader' },
    ], [{ layer: 'deck3', source: note(0, 100), mode: 'toggle', deckRemap: { 1: 3 } }]), 'dev', {});
    e.handleMidi(msg([0x90, 100, 127])); e.handleMidi(msg([0x90, 100, 0]));
    expect(e.activeLayers()).toEqual(['deck3']);
    e.handleMidi(msg([0x90, 1, 127]));
    e.handleMidi(msg([0xb0, 7, 127]));
    expect(state['deck.3.play']).toBe(1);
    expect(state['mixer.3.fader']).toBe(1);
    expect(state['deck.1.play']).toBe(0);
    e.handleMidi(msg([0x90, 100, 127])); // toggle off
    e.handleMidi(msg([0x90, 1, 0])); e.handleMidi(msg([0x90, 1, 127]));
    expect(state['deck.1.play']).toBe(1);
  });

  it('soft takeover per target', () => {
    const { reg, state } = makeRegistry();
    state['mixer.1.fader'] = 0.8;
    const e = new MappingEngine(reg, profile([{ id: 'a', midi: cc(0, 7), layer: '', control: 'mixer.1.fader', transform: { softTakeover: true } }]), 'dev', {});
    e.handleMidi(msg([0xb0, 7, 10]));
    expect(state['mixer.1.fader']).toBe(0.8);
    e.handleMidi(msg([0xb0, 7, 90]));
    expect(state['mixer.1.fader']).toBe(0.8);
    e.handleMidi(msg([0xb0, 7, 110])); // crossed 0.8
    expect(state['mixer.1.fader']).toBeCloseTo(110 / 127);
  });

  it('HID fields: buttons, absolute, jog with HID touch', () => {
    const { reg, log, state } = makeRegistry();
    const e = new MappingEngine(reg, profile([
      { id: 'a', hid: { field: 'd1.play' }, layer: '', control: 'deck.1.play' },
      { id: 'b', hid: { field: 'd1.vol' }, layer: '', control: 'mixer.1.fader' },
      { id: 'c', hid: { field: 'd1.jog' }, layer: '', control: 'deck.1.jog', transform: { ticksPerRev: 600 }, hidTouch: { field: 'd1.touch' } },
    ], [], { transport: 'hid' }), 'hid1', {});
    const kinds = { 'd1.play': 'button', 'd1.vol': 'absolute', 'd1.jog': 'jog', 'd1.touch': 'button' } as const;
    e.handleHid({ 'd1.play': 1 }, kinds); e.handleHid({ 'd1.play': 0 }, kinds);
    e.handleHid({ 'd1.vol': 0.25 }, kinds);
    e.handleHid({ 'd1.touch': 1 }, kinds);
    e.handleHid({ 'd1.jog': 60 }, kinds);
    expect(state['deck.1.play']).toBe(1);
    expect(state['mixer.1.fader']).toBe(0.25);
    expect(log.at(-1)).toMatchObject({ id: 'deck.1.jog', input: { value: 0.1, touch: true, source: 'hid' } });
  });

  it('feedback: watch → LED messages, dedupe, rate limit, init messages, layer resubscribe', () => {
    const { reg, state } = makeRegistry();
    const sched = new FakeSched();
    const sent: number[][] = [];
    const e = new MappingEngine(reg, profile([
      { id: 'a', midi: note(0, 1), layer: '', control: 'deck.1.play', feedback: { midi: note(0, 1), onValue: 127, offValue: 0, kind: 'led' } },
      { id: 'b', midi: cc(0, 7), layer: '', control: 'mixer.1.fader', feedback: { midi: cc(0, 7), onValue: 0, offValue: 0, kind: 'value' } },
    ], [{ layer: 'deck3', source: note(0, 100), mode: 'toggle', deckRemap: { 1: 3 } }], { initMessages: [[0xf0, 0x7e, 0xf7]] }), 'dev', { sendMidi: (b) => sent.push(b) }, { sched, feedback: { minIntervalMs: 10, maxPerFlush: 1 } });
    e.start();
    expect(sent).toEqual([[0xf0, 0x7e, 0xf7]]);
    sched.advance(0);
    sched.advance(10);
    expect(sent.slice(1)).toEqual([[0x90, 1, 0], [0xb0, 7, 0]]); // one per 10 ms
    sent.length = 0;
    // dedupe: notify without change sends nothing
    reg.notify('deck.1.play');
    sched.advance(50);
    expect(sent).toEqual([]);
    e.handleMidi(msg([0x90, 1, 127]));
    sched.advance(20);
    expect(sent).toEqual([[0x90, 1, 127]]);
    // rate limiting: many fader changes in a burst → only the latest is sent
    sent.length = 0;
    for (let v = 1; v <= 20; v++) { state['mixer.1.fader'] = v / 127; reg.notify('mixer.1.fader'); }
    sched.advance(30);
    expect(sent).toEqual([[0xb0, 7, 20]]);
    // switching to deck 3 resubscribes: LED shows deck 3 state (off)
    sent.length = 0;
    e.handleMidi(msg([0x90, 100, 127]));
    sched.advance(30);
    expect(sent).toContainEqual([0x90, 1, 0]);
    e.dispose();
  });
});

describe('conflict detection', () => {
  it('finds same-source, cc14 overlap, modifier and LED conflicts', () => {
    const p = profile([
      { id: 'a', midi: note(0, 1), layer: '', control: 'deck.1.play' },
      { id: 'b', midi: note(-1, 1), layer: '', control: 'deck.1.cue' },
      { id: 'c', midi: note(0, 1), layer: 'shift', control: 'deck.1.restart' },
      { id: 'd', midi: { type: 'cc14', channel: 0, number: 1, lsbNumber: 33 }, layer: '', control: 'mixer.1.fader' },
      { id: 'e', midi: cc(0, 33), layer: '', control: 'mixer.2.fader' },
      { id: 'f', midi: note(0, 64), layer: '', control: 'deck.1.sync' },
      { id: 'g', midi: note(0, 9), layer: 'nolayer', control: 'deck.1.sync' },
    ], [{ layer: 'shift', source: note(0, 64), mode: 'momentary' }]);
    const c = findConflicts(p);
    const ids = c.map((x) => x.entryIds.join('+'));
    expect(ids).toContain('a+b');
    expect(ids).toContain('d+e');
    expect(ids).toContain('f');
    expect(ids).toContain('g');
    expect(ids).not.toContain('a+c'); // different layers are fine
  });
});
