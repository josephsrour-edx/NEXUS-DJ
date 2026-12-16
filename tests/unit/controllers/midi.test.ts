import { describe, expect, it } from 'vitest';
import type { MidiMessage } from '../../../src/core/types';
import { MidiStreamParser, describeMidi } from '../../../src/controllers/midi/parser';
import { Cc14Pairer } from '../../../src/controllers/midi/cc14';
import { encodeMidi, isValidMidiBytes } from '../../../src/controllers/midi/encode';
import { MidiClockOut } from '../../../src/controllers/midi/clock';
import { groupPorts, baseName } from '../../../src/controllers/midi/webmidi';
import { FakeSched, msg } from './helpers';

describe('classifyMidi', () => {
  it('parses channel voice messages', () => {
    expect(msg([0x91, 60, 100])).toMatchObject({ type: 'noteon', channel: 1, number: 60, value: 100 });
    expect(msg([0x91, 60, 0])).toMatchObject({ type: 'noteoff', channel: 1, number: 60, value: 0 });
    expect(msg([0x85, 61, 64])).toMatchObject({ type: 'noteoff', channel: 5, number: 61, value: 64 });
    expect(msg([0xb2, 7, 99])).toMatchObject({ type: 'cc', channel: 2, number: 7, value: 99 });
    expect(msg([0xcf, 12])).toMatchObject({ type: 'program', channel: 15, number: 12 });
    expect(msg([0xd3, 77])).toMatchObject({ type: 'aftertouch', channel: 3, value: 77 });
    expect(msg([0xa0, 60, 33])).toMatchObject({ type: 'polyaftertouch', number: 60, value: 33 });
  });
  it('pitch bend is 14-bit LSB first', () => {
    expect(msg([0xe0, 0x00, 0x40])).toMatchObject({ type: 'pitchbend', value: 8192, hiRes: true });
    expect(msg([0xe0, 0x7f, 0x7f]).value).toBe(16383);
    expect(msg([0xe0, 0x01, 0x00]).value).toBe(1);
  });
  it('system messages', () => {
    expect(msg([0xf8]).type).toBe('clock');
    expect(msg([0xfa]).type).toBe('start');
    expect(msg([0xfb]).type).toBe('continue');
    expect(msg([0xfc]).type).toBe('stop');
    expect(msg([0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7])).toMatchObject({ type: 'sysex', channel: -1, value: 6 });
    expect(msg([0xfe]).type).toBe('other');
    expect(msg([]).type).toBe('other');
    expect(msg([0x40, 1]).type).toBe('other');
    expect(describeMidi(msg([0x90, 1, 2]))).toContain('noteon ch1 #1');
  });
});

describe('MidiStreamParser', () => {
  const run = (bytes: number[]) => {
    const out: MidiMessage[] = [];
    const p = new MidiStreamParser({ deviceId: 'd', deviceName: 'n' }, (m) => out.push(m));
    p.push(bytes, 0);
    return out;
  };
  it('handles running status', () => {
    const out = run([0x90, 60, 100, 62, 90, 60, 0]);
    expect(out.map((m) => [m.type, m.number, m.value])).toEqual([['noteon', 60, 100], ['noteon', 62, 90], ['noteoff', 60, 0]]);
    expect([...out[1].data]).toEqual([0x90, 62, 90]);
  });
  it('running status for 1-data-byte messages', () => {
    const out = run([0xc0, 1, 2, 3]);
    expect(out.map((m) => m.number)).toEqual([1, 2, 3]);
  });
  it('real-time bytes interleave without breaking running status or sysex', () => {
    const out = run([0xb0, 7, 0xf8, 100, 8, 0xfa, 50, 0xf0, 1, 0xf8, 2, 0xf7]);
    expect(out.map((m) => m.type)).toEqual(['clock', 'cc', 'start', 'cc', 'clock', 'sysex']);
    expect(out[1]).toMatchObject({ number: 7, value: 100 });
    expect(out[3]).toMatchObject({ number: 8, value: 50 });
    expect([...out[5].data]).toEqual([0xf0, 1, 2, 0xf7]);
  });
  it('system common clears running status; stray data dropped', () => {
    const out = run([0x90, 60, 1, 0xf3, 5, 61, 1, 0xf6]);
    expect(out.map((m) => m.type)).toEqual(['noteon', 'other', 'other']);
  });
  it('chunked input', () => {
    const out: MidiMessage[] = [];
    const p = new MidiStreamParser({ deviceId: 'd', deviceName: 'n' }, (m) => out.push(m));
    p.push([0xe0], 0); p.push([0x00], 1); p.push([0x40, 0x7f], 2); p.push([0x7f], 3);
    expect(out.map((m) => m.value)).toEqual([8192, 16383]);
  });
  it('unterminated sysex is flushed by the next status byte', () => {
    const out = run([0xf0, 1, 2, 0x90, 1, 1]);
    expect(out.map((m) => m.type)).toEqual(['sysex', 'noteon']);
  });
});

