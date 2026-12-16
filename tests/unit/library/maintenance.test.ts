import { describe, expect, it } from 'vitest';
import { Db, openRaw, SCHEMA_VERSION } from '../../../src/library/db';
import { createLibrary } from '../../../src/library/index';
import { decodeMaybeCompressed } from '../../../src/library/serialize';
import { FakeDirHandle, FakeFileHandle, asDirHandle, asFileHandle, mp3File, newLib, synth } from './helpers';

const waveform = () => ({ pointsPerSecond: 150, peak: Uint8Array.from([1, 2, 3]), rms: new Uint8Array(3), low: new Uint8Array(3), mid: new Uint8Array(3), high: new Uint8Array(3) });
const analysis = (bpm: number) => ({
  version: 1, duration: 100, bpm, bpmConfidence: 1, beatGrid: { anchors: [{ sec: 0, bpm, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 0 },
  key: null, keyConfidence: 0, lufs: -10, peakDb: 0, autoGainDb: 0, silence: { startSec: 0, endSec: 100 }, phrases: [], energy: 0.5, waveform: waveform(),
});

async function populated() {
  const lib = newLib({ keepBackups: 3 });
  const [real] = await lib.importFiles([mp3File('real.mp3', 'Real', 'Artist', { art: true })]);
  await lib.putTrackRecords([synth(1), synth(2)]);
  await lib.saveAnalysis('t1', analysis(125));
  await lib.saveCues('t1', [{ id: 'c', kind: 'memory', sec: 3, color: '#00ff00' }]);
  const pl = await lib.createPlaylist({ kind: 'playlist', name: 'Set', parentId: null, trackIds: ['t1', real.id] });
  await lib.recordPlay('t2', 0);
  await lib.setSetting('ui', { theme: 'dark' });
  return { lib, real, pl };
}

describe('backups', () => {
  it('backup -> wipe -> restore round-trip (compressed JSON, typed arrays, blobs kept)', async () => {
    const { lib, real, pl } = await populated();
    const b = await lib.backup('manual');
    expect(b.bytes).toBeGreaterThan(0);
    const rec = await lib.db.get<{ compression: string; data: Uint8Array }>('backups', b.id);
    expect(rec!.compression).toBe('gzip');
    const snap = await decodeMaybeCompressed<{ stores: Record<string, unknown[]> }>(rec!.data);
    expect(Object.keys(snap.stores).sort()).toEqual(['analysis', 'artwork', 'cues', 'history', 'meta', 'playlists', 'settings', 'tracks']);
    expect(snap.stores).not.toHaveProperty('blobs');

    await lib.removeTracks(['t1', 't2', real.id]);
    await lib.deletePlaylist(pl.id);
    await lib.setSetting('ui', { theme: 'light' });
    expect((await lib.queryTracks({})).total).toBe(0);

    await lib.restoreBackup(b.id);
    expect((await lib.queryTracks({})).total).toBe(3);
    expect((await lib.queryTracks({ playlistId: pl.id })).tracks.map((t) => t.id)).toEqual(['t1', real.id]);
    expect(await lib.getSetting('ui')).toEqual({ theme: 'dark' });
    expect(await lib.getCues('t1')).toHaveLength(1);
    const a = (await lib.getAnalysis('t1'))!;
    expect(a.waveform.peak).toBeInstanceOf(Uint8Array);
    expect(Array.from(a.waveform.peak)).toEqual([1, 2, 3]);
    expect((await lib.getHistory()).map((h) => h.trackId)).toEqual(['t2']);
    // the audio copy (blob store) was never deleted, so the imported track still plays
    expect((await lib.getAudioBlob(real.id)).size).toBeGreaterThan(0);
    expect(await lib.getArtworkUrl((await lib.getTrack(real.id))!.artworkId!)).toMatch(/^blob:/);
    const list = await lib.listBackups();
    expect(list.map((x) => x.reason)).toEqual(['pre-restore', 'manual']);
    await lib.close();
  });

  it('keeps only the newest N backups, newest first', async () => {
    const { lib } = await populated();
    for (let i = 0; i < 5; i++) await lib.backup('manual');
    const list = await lib.listBackups();
    expect(list).toHaveLength(3);
    expect(list[0].createdAt).toBeGreaterThanOrEqual(list[2].createdAt);
    await lib.close();
  });

  it('automatic backup on init when due', async () => {
    const name = `auto-${Math.random()}`;
    const a = createLibrary({ dbName: name, autoBackup: false });
    await a.putTrackRecords([synth(1)]);
    await a.close();
    const b = createLibrary({ dbName: name, autoBackup: true });
    await b.init();
    expect((await b.listBackups()).map((x) => x.reason)).toEqual(['auto']);
    await b.close();
    const c = createLibrary({ dbName: name, autoBackup: true });
    await c.init();
    expect(await c.listBackups()).toHaveLength(1); // not due again yet
    await c.close();
  });
});

describe('export / import', () => {
  it('round-trips the whole library as JSON into another database', async () => {
    const { lib, pl } = await populated();
    const blob = await lib.exportLibrary();
    expect(blob.type).toBe('application/json');
    const json = JSON.parse(await blob.text());
    expect(json.format).toBe('nexus-dj-library');
    await lib.close();

    const other = newLib();
    await other.putTrackRecords([synth(99)]);
    await other.importLibrary(blob);
    const all = await other.queryTracks({ sort: { field: 'title', dir: 'asc' } });
    expect(all.total).toBe(3);
    expect(all.tracks.find((t) => t.id === 't99')).toBeUndefined();
    expect((await other.queryTracks({ playlistId: pl.id })).total).toBe(2);
    expect((await other.getAnalysis('t1'))!.bpm).toBe(125);
    // the imported (blob-sourced) track has no audio copy in this database: flagged missing for relinking
    const imported = all.tracks.find((t) => t.title === 'Real')!;
    expect(imported.missing).toBe(true);
    expect((await other.listBackups()).map((b) => b.reason)).toEqual(['pre-import']);
    await expect(other.importLibrary(new Blob(['{"hello":1}']))).rejects.toThrow(/snapshot/);
    await other.close();
  });
});

describe('integrity', () => {
  it('finds and repairs orphans, dangling playlist entries and corrupt records', async () => {
    const { lib, pl } = await populated();
    const db = lib.db;
    await db.put('cues', { trackId: 'ghost', cues: [] });
    await db.put('analysis', { trackId: 'ghost', result: null, grid: null, savedAt: 0 });
    await db.put('artwork', { id: 'unused', mime: 'image/png', data: new Uint8Array(1), bytes: 1 });
    await db.put('tracks', { ...synth(3), rating: 99, analysisStatus: 'running', playCount: -4, key: 'garbage' });
    await db.put('tracks', { id: 42 });
    const node = (await lib.listPlaylists()).find((n) => n.id === pl.id)!;
    await db.put('playlists', { ...node, trackIds: [...node.trackIds!, 'deleted-track', 't1'] });
    await db.put('playlists', { id: 'orphan', kind: 'playlist', name: 'Lost', parentId: 'no-folder', order: 0, trackIds: [] });

    const r = await lib.checkIntegrity();
    expect(r.ok).toBe(false);
    expect(r.repaired).toBe(7);
    expect(r.problems.join('\n')).toMatch(/orphaned cue/);
    expect(r.problems.join('\n')).toMatch(/deleted tracks/);
    expect(r.problems.join('\n')).toMatch(/corrupt track record 42/);
    const t3 = (await lib.getTrack('t3'))!;
    expect(t3).toMatchObject({ rating: 5, analysisStatus: 'none', playCount: 0, key: null });
    expect((await lib.listPlaylists()).find((n) => n.id === pl.id)!.trackIds).toEqual(['t1', node.trackIds![1]]);
    expect((await lib.listPlaylists()).find((n) => n.id === 'orphan')!.parentId).toBeNull();
    expect(await db.get('cues', 'ghost')).toBeUndefined();

    const again = await lib.checkIntegrity();
    expect(again).toMatchObject({ ok: true, repaired: 0 });
    await lib.close();
  });

  it('runs on init after an unclean shutdown (session-open marker)', async () => {
    const name = `crash-${Math.random()}`;
    const a = createLibrary({ dbName: name, autoBackup: false });
    await a.putTrackRecords([synth(1, { analysisStatus: 'running' })]);
    a.db.close(); // simulate crash: no close(), marker stays set
    const b = createLibrary({ dbName: name, autoBackup: false });
    await b.init();
    expect(b.recoveredFromCrash).toBe(true);
    expect(b.lastIntegrity!.repaired).toBeGreaterThan(0);
    expect((await b.getTrack('t1'))!.analysisStatus).toBe('none');
    await b.close();
  });
});

describe('migrations', () => {
  it('takes a pre-migration backup and upgrades an old database', async () => {
    const name = `mig-${Math.random()}`;
    const v1 = new Db(await openRaw(name, 1));
    await v1.put('tracks', synth(1));
    await v1.put('history', { id: 'h1', trackId: 't1', deck: 0, playedAt: 5, sessionId: 's' });
    v1.close();
    const lib = createLibrary({ dbName: name, autoBackup: false });
    await lib.init();
    expect(lib.db.raw.version).toBe(SCHEMA_VERSION);
    expect(Array.from(lib.db.raw.transaction('history').objectStore('history').indexNames)).toContain('sessionId');
    expect((await lib.listBackups()).map((b) => b.reason)).toEqual(['pre-migration']);
    expect((await lib.getTrack('t1'))!.title).toBe('Title 1');
    expect((await lib.getSessions())[0].plays).toBe(1);
    await lib.close();
  });
});

describe('missing files and relinking', () => {
  it('detects missing files, relinks from a directory by fingerprint then name+size, keeping metadata', async () => {
    const lib = newLib();
    const fa = mp3File('a.mp3', 'Alpha', 'X', { frames: 40 });
    const fb = mp3File('b.mp3', 'Beta', 'X', { frames: 41 });
    const ha = new FakeFileHandle('a.mp3', fa);
    const hb = new FakeFileHandle('b.mp3', fb);
    const [a, b] = await lib.importFiles([asFileHandle(ha), asFileHandle(hb)]);
    await lib.saveCues(a.id, [{ id: 'q', kind: 'hot', slot: 1, sec: 2, color: '#123456' }]);
    await lib.updateTrack(a.id, { rating: 4, comment: 'keep me' });
    const pl = await lib.createPlaylist({ kind: 'playlist', name: 'P', parentId: null, trackIds: [a.id, b.id] });
    ha.gone = true;
    hb.gone = true;
    expect((await lib.checkMissing()).sort()).toEqual([a.id, b.id].sort());

    // a: same bytes under a new name (fingerprint match); b: same name + size, content changed (fallback)
    const bBytes = new Uint8Array(await fb.arrayBuffer());
    bBytes[bBytes.length - 1] ^= 0xff;
    const dir = new FakeDirHandle('Moved', [
      new FakeDirHandle('deep', [new FakeFileHandle('renamed alpha.mp3', new File([await fa.arrayBuffer()], 'renamed alpha.mp3'))]),
      new FakeFileHandle('b.mp3', new File([bBytes], 'b.mp3')),
      new FakeFileHandle('unrelated.mp3', mp3File('unrelated.mp3', 'U', 'U')),
    ]);
    expect(await lib.relinkFromDirectory(asDirHandle(dir))).toBe(2);
    const a2 = (await lib.getTrack(a.id))!;
    expect(a2).toMatchObject({ id: a.id, missing: false, rating: 4, comment: 'keep me', fileName: 'renamed alpha.mp3', title: 'Alpha' });
    expect(a2.source).toMatchObject({ kind: 'handle', path: 'Moved/deep/renamed alpha.mp3' });
    expect(await lib.getCues(a.id)).toHaveLength(1);
    expect((await lib.queryTracks({ playlistId: pl.id })).total).toBe(2);
    expect((await lib.getAudioBlob(b.id)).size).toBe(fb.size);
    expect(await lib.checkMissing()).toEqual([]);
    expect((await lib.queryTracks({})).total).toBe(2); // unrelated file not imported
    await lib.close();
  });

  it('relinks a single track to a chosen File; importing a file matching a missing track relinks it', async () => {
    const lib = newLib();
    const f = mp3File('x.mp3', 'X', 'X');
    const h = new FakeFileHandle('x.mp3', f);
    const [t] = await lib.importFiles([asFileHandle(h)]);
    h.gone = true;
    await lib.checkMissing();
    const re = await lib.relink(t.id, new File([await f.arrayBuffer()], 'x-copy.mp3'));
    expect(re).toMatchObject({ id: t.id, missing: false, fileName: 'x-copy.mp3' });
    expect(re.source.kind).toBe('blob');

    const g = mp3File('y.mp3', 'Y', 'Y');
    const hy = new FakeFileHandle('y.mp3', g);
    const [ty] = await lib.importFiles([asFileHandle(hy)]);
    hy.gone = true;
    await lib.checkMissing();
    const rep = await lib.importDetailed([{ file: new File([await g.arrayBuffer()], 'y.mp3') }]);
    expect(rep.relinked.map((x) => x.id)).toEqual([ty.id]);
    expect(rep.imported).toHaveLength(0);
    await lib.close();
  });

  it('separates "needs permission" from "missing" and drives the request flow', async () => {
    const lib = newLib();
    const fh = new FakeFileHandle('p.mp3', mp3File('p.mp3', 'P', 'P'));
    const dir = new FakeDirHandle('Crate', [fh]);
    const [t] = await lib.importDirectory(asDirHandle(dir));
    dir.permission = 'prompt';
    fh.permission = 'prompt';
    const r = await lib.checkAvailability();
    expect(r).toEqual({ missing: [], needsPermission: [t.id] });
    const pending = await lib.pendingPermissions();
    expect(pending).toMatchObject([{ name: 'Crate', kind: 'directory', state: 'prompt', tracks: 1 }]);
    expect(await lib.requestPermissions()).toEqual({ granted: 1, denied: 0 });
    fh.permission = 'granted';
    expect(await lib.pendingPermissions()).toEqual([]);
    await lib.close();
  });
});
