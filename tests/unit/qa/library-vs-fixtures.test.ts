// QA cross-check: src/library (IndexedDB via fake-indexeddb) imports the real fixture files and reads their tags
// as recorded in truth.json; persistence across instances ("reload"), playlists, backup/restore, export/import.
// Guarded: skipped while src/library/index.ts does not exist.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { ensureFixtures, fixtureBytes, tryImport, isLoadError, type Truth } from './lib/fixtures';

const mod = await tryImport('src/library/index.ts');
const libMod = mod && !isLoadError(mod) ? (mod as Record<string, any>) : null;
const MIME: Record<string, string> = { wav: 'audio/wav', aiff: 'audio/aiff', flac: 'audio/flac', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg' };
const file = (n: string) => new File([fixtureBytes(n)], n, { type: MIME[n.split('.').pop()!] ?? '', lastModified: 1767225600000 });
const keyStr = (k: { tonic: number; mode: string } | null | undefined) => (k ? `${k.tonic}/${k.mode}` : 'null');
let seq = 0;
const newLib = async (dbName: string) => { const l = libMod!.createLibrary({ dbName, autoBackup: false, requestPersistence: false }); await l.init(); return l; };

describe('library module entry', () => {
  it.runIf(isLoadError(mod))('loads without errors', () => { throw new Error((mod as { __loadError: string }).__loadError); });
  it.skipIf(mod !== null)('src/library/index.ts not present yet (skipping library cross-checks)', () => {});
});

describe.skipIf(!libMod?.createLibrary)('library × fixtures', () => {
  let truth: Truth; let lib: any; const db = `qa-lib-${Date.now()}-${seq++}`; const recs: Record<string, any> = {};
  const tagged = Object.entries(ensureFixtures().truth.files).filter(([, t]) => t.tags).map(([n]) => n);
  beforeAll(async () => {
    truth = ensureFixtures().truth; lib = await newLib(db);
    const out = await lib.importFiles(tagged.map(file));
    for (const r of out) recs[r.fileName] = r;
  }, 120000);

  it('imports every tagged fixture', () => { expect(tagged.filter((n) => !recs[n])).toEqual([]); });

  for (const n of tagged) {
    it(`tags: ${n}`, () => {
      const r = recs[n]; const t = truth.files[n].tags as Record<string, any>;
      expect(r, 'record').toBeDefined();
      for (const k of ['title', 'artist', 'album', 'genre', 'comment']) if (t[k] != null) expect(r[k], k).toBe(t[k]);
      if (t.year != null) expect(r.year, 'year').toBe(t.year);
      if (t.bpm != null) expect(r.bpm, 'bpm').toBe(t.bpm);
      if (t.key != null) expect(keyStr(r.key), 'key').toBe(keyStr(t.key));
      if (truth.files[n].hasArtwork) expect(r.artworkId, 'artwork').toBeTruthy();
      const ext = n.split('.').pop()!; const ok = { aiff: ['aiff', 'aif'], opus: ['opus', 'ogg'], m4a: ['m4a', 'mp4', 'aac'] }[ext] ?? [ext];
      expect(ok, `format ${r.format}`).toContain(String(r.format).toLowerCase());
    });
  }

  it('durations (when known at import) match truth', () => {
    const bad = tagged.filter((n) => recs[n]?.duration != null && Math.abs(recs[n].duration - truth.files[n].duration) > (truth.files[n].durationTolerance ?? 0.06));
    expect(bad.map((n) => `${n}: ${recs[n].duration}`)).toEqual([]);
  });

  it('audio blob round-trips byte-exact', async () => {
    const n = 'tagged_info.wav'; const b: Blob = await lib.getAudioBlob(recs[n].id);
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(fixtureBytes(n));
  });

  it('broken files do not throw out of importFiles for the whole batch', async () => {
    const res = await lib.importFiles([file('broken_random.mp3'), file('empty.wav'), file('broken_truncated.wav'), file('drums_120.wav')]).catch((e: Error) => e);
    expect(res instanceof Error ? res.message : 'ok', 'importFiles threw for a mixed batch').toBe('ok');
    expect((res as any[]).some((r) => r.fileName === 'drums_120.wav'), 'the valid file in the batch still imported').toBe(true);
  }, 60000);

  it('data persists across Library instances (simulated reload)', async () => {
    const id = recs['tagged_info.wav'].id;
    await lib.updateTrack(id, { rating: 5, colorTag: '#123456' });
    await lib.saveCues(id, [{ id: 'q1', kind: 'hot', slot: 2, sec: 1.5, color: '#ff00ff' }]);
    const pl = await lib.createPlaylist({ parentId: null, kind: 'playlist', name: 'QA', trackIds: [] });
    await lib.addToPlaylist(pl.id, [id, recs['tagged_id3.wav'].id]);
    await lib.setSetting('qa', { a: 1 });
    const lib2 = await newLib(db);
    const t = await lib2.getTrack(id);
    expect([t.rating, t.colorTag]).toEqual([5, '#123456']);
    expect((await lib2.getCues(id)).map((c: any) => [c.slot, c.sec])).toEqual([[2, 1.5]]);
    expect((await lib2.queryTracks({ playlistId: pl.id })).tracks.map((x: any) => x.fileName)).toEqual(['tagged_info.wav', 'tagged_id3.wav']);
    expect(await lib2.getSetting('qa')).toEqual({ a: 1 });
  });

  it('backup → destructive change → restore', async () => {
    const before = (await lib.queryTracks({})).total;
    const b = await lib.backup('manual');
    await lib.removeTracks([recs['tagged_info.wav'].id]);
    expect((await lib.queryTracks({})).total).toBe(before - 1);
    await lib.restoreBackup(b.id);
    expect((await lib.queryTracks({})).total).toBe(before);
    expect((await lib.listPlaylists()).some((p: any) => p.name === 'QA')).toBe(true);
  });

  it('export → import into an empty database keeps metadata and playlists', async () => {
    const blob: Blob = await lib.exportLibrary();
    JSON.parse(await blob.text());
    const lib3 = await newLib(`${db}-import`);
    await lib3.importLibrary(blob);
    const a = (await lib.queryTracks({ sort: { field: 'title', dir: 'asc' } })).tracks.map((t: any) => [t.fileName, t.title, t.rating]);
    const b = (await lib3.queryTracks({ sort: { field: 'title', dir: 'asc' } })).tracks.map((t: any) => [t.fileName, t.title, t.rating]);
    expect(b).toEqual(a);
    expect((await lib3.listPlaylists()).some((p: any) => p.name === 'QA')).toBe(true);
  });

  it('integrity check is clean', async () => { const r = await lib.checkIntegrity(); expect(r.problems).toEqual([]); expect(r.ok).toBe(true); });
});
