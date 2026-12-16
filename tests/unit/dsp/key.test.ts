import { describe, expect, it } from 'vitest';
import { decimate } from '../../../src/dsp/filters';
import { chromagram, detectKey } from '../../../src/dsp/key';
import { camelot, formatKey, isKeyCompatible, parseKey, transposeKey } from '../../../src/dsp/key-notation';
import { chordTrack } from './signals';

const maj = (r: number) => [r, r + 4, r + 7];
const min = (r: number) => [r, r + 3, r + 7];

function key(chords: number[][], tuningCents = 0) {
  const { x, sr } = chordTrack(chords, { tuningCents });
  const d = decimate(x, sr, 11025);
  const c = chromagram(d.y, d.sr);
  return { ...detectKey(c.chroma), tuning: c.tuningCents };
}

describe('key detection (synthesised chords with 6 harmonics)', () => {
  for (let tonic = 0; tonic < 12; tonic++) {
    const r = 60 + tonic;
    it(`${formatKey({ tonic, mode: 'major' }, 'musical')} major: I-IV-V-I, I-vi-IV-V and the tonic triad`, () => {
      for (const prog of [[maj(r), maj(r + 5), maj(r + 7), maj(r)], [maj(r), min(r + 9), maj(r + 5), maj(r + 7)], [maj(r)]]) {
        expect(key(prog, 20).key).toEqual({ tonic, mode: 'major' });
      }
    });
    it(`${formatKey({ tonic, mode: 'minor' }, 'musical')}: i-iv-V-i and the tonic triad`, () => {
      for (const prog of [[min(r), min(r + 5), maj(r + 7), min(r)], [min(r)]]) {
        expect(key(prog, -15).key).toEqual({ tonic, mode: 'minor' });
      }
    });
  }

  it('aeolian i-VI-III-VII is (honestly) ambiguous with its relative major: Camelot number still correct', () => {
    // Am F C G has exactly the pitch content of C major; profiles cannot separate them.
    const k = key([min(69), maj(65), maj(60), maj(67)]);
    expect(k.key).not.toBeNull();
    expect(camelot(k.key!).num).toBe(8);
  });

  it('estimates tuning offset', () => {
    expect(key([maj(60), maj(65), maj(67)], 30).tuning).toBeCloseTo(30, -1);
    expect(key([maj(60), maj(65), maj(67)], -20).tuning).toBeCloseTo(-20, -1);
  });

  it('returns null for a flat chroma', () => {
    expect(detectKey(new Float64Array(12).fill(1)).key).toBeNull();
  });
});

describe('key notation', () => {
  it('formats Camelot / Open Key / musical', () => {
    expect(formatKey({ tonic: 0, mode: 'major' }, 'camelot')).toBe('8B');
    expect(formatKey({ tonic: 9, mode: 'minor' }, 'camelot')).toBe('8A');
    expect(formatKey({ tonic: 7, mode: 'major' }, 'camelot')).toBe('9B');
    expect(formatKey({ tonic: 11, mode: 'major' }, 'camelot')).toBe('1B');
    expect(formatKey({ tonic: 8, mode: 'minor' }, 'camelot')).toBe('1A');
    expect(formatKey({ tonic: 0, mode: 'major' }, 'openkey')).toBe('1d');
    expect(formatKey({ tonic: 9, mode: 'minor' }, 'openkey')).toBe('1m');
    expect(formatKey({ tonic: 11, mode: 'major' }, 'openkey')).toBe('6d');
    expect(formatKey({ tonic: 3, mode: 'minor' }, 'musical')).toBe('Ebm');
    expect(formatKey({ tonic: 6, mode: 'major' }, 'musical')).toBe('F#');
    expect(formatKey(null)).toBe('');
  });
  it('round-trips all 24 keys through every notation', () => {
    for (let t = 0; t < 12; t++) for (const mode of ['major', 'minor'] as const) {
      for (const n of ['camelot', 'openkey', 'musical'] as const) expect(parseKey(formatKey({ tonic: t, mode }, n))).toEqual({ tonic: t, mode });
    }
  });
  it('parses common spellings', () => {
    expect(parseKey('08A')).toEqual({ tonic: 9, mode: 'minor' });
    expect(parseKey('Db minor')).toEqual({ tonic: 1, mode: 'minor' });
    expect(parseKey('B♭ min')).toEqual({ tonic: 10, mode: 'minor' });
    expect(parseKey('F♯')).toEqual({ tonic: 6, mode: 'major' });
    expect(parseKey('Ebmaj')).toEqual({ tonic: 3, mode: 'major' });
    expect(parseKey('A major')).toEqual({ tonic: 9, mode: 'major' });
    expect(parseKey('gm')).toEqual({ tonic: 7, mode: 'minor' });
    expect(parseKey('13A')).toBeNull();
    expect(parseKey('H')).toBeNull();
    expect(parseKey('')).toBeNull();
  });
  it('compatibility: same, ±1 and relative', () => {
    const k = (s: string) => parseKey(s)!;
    expect(isKeyCompatible(k('8A'), k('8A'))).toBe(true);
    expect(isKeyCompatible(k('8A'), k('9A'))).toBe(true);
    expect(isKeyCompatible(k('8A'), k('7A'))).toBe(true);
    expect(isKeyCompatible(k('12B'), k('1B'))).toBe(true);
    expect(isKeyCompatible(k('8A'), k('8B'))).toBe(true);
    expect(isKeyCompatible(k('8A'), k('10A'))).toBe(false);
    expect(isKeyCompatible(k('8A'), k('9B'))).toBe(false);
    expect(isKeyCompatible(null, k('8A'))).toBe(false);
  });
  it('transposes', () => {
    expect(transposeKey({ tonic: 11, mode: 'minor' }, 2)).toEqual({ tonic: 1, mode: 'minor' });
    expect(transposeKey({ tonic: 0, mode: 'major' }, -1)).toEqual({ tonic: 11, mode: 'major' });
    expect(formatKey(transposeKey(parseKey('8B')!, 7))).toBe('9B');
  });
});
