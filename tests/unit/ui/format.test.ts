import { describe, expect, it } from 'vitest';
import {
  beatsToIdSuffix, formatBeats, formatBpm, formatBytes, formatDb, formatDuration, formatKey, formatLongDuration, formatRatePct,
  formatRemaining, formatSemitones, formatTempoPct, formatTime, parseKey, wheelNumber,
} from '../../../src/ui/util/format';
import type { MusicalKey } from '../../../src/core/types';

describe('time formatting', () => {
  it('formats mm:ss.t', () => {
    expect(formatTime(0)).toBe('00:00.0');
    expect(formatTime(75.34)).toBe('01:15.3');
    expect(formatTime(3725.9)).toBe('62:05.9');
  });
  it('never shows 60 seconds after rounding', () => {
    expect(formatTime(59.99)).toBe('00:59.9');
    expect(formatTime(119.999, false)).toBe('01:59');
  });
  it('handles negatives and invalid', () => {
    expect(formatTime(-12.5)).toBe('-00:12.5');
    expect(formatTime(null)).toBe('--:--.-');
    expect(formatTime(NaN, false)).toBe('--:--');
  });
  it('remaining is negative and clamps at 0', () => {
    expect(formatRemaining(10, 70)).toBe('-01:00.0');
    expect(formatRemaining(80, 70)).toBe('00:00.0');
    expect(formatRemaining(0, 0)).toBe('--:--.-');
  });
  it('durations for the library', () => {
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(null)).toBe('');
  });
  it('long durations', () => {
    expect(formatLongDuration(59 * 60)).toBe('59 min');
    expect(formatLongDuration(3 * 3600 + 25 * 60)).toBe('3 h 25 min');
  });
});

describe('tempo formatting', () => {
  it('bpm', () => {
    expect(formatBpm(128)).toBe('128.00');
    expect(formatBpm(null)).toBe('--.--');
    expect(formatBpm(0)).toBe('--.--');
  });
  it('tempo % from fader and range', () => {
    expect(formatTempoPct(0, 10)).toBe('±0.00%');
    expect(formatTempoPct(0.5, 10)).toBe('+5.00%');
    expect(formatTempoPct(-1, 6)).toBe('-6.00%');
    expect(formatTempoPct(0.25, 100)).toBe('+25.0%');
  });
  it('rate %', () => {
    expect(formatRatePct(1)).toBe('±0.00%');
    expect(formatRatePct(1.012)).toBe('+1.20%');
    expect(formatRatePct(0.95)).toBe('-5.00%');
  });
  it('beats and id suffixes', () => {
    expect(formatBeats(0.25)).toBe('1/4');
    expect(formatBeats(1 / 32)).toBe('1/32');
    expect(formatBeats(4)).toBe('4');
    expect(formatBeats(0.75)).toBe('0.750');
    expect(formatBeats(null)).toBe('—');
    expect(beatsToIdSuffix(0.125)).toBe('1_8');
    expect(beatsToIdSuffix(16)).toBe('16');
  });
  it('misc', () => {
    expect(formatSemitones(0)).toBe('±0');
    expect(formatSemitones(-3)).toBe('-3');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatDb(-Infinity)).toBe('-∞ dB');
    expect(formatDb(3)).toBe('+3.0 dB');
  });
});

describe('key notation', () => {
  const k = (tonic: number, mode: 'major' | 'minor'): MusicalKey => ({ tonic, mode });
  it('camelot', () => {
    expect(formatKey(k(0, 'major'), 'camelot')).toBe('8B');
    expect(formatKey(k(9, 'minor'), 'camelot')).toBe('8A');
    expect(formatKey(k(7, 'major'), 'camelot')).toBe('9B');
    expect(formatKey(k(5, 'major'), 'camelot')).toBe('7B');
    expect(formatKey(k(11, 'major'), 'camelot')).toBe('1B');
    expect(formatKey(k(8, 'minor'), 'camelot')).toBe('1A');
  });
  it('open key', () => {
    expect(formatKey(k(0, 'major'), 'openkey')).toBe('1d');
    expect(formatKey(k(9, 'minor'), 'openkey')).toBe('1m');
    expect(formatKey(k(7, 'major'), 'openkey')).toBe('2d');
  });
  it('musical', () => {
    expect(formatKey(k(6, 'minor'), 'musical')).toBe('F#m');
    expect(formatKey(k(10, 'major'), 'musical')).toBe('Bb');
  });
  it('applies key shift with wrap-around', () => {
    expect(formatKey(k(11, 'major'), 'musical', 1)).toBe('C');
    expect(formatKey(k(0, 'major'), 'camelot', -5)).toBe('9B'); // C − 5 st = G major
  });
  it('null key', () => { expect(formatKey(null, 'camelot')).toBe('—'); });
  it('all 24 keys round-trip through every notation', () => {
    for (const mode of ['major', 'minor'] as const) {
      for (let t = 0; t < 12; t++) {
        for (const n of ['camelot', 'openkey', 'musical'] as const) {
          expect(parseKey(formatKey(k(t, mode), n))).toEqual(k(t, mode));
        }
      }
    }
  });
  it('wheel numbers are 1..12 and distinct per mode', () => {
    const nums = new Set<number>();
    for (let t = 0; t < 12; t++) nums.add(wheelNumber(k(t, 'major'), 'camelot'));
    expect(nums.size).toBe(12);
  });
  it('parses loose user input', () => {
    expect(parseKey(' 8a ')).toEqual(k(9, 'minor'));
    expect(parseKey('Ebm')).toEqual(k(3, 'minor'));
    expect(parseKey('C# min')).toEqual(k(1, 'minor'));
    expect(parseKey('13A')).toBeNull();
    expect(parseKey('H')).toBeNull();
  });
});
