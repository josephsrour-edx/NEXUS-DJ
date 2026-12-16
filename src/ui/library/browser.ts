/** Library browser: tree + virtual table, search, import (drop / pickers), load, context menus. */
import type { DeckId, PlaylistNode, TrackId, TrackRecord } from '../../core/types';
import { h, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import type { MenuItem } from '../core/overlay';
import { hasTracks } from '../core/dnd';
import { TrackTable, COLOR_TAGS } from './table';
import { LibraryTree, type TreeSel } from './tree';
import { IdListSource, QuerySource, RECENT_RULES, type TableSource } from './source';
import { editMetadata, editSmartPlaylist } from './dialogs';
import { maintenanceDialog, relinkFromFolder, relinkOne } from './maintenance';
import { splitter } from '../layout/splitter';

const AUDIO_EXT = /\.(mp3|wav|wave|aiff?|flac|ogg|oga|opus|m4a|mp4|aac|webm|alac)$/i;

export class Browser {
  readonly el: HTMLElement;
  readonly table: TrackTable;
  readonly tree: LibraryTree;
  private sel: TreeSel = { kind: 'collection' };
  private search = h('input', { class: 'nx-input search', attrs: { type: 'search', placeholder: 'Search title, artist, album, genre, file…', 'aria-label': 'Search library' } });
  private caption = h('span', { class: 'br-caption' });
  private progress = h('span', { class: 'br-progress' });
  private banner = h('div', { class: 'br-banner' });
  private focusTable = true;

  constructor(private u: Ui, private scope: Scope) {
    this.table = new TrackTable(u, scope, {
      onActivate: (t) => this.loadToBestDeck(t.id),
      onContext: (ids, e) => this.trackMenu(ids, e),
      onSelection: (ids) => u.app.setBrowserSelection(ids),
      onEdit: (t, patch) => { void this.patchTrack(t, patch); },
      onColourMenu: (t, e) => this.colourMenu([t.id], e),
    });
    this.tree = new LibraryTree(u, scope, {
      onSelect: (s) => this.show(s),
      onContext: (node, e, parentId) => this.playlistMenu(node, e, parentId),
    });
    let t: ReturnType<typeof setTimeout> | null = null;
    this.search.addEventListener('input', () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => this.table.source?.setText(this.search.value.trim()), 180);
    });
    this.search.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'Enter') { this.table.focus(); this.table.move(0); e.preventDefault(); } if (e.key === 'Escape') { this.search.value = ''; this.table.source?.setText(''); } });

    const loadBtns = h('div', { class: 'br-load' }, h('span', { class: 'row-label', text: 'LOAD' }),
      ...[0, 1, 2, 3].map((d) => h('button', {
        class: `nx-cbtn sm deck-load${d > 1 ? ' adv' : ''}`, text: String(d + 1), title: `Load selected track to deck ${d + 1}`,
        style: { '--bc': u.deckColor(d) } as unknown as Partial<CSSStyleDeclaration>,
        on: { click: () => this.loadSelected(d as DeckId) },
      })),
      h('button', { class: 'nx-cbtn sm adv', text: 'SMP', title: 'Load selected track into the first free sampler slot', on: { click: () => this.loadSelectedToSampler() } }));
    const toolbar = h('div', { class: 'br-toolbar' },
      this.search, this.caption, this.progress, h('span', { class: 'wf-spacer' }), loadBtns,
      h('button', { class: 'nx-btn', text: 'Import files', title: 'Add audio files to the library', on: { click: () => this.pickFiles() } }),
      h('button', { class: 'nx-btn', text: 'Import folder', title: 'Add a folder (recursively) to the library', on: { click: () => void this.pickFolder() } }),
      h('button', { class: 'nx-icon-btn', text: '⋯', title: 'Library maintenance: backups, export, integrity…', on: { click: () => maintenanceDialog(u) } }));

    const treeWrap = h('div', { class: 'br-tree' }, this.tree.el);
    const main = h('div', { class: 'br-main' }, this.banner, this.table.el);
    const treeW = u.settings.panelSizes['browser.tree'] ?? 200;
    const body = h('div', { class: 'br-body', style: { gridTemplateColumns: `${treeW}px 6px 1fr` } }, treeWrap,
      splitter(u, scope, 'col', 'browser.tree', treeW, 120, 420, (px) => { body.style.gridTemplateColumns = `${px}px 6px 1fr`; }, false, 200), main);
    this.el = h('section', { class: 'browser', aria: { label: 'Library browser' } }, toolbar, body, h('div', { class: 'br-drop', text: 'Drop audio files or folders to import' }));
    this.bindDrop();
    scope.add(u.app.library.on('changed', (e) => {
      if (e.kind === 'tracks' || (e.kind === 'playlists' && this.sel.kind === 'playlist') || (e.kind === 'history' && (this.sel.kind === 'history' || this.sel.kind === 'recent'))) this.debouncedRefresh();
    }));
    scope.add(u.app.events.on('track-loaded', () => this.table.invalidate()));
    scope.listen(this.el, 'focusin', (e: FocusEvent) => { this.focusTable = !treeWrap.contains(e.target as Node); });
    void this.tree.reload();
    this.show(this.sel);
  }

  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private debouncedRefresh(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => { this.refreshTimer = null; void this.table.source?.refresh(); }, 250);
  }

  // ───── views ─────
  private show(s: TreeSel): void {
    this.sel = s;
    const lib = this.u.app.library;
    let src: TableSource;
    let caption = '';
    setText(this.banner, '');
    this.banner.className = 'br-banner';
    this.table.emptyText = 'No tracks here.';
    switch (s.kind) {
      case 'collection':
        src = new QuerySource(lib, {}); caption = 'Collection';
        this.table.emptyText = 'Your collection is empty. Drop audio files or folders here, or use Import files / Import folder.';
        break;
      case 'recent': src = new QuerySource(lib, { filter: RECENT_RULES, sort: RECENT_RULES.sort }); caption = 'Recently played (30 days)'; break;
      case 'history':
        src = new IdListSource(lib, async () => {
          const hist = await lib.getHistory(2000);
          return [...hist].sort((a, b) => b.playedAt - a.playedAt).map((x) => x.trackId);
        });
        caption = 'History';
        break;
      case 'duplicates':
        src = new IdListSource(lib, async () => {
          const groups = await lib.findDuplicates();
          this.setBanner(groups.length ? `${groups.length} group(s) of duplicates (same audio fingerprint). Right-click › Remove from library to clean up — files on disk are never deleted.` : 'No duplicates found.', groups.length ? 'warn' : 'ok');
          return groups.flat();
        });
        caption = 'Duplicates report';
        break;
      case 'missing':
        src = new IdListSource(lib, async () => {
          const ids = await lib.checkMissing();
          this.setBanner(ids.length ? `${ids.length} track(s) whose files cannot be found.` : 'All files are available.', ids.length ? 'warn' : 'ok', ids.length ? { label: 'Relink from folder…', fn: () => void relinkFromFolder(this.u) } : undefined);
          return ids;
        });
        caption = 'Missing files report';
        break;
      case 'playlist': {
        const n = s.node;
        if (n.kind === 'folder') { src = new IdListSource(lib, async () => []); caption = `Folder: ${n.name}`; this.table.emptyText = 'This is a folder — select a playlist inside it.'; break; }
        src = n.kind === 'smart'
          ? new QuerySource(lib, { filter: n.rules, sort: n.rules?.sort })
          : new QuerySource(lib, { playlistId: n.id });
        caption = `${n.kind === 'smart' ? 'Smart playlist' : 'Playlist'}: ${n.name}`;
        break;
      }
    }
    if (this.search.value.trim()) src.setText(this.search.value.trim());
    this.table.setSource(src);
    const upd = () => setText(this.caption, `${caption} · ${src.total.toLocaleString()} track${src.total === 1 ? '' : 's'}`);
    src.onChange(() => { upd(); this.table.invalidate(); });
    upd();
  }

  private setBanner(text: string, level: 'ok' | 'warn', action?: { label: string; fn: () => void }): void {
    this.banner.className = `br-banner show ${level}`;
    this.banner.replaceChildren(h('span', { text }));
    if (action) this.banner.append(h('button', { class: 'nx-btn xs', text: action.label, on: { click: action.fn } }));
  }

  // ───── loading ─────
  private loadToBestDeck(id: TrackId): void {
    const decks = this.u.app.engine.decks;
    const visible = this.u.settings.layout === 'two-deck' ? this.u.settings.twoDeckPair : [0, 1, 2, 3] as DeckId[];
    const empty = visible.find((d) => !decks[d]?.getState().trackId);
    const idle = visible.find((d) => decks[d]?.getState().playState !== 'playing');
    const deck = (empty ?? idle ?? visible[0]) as DeckId;
    void this.u.guard(`Load deck ${deck + 1}`, () => this.u.app.loadTrack(deck, id));
  }

  loadSelected(deck: DeckId): void {
    const ids = this.table.selectedIds();
    if (!ids.length) { this.u.toast('Select a track first', 'warn'); return; }
    if (this.u.has(`deck.${deck + 1}.load`)) this.u.dispatch(`deck.${deck + 1}.load`, 1);
    else void this.u.guard(`Load deck ${deck + 1}`, () => this.u.app.loadTrack(deck, ids[0]));
  }

  private loadSelectedToSampler(slot?: number): void {
    const ids = this.table.selectedIds();
    if (!ids.length) { this.u.toast('Select a track first', 'warn'); return; }
    const slots = this.u.app.engine.sampler.getSlots();
    const s = slot ?? slots.findIndex((x) => !x.loaded);
    if (s < 0) { this.u.toast('All sampler slots are full — right-click a slot to replace it', 'warn'); return; }
    void this.u.guard(`Sampler ${s + 1}`, () => this.u.app.loadSample(s, ids[0]));
  }

  // ───── edits ─────
  private async patchTrack(t: TrackRecord, patch: Partial<TrackRecord>): Promise<void> {
    const r = await this.u.guard('Update track', () => this.u.app.library.updateTrack(t.id, patch));
    if (r) { this.table.source?.patch(r); this.u.tracks.put(r); }
  }

  private colourMenu(ids: TrackId[], e: MouseEvent): void {
    const set = (c: string | null) => { for (const id of ids) { const t = this.findLoaded(id); if (t) void this.patchTrack(t, { colorTag: c }); } };
    this.u.overlays.menu([{ label: 'No colour', action: () => set(null) }, ...COLOR_TAGS.map((c) => ({ label: c, swatch: c, action: () => set(c) }))], e.clientX, e.clientY);
  }

  private findLoaded(id: TrackId): TrackRecord | undefined {
    const src = this.table.source;
    if (!src) return undefined;
    const i = src.indexOf(id);
    return i >= 0 ? src.get(i) : undefined;
  }

  private async trackMenu(ids: TrackId[], e: MouseEvent): Promise<void> {
    const lib = this.u.app.library;
    const recs = ids.map((id) => this.findLoaded(id)).filter((x): x is TrackRecord => !!x);
    const first = recs[0];
    let playlists: PlaylistNode[] = [];
    try { playlists = (await lib.listPlaylists()).filter((p) => p.kind === 'playlist'); } catch { /* ignore */ }
    const inPlaylist = this.sel.kind === 'playlist' && this.sel.node.kind === 'playlist' ? this.sel.node : null;
    const items: MenuItem[] = [
      ...[0, 1, 2, 3].map((d) => ({ label: `Load to deck ${d + 1}`, swatch: this.u.deckColor(d), disabled: !first, action: () => { void this.u.guard('Load', () => this.u.app.loadTrack(d as DeckId, first.id)); } })),
      { label: 'Load to sampler', disabled: !first, submenu: this.u.app.engine.sampler.getSlots().map((s, i) => ({ label: `Slot ${i + 1}${s.loaded ? ` · ${s.name ?? ''}` : ' (empty)'}`, action: () => this.loadSelectedToSampler(i) })) },
      { separator: true, label: '' },
      { label: `Analyse${ids.length > 1 ? ` ${ids.length} tracks` : ''}`, action: () => { this.u.app.analyze(ids, true); this.u.toast(`Queued ${ids.length} track(s) for analysis`, 'info'); } },
      ...(this.u.app.stems ? [{ label: `Prepare stems${ids.length > 1 ? ` (${ids.length} tracks)` : ''}`, action: () => { this.u.app.stems!.prepare(ids); this.u.toast(`Separating stems for ${ids.length} track(s) in the background`, 'info'); } }] : []),
      { label: 'Add to playlist', disabled: !playlists.length, submenu: playlists.map((p) => ({ label: p.name, action: () => { void this.u.guard('Add to playlist', () => lib.addToPlaylist(p.id, ids)); } })) },
      inPlaylist ? { label: `Remove from "${inPlaylist.name}"`, action: () => { void this.u.guard('Remove from playlist', () => lib.removeFromPlaylist(inPlaylist.id, ids)); } } : { label: '', separator: true },
      { label: 'Edit metadata…', disabled: !recs.length, action: () => editMetadata(this.u, recs) },
      { label: 'Rating', submenu: [0, 1, 2, 3, 4, 5].map((r) => ({ label: r ? '★'.repeat(r) : 'none', action: () => recs.forEach((t) => void this.patchTrack(t, { rating: r })) })) },
      { label: 'Colour tag', submenu: [{ label: 'none', action: () => recs.forEach((t) => void this.patchTrack(t, { colorTag: null })) }, ...COLOR_TAGS.map((c) => ({ label: c, swatch: c, action: () => recs.forEach((t) => void this.patchTrack(t, { colorTag: c })) }))] },
      { separator: true, label: '' },
      { label: first?.missing ? 'Relink missing file…' : 'Relink file…', disabled: !first, action: () => relinkOne(this.u, first.id) },
      { label: 'Show missing files report', action: () => this.tree.select({ kind: 'missing' }) },
      { separator: true, label: '' },
      { label: `Remove from library${ids.length > 1 ? ` (${ids.length})` : ''}…`, danger: true, action: async () => {
        if (!(await this.u.overlays.confirm('Remove from library', `Remove ${ids.length} track(s) from the library? Cues, grids and analysis for them are deleted. Audio files on disk are NOT deleted.`, 'Remove', true))) return;
        await this.u.guard('Remove', () => lib.removeTracks(ids));
      } },
    ];
    this.u.overlays.menu(items, e.clientX, e.clientY);
  }

  private playlistMenu(node: PlaylistNode | null, e: MouseEvent, parentId: string | null): void {
    const lib = this.u.app.library;
    const create = async (kind: 'playlist' | 'folder', parent: string | null) => {
      const name = await this.u.overlays.prompt(kind === 'folder' ? 'New folder' : 'New playlist', 'Name', kind === 'folder' ? 'New folder' : 'New playlist');
      if (!name?.trim()) return;
      await this.u.guard('Create', () => lib.createPlaylist({ parentId: parent, kind, name: name.trim(), ...(kind === 'playlist' ? { trackIds: [] } : {}) }));
    };
    const inside = node?.kind === 'folder' ? node.id : parentId;
    const items: MenuItem[] = [
      { label: 'New playlist…', action: () => void create('playlist', inside) },
      { label: 'New folder…', action: () => void create('folder', inside) },
      { label: 'New smart playlist…', action: () => editSmartPlaylist(this.u, null, inside) },
    ];
    if (node) {
      items.push({ separator: true, label: '' });
      if (node.kind === 'smart') items.push({ label: 'Edit rules…', action: () => editSmartPlaylist(this.u, node, node.parentId) });
      items.push({ label: 'Rename…', action: async () => {
        const name = await this.u.overlays.prompt('Rename', 'Name', node.name);
        if (name?.trim()) await this.u.guard('Rename', () => lib.updatePlaylist(node.id, { name: name.trim() }));
      } });
      if (node.parentId) items.push({ label: 'Move to top level', action: () => void this.u.guard('Move', () => lib.updatePlaylist(node.id, { parentId: null })) });
      items.push({ label: 'Delete…', danger: true, action: async () => {
        if (!(await this.u.overlays.confirm('Delete', `Delete ${node.kind} "${node.name}"?${node.kind === 'folder' ? ' Its contents are deleted too.' : ''} Tracks stay in the collection.`, 'Delete', true))) return;
        await this.u.guard('Delete', () => lib.deletePlaylist(node.id));
        if (this.sel.kind === 'playlist' && this.sel.node.id === node.id) this.tree.select({ kind: 'collection' });
      } });
    }
    this.u.overlays.menu(items, e.clientX, e.clientY);
  }

  // ───── import ─────
  private onProgress = (done: number, total: number) => setText(this.progress, total ? `Importing ${done}/${total}…` : '');

  private async runImport(fn: () => Promise<TrackRecord[]>): Promise<void> {
    setText(this.progress, 'Importing…');
    const r = await this.u.guard('Import', fn);
    setText(this.progress, '');
    if (r) {
      this.u.toast(`Imported ${r.length} track${r.length === 1 ? '' : 's'}`, 'info');
      if (r.length) this.u.app.analyze(r.filter((t) => t.analysisStatus !== 'done').map((t) => t.id));
    }
  }

  private pickFiles(): void {
    const input = h('input', { attrs: { type: 'file', multiple: true, accept: 'audio/*,.flac,.aiff,.aif,.m4a,.opus' } });
    input.addEventListener('change', () => {
      const files = [...(input.files ?? [])];
      if (files.length) void this.runImport(() => this.u.app.library.importFiles(files, { onProgress: this.onProgress }));
    });
    input.click();
  }

  private async pickFolder(): Promise<void> {
    if (!('showDirectoryPicker' in window)) {
      // fallback: <input webkitdirectory>
      const input = h('input', { attrs: { type: 'file', multiple: true, webkitdirectory: true } });
      input.addEventListener('change', () => {
        const files = [...(input.files ?? [])].filter((f) => AUDIO_EXT.test(f.name));
        if (files.length) void this.runImport(() => this.u.app.library.importFiles(files, { onProgress: this.onProgress }));
      });
      input.click();
      return;
    }
    let dir: FileSystemDirectoryHandle;
    try { dir = await window.showDirectoryPicker({ mode: 'read' }); } catch { return; }
    await this.runImport(() => this.u.app.library.importDirectory(dir, { onProgress: this.onProgress }));
  }

  private bindDrop(): void {
    let depth = 0;
    const isFiles = (e: DragEvent) => !hasTracks(e) && [...(e.dataTransfer?.types ?? [])].includes('Files');
    this.scope.listen(this.el, 'dragenter', (e: DragEvent) => { if (!isFiles(e)) return; depth++; this.el.classList.add('file-over'); e.preventDefault(); });
    this.scope.listen(this.el, 'dragover', (e: DragEvent) => { if (isFiles(e)) e.preventDefault(); });
    this.scope.listen(this.el, 'dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) this.el.classList.remove('file-over'); });
    this.scope.listen(this.el, 'drop', async (e: DragEvent) => {
      depth = 0;
      this.el.classList.remove('file-over');
      if (!isFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
      const files = [...e.dataTransfer.files];
      type WithHandle = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };
      const handlesP = items.map((i) => (i as WithHandle).getAsFileSystemHandle?.() ?? Promise.resolve(null));
      const handles = await Promise.all(handlesP);
      const dirs = handles.filter((x): x is FileSystemDirectoryHandle => x?.kind === 'directory');
      const fileHandles = handles.filter((x): x is FileSystemFileHandle => x?.kind === 'file' && AUDIO_EXT.test(x.name));
      for (const d of dirs) await this.runImport(() => this.u.app.library.importDirectory(d, { onProgress: this.onProgress }));
      if (fileHandles.length) await this.runImport(() => this.u.app.library.importFiles(fileHandles, { onProgress: this.onProgress }));
      else if (!dirs.length) {
        const audio = files.filter((f) => AUDIO_EXT.test(f.name) || f.type.startsWith('audio/'));
        if (audio.length) await this.runImport(() => this.u.app.library.importFiles(audio, { onProgress: this.onProgress }));
        else this.u.toast('No supported audio files in the drop', 'warn');
      }
    });
  }

  // ───── control-surface hooks (app.browser.*) ─────
  scroll(steps: number): void { if (this.focusTable) this.table.move(steps); else this.tree.move(steps); }
  focusNext(): void { this.focusTable = !this.focusTable; if (this.focusTable) this.table.focus(); else this.tree.focus(); }
  focusSearch(): void { this.search.focus(); this.search.select(); }
}
