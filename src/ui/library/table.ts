/** Virtualised, sortable, resizable track table (renders only visible rows). */
import type { TrackId, TrackRecord } from '../../core/types';
import { h, setClass, setText, Scope, observeSize } from '../core/dom';
import { type Ui, trackBpm, trackKey } from '../core/ui';
import { startTrackDrag } from '../core/dnd';
import { computeWindow, resizeColumn, scrollToRow, selectRange } from '../util/vlist';
import { formatBpm, formatDate, formatDuration, formatKey } from '../util/format';
import { COLUMN_SORT, type TableSource } from './source';

export interface Column { key: string; label: string; width: number; align?: 'right' | 'center' }

export const COLUMNS: Column[] = [
  { key: 'art', label: '', width: 34 },
  { key: 'color', label: '●', width: 26, align: 'center' },
  { key: 'title', label: 'Title', width: 260 },
  { key: 'artist', label: 'Artist', width: 180 },
  { key: 'album', label: 'Album', width: 140 },
  { key: 'genre', label: 'Genre', width: 100 },
  { key: 'bpm', label: 'BPM', width: 62, align: 'right' },
  { key: 'key', label: 'Key', width: 50, align: 'center' },
  { key: 'duration', label: 'Time', width: 56, align: 'right' },
  { key: 'rating', label: 'Rating', width: 80 },
  { key: 'comment', label: 'Comment', width: 160 },
  { key: 'added', label: 'Added', width: 86 },
  { key: 'analysis', label: 'Analysis', width: 76 },
];

export const COLOR_TAGS = ['#e8373e', '#ff8a1f', '#ffe14d', '#2fcf5e', '#22c3e6', '#2f6bff', '#a64dff', '#ff4fd1'];

const ROW_H = 26;
const artUrls = new Map<string, string | null>();

export interface TableEvents {
  onActivate(t: TrackRecord, e: MouseEvent | KeyboardEvent): void;
  onContext(ids: TrackId[], e: MouseEvent): void;
  onSelection(ids: TrackId[]): void;
  onEdit(t: TrackRecord, patch: Partial<TrackRecord>): void;
  onColourMenu(t: TrackRecord, e: MouseEvent): void;
}

export class TrackTable {
  readonly el: HTMLElement;
  private head = h('div', { class: 'tt-head', role: 'row' });
  private scroller = h('div', { class: 'tt-scroll', tabIndex: 0, role: 'grid', aria: { label: 'Tracks' } });
  private spacer = h('div', { class: 'tt-spacer' });
  private layer = h('div', { class: 'tt-rows' });
  private empty = h('div', { class: 'tt-empty' });
  private rows: HTMLElement[] = [];
  private src: TableSource | null = null;
  private viewH = 0;
  private selected = new Set<TrackId>();
  private anchor = -1;
  private cursor = -1;
  private widths: Record<string, number> = {};
  private sortKey: string | null = null;
  private sortDir: 'asc' | 'desc' = 'asc';
  private dirty = true;
  emptyText = 'No tracks. Drop audio files or folders here, or use Import.';

  constructor(private u: Ui, scope: Scope, private ev: TableEvents) {
    for (const c of COLUMNS) this.widths[c.key] = u.settings.panelSizes[`col.${c.key}`] ?? c.width;
    this.scroller.append(this.spacer, this.layer);
    this.el = h('div', { class: 'tt' }, this.head, this.scroller, this.empty);
    this.buildHead();
    this.applyWidths();
    observeSize(scope, this.scroller, (_w, hh) => { this.viewH = hh; this.dirty = true; });
    scope.listen(this.scroller, 'scroll', () => { this.dirty = true; this.head.scrollLeft = this.scroller.scrollLeft; });
    scope.listen(this.scroller, 'keydown', (e: KeyboardEvent) => this.onKey(e));
    scope.add(u.loop.add(() => { if (this.dirty) this.render(); }));
    scope.add(u.tracks.onUpdate(() => { this.dirty = true; }));
  }

