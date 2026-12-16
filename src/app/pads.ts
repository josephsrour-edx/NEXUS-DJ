/**
 * Performance pads: 8 pads per deck whose meaning depends on the deck's pad
 * mode. Registers deck.N.pad.K, deck.N.shift_pad.K and deck.N.pad_mode.<mode>.
 */
import type { CuePoint, DeckId, IAudioEngine, IControlRegistry, PadMode, UiSettings } from '../core/types';
import { DECK_IDS } from '../core/types';
import { button } from '../core/controls';

export const PAD_MODES: PadMode[] = ['hotcue', 'savedloop', 'roll', 'sampler', 'slicer', 'beatjump', 'keyshift', 'custom'];
export const ROLL_SIZES = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8];
export const JUMP_BEATS = [-1, -2, -4, -8, 1, 2, 4, 8];
export const KEY_SHIFTS = [1, 2, 3, 4, -1, -2, -3, 0];
export const DEFAULT_CUSTOM_PADS = ['loop_in', 'loop_out', 'reloop', 'loop_exit', 'loop_halve', 'loop_double', 'beatjump_back', 'beatjump_fwd'];

export interface PadInfo { label: string; color?: string | null; lit?: boolean }

export interface PadsHost {
  engine: IAudioEngine;
  controls: IControlRegistry;
  getUi(): UiSettings;
  setUi(p: Partial<UiSettings>): void;
  /** deck.N.<name> ids for custom mode, per deck; persisted by the app */
  getCustom(deck: DeckId): string[];
}

const fmtBeats = (b: number) => (b < 1 ? `1/${Math.round(1 / b)}` : String(b));

export class Pads {
  private slicer: ({ start: number; secPerBeat: number; held: number; wasSlip: boolean } | null)[] = [null, null, null, null];
  private dispose: (() => void)[] = [];

  constructor(private h: PadsHost) {
    for (const d of DECK_IDS) {
      const n = d + 1;
      for (let k = 0; k < 8; k++) {
        this.dispose.push(h.controls.register(button(`deck.${n}.pad.${k + 1}`, `Deck ${n} pad ${k + 1}`, 'pads', (down) => this.press(d, k, down, false), () => (this.info(d, k)?.lit ? 1 : 0))));
        this.dispose.push(h.controls.register(button(`deck.${n}.shift_pad.${k + 1}`, `Deck ${n} shift pad ${k + 1}`, 'pads', (down) => this.press(d, k, down, true))));
      }
      for (const m of PAD_MODES) {
        this.dispose.push(h.controls.register(button(`deck.${n}.pad_mode.${m}`, `Deck ${n} pad mode ${m}`, 'pads', () => this.setMode(d, m), () => (this.mode(d) === m ? 1 : 0), 'trigger')));
      }
    }
  }

  mode(d: DeckId): PadMode { return this.h.getUi().padMode?.[d] ?? 'hotcue'; }

  setMode(d: DeckId, m: PadMode) {
    const pm = [...(this.h.getUi().padMode ?? ['hotcue', 'hotcue', 'hotcue', 'hotcue'])] as PadMode[];
    pm[d] = m;
    this.h.setUi({ padMode: pm });
  }

  /** sampler slot for a deck pad: decks 1/3 → slots 1-8, decks 2/4 → slots 9-16 */
  samplerSlot(d: DeckId, k: number) { return (d % 2) * 8 + k; }

