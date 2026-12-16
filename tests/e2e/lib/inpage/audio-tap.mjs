// Output tap for e2e tests: observes everything the app connects to an AudioContext's destination
// and records it (sample-accurate) with a test-only AudioWorklet. No app code is modified; this
// patches AudioNode.prototype.connect/disconnect in the page before the app loads.
//
// window.__qaTap:
//   contexts()                       → [{ index, sampleRate, state, destChannels, tapped }]
//   record(ms, { ctx = 0 })          → { sampleRate, channels: Float32Array[], frames }  (in-page only)
//   start({ctx}) / stop({ctx})       → manual start/stop; get({ctx}) → same as record()
//   ready(ctx)                       → Promise resolved when the capture worklet is attached
export function audioTapInit(opts = {}) {
  if (window.__qaTap || typeof AudioContext === 'undefined') return;
  const MAX_SEC = opts.maxSec ?? 40;
  const OrigCtx = window.AudioContext;
  const origConnect = AudioNode.prototype.connect;
  const origDisconnect = AudioNode.prototype.disconnect;
  const states = []; // per AudioContext
  const byCtx = new WeakMap();

  const PROC = `
class QaCapture extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const p = o.processorOptions; this.n = p.channels; this.cap = p.frames;
    this.buf = []; for (let c = 0; c < this.n; c++) this.buf.push(new Float32Array(this.cap));
    this.w = 0; this.rec = false; this.startFrame = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'start') { for (const b of this.buf) b.fill(0); this.w = 0; this.rec = true; this.startFrame = -1; }
      else if (m.cmd === 'stop') { this.rec = false; }
      else if (m.cmd === 'get') {
        const out = this.buf.map((b) => b.slice(0, this.w));
        this.port.postMessage({ id: m.id, channels: out, frames: this.w, startFrame: this.startFrame, sampleRate }, out.map((a) => a.buffer));
      }
    };
  }
  process(inputs) {
    if (!this.rec) return true;
    if (this.startFrame < 0) this.startFrame = currentFrame;
    const inp = inputs[0];
    const n = 128;
    if (this.w + n > this.cap) { this.rec = false; return true; }
    if (inp && inp.length) { for (let c = 0; c < this.n; c++) { const src = inp[c] || inp[0]; this.buf[c].set(src, this.w); } }
    this.w += n;
    return true;
  }
}
registerProcessor('qa-capture', QaCapture);`;
  const procUrl = URL.createObjectURL(new Blob([PROC], { type: 'text/javascript' }));

  function stateFor(ctx) {
    let st = byCtx.get(ctx);
    if (st) return st;
    const ch = Math.max(2, ctx.destination.channelCount || 2);
    st = { ctx, index: states.length, channels: ch, connections: 0, input: null, node: null, ready: null, pending: new Map(), seq: 0 };
    st.input = new GainNode(ctx, { gain: 1, channelCount: ch, channelCountMode: 'explicit', channelInterpretation: 'discrete' });
    st.ready = ctx.audioWorklet.addModule(procUrl).then(() => {
      st.node = new AudioWorkletNode(ctx, 'qa-capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: ch, channelCountMode: 'explicit', channelInterpretation: 'discrete', processorOptions: { channels: ch, frames: Math.ceil(ctx.sampleRate * MAX_SEC) } });
      st.node.port.onmessage = (e) => { const r = st.pending.get(e.data.id); if (r) { st.pending.delete(e.data.id); r(e.data); } };
      origConnect.call(st.input, st.node);
    });
    byCtx.set(ctx, st); states.push(st);
    return st;
  }

  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = origConnect.call(this, dest, ...rest);
    try {
      if (dest instanceof AudioDestinationNode && this.context instanceof OrigCtx) {
        const st = stateFor(this.context); st.connections++;
        origConnect.call(this, st.input, rest[0] ?? 0, 0);
      }
    } catch (e) { console.warn('[qa-tap] could not tap destination connection', e); }
    return r;
  };
  AudioNode.prototype.disconnect = function (...a) {
    const r = origDisconnect.apply(this, a);
    try {
      if (a[0] instanceof AudioDestinationNode) { const st = byCtx.get(this.context); if (st) { origDisconnect.call(this, st.input); st.connections--; } }
    } catch { /* tap connection may not exist */ }
    return r;
  };

  const pick = (o) => { const st = states[o?.ctx ?? 0]; if (!st) throw new Error('QA_TAP_NO_CONTEXT: the app has not connected anything to an AudioContext destination'); return st; };
  window.__qaTap = {
    contexts: () => states.map((s) => ({ index: s.index, sampleRate: s.ctx.sampleRate, state: s.ctx.state, destChannels: s.ctx.destination.channelCount, maxChannels: s.ctx.destination.maxChannelCount, tapped: s.connections })),
    ready: (o) => pick(o).ready,
    async start(o) { const st = pick(o); await st.ready; st.node.port.postMessage({ cmd: 'start' }); },
    async stop(o) { const st = pick(o); await st.ready; st.node.port.postMessage({ cmd: 'stop' }); },
    async get(o) { const st = pick(o); await st.ready; const id = ++st.seq; return new Promise((res) => { st.pending.set(id, res); st.node.port.postMessage({ cmd: 'get', id }); }); },
    async record(ms, o) { await this.start(o); await new Promise((r) => setTimeout(r, ms)); await this.stop(o); return this.get(o); },
  };
}
