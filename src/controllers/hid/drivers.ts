/**
 * HID drivers: a registry, the generic raw-report driver (so ANY HID device
 * can be learned field by field) and a data-driven "layout" driver for
 * devices whose report layout is documented (layouts are JSON, not code).
 */
import type { HidReport, IHidDriver } from '../../core/types';
import { wrapDelta } from '../mapping/transform';

export type HidFieldKind = 'button' | 'absolute' | 'relative' | 'jog';
export type HidDriverFactory = () => IHidDriver;

export interface HidDeviceLike { vendorId: number; productId: number; productName?: string; collections?: { usagePage?: number; usage?: number }[] }

/** Registry of driver factories (each device gets its own driver instance: drivers keep per-device state). */
export class HidDriverRegistry {
  private factories = new Map<string, { factory: HidDriverFactory; proto: IHidDriver }>();

  register(d: IHidDriver | HidDriverFactory): () => void {
    const factory: HidDriverFactory = typeof d === 'function' ? d : () => d;
    const proto = factory();
    this.factories.set(proto.id, { factory, proto });
    return () => { this.factories.delete(proto.id); };
  }
  has(id: string): boolean { return this.factories.has(id); }
  create(id: string): IHidDriver | undefined { return this.factories.get(id)?.factory(); }
  list(): { id: string; name: string; filters: HIDDeviceFilter[] }[] {
    return [...this.factories.values()].map(({ proto }) => ({ id: proto.id, name: proto.name, filters: proto.filters }));
  }
  /** First non-generic driver whose filters match the device. */
  findFor(dev: HidDeviceLike): string | null {
    for (const { proto } of this.factories.values()) {
      if (proto.filters.length && proto.filters.some((f) => filterMatches(f, dev))) return proto.id;
    }
    return null;
  }
}

export function filterMatches(f: HIDDeviceFilter, dev: HidDeviceLike): boolean {
  if (f.vendorId !== undefined && f.vendorId !== dev.vendorId) return false;
  if (f.productId !== undefined && f.productId !== dev.productId) return false;
  if (f.usagePage !== undefined || f.usage !== undefined) {
    const cols = dev.collections ?? [];
    if (cols.length && !cols.some((c) => (f.usagePage === undefined || c.usagePage === f.usagePage) && (f.usage === undefined || c.usage === f.usage))) return false;
  }
  return true;
}

// ───────────────────────── Generic driver ─────────────────────────
export const GENERIC_HID_DRIVER_ID = 'generic-hid';

/**
 * Exposes every byte of every input report as:
 *   r<id>.b<n>      absolute 0..1 (byte / 255)
 *   r<id>.c<n>      relative: signed delta of the byte as an 8-bit wrapping counter
 *   r<id>.b<n>.<k>  button: bit k of byte n
 * The first report of each id establishes the baseline (no fields emitted).
 */
export class GenericHidDriver implements IHidDriver {
  readonly id = GENERIC_HID_DRIVER_ID;
  readonly name = 'Generic HID (raw bytes / bits)';
  readonly filters: HIDDeviceFilter[] = [];
  private last = new Map<number, Uint8Array>();
  private known = new Map<string, HidFieldKind>();

  parse(report: HidReport, _prev: Record<string, number>): Record<string, number> {
    const out: Record<string, number> = {};
    const prev = this.last.get(report.reportId);
    const data = report.data;
    this.last.set(report.reportId, data.slice());
    const r = `r${report.reportId}`;
    for (let i = 0; i < data.length; i++) {
      this.known.set(`${r}.b${i}`, 'absolute');
      this.known.set(`${r}.c${i}`, 'relative');
      for (let k = 0; k < 8; k++) this.known.set(`${r}.b${i}.${k}`, 'button');
      if (!prev) continue;
      const a = prev[i] ?? 0;
      const b = data[i];
      if (a === b) continue;
      out[`${r}.b${i}`] = b / 255;
      out[`${r}.c${i}`] = wrapDelta(a, b, 8);
      const diff = a ^ b;
      for (let k = 0; k < 8; k++) if (diff & (1 << k)) out[`${r}.b${i}.${k}`] = (b >> k) & 1;
    }
    return out;
  }

