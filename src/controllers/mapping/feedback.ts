/**
 * Output queue for LED / value feedback: dedupe (never resend an identical
 * message for the same output) + rate limiting (latest value wins, at most
 * `maxPerFlush` messages every `minIntervalMs`).
 */
import { realScheduler, type Scheduler } from '../util/scheduler';

export interface FeedbackQueueOptions {
  minIntervalMs?: number;
  maxPerFlush?: number;
  sched?: Scheduler;
}

export class FeedbackQueue<P> {
  private lastSent = new Map<string, string>();
  private pending = new Map<string, { payload: P; sig: string }>();
  private timer: unknown = null;
  private lastFlush = -Infinity;
  private readonly minInterval: number;
  private readonly maxPerFlush: number;
  private readonly sched: Scheduler;
  sentCount = 0;
  droppedDuplicates = 0;

  constructor(private send: (payload: P) => void, o: FeedbackQueueOptions = {}) {
    this.minInterval = o.minIntervalMs ?? 10;
    this.maxPerFlush = o.maxPerFlush ?? 32;
    this.sched = o.sched ?? realScheduler;
  }

  /** Queue `payload` for output `key`; `sig` is its dedupe signature (e.g. bytes joined). */
  push(key: string, payload: P, sig: string): void {
    if (this.lastSent.get(key) === sig && !this.pending.has(key)) { this.droppedDuplicates++; return; }
    this.pending.delete(key); // re-insert so ordering follows recency
    this.pending.set(key, { payload, sig });
    this.schedule();
  }

  /** Forget dedupe state so the next push for every key is sent (device reconnect / re-init). */
  invalidate(): void { this.lastSent.clear(); }

  private schedule() {
    if (this.timer !== null) return;
    const wait = Math.max(0, this.lastFlush + this.minInterval - this.sched.now());
    this.timer = this.sched.setTimeout(() => { this.timer = null; this.flush(); }, wait);
  }

  flush(): void {
    this.lastFlush = this.sched.now();
    let n = 0;
    for (const [key, { payload, sig }] of this.pending) {
      if (n >= this.maxPerFlush) break;
      this.pending.delete(key);
      if (this.lastSent.get(key) === sig) { this.droppedDuplicates++; continue; }
      this.lastSent.set(key, sig);
      try { this.send(payload); } catch (e) { console.warn('[controllers] feedback send failed', e); }
      this.sentCount++;
      n++;
    }
    if (this.pending.size > 0) this.schedule();
  }

  dispose(): void {
    if (this.timer !== null) this.sched.clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }
}
