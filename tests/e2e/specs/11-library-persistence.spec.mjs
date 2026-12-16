// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// Library, cues, playlists, history and settings survive a page reload; backup/restore and export/import round-trip.
import { describe, it, expect, beforeAll } from '../lib/runner.mjs';

const FILES = ['tagged_info.wav', 'tagged_id3.wav', 'drums_128.wav', 'key_C.wav'];
const snapshot = (s) => s.eval(async () => {
  const lib = window.__nexus.library;
  const { tracks, total } = await lib.queryTracks({ sort: { field: 'title', dir: 'asc' } });
  const pls = await lib.listPlaylists();
  const plTracks = {}; for (const p of pls) if (p.kind !== 'folder') plTracks[p.name] = (await lib.queryTracks({ playlistId: p.id })).tracks.map((t) => t.fileName);
  const cues = {}; for (const t of tracks) cues[t.fileName] = (await lib.getCues(t.id)).map((c) => ({ kind: c.kind, slot: c.slot ?? null, sec: +c.sec.toFixed(4), color: c.color }));
  return {
    total, tracks: tracks.map((t) => ({ f: t.fileName, title: t.title, rating: t.rating, colorTag: t.colorTag, playCount: t.playCount, userBpm: t.userBpm ?? null, analysed: t.analysisStatus })),
    playlists: pls.map((p) => ({ name: p.name, kind: p.kind, parent: pls.find((x) => x.id === p.parentId)?.name ?? null, order: p.order, rules: p.rules ?? null })).sort((a, b) => a.name.localeCompare(b.name)),
    plTracks, cues, history: (await lib.getHistory(10)).length,
  };
});

describe('Library persistence', () => {
  let before = null;
  beforeAll(async (s) => {
    await s.boot();
    await s.eval(async (files) => {
      const q = window.__qa; const lib = window.__nexus.library;
      const recs = await q.importFixtures(files); const id = (n) => recs.find((r) => r.fileName === n).id;
      await lib.updateTrack(id('drums_128.wav'), { rating: 4, colorTag: '#ff0000', userBpm: 127.5 });
      await lib.saveCues(id('drums_128.wav'), [{ id: 'c1', kind: 'hot', slot: 0, sec: 1.875, color: '#00ff00', label: 'drop' }, { id: 'c2', kind: 'memory', sec: 10.3125, color: '#0000ff' }, { id: 'c3', kind: 'loop', slot: 1, sec: 15, endSec: 16.875, color: '#ffff00' }]);
      const folder = await lib.createPlaylist({ parentId: null, kind: 'folder', name: 'QA Folder' });
      const pl = await lib.createPlaylist({ parentId: folder.id, kind: 'playlist', name: 'QA List', trackIds: [] });
      await lib.addToPlaylist(pl.id, [id('key_C.wav'), id('drums_128.wav'), id('tagged_info.wav')]);
      await lib.addToPlaylist(pl.id, [id('tagged_id3.wav')], 0); // insert at top → order matters
      await lib.createPlaylist({ parentId: null, kind: 'smart', name: 'QA Smart 4 stars', rules: { match: 'all', rules: [{ field: 'rating', op: 'gt', value: 3 }] } });
      await lib.recordPlay(id('key_C.wav'), 0);
      await lib.setSetting('qa.custom', { n: 42, s: 'x' });
      window.__nexus.setUiSettings({ layout: 'two-deck' });
      await q.sleep(500);
    }, FILES);
    before = await snapshot(s);
  });

  it('pre-reload state is as written', async () => {
    expect(before.total).toBeGreaterThanOrEqual(FILES.length);
    expect(before.plTracks['QA List']).toEqual(['tagged_id3.wav', 'key_C.wav', 'drums_128.wav', 'tagged_info.wav']);
    expect(before.plTracks['QA Smart 4 stars']).toEqual(['drums_128.wav']);
    expect(before.history).toBeGreaterThanOrEqual(1);
  });

  it('tracks, edits, cues, playlists (incl. order, folders, smart rules) and history survive reload', async (s) => {
    await s.reload();
    const after = await snapshot(s);
    expect(after.total, 'track count').toBe(before.total);
    // analysisStatus 'queued'/'running' is transient (background analysis in flight when the page unloads); the library
    // resets it on open and the app re-queues unfinished analysis on startup, so the persistent record is compared without
    // it. Persistent outcomes ('done'/'error') must survive; unfinished tracks must resume and finish after reload.
    const noStatus = (ts) => ts.map(({ analysed, ...t }) => t);
    expect(noStatus(after.tracks), 'track records').toEqual(noStatus(before.tracks));
    for (const t of before.tracks) if (t.analysed === 'done') expect(after.tracks.find((x) => x.f === t.f)?.analysed, `${t.f} analysis kept`).toBe('done');
    const unfinished = before.tracks.filter((t) => t.analysed !== 'done' && t.analysed !== 'error').map((t) => t.f);
    const resumed = await s.eval(async (files) => {
      const lib = window.__nexus.library; const t0 = Date.now(); let st = {};
      while (Date.now() - t0 < 120000) {
        const { tracks } = await lib.queryTracks({}); st = Object.fromEntries(tracks.filter((t) => files.includes(t.fileName)).map((t) => [t.fileName, t.analysisStatus]));
        if (Object.values(st).every((x) => x === 'done' || x === 'error')) break;
        await window.__qa.sleep(250);
      }
      return st;
    }, unfinished);
    for (const f of unfinished) expect(resumed[f], `${f}: analysis interrupted by reload resumes and finishes`).toBe('done');
    expect(after.cues, 'cues').toEqual(before.cues);
    expect(after.playlists, 'playlist tree').toEqual(before.playlists);
    expect(after.plTracks, 'playlist contents & order').toEqual(before.plTracks);
    expect(after.history, 'history').toBe(before.history);
  }, { timeout: 150000 });

  it('settings and UI settings survive reload', async (s) => {
    await s.reload();
    const r = await s.eval(async () => ({ custom: await window.__nexus.library.getSetting('qa.custom'), layout: window.__nexus.getUiSettings().layout }));
    expect(r.custom).toEqual({ n: 42, s: 'x' });
    expect(r.layout).toBe('two-deck');
  });

  it('audio blobs survive reload (track still decodes and loads on a deck)', async (s) => {
    const r = await s.eval(async () => { const q = window.__qa; const { tracks } = await window.__nexus.library.queryTracks({ text: 'drums_128' }); const t = tracks.find((x) => x.fileName === 'drums_128.wav'); await window.__nexus.loadTrack(0, t.id); await q.sleep(500); const st = q.deck(0); return { dur: st.duration, cues: window.__nexus.engine.decks[0].getCues().length, missing: (await window.__nexus.library.checkMissing()).length }; });
    expect(r.dur).toBeCloseTo(60, 0.05);
    expect(r.cues, 'stored cues delivered to the deck').toBeGreaterThanOrEqual(3);
    expect(r.missing, 'no missing tracks').toBe(0);
  });

  it('integrity check passes', async (s) => {
    const r = await s.eval(() => window.__nexus.library.checkIntegrity());
    expect(r.ok, `problems: ${r.problems.join('; ')}`).toBe(true);
  });
});

