/**
 * Deck player AudioWorkletProcessor — thin wrapper around PlayerCore.
 * Commands arrive via port messages (handled between render quanta).
 * State is published at ≤ 60 Hz: into a SharedArrayBuffer (seqlock) when the
 * main thread provides one, otherwise by posting a Float64Array copy.
 */
import { PlayerCore } from '../dsp/player-core';
import { S, type DeckCommand } from '../dsp/protocol';
import { scope, nowMs } from './scope';

const PUBLISH_HZ = 60;

class DeckProcessor extends scope.AudioWorkletProcessor {
  private core = new PlayerCore(scope.sampleRate);
  private sab: Float64Array | null = null;
  private seq: Int32Array | null = null;
  private local = new Float64Array(S.COUNT);
  private sinceLast = 0;
  private readonly interval = Math.round(scope.sampleRate / PUBLISH_HZ);
  private renderMs = 0;
  private quanta = 0;
  private dirty = true;
  private alive = true;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<DeckCommand | { t: 'dispose' }>) => this.onCommand(e.data);
  }

  private onCommand(m: DeckCommand | { t: 'dispose' }): void {
    const c = this.core;
    switch (m.t) {
      case 'load': c.load(m.L, m.R, m.length, m.sampleRate, m.posSec ?? 0); break;
      case 'unload': {
        const L = c.L;
        const R = c.R;
        const len = c.length;
        const sr = c.srcRate;
        c.unload();
        if (m.returnPcm && len > 0) {
          const transfer = L.buffer instanceof ArrayBuffer ? (L.buffer === R.buffer ? [L.buffer] : [L.buffer, R.buffer as ArrayBuffer]) : [];
          this.port.postMessage({ t: 'pcm', L, R, length: len, sampleRate: sr }, transfer);
        }
        break;
      }
      case 'state-sab': {
        this.sab = new Float64Array(m.sab, 8);
        this.seq = new Int32Array(m.sab, 0, 2);
        break;
      }
      case 'transport':
        if (m.seekSec !== undefined) c.seek(m.seekSec, m.instant);
        if (m.seekRelSec !== undefined) c.seekRel(m.seekRelSec);
        if (m.play !== undefined) c.setPlaying(m.play);
        break;
      case 'tempo': c.setTempo(m.rate); break;
      case 'reverse': c.setReverse(m.on); break;
      case 'keylock': c.setKeyLock(m.on); break;
      case 'keyshift': c.setKeyShift(m.semitones); break;
      case 'loop': c.setLoop(m.inSec, m.outSec, m.active, m.jumpInside); break;
      case 'loop-exit': c.exitLoop(); break;
      case 'brake': c.brake(m.sec); break;
      case 'spinback': c.spinback(m.sec); break;
      case 'start-time': c.setStartTime(m.sec); break;
      case 'stop-time': c.setStopTime(m.sec); break;
      case 'jog-mode': c.setJogMode(m.mode); break;
      case 'jog-touch': c.jogTouch(m.on); break;
      case 'jog-turn': c.jogTurn(m.revs); break;
      case 'jog-search': c.jogSearch(m.revs); break;
      case 'slip': c.setSlip(m.on); break;
      case 'slip-hold': c.setSlipHold(m.on); break;
      case 'slip-return': c.slipReturn(); break;
      case 'censor': c.setCensor(m.on); break;
      case 'stems': c.setStems(m.stems); break;
      case 'stem-gains': c.stems.setGains(m.g); break;
      case 'dispose': this.alive = false; break;
    }
    this.dirty = true;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const t0 = nowMs();
    const out = outputs[0];
    const L = out[0];
    const R = out.length > 1 ? out[1] : out[0];
    const n = L.length;
    this.core.process(L, R, n);
    this.quanta++;
    this.sinceLast += n;
    if (this.sinceLast >= this.interval || (this.dirty && this.sinceLast >= 128)) {
      this.publish();
      this.sinceLast = 0;
      this.dirty = false;
    }
    this.renderMs += nowMs() - t0;
    return this.alive;
  }

  private fill(a: Float64Array): void {
    const c = this.core;
    a[S.POS] = c.pos;
    a[S.SPEED] = c.speed;
    a[S.PLAYING] = c.playing ? 1 : 0;
    a[S.MOTOR] = c.spinning ? 1 : c.motor;
    a[S.FRAME] = scope.currentFrame + 128;
    a[S.SHADOW] = c.shadowActive ? c.shadow : -1;
    a[S.LOOP_ACTIVE] = c.loopOn ? 1 : 0;
    a[S.LOOP_IN] = c.loopIn;
    a[S.LOOP_OUT] = c.loopOut;
    a[S.LENGTH] = c.length;
    a[S.SRC_RATE] = c.srcRate;
    a[S.ENDED] = c.endedCount;
    a[S.RENDER_MS] = this.renderMs;
    a[S.QUANTA] = this.quanta;
    a[S.STRETCH] = c.stretchAudible ? 1 : 0;
    a[S.CLIP] = c.peak;
    a[S.STEMS] = c.stems.hasStems ? 1 : 0;
    c.peak = 0;
  }

  private publish(): void {
    if (this.sab && this.seq) {
      Atomics.add(this.seq, 0, 1); // odd = writing
      this.fill(this.sab);
      Atomics.add(this.seq, 0, 1); // even = stable
    } else {
      this.fill(this.local);
      this.port.postMessage({ t: 'state', s: this.local });
    }
  }
}

scope.registerProcessor('nexus-deck', DeckProcessor);
