/**
 * WebHID transport: permission flow (requestDevice needs a user gesture),
 * previously granted devices, connect/disconnect, input reports, output
 * reports padded to the size declared in the report descriptor.
 */
import type { HidReport } from '../../core/types';

export interface HidDeviceRecord {
  id: string;
  device: HIDDevice;
  name: string;
  vendorId: number;
  productId: number;
  connected: boolean;
}

export interface WebHidCallbacks {
  onReport(r: HidReport): void;
  onDevicesChanged(devs: HidDeviceRecord[]): void;
}

/** Output report byte length from the descriptor (sum of item sizes), if declared. */
export function outputReportLength(dev: Pick<HIDDevice, 'collections'>, reportId: number): number | null {
  const walk = (cols: readonly HIDCollectionInfo[] | undefined): number | null => {
    for (const c of cols ?? []) {
      for (const r of c.outputReports ?? []) {
        if ((r.reportId ?? 0) !== reportId) continue;
        let bits = 0;
        for (const it of r.items ?? []) bits += (it.reportSize ?? 0) * (it.reportCount ?? 0);
        return Math.ceil(bits / 8);
      }
      const sub = walk(c.children);
      if (sub !== null) return sub;
    }
    return null;
  };
  return walk(dev.collections);
}

export class WebHidTransport {
  private recs = new Map<string, HidDeviceRecord>();
  private ids = new WeakMap<HIDDevice, string>();
  private seq = 0;
  private onConnect = (e: HIDConnectionEvent) => { void this.attach(e.device); };
  private onDisconnect = (e: HIDConnectionEvent) => {
    const id = this.ids.get(e.device);
    const r = id ? this.recs.get(id) : undefined;
    if (r) { r.connected = false; this.changed(); }
  };

  constructor(private hid: HID, private cb: WebHidCallbacks) {
    hid.addEventListener('connect', this.onConnect);
    hid.addEventListener('disconnect', this.onDisconnect);
  }

  /** Re-open devices the user granted in an earlier session. */
  async restoreGranted(): Promise<void> {
    for (const d of await this.hid.getDevices()) await this.attach(d);
  }

  /** Must be called from a user gesture. `filters: []` lets the user pick any HID device. */
  async request(filters: HIDDeviceFilter[]): Promise<HidDeviceRecord | null> {
    const picked = await this.hid.requestDevice({ filters });
    if (!picked.length) return null;
    let rec: HidDeviceRecord | null = null;
    for (const d of picked) rec = (await this.attach(d)) ?? rec;
    return rec;
  }

  private keyFor(d: HIDDevice): string {
    let id = this.ids.get(d);
    if (!id) {
      // match a previously known (disconnected) record for the same model to keep its id
      const old = [...this.recs.values()].find((r) => !r.connected && r.vendorId === d.vendorId && r.productId === d.productId && r.name === d.productName);
      id = old?.id ?? `hid:${d.vendorId.toString(16)}:${d.productId.toString(16)}:${++this.seq}`;
      this.ids.set(d, id);
    }
    return id;
  }

  private async attach(d: HIDDevice): Promise<HidDeviceRecord | null> {
    const id = this.keyFor(d);
    try { if (!d.opened) await d.open(); } catch (e) { console.warn('[controllers] HID open failed (device busy in another app?)', e); return null; }
    const rec: HidDeviceRecord = { id, device: d, name: d.productName || `HID ${d.vendorId.toString(16)}:${d.productId.toString(16)}`, vendorId: d.vendorId, productId: d.productId, connected: true };
    d.oninputreport = (ev: HIDInputReportEvent) => {
      const dv = ev.data;
      this.cb.onReport({ deviceId: id, deviceName: rec.name, time: ev.timeStamp, reportId: ev.reportId, data: new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice() });
    };
    this.recs.set(id, rec);
    this.changed();
    return rec;
  }

  devices(): HidDeviceRecord[] { return [...this.recs.values()]; }
  get(id: string): HidDeviceRecord | undefined { return this.recs.get(id); }

  async send(id: string, reportId: number, data: Uint8Array): Promise<boolean> {
    const r = this.recs.get(id);
    if (!r?.connected || !r.device.opened) return false;
    const len = outputReportLength(r.device, reportId);
    let buf = data;
    if (len !== null && len > data.length) { buf = new Uint8Array(len); buf.set(data); }
    try { await r.device.sendReport(reportId, buf as Uint8Array<ArrayBuffer>); return true; } catch (e) { console.warn('[controllers] HID sendReport failed', e); return false; }
  }

  private changed() { this.cb.onDevicesChanged(this.devices()); }

  dispose(): void {
    this.hid.removeEventListener('connect', this.onConnect);
    this.hid.removeEventListener('disconnect', this.onDisconnect);
    for (const r of this.recs.values()) { r.device.oninputreport = null; if (r.device.opened) void r.device.close().catch(() => undefined); }
    this.recs.clear();
  }
}
