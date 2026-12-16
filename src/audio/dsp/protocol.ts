/**
 * Main thread ⇄ deck worklet protocol. Shared by deck.ts (main) and
 * deck.worklet.ts (audio thread). Pure data — no DOM.
 */
import type { JogMode, StemPcm } from '../../core/types';

/** Indices into the published state Float64Array (SAB or posted copy). */
export const S = {
  SEQ: 0, // seqlock counter (even = stable) — only meaningful in SAB mode
  POS: 1, // source frames (audible transport position)
  SPEED: 2, // source frames per output frame (signed, incl. ramps/scratch)
  PLAYING: 3, // 1 = transport wants to play (motor target)
  MOTOR: 4, // 0..1 motor ramp (brake/start)
  FRAME: 5, // context frame at which POS was valid
  SHADOW: 6, // slip shadow position (frames) or -1
  LOOP_ACTIVE: 7,
  LOOP_IN: 8,
  LOOP_OUT: 9,
  LENGTH: 10,
  SRC_RATE: 11,
  ENDED: 12, // count of end-of-track stops
  RENDER_MS: 13, // accumulated process() wall time (ms) since start
  QUANTA: 14, // number of process() calls
  STRETCH: 15, // 1 if the time-stretch renderer is audible
  CLIP: 16, // output peak over the last publish interval
  STEMS: 17, // 1 if stems are attached in the worklet
  COUNT: 18,
} as const;

export type DeckCommand =
  | { t: 'load'; L: Float32Array; R: Float32Array; length: number; sampleRate: number; posSec?: number }
  | { t: 'unload'; returnPcm: boolean }
  | { t: 'state-sab'; sab: SharedArrayBuffer }
  | { t: 'transport'; play?: boolean; seekSec?: number; seekRelSec?: number; instant?: boolean }
  | { t: 'tempo'; rate: number }
  | { t: 'reverse'; on: boolean }
  | { t: 'keylock'; on: boolean }
  | { t: 'keyshift'; semitones: number }
  | { t: 'loop'; inSec: number; outSec: number; active: boolean; jumpInside?: boolean }
  | { t: 'loop-exit' }
  | { t: 'brake'; sec: number }
  | { t: 'spinback'; sec: number }
  | { t: 'start-time'; sec: number }
  | { t: 'stop-time'; sec: number }
  | { t: 'jog-mode'; mode: JogMode }
  | { t: 'jog-touch'; on: boolean }
  | { t: 'jog-turn'; revs: number }
  | { t: 'jog-search'; revs: number }
  | { t: 'slip'; on: boolean }
  | { t: 'slip-hold'; on: boolean } // force slip shadow (roll/censor) regardless of slip mode
  | { t: 'slip-return' }
  | { t: 'censor'; on: boolean }
  /** Stems for the loaded track (null = drop). `trackLength` guards against a stale track. */
  | { t: 'stems'; stems: StemPcm | null }
  /** Target gains, STEM_NAMES order (vocals, drums, bass, melody), 0..1. */
  | { t: 'stem-gains'; g: number[] };

export type DeckReply =
  | { t: 'state'; s: Float64Array }
  | { t: 'pcm'; L: Float32Array | null; R: Float32Array | null; length: number; sampleRate: number };
