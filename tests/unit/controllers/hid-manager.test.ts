import { describe, expect, it } from 'vitest';
import type { LearnCapture } from '../../../src/core/types';
import { createControllerManager } from '../../../src/controllers';
import { FakeSched, makeRegistry, memStorage } from './helpers';

class FakeHidDevice {
  opened = false;
  oninputreport: ((e: { reportId: number; data: DataView; timeStamp: number }) => void) | null = null;
  sent: { reportId: number; data: number[] }[] = [];
  collections = [{ usagePage: 0xff01, usage: 1, outputReports: [{ reportId: 0x80, items: [{ reportSize: 8, reportCount: 80 }] }], children: [] }];
  constructor(public vendorId: number, public productId: number, public productName: string) {}
  async open() { this.opened = true; }
  async close() { this.opened = false; }
  async sendReport(reportId: number, data: Uint8Array) { this.sent.push({ reportId, data: [...data] }); }
  fire(reportId: number, bytes: number[], t = 0) { const u = Uint8Array.from(bytes); this.oninputreport?.({ reportId, data: new DataView(u.buffer), timeStamp: t }); }
}
function fakeHid(granted: FakeHidDevice[], pickable: FakeHidDevice[] = []) {
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  return {
    getDevices: async () => granted,
    requestDevice: async (_o: unknown) => pickable,
    addEventListener: (t: string, cb: (e: unknown) => void) => { (listeners[t] ??= []).push(cb); },
    removeEventListener: () => undefined,
    emit: (t: string, device: FakeHidDevice) => { for (const cb of listeners[t] ?? []) cb({ device }); },
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('ControllerManager (simulated WebHID)', () => {
  it('S2 MK3 (documented layout): reports → fields → controls, LED output padded to descriptor size', async () => {
    const dev = new FakeHidDevice(0x17cc, 0x1710, 'Traktor Kontrol S2 MK3');
    const hid = fakeHid([dev]);
    const R = makeRegistry();
    const sched = new FakeSched();
    const mgr = createControllerManager({ registry: R.reg, storage: memStorage(), navigator: { hid: hid as unknown as HID }, sched });
    const res = await mgr.init();
    expect(res.hid).toBe(true);
    const d = mgr.listDevices()[0];
    expect(d).toMatchObject({ transport: 'hid', vendorId: 0x17cc, profileId: 'builtin.ni-traktor-s2-mk3' });
    expect(mgr.getDeviceDetails(d.id)!.hidDriver).toBe('ni-traktor-s2-mk3');
    const r1 = new Array(20).fill(0);
    dev.fire(1, r1);
    r1[1] = 0x08; dev.fire(1, r1); // deck1 play (Mixxx offset 0x02 mask 0x08)
    r1[1] = 0; dev.fire(1, r1);
    expect(R.state['deck.1.play']).toBe(1);
    const r2 = new Array(38).fill(0);
    r2[2] = 0xff; r2[3] = 0x0f; // deck1 volume = 4095
    R.state['mixer.1.fader'] = 1; // soft takeover: already at the hardware position
    dev.fire(2, r2);
    expect(R.state['mixer.1.fader']).toBe(1);
    sched.advance(50);
    await flush();
    const led = dev.sent.filter((s) => s.reportId === 0x80).at(-1)!;
    expect(led.data).toHaveLength(80);
    expect(led.data[11]).toBe(0x7e); // deck1 play LED on
    mgr.dispose();
  });

  it('unknown device: generic driver, learn field by field, disconnect', async () => {
    const dev = new FakeHidDevice(0x1234, 0x5678, 'Mystery Box');
    const hid = fakeHid([], [dev]);
    const R = makeRegistry();
    const mgr = createControllerManager({ registry: R.reg, storage: memStorage(), navigator: { hid: hid as unknown as HID }, sched: new FakeSched() });
    await mgr.init();
    const info = await mgr.requestHidDevice();
    expect(info).toMatchObject({ name: 'Mystery Box', profileId: null });
    mgr.bindProfile(info!.id, 'builtin.generic-hid');
    expect(mgr.getDeviceDetails(info!.id)!.hidDriver).toBe('generic-hid');
    const caps: LearnCapture[] = [];
    const stop = mgr.startLearn((c) => caps.push(c));
    dev.fire(0, [0, 0]); dev.fire(0, [0, 4]); dev.fire(0, [0, 0]);
    stop();
    expect(caps.at(-1)!.hidField).toMatchObject({ field: 'r0.b1.2' });
    expect(caps.at(-1)!.suggestion.hid).toEqual({ field: 'r0.b1.2' });
    hid.emit('disconnect', dev);
    expect(mgr.listDevices()[0].connected).toBe(false);
  });
});