  fields(): { name: string; kind: HidFieldKind }[] {
    return [...this.known].map(([name, kind]) => ({ name, kind }));
  }
}

/**
 * Learn helper for the generic driver: watches byte histories and decides
 * whether the moved control is a button (one bit toggling), an absolute
 * control (many values, no wrap) or a counter (wraps / high rate → jog).
 */
export class GenericHidLearner {
  private hist = new Map<string, { values: number[]; times: number[]; wrapped: boolean }>();
  constructor(private jogRate = 40) {}

  /** Returns the best field for the changes of one report (null if nothing changed). */
  push(changed: Record<string, number>, time: number): { field: string; kind: HidFieldKind; value: number } | null {
    let best: { field: string; kind: HidFieldKind; value: number; score: number } | null = null;
    for (const [name, v] of Object.entries(changed)) {
      const m = /^r(\d+)\.b(\d+)$/.exec(name);
      if (!m) continue;
      const raw = Math.round(v * 255);
      let h = this.hist.get(name);
      if (!h) this.hist.set(name, (h = { values: [], times: [], wrapped: false }));
      const prev = h.values[h.values.length - 1];
      if (prev !== undefined && Math.abs(raw - prev) > 128 && Math.abs(wrapDelta(prev, raw, 8)) < 32) h.wrapped = true;
      h.values.push(raw); h.times.push(time);
      if (h.values.length > 64) { h.values.shift(); h.times.shift(); }
      const distinct = [...new Set(h.values)];
      const bitFields = Object.keys(changed).filter((k) => k.startsWith(`${name}.`));
      let cand: { field: string; kind: HidFieldKind; value: number; score: number };
      const x = distinct.length === 2 ? distinct[0] ^ distinct[1] : 0;
      if (distinct.length <= 2 && bitFields.length === 1 && x && (x & (x - 1)) === 0) {
        cand = { field: bitFields[0], kind: 'button', value: changed[bitFields[0]], score: h.values.length + 10 };
      } else {
        const span = h.times.length > 1 ? h.times[h.times.length - 1] - h.times[0] : 0;
        const rate = span > 0 ? ((h.times.length - 1) * 1000) / span : 0;
        const counter = h.wrapped || (rate >= this.jogRate && h.values.length >= 8);
        cand = counter
          ? { field: name.replace(/\.b(\d+)$/, '.c$1'), kind: rate >= this.jogRate ? 'jog' : 'relative', value: changed[name.replace(/\.b(\d+)$/, '.c$1')] ?? 0, score: h.values.length }
          : { field: name, kind: 'absolute', value: v, score: h.values.length };
      }
      if (!best || cand.score > best.score) best = cand;
    }
    return best ? { field: best.field, kind: best.kind, value: best.value } : null;
  }
  reset(): void { this.hist.clear(); }
}

// ───────────────────────── Layout (data-driven) driver ─────────────────────────
export interface HidLayoutInput {
  name: string;
  report: number;
  /** Byte offset in the WebHID report data (report id NOT included). */
  offset: number;
  width?: 8 | 16 | 32; // little-endian, default 8
  mask?: number;
  kind: HidFieldKind;
  /** absolute: maximum raw value after mask/shift (default: full mask range) */
  max?: number;
  /** relative/jog: bit width of the wrapping counter after mask/shift (default: popcount(mask)) */
  bits?: number;
}
export interface HidLayoutOutput { name: string; offset: number; on: number; off: number }
export interface HidLayout {
  id: string;
  name: string;
  support: 'documented-protocol' | 'community' | 'tested-on-hardware';
  sources: string[];
  notes?: string;
  filters: HIDDeviceFilter[];
  inputs: HidLayoutInput[];
  outputs?: { report: number; length: number; fields: HidLayoutOutput[] }[];
}