describe('Cc14Pairer', () => {
  const setup = () => {
    const sched = new FakeSched();
    const out: MidiMessage[] = [];
    const p = new Cc14Pairer((m) => out.push(m), 8, sched);
    p.addPair(0, 1); // CC1 + CC33
    return { sched, out, p };
  };
  it('combines MSB then LSB immediately', () => {
    const { out, p } = setup();
    p.push(msg([0xb0, 1, 0x40]));
    expect(out).toHaveLength(0);
    p.push(msg([0xb0, 33, 0x01]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ number: 1, value: (0x40 << 7) | 1, hiRes: true });
  });
  it('flushes a lone MSB after the timeout with the last LSB', () => {
    const { out, p, sched } = setup();
    p.push(msg([0xb0, 1, 10])); p.push(msg([0xb0, 33, 5]));
    p.push(msg([0xb0, 1, 11]));
    expect(out).toHaveLength(1);
    sched.advance(9);
    expect(out[1].value).toBe((11 << 7) | 5);
  });
  it('learns LSB-first order and then emits on the MSB', () => {
    const { out, p, sched } = setup();
    p.push(msg([0xb0, 33, 3])); p.push(msg([0xb0, 1, 2]));
    expect(out.at(-1)!.value).toBe((2 << 7) | 3);
    // now LSB leads; LSB alone waits for MSB
    p.push(msg([0xb0, 33, 4]));
    expect(out).toHaveLength(1);
    p.push(msg([0xb0, 1, 2]));
    expect(out.at(-1)!.value).toBe((2 << 7) | 4);
    // MSB alone (trailing half) flushes immediately
    p.push(msg([0xb0, 1, 9]));
    expect(out.at(-1)!.value).toBe((9 << 7) | 4);
    sched.advance(20);
    expect(out).toHaveLength(3);
  });
  it('passes through unrelated messages and other channels', () => {
    const { out, p } = setup();
    p.push(msg([0xb1, 1, 5])); p.push(msg([0x90, 1, 5])); p.push(msg([0xb0, 2, 5]));
    expect(out.map((m) => m.hiRes ?? false)).toEqual([false, false, false]);
  });
});