describe('Backup / restore / export / import', () => {
  let before = null;
  beforeAll(async (s) => { await s.boot(); before = await snapshot(s); });

  it('manual backup → destructive changes → restore brings everything back', async (s) => {
    const r = await s.eval(async () => {
      const lib = window.__nexus.library; const b = await lib.backup('manual');
      const listed = (await lib.listBackups()).some((x) => x.id === b.id);
      const { tracks } = await lib.queryTracks({}); await lib.removeTracks([tracks[0].id]);
      const pl = (await lib.listPlaylists()).find((p) => p.name === 'QA List'); if (pl) await lib.deletePlaylist(pl.id);
      const mid = (await lib.queryTracks({})).total;
      await lib.restoreBackup(b.id);
      return { b, listed, mid };
    });
    expect(r.listed, 'backup listed').toBe(true);
    expect(r.b.bytes).toBeGreaterThan(0);
    expect(r.mid).toBe(before.total - 1);
    const after = await snapshot(s);
    expect(after.total).toBe(before.total);
    expect(after.playlists).toEqual(before.playlists);
    expect(after.plTracks).toEqual(before.plTracks);
    expect(after.cues).toEqual(before.cues);
  });

  it('exportLibrary → importLibrary into a fresh profile restores metadata and playlists', async (s) => {
    const json = await s.eval(async () => { const blob = await window.__nexus.library.exportLibrary(); return blob.text(); });
    const parsed = JSON.parse(json);
    expect(typeof parsed, 'export is JSON').toBe('object');
    await s.newContext(); await s.boot();
    const empty = await s.eval(() => window.__nexus.library.queryTracks({}).then((r) => r.total));
    expect(empty, 'fresh profile starts empty').toBe(0);
    await s.eval((j) => window.__nexus.library.importLibrary(new Blob([j], { type: 'application/json' })), json);
    const after = await snapshot(s);
    expect(after.total).toBe(before.total);
    expect(after.tracks.map((t) => [t.f, t.title, t.rating])).toEqual(before.tracks.map((t) => [t.f, t.title, t.rating]));
    expect(after.plTracks).toEqual(before.plTracks);
    s.note(`missing after import into a fresh profile (audio not in export = expected unless documented otherwise): ${await s.eval(() => window.__nexus.library.checkMissing().then((m) => m.length))}`);
  });
});
