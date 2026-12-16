import { describe, expect, it } from 'vitest';
import type { ControllerDeviceInfo } from '../../../src/core/types';
import { BUILTIN_PROFILES } from '../../../src/controllers/profiles/builtin';
import { exportProfileJson, migrateProfile, parseProfileJson, ProfileValidationError, validateProfile, PROFILE_FORMAT } from '../../../src/controllers/profiles/schema';
import { ProfileStore, PROFILES_KEY, BINDINGS_KEY } from '../../../src/controllers/profiles/store';
import { findConflicts } from '../../../src/controllers/mapping/conflicts';
import { memStorage } from './helpers';

const dev = (name: string, extra: Partial<ControllerDeviceInfo> = {}): ControllerDeviceInfo => ({ id: name, name, manufacturer: '', transport: 'midi', direction: 'both', connected: true, ...extra });

describe('built-in profiles', () => {
  it('all validate, never claim hardware testing, and have no source conflicts', () => {
    expect(BUILTIN_PROFILES.length).toBeGreaterThanOrEqual(5);
    for (const p of BUILTIN_PROFILES) {
      expect(validateProfile(p), p.id).toEqual([]);
      expect(p.support).not.toBe('tested-on-hardware');
      expect(findConflicts(p).filter((c) => c.severity === 'error'), p.id).toEqual([]);
    }
    const generic = BUILTIN_PROFILES.find((p) => p.id === 'builtin.generic-midi')!;
    expect(generic.mappings).toEqual([]);
    expect(BUILTIN_PROFILES.find((p) => p.id === 'builtin.casio-xw-dj1')!.support).toBe('documented-protocol');
  });
});

describe('schema validation + migration', () => {
  const bare = { id: 'x', name: 'X', match: { namePattern: 'MyCtl' }, mappings: [{ midi: { type: 'note', channel: 0, number: 1 }, control: 'deck.1.play' }] };
  it('migrates a schema-0 bare profile (defaults, ids, layers, namePattern)', () => {
    const p = migrateProfile(bare);
    expect(p.match.namePatterns).toEqual(['MyCtl']);
    expect(p.mappings[0]).toMatchObject({ id: 'm1', layer: '' });
    expect(p.transport).toBe('midi');
    expect(p.support).toBe('community');
  });
  it('round-trips through the export envelope', () => {
    const p = migrateProfile(bare);
    const json = exportProfileJson(p);
    expect(JSON.parse(json)).toMatchObject({ format: PROFILE_FORMAT, schemaVersion: 1 });
    expect(parseProfileJson(json)).toEqual(p);
  });
  it('rejects invalid data with useful errors', () => {
    expect(() => parseProfileJson('{nope')).toThrow(ProfileValidationError);
    expect(() => parseProfileJson(JSON.stringify({ format: PROFILE_FORMAT, schemaVersion: 99, profile: {} }))).toThrow(/newer/);
    const bad = { ...migrateProfile(bare), mappings: [
      { id: 'a', layer: '', control: 'deck.1.play', midi: { type: 'nope', channel: 20, number: 300 } },
      { id: 'a', layer: '', control: 'bad id!' },
      { id: 'c', layer: '', control: 'deck.1.jog', midi: { type: 'cc', channel: 0, number: 1 }, transform: { encoder: 'weird', ticksPerRev: 0 } },
    ] };
    const errs = validateProfile(bad);
    expect(errs.join('\n')).toMatch(/type/);
    expect(errs.join('\n')).toMatch(/channel/);
    expect(errs.join('\n')).toMatch(/duplicate/);
    expect(errs.join('\n')).toMatch(/control/);
    expect(errs.join('\n')).toMatch(/encoder/);
    expect(errs.join('\n')).toMatch(/ticksPerRev/);
    expect(errs.join('\n')).toMatch(/needs a midi or hid source/);
    expect(validateProfile({ ...migrateProfile(bare), match: { namePatterns: ['('] } })[0]).toMatch(/regex/);
  });
});

describe('ProfileStore', () => {
  it('save / backups (last N) / restore / duplicate / delete / import / export', async () => {
    const st = memStorage();
    const s = new ProfileStore(st, 2);
    await s.load();
    const base = migrateProfile({ id: 'u1', name: 'Mine', mappings: [] });
    await s.save(base);
    for (let i = 0; i < 4; i++) await s.save({ ...s.get('u1')!, name: `Mine ${i}` });
    expect(s.get('u1')!.name).toBe('Mine 3');
    expect(s.get('u1')!.version).toBeGreaterThan(base.version);
    expect(s.listBackups('u1').map((b) => b.name)).toEqual(['Mine 2', 'Mine 1']);
    await s.restoreBackup('u1', 1);
    expect(s.get('u1')!.name).toBe('Mine 1');
    expect((st.m.get(PROFILES_KEY) as { profiles: unknown[] }).profiles).toHaveLength(1);

    const dup = await s.duplicate('builtin.casio-xw-dj1', 'My Casio');
    expect(dup.id).not.toBe('builtin.casio-xw-dj1');
    expect(dup.support).toBe('community');
    expect(dup.mappings.length).toBe(s.get('builtin.casio-xw-dj1')!.mappings.length);

    await expect(s.delete('builtin.generic-midi')).rejects.toThrow(/Built-in/);
    await s.delete(dup.id);
    expect(s.get(dup.id)).toBeUndefined();

    const imported = await s.importJson(s.exportJson('builtin.casio-xw-dj1'));
    expect(imported.id).not.toBe('builtin.casio-xw-dj1'); // never shadows a built-in silently

    const s2 = new ProfileStore(st, 2);
    await s2.load();
    expect(s2.get('u1')!.name).toBe('Mine 1');
    expect(s2.get(imported.id)).toBeDefined();
  });

  it('recognises devices by name pattern and VID:PID; explicit bindings win and persist', async () => {
    const st = memStorage();
    const s = new ProfileStore(st);
    await s.load();
    expect(s.resolveFor(dev('Casio MIDI In'))?.id).toBe('builtin.casio-xw-dj1');
    expect(s.resolveFor(dev('Casio XW-DJ1'))?.id).toBe('builtin.casio-xw-dj1');
    expect(s.resolveFor(dev('Unknown Thing'))).toBeNull();
    const hidDev = dev('whatever', { transport: 'hid', vendorId: 0x17cc, productId: 0x1710 });
    expect(s.resolveFor(hidDev)?.id).toBe('builtin.ni-traktor-s2-mk3');
    await s.setBinding(dev('Casio MIDI In'), null);
    expect(s.resolveFor(dev('Casio MIDI In'))).toBeNull();
    await s.setBinding(dev('Unknown Thing'), 'builtin.generic-midi');
    const s2 = new ProfileStore(st);
    await s2.load();
    expect(s2.resolveFor(dev('Unknown Thing'))?.id).toBe('builtin.generic-midi');
    expect(st.m.has(BINDINGS_KEY)).toBe(true);
  });
});