  setSource(src: TableSource): void {
    this.src = src;
    src.onChange(() => { this.dirty = true; });
    this.selected.clear();
    this.anchor = this.cursor = -1;
    this.scroller.scrollTop = 0;
    if (this.sortKey && src.sortable && COLUMN_SORT[this.sortKey]) src.setSort({ field: COLUMN_SORT[this.sortKey]!, dir: this.sortDir });
    else void src.refresh();
    this.buildHead();
    this.dirty = true;
    this.emitSel();
  }

  get source(): TableSource | null { return this.src; }
  focus(): void { this.scroller.focus(); }
  selectedIds(): TrackId[] { return [...this.selected]; }
  invalidate(): void { this.dirty = true; }

  /** Move the cursor by `delta` rows (browse encoder / arrow keys). */
  move(delta: number, extend = false): void {
    if (!this.src || this.src.total === 0) return;
    const next = Math.max(0, Math.min(this.src.total - 1, (this.cursor < 0 ? -1 : this.cursor) + delta));
    this.selectIndex(next, extend ? 'range' : 'single');
    this.scroller.scrollTop = scrollToRow(next, this.scroller.scrollTop, this.viewH, ROW_H);
    this.dirty = true;
  }

  private colTemplate(): string { return COLUMNS.map((c) => `${this.widths[c.key]}px`).join(' '); }

  private applyWidths(): void {
    const tpl = this.colTemplate();
    this.el.style.setProperty('--tt-cols', tpl);
    const total = COLUMNS.reduce((a, c) => a + this.widths[c.key], 0);
    this.el.style.setProperty('--tt-width', `${total}px`);
  }

