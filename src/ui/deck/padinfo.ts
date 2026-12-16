/** Pure: what each performance pad shows in each mode (unit-tested). */
import type { CuePoint, DeckState, PadMode, SamplerSlotState } from '../../core/types';
import { formatBeats } from '../util/format';

export interface PadInfo { label: string; color: string | null; lit: boolean; sub?: string }

export const PAD_MODES: { mode: PadMode; label: string; short: string }[] = [
  { mode: 'hotcue', label: 'Hot Cue', short: 'HOT CUE' },
  { mode: 'savedloop', label: 'Saved Loop', short: 'LOOP' },
  { mode: 'roll', label: 'Beat Loop Roll', short: 'ROLL' },
  { mode: 'sampler', label: 'Sampler', short: 'SAMPLER' },
  { mode: 'slicer', label: 'Slicer', short: 'SLICER' },
  { mode: 'beatjump', label: 'Beat Jump', short: 'JUMP' },
  { mode: 'keyshift', label: 'Key Shift', short: 'KEY' },
  { mode: 'custom', label: 'Custom', short: 'USER' },
];

export const ROLL_BEATS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8];
export const JUMP_BEATS = [-1, 1, -2, 2, -4, 4, -8, 8];
export const KEY_STEPS = [1, 2, 3, 4, -1, -2, -3, -4];

export const MODE_COLOURS: Record<PadMode, string> = {
  hotcue: '#3fa9ff', savedloop: '#ff9d1c', roll: '#29d3c2', sampler: '#c06bff',
  slicer: '#ff4f81', beatjump: '#9ad13d', keyshift: '#ffd23f', custom: '#9aa6b8',
};

/** Sampler bank used by pads: decks 1/3 → slots 1-8, decks 2/4 → slots 9-16. */
export function samplerSlotForPad(deck: number, pad: number): number {
  return (deck % 2) * 8 + pad;
}

/**
 * @param pad 0..7
 * @param slices current slice index (0..7) when slicer mode is playing, else null
 */
export function padInfo(mode: PadMode, deck: number, pad: number, state: DeckState | null, cues: CuePoint[], samples: SamplerSlotState[] | null): PadInfo {
  switch (mode) {
    case 'hotcue': {
      const c = cues.find((q) => (q.kind === 'hot' || q.kind === 'loop') && q.slot === pad);
      if (!c) return { label: String.fromCharCode(65 + pad), color: null, lit: false, sub: 'empty' };
      return { label: String.fromCharCode(65 + pad), sub: c.label || (c.kind === 'loop' ? 'loop' : ''), color: c.color, lit: true };
    }
    case 'savedloop': {
      const loops = cues.filter((q) => q.kind === 'loop').sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99) || a.sec - b.sec);
      const c = loops.find((q) => q.slot === pad) ?? loops.filter((q) => q.slot == null)[pad - loops.filter((q) => q.slot != null).length];
      if (!c) return { label: `L${pad + 1}`, color: null, lit: false, sub: 'empty' };
      const active = !!state?.loop.active && state.loop.inSec != null && Math.abs(state.loop.inSec - c.sec) < 1e-3;
      return { label: `L${pad + 1}`, sub: active ? 'active' : c.label || '', color: c.color, lit: true };
    }
    case 'roll': {
      const b = ROLL_BEATS[pad];
      const on = !!state?.loop.active && state.loop.roll && state.loop.beats != null && Math.abs(state.loop.beats - b) < 1e-6;
      return { label: formatBeats(b), color: MODE_COLOURS.roll, lit: on };
    }
    case 'sampler': {
      const s = samples?.[samplerSlotForPad(deck, pad)];
      if (!s?.loaded) return { label: `S${samplerSlotForPad(deck, pad) + 1}`, color: null, lit: false, sub: 'empty' };
      return { label: `S${samplerSlotForPad(deck, pad) + 1}`, sub: s.name ?? '', color: s.color || MODE_COLOURS.sampler, lit: s.playing };
    }
    case 'slicer': {
      return { label: String(pad + 1), color: MODE_COLOURS.slicer, lit: false };
    }
    case 'beatjump': {
      const b = JUMP_BEATS[pad];
      return { label: `${b > 0 ? '+' : '−'}${Math.abs(b)}`, color: MODE_COLOURS.beatjump, lit: false, sub: 'beats' };
    }
    case 'keyshift': {
      const k = KEY_STEPS[pad];
      return { label: `${k > 0 ? '+' : '−'}${Math.abs(k)}`, color: MODE_COLOURS.keyshift, lit: !!state && state.keyShift === k, sub: 'st' };
    }
    default:
      return { label: `C${pad + 1}`, color: MODE_COLOURS.custom, lit: false };
  }
}

/** Generic hot-cue palette (16 colours). */
export const CUE_PALETTE = [
  '#e8373e', '#ff6a1f', '#ffb21f', '#ffe14d', '#9ad13d', '#2fcf5e', '#20c9a6', '#22c3e6',
  '#2f8bff', '#4d5cff', '#8a4dff', '#c84dff', '#ff4fd1', '#ff4f81', '#d9d9d9', '#8f9bb3',
];
