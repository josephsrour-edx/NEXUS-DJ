/**
 * Row sources for the virtualised track table. Rows are fetched lazily in
 * pages, only for the visible window, so 50k+ track libraries stay fast.
 */
import type { ILibrary, SmartField, SmartRules, TrackId, TrackQuery, TrackRecord } from '../../core/types';
import { pagesFor } from '../util/vlist';

export interface TableSource {
  readonly total: number;
  /** returns undefined when not loaded yet (and schedules the fetch) */
  get(i: number): TrackRecord | undefined;
  /** make sure rows [start,end) are requested */
  ensure(start: number, end: number): void;
  /** whether the column sort is supported */
  readonly sortable: boolean;
  setSort(sort: TrackQuery['sort'] | undefined): void;
  setText(text: string): void;
  refresh(): Promise<void>;
  /** replace a cached record after an inline edit */
  patch(t: TrackRecord): void;
  indexOf(id: TrackId): number;
  onChange(cb: () => void): void;
}

const PAGE = 200;

export class QuerySource implements TableSource {
  total = 0;
  readonly sortable = true;
  private pages = new Map<number, TrackRecord[]>();
  private loading = new Set<number>();
  private gen = 0;
  private cb: () => void = () => {};
  private q: TrackQuery;
  constructor(private lib: ILibrary, base: Omit<TrackQuery, 'limit' | 'offset'>) { this.q = { ...base }; }
  onChange(cb: () => void): void { this.cb = cb; }
  get sort(): TrackQuery['sort'] { return this.q.sort; }
  setSort(sort: TrackQuery['sort'] | undefined): void { this.q.sort = sort; void this.refresh(); }
  setText(text: string): void { this.q.text = text || undefined; void this.refresh(); }
  async refresh(): Promise<void> {
    const g = ++this.gen;
    this.pages.clear();
    this.loading.clear();
    const r = await this.lib.queryTracks({ ...this.q, offset: 0, limit: PAGE });
    if (g !== this.gen) return;
    this.total = r.total;
    this.pages.set(0, r.tracks);
    this.cb();
  }
  get(i: number): TrackRecord | undefined {
    const p = this.pages.get(Math.floor(i / PAGE));
    return p?.[i % PAGE];
  }
  ensure(start: number, end: number): void {
    for (const p of pagesFor(start, Math.min(end, this.total), PAGE)) {
      if (this.pages.has(p) || this.loading.has(p)) continue;
      this.loading.add(p);
      const g = this.gen;
      this.lib.queryTracks({ ...this.q, offset: p * PAGE, limit: PAGE }).then((r) => {
        if (g !== this.gen) return;
        this.pages.set(p, r.tracks);
        this.total = r.total;
        this.cb();
      }).catch((e) => console.error('[ui] queryTracks failed', e)).finally(() => this.loading.delete(p));
    }
  }
  patch(t: TrackRecord): void {
    for (const page of this.pages.values()) {
      const i = page.findIndex((x) => x.id === t.id);
      if (i >= 0) page[i] = t;
    }
    this.cb();
  }
  indexOf(id: TrackId): number {
    for (const [p, page] of this.pages) {
      const i = page.findIndex((x) => x.id === id);
      if (i >= 0) return p * PAGE + i;
    }
    return -1;
  }
}

/** Fixed list of ids (history, reports). Records fetched individually for the visible window. */
export class IdListSource implements TableSource {
  readonly sortable = false;
  private recs = new Map<TrackId, TrackRecord | null>();
  private pending = new Set<TrackId>();
  private cb: () => void = () => {};
  private all: TrackId[] = [];
  private view: TrackId[] = [];
  private text = '';
  constructor(private lib: ILibrary, private loader: () => Promise<TrackId[]>) {}
  get total(): number { return this.view.length; }
  onChange(cb: () => void): void { this.cb = cb; }
  setSort(): void { /* fixed order (e.g. history is chronological) */ }
  setText(text: string): void { this.text = text.trim().toLowerCase(); this.filter(); this.cb(); }
  private filter(): void {
    if (!this.text) { this.view = this.all; return; }
    // text filter only over already-fetched records (lists are small: history / reports)
    this.view = this.all.filter((id) => {
      const r = this.recs.get(id);
      return !r || `${r.title} ${r.artist} ${r.album} ${r.genre}`.toLowerCase().includes(this.text);
    });
  }
  async refresh(): Promise<void> {
    this.all = await this.loader();
    this.recs.clear();
    this.filter();
    this.cb();
    // small lists: prefetch all so search works over everything
    if (this.all.length <= 2000) this.ensure(0, this.all.length);
  }
  get(i: number): TrackRecord | undefined { const id = this.view[i]; return id ? this.recs.get(id) ?? undefined : undefined; }
  ensure(start: number, end: number): void {
    for (let i = start; i < Math.min(end, this.view.length); i++) {
      const id = this.view[i];
      if (this.recs.has(id) || this.pending.has(id)) continue;
      this.pending.add(id);
      this.lib.getTrack(id).then((t) => { this.recs.set(id, t ?? null); this.cb(); }).finally(() => this.pending.delete(id));
    }
  }
  patch(t: TrackRecord): void { if (this.recs.has(t.id)) { this.recs.set(t.id, t); this.cb(); } }
  indexOf(id: TrackId): number { return this.view.indexOf(id); }
}

/** Sort field for a column key, or null when not sortable through queryTracks. */
export const COLUMN_SORT: Record<string, SmartField | null> = {
  art: null, title: 'title', artist: 'artist', album: 'album', genre: 'genre', bpm: 'bpm', key: 'key', duration: 'duration',
  rating: 'rating', color: 'colorTag', comment: 'comment', added: 'addedAt', analysis: null, year: 'year', plays: 'playCount',
};

export const RECENT_RULES: SmartRules = { match: 'all', rules: [{ field: 'lastPlayedAt', op: 'inLastDays', value: 30 }], sort: { field: 'lastPlayedAt', dir: 'desc' } };
