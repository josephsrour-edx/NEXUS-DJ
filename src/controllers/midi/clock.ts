/**
 * MIDI clock OUT (24 ppqn) driven by the engine's master clock.
 *
 * Lookahead scheduling ("A Tale of Two Clocks" pattern): a coarse JS timer
 * wakes every `intervalMs` and queues all clock bytes falling inside the next
 * `lookaheadMs` with explicit Web MIDI timestamps (`MIDIOutput.send(data, t)`),
 * so the browser's MIDI backend — not the jittery JS timer — decides the exact
 * send time. Phase is aligned to the master beat: START is sent on the next
 * beat boundary, and a gentle phase-locked correction keeps ticks aligned to
 * the master's beat phase (which the engine publishes at UI rate, ≈60 Hz).
 * Residual jitter limits are documented in docs/controllers/LIMITATIONS.md.
 */
import { realScheduler, type Scheduler } from '../util/scheduler';
import { MIDI_CLOCK, MIDI_START, MIDI_STOP } from './parser';

export interface ClockSource { bpm: number; beatPhase: number }

export interface MidiClockOptions {
  send: (bytes: number[], timestampMs: number) => void;
  getClock: () => ClockSource | null;
  sched?: Scheduler;
  lookaheadMs?: number;
  intervalMs?: number;
  /** Fraction of the measured phase error corrected per wake-up (0..1). */
  phaseGain?: number;
}

export class MidiClockOut {
  private timer: unknown = null;
  private running = false; // START sent
  private nextTick = 0;
  private readonly sched: Scheduler;
  private readonly lookahead: number;
  private readonly interval: number;
  private readonly gain: number;
  ticksSent = 0;

  constructor(private o: MidiClockOptions) {
    this.sched = o.sched ?? realScheduler;
    this.lookahead = o.lookaheadMs ?? 100;
    this.interval = o.intervalMs ?? 25;
    this.gain = o.phaseGain ?? 0.25;
  }

  get active(): boolean { return this.timer !== null; }
  get transportRunning(): boolean { return this.running; }

  start(): void {
    if (this.timer !== null) return;
    this.timer = this.sched.setTimeout(() => this.wake(), 0);
  }

  stop(): void {
    if (this.timer !== null) this.sched.clearTimeout(this.timer);
    this.timer = null;
    if (this.running) this.o.send([MIDI_STOP], this.sched.now());
    this.running = false;
  }

  /** One scheduler pass (public for tests). */
  wake(): void {
    const now = this.sched.now();
    const clk = this.o.getClock();
    if (!clk || !(clk.bpm > 0) || !Number.isFinite(clk.bpm)) {
      if (this.running) { this.o.send([MIDI_STOP], now); this.running = false; }
    } else {
      const beatMs = 60000 / clk.bpm;
      const tickMs = beatMs / 24;
      const phase = ((clk.beatPhase % 1) + 1) % 1;
      if (!this.running) {
        const toBeat = phase === 0 ? 0 : (1 - phase) * beatMs;
        this.nextTick = now + toBeat;
        this.o.send([MIDI_START], this.nextTick);
        this.running = true;
      } else {
        // ideal time of the next tick according to the master's phase
        const ticksIn = phase * 24;
        const ideal = now + (Math.ceil(ticksIn) - ticksIn) * tickMs;
        let err = (ideal - this.nextTick) % tickMs;
        if (err > tickMs / 2) err -= tickMs;
        if (err < -tickMs / 2) err += tickMs;
        if (Math.abs(err) > 0.5) this.nextTick += err * this.gain;
        if (this.nextTick < now) this.nextTick = now; // never schedule in the past
      }
      const horizon = now + this.lookahead;
      while (this.nextTick < horizon) {
        this.o.send([MIDI_CLOCK], this.nextTick);
        this.ticksSent++;
        this.nextTick += tickMs;
      }
    }
    if (this.timer !== null) this.timer = this.sched.setTimeout(() => this.wake(), this.interval);
  }
}
