/** In-memory track index, text search, sorting and SmartRules evaluation. */
import type { MusicalKey, SmartField, SmartRule, SmartRules, TrackRecord } from '../core/types';
import { formatKey, keyOrdinal, keysCompatible, parseKey } from './keys';

const DAY_MS = 86_400_000;

/** Case- and diacritic-insensitive normalisation. */
export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/Æ/g, 'ae').replace(/ø/g, 'o').replace(/Ø/g, 'o')
    .replace(/ł/g, 'l').replace(/Ł/g, 'l').replace(/đ/g, 'd').replace(/Đ/g, 'd')
    .toLowerCase();
}

export const effectiveBpm = (t: TrackRecord): number | null => t.userBpm ?? t.bpm ?? null;
export const effectiveKey = (t: TrackRecord): MusicalKey | null => t.userKey ?? t.key ?? null;

const STRING_FIELDS = new Set<SmartField>(['title', 'artist', 'album', 'genre', 'comment', 'format', 'colorTag']);
const DATE_FIELDS = new Set<SmartField>(['addedAt', 'lastPlayedAt']);

export function fieldValue(t: TrackRecord, f: SmartField): string | number | MusicalKey | null {
  switch (f) {
    case 'bpm': return effectiveBpm(t);
    case 'key': return effectiveKey(t);
    case 'colorTag': return t.colorTag ?? null;
    default: {
      const v = (t as unknown as Record<string, unknown>)[f];
      return v === undefined ? null : (v as string | number | null);
    }
  }
}

function toNumber(v: unknown, field: SmartField): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (DATE_FIELDS.has(field) && typeof v === 'string') { const d = Date.parse(v); return Number.isNaN(d) ? null : d; }
  if (v instanceof Date) return v.getTime();
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

function keyText(k: MusicalKey): string {
  return normalize(`${formatKey(k, 'musical')} ${formatKey(k, 'camelot')} ${formatKey(k, 'openkey')}`);
}

export function evalRule(t: TrackRecord, r: SmartRule, now = Date.now()): boolean {
  const v = fieldValue(t, r.field);
  if (r.field === 'key') {
    const k = v as MusicalKey | null;
    const target = parseKey(r.value);
    switch (r.op) {
      case 'keyCompatible': return keysCompatible(k, target);
      case 'is': return !!k && !!target && k.tonic === target.tonic && k.mode === target.mode;
      case 'isNot': return !(k && target && k.tonic === target.tonic && k.mode === target.mode);
      case 'contains': return !!k && keyText(k).includes(normalize(String(r.value ?? '')));
      case 'notContains': return !k || !keyText(k).includes(normalize(String(r.value ?? '')));
      default: return false;
    }
  }
  if (r.op === 'keyCompatible') return false;
  if (STRING_FIELDS.has(r.field)) {
    const s = v === null ? '' : normalize(String(v));
    const needle = normalize(String(r.value ?? ''));
    switch (r.op) {
      case 'contains': return s.includes(needle);
      case 'notContains': return !s.includes(needle);
      case 'is': return s === needle;
      case 'isNot': return s !== needle;
      case 'gt': return s > needle;
      case 'lt': return s < needle;
      case 'between': { const hi = normalize(String(r.value2 ?? '')); return s >= needle && s <= hi; }
      default: return false;
    }
  }
  // numeric / date fields
  const n = toNumber(v, r.field);
  if (r.op === 'inLastDays') {
    const days = toNumber(r.value, 'playCount');
    return DATE_FIELDS.has(r.field) && n !== null && days !== null && n >= now - days * DAY_MS && n <= now + DAY_MS;
  }
  if (r.op === 'contains' || r.op === 'notContains') {
    const has = n !== null && String(n).includes(String(r.value ?? ''));
    return r.op === 'contains' ? has : !has;
  }
  const a = toNumber(r.value, r.field);
  if (r.op === 'isNot') return !numEq(n, a, r);
  if (n === null) return false;
  switch (r.op) {
    case 'is': return numEq(n, a, r);
    case 'gt': return a !== null && n > a;
    case 'lt': return a !== null && n < a;
    case 'between': {
      const b = toNumber(r.value2, r.field);
      if (a === null || b === null) return false;
      return n >= Math.min(a, b) && n <= Math.max(a, b);
    }
    default: return false;
  }
}

