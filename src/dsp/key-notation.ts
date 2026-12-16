import type { KeyNotation, MusicalKey } from '../core/types';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Conventional DJ-software spellings. */
const MAJOR_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];

/** Camelot wheel position: number 1..12 and letter A (minor) / B (major). */
export function camelot(key: MusicalKey): { num: number; letter: 'A' | 'B' } {
  const relMajor = key.mode === 'major' ? key.tonic : (key.tonic + 3) % 12;
  const num = (((relMajor * 7) % 12) + 7) % 12 + 1;
  return { num, letter: key.mode === 'major' ? 'B' : 'A' };
}

function fromCamelot(num: number, letter: 'A' | 'B'): MusicalKey {
  // inverse of camelot(): relMajor * 7 ≡ num - 8 (mod 12); 7⁻¹ ≡ 7 (mod 12)
  const relMajor = ((((num - 8) % 12) + 12) % 12 * 7) % 12;
  return letter === 'B' ? { tonic: relMajor, mode: 'major' } : { tonic: (relMajor + 9) % 12, mode: 'minor' };
}

export function formatKey(key: MusicalKey | null | undefined, notation: KeyNotation = 'camelot'): string {
  if (!key) return '';
  const c = camelot(key);
  switch (notation) {
    case 'camelot': return `${c.num}${c.letter}`;
    case 'openkey': return `${((c.num - 8 + 12) % 12) + 1}${key.mode === 'major' ? 'd' : 'm'}`;
    case 'musical': return key.mode === 'major' ? MAJOR_NAMES[key.tonic] : `${MINOR_NAMES[key.tonic]}m`;
  }
}

const LETTER: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/**
 * Parses Camelot ("8A", "08B"), Open Key ("1m", "6d") and musical notation
 * ("Am", "C#m", "Db", "Ebmaj", "F# minor", "B♭ min", "Gmin", "A major").
 * Returns null if not recognised.
 */
export function parseKey(text: string | null | undefined): MusicalKey | null {
  if (!text) return null;
  const s = text.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  let m = /^0?(1[0-2]|[1-9])\s*([ABab])$/.exec(s);
  if (m) return fromCamelot(Number(m[1]), m[2].toUpperCase() as 'A' | 'B');
  m = /^0?(1[0-2]|[1-9])\s*([dmDM])$/.exec(s);
  if (m) {
    const num = ((Number(m[1]) - 1 + 7) % 12) + 1; // open key -> camelot number
    return fromCamelot(num, m[2].toLowerCase() === 'd' ? 'B' : 'A');
  }
  m = /^([A-Ga-g])\s*(#|b|is|es)?\s*(.*)$/.exec(s);
  if (!m) return null;
  let tonic = LETTER[m[1].toLowerCase()];
  const acc = m[2];
  if (acc === '#' || acc === 'is') tonic += 1;
  else if (acc === 'b' || acc === 'es') tonic -= 1;
  tonic = ((tonic % 12) + 12) % 12;
  const rest = m[3].trim().toLowerCase();
  let mode: MusicalKey['mode'];
  if (rest === '' || /^(maj|major|dur|ma|M)$/.test(rest) || m[3].trim() === 'M') mode = 'major';
  else if (/^(m|min|minor|moll|mi|-)$/.test(rest)) mode = 'minor';
  else return null;
  return { tonic, mode };
}

/**
 * Harmonic-mixing compatibility (Camelot rules): same key, ±1 step on the
 * wheel with the same letter, or the relative major/minor (same number).
 */
export function isKeyCompatible(a: MusicalKey | null | undefined, b: MusicalKey | null | undefined): boolean {
  if (!a || !b) return false;
  const ca = camelot(a), cb = camelot(b);
  if (ca.num === cb.num) return true; // same key or relative
  if (ca.letter !== cb.letter) return false;
  const d = (((ca.num - cb.num) % 12) + 12) % 12;
  return d === 1 || d === 11;
}

/** Transpose by semitones (e.g. key shift / pitch change). */
export function transposeKey(key: MusicalKey, semitones: number): MusicalKey {
  return { tonic: ((((key.tonic + Math.round(semitones)) % 12) + 12) % 12), mode: key.mode };
}

/** Key shift implied by a playback-rate change without key lock. */
export function rateToSemitones(rate: number): number {
  return 12 * Math.log2(rate);
}

export { SHARP_NAMES };
