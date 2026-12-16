/**
 * Cue points, CDJ cue button, hot cues (gate play), memory cues, loops,
 * loop roll, beat jump — quantize-aware. Operates on its Deck.
 */
import type { CuePoint, LoopState } from '../core/types';
import * as bg from './beatgrid';
import type { Deck } from './deck';

export const HOTCUE_COLORS = ['#e8413b', '#f08b2c', '#f2d43a', '#4fd46c', '#36c5d9', '#3a6ff2', '#9c4ff2', '#f24fb6'];
const MEMORY_COLOR = '#d0d0d0';
const LOOP_COLOR = '#f2a23a';

let idCounter = 0;
const newId = () =>
  (globalThis.crypto && 'randomUUID' in globalThis.crypto) ? globalThis.crypto.randomUUID() : `cue-${Date.now().toString(36)}-${(idCounter++).toString(36)}`;

export class DeckCues {
  private items: CuePoint[] = [];
  cuePoint = 0;
  loop: LoopState = { active: false, inSec: null, outSec: null, beats: null, roll: false };
  private gateSlot: number | null = null;
  private gateReturn = 0;
  private rollPrev: LoopState | null = null;

  constructor(private d: Deck) {}

  reset(cues: CuePoint[]): void {
    this.items = cues.map((c) => ({ ...c }));
    this.loop = { active: false, inSec: null, outSec: null, beats: null, roll: false };
    this.gateSlot = null;
    this.rollPrev = null;
  }
  list(): CuePoint[] { return this.items.map((c) => ({ ...c })); }

  private q(sec: number): number {
    const g = this.d.grid;
    return this.d.quantize && g ? bg.nearestBeatSec(g, sec) : sec;
  }
  private bpm(): number | null { return this.d.originalBpm(); }
  private changed(): void { this.d.emitCues(); }

  // ───────── main cue (CDJ semantics) ─────────
  setCuePoint(sec?: number): void {
    if (!this.d.trackId) return;
    const t = sec ?? this.q(this.d.position());
    this.cuePoint = Math.max(0, Math.min(this.d.duration, t));
    if (!this.d.wantPlay) this.d.seek(this.cuePoint);
    this.d.emitState();
  }

  cdjCue(down: boolean): void {
    const d = this.d;
    if (!d.trackId) return;
    if (down) {
      if (d.wantPlay && !d.cueing) {
        d.transport(false, this.cuePoint); // back to cue and pause
      } else if (!d.cueing) {
        const pos = d.position();
        if (Math.abs(pos - this.cuePoint) > 0.005) {
          this.cuePoint = this.q(pos); // paused elsewhere: set a new cue here
          d.seek(this.cuePoint);
          d.emitState();
        } else {
          d.transport(true, undefined, true); // preview while held
        }
      }
    } else if (d.cueing) {
      d.transport(false, this.cuePoint); // release: stop and return
    }
  }

  // ───────── hot cues ─────────
  hotSlot(slot: number): CuePoint | undefined {
    return this.items.find((c) => c.slot === slot && (c.kind === 'hot' || c.kind === 'loop'));
  }

  hotCue(slot: number, down: boolean): void {
    const d = this.d;
    if (!d.trackId || slot < 0 || slot > 7) return;
    if (!down) {
      if (this.gateSlot === slot) {
        this.gateSlot = null;
        if (d.cueing) d.transport(false, this.gateReturn); // play pressed while held → keep playing
      }
      return;
    }
    const c = this.hotSlot(slot);
    if (!c) {
      this.items.push({ id: newId(), kind: 'hot', slot, sec: this.q(d.position()), color: HOTCUE_COLORS[slot] });
      this.changed();
      return;
    }
    if (c.kind === 'loop' && c.endSec !== undefined) {
      this.setLoop(c.sec, c.endSec, true, null);
      this.jumpTo(c.sec);
      return;
    }
    if (d.wantPlay && !d.cueing) {
      this.jumpTo(c.sec);
    } else {
      // paused: gate play from the cue while held
      this.gateSlot = slot;
      this.gateReturn = c.sec;
      d.cueing = false;
      d.transport(true, c.sec);
      d.cueing = true;
      d.emitState();
    }
  }

  deleteHotCue(slot: number): void {
    const n = this.items.length;
    this.items = this.items.filter((c) => !(c.slot === slot && (c.kind === 'hot' || c.kind === 'loop')));
    if (this.items.length !== n) this.changed();
  }

  /** Jump while playing: quantized jumps keep the beat phase. */
  private jumpTo(sec: number): void {
    const d = this.d;
    const g = d.grid;
    let t = sec;
    if (d.wantPlay && d.quantize && g) t = bg.quantizedJumpTarget(g, d.position(), sec);
    d.seek(t);
  }

  addMemoryCue(): CuePoint | null {
    if (!this.d.trackId) return null;
    const c: CuePoint = { id: newId(), kind: 'memory', sec: this.q(this.d.position()), color: MEMORY_COLOR };
    this.items.push(c);
    this.changed();
    return { ...c };
  }

  jumpToCue(id: string): void {
    const c = this.items.find((x) => x.id === id);
    if (!c || !this.d.trackId) return;
    if (c.kind === 'loop' && c.endSec !== undefined) {
      this.setLoop(c.sec, c.endSec, true, null);
      this.jumpTo(c.sec);
      return;
    }
    if (!this.d.wantPlay) this.cuePoint = c.sec;
    this.jumpTo(c.sec);
  }

  deleteCue(id: string): void {
    const n = this.items.length;
    this.items = this.items.filter((c) => c.id !== id);
    if (this.items.length !== n) this.changed();
  }

