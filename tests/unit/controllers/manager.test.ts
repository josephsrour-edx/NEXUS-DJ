import { describe, expect, it } from 'vitest';
import type { LearnCapture, MidiMessage } from '../../../src/core/types';
import { createControllerManager } from '../../../src/controllers';
import { FakeSched, makeRegistry, memStorage } from './helpers';

// ───────── simulated Web MIDI ─────────
class FakePort {
  state: 'connected' | 'disconnected' = 'connected';
  onmidimessage: ((e: { data: Uint8Array; timeStamp: number }) => void) | null = null;
  sent: { data: number[]; ts?: number }[] = [];
  constructor(public id: string, public name: string, public manufacturer: string) {}
  send(data: number[], ts?: number) { this.sent.push({ data: [...data], ts }); }
  fire(bytes: number[], t = 0) { this.onmidimessage?.({ data: Uint8Array.from(bytes), timeStamp: t }); }
}
class FakeAccess {
  inputs = new Map<string, FakePort>();
  outputs = new Map<string, FakePort>();
  onstatechange: ((e: unknown) => void) | null = null;
  constructor(public sysexEnabled: boolean) {}
  plug(i: FakePort, o?: FakePort) {
    i.state = 'connected'; this.inputs.set(i.id, i);
    if (o) { o.state = 'connected'; this.outputs.set(o.id, o); }
    this.onstatechange?.({ port: i });
  }
  unplug(i: FakePort, o?: FakePort) {
    i.state = 'disconnected'; if (o) o.state = 'disconnected';
    this.onstatechange?.({ port: i });
  }
}
function setup(opts: { denySysex?: boolean } = {}) {
  const access = new FakeAccess(!opts.denySysex);
  const calls: unknown[] = [];
  const nav = {
    requestMIDIAccess: async (o?: MIDIOptions) => { calls.push(o); if (o?.sysex && opts.denySysex) throw new Error('denied'); return access as unknown as MIDIAccess; },
  };
  const R = makeRegistry();
  const sched = new FakeSched();
  const storage = memStorage();
  const mgr = createControllerManager({ registry: R.reg, storage, navigator: nav, sched });
  return { access, nav, calls, R, sched, storage, mgr };
}
const casio = () => [new FakePort('in1', 'Casio MIDI In', 'Casio'), new FakePort('out1', 'Casio MIDI Out', 'Casio')] as const;

