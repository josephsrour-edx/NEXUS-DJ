/** Library tree: collection, recent, history, playlists/folders/smart lists (drag to reorder), reports. */
import type { PlaylistNode } from '../../core/types';
import { h, setClass, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { acceptTracks } from '../core/dnd';

export type TreeSel =
  | { kind: 'collection' } | { kind: 'recent' } | { kind: 'history' }
  | { kind: 'duplicates' } | { kind: 'missing' }
  | { kind: 'playlist'; node: PlaylistNode };

export function selKey(s: TreeSel): string { return s.kind === 'playlist' ? `pl:${s.node.id}` : s.kind; }

const PL_MIME = 'application/x-nexus-playlist';

export interface TreeEvents {
  onSelect(s: TreeSel): void;
  onContext(node: PlaylistNode | null, e: MouseEvent, parentId: string | null): void;
}

export class LibraryTree {
  readonly el = h('nav', { class: 'lt', tabIndex: 0, aria: { label: 'Library tree' } });
  private nodes: PlaylistNode[] = [];
  private collapsed = new Set<string>();
  private current = 'collection';
  private items: { key: string; el: HTMLElement; sel: TreeSel }[] = [];

  constructor(private u: Ui, private scope: Scope, private ev: TreeEvents) {
    scope.add(u.app.library.on('changed', (e) => { if (e.kind === 'playlists') void this.reload(); }));
    scope.listen(this.el, 'keydown', (e: KeyboardEvent) => {
      const i = this.items.findIndex((x) => x.key === this.current);
      if (e.key === 'ArrowDown' && i < this.items.length - 1) { this.select(this.items[i + 1].sel); e.preventDefault(); }
      if (e.key === 'ArrowUp' && i > 0) { this.select(this.items[i - 1].sel); e.preventDefault(); }
    });
  }

  async reload(): Promise<void> {
    try { this.nodes = await this.u.app.library.listPlaylists(); } catch (e) { this.nodes = []; console.error(e); }
    this.render();
  }

  select(s: TreeSel): void {
    this.current = selKey(s);
    for (const it of this.items) setClass(it.el, 'sel', it.key === this.current);
    this.ev.onSelect(s);
  }

  /** Move selection by delta (browse encoder in tree focus). */
  move(delta: number): void {
    const i = this.items.findIndex((x) => x.key === this.current);
    const j = Math.max(0, Math.min(this.items.length - 1, i + delta));
    if (this.items[j]) this.select(this.items[j].sel);
  }

  focus(): void { this.el.focus(); }

  private render(): void {
    this.items = [];
    this.el.replaceChildren();
    const item = (sel: TreeSel, icon: string, label: string, depth = 0, extra?: (el: HTMLElement) => void) => {
      const key = selKey(sel);
      const el = h('div', { class: `lt-item${key === this.current ? ' sel' : ''}`, style: { paddingLeft: `${8 + depth * 14}px` }, role: 'treeitem' },
        h('span', { class: 'lt-ico', text: icon }), h('span', { class: 'lt-lbl', text: label }));
      el.addEventListener('click', () => this.select(sel));
      extra?.(el);
      this.items.push({ key, el, sel });
      return el;
    };
    this.el.append(
      h('div', { class: 'lt-head', text: 'LIBRARY' }),
      item({ kind: 'collection' }, '♫', 'Collection'),
      item({ kind: 'recent' }, '◷', 'Recently played'),
      item({ kind: 'history' }, '☰', 'History'));
    const plHead = h('div', { class: 'lt-head' }, h('span', { text: 'PLAYLISTS' }),
      h('button', { class: 'nx-icon-btn xs', text: '+', title: 'New playlist / folder / smart playlist', on: { click: (e) => this.ev.onContext(null, e, null) } }));
    plHead.addEventListener('contextmenu', (e) => { e.preventDefault(); this.ev.onContext(null, e, null); });
    this.el.append(plHead);
    const byParent = new Map<string | null, PlaylistNode[]>();
    for (const n of this.nodes) {
      const k = n.parentId ?? null;
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k)!.push(n);
    }
    for (const list of byParent.values()) list.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    const walk = (parent: string | null, depth: number, seen: Set<string>) => {
      for (const n of byParent.get(parent) ?? []) {
        if (seen.has(n.id)) continue; // guard against cycles
        seen.add(n.id);
        const isFolder = n.kind === 'folder';
        const open = !this.collapsed.has(n.id);
        const icon = isFolder ? (open ? '▾' : '▸') : n.kind === 'smart' ? '⚙' : '≡';
        const el = item({ kind: 'playlist', node: n }, icon, n.name, depth, (row) => this.bindNode(row, n));
        if (isFolder) {
          el.querySelector('.lt-ico')!.addEventListener('click', (e) => {
            e.stopPropagation();
            if (open) this.collapsed.add(n.id); else this.collapsed.delete(n.id);
            this.render();
          });
        }
        if (n.kind === 'playlist') el.append(h('span', { class: 'lt-count', text: String(n.trackIds?.length ?? 0) }));
        this.el.append(el);
        if (isFolder && open) walk(n.id, depth + 1, seen);
      }
    };
    walk(null, 0, new Set());
    if (!this.nodes.length) this.el.append(h('div', { class: 'lt-hint', text: 'No playlists yet — click + to create one.' }));
    this.el.append(
      h('div', { class: 'lt-head', text: 'REPORTS' }),
      item({ kind: 'duplicates' }, '⧉', 'Duplicates'),
      item({ kind: 'missing' }, '⚠', 'Missing files'));
  }

  private bindNode(row: HTMLElement, n: PlaylistNode): void {
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); this.ev.onContext(n, e, n.parentId); });
    row.draggable = true;
    row.addEventListener('dragstart', (e) => { e.dataTransfer?.setData(PL_MIME, n.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; });
    row.addEventListener('dragover', (e) => {
      if (![...(e.dataTransfer?.types ?? [])].includes(PL_MIME)) return;
      e.preventDefault();
      row.classList.add(n.kind === 'folder' ? 'drop-into' : 'drop-before');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-into', 'drop-before'));
    row.addEventListener('drop', (e) => {
      row.classList.remove('drop-into', 'drop-before');
      const id = e.dataTransfer?.getData(PL_MIME);
      if (!id || id === n.id) return;
      e.preventDefault();
      void this.u.guard('Move playlist', () => this.movePlaylist(id, n));
    });
    if (n.kind === 'playlist') {
      acceptTracks(this.scope, row, (ids) => {
        void this.u.guard('Add to playlist', async () => {
          await this.u.app.library.addToPlaylist(n.id, ids);
          this.u.toast(`Added ${ids.length} track${ids.length > 1 ? 's' : ''} to "${n.name}"`, 'info');
        });
      });
    }
  }

  /** Drop on folder → move inside; drop on playlist → place before it (same parent). */
  private async movePlaylist(id: string, target: PlaylistNode): Promise<void> {
    const lib = this.u.app.library;
    const moving = this.nodes.find((x) => x.id === id);
    if (!moving) return;
    // prevent moving a folder into its own descendant
    for (let p: PlaylistNode | undefined = target; p; p = this.nodes.find((x) => x.id === p!.parentId)) {
      if (p.id === id) { this.u.toast('Cannot move a folder into itself', 'warn'); return; }
    }
    if (target.kind === 'folder') {
      const kids = this.nodes.filter((x) => x.parentId === target.id);
      await lib.updatePlaylist(id, { parentId: target.id, order: kids.length ? Math.max(...kids.map((k) => k.order)) + 1 : 0 });
      this.collapsed.delete(target.id);
    } else {
      const siblings = this.nodes.filter((x) => (x.parentId ?? null) === (target.parentId ?? null) && x.id !== id).sort((a, b) => a.order - b.order);
      const idx = siblings.findIndex((x) => x.id === target.id);
      siblings.splice(idx, 0, moving);
      await Promise.all(siblings.map((s, i) => (s.order !== i || s.id === id ? lib.updatePlaylist(s.id, s.id === id ? { order: i, parentId: target.parentId } : { order: i }) : null)));
    }
    await this.reload();
  }
}
