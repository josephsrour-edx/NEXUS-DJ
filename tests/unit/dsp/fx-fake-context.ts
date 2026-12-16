/** Minimal fake Web Audio context for graph-construction tests in Node. */
export class FakeParam {
  value: number;
  calls: { kind: 'target' | 'set'; v: number }[] = [];
  constructor(v = 0) { this.value = v; }
  setTargetAtTime(v: number) { this.calls.push({ kind: 'target', v }); this.value = v; return this; }
  setValueAtTime(v: number) { this.calls.push({ kind: 'set', v }); this.value = v; return this; }
  cancelScheduledValues() { return this; }
}
export class FakeNode {
  connections: unknown[] = [];
  channelCount = 2; channelCountMode = 'max'; channelInterpretation = 'speakers';
  connect<T>(d: T) { this.connections.push(d); return d; }
  disconnect() { this.connections = []; }
}
class Src extends FakeNode { started = false; stopped = false; start() { this.started = true; } stop() { this.stopped = true; } }
export class FakeWorkletNode extends FakeNode {
  parameters = new Map<string, FakeParam>();
  port = { messages: [] as unknown[], postMessage(m: unknown) { this.messages.push(m); } };
  constructor(_ctx: unknown, public name: string) {
    super();
    for (const p of ['active', 'time', 'decay', 'duty', 'smooth', 'curve', 'bits', 'factor', 'feedback', 'semitones']) this.parameters.set(p, new FakeParam());
  }
}
export function makeFakeContext() {
  const params: FakeParam[] = [];
  const P = (v = 0) => { const p = new FakeParam(v); params.push(p); return p; };
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    audioWorklet: { modules: [] as string[], addModule(u: string) { this.modules.push(u); return Promise.resolve(); } },
    createGain: () => Object.assign(new FakeNode(), { gain: P(1) }),
    createDelay: (max = 1) => Object.assign(new FakeNode(), { delayTime: P(0), max }),
    createBiquadFilter: () => Object.assign(new FakeNode(), { type: 'lowpass', frequency: P(350), Q: P(1), gain: P(0), detune: P(0) }),
    createOscillator: () => Object.assign(new Src(), { type: 'sine', frequency: P(440) }),
    createBufferSource: () => Object.assign(new Src(), { buffer: null, loop: false }),
    createChannelSplitter: () => new FakeNode(),
    createChannelMerger: () => new FakeNode(),
    createStereoPanner: () => Object.assign(new FakeNode(), { pan: P(0) }),
    createConvolver: () => Object.assign(new FakeNode(), { buffer: null as unknown, normalize: true }),
    createWaveShaper: () => Object.assign(new FakeNode(), { curve: null as Float32Array | null, oversample: 'none' }),
    createBuffer: (ch: number, len: number, sr: number) => {
      const data = Array.from({ length: ch }, () => new Float32Array(len));
      return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: (c: number) => data[c], copyToChannel: (src: Float32Array, c: number) => data[c].set(src) };
    },
  };
  return { ctx: ctx as unknown as BaseAudioContext, params };
}
