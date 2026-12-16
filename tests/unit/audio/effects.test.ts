import { describe, it, expect, beforeAll } from 'vitest';
import { Effects, type FxHost, type SettingsStore } from '../../../src/audio/effects';
import type { InsertStage } from '../../../src/audio/eq';
import type { FxFactory, FxInstance } from '../../../src/core/fx-contract';
import type { FxDescriptor, FxType } from '../../../src/core/types';

// ── minimal fake Web Audio graph (Node has no AudioContext) ──
class FakeParam {
  value: number;
  target: number;
  at = 0;
  constructor(v: number) { this.value = v; this.target = v; }
  setTargetAtTime(v: number, t: number) { this.target = v; this.at = t; return this; }
  cancelScheduledValues() { return this; }
}
class FakeNode {
  outs = new Set<FakeNode>();
  gain: FakeParam;
  constructor(_ctx?: unknown, opts?: { gain?: number }) { this.gain = new FakeParam(opts?.gain ?? 1); }
  connect<T>(n: T): T { this.outs.add(n as unknown as FakeNode); return n; }
  disconnect(n?: FakeNode) { if (n) this.outs.delete(n); else this.outs.clear(); }
}
beforeAll(() => { (globalThis as Record<string, unknown>).GainNode = FakeNode; });

function reaches(from: FakeNode, to: FakeNode, seen = new Set<FakeNode>()): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  for (const o of from.outs) if (reaches(o, to, seen)) return true;
  return false;
}

/** Pass-through FX factory (tests only): wet = input. */
function passFactory() {
  const created: (FxInstance & { params: Record<string, number>; timing: [number, number] | null; active: boolean })[] = [];
  const desc: FxDescriptor[] = [
    { type: 'echo', label: 'Echo', beatSynced: true, params: [{ id: 'feedback', label: 'FB', min: 0, max: 1, default: 0.5 }, { id: 'time', label: 'Time', min: 0.1, max: 2, default: 1 }] },
    { type: 'hpf', label: 'HPF', beatSynced: false, params: [{ id: 'freq', label: 'Freq', min: 20, max: 20000, default: 1000 }] },
  ];
  const f: FxFactory = {
    descriptors: () => desc,
    prepare: async () => undefined,
    create: (_ctx, type: FxType) => {
      const n = new FakeNode() as unknown as AudioNode;
      const inst = {
        type, input: n, output: n, tailSec: type === 'echo' ? 2 : 0, params: {} as Record<string, number>, timing: null as [number, number] | null, active: false,
        setParam(id: string, v: number) { this.params[id] = v; },
        setTiming(spb: number, beats: number) { this.timing = [spb, beats]; },
        setActive(on: boolean) { this.active = on; },
        dispose() { /* */ },
      };
      created.push(inst);
      return inst;
    },
  };
  return { f, created };
}

function hostWith() {
  const points = new Map<string, Set<InsertStage>>();
  const host: FxHost = {
    insertPoint: (k) => {
      if (!points.has(k)) points.set(k, new Set());
      const s = points.get(k)!;
      return { add: (x) => s.add(x), remove: (x) => s.delete(x) };
    },
    bpmFor: (src) => (src === 'master' ? 128 : 100),
  };
  return { host, points };
}

const ctx = { currentTime: 10 } as unknown as BaseAudioContext;

