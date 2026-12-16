import { describe, expect, it } from 'vitest';
import { createLibrary } from '../../../src/library/index';
import { newLib, synth } from './helpers';

const N = 50_000;

function time<T>(fn: () => T): [T, number] {
  const t0 = performance.now();
  const r = fn();
  return [r, performance.now() - t0];
}

describe('performance at 50k tracks', () => {
  it('queries the in-memory index fast', async () => {
    const lib = newLib();
    const records = Array.from({ length: N }, (_, i) => synth(i, { title: `${['Deep', 'Acid', 'Dark', 'Café'][i % 4]} Track ${i}` }));
    const t0 = performance.now();
    await lib.putTrackRecords(records);
    const insertMs = performance.now() - t0;

    const results: Record<string, number> = {};
    const [all, msAll] = time(() => lib.querySync({ limit: 100 }));
    results['no filter, page 100'] = msAll;
    expect(all.total).toBe(N);

    const [text, msText] = time(() => lib.querySync({ text: 'cafe track 49', limit: 100 }));
    results['text "cafe track 49"'] = msText;
    expect(text.total).toBeGreaterThan(0);
    expect(text.tracks.every((t) => t.title.startsWith('Café') && `${t.title} ${t.artist} ${t.album}`.includes('49'))).toBe(true);

    const [, msSortCold] = time(() => lib.querySync({ sort: { field: 'artist', dir: 'asc' }, limit: 100 }));
    results['sort artist (cold)'] = msSortCold;
    const [, msSortWarm] = time(() => lib.querySync({ sort: { field: 'artist', dir: 'asc' }, offset: 25_000, limit: 100 }));
    results['sort artist (cached), page at 25k'] = msSortWarm;

    const filter = { match: 'all' as const, rules: [
      { field: 'bpm' as const, op: 'between' as const, value: 120, value2: 130 },
      { field: 'key' as const, op: 'keyCompatible' as const, value: '8A' },
      { field: 'genre' as const, op: 'contains' as const, value: 'house' },
    ] };
    const [f, msFilter] = time(() => lib.querySync({ filter, text: 'deep', sort: { field: 'bpm', dir: 'desc' }, limit: 50 }));
    results['text + 3 smart rules + sort bpm'] = msFilter;
    expect(f.tracks.every((t) => t.bpm! >= 120 && t.bpm! <= 130 && t.genre === 'House')).toBe(true);

    const smart = await lib.createPlaylist({ kind: 'smart', name: 'S', parentId: null, rules: { match: 'all', rules: [{ field: 'rating', op: 'gt', value: 3 }], sort: { field: 'title', dir: 'asc' } } });
    const [s, msSmart] = time(() => lib.querySync({ playlistId: smart.id, limit: 100 }));
    results['smart playlist (rating>3, sort title)'] = msSmart;
    expect(s.total).toBe(records.filter((r) => r.rating > 3).length);

    // reopen: init loads 50k records from IndexedDB into the index
    const name = lib.options.dbName;
    await lib.close();
    const t1 = performance.now();
    const re = createLibrary({ dbName: name, autoBackup: false });
    await re.init();
    const initMs = performance.now() - t1;
    expect(re.querySync({}).total).toBe(N);
    await re.close();

    // eslint-disable-next-line no-console
    console.log(`[library perf] ${N} tracks — bulk insert ${insertMs.toFixed(0)} ms, init/load ${initMs.toFixed(0)} ms (fake-indexeddb)\n` +
      Object.entries(results).map(([k, v]) => `  ${k}: ${v.toFixed(1)} ms`).join('\n'));
    // generous ceilings so CI noise doesn't flake; typical numbers are far lower (see report)
    expect(msText).toBeLessThan(150);
    expect(msFilter).toBeLessThan(250);
    expect(msSortWarm).toBeLessThan(50);
  }, 120_000);
});
