/** Conflict detection for a profile. Pure. */
import type { ControllerProfile, MidiMatch } from '../../core/types';
import { describeMatch, matchesOverlap } from './match';
import type { ExtMappingEntry } from './types';

export interface Conflict { entryIds: string[]; reason: string; severity: 'error' | 'warning' }

/**
 * Detects:
 *  - the same source (or overlapping sources, e.g. a CC used alone and as half
 *    of a 14-bit pair) in the same layer bound to several controls;
 *  - a mapping whose source is also a modifier source (the modifier swallows it);
 *  - two entries driving the same LED output in the same layer;
 *  - entries in a layer no modifier activates (unreachable).
 */
export function findConflicts(profile: ControllerProfile): Conflict[] {
  const out: Conflict[] = [];
  const entries = profile.mappings as ExtMappingEntry[];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if ((a.layer || '') !== (b.layer || '')) continue;
      if (a.midi && b.midi && matchesOverlap(a.midi, b.midi)) {
        const same = a.control === b.control;
        out.push({
          entryIds: [a.id, b.id],
          severity: same ? 'warning' : 'error',
          reason: same
            ? `${describeMatch(a.midi)} is mapped twice to ${a.control} in layer '${a.layer || 'base'}'`
            : `${describeMatch(a.midi)} drives both ${a.control} and ${b.control} in layer '${a.layer || 'base'}'`,
        });
      }
      if (a.hid && b.hid && a.hid.field === b.hid.field) {
        out.push({ entryIds: [a.id, b.id], severity: a.control === b.control ? 'warning' : 'error', reason: `HID field ${a.hid.field} drives both ${a.control} and ${b.control} in layer '${a.layer || 'base'}'` });
      }
      if (a.feedback && b.feedback && matchesOverlap(a.feedback.midi, b.feedback.midi)) {
        out.push({ entryIds: [a.id, b.id], severity: 'warning', reason: `LED ${describeMatch(a.feedback.midi)} is driven by both ${a.control} and ${b.control}` });
      }
    }
  }
  const layers = new Set(profile.modifiers.map((m) => m.layer));
  for (const e of entries) {
    for (const mod of profile.modifiers) {
      if (e.midi && 'type' in mod.source && matchesOverlap(e.midi, mod.source as MidiMatch)) {
        out.push({ entryIds: [e.id], severity: 'error', reason: `${describeMatch(e.midi)} is the '${mod.layer}' modifier; mapping to ${e.control} never fires` });
      }
      if (e.hid && 'hidField' in mod.source && mod.source.hidField === e.hid.field) {
        out.push({ entryIds: [e.id], severity: 'error', reason: `HID field ${e.hid.field} is the '${mod.layer}' modifier; mapping to ${e.control} never fires` });
      }
    }
    if (e.layer && !layers.has(e.layer)) out.push({ entryIds: [e.id], severity: 'warning', reason: `layer '${e.layer}' is not activated by any modifier` });
  }
  return out;
}

/** Conflicts a candidate entry would introduce (used by the learn session before assigning). */
export function conflictsForCandidate(profile: ControllerProfile, candidate: ExtMappingEntry): Conflict[] {
  const trial = { ...profile, mappings: [...profile.mappings.filter((m) => m.id !== candidate.id), candidate] };
  return findConflicts(trial).filter((c) => c.entryIds.includes(candidate.id));
}