describe('Effects units', () => {
  it('inserts a chain at each target and moves it for post-fader', () => {
    const { f } = passFactory();
    const fx = new Effects(f);
    const { host, points } = hostWith();
    fx.attach(ctx, host);
    expect(points.get('ch0pre')?.size).toBe(1); // FX1 default target = channel 1
    expect(points.get('ch1pre')?.size).toBe(1); // FX2 → channel 2
    fx.setUnit(0, { postFader: true });
    expect(points.get('ch0pre')?.size).toBe(0);
    expect(points.get('ch0post')?.size).toBe(1);
    fx.setUnit(0, { targets: [{ kind: 'channel', ch: 2 }, { kind: 'master' }] });
    expect(points.get('ch0post')?.size).toBe(0);
    expect(points.get('ch2post')?.size).toBe(1);
    expect(points.get('master')?.size).toBe(1);
  });

  it('builds separate instance chains per target, wired input → fx → output', () => {
    const { f, created } = passFactory();
    const fx = new Effects(f);
    const { host, points } = hostWith();
    fx.attach(ctx, host);
    fx.setUnit(0, { targets: [{ kind: 'channel', ch: 0 }, { kind: 'channel', ch: 1 }] });
    fx.setSlot(0, 0, { type: 'echo' });
    fx.setSlot(0, 1, { type: 'hpf' });
    expect(created.filter((c) => c.type === 'echo').length).toBe(2);
    expect(created.filter((c) => c.type === 'hpf').length).toBe(2);
    expect(created[0].params).toEqual({ feedback: 0.5, time: 1 }); // descriptor defaults
    const stage = [...points.get('ch0pre')!].find((s) => s.order === 0)! as unknown as { input: FakeNode; output: FakeNode };
    const echo = created.find((c) => c.type === 'echo')!.input as unknown as FakeNode;
    expect(reaches(stage.input, echo)).toBe(true);
    expect(reaches(echo, stage.output)).toBe(true);
    // slot off → bypassed in the chain
    fx.setSlot(0, 0, { on: false });
    expect(reaches(stage.input, echo)).toBe(false);
  });

  it('engage sets dry/wet, disengage keeps the wet tail alive (spill-over)', () => {
    const { f, created } = passFactory();
    const fx = new Effects(f);
    const { host, points } = hostWith();
    fx.attach(ctx, host);
    fx.setSlot(0, 0, { type: 'echo' });
    fx.setUnit(0, { enabled: true, dryWet: 0.75 });
    const chain = [...points.get('ch0pre')!][0] as unknown as { send: FakeNode; dry: FakeNode; wet: FakeNode };
    expect(chain.send.gain.target).toBe(1);
    expect(chain.dry.gain.target).toBeCloseTo(0.5);
    expect(chain.wet.gain.target).toBe(1);
    expect(created[0].active).toBe(true);
    fx.setUnit(0, { enabled: false });
    expect(chain.send.gain.target).toBe(0);
    expect(chain.dry.gain.target).toBe(1);
    expect(chain.wet.gain.target).toBe(0);
    expect(chain.wet.gain.at).toBe(10 + 2); // fades only after the 2 s tail
    expect(created[0].active).toBe(false);
    fx.momentary(0, true);
    expect(chain.send.gain.target).toBe(1);
    fx.momentary(0, false);
    expect(chain.send.gain.target).toBe(0);
  });

  it('beat-sync timing follows the tempo source', () => {
    const { f, created } = passFactory();
    const fx = new Effects(f);
    const { host } = hostWith();
    fx.attach(ctx, host);
    fx.setSlot(0, 0, { type: 'echo' });
    fx.setUnit(0, { beats: 0.5 });
    expect(created[0].timing![0]).toBeCloseTo(60 / 128);
    expect(created[0].timing![1]).toBe(0.5);
    fx.setUnit(0, { bpmSource: 1 });
    expect(created[0].timing![0]).toBeCloseTo(0.6);
  });

  it('presets round-trip through the injected settings store', async () => {
    const mem = new Map<string, unknown>();
    const store: SettingsStore = { getSetting: async (k) => mem.get(k) as never, setSetting: async (k, v) => { mem.set(k, v); } };
    const { f } = passFactory();
    const fx = new Effects(f, store);
    fx.setSlot(0, 0, { type: 'echo', params: { feedback: 0.9 } });
    fx.setUnit(0, { dryWet: 0.3, beats: 2 });
    const p = await fx.savePreset(0, 'Big echo');
    expect((await fx.listPresets()).length).toBe(1);
    await fx.applyPreset(1, p.id);
    const u = fx.getUnit(1);
    expect(u.slots[0].type).toBe('echo');
    expect(u.slots[0].params.feedback).toBe(0.9);
    expect(u.dryWet).toBe(0.3);
    expect(u.beats).toBe(2);
  });
});