  private buildHead(): void {
    this.head.replaceChildren();
    for (const c of COLUMNS) {
      const sortable = !!COLUMN_SORT[c.key] && (this.src?.sortable ?? true);
      const arrow = this.sortKey === c.key ? (this.sortDir === 'asc' ? ' ▲' : ' ▼') : '';
      const cell = h('div', { class: `tt-th${sortable ? ' sortable' : ''}${c.align ? ' ' + c.align : ''}`, role: 'columnheader', title: sortable ? `Sort by ${c.label}` : c.label, text: c.label + arrow });
      if (sortable) cell.addEventListener('click', () => this.sortBy(c.key));
      const grip = h('div', { class: 'tt-grip', title: 'Drag to resize' });
      grip.addEventListener('click', (e) => e.stopPropagation());
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        grip.setPointerCapture(e.pointerId);
        const x0 = e.clientX;
        const w0 = this.widths[c.key];
        const move = (ev: PointerEvent) => { this.widths[c.key] = resizeColumn(w0, ev.clientX - x0, c.key === 'art' ? 24 : 32); this.applyWidths(); };
        const up = () => {
          grip.removeEventListener('pointermove', move);
          grip.removeEventListener('pointerup', up);
          this.u.setPanelSize(`col.${c.key}`, this.widths[c.key]);
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
      });
      cell.append(grip);
      this.head.append(cell);
    }
  }

  private sortBy(key: string): void {
    if (!this.src?.sortable) return;
    const f = COLUMN_SORT[key];
    if (!f) return;
    if (this.sortKey === key) this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
    else { this.sortKey = key; this.sortDir = key === 'rating' || key === 'added' ? 'desc' : 'asc'; }
    this.src.setSort({ field: f, dir: this.sortDir });
    this.buildHead();
  }

  private selectIndex(i: number, mode: 'single' | 'toggle' | 'range'): void {
    if (!this.src) return;
    const t = this.src.get(i);
    if (mode === 'range' && this.anchor >= 0) {
      const [a, b] = selectRange(this.anchor, i);
      this.selected.clear();
      for (let k = a; k <= b; k++) { const r = this.src.get(k); if (r) this.selected.add(r.id); }
    } else if (mode === 'toggle') {
      if (t) { if (this.selected.has(t.id)) this.selected.delete(t.id); else this.selected.add(t.id); }
      this.anchor = i;
    } else {
      this.selected.clear();
      if (t) this.selected.add(t.id);
      this.anchor = i;
    }
    this.cursor = i;
    this.dirty = true;
    this.emitSel();
  }

  private emitSel(): void { this.ev.onSelection([...this.selected]); }

  private onKey(e: KeyboardEvent): void {
    if (!this.src) return;
    if (e.key === 'ArrowDown') { this.move(1, e.shiftKey); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { this.move(-1, e.shiftKey); e.preventDefault(); }
    else if (e.key === 'PageDown') { this.move(Math.floor(this.viewH / ROW_H), e.shiftKey); e.preventDefault(); }
    else if (e.key === 'PageUp') { this.move(-Math.floor(this.viewH / ROW_H), e.shiftKey); e.preventDefault(); }
    else if (e.key === 'Home') { this.move(-1e9); e.preventDefault(); }
    else if (e.key === 'End') { this.move(1e9); e.preventDefault(); }
    else if (e.key === 'Enter') { const t = this.src.get(this.cursor); if (t) this.ev.onActivate(t, e); e.preventDefault(); }
    else if ((e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey)) {
      for (let i = 0; i < this.src.total; i++) { const t = this.src.get(i); if (t) this.selected.add(t.id); }
      this.dirty = true; this.emitSel(); e.preventDefault();
    }
  }

  private makeRow(): HTMLElement {
    const row = h('div', { class: 'tt-row', role: 'row', attrs: { draggable: 'true' } });
    for (const c of COLUMNS) row.append(h('div', { class: `tt-td c-${c.key}${c.align ? ' ' + c.align : ''}`, role: 'gridcell' }));
    row.addEventListener('pointerdown', (e) => {
      const i = Number(row.dataset.index);
      if (e.button === 2 && this.src?.get(i) && this.selected.has(this.src.get(i)!.id)) return;
      if (e.button > 2) return;
      const target = e.target as HTMLElement;
      if (target.closest('.star') || target.closest('.c-color')) return;
      this.selectIndex(i, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'single');
    });
    row.addEventListener('dblclick', (e) => { const t = this.src?.get(Number(row.dataset.index)); if (t) this.ev.onActivate(t, e); });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const t = this.src?.get(Number(row.dataset.index));
      if (!t) return;
      if (!this.selected.has(t.id)) this.selectIndex(Number(row.dataset.index), 'single');
      this.ev.onContext([...this.selected], e);
    });
    row.addEventListener('dragstart', (e) => {
      const t = this.src?.get(Number(row.dataset.index));
      if (!t) { e.preventDefault(); return; }
      const ids = this.selected.has(t.id) ? [...this.selected] : [t.id];
      startTrackDrag(e, ids, ids.length > 1 ? `${ids.length} tracks` : `${t.artist} — ${t.title}`);
    });
    // inline rating / colour
    row.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const t = this.src?.get(Number(row.dataset.index));
      if (!t) return;
      const star = target.closest('.star') as HTMLElement | null;
      if (star) {
        const v = Number(star.dataset.v);
        this.ev.onEdit(t, { rating: t.rating === v ? 0 : v });
        return;
      }
      if (target.closest('.c-color')) this.ev.onColourMenu(t, e);
    });
    return row;
  }

  private fill(row: HTMLElement, t: TrackRecord | undefined, i: number): void {
    const cells = row.children as HTMLCollectionOf<HTMLElement>;
    const sig = t ? `${t.id}|${t.title}|${t.artist}|${t.rating}|${t.colorTag}|${t.analysisStatus}|${t.userBpm}|${t.bpm}|${t.missing}|${this.u.settings.keyNotation}|${artUrls.get(t.artworkId ?? '')}` : `loading${i}`;
    if (row.dataset.sig === sig) return;
    row.dataset.sig = sig;
    setClass(row, 'missing', !!t?.missing);
    if (!t) {
      for (let k = 0; k < cells.length; k++) setText(cells[k], k === 2 ? '…' : '');
      return;
    }
    COLUMNS.forEach((c, k) => {
      const td = cells[k];
      switch (c.key) {
        case 'art': this.fillArt(td, t); break;
        case 'color': td.replaceChildren(h('span', { class: 'swatch', style: { background: t.colorTag ?? 'transparent' }, title: 'Colour tag (click to change)' })); break;
        case 'title': setText(td, (t.missing ? '⚠ ' : '') + (t.title || t.fileName)); td.title = t.missing ? 'File missing — right-click › Relink' : t.title; break;
        case 'artist': setText(td, t.artist); break;
        case 'album': setText(td, t.album); break;
        case 'genre': setText(td, t.genre); break;
        case 'bpm': setText(td, trackBpm(t) ? formatBpm(trackBpm(t), t.userBpm ? 2 : 1) : ''); setClass(td, 'override', t.userBpm != null); break;
        case 'key': setText(td, trackKey(t) ? formatKey(trackKey(t), this.u.settings.keyNotation) : ''); setClass(td, 'override', t.userKey != null); break;
        case 'duration': setText(td, formatDuration(t.duration)); break;
        case 'rating': {
          td.replaceChildren(...[1, 2, 3, 4, 5].map((v) => h('span', { class: `star${v <= t.rating ? ' on' : ''}`, data: { v: String(v) }, text: '★', title: `Rate ${v}` })));
          break;
        }
        case 'comment': setText(td, t.comment); break;
        case 'added': setText(td, formatDate(t.addedAt)); break;
        case 'analysis': {
          const s = t.analysisStatus;
          setText(td, s === 'done' ? '✓' : s === 'running' ? '…' : s === 'queued' ? 'queued' : s === 'error' ? 'error' : '—');
          td.className = `tt-td c-analysis st-${s}`;
          td.title = s === 'error' ? t.analysisError ?? 'Analysis failed' : `Analysis: ${s}`;
          break;
        }
      }
    });
  }

  private fillArt(td: HTMLElement, t: TrackRecord): void {
    const aid = t.artworkId;
    if (!aid) { td.replaceChildren(); return; }
    const url = artUrls.get(aid);
    if (url === undefined) {
      artUrls.set(aid, null);
      this.u.app.library.getArtworkUrl(aid).then((v) => { artUrls.set(aid, v); this.dirty = true; }).catch(() => {});
      td.replaceChildren();
      return;
    }
    if (url) td.replaceChildren(h('img', { attrs: { src: url, alt: '', loading: 'lazy', draggable: 'false' } }));
    else td.replaceChildren();
  }

  private render(): void {
    this.dirty = false;
    const src = this.src;
    const total = src?.total ?? 0;
    setText(this.empty, total === 0 ? this.emptyText : '');
    setClass(this.empty, 'show', total === 0);
    const w = computeWindow(this.scroller.scrollTop, this.viewH, ROW_H, total);
    const hpx = `${w.height}px`;
    if (this.spacer.style.height !== hpx) this.spacer.style.height = hpx;
    this.layer.style.transform = `translateY(${w.offset}px)`;
    if (!src) return;
    src.ensure(w.start, w.end);
    const need = w.end - w.start;
    while (this.rows.length < need) { const r = this.makeRow(); this.rows.push(r); this.layer.append(r); }
    for (let k = 0; k < this.rows.length; k++) {
      const row = this.rows[k];
      if (k >= need) { if (row.style.display !== 'none') row.style.display = 'none'; continue; }
      if (row.style.display) row.style.display = '';
      const i = w.start + k;
      row.dataset.index = String(i);
      const t = src.get(i);
      this.fill(row, t, i);
      setClass(row, 'sel', !!t && this.selected.has(t.id));
      setClass(row, 'cursor', i === this.cursor);
      setClass(row, 'odd', i % 2 === 1);
      setClass(row, 'loaded-deck', !!t && this.isOnDeck(t.id));
    }
  }

  private isOnDeck(id: TrackId): boolean {
    return this.u.app.engine.decks.some((d) => d.getState().trackId === id);
  }
}
