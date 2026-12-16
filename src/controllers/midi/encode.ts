/** Build outgoing MIDI bytes (feedback / LEDs / motor faders). Pure. */
import type { MidiMatch } from '../../core/types';

const clamp7 = (v: number) => Math.max(0, Math.min(127, Math.round(v)));
const clamp14 = (v: number) => Math.max(0, Math.min(16383, Math.round(v)));

/**
 * Encode a value for a MidiMatch target.
 * `value` is a raw value: 0..127 for note/cc/program, 0..16383 for cc14/pitchbend.
 * Channel -1 (any) is sent on channel 0.
 */
export function encodeMidi(match: MidiMatch, value: number): number[][] {
  const ch = (match.channel < 0 ? 0 : match.channel) & 0x0f;
  switch (match.type) {
    case 'note': {
      const v = clamp7(value);
      // Note-on with velocity 0 is the conventional LED-off message (also works with running status).
      return [[0x90 | ch, match.number & 0x7f, v]];
    }
    case 'cc': return [[0xb0 | ch, match.number & 0x7f, clamp7(value)]];
    case 'cc14': {
      const v = clamp14(value);
      const lsb = match.lsbNumber ?? match.number + 32;
      return [[0xb0 | ch, match.number & 0x7f, v >> 7], [0xb0 | ch, lsb & 0x7f, v & 0x7f]];
    }
    case 'pitchbend': {
      const v = clamp14(value);
      return [[0xe0 | ch, v & 0x7f, v >> 7]];
    }
    case 'program': return [[0xc0 | ch, clamp7(value)]];
  }
}

/** Normalised 0..1 value → raw range for the match type. */
export function rawMax(match: MidiMatch): number {
  return match.type === 'cc14' || match.type === 'pitchbend' ? 16383 : 127;
}

/**
 * Validate raw bytes for sendMidi: one or more complete messages, no running
 * status (Web MIDI `send()` rejects it), sysex framed by F0..F7.
 */
export function isValidMidiBytes(bytes: number[]): boolean {
  const lenOf = (st: number): number => {
    if (st < 0xf0) return [2, 2, 2, 2, 1, 1, 2][(st >> 4) - 8];
    return ({ 0xf1: 1, 0xf2: 2, 0xf3: 1 } as Record<number, number>)[st] ?? 0;
  };
  if (bytes.length === 0) return false;
  let i = 0;
  while (i < bytes.length) {
    const st = bytes[i];
    if (!Number.isInteger(st) || st < 0x80 || st > 0xff || st === 0xf7) return false;
    if (st === 0xf0) {
      const end = bytes.indexOf(0xf7, i + 1);
      if (end < 0) return false;
      for (let k = i + 1; k < end; k++) if (!(bytes[k] >= 0 && bytes[k] < 0x80)) return false;
      i = end + 1;
      continue;
    }
    const n = lenOf(st);
    for (let k = 1; k <= n; k++) { const b = bytes[i + k]; if (b === undefined || !Number.isInteger(b) || b < 0 || b >= 0x80) return false; }
    i += 1 + n;
  }
  return true;
}
