import type { MusicalKey } from '../core/types';

/**
 * Key tag parsing + a small Camelot helper local to the library (dsp owns the
 * full key tooling; this keeps library free of cross-module imports).
 */

const NOTE_BASE: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const mod12 = (n: number) => ((n % 12) + 12) % 12;

/** Camelot number (1..12) + letter (A = minor, B = major). */
export interface Camelot { num: number; letter: 'A' | 'B' }

export function keyToCamelot(k: MusicalKey): Camelot {
  // 8A = A minor (9), 8B = C major (0); each +1 step = +7 semitones.
  const ref = k.mode === 'minor' ? 9 : 0;
  const steps = mod12((k.tonic - ref) * 7); // 7 is its own inverse mod 12
  return { num: ((steps + 7) % 12) + 1, letter: k.mode === 'minor' ? 'A' : 'B' };
}

export function camelotToKey(num: number, letter: 'A' | 'B'): MusicalKey {
  const ref = letter === 'A' ? 9 : 0;
  return { tonic: mod12(ref + 7 * (num - 8)), mode: letter === 'A' ? 'minor' : 'major' };
}

export function formatKey(k: MusicalKey, notation: 'camelot' | 'openkey' | 'musical' = 'musical'): string {
  const c = keyToCamelot(k);
  if (notation === 'camelot') return `${c.num}${c.letter}`;
  if (notation === 'openkey') return `${((c.num + 4) % 12) + 1}${c.letter === 'A' ? 'm' : 'd'}`;
  const names = k.mode === 'minor' ? SHARP_NAMES : FLAT_NAMES;
  return names[k.tonic] + (k.mode === 'minor' ? 'm' : '');
}

/**
 * Parse a key tag. Accepts musical ("Am", "A minor", "C#m", "Dbmaj", "F♯ min",
 * "Bb"), Camelot ("8A", "08b") and Open Key ("1m", "6d"). Returns null for
 * empty / off-key ("o", "-") / unrecognised values.
 */
export function parseKey(input: unknown): MusicalKey | null {
  if (input && typeof input === 'object') {
    const k = input as Partial<MusicalKey>;
    if (typeof k.tonic === 'number' && (k.mode === 'major' || k.mode === 'minor')) return { tonic: mod12(k.tonic), mode: k.mode };
    return null;
  }
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (!s) return null;
  // Camelot
  let m = /^0?([1-9]|1[0-2])\s*([abAB])$/.exec(s);
  if (m) return camelotToKey(+m[1], m[2].toUpperCase() as 'A' | 'B');
  // Open Key
  m = /^0?([1-9]|1[0-2])\s*([mdMD])$/.exec(s);
  if (m) {
    const n = +m[1];
    const camelotNum = ((n + 6) % 12) + 1;
    return camelotToKey(camelotNum, m[2].toLowerCase() === 'm' ? 'A' : 'B');
  }
  // Musical
  m = /^([a-gA-G])\s*(#|b|is|es|s)?\s*(.*)$/.exec(s);
  if (!m) return null;
  let tonic = NOTE_BASE[m[1].toLowerCase()];
  const acc = m[2];
  let rest = (m[3] || '').trim();
  if (acc === '#' || acc === 'is') tonic += 1;
  else if (acc === 'es' || acc === 's') tonic -= 1;
  else if (acc === 'b') {
    // "Bb" vs "B" followed by something: an accidental "b" is always flat.
    tonic -= 1;
  }
  rest = rest.replace(/[\s.\-_]/g, '');
  const low = rest.toLowerCase();
  let mode: 'major' | 'minor';
  if (rest === '' || low === 'maj' || low === 'major' || low === 'dur' || rest === 'M' || low === 'ma') mode = 'major';
  else if (rest === 'm' || low === 'min' || low === 'minor' || low === 'moll' || low === 'mi' || low === 'mn') mode = 'minor';
  else return null;
  return { tonic: mod12(tonic), mode };
}

/**
 * Harmonic compatibility on the Camelot wheel: same key, ±1 on the same ring,
 * or the relative major/minor (same number, other letter).
 */
export function keysCompatible(a: MusicalKey | null | undefined, b: MusicalKey | null | undefined): boolean {
  if (!a || !b) return false;
  const ca = keyToCamelot(a);
  const cb = keyToCamelot(b);
  if (ca.letter === cb.letter) {
    const d = Math.abs(ca.num - cb.num);
    return d === 0 || d === 1 || d === 11;
  }
  return ca.num === cb.num;
}

/** Sort ordinal: 1A,1B,2A,2B,... (null last handled by caller). */
export function keyOrdinal(k: MusicalKey): number {
  const c = keyToCamelot(k);
  return c.num * 2 + (c.letter === 'B' ? 1 : 0);
}
