/**
 * 14-bit Control Change pairing (MSB cc N + LSB cc M, usually M = N + 32).
 *
 * Controllers differ in the order they send the two halves, and some only
 * resend the LSB when only the fine part changed. Strategy per pair:
 *  - The order is learned: if an LSB is followed by its MSB within the
 *    timeout, the pair is treated as LSB-first from then on.
 *  - The first half is held for up to `timeoutMs`. When the second half
 *    arrives the combined value is emitted immediately; when the timer
 *    expires the held half is combined with the last known other half.
 * Non-registered CCs pass straight through.
 */
import type { MidiMessage } from '../../core/types';
import { realScheduler, type Scheduler } from '../util/scheduler';

interface PairState {
  channel: number;
  msbNum: number;
  lsbNum: number;
  msb: number;
  lsb: number;
  pending: 'msb' | 'lsb' | null;
  pendingMsg: MidiMessage | null;
  timer: unknown;
  order: 'msb-first' | 'lsb-first' | 'unknown';
}

export class Cc14Pairer {
  private pairs = new Map<string, PairState>(); // key ch:msb
  private byLsb = new Map<string, PairState>(); // key ch:lsb

  constructor(private emit: (m: MidiMessage) => void, private timeoutMs = 8, private sched: Scheduler = realScheduler) {}

  /** Register a pair; channel -1 registers all 16 channels. */
  addPair(channel: number, msbNum: number, lsbNum = msbNum + 32): void {
    const chans = channel < 0 ? [...Array(16).keys()] : [channel];
    for (const ch of chans) {
      const k = `${ch}:${msbNum}`;
      if (this.pairs.has(k)) continue;
      const st: PairState = { channel: ch, msbNum, lsbNum, msb: 0, lsb: 0, pending: null, pendingMsg: null, timer: null, order: 'unknown' };
      this.pairs.set(k, st);
      this.byLsb.set(`${ch}:${lsbNum}`, st);
    }
  }

  clearPairs(): void {
    for (const st of this.pairs.values()) if (st.timer) this.sched.clearTimeout(st.timer);
    this.pairs.clear();
    this.byLsb.clear();
  }

  hasPairs(): boolean { return this.pairs.size > 0; }

  /** Feed any message; returns true if it was consumed as half of a 14-bit pair. */
  push(m: MidiMessage): boolean {
    if (m.type !== 'cc' || m.hiRes) { this.emit(m); return false; }
    const msbSt = this.pairs.get(`${m.channel}:${m.number}`);
    const lsbSt = msbSt ? undefined : this.byLsb.get(`${m.channel}:${m.number}`);
    const st = msbSt ?? lsbSt;
    if (!st) { this.emit(m); return false; }
    const half: 'msb' | 'lsb' = msbSt ? 'msb' : 'lsb';
    if (half === 'msb') st.msb = m.value & 0x7f; else st.lsb = m.value & 0x7f;

    if (st.pending && st.pending !== half) {
      // second half arrived in time: the pending half leads
      st.order = st.pending === 'msb' ? 'msb-first' : 'lsb-first';
      this.flush(st, m);
      return true;
    }
    if (st.pending === half) this.flush(st, st.pendingMsg!); // same half twice: flush the older one

    const trailing = st.order === 'msb-first' ? 'lsb' : st.order === 'lsb-first' ? 'msb' : null;
    if (half === trailing) {
      // trailing half alone (e.g. fine-only change): combine with the last leading half now
      this.flush(st, m);
    } else {
      st.pending = half;
      st.pendingMsg = m;
      st.timer = this.sched.setTimeout(() => { st.timer = null; if (st.pending) this.flush(st, st.pendingMsg!); }, this.timeoutMs);
    }
    return true;
  }

  private flush(st: PairState, src: MidiMessage) {
    if (st.timer) { this.sched.clearTimeout(st.timer); st.timer = null; }
    st.pending = null;
    st.pendingMsg = null;
    this.emit({ ...src, type: 'cc', number: st.msbNum, value: (st.msb << 7) | st.lsb, hiRes: true });
  }

  dispose(): void { this.clearPairs(); }
}
