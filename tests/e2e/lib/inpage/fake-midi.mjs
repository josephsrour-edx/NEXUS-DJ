// Fake Web MIDI for e2e tests — EVERYTHING DRIVEN THROUGH THIS IS "TESTED IN SIMULATION", never hardware.
// Injected with context.addInitScript(fakeMidiInit, config) so it replaces navigator.requestMIDIAccess
// before the app loads. The function must stay self-contained (Playwright serialises its source).
//
// Test API (window.__fakeMidi):
//   addDevice({ name, manufacturer?, id?, input?: true, output?: true })  → plugs a device (fires statechange)
//   send(deviceName, bytes[] | Uint8Array, timeStamp?)                    → delivers a MIDI message from the device's input port
//   sent(deviceName?) → [{ device, data: number[], time }]                 → everything the app sent to output ports
//   clearSent(), unplug(name), replug(name), devices(), accessRequests     → bookkeeping
//   simulation: true
export function fakeMidiInit(config = {}) {
  if (window.__fakeMidi) return;
  const opts = { sysex: true, removeOnUnplug: false, devices: [], ...config };
  const accesses = [];
  const sentLog = [];
  const devices = new Map(); // name -> { input, output, connected }
  const inputsMap = new Map(); const outputsMap = new Map(); // live maps, like MIDIInputMap/MIDIOutputMap
  let seq = 0;

  const mkEvent = (type, props) => { const e = new Event(type); for (const [k, v] of Object.entries(props)) Object.defineProperty(e, k, { value: v, enumerable: true }); return e; };

  class FakePort extends EventTarget {
    constructor(type, dev) {
      super();
      this.type = type; this.id = `${dev.id}-${type}`; this.name = dev.name; this.manufacturer = dev.manufacturer; this.version = '1.0-sim';
      this.state = 'connected'; this.connection = 'closed'; this._onstatechange = null; this._dev = dev;
    }
    get onstatechange() { return this._onstatechange; }
    set onstatechange(f) { this._onstatechange = f; }
    open() { if (this.state === 'connected' && this.connection !== 'open') { this.connection = 'open'; this._fireState(); } else if (this.state === 'disconnected') { this.connection = 'pending'; } return Promise.resolve(this); }
    close() { if (this.connection !== 'closed') { this.connection = 'closed'; this._fireState(); } return Promise.resolve(this); }
    _fireState() {
      const ev = mkEvent('statechange', { port: this });
      this.dispatchEvent(ev); this._onstatechange?.(ev);
      for (const a of accesses) { const e2 = mkEvent('statechange', { port: this }); a.dispatchEvent(e2); a.onstatechange?.(e2); }
    }
  }
  class FakeInput extends FakePort {
    constructor(dev) { super('input', dev); this._onmidimessage = null; }
    get onmidimessage() { return this._onmidimessage; }
    set onmidimessage(f) { this._onmidimessage = f; if (f) this.open(); }
    addEventListener(t, l, o) { super.addEventListener(t, l, o); if (t === 'midimessage') this.open(); }
    _deliver(bytes, ts) {
      if (this.state !== 'connected') return false;
      if (this.connection !== 'open') this.open(); // Chrome opens implicitly when a listener is attached; deliver only to open ports
      const ev = mkEvent('midimessage', { data: new Uint8Array(bytes), receivedTime: ts, timeStamp: ts, target: this });
      this.dispatchEvent(ev); this._onmidimessage?.(ev);
      return true;
    }
  }
  class FakeOutput extends FakePort {
    constructor(dev) { super('output', dev); }
    send(data, timestamp) {
      if (this.state !== 'connected') throw new DOMException('Port is disconnected', 'InvalidStateError');
      const arr = Array.from(data);
      if (arr[0] === 0xf0 && !opts.sysex) throw new DOMException('sysex not allowed', 'InvalidAccessError');
      if (this.connection !== 'open') this.open();
      sentLog.push({ device: this.name, data: arr, time: performance.now(), scheduled: timestamp ?? null });
    }
    clear() {}
  }
  class FakeAccess extends EventTarget {
    constructor(sysexEnabled) { super(); this.sysexEnabled = sysexEnabled; this.onstatechange = null; }
    get inputs() { return inputsMap; }
    get outputs() { return outputsMap; }
  }

  function addDevice(d) {
    if (devices.has(d.name)) return replug(d.name);
    const dev = { name: d.name, manufacturer: d.manufacturer ?? 'NEXUS QA (simulated)', id: d.id ?? `sim-${++seq}`, connected: true };
    dev.input = d.input === false ? null : new FakeInput(dev);
    dev.output = d.output === false ? null : new FakeOutput(dev);
    devices.set(d.name, dev);
    syncMaps();
    dev.input?._fireState(); dev.output?._fireState();
    return dev.id;
  }
  function syncMaps() {
    for (const d of devices.values()) {
      const vis = d.connected || !opts.removeOnUnplug;
      if (d.input) { if (vis) inputsMap.set(d.input.id, d.input); else inputsMap.delete(d.input.id); }
      if (d.output) { if (vis) outputsMap.set(d.output.id, d.output); else outputsMap.delete(d.output.id); }
    }
  }
  function unplug(name) {
    const d = devices.get(name); if (!d || !d.connected) return false;
    d.connected = false; syncMaps();
    for (const p of [d.input, d.output]) if (p) { p.state = 'disconnected'; if (p.connection === 'open') p.connection = 'pending'; p._fireState(); }
    return true;
  }
  function replug(name) {
    const d = devices.get(name); if (!d) return false; if (d.connected) return true;
    d.connected = true; syncMaps();
    for (const p of [d.input, d.output]) if (p) { p.state = 'connected'; if (p.connection === 'pending') p.connection = 'open'; p._fireState(); }
    return true;
  }

  const requestMIDIAccess = (o = {}) => {
    window.__fakeMidi.accessRequests.push({ sysex: !!o.sysex, time: performance.now() });
    if (o.sysex && !opts.sysex) return Promise.reject(new DOMException('sysex denied (simulated)', 'NotAllowedError'));
    const a = new FakeAccess(!!o.sysex); accesses.push(a); return Promise.resolve(a);
  };
  Object.defineProperty(navigator, 'requestMIDIAccess', { value: requestMIDIAccess, configurable: true, writable: true });

  window.__fakeMidi = {
    simulation: true,
    accessRequests: [],
    addDevice, unplug, replug,
    send(name, bytes, ts) { const d = devices.get(name); if (!d?.input) throw new Error(`no fake MIDI input named ${name}`); return d.input._deliver(bytes, ts ?? performance.now()); },
    sent(name) { return sentLog.filter((m) => !name || m.device === name).map((m) => ({ ...m, data: [...m.data] })); },
    clearSent() { sentLog.length = 0; },
    devices() { return [...devices.values()].map((d) => ({ name: d.name, id: d.id, connected: d.connected, inputOpen: d.input?.connection, outputOpen: d.output?.connection })); },
    listenerCount(name) { const d = devices.get(name); return d?.input?._onmidimessage ? 1 : 0; },
  };
  for (const d of opts.devices) addDevice(d);
}
