/**
 * Profile persistence: built-in JSON profiles + user profiles in storage
 * (key 'controller.profiles'), per-device bindings ('controller.bindings'),
 * version backups (last N per profile), automatic device recognition.
 */
import type { ControllerDeviceInfo, ControllerProfile } from '../../core/types';
import type { ExtProfile } from '../mapping/types';
import { exportProfileJson, migrateProfile, parseProfileJson, ProfileValidationError, validateProfile } from './schema';
import { BUILTIN_PROFILES } from './builtin';

export interface KVStorage {
  get<T>(k: string): Promise<T | undefined>;
  set<T>(k: string, v: T): Promise<void>;
}

export const PROFILES_KEY = 'controller.profiles';
export const BINDINGS_KEY = 'controller.bindings';

interface Persisted { schemaVersion: number; profiles: ExtProfile[]; backups: Record<string, ExtProfile[]> }

const SUPPORT_RANK: Record<ControllerProfile['support'], number> = { 'tested-on-hardware': 3, 'documented-protocol': 2, community: 1, generic: 0 };

export function deviceKey(d: Pick<ControllerDeviceInfo, 'transport' | 'name' | 'manufacturer' | 'vendorId' | 'productId'>): string {
  if (d.transport === 'hid' || d.transport === 'native-hid') return `hid:${d.vendorId ?? 0}:${d.productId ?? 0}:${d.name}`;
  return `midi:${d.manufacturer}:${d.name}`;
}

export class ProfileStore {
  private user = new Map<string, ExtProfile>();
  private backups: Record<string, ExtProfile[]> = {};
  private bindings: Record<string, string | null> = {};
  private builtins = new Map<string, ExtProfile>();
  loadErrors: string[] = [];

  constructor(private storage: KVStorage, private maxBackups = 5, builtins: ExtProfile[] = BUILTIN_PROFILES) {
    for (const b of builtins) this.builtins.set(b.id, b);
  }

  async load(): Promise<void> {
    const data = await this.storage.get<Persisted | ExtProfile[]>(PROFILES_KEY);
    const list = Array.isArray(data) ? data : data?.profiles ?? [];
    this.backups = (!Array.isArray(data) && data?.backups) || {};
    this.user.clear();
    for (const raw of list) {
      try { const p = migrateProfile(raw); this.user.set(p.id, p); } catch (e) { this.loadErrors.push(`${(raw as { id?: string })?.id ?? '?'}: ${(e as Error).message}`); }
    }
    this.bindings = (await this.storage.get<Record<string, string | null>>(BINDINGS_KEY)) ?? {};
  }

  private async persist(): Promise<void> {
    const data: Persisted = { schemaVersion: 1, profiles: [...this.user.values()], backups: this.backups };
    await this.storage.set(PROFILES_KEY, data);
  }