function numEq(n: number | null, a: number | null, r: SmartRule): boolean {
  if (n === null || a === null) return n === a;
  if (r.field === 'bpm') return Math.abs(n - a) < (Number.isInteger(a) ? 0.5 : 0.05);
  return n === a;
}

export function evalRules(t: TrackRecord, rules: SmartRules | undefined, now = Date.now()): boolean {
  if (!rules || !rules.rules?.length) return true;
  return rules.match === 'any' ? rules.rules.some((r) => evalRule(t, r, now)) : rules.rules.every((r) => evalRule(t, r, now));
}

type SortKey = string | number | null;
function sortKey(t: TrackRecord, f: SmartField): SortKey {
  const v = fieldValue(t, f);
  if (v === null || v === undefined) return null;
  if (f === 'key') return keyOrdinal(v as MusicalKey);
  if (typeof v === 'number') return v;
  const s = normalize(String(v)).trim();
  return s === '' ? null : s;
}

/** Stable sort; null/empty values always sort last. */
export function sortTracks(list: TrackRecord[], field: SmartField, dir: 'asc' | 'desc'): TrackRecord[] {
  const keyed = list.map((t, i) => ({ t, k: sortKey(t, field), i }));
  const m = dir === 'desc' ? -1 : 1;
  keyed.sort((a, b) => {
    if (a.k === null) return b.k === null ? a.i - b.i : 1;
    if (b.k === null) return -1;
    if (a.k < b.k) return -m;
    if (a.k > b.k) return m;
    return a.i - b.i;
  });
  return keyed.map((x) => x.t);
}

export function tokenize(text: string | undefined): string[] {
  return text ? normalize(text).split(/\s+/).filter(Boolean) : [];
}

/** Keeps all track records in memory with a precomputed search haystack and sort caches. */
export class TrackIndex {
  readonly byId = new Map<string, TrackRecord>();
  private hay = new Map<string, string>();
  readonly byFingerprint = new Map<string, Set<string>>();
  private sortCache = new Map<string, TrackRecord[]>();
  private allCache: TrackRecord[] | null = null;

  clear(): void {
    this.byId.clear(); this.hay.clear(); this.byFingerprint.clear(); this.invalidate();
  }

  private invalidate(): void { this.sortCache.clear(); this.allCache = null; }

  set(t: TrackRecord): void {
    const prev = this.byId.get(t.id);
    if (prev && prev.fingerprint !== t.fingerprint) this.byFingerprint.get(prev.fingerprint)?.delete(t.id);
    this.byId.set(t.id, t);
    // file name is searchable too (untagged files often only carry meaningful info in their name)
    this.hay.set(t.id, normalize([t.title, t.artist, t.album, t.genre, t.comment, t.fileName].join('\n')));
    if (t.fingerprint) {
      let s = this.byFingerprint.get(t.fingerprint);
      if (!s) this.byFingerprint.set(t.fingerprint, (s = new Set()));
      s.add(t.id);
    }
    this.invalidate();
  }

  setMany(list: TrackRecord[]): void { for (const t of list) this.set(t); }

  delete(id: string): void {
    const t = this.byId.get(id);
    if (!t) return;
    this.byId.delete(id);
    this.hay.delete(id);
    this.byFingerprint.get(t.fingerprint)?.delete(id);
    this.invalidate();
  }

  get size(): number { return this.byId.size; }

  all(): TrackRecord[] {
    return (this.allCache ??= Array.from(this.byId.values()));
  }

  sorted(field: SmartField, dir: 'asc' | 'desc'): TrackRecord[] {
    const k = `${field}:${dir}`;
    let s = this.sortCache.get(k);
    if (!s) this.sortCache.set(k, (s = sortTracks(this.all(), field, dir)));
    return s;
  }

  matchesText(id: string, tokens: string[]): boolean {
    if (!tokens.length) return true;
    const h = this.hay.get(id);
    if (!h) return false;
    for (const tok of tokens) if (!h.includes(tok)) return false;
    return true;
  }
}