describe('encodeMidi / validation', () => {
  it('encodes all match types', () => {
    expect(encodeMidi({ type: 'note', channel: 2, number: 60 }, 127)).toEqual([[0x92, 60, 127]]);
    expect(encodeMidi({ type: 'cc', channel: -1, number: 7 }, 200)).toEqual([[0xb0, 7, 127]]);
    expect(encodeMidi({ type: 'cc14', channel: 0, number: 1 }, 8193)).toEqual([[0xb0, 1, 64], [0xb0, 33, 1]]);
    expect(encodeMidi({ type: 'pitchbend', channel: 1, number: -1 }, 8192)).toEqual([[0xe1, 0, 64]]);
    expect(encodeMidi({ type: 'program', channel: 0, number: 0 }, 5)).toEqual([[0xc0, 5]]);
  });
  it('validates raw bytes', () => {
    expect(isValidMidiBytes([0x90, 1, 2, 0x80, 1, 0])).toBe(true);
    expect(isValidMidiBytes([0xf0, 1, 2, 0xf7, 0xf8])).toBe(true);
    expect(isValidMidiBytes([0x90, 1])).toBe(false);
    expect(isValidMidiBytes([0x90, 1, 2, 3, 4])).toBe(false); // running status not allowed by Web MIDI send
    expect(isValidMidiBytes([0xf0, 1, 2])).toBe(false);
    expect(isValidMidiBytes([1, 2])).toBe(false);
  });
});

describe('port grouping', () => {
  it('pairs In/Out ports and keeps duplicates distinct', () => {
    expect(baseName('Casio MIDI In')).toBe('Casio MIDI');
    const g = groupPorts(
      [{ id: 'i1', name: 'Casio MIDI In', manufacturer: 'Casio', state: 'connected' }, { id: 'i2', name: 'DDJ', manufacturer: 'P', state: 'connected' }, { id: 'i3', name: 'DDJ', manufacturer: 'P', state: 'connected' }],
      [{ id: 'o1', name: 'Casio MIDI Out', manufacturer: 'Casio', state: 'connected' }, { id: 'o2', name: 'DDJ', manufacturer: 'P', state: 'connected' }],
    );
    expect(g).toHaveLength(3);
    expect(g[0]).toMatchObject({ name: 'Casio MIDI', inputId: 'i1', outputId: 'o1' });
    expect(g[1].id).not.toBe(g[2].id);
    expect(g[1].outputId).toBe('o2');
  });
});

describe('MidiClockOut', () => {
  it('sends START on the next beat and 24 ticks per beat with timestamps', () => {
    const sched = new FakeSched();
    const sent: { b: number[]; t: number }[] = [];
    const bpm = 120; // 500 ms/beat, 20.833 ms/tick; master is at phase 0.5 at t=0
    const phaseAt = (t: number) => (((t + 250) / 500) % 1 + 1) % 1;
    const clk = new MidiClockOut({ send: (b, t) => sent.push({ b, t }), getClock: () => ({ bpm, beatPhase: phaseAt(sched.now()) }), sched, lookaheadMs: 100, intervalMs: 25 });
    clk.wake();
    expect(sent[0]).toEqual({ b: [0xfa], t: 250 });
    expect(sent.filter((s) => s.b[0] === 0xf8)).toHaveLength(0); // first tick at 250 > horizon 100
    // simulate 1 s of real time with the master advancing
    clk.start();
    sched.advance(1000);
    const ticks = sent.filter((s) => s.b[0] === 0xf8).map((s) => s.t);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i] - ticks[i - 1]).toBeCloseTo(500 / 24, 0);
    expect(ticks[0]).toBeCloseTo(250, 3);
    // ticks scheduled up to now+lookahead: 1000 + 100 - 250 = 850 ms → ~41 ticks
    expect(ticks.length).toBeGreaterThanOrEqual(40);
    expect(ticks.length).toBeLessThanOrEqual(43);
    clk.stop();
    expect(sent.at(-1)!.b).toEqual([0xfc]);
  });
  it('sends STOP when the master clock disappears', () => {
    const sched = new FakeSched();
    const sent: number[] = [];
    let on = true;
    const clk = new MidiClockOut({ send: (b) => sent.push(b[0]), getClock: () => (on ? { bpm: 128, beatPhase: 0 } : null), sched });
    clk.wake();
    on = false;
    clk.wake();
    expect(sent[0]).toBe(0xfa);
    expect(sent.at(-1)).toBe(0xfc);
  });
});