const popcount = (x: number) => { let c = 0; for (let v = x >>> 0; v; v >>>= 1) c += v & 1; return c; };
const tz = (x: number) => { let c = 0; if (!x) return 0; for (let v = x >>> 0; !(v & 1); v >>>= 1) c++; return c; };

export function validateLayout(l: HidLayout): string[] {
  const errs: string[] = [];
  if (!l.id || !l.name) errs.push('id/name required');
  const names = new Set<string>();
  for (const f of l.inputs ?? []) {
    if (names.has(f.name)) errs.push(`duplicate input ${f.name}`);
    names.add(f.name);
    if (!(f.offset >= 0)) errs.push(`${f.name}: bad offset`);
    if (!['button', 'absolute', 'relative', 'jog'].includes(f.kind)) errs.push(`${f.name}: bad kind`);
  }
  for (const o of l.outputs ?? []) for (const f of o.fields) if (f.offset >= o.length) errs.push(`output ${f.name} offset ${f.offset} beyond report length ${o.length}`);
  return errs;
}

export class LayoutHidDriver implements IHidDriver {
  readonly id: string;
  readonly name: string;
  readonly filters: HIDDeviceFilter[];
  private raw = new Map<string, number>();
  private outBufs = new Map<number, Uint8Array>();
  private outIndex = new Map<string, { report: number; f: HidLayoutOutput }>();

  constructor(readonly layout: HidLayout) {
    const errs = validateLayout(layout);
    if (errs.length) throw new Error(`invalid HID layout ${layout.id}: ${errs.join('; ')}`);
    this.id = layout.id;
    this.name = layout.name;
    this.filters = layout.filters;
    for (const o of layout.outputs ?? []) {
      this.outBufs.set(o.report, new Uint8Array(o.length));
      for (const f of o.fields) { this.outIndex.set(f.name, { report: o.report, f }); this.outBufs.get(o.report)![f.offset] = f.off; }
    }
  }

  private read(d: Uint8Array, f: HidLayoutInput): number | null {
    const w = (f.width ?? 8) / 8;
    if (f.offset + w > d.length) return null;
    let v = 0;
    for (let i = w - 1; i >= 0; i--) v = v * 256 + d[f.offset + i];
    if (f.mask !== undefined) v = ((v & f.mask) >>> 0) >>> tz(f.mask);
    return v;
  }

  parse(report: HidReport, _prev: Record<string, number>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const f of this.layout.inputs) {
      if (f.report !== report.reportId) continue;
      const v = this.read(report.data, f);
      if (v === null) continue;
      const key = f.name;
      const prev = this.raw.get(key);
      this.raw.set(key, v);
      if (prev === v) continue;
      const maskBits = f.mask !== undefined ? popcount(f.mask) : (f.width ?? 8);
      switch (f.kind) {
        case 'button': if (prev !== undefined || v) out[key] = v ? 1 : 0; break; // no phantom release on the first report
        case 'absolute': out[key] = v / (f.max ?? 2 ** maskBits - 1); break;
        case 'relative':
        case 'jog':
          if (prev === undefined) break; // first reading = baseline
          out[key] = wrapDelta(prev, v, f.bits ?? maskBits);
          break;
      }
    }
    return out;
  }

  encodeOutput(fields: Record<string, number>): { reportId: number; data: Uint8Array }[] {
    const touched = new Set<number>();
    for (const [name, v] of Object.entries(fields)) {
      const o = this.outIndex.get(name);
      if (!o) continue;
      const val = Math.round(o.f.off + Math.min(1, Math.max(0, v)) * (o.f.on - o.f.off));
      this.outBufs.get(o.report)![o.f.offset] = val & 0xff;
      touched.add(o.report);
    }
    return [...touched].map((r) => ({ reportId: r, data: this.outBufs.get(r)!.slice() }));
  }

  hasOutput(name: string): boolean { return this.outIndex.has(name); }

  fields(): { name: string; kind: HidFieldKind }[] {
    return this.layout.inputs.map((f) => ({ name: f.name, kind: f.kind }));
  }
}
