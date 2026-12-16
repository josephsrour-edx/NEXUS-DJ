/**
 * IControllerManager implementation: wires Web MIDI / WebHID transports,
 * per-device 14-bit pairing, HID drivers, mapping engines, learn, profiles,
 * MIDI clock out and diagnostics.
 */
import type {
  ControllerDeviceInfo, ControllerProfile, HidReport, IControlRegistry, IControllerManager, IHidDriver, LearnCapture, MidiMatch, MidiMessage,
} from '../core/types';
import { Emitter } from '../core/emitter';
import { realScheduler, type Scheduler } from './util/scheduler';
import { classifyMidi } from './midi/parser';
import { Cc14Pairer } from './midi/cc14';
import { isValidMidiBytes } from './midi/encode';
import { MidiClockOut, type ClockSource } from './midi/clock';
import { requestMidiAccess, WebMidiTransport, type MidiPortGroup } from './midi/webmidi';
import { WebHidTransport, type HidDeviceRecord } from './hid/webhid';
import { GENERIC_HID_DRIVER_ID, GenericHidDriver, GenericHidLearner, HidDriverRegistry, LayoutHidDriver, type HidDriverFactory, type HidFieldKind, type HidLayout } from './hid/drivers';
import { BUILTIN_HID_LAYOUTS } from './hid/layouts';
import { MappingEngine } from './mapping/engine';
import type { FeedbackQueueOptions } from './mapping/feedback';
import { findConflicts, type Conflict } from './mapping/conflicts';
import { decodeRelative, JogCalibrator, wrapDelta } from './mapping/transform';
import { midiMatches } from './mapping/match';
import type { ExtProfile } from './mapping/types';
import { LearnAnalyzer, suggestHid, type RichLearnCapture } from './learn/heuristics';
import { LearnSession } from './learn/session';
import { ProfileStore, type KVStorage } from './profiles/store';

export interface ControllerManagerOptions {
  registry: IControlRegistry;
  storage: KVStorage;
  /** Master clock for MIDI clock out; wire to IAudioEngine.getMasterClock(). Can also be set later via setClockSource. */
  clock?: () => ClockSource | null;
  /** Injection point for tests / alternative transports (defaults to globalThis.navigator). */
  navigator?: { requestMIDIAccess?: (o?: MIDIOptions) => Promise<MIDIAccess>; hid?: HID };
  sched?: Scheduler;
  cc14TimeoutMs?: number;
  feedback?: FeedbackQueueOptions;
  maxBackups?: number;
}

export interface DeviceDetails {
  info: ControllerDeviceInfo;
  profileName: string | null;
  support: ControllerProfile['support'] | null;
  hidDriver?: string;
  activeLayers: string[];
  messagesIn: number;
  dispatched: number;
}

interface Binding {
  engine: MappingEngine | null;
  pairer: Cc14Pairer;
  profile: ExtProfile | null;
  driver?: IHidDriver;
  hidPrev: Record<string, number>;
  hidKinds: Record<string, HidFieldKind>;
  messagesIn: number;
}

export interface ControllerManager extends IControllerManager {
  registerHidDriver(d: IHidDriver | HidDriverFactory): () => void;
  registerHidLayout(l: HidLayout): () => void;
  listHidDrivers(): { id: string; name: string }[];
  getDeviceDetails(id: string): DeviceDetails | undefined;
  getActiveLayers(deviceId: string): string[];
  findConflictsDetailed(profileId: string): Conflict[];
  listBackups(profileId: string): ControllerProfile[];
  restoreBackup(profileId: string, index: number): Promise<ControllerProfile>;
  createLearnSession(profileId: string): LearnSession;
  setClockSource(fn: (() => ClockSource | null) | null): void;
  /** Count jog ticks of a source while the user turns the platter N times; finish() returns ticksPerRev. */
  calibrateJog(source: { deviceId: string; midi?: MidiMatch; encoder?: MappingTransformEncoder; hidField?: string }): { finish(revolutions: number): number | null; cancel(): void; readonly ticks: number };
  readonly status: { midiError?: string; hidError?: string; profileLoadErrors: string[] };
}
type MappingTransformEncoder = NonNullable<NonNullable<ControllerProfile['mappings'][number]['transform']>['encoder']>;