describe('ControllerManager (simulated Web MIDI)', () => {
  it('init requests sysex and falls back without it', async () => {
    const a = setup();
    expect(await a.mgr.init()).toEqual({ midi: true, hid: false, sysex: true });
    const b = setup({ denySysex: true });
    expect(await b.mgr.init()).toEqual({ midi: true, hid: false, sysex: false });
    expect(b.calls).toEqual([{ sysex: true }, { sysex: false }]);
    expect(b.mgr.status.hidError).toMatch(/WebHID/);
  });

  it('recognises a device, dispatches mapped input, sends LED feedback, emits diagnostics', async () => {
    const { access, R, sched, mgr } = setup();
    const [i, o] = casio();
    access.inputs.set(i.id, i); access.outputs.set(o.id, o);
    const changes: number[] = [];
    mgr.onDevicesChanged((d) => changes.push(d.length));
    await mgr.init();
    const devs = mgr.listDevices();
    expect(devs).toHaveLength(1);
    expect(devs[0]).toMatchObject({ name: 'Casio MIDI', direction: 'both', connected: true, profileId: 'builtin.casio-xw-dj1' });
    const seen: MidiMessage[] = [];
    mgr.onMessage((m) => seen.push(m as MidiMessage));
    i.fire([0x90, 0x2a, 0x7f], 1); i.fire([0x90, 0x2a, 0x00], 2); // PLAY deck A
    expect(R.state['deck.1.play']).toBe(1);
    expect(seen.map((m) => m.type)).toEqual(['noteon', 'noteoff']);
    sched.advance(50);
    expect(o.sent.map((s) => s.data)).toContainEqual([0x90, 0x2a, 0x7f]); // play LED on
    i.fire([0x91, 0x3b, 0x7f]); i.fire([0xb2, 0x11, 0x42]); // touch + jog deck B
    expect(R.log.at(-1)).toMatchObject({ id: 'deck.2.jog', input: { touch: true, value: 2 / 128, deviceId: devs[0].id } });
    expect(mgr.getDeviceDetails(devs[0].id)).toMatchObject({ profileName: 'Casio TRACKFORMER XW-DJ1', support: 'documented-protocol' });
    expect(changes.length).toBeGreaterThan(0);
  });

  it('hot-plug: disconnect unbinds, reconnect rebinds automatically and re-sends feedback', async () => {
    const { access, R, sched, mgr } = setup();
    const [i, o] = casio();
    await mgr.init();
    expect(mgr.listDevices()).toHaveLength(0);
    access.plug(i, o);
    expect(mgr.listDevices()[0].connected).toBe(true);
    sched.advance(50);
    access.unplug(i, o);
    expect(mgr.listDevices()[0]).toMatchObject({ connected: false, profileId: null });
    i.fire([0x90, 0x2a, 0x7f]);
    expect(R.state['deck.1.play']).toBe(0);
    o.sent.length = 0;
    access.plug(i, o);
    expect(mgr.listDevices()[0]).toMatchObject({ connected: true, profileId: 'builtin.casio-xw-dj1' });
    sched.advance(50);
    expect(o.sent.length).toBeGreaterThan(0); // LEDs refreshed after reconnect
    i.fire([0x90, 0x2a, 0x7f]);
    expect(R.state['deck.1.play']).toBe(1);
  });

  it('multiple devices at once, explicit binding persisted across sessions', async () => {
    const { access, R, mgr, storage, sched } = setup();
    const [i, o] = casio();
    const j = new FakePort('in2', 'Some Pad', 'X');
    access.inputs.set(i.id, i); access.outputs.set(o.id, o); access.inputs.set(j.id, j);
    await mgr.init();
    const pad = mgr.listDevices().find((d) => d.name === 'Some Pad')!;
    expect(pad.profileId).toBeNull();
    const mine = await mgr.duplicateProfile('builtin.generic-midi', 'Pad');
    await mgr.saveProfile({ ...mine, mappings: [{ id: 'x', midi: { type: 'cc', channel: 0, number: 7 }, layer: '', control: 'mixer.2.fader' }] });
    mgr.bindProfile(pad.id, mine.id);
    j.fire([0xb0, 7, 127]);
    i.fire([0x90, 0x2a, 0x7f]);
    expect(R.state['mixer.2.fader']).toBe(1);
    expect(R.state['deck.1.play']).toBe(1);
    await Promise.resolve();
    // new session with the same storage
    const access2 = new FakeAccess(true);
    access2.inputs.set(j.id, j);
    const mgr2 = createControllerManager({ registry: R.reg, storage, navigator: { requestMIDIAccess: async () => access2 as unknown as MIDIAccess }, sched });
    await mgr2.init();
    expect(mgr2.listDevices()[0].profileId).toBe(mine.id);
  });

  it('14-bit CC pairs declared in the bound profile are combined', async () => {
    const { access, R, mgr } = setup();
    const j = new FakePort('in2', 'Hi-Res', 'X');
    access.inputs.set(j.id, j);
    await mgr.init();
    const p = await mgr.duplicateProfile('builtin.generic-midi', 'HR');
    await mgr.saveProfile({ ...p, mappings: [{ id: 'x', midi: { type: 'cc14', channel: 0, number: 1, lsbNumber: 33 }, layer: '', control: 'mixer.1.fader' }] });
    mgr.bindProfile(mgr.listDevices()[0].id, p.id);
    j.fire([0xb0, 1, 64]); j.fire([0xb0, 33, 0]);
    expect(R.state['mixer.1.fader']).toBeCloseTo(8192 / 16383, 4);
  });

  it('learn suppresses dispatch and emits captures; sendMidi validates; clock out uses timestamps', async () => {
    const { access, R, mgr, sched } = setup();
    const [i, o] = casio();
    access.inputs.set(i.id, i); access.outputs.set(o.id, o);
    await mgr.init();
    const caps: LearnCapture[] = [];
    const stop = mgr.startLearn((c) => caps.push(c));
    i.fire([0x90, 0x2a, 0x7f]);
    expect(R.state['deck.1.play']).toBe(0);
    expect(caps[0].suggestion.midi).toEqual({ type: 'note', channel: 0, number: 0x2a });
    stop();
    i.fire([0x90, 0x2a, 0x7f]);
    expect(R.state['deck.1.play']).toBe(1);

    const id = mgr.listDevices()[0].id;
    expect(() => mgr.sendMidi(id, [0x90, 1])).toThrow(/invalid/);
    o.sent.length = 0;
    mgr.sendMidi(id, [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]);
    expect(o.sent[0].data[0]).toBe(0xf0);

    sched.advance(50); // let pending LED feedback flush
    o.sent.length = 0;
    mgr.setClockSource(() => ({ bpm: 120, beatPhase: 0 }));
    mgr.setClockOut(id);
    sched.advance(100);
    expect(o.sent[0].data).toEqual([0xfa]);
    expect(o.sent.filter((s) => s.data[0] === 0xf8).length).toBeGreaterThan(5);
    expect(o.sent.every((s) => typeof s.ts === 'number')).toBe(true);
    mgr.setClockOut(null);
    expect(o.sent.at(-1)!.data).toEqual([0xfc]);
    mgr.dispose();
  });

  it('jog calibration counts ticks from a live source', async () => {
    const { access, mgr } = setup();
    const [i, o] = casio();
    access.inputs.set(i.id, i); access.outputs.set(o.id, o);
    await mgr.init();
    const cal = mgr.calibrateJog({ deviceId: mgr.listDevices()[0].id, midi: { type: 'cc', channel: 2, number: 0x10 }, encoder: 'offset-64' });
    for (let k = 0; k < 150; k++) i.fire([0xb2, 0x10, 0x42]);
    expect(cal.finish(2)).toBe(150);
  });
});
