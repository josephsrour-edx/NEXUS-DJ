import { describe, expect, it, vi } from 'vitest';
import type { AnalysisResult, BeatGrid } from '../../../src/core/types';
import { MissingFileError } from '../../../src/core/types';
import { createLibrary, MISSING_TRACKS_ID, PlaylistError, RECENTLY_PLAYED_ID } from '../../../src/library/index';
import { flacFile, wavFile } from './fixtures';
import { FakeDirHandle, FakeFileHandle, asDirHandle, asFileHandle, mp3File, newLib, synth } from './helpers';

function analysis(bpm: number, patch: Partial<AnalysisResult> = {}): AnalysisResult {
  const n = 10;
  return {
    version: 1, duration: 200, bpm, bpmConfidence: 0.9,
    beatGrid: { anchors: [{ sec: 0.1, bpm, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 0 },
    key: { tonic: 2, mode: 'minor' }, keyConfidence: 0.8, lufs: -9, peakDb: -0.3, autoGainDb: -5,
    silence: { startSec: 0, endSec: 199 }, phrases: [], energy: 0.7,
    waveform: { pointsPerSecond: 150, peak: new Uint8Array(n).fill(200), rms: new Uint8Array(n).fill(100), low: new Uint8Array(n), mid: new Uint8Array(n), high: new Uint8Array(n) },
    ...patch,
  };
}

describe('import', () => {
  it('imports File objects with metadata, artwork (deduplicated) and blob copies; reports progress', async () => {
    const lib = newLib();
    await lib.init();
    const progress = vi.fn();
    const files = [
      mp3File('a.mp3', 'Señorita', 'Ana', { bpm: '124', key: '8A', art: true }),
      mp3File('b.mp3', 'Other', 'Bob', { art: true }),
      new File([flacFile(44100, 2, 44100 * 60, ['TITLE=Flacy', 'ARTIST=Fla'])  as BlobPart], 'c.flac'),
      new File([wavFile(44100, 2, 44100, [['INAM', 'Wavy']]) as BlobPart], 'Some Artist - Some Title.wav'),
      new File([new Uint8Array([1, 2, 3])], 'notes.txt'),
    ];
    const report = await lib.importDetailed(files.map((file) => ({ file })), { onProgress: progress });
    expect(report.imported).toHaveLength(4);
    expect(report.skipped).toEqual([{ name: 'notes.txt', reason: 'unsupported file type' }]);
    expect(progress).toHaveBeenLastCalledWith(5, 5);
    const [a, b, c, d] = report.imported;
    expect(a).toMatchObject({ title: 'Señorita', artist: 'Ana', bpm: 124, key: { tonic: 9, mode: 'minor' }, format: 'mp3', missing: false, playCount: 0 });
    expect(a.source.kind).toBe('blob');
    expect(a.artworkId).toBeTruthy();
    expect(b.artworkId).toBe(a.artworkId); // same picture stored once
    expect((await lib.db.getAllKeys('artwork')).length).toBe(1);
    expect(c).toMatchObject({ title: 'Flacy', format: 'flac', duration: 60 });
    expect(d).toMatchObject({ title: 'Wavy', format: 'wav' });
    const blob = await lib.getAudioBlob(a.id);
    expect(blob.size).toBe(files[0].size);
    expect((blob as File).name).toBe('a.mp3');
    expect(await lib.getArtworkUrl(a.artworkId!)).toMatch(/^blob:/);
    await lib.close();
  });

  it('falls back to "Artist - Title" from the file name when tags are absent', async () => {
    const lib = newLib();
    const [t] = await lib.importFiles([new File([wavFile(8000, 1, 800, []) as BlobPart], '03 - Daft Punk - Da Funk.wav')]);
    expect(t).toMatchObject({ artist: 'Daft Punk', title: 'Da Funk' });
    await lib.close();
  });

  it('detects duplicates by fingerprint and reports instead of re-importing', async () => {
    const lib = newLib();
    const f = mp3File('dup.mp3', 'Dup', 'D');
    const first = await lib.importFiles([f]);
    const onDuplicate = vi.fn();
    const copy = new File([await f.arrayBuffer()], 'renamed copy.mp3');
    const r = await lib.importDetailed([{ file: copy }, { file: f }], { onDuplicate });
    expect(r.imported).toHaveLength(0);
    expect(r.duplicates).toHaveLength(2);
    expect(r.duplicates[0].existingId).toBe(first[0].id);
    expect(onDuplicate).toHaveBeenCalledTimes(2);
    expect((await lib.queryTracks({})).total).toBe(1);
    // duplicates already in the db (e.g. merged from elsewhere) are found
    await lib.putTrackRecords([synth(1, { fingerprint: 'same' }), synth(2, { fingerprint: 'same' })]);
    expect(await lib.findDuplicates()).toEqual([['t1', 't2']]);
    await lib.close();
  });

  it('imports FileSystemFileHandles and directories recursively (filtering extensions)', async () => {
    const lib = newLib();
    const h1 = new FakeFileHandle('one.mp3', mp3File('one.mp3', 'One', 'X'));
    const dir = new FakeDirHandle('Music', [
      new FakeFileHandle('two.mp3', mp3File('two.mp3', 'Two', 'X')),
      new FakeFileHandle('cover.jpg', new File([new Uint8Array(4)], 'cover.jpg')),
      new FakeDirHandle('Sub', [new FakeFileHandle('three.mp3', mp3File('three.mp3', 'Three', 'X'))]),
      new FakeDirHandle('.hidden', [new FakeFileHandle('x.mp3', mp3File('x.mp3', 'Hidden', 'X'))]),
    ]);
    const [one] = await lib.importFiles([asFileHandle(h1)]);
    expect(one.source).toMatchObject({ kind: 'handle', path: 'one.mp3' });
    const progress = vi.fn();
    const got = await lib.importDirectory(asDirHandle(dir), { onProgress: progress });
    expect(got.map((t) => t.title).sort()).toEqual(['Three', 'Two']);
    expect(got.find((t) => t.title === 'Three')!.source).toMatchObject({ kind: 'handle', path: 'Music/Sub/three.mp3' });
    expect(progress).toHaveBeenLastCalledWith(2, 2);
    expect((await lib.getAudioBlob(one.id)).size).toBe(h1.file.size);
    await lib.close();
  });

  it('getAudioBlob throws MissingFileError and flags the track when the file is gone', async () => {
    const lib = newLib();
    const h = new FakeFileHandle('gone.mp3', mp3File('gone.mp3', 'Gone', 'X'));
    const [t] = await lib.importFiles([asFileHandle(h)]);
    h.gone = true;
    await expect(lib.getAudioBlob(t.id)).rejects.toBeInstanceOf(MissingFileError);
    expect((await lib.getTrack(t.id))!.missing).toBe(true);
    expect((await lib.queryTracks({ playlistId: MISSING_TRACKS_ID })).total).toBe(1);
    await lib.close();
  });
});

describe('queries', () => {
  const now = Date.now();
  async function seeded() {
    const lib = newLib();
    await lib.putTrackRecords([
      synth(1, { title: 'Café del Mar', artist: 'Energy 52', genre: 'Trance', bpm: 136, key: { tonic: 9, mode: 'minor' }, addedAt: now - 2 * 86400e3 }),
      synth(2, { title: 'Strings of Life', artist: 'Rhythim Is Rhythim', genre: 'Techno', bpm: 120, key: { tonic: 4, mode: 'minor' }, addedAt: now - 40 * 86400e3, rating: 5 }),
      synth(3, { title: 'Can You Feel It', artist: 'Mr. Fingers', genre: 'House', bpm: null, key: null, addedAt: now - 1 * 86400e3, rating: 4 }),
      synth(4, { title: 'Música', artist: 'Ñandú', genre: 'Deep House', bpm: 122, userBpm: 140, key: { tonic: 0, mode: 'major' }, addedAt: now - 100 * 86400e3, rating: 2 }),
    ]);
    return lib;
  }

  it('text search is case/diacritic-insensitive and multi-word AND', async () => {
    const lib = await seeded();
    expect((await lib.queryTracks({ text: 'cafe' })).tracks.map((t) => t.id)).toEqual(['t1']);
    expect((await lib.queryTracks({ text: 'MUSICA nandu' })).tracks.map((t) => t.id)).toEqual(['t4']);
    expect((await lib.queryTracks({ text: 'house' })).total).toBe(2);
    expect((await lib.queryTracks({ text: 'house deep' })).tracks.map((t) => t.id)).toEqual(['t4']);
    expect((await lib.queryTracks({ text: 'house strings' })).total).toBe(0);
    await lib.close();
  });

  it('sorts (user overrides win, nulls last) and pages', async () => {
    const lib = await seeded();
    const asc = await lib.queryTracks({ sort: { field: 'bpm', dir: 'asc' } });
    expect(asc.tracks.map((t) => t.id)).toEqual(['t2', 't1', 't4', 't3']);
    const desc = await lib.queryTracks({ sort: { field: 'bpm', dir: 'desc' } });
    expect(desc.tracks.map((t) => t.id)).toEqual(['t4', 't1', 't2', 't3']);
    const byKey = await lib.queryTracks({ sort: { field: 'key', dir: 'asc' } });
    expect(byKey.tracks.map((t) => t.id)).toEqual(['t1', 't4', 't2', 't3']); // 8A, 8B, 9A, null
    const page = await lib.queryTracks({ sort: { field: 'title', dir: 'asc' }, offset: 1, limit: 2 });
    expect(page.total).toBe(4);
    expect(page.tracks.map((t) => t.title)).toEqual(['Can You Feel It', 'Música']);
    await lib.close();
  });

  it('filters by SmartRules (all ops)', async () => {
    const lib = await seeded();
    const ids = async (rules: Parameters<typeof lib.querySync>[0]['filter']) => lib.querySync({ filter: rules, sort: { field: 'title', dir: 'asc' } }).tracks.map((t) => t.id).sort();
    expect(await ids({ match: 'all', rules: [{ field: 'genre', op: 'contains', value: 'house' }] })).toEqual(['t3', 't4']);
    expect(await ids({ match: 'all', rules: [{ field: 'genre', op: 'notContains', value: 'house' }] })).toEqual(['t1', 't2']);
    expect(await ids({ match: 'all', rules: [{ field: 'genre', op: 'is', value: 'HOUSE' }] })).toEqual(['t3']);
    expect(await ids({ match: 'all', rules: [{ field: 'genre', op: 'isNot', value: 'house' }] })).toEqual(['t1', 't2', 't4']);
    expect(await ids({ match: 'all', rules: [{ field: 'bpm', op: 'gt', value: 130 }] })).toEqual(['t1', 't4']);
    expect(await ids({ match: 'all', rules: [{ field: 'bpm', op: 'lt', value: 130 }] })).toEqual(['t2']);
    expect(await ids({ match: 'all', rules: [{ field: 'bpm', op: 'between', value: 118, value2: 137 }] })).toEqual(['t1', 't2']);
    expect(await ids({ match: 'all', rules: [{ field: 'bpm', op: 'is', value: 140 }] })).toEqual(['t4']);
    expect(await ids({ match: 'all', rules: [{ field: 'addedAt', op: 'inLastDays', value: 7 }] })).toEqual(['t1', 't3']);
    expect(await ids({ match: 'all', rules: [{ field: 'key', op: 'keyCompatible', value: '8A' }] })).toEqual(['t1', 't2', 't4']);
    expect(await ids({ match: 'all', rules: [{ field: 'key', op: 'is', value: 'Am' }] })).toEqual(['t1']);
    expect(await ids({ match: 'any', rules: [{ field: 'rating', op: 'is', value: 5 }, { field: 'artist', op: 'contains', value: 'fingers' }] })).toEqual(['t2', 't3']);
    expect(await ids({ match: 'all', rules: [{ field: 'rating', op: 'gt', value: 1 }, { field: 'genre', op: 'contains', value: 'house' }] })).toEqual(['t3', 't4']);
    await lib.close();
  });
});

describe('playlists', () => {
  it('folders, manual playlists (no duplicates by default), reorder, move, smart lists, delete', async () => {
    const lib = newLib();
    await lib.putTrackRecords([synth(1), synth(2), synth(3), synth(4, { genre: 'Techno', bpm: 130 })]);
    const changed = vi.fn();
    lib.on('changed', changed);
    const folder = await lib.createPlaylist({ kind: 'folder', name: 'Gigs', parentId: null });
    const sub = await lib.createPlaylist({ kind: 'folder', name: '2026', parentId: folder.id });
    const pl = await lib.createPlaylist({ kind: 'playlist', name: 'Warmup', parentId: sub.id });
    const pl2 = await lib.createPlaylist({ kind: 'playlist', name: 'Peak', parentId: sub.id });
    expect(changed).toHaveBeenCalledWith({ kind: 'playlists', ids: [pl.id] });
    await expect(lib.createPlaylist({ kind: 'playlist', name: 'bad', parentId: pl.id })).rejects.toBeInstanceOf(PlaylistError);

    await lib.addToPlaylist(pl.id, ['t1', 't2', 't1', 'nope']);
    await lib.addToPlaylist(pl.id, ['t2', 't3'], 0);
    expect((await lib.queryTracks({ playlistId: pl.id })).tracks.map((t) => t.id)).toEqual(['t3', 't1', 't2']);
    await lib.moveInPlaylist(pl.id, [0], 2);
    expect((await lib.queryTracks({ playlistId: pl.id })).tracks.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
    expect((await lib.queryTracks({ playlistId: pl.id, sort: { field: 'title', dir: 'desc' } })).tracks.map((t) => t.id)).toEqual(['t3', 't2', 't1']);
    await lib.removeFromPlaylist(pl.id, ['t2']);
    expect((await lib.queryTracks({ playlistId: pl.id })).tracks.map((t) => t.id)).toEqual(['t1', 't3']);

    const dupOk = await lib.createPlaylist({ kind: 'playlist', name: 'Loops', parentId: null, allowDuplicates: true } as never);
    await lib.addToPlaylist(dupOk.id, ['t1', 't1']);
    expect((await lib.queryTracks({ playlistId: dupOk.id })).total).toBe(2);

    // reorder siblings + move between folders
    await lib.updatePlaylist(pl2.id, { order: 0 });
    let nodes = await lib.listPlaylists();
    expect(nodes.filter((n) => n.parentId === sub.id).map((n) => n.name)).toEqual(['Peak', 'Warmup']);
    await lib.movePlaylist(pl.id, folder.id, 0);
    nodes = await lib.listPlaylists();
    expect(nodes.find((n) => n.id === pl.id)!.parentId).toBe(folder.id);
    expect(nodes.filter((n) => n.parentId === folder.id).map((n) => n.name)).toEqual(['Warmup', '2026']);
    await expect(lib.movePlaylist(folder.id, sub.id)).rejects.toThrow(/itself/);

    const smart = await lib.createPlaylist({ kind: 'smart', name: 'Fast techno', parentId: null, rules: { match: 'all', rules: [{ field: 'genre', op: 'is', value: 'techno' }, { field: 'bpm', op: 'gt', value: 125 }] } });
    expect((await lib.queryTracks({ playlistId: smart.id })).tracks.map((t) => t.id)).toEqual(['t4']);
    await lib.updatePlaylist(smart.id, { rules: { match: 'any', rules: [{ field: 'genre', op: 'is', value: 'techno' }], sort: { field: 'bpm', dir: 'desc' }, limit: 1 } });
    expect((await lib.queryTracks({ playlistId: smart.id })).tracks.map((t) => t.id)).toEqual(['t4']);

    // removing tracks purges playlist membership (records only)
    await lib.removeTracks(['t1']);
    expect((await lib.queryTracks({ playlistId: pl.id })).tracks.map((t) => t.id)).toEqual(['t3']);
    expect((await lib.listPlaylists()).find((n) => n.id === pl.id)!.trackIds).toEqual(['t3']);

    // deleting a folder deletes its subtree, never tracks
    await lib.deletePlaylist(folder.id);
    nodes = await lib.listPlaylists();
    expect(nodes.map((n) => n.name).sort()).toEqual(['Fast techno', 'Loops']);
    expect((await lib.queryTracks({})).total).toBe(3);
    await lib.close();
  });

  it('persists across instances', async () => {
    const name = `persist-${Math.random()}`;
    const a = createLibrary({ dbName: name, autoBackup: false });
    await a.putTrackRecords([synth(1)]);
    const p = await a.createPlaylist({ kind: 'playlist', name: 'Keep', parentId: null, trackIds: ['t1'] });
    await a.close();
    const b = createLibrary({ dbName: name, autoBackup: false });
    expect((await b.queryTracks({ playlistId: p.id })).total).toBe(1);
    expect(b.recoveredFromCrash).toBe(false);
    await b.close();
  });
});

describe('history', () => {
  it('records plays, counts, recently played and sessions', async () => {
    const lib = newLib();
    await lib.putTrackRecords([synth(1), synth(2), synth(3)]);
    await lib.recordPlay('t1', 0);
    await lib.recordPlay('t2', 1);
    await lib.recordPlay('t1', 2);
    const t1 = (await lib.getTrack('t1'))!;
    expect(t1.playCount).toBe(2);
    expect(t1.lastPlayedAt).toBeGreaterThan(0);
    const h = await lib.getHistory();
    expect(h.map((e) => e.trackId)).toEqual(['t1', 't2', 't1']);
    expect(h.map((e) => e.deck)).toEqual([2, 1, 0]);
    expect((await lib.getRecentlyPlayed()).map((t) => t.id)).toEqual(['t1', 't2']);
    expect((await lib.queryTracks({ playlistId: RECENTLY_PLAYED_ID })).total).toBe(2);
    const sessions = await lib.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].plays).toBe(3);
    expect((await lib.queryTracks({ playlistId: `@history:${sessions[0].sessionId}` })).tracks.map((t) => t.id)).toEqual(['t1', 't2', 't1']);
    expect((await lib.queryTracks({ filter: { match: 'all', rules: [{ field: 'lastPlayedAt', op: 'inLastDays', value: 1 }] } })).total).toBe(2);
    await lib.close();
  });

  it('starts a new session after the configured gap', async () => {
    const lib = newLib({ sessionGapMs: 0 });
    await lib.putTrackRecords([synth(1)]);
    await lib.recordPlay('t1', 0);
    await lib.recordPlay('t1', 0);
    expect(await lib.getSessions()).toHaveLength(2);
    await lib.close();
  });
});

describe('analysis, grid, cues, settings', () => {
  it('saves analysis, keeps user overrides and locked grids', async () => {
    const lib = newLib();
    await lib.putTrackRecords([synth(1, { bpm: 100, analysisStatus: 'running' })]);
    await lib.saveAnalysis('t1', analysis(128));
    let t = (await lib.getTrack('t1'))!;
    expect(t).toMatchObject({ bpm: 128, key: { tonic: 2, mode: 'minor' }, analysisStatus: 'done', duration: 200 });
    const a = (await lib.getAnalysis('t1'))!;
    expect(a.waveform.peak).toBeInstanceOf(Uint8Array);
    expect(a.waveform.peak[3]).toBe(200);

    await lib.updateTrack('t1', { userBpm: 127.5, userKey: '9A' as never });
    t = (await lib.getTrack('t1'))!;
    expect(t.userKey).toEqual({ tonic: 4, mode: 'minor' });
    expect(lib.querySync({ filter: { match: 'all', rules: [{ field: 'bpm', op: 'is', value: 127.5 }] } }).total).toBe(1);

    const locked: BeatGrid = { anchors: [{ sec: 0.25, bpm: 126, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 1, locked: true };
    await lib.saveBeatGrid('t1', locked);
    await lib.saveAnalysis('t1', analysis(131));
    const after = (await lib.getAnalysis('t1'))!;
    expect(after.beatGrid).toEqual(locked);
    expect(after.bpm).toBe(131); // the rest of the analysis is updated
    t = (await lib.getTrack('t1'))!;
    expect(t.bpm).toBe(126); // tag bpm follows the locked grid
    expect(t.userBpm).toBe(127.5); // user override untouched

    const unlocked: BeatGrid = { ...locked, locked: false };
    await lib.saveBeatGrid('t1', unlocked);
    await lib.saveAnalysis('t1', analysis(132));
    expect((await lib.getAnalysis('t1'))!.beatGrid.anchors[0].bpm).toBe(132);

    await lib.saveCues('t1', [{ id: 'c1', kind: 'hot', slot: 0, sec: 1.5, color: '#ff0000' }, { id: 'bad', kind: 'hot', sec: NaN, color: '#000' }]);
    expect(await lib.getCues('t1')).toEqual([{ id: 'c1', kind: 'hot', slot: 0, sec: 1.5, color: '#ff0000' }]);
    expect(await lib.getCues('nope')).toEqual([]);
    await lib.close();
  });

  it('settings key/value + change events', async () => {
    const lib = newLib();
    const cb = vi.fn();
    const all = vi.fn();
    lib.onSetting('ui', cb);
    lib.onSetting('*', all);
    expect(await lib.getSetting('ui')).toBeUndefined();
    await lib.setSetting('ui', { layout: '4deck', zoom: 1.5 });
    await lib.setSetting('audio', { latency: 0.01 });
    expect(await lib.getSetting('ui')).toEqual({ layout: '4deck', zoom: 1.5 });
    expect(cb).toHaveBeenCalledTimes(1);
    expect(all).toHaveBeenCalledTimes(2);
    const changed = vi.fn();
    const off = lib.on('changed', changed);
    await lib.putTrackRecords([synth(9)]);
    await lib.updateTrack('t9', { rating: 9 });
    expect((await lib.getTrack('t9'))!.rating).toBe(5);
    off();
    await lib.updateTrack('t9', { rating: 1 });
    expect(changed).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenLastCalledWith({ kind: 'tracks', ids: ['t9'] });
    await lib.close();
  });
});

describe('drag and drop', () => {
  const item = (o: Record<string, unknown>) => ({ kind: 'file', type: '', getAsFile: () => null, ...o });
  it('uses FileSystemHandles when available (Chromium) and File copies otherwise', async () => {
    const lib = newLib();
    const handleFile = new FakeFileHandle('h.mp3', mp3File('h.mp3', 'Handle', 'X'));
    const dir = new FakeDirHandle('Dropped', [new FakeFileHandle('d.mp3', mp3File('d.mp3', 'InDir', 'X'))]);
    const plain = mp3File('f.mp3', 'Plain', 'X');
    const dt = {
      items: [
        item({ getAsFileSystemHandle: async () => handleFile }),
        item({ getAsFileSystemHandle: async () => dir }),
        item({ getAsFile: () => plain }), // Firefox / Safari path
        item({ getAsFile: () => new File(['x'], 'readme.txt') }),
      ],
      files: [],
    } as unknown as DataTransfer;
    const r = await lib.importDataTransfer(dt);
    const byTitle = Object.fromEntries(r.imported.map((t) => [t.title, t.source.kind]));
    expect(byTitle).toEqual({ Handle: 'handle', InDir: 'handle', Plain: 'blob' });
    await lib.close();
  });
});