  list(): ExtProfile[] {
    const out = new Map(this.builtins);
    for (const [id, p] of this.user) out.set(id, p); // user edits shadow built-ins
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  get(id: string): ExtProfile | undefined { return this.user.get(id) ?? this.builtins.get(id); }
  isBuiltin(id: string): boolean { return this.builtins.has(id); }

  async save(p: ControllerProfile): Promise<ExtProfile> {
    const errs = validateProfile(p);
    if (errs.length) throw new ProfileValidationError(errs);
    const prev = this.get(p.id);
    if (prev) {
      const arr = (this.backups[p.id] ??= []);
      arr.unshift(structuredCloneSafe(prev));
      if (arr.length > this.maxBackups) arr.length = this.maxBackups;
    }
    const saved: ExtProfile = { ...(structuredCloneSafe(p) as ExtProfile), version: Math.max(p.version, (prev?.version ?? 0) + (prev ? 1 : 0)), updatedAt: Date.now(), createdAt: p.createdAt || Date.now() };
    this.user.set(saved.id, saved);
    await this.persist();
    return saved;
  }

  /** Deletes a user profile. For a built-in id this removes the user's edits (reverts to the shipped version). */
  async delete(id: string): Promise<void> {
    if (!this.user.has(id)) {
      if (this.builtins.has(id)) throw new Error('Built-in profiles cannot be deleted (duplicate it to customise)');
      return;
    }
    this.user.delete(id);
    delete this.backups[id];
    for (const k of Object.keys(this.bindings)) if (this.bindings[k] === id) delete this.bindings[k];
    await this.persist();
    await this.storage.set(BINDINGS_KEY, this.bindings);
  }

  async duplicate(id: string, name: string): Promise<ExtProfile> {
    const src = this.get(id);
    if (!src) throw new Error(`Unknown profile ${id}`);
    const now = Date.now();
    const copy: ExtProfile = {
      ...structuredCloneSafe(src),
      id: `user.${now.toString(36)}.${Math.random().toString(36).slice(2, 7)}`,
      name,
      version: 1,
      // a copy the user will edit is no longer the documented/tested artefact
      support: src.support === 'generic' ? 'generic' : 'community',
      createdAt: now,
      updatedAt: now,
    };
    return this.save(copy);
  }

  async importJson(json: string): Promise<ExtProfile> {
    const p = parseProfileJson(json);
    if (this.builtins.has(p.id) && !this.user.has(p.id)) {
      // never silently shadow a built-in with an imported file: import as a new profile
      p.id = `user.import.${Date.now().toString(36)}`;
    }
    return this.save(p);
  }

  exportJson(id: string): string {
    const p = this.get(id);
    if (!p) throw new Error(`Unknown profile ${id}`);
    return exportProfileJson(p);
  }

  listBackups(id: string): ExtProfile[] { return [...(this.backups[id] ?? [])]; }

  async restoreBackup(id: string, index: number): Promise<ExtProfile> {
    const b = this.backups[id]?.[index];
    if (!b) throw new Error(`No backup ${index} for ${id}`);
    return this.save({ ...b, version: (this.get(id)?.version ?? b.version) + 1 });
  }

  // ───────── bindings & recognition ─────────
  getBinding(dev: ControllerDeviceInfo): string | null | undefined { return this.bindings[deviceKey(dev)]; }

  async setBinding(dev: ControllerDeviceInfo, profileId: string | null): Promise<void> {
    this.bindings[deviceKey(dev)] = profileId;
    await this.storage.set(BINDINGS_KEY, this.bindings);
  }

  /** Explicit binding (incl. explicit "none") wins; otherwise best automatic match. */
  resolveFor(dev: ControllerDeviceInfo): ExtProfile | null {
    const b = this.getBinding(dev);
    if (b === null) return null;
    if (b !== undefined) { const p = this.get(b); if (p) return p; }
    return this.recognise(dev);
  }

  recognise(dev: ControllerDeviceInfo): ExtProfile | null {
    const transport = dev.transport === 'hid' || dev.transport === 'native-hid' ? 'hid' : 'midi';
    const scored: { p: ExtProfile; score: number }[] = [];
    for (const p of this.list()) {
      if (p.transport !== transport) continue;
      let score = 0;
      if (p.match.vendorId !== undefined && p.match.vendorId === dev.vendorId && (p.match.productId === undefined || p.match.productId === dev.productId)) score = 100;
      else if (p.match.namePatterns.some((pat) => safeRegex(pat)?.test(dev.name) || safeRegex(pat)?.test(`${dev.manufacturer} ${dev.name}`))) score = 50;
      if (!score) continue;
      score += SUPPORT_RANK[p.support] * 2 + (this.user.has(p.id) ? 1 : 0);
      scored.push({ p, score });
    }
    scored.sort((a, b) => b.score - a.score || b.p.updatedAt - a.p.updatedAt);
    return scored[0]?.p ?? null;
  }
}

function safeRegex(p: string): RegExp | null { try { return new RegExp(p, 'i'); } catch { return null; } }

function structuredCloneSafe<T>(v: T): T {
  return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v));
}