  private savedLoops(d: DeckId): CuePoint[] {
    return this.h.engine.decks[d].getCues().filter((c) => c.kind === 'loop').sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99) || a.sec - b.sec);
  }
  private savedLoopAt(d: DeckId, k: number): CuePoint | undefined {
    const loops = this.savedLoops(d);
    const bySlot = loops.find((c) => c.slot === k);
    if (bySlot) return bySlot;
    // loops saved without a slot fill the pads that no slotted loop uses, in time order
    const free = [...Array(8).keys()].filter((i) => !loops.some((c) => c.slot === i));
    const idx = free.indexOf(k);
    return idx >= 0 ? loops.filter((c) => c.slot === undefined)[idx] : undefined;
  }

  press(d: DeckId, k: number, down: boolean, shift: boolean) {
    const deck = this.h.engine.decks[d];
    const st = deck.getState();
    switch (this.mode(d)) {
      case 'hotcue':
        if (shift) { if (down) deck.deleteHotCue(k); } else deck.hotCue(k, down);
        return;
      case 'savedloop': {
        if (!down) return;
        const c = this.savedLoopAt(d, k);
        if (shift) { if (c) deck.deleteCue(c.id); return; }
        if (c) deck.jumpToCue(c.id);
        else if (st.loop.active) deck.saveLoop(k);
        return;
      }
      case 'roll':
        deck.loopRoll(ROLL_SIZES[k] * (shift ? 2 : 1), down);
        return;
      case 'sampler': {
        const s = this.samplerSlot(d, k);
        if (shift) { if (down) this.h.engine.sampler.stop(s); } else this.h.engine.sampler.trigger(s, down);
        return;
      }
      case 'beatjump':
        if (down) deck.beatJump(JUMP_BEATS[k] * (shift ? 4 : 1));
        return;
      case 'keyshift':
        // pads set an absolute key shift (±1..4 semitones); pad 8 (or shift) resets
        if (down) deck.setKeyShift(shift ? 0 : KEY_SHIFTS[k]);
        return;
      case 'slicer':
        this.slice(d, k, down);
        return;
      case 'custom': {
        const name = this.h.getCustom(d)[k];
        if (name) this.h.controls.dispatch(`deck.${d + 1}.${name}`, { value: down ? 1 : 0, source: 'ui' });
        return;
      }
    }
  }

  private slice(d: DeckId, k: number, down: boolean) {
    const deck = this.h.engine.decks[d];
    const st = deck.getState();
    let s = this.slicer[d];
    if (down) {
      if (!s) {
        const grid = deck.getBeatGrid();
        const bpm = st.originalBpm ?? grid?.anchors[0]?.bpm;
        if (!bpm || !grid) return;
        const spb = 60 / bpm;
        const a = grid.anchors[0];
        const beat = Math.floor((st.position - a.sec) / spb + 1e-6);
        const bpb = grid.beatsPerBar || 4;
        const barBeat = beat - ((((beat + a.beatIndex - grid.downbeatPhase) % bpb) + bpb) % bpb);
        s = this.slicer[d] = { start: a.sec + barBeat * spb, secPerBeat: spb, held: 0, wasSlip: st.slip };
        deck.setSlip(true);
      } else if (s.held > 0) {
        deck.loopRoll(1, false);
      }
      s.held++;
      deck.seek(s.start + k * s.secPerBeat);
      deck.loopRoll(1, true);
    } else if (s) {
      s.held = Math.max(0, s.held - 1);
      if (s.held === 0) {
        deck.loopRoll(1, false);
        if (!s.wasSlip) deck.setSlip(false);
        this.slicer[d] = null;
      }
    }
  }

  info(d: DeckId, k: number): PadInfo | null {
    const deck = this.h.engine.decks[d];
    switch (this.mode(d)) {
      case 'hotcue': {
        const c = deck.getCues().find((x) => x.kind !== 'memory' && x.slot === k && x.kind === 'hot');
        return c ? { label: c.label || String.fromCharCode(65 + k), color: c.color, lit: true } : { label: String.fromCharCode(65 + k), color: null, lit: false };
      }
      case 'savedloop': {
        const c = this.savedLoopAt(d, k);
        return c ? { label: c.label || `Loop ${k + 1}`, color: c.color, lit: true } : { label: 'Save', color: null, lit: false };
      }
      case 'roll': {
        const st = deck.getState();
        const lit = st.loop.active && st.loop.roll && st.loop.beats !== null && Math.abs(st.loop.beats - ROLL_SIZES[k]) < 1e-6;
        return { label: fmtBeats(ROLL_SIZES[k]), color: '#2fa8ff', lit };
      }
      case 'sampler': {
        const slot = this.h.engine.sampler.getSlots()[this.samplerSlot(d, k)];
        return slot ? { label: slot.name ?? `S${slot.slot + 1}`, color: slot.loaded ? slot.color : null, lit: slot.playing } : null;
      }
      case 'beatjump': return { label: `${JUMP_BEATS[k] > 0 ? '+' : ''}${JUMP_BEATS[k]}`, color: '#ffb02e', lit: false };
      case 'keyshift': return { label: KEY_SHIFTS[k] === 0 ? 'Reset' : `${KEY_SHIFTS[k] > 0 ? '+' : ''}${KEY_SHIFTS[k]}`, color: '#3ddc84', lit: deck.getState().keyShift === KEY_SHIFTS[k] && KEY_SHIFTS[k] !== 0 };
      case 'slicer': return { label: `${k + 1}`, color: '#d36bff', lit: false };
      case 'custom': return { label: (this.h.getCustom(d)[k] ?? '—').replace(/_/g, ' '), color: '#888', lit: false };
    }
  }

  destroy() { for (const f of this.dispose) f(); }
}
