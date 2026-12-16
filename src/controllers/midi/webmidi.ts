/**
 * Web MIDI transport: requests access (sysex first, falls back without),
 * groups input/output ports into devices, attaches listeners, follows
 * hot-plug via onstatechange, and sends with optional timestamps.
 */

export interface MidiPortGroup {
  id: string;
  name: string;
  manufacturer: string;
  input?: MIDIInput;
  output?: MIDIOutput;
  connected: boolean;
}

/** Strip direction words so "Casio MIDI In" / "Casio MIDI Out" pair up. */
export function baseName(portName: string): string {
  return portName.replace(/\s*\b(in|out|input|output)\b\s*$/i, '').replace(/\s+/g, ' ').trim() || portName;
}

/** Pure grouping of ports (exported for tests). */
export function groupPorts(inputs: { id: string; name: string; manufacturer: string; state: string }[], outputs: { id: string; name: string; manufacturer: string; state: string }[]): { id: string; name: string; manufacturer: string; inputId?: string; outputId?: string; connected: boolean }[] {
  const groups: { id: string; name: string; manufacturer: string; inputId?: string; outputId?: string; connected: boolean }[] = [];
  const counter = new Map<string, number>();
  const mkId = (key: string) => { const n = counter.get(key) ?? 0; counter.set(key, n + 1); return n ? `${key}#${n + 1}` : key; };
  for (const i of inputs) {
    const name = baseName(i.name ?? '');
    groups.push({ id: mkId(`midi:${i.manufacturer ?? ''}:${name}`), name, manufacturer: i.manufacturer ?? '', inputId: i.id, connected: i.state === 'connected' });
  }
  for (const o of outputs) {
    const name = baseName(o.name ?? '');
    const g = groups.find((x) => !x.outputId && x.name === name && x.manufacturer === (o.manufacturer ?? ''));
    if (g) { g.outputId = o.id; g.connected = g.connected || o.state === 'connected'; }
    else groups.push({ id: mkId(`midi:${o.manufacturer ?? ''}:${name}`), name, manufacturer: o.manufacturer ?? '', outputId: o.id, connected: o.state === 'connected' });
  }
  return groups;
}

export interface WebMidiCallbacks {
  onMessage(deviceId: string, deviceName: string, data: Uint8Array, time: number): void;
  onDevicesChanged(devs: MidiPortGroup[]): void;
}

export async function requestMidiAccess(nav: { requestMIDIAccess?: (o?: MIDIOptions) => Promise<MIDIAccess> } | undefined): Promise<{ access: MIDIAccess | null; sysex: boolean; error?: string }> {
  if (!nav?.requestMIDIAccess) return { access: null, sysex: false, error: 'Web MIDI not available in this browser' };
  try {
    const access = await nav.requestMIDIAccess({ sysex: true });
    return { access, sysex: access.sysexEnabled !== false };
  } catch {
    try {
      const access = await nav.requestMIDIAccess({ sysex: false });
      return { access, sysex: false };
    } catch (e) {
      return { access: null, sysex: false, error: `MIDI access denied: ${(e as Error)?.message ?? e}` };
    }
  }
}

export class WebMidiTransport {
  private groups = new Map<string, MidiPortGroup>();

  constructor(private access: MIDIAccess, private cb: WebMidiCallbacks) {
    access.onstatechange = () => this.refresh();
    this.refresh();
  }

  devices(): MidiPortGroup[] { return [...this.groups.values()]; }
  get(id: string): MidiPortGroup | undefined { return this.groups.get(id); }

  refresh(): void {
    const ins = [...this.access.inputs.values()];
    const outs = [...this.access.outputs.values()];
    const grouped = groupPorts(
      ins.map((p) => ({ id: p.id, name: p.name ?? '', manufacturer: p.manufacturer ?? '', state: p.state })),
      outs.map((p) => ({ id: p.id, name: p.name ?? '', manufacturer: p.manufacturer ?? '', state: p.state })),
    );
    const next = new Map<string, MidiPortGroup>();
    for (const g of grouped) {
      const input = ins.find((p) => p.id === g.inputId);
      const output = outs.find((p) => p.id === g.outputId);
      const rec: MidiPortGroup = { id: g.id, name: g.name, manufacturer: g.manufacturer, input, output, connected: g.connected };
      if (input) {
        const id = g.id;
        const name = g.name;
        // (re)attach: after a replug the browser may hand out a new port object
        input.onmidimessage = (ev: MIDIMessageEvent) => { if (ev.data) this.cb.onMessage(id, name, ev.data, ev.timeStamp); };
      }
      next.set(g.id, rec);
    }
    // keep devices that vanished entirely as disconnected entries
    for (const [id, old] of this.groups) if (!next.has(id)) next.set(id, { ...old, input: undefined, output: undefined, connected: false });
    this.groups = next;
    this.cb.onDevicesChanged(this.devices());
  }

  send(deviceId: string, bytes: number[] | Uint8Array, timestamp?: number): boolean {
    const out = this.groups.get(deviceId)?.output;
    if (!out || out.state !== 'connected') return false;
    try { out.send(bytes as number[], timestamp); return true; } catch (e) { console.warn('[controllers] MIDI send failed', e); return false; }
  }

  dispose(): void {
    this.access.onstatechange = null;
    for (const g of this.groups.values()) if (g.input) g.input.onmidimessage = null;
    this.groups.clear();
  }
}