  // ───────── loops ─────────
  pushLoop(): void {
    const l = this.loop;
    if (l.inSec !== null && l.outSec !== null) this.d.send({ t: 'loop', inSec: l.inSec, outSec: l.outSec, active: l.active });
  }

  private setLoop(inSec: number, outSec: number, active: boolean, beats: number | null, roll = false): void {
    if (!(outSec > inSec)) return;
    this.loop = { active, inSec, outSec, beats, roll };
    this.d.send({ t: 'loop', inSec, outSec, active, jumpInside: active });
    this.d.emitState();
  }

  loopIn(): void {
    if (!this.d.trackId) return;
    const t = this.q(this.d.position());
    if (this.loop.active) this.d.send({ t: 'loop-exit' });
    this.loop = { active: false, inSec: t, outSec: null, beats: null, roll: false };
    this.d.emitState();
  }

  loopOut(): void {
    const l = this.loop;
    if (!this.d.trackId || l.inSec === null) return;
    let out = this.q(this.d.position());
    if (out <= l.inSec + 0.001) {
      const g = this.d.grid;
      if (!g) return;
      out = bg.nextBeatSec(g, l.inSec);
    }
    const beats = this.d.grid ? Math.round(bg.loopBeats(this.d.grid, { inSec: l.inSec, outSec: out }, null) * 1000) / 1000 : null;
    this.setLoop(l.inSec, out, true, beats);
  }

  reloop(): void {
    const l = this.loop;
    if (l.inSec === null || l.outSec === null) return;
    if (l.active) { this.exitLoop(); return; }
    this.setLoop(l.inSec, l.outSec, true, l.beats);
    this.jumpTo(l.inSec);
  }

  exitLoop(): void {
    if (!this.loop.active) return;
    this.loop = { ...this.loop, active: false, roll: false };
    this.d.send({ t: 'loop-exit' });
    this.d.emitState();
  }

  autoLoop(beats: number): void {
    if (!this.d.trackId || !(beats > 0)) return;
    if (this.loop.active && this.loop.beats !== null && Math.abs(this.loop.beats - beats) < 1e-6 && !this.loop.roll) { this.exitLoop(); return; }
    const b = bg.autoLoopBounds(this.d.grid, this.d.position(), beats, this.d.quantize, this.bpm());
    this.setLoop(b.inSec, b.outSec, true, beats);
  }

  resize(factor: number): void {
    const l = this.loop;
    if (l.inSec === null || l.outSec === null) return;
    const r = bg.resizeLoop({ inSec: l.inSec, outSec: l.outSec }, factor, this.d.position());
    const beats = l.beats !== null ? l.beats * factor : null;
    this.loop = { ...l, inSec: r.bounds.inSec, outSec: r.bounds.outSec, beats };
    this.d.send({ t: 'loop', inSec: r.bounds.inSec, outSec: r.bounds.outSec, active: l.active, jumpInside: l.active });
    this.d.emitState();
  }

  move(beats: number): void {
    const l = this.loop;
    if (l.inSec === null || l.outSec === null) return;
    const m = bg.moveLoop(this.d.grid, { inSec: l.inSec, outSec: l.outSec }, beats, this.bpm());
    if (m.inSec < 0 || m.outSec > this.d.duration) return;
    const delta = m.inSec - l.inSec;
    this.loop = { ...l, inSec: m.inSec, outSec: m.outSec };
    this.d.send({ t: 'loop', inSec: m.inSec, outSec: m.outSec, active: l.active });
    if (l.active) this.d.seekRel(delta);
    this.d.emitState();
  }

  roll(beats: number, down: boolean): void {
    const d = this.d;
    if (!d.trackId) return;
    if (down) {
      if (!this.loop.roll) this.rollPrev = { ...this.loop };
      d.send({ t: 'slip-hold', on: true });
      const b = bg.autoLoopBounds(d.grid, d.position(), beats, true, this.bpm());
      this.setLoop(b.inSec, b.outSec, true, beats, true);
    } else if (this.loop.roll && this.loop.beats !== null && Math.abs(this.loop.beats - beats) < 1e-6) {
      d.send({ t: 'loop-exit' });
      d.send({ t: 'slip-hold', on: false }); // returns to the shadow playhead
      const prev = this.rollPrev;
      this.rollPrev = null;
      this.loop = prev && !prev.active ? prev : { active: false, inSec: null, outSec: null, beats: null, roll: false };
      d.emitState();
    }
  }

  saveLoop(slot?: number): CuePoint | null {
    const l = this.loop;
    if (l.inSec === null || l.outSec === null) return null;
    const c: CuePoint = { id: newId(), kind: 'loop', sec: l.inSec, endSec: l.outSec, color: LOOP_COLOR, label: l.beats ? `${l.beats} beats` : undefined };
    if (slot !== undefined) {
      this.items = this.items.filter((x) => !(x.slot === slot && (x.kind === 'hot' || x.kind === 'loop')));
      c.slot = slot;
    }
    this.items.push(c);
    this.changed();
    return { ...c };
  }

  beatJump(beats: number): void {
    const d = this.d;
    if (!d.trackId || !beats) return;
    const g = d.grid;
    const pos = d.position();
    const delta = g ? bg.beatsToSeconds(g, pos, beats) : beats * (60 / (this.bpm() || 120));
    if (this.loop.active && this.loop.inSec !== null) {
      this.move(beats); // moving inside a loop drags the loop along
      return;
    }
    if (d.wantPlay) d.seekRel(delta);
    else d.seek(pos + delta);
  }
}
