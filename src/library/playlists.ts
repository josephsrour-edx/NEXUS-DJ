/** Playlist tree (folders, manual and smart playlists) kept in memory and persisted per node. */
import type { PlaylistNode, SmartRules, TrackId } from '../core/types';
import type { Db } from './db';
import { uuid, type LibPlaylistNode } from './records';

export class PlaylistError extends Error {
  constructor(msg: string) { super(msg); this.name = 'PlaylistError'; }
}

const cloneNode = (n: LibPlaylistNode): LibPlaylistNode => ({
  ...n,
  ...(n.trackIds ? { trackIds: [...n.trackIds] } : {}),
  ...(n.rules ? { rules: structuredClone(n.rules) } : {}),
});

export function validRules(r: unknown): r is SmartRules {
  const x = r as SmartRules;
  return !!x && (x.match === 'all' || x.match === 'any') && Array.isArray(x.rules);
}

export class Playlists {
  readonly nodes = new Map<string, LibPlaylistNode>();
  constructor(private db: () => Db) {}

  async load(): Promise<void> {
    this.nodes.clear();
    for (const n of await this.db().getAll<LibPlaylistNode>('playlists')) this.nodes.set(n.id, n);
  }

  list(): LibPlaylistNode[] {
    return [...this.nodes.values()]
      .sort((a, b) => (a.parentId ?? '').localeCompare(b.parentId ?? '') || a.order - b.order)
      .map(cloneNode);
  }

  get(id: string): LibPlaylistNode | undefined {
    const n = this.nodes.get(id);
    return n && cloneNode(n);
  }

  require(id: string): LibPlaylistNode {
    const n = this.nodes.get(id);
    if (!n) throw new PlaylistError(`playlist ${id} not found`);
    return n;
  }

  children(parentId: string | null): LibPlaylistNode[] {
    return [...this.nodes.values()].filter((n) => (n.parentId ?? null) === parentId).sort((a, b) => a.order - b.order);
  }

  private checkParent(parentId: string | null, movingId?: string): void {
    if (parentId === null) return;
    const p = this.nodes.get(parentId);
    if (!p) throw new PlaylistError(`parent ${parentId} not found`);
    if (p.kind !== 'folder') throw new PlaylistError('parent must be a folder');
    // no cycles: parent may not be the node itself or one of its descendants
    for (let cur: LibPlaylistNode | undefined = p; cur; cur = cur.parentId ? this.nodes.get(cur.parentId) : undefined) {
      if (cur.id === movingId) throw new PlaylistError('cannot move a folder into itself');
    }
  }

  /** Re-number siblings 0..n-1 placing `node` at `index`; returns changed nodes. */
  private placeAt(node: LibPlaylistNode, parentId: string | null, index: number | undefined): LibPlaylistNode[] {
    const sibs = this.children(parentId).filter((n) => n.id !== node.id);
    const i = index === undefined ? sibs.length : Math.max(0, Math.min(sibs.length, Math.floor(index)));
    sibs.splice(i, 0, node);
    node.parentId = parentId;
    const changed: LibPlaylistNode[] = [];
    sibs.forEach((n, k) => { if (n.order !== k || n === node) { n.order = k; changed.push(n); } });
    return changed;
  }

  async create(input: Omit<PlaylistNode, 'id' | 'order'> & { allowDuplicates?: boolean }): Promise<LibPlaylistNode> {
    if (!input.name?.trim()) throw new PlaylistError('name required');
    if (!['folder', 'playlist', 'smart'].includes(input.kind)) throw new PlaylistError(`bad kind ${input.kind}`);
    const parentId = input.parentId ?? null;
    this.checkParent(parentId);
    const node: LibPlaylistNode = { id: uuid(), parentId, kind: input.kind, name: input.name.trim(), order: 0, createdAt: Date.now() };
    if (input.kind === 'playlist') {
      node.allowDuplicates = !!input.allowDuplicates;
      const ids = input.trackIds ?? [];
      node.trackIds = node.allowDuplicates ? [...ids] : [...new Set(ids)];
    }
    if (input.kind === 'smart') {
      if (!validRules(input.rules)) throw new PlaylistError('smart playlist needs rules {match, rules[]}');
      node.rules = structuredClone(input.rules);
    }
    this.nodes.set(node.id, node);
    const changed = this.placeAt(node, parentId, undefined);
    await this.db().putMany('playlists', changed);
    return cloneNode(node);
  }

