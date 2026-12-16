/**
 * Profile JSON schema validation + version migration (pure).
 *
 * Export format (schema 1):
 *   { "format": "nexus-dj-controller-profile", "schemaVersion": 1, "profile": { ...ControllerProfile } }
 * Schema 0 = a bare ControllerProfile object (hand-written files, early
 * exports); it is migrated by filling defaults.
 */
import type { ControllerProfile, EncoderMode, MappingTransform, MidiMatch } from '../../core/types';
import type { ExtProfile } from '../mapping/types';

export const PROFILE_FORMAT = 'nexus-dj-controller-profile';
export const PROFILE_SCHEMA_VERSION = 1;

const MATCH_TYPES = ['note', 'cc', 'cc14', 'pitchbend', 'program'];
const ENCODERS: EncoderMode[] = ['twos-complement', 'sign-bit', 'offset-64', 'binary-offset', 'inc-dec-notes'];
const SUPPORT = ['generic', 'community', 'documented-protocol', 'tested-on-hardware'];

export class ProfileValidationError extends Error {
  constructor(public errors: string[]) { super(`Invalid controller profile: ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`); this.name = 'ProfileValidationError'; }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

function checkMatch(m: unknown, path: string, errs: string[]): m is MidiMatch {
  if (!isObj(m)) { errs.push(`${path}: must be an object`); return false; }
  if (!MATCH_TYPES.includes(m.type as string)) errs.push(`${path}.type: must be one of ${MATCH_TYPES.join(', ')}`);
  if (!isInt(m.channel, -1, 15)) errs.push(`${path}.channel: integer -1..15`);
  if (!isInt(m.number, -1, 127)) errs.push(`${path}.number: integer -1..127`);
  if (m.lsbNumber !== undefined && !isInt(m.lsbNumber, 0, 127)) errs.push(`${path}.lsbNumber: integer 0..127`);
  if (m.type === 'cc14' && isInt(m.number, 0, 127) && (m.lsbNumber ?? (m.number as number) + 32) === m.number) errs.push(`${path}: cc14 MSB and LSB must differ`);
  return true;
}

function checkTransform(t: unknown, path: string, errs: string[]): t is MappingTransform {
  if (!isObj(t)) { errs.push(`${path}: must be an object`); return false; }
  for (const k of ['sensitivity', 'inMin', 'inMax', 'outMin', 'outMax', 'ticksPerRev'] as const) {
    if (t[k] !== undefined && (typeof t[k] !== 'number' || !Number.isFinite(t[k]))) errs.push(`${path}.${k}: finite number`);
  }
  if (t.ticksPerRev !== undefined && !((t.ticksPerRev as number) > 0)) errs.push(`${path}.ticksPerRev: must be > 0`);
  for (const k of ['outMin', 'outMax'] as const) if (typeof t[k] === 'number' && ((t[k] as number) < 0 || (t[k] as number) > 1)) errs.push(`${path}.${k}: 0..1`);
  if (t.encoder !== undefined && !ENCODERS.includes(t.encoder as EncoderMode)) errs.push(`${path}.encoder: one of ${ENCODERS.join(', ')}`);
  if (t.buttonMode !== undefined && !['momentary', 'toggle', 'trigger'].includes(t.buttonMode as string)) errs.push(`${path}.buttonMode: momentary|toggle|trigger`);
  for (const k of ['invert', 'softTakeover'] as const) if (t[k] !== undefined && typeof t[k] !== 'boolean') errs.push(`${path}.${k}: boolean`);
  return true;
}

/** Validate a (migrated) profile object; returns the error list (empty = valid). */
export function validateProfile(p: unknown): string[] {
  const errs: string[] = [];
  if (!isObj(p)) return ['profile: must be an object'];
  if (typeof p.id !== 'string' || !p.id) errs.push('id: non-empty string');
  if (typeof p.name !== 'string' || !p.name) errs.push('name: non-empty string');
  if (!isInt(p.version, 0, Number.MAX_SAFE_INTEGER)) errs.push('version: non-negative integer');
  if (!['midi', 'hid'].includes(p.transport as string)) errs.push("transport: 'midi' | 'hid'");
  if (!SUPPORT.includes(p.support as string)) errs.push(`support: one of ${SUPPORT.join(', ')}`);
  if (!isObj(p.match) || !Array.isArray(p.match.namePatterns)) errs.push('match.namePatterns: string array');
  else {
    for (const [i, pat] of (p.match.namePatterns as unknown[]).entries()) {
      if (typeof pat !== 'string') { errs.push(`match.namePatterns[${i}]: string`); continue; }
      try { new RegExp(pat, 'i'); } catch { errs.push(`match.namePatterns[${i}]: invalid regex`); }
    }
    if (p.match.vendorId !== undefined && !isInt(p.match.vendorId, 0, 0xffff)) errs.push('match.vendorId: 0..65535');
    if (p.match.productId !== undefined && !isInt(p.match.productId, 0, 0xffff)) errs.push('match.productId: 0..65535');
  }
  if (p.initMessages !== undefined) {
    if (!Array.isArray(p.initMessages) || !p.initMessages.every((m) => Array.isArray(m) && m.every((b) => isInt(b, 0, 255)))) errs.push('initMessages: array of byte arrays');
  }
  if (!Array.isArray(p.modifiers)) errs.push('modifiers: array');
  else p.modifiers.forEach((m, i) => {
    const path = `modifiers[${i}]`;
    if (!isObj(m)) { errs.push(`${path}: object`); return; }
    if (typeof m.layer !== 'string' || !m.layer) errs.push(`${path}.layer: non-empty string`);
    if (!['momentary', 'toggle'].includes(m.mode as string)) errs.push(`${path}.mode: momentary|toggle`);
    if (isObj(m.source) && 'hidField' in m.source) { if (typeof m.source.hidField !== 'string') errs.push(`${path}.source.hidField: string`); }
    else checkMatch(m.source, `${path}.source`, errs);
    if (m.deckRemap !== undefined) {
      if (!isObj(m.deckRemap)) errs.push(`${path}.deckRemap: object`);
      else for (const [k, v] of Object.entries(m.deckRemap)) if (!isInt(Number(k), 1, 4) || !isInt(v, 1, 4)) errs.push(`${path}.deckRemap: deck numbers 1..4`);
    }
  });
  if (!Array.isArray(p.mappings)) errs.push('mappings: array');
  else {
    const ids = new Set<string>();
    p.mappings.forEach((e, i) => {
      const path = `mappings[${i}]`;
      if (!isObj(e)) { errs.push(`${path}: object`); return; }
      if (typeof e.id !== 'string' || !e.id) errs.push(`${path}.id: non-empty string`);
      else if (ids.has(e.id)) errs.push(`${path}.id: duplicate '${e.id}'`);
      else ids.add(e.id);
      if (typeof e.control !== 'string' || !/^[a-z]+(\.[a-z0-9_]+)+$/i.test(e.control)) errs.push(`${path}.control: control id like deck.1.play`);
      if (typeof e.layer !== 'string') errs.push(`${path}.layer: string ('' = base)`);
      if (!e.midi && !e.hid) errs.push(`${path}: needs a midi or hid source`);
      if (e.midi !== undefined) checkMatch(e.midi, `${path}.midi`, errs);
      if (e.hid !== undefined && (!isObj(e.hid) || typeof e.hid.field !== 'string')) errs.push(`${path}.hid.field: string`);
      if (e.touch !== undefined) checkMatch(e.touch, `${path}.touch`, errs);
      if (e.transform !== undefined) checkTransform(e.transform, `${path}.transform`, errs);
      if (e.feedback !== undefined) {
        const f = e.feedback;
        if (!isObj(f)) errs.push(`${path}.feedback: object`);
        else {
          checkMatch(f.midi, `${path}.feedback.midi`, errs);
          if (!isInt(f.onValue, 0, 16383) || !isInt(f.offValue, 0, 16383)) errs.push(`${path}.feedback.onValue/offValue: integers`);
          if (!['led', 'value'].includes(f.kind as string)) errs.push(`${path}.feedback.kind: led|value`);
        }
      }
      if (e.hidFeedback !== undefined && (!isObj(e.hidFeedback) || typeof e.hidFeedback.field !== 'string' || !['led', 'value'].includes(e.hidFeedback.kind as string))) errs.push(`${path}.hidFeedback: {field, kind}`);
    });
  }
  return errs;
}

/** Fill defaults for schema-0 (bare) profiles. */
function migrate0to1(p: Obj): Obj {
  const now = Date.now();
  const out: Obj = { ...p };
  if (out.version === undefined) out.version = 1;
  if (out.modifiers === undefined) out.modifiers = [];
  if (out.mappings === undefined) out.mappings = [];
  if (out.support === undefined) out.support = 'community';
  if (out.transport === undefined) out.transport = (out.mappings as Obj[]).some((m) => isObj(m) && m.hid) ? 'hid' : 'midi';
  if (!isObj(out.match)) out.match = { namePatterns: [] };
  else if (typeof (out.match as Obj).namePattern === 'string') out.match = { ...(out.match as Obj), namePatterns: [(out.match as Obj).namePattern] };
  if (typeof out.createdAt !== 'number') out.createdAt = now;
  if (typeof out.updatedAt !== 'number') out.updatedAt = now;
  if (Array.isArray(out.mappings)) {
    out.mappings = (out.mappings as unknown[]).map((m, i) => (isObj(m) ? { ...m, id: typeof m.id === 'string' && m.id ? m.id : `m${i + 1}`, layer: typeof m.layer === 'string' ? m.layer : '' } : m));
  }
  return out;
}

/** Parse + migrate + validate a profile JSON string (export envelope or bare profile). */
export function parseProfileJson(json: string): ExtProfile {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch (e) { throw new ProfileValidationError([`not valid JSON: ${(e as Error).message}`]); }
  return migrateProfile(raw);
}

export function migrateProfile(raw: unknown): ExtProfile {
  if (!isObj(raw)) throw new ProfileValidationError(['root: must be an object']);
  let schema = 0;
  let p: unknown = raw;
  if (raw.format === PROFILE_FORMAT) {
    schema = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 0;
    p = raw.profile;
    if (schema > PROFILE_SCHEMA_VERSION) throw new ProfileValidationError([`schemaVersion ${schema} is newer than supported (${PROFILE_SCHEMA_VERSION}); update NEXUS DJ`]);
  }
  if (!isObj(p)) throw new ProfileValidationError(['profile: must be an object']);
  let cur: Obj = p;
  if (schema < 1) cur = migrate0to1(cur);
  const errs = validateProfile(cur);
  if (errs.length) throw new ProfileValidationError(errs);
  return cur as unknown as ExtProfile;
}

export function exportProfileJson(p: ControllerProfile): string {
  return JSON.stringify({ format: PROFILE_FORMAT, schemaVersion: PROFILE_SCHEMA_VERSION, exportedAt: new Date().toISOString(), profile: p }, null, 2);
}