export function createManager(opts: ControllerManagerOptions): ControllerManager {
  const registry = opts.registry;
  const sched = opts.sched ?? realScheduler;
  const store = new ProfileStore(opts.storage, opts.maxBackups ?? 5);
  const drivers = new HidDriverRegistry();
  drivers.register(() => new GenericHidDriver());
  for (const l of BUILTIN_HID_LAYOUTS) drivers.register(() => new LayoutHidDriver(l));

  const ev = new Emitter<{ message: [MidiMessage | HidReport]; devices: [ControllerDeviceInfo[]]; hidFields: [deviceId: string, changed: Record<string, number>] }>();
  const learnCbs = new Set<(c: LearnCapture) => void>();
  const analyzer = new LearnAnalyzer();
  const hidLearner = new GenericHidLearner();
  const bindings = new Map<string, Binding>();
  let midi: WebMidiTransport | null = null;
  let hid: WebHidTransport | null = null;
  let clockOut: MidiClockOut | null = null;
  let clockSource = opts.clock ?? null;
  const status: ControllerManager['status'] = { profileLoadErrors: [] };
  let loaded: Promise<void> | null = null;
  const ensureLoaded = () => (loaded ??= store.load().then(() => { status.profileLoadErrors = store.loadErrors; }));

  // ───────── device info ─────────
  function midiInfo(g: MidiPortGroup): ControllerDeviceInfo {
    return {
      id: g.id, name: g.name, manufacturer: g.manufacturer, transport: 'midi',
      direction: g.input && g.output ? 'both' : g.input ? 'input' : 'output',
      connected: g.connected, profileId: bindings.get(g.id)?.profile?.id ?? null,
    };
  }
  function hidInfo(r: HidDeviceRecord): ControllerDeviceInfo {
    return {
      id: r.id, name: r.name, manufacturer: '', transport: 'hid', direction: 'both', connected: r.connected,
      vendorId: r.vendorId, productId: r.productId, profileId: bindings.get(r.id)?.profile?.id ?? null,
    };
  }
  function listDevices(): ControllerDeviceInfo[] {
    return [...(midi?.devices().map(midiInfo) ?? []), ...(hid?.devices().map(hidInfo) ?? [])];
  }
  const infoOf = (id: string) => listDevices().find((d) => d.id === id);

  // ───────── binding ─────────
  function unbind(id: string) {
    const b = bindings.get(id);
    if (!b) return;
    b.engine?.dispose();
    b.pairer.dispose();
    bindings.delete(id);
  }

  function bind(info: ControllerDeviceInfo, explicit?: ExtProfile | null) {
    unbind(info.id);
    if (!info.connected) return;
    const profile = explicit !== undefined ? explicit : store.resolveFor(info);
    const b: Binding = { engine: null, profile, pairer: null as unknown as Cc14Pairer, hidPrev: {}, hidKinds: {}, messagesIn: 0 };
    b.pairer = new Cc14Pairer((m) => { if (learnCbs.size === 0) b.engine?.handleMidi(m); }, opts.cc14TimeoutMs ?? 8, sched);
    if (info.transport === 'hid') {
      const rec = hid?.get(info.id);
      const want = profile?.hidDriver && drivers.has(profile.hidDriver) ? profile.hidDriver : (rec && drivers.findFor({ vendorId: rec.vendorId, productId: rec.productId, collections: rec.device.collections as never })) || GENERIC_HID_DRIVER_ID;
      b.driver = drivers.create(want)!;
      for (const f of b.driver.fields()) b.hidKinds[f.name] = f.kind;
    }
    if (profile) {
      for (const e of profile.mappings) if (e.midi?.type === 'cc14') b.pairer.addPair(e.midi.channel, e.midi.number, e.midi.lsbNumber);
      b.engine = new MappingEngine(registry, profile, info.id, {
        sendMidi: (bytes) => { midi?.send(info.id, bytes); },
        sendHid: (fields) => {
          const reports = b.driver?.encodeOutput?.(fields) ?? [];
          for (const r of reports) void hid?.send(info.id, r.reportId, r.data);
        },
      }, { sched, feedback: opts.feedback });
      b.engine.start();
    }
    bindings.set(info.id, b);
  }

  function devicesChanged() {
    const devs = listDevices();
    for (const d of devs) {
      const b = bindings.get(d.id);
      if (!d.connected) { if (b) unbind(d.id); continue; }
      if (!b) bind(d); // new or reconnected device: (re)bind its profile automatically
    }
    ev.emit('devices', listDevices());
  }

  function rebindProfile(profileId: string) {
    for (const d of listDevices()) if (bindings.get(d.id)?.profile?.id === profileId || (d.connected && !bindings.get(d.id)?.profile)) bind(d);
    ev.emit('devices', listDevices());
  }

  // ───────── input paths ─────────
  function onMidi(deviceId: string, deviceName: string, data: Uint8Array, time: number) {
    const m = classifyMidi(data, { deviceId, deviceName, time });
    ev.emit('message', m);
    const b = bindings.get(deviceId);
    if (b) b.messagesIn++;
    if (learnCbs.size) {
      const cap = analyzer.push(m);
      if (cap) for (const cb of learnCbs) cb(cap);
      b?.pairer.push(m); // keeps pair state consistent; dispatch is suppressed while learning
      return;
    }
    b?.pairer.push(m);
  }

  function onHid(r: HidReport) {
    ev.emit('message', r);
    const b = bindings.get(r.deviceId);
    if (!b?.driver) return;
    b.messagesIn++;
    const changed = b.driver.parse(r, b.hidPrev);
    Object.assign(b.hidPrev, changed);
    if (b.driver.id === GENERIC_HID_DRIVER_ID) for (const f of Object.keys(changed)) if (!b.hidKinds[f]) b.hidKinds[f] = /\.c\d+$/.test(f) ? 'relative' : /\.b\d+\.\d$/.test(f) ? 'button' : 'absolute';
    if (!Object.keys(changed).length) return;
    ev.emit('hidFields', r.deviceId, changed);
    if (learnCbs.size) {
      let cap: RichLearnCapture | null = null;
      if (b.driver.id === GENERIC_HID_DRIVER_ID) {
        const best = hidLearner.push(changed, r.time);
        if (best) cap = suggestHid(r.deviceId, best.field, best.kind, best.value);
      } else {
        const [field, value] = Object.entries(changed)[0];
        cap = suggestHid(r.deviceId, field, b.hidKinds[field] ?? 'absolute', value);
      }
      if (cap) for (const cb of learnCbs) cb(cap);
      return;
    }
    b.engine?.handleHid(changed, b.hidKinds);
  }

  // ───────── public API ─────────
  const mgr: ControllerManager = {
    get status() { return status; },

    async init() {
      await ensureLoaded();
      const nav = opts.navigator ?? (globalThis as { navigator?: ControllerManagerOptions['navigator'] }).navigator;
      const r = await requestMidiAccess(nav);
      if (r.access) midi = new WebMidiTransport(r.access, { onMessage: onMidi, onDevicesChanged: () => devicesChanged() });
      else status.midiError = r.error;
      let hidOk = false;
      if (nav?.hid) {
        try {
          hid = new WebHidTransport(nav.hid, { onReport: onHid, onDevicesChanged: () => devicesChanged() });
          await hid.restoreGranted();
          hidOk = true;
        } catch (e) { status.hidError = `WebHID unavailable: ${(e as Error).message}`; }
      } else status.hidError = 'WebHID not available in this browser (Chromium-based browsers only)';
      devicesChanged();
      return { midi: !!r.access, hid: hidOk, sysex: r.sysex };
    },

    listDevices,

    async requestHidDevice() {
      if (!hid) return null;
      const rec = await hid.request([]);
      return rec ? hidInfo(rec) : null;
    },

    listProfiles: () => store.list(),
    getProfile: (id) => store.get(id),
    async saveProfile(p) { await ensureLoaded(); await store.save(p); rebindProfile(p.id); },
    async deleteProfile(id) { await ensureLoaded(); await store.delete(id); rebindProfile(id); },
    async duplicateProfile(id, name) { await ensureLoaded(); return store.duplicate(id, name); },
    async importProfile(json) { await ensureLoaded(); const p = await store.importJson(json); rebindProfile(p.id); return p; },
    exportProfile: (id) => store.exportJson(id),

    bindProfile(deviceId, profileId) {
      const info = infoOf(deviceId);
      if (!info) return;
      const p = profileId ? store.get(profileId) ?? null : null;
      if (profileId && !p) throw new Error(`Unknown profile ${profileId}`);
      void store.setBinding(info, profileId);
      bind(info, p);
      ev.emit('devices', listDevices());
    },

    startLearn(cb) {
      if (learnCbs.size === 0) { analyzer.reset(); hidLearner.reset(); }
      learnCbs.add(cb);
      return () => { learnCbs.delete(cb); };
    },

    findConflicts(profileId) {
      return mgr.findConflictsDetailed(profileId).map(({ entryIds, reason }) => ({ entryIds, reason }));
    },
    findConflictsDetailed(profileId) {
      const p = store.get(profileId);
      return p ? findConflicts(p) : [];
    },

    onMessage: (cb) => ev.on('message', cb),
    onDevicesChanged: (cb) => ev.on('devices', cb),

    sendMidi(deviceId, bytes) {
      if (!isValidMidiBytes(bytes)) throw new Error('sendMidi: invalid MIDI bytes (complete messages only, no running status)');
      midi?.send(deviceId, bytes);
    },

    setClockOut(deviceId) {
      clockOut?.stop();
      clockOut = null;
      if (!deviceId) return;
      clockOut = new MidiClockOut({ send: (b, t) => { midi?.send(deviceId, b, t); }, getClock: () => clockSource?.() ?? null, sched });
      clockOut.start();
    },
    setClockSource(fn) { clockSource = fn; },

    registerHidDriver: (d) => drivers.register(d),
    registerHidLayout: (l) => drivers.register(() => new LayoutHidDriver(l)),
    listHidDrivers: () => drivers.list().map(({ id, name }) => ({ id, name })),

    getDeviceDetails(id) {
      const info = infoOf(id);
      if (!info) return undefined;
      const b = bindings.get(id);
      return {
        info, profileName: b?.profile?.name ?? null, support: b?.profile?.support ?? null, hidDriver: b?.driver?.id,
        activeLayers: b?.engine?.activeLayers() ?? [], messagesIn: b?.messagesIn ?? 0, dispatched: b?.engine?.dispatched ?? 0,
      };
    },
    getActiveLayers: (id) => bindings.get(id)?.engine?.activeLayers() ?? [],
    listBackups: (id) => store.listBackups(id),
    async restoreBackup(id, i) { const p = await store.restoreBackup(id, i); rebindProfile(id); return p; },

    createLearnSession(profileId) {
      return new LearnSession({
        registry,
        getProfile: (id) => store.get(id),
        saveProfile: (p) => mgr.saveProfile(p),
        startLearn: (cb) => mgr.startLearn(cb),
      }, profileId);
    },

    calibrateJog(src) {
      const cal = new JogCalibrator();
      let last: number | undefined;
      const offMsg = ev.on('message', (m) => {
        if (m.deviceId !== src.deviceId) return;
        if ('type' in m && src.midi && midiMatches(src.midi, m)) {
          if (m.type === 'pitchbend' || m.hiRes) { if (last !== undefined) cal.feed(wrapDelta(last, m.value, 14)); last = m.value; }
          else cal.feed(decodeRelative(m.value, src.encoder ?? 'twos-complement'));
        }
      });
      const offHid = src.hidField
        ? ev.on('hidFields', (devId, changed) => {
          if (devId !== src.deviceId || changed[src.hidField!] === undefined) return;
          const kind = bindings.get(devId)?.hidKinds[src.hidField!];
          if (kind === 'jog' || kind === 'relative') cal.feed(changed[src.hidField!]);
        })
        : () => undefined;
      return {
        get ticks() { return cal.accumulated; },
        finish: (revs) => { offMsg(); offHid(); return cal.finish(revs); },
        cancel: () => { offMsg(); offHid(); },
      };
    },

    dispose() {
      clockOut?.stop();
      for (const id of [...bindings.keys()]) unbind(id);
      midi?.dispose();
      void hid?.dispose();
      ev.clear();
      learnCbs.clear();
    },
  };
  return mgr;
}