  async update(id: string, patch: Partial<LibPlaylistNode>): Promise<LibPlaylistNode> {
    const node = this.require(id);
    if (patch.kind && patch.kind !== node.kind) throw new PlaylistError('cannot change playlist kind');
    const changed = new Set<LibPlaylistNode>([node]);
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new PlaylistError('name required');
      node.name = patch.name.trim();
    }
    if (patch.rules !== undefined) {
      if (node.kind !== 'smart' || !validRules(patch.rules)) throw new PlaylistError('rules only valid on smart playlists');
      node.rules = structuredClone(patch.rules);
    }
    if (patch.allowDuplicates !== undefined && node.kind === 'playlist') node.allowDuplicates = patch.allowDuplicates;
    if (patch.trackIds !== undefined) {
      if (node.kind !== 'playlist') throw new PlaylistError('trackIds only valid on manual playlists');
      node.trackIds = node.allowDuplicates ? [...patch.trackIds] : [...new Set(patch.trackIds)];
    }
    const parentChanged = patch.parentId !== undefined && (patch.parentId ?? null) !== (node.parentId ?? null);
    if (parentChanged || patch.order !== undefined) {
      const parentId = patch.parentId !== undefined ? patch.parentId ?? null : node.parentId ?? null;
      this.checkParent(parentId, node.id);
      const oldParent = node.parentId ?? null;
      for (const c of this.placeAt(node, parentId, patch.order)) changed.add(c);
      if (parentChanged) this.children(oldParent).forEach((n, k) => { if (n.order !== k) { n.order = k; changed.add(n); } });
    }
    await this.db().putMany('playlists', [...changed]);
    return cloneNode(node);
  }

  /** Deletes the node and (for folders) everything below it. Never touches tracks. */
  async delete(id: string): Promise<string[]> {
    const node = this.require(id);
    const doomed: string[] = [];
    const walk = (n: LibPlaylistNode) => { doomed.push(n.id); for (const c of this.children(n.id)) walk(c); };
    walk(node);
    for (const d of doomed) this.nodes.delete(d);
    const changed: LibPlaylistNode[] = [];
    this.children(node.parentId ?? null).forEach((n, k) => { if (n.order !== k) { n.order = k; changed.push(n); } });
    await this.db().write(['playlists'], (s) => {
      for (const d of doomed) s('playlists').delete(d);
      for (const c of changed) s('playlists').put(c);
    });
    return doomed;
  }

  async add(id: string, trackIds: TrackId[], index?: number): Promise<number> {
    const node = this.require(id);
    if (node.kind !== 'playlist') throw new PlaylistError('can only add tracks to manual playlists');
    const list = node.trackIds ?? (node.trackIds = []);
    let ids = trackIds;
    if (!node.allowDuplicates) {
      const have = new Set(list);
      ids = [...new Set(trackIds)].filter((t) => !have.has(t));
    }
    const at = index === undefined ? list.length : Math.max(0, Math.min(list.length, Math.floor(index)));
    list.splice(at, 0, ...ids);
    await this.db().put('playlists', node);
    return ids.length;
  }

  async remove(id: string, trackIds: TrackId[]): Promise<void> {
    const node = this.require(id);
    if (node.kind !== 'playlist') throw new PlaylistError('can only remove tracks from manual playlists');
    const drop = new Set(trackIds);
    node.trackIds = (node.trackIds ?? []).filter((t) => !drop.has(t));
    await this.db().put('playlists', node);
  }

  /** Move entries (by position) inside a manual playlist so they start at `toIndex` (index in the resulting list). */
  async moveEntries(id: string, fromIndexes: number[], toIndex: number): Promise<void> {
    const node = this.require(id);
    if (node.kind !== 'playlist') throw new PlaylistError('not a manual playlist');
    const list = node.trackIds ?? [];
    const pick = new Set(fromIndexes.filter((i) => i >= 0 && i < list.length));
    const moving = list.filter((_, i) => pick.has(i));
    const rest = list.filter((_, i) => !pick.has(i));
    const at = Math.max(0, Math.min(rest.length, Math.floor(toIndex)));
    rest.splice(at, 0, ...moving);
    node.trackIds = rest;
    await this.db().put('playlists', node);
  }

  /** Drop deleted track ids from every manual playlist. Returns changed playlist ids. */
  async purgeTracks(ids: Set<TrackId>): Promise<string[]> {
    const changed: LibPlaylistNode[] = [];
    for (const n of this.nodes.values()) {
      if (n.kind !== 'playlist' || !n.trackIds?.some((t) => ids.has(t))) continue;
      n.trackIds = n.trackIds.filter((t) => !ids.has(t));
      changed.push(n);
    }
    await this.db().putMany('playlists', changed);
    return changed.map((n) => n.id);
  }
}
