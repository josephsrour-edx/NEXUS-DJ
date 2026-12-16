/** Source matching between raw messages and MidiMatch definitions. Pure. */
import type { MidiMatch, MidiMessage } from '../../core/types';

/** Normalised source type of an incoming message, or null if it can never drive a mapping. */
export function sourceTypeOf(m: MidiMessage): MidiMatch['type'] | null {
  switch (m.type) {
    case 'noteon':
    case 'noteoff': return 'note';
    case 'cc': return m.hiRes ? 'cc14' : 'cc';
    case 'pitchbend': return 'pitchbend';
    case 'program': return 'program';
    default: return null;
  }
}

export function midiMatches(match: MidiMatch, m: MidiMessage): boolean {
  const t = sourceTypeOf(m);
  if (t !== match.type) return false;
  if (match.channel >= 0 && match.channel !== m.channel) return false;
  if (t === 'pitchbend') return true;
  if (t === 'program') return match.number < 0 || match.number === m.number;
  return match.number === m.number;
}

/** Stable key for a match (channel -1 kept as wildcard). */
export function matchKey(match: MidiMatch): string {
  const num = match.type === 'pitchbend' ? -1 : match.number;
  return `${match.type}:${match.channel}:${num}`;
}

/** Keys under which a message may be indexed: exact channel and any-channel. */
export function messageKeys(m: MidiMessage): string[] {
  const t = sourceTypeOf(m);
  if (!t) return [];
  const num = t === 'pitchbend' ? -1 : m.number;
  const keys = [`${t}:${m.channel}:${num}`, `${t}:-1:${num}`];
  if (t === 'program') keys.push(`${t}:${m.channel}:-1`, `${t}:-1:-1`);
  return keys;
}

/** Do two matches overlap (could be triggered by the same physical message)? */
export function matchesOverlap(a: MidiMatch, b: MidiMatch): boolean {
  const chOk = a.channel < 0 || b.channel < 0 || a.channel === b.channel;
  if (!chOk) return false;
  if (a.type === b.type) return a.type === 'pitchbend' || a.number === b.number || (a.type === 'program' && (a.number < 0 || b.number < 0));
  // a 14-bit pair consumes its 7-bit halves
  const cc14 = a.type === 'cc14' ? a : b.type === 'cc14' ? b : null;
  const cc = a.type === 'cc' ? a : b.type === 'cc' ? b : null;
  if (cc14 && cc) return cc.number === cc14.number || cc.number === (cc14.lsbNumber ?? cc14.number + 32);
  return false;
}

/** Raw value range of a match source. */
export function sourceMax(type: MidiMatch['type']): number {
  return type === 'cc14' || type === 'pitchbend' ? 16383 : 127;
}

export function describeMatch(m: MidiMatch): string {
  const ch = m.channel < 0 ? 'any ch' : `ch${m.channel + 1}`;
  switch (m.type) {
    case 'note': return `Note ${m.number} (${ch})`;
    case 'cc': return `CC ${m.number} (${ch})`;
    case 'cc14': return `CC14 ${m.number}/${m.lsbNumber ?? m.number + 32} (${ch})`;
    case 'pitchbend': return `Pitch bend (${ch})`;
    case 'program': return `Program ${m.number < 0 ? 'any' : m.number} (${ch})`;
  }
}
