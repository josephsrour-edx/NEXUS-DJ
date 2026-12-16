/** DEV-ONLY in-memory ILibrary stub with a large synthetic catalogue (harness only). */
import type {
  AnalysisResult, BeatGrid, CuePoint, DeckId, HistoryEntry, ILibrary, PlaylistNode, SmartRules, TrackId, TrackQuery, TrackRecord,
} from '../../src/core/types';
import { Emitter } from '../../src/core/emitter';
import { rng, synthWaveform } from './stub-engine';

const ARTISTS = ['Kaia Monroe', 'Deltaform', 'Night Transit', 'Oren Vale', 'Sunsetters', 'Lumen Theory', 'Marlo Reyes', 'Fathom Lines', 'Vessel Nine', 'Juno Park', 'The Hollow Signal', 'Arc & Ember'];
const WORDS = ['Midnight', 'Pulse', 'Horizon', 'Echoes', 'Velvet', 'Gravity', 'Neon', 'Drift', 'Afterglow', 'Signal', 'Tides', 'Kinetic', 'Lucid', 'Static', 'Prism', 'Solace', 'Voltage', 'Ritual'];
const GENRES = ['Tech House', 'Deep House', 'Techno', 'Melodic Techno', 'Progressive', 'Drum & Bass', 'Disco', 'Afro House', 'Breaks'];
const COLOURS = [null, null, null, '#e8373e', '#2fcf5e', '#22c3e6', '#ffe14d'];

function makeTrack(i: number): TrackRecord {
  const r = rng(i * 7919 + 13);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const bpm = Math.round((118 + r() * 14) * 100) / 100;
  const duration = 240 + Math.floor(r() * 200);
  const status: TrackRecord['analysisStatus'] = i % 97 === 5 ? 'error' : i % 41 === 3 ? 'queued' : i % 13 === 0 ? 'none' : 'done';
  return {
    id: `t${i}`, source: { kind: 'blob', blobId: `b${i}` }, title: `${pick(WORDS)} ${pick(WORDS)}${r() > 0.7 ? ' (Extended Mix)' : ''}`, artist: pick(ARTISTS),
    album: `${pick(WORDS)} EP`, genre: pick(GENRES), year: 2010 + Math.floor(r() * 16), comment: r() > 0.8 ? 'peak time' : '', rating: Math.floor(r() * 6),
    colorTag: pick(COLOURS), bpm, key: { tonic: Math.floor(r() * 12), mode: r() > 0.4 ? 'minor' : 'major' }, duration, artworkId: i % 3 === 0 ? `a${i % 5}` : null,
    fileName: `track_${i}.mp3`, fileSize: 9e6, fileLastModified: 0, fingerprint: `f${i % 4000 === 1 ? 1 : i}`, format: 'mp3', addedAt: Date.now() - i * 3600e3,
    lastPlayedAt: i < 40 ? Date.now() - i * 86400e3 / 4 : null, playCount: i < 40 ? 3 : 0, analysisStatus: status, analysisError: status === 'error' ? 'Decoder error: unsupported codec' : undefined,
    missing: i % 1500 === 7, userBpm: i === 2 ? 124 : null,
  };
}

function artworkDataUrl(n: number): string {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d')!;
  const hues = [200, 30, 140, 280, 350];
  const g = x.createLinearGradient(0, 0, 64, 64);
  g.addColorStop(0, `hsl(${hues[n]},70%,45%)`);
  g.addColorStop(1, `hsl(${(hues[n] + 60) % 360},60%,20%)`);
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  x.strokeStyle = 'rgba(255,255,255,0.5)';
  x.lineWidth = 3;
  x.beginPath(); x.arc(32, 32, 16 + n * 2, 0, Math.PI * 2); x.stroke();
  return c.toDataURL();
}

export class StubLibrary implements ILibrary {
  private em = new Emitter<{ changed: [{ kind: 'tracks' | 'playlists' | 'history'; ids?: string[] }] }>();
  tracks: TrackRecord[];
  playlists: PlaylistNode[] = [];
  history: HistoryEntry[] = [];
  cues = new Map<TrackId, CuePoint[]>();
  grids = new Map<TrackId, BeatGrid>();
  settings = new Map<string, unknown>();
  constructor(count: number) {
    this.tracks = Array.from({ length: count }, (_, i) => makeTrack(i));
    this.playlists = [
      { id: 'f1', parentId: null, kind: 'folder', name: 'Gigs', order: 0 },
      { id: 'p1', parentId: 'f1', kind: 'playlist', name: 'Warehouse — Saturday', order: 0, trackIds: this.tracks.slice(0, 48).map((t) => t.id) },
      { id: 'p2', parentId: 'f1', kind: 'playlist', name: 'Rooftop sunset', order: 1, trackIds: this.tracks.slice(100, 130).map((t) => t.id) },
      { id: 'p3', parentId: null, kind: 'playlist', name: 'Warm-up', order: 1, trackIds: this.tracks.slice(200, 260).map((t) => t.id) },
      { id: 's1', parentId: null, kind: 'smart', name: '5★ Techno', order: 2, rules: { match: 'all', rules: [{ field: 'genre', op: 'contains', value: 'Techno' }, { field: 'rating', op: 'is', value: 5 }] } },
    ];
    this.history = this.tracks.slice(0, 25).map((t, i) => ({ id: `h${i}`, trackId: t.id, deck: (i % 4) as DeckId, playedAt: Date.now() - i * 300e3, sessionId: 's' }));
  }
  async init(): Promise<void> {}
  async importFiles(): Promise<TrackRecord[]> { return []; }
  async importDirectory(): Promise<TrackRecord[]> { return []; }
  async getTrack(id: TrackId): Promise<TrackRecord | undefined> { return this.tracks[Number(id.slice(1))]; }
  private match(t: TrackRecord, f?: SmartRules): boolean {
    if (!f) return true;
    const res = f.rules.map((r) => {
      const v = (t as unknown as Record<string, unknown>)[r.field];
      switch (r.op) {
        case 'contains': return String(v ?? '').toLowerCase().includes(String(r.value).toLowerCase());
        case 'is': return v === r.value;
        case 'gt': return Number(v) > Number(r.value);
        case 'lt': return Number(v) < Number(r.value);
        case 'inLastDays': return typeof v === 'number' && Date.now() - v < Number(r.value) * 86400e3;
        default: return true;
      }
    });
    return f.match === 'all' ? res.every(Boolean) : res.some(Boolean);
  }
  async queryTracks(q: TrackQuery): Promise<{ tracks: TrackRecord[]; total: number }> {
    let list = this.tracks;
    if (q.playlistId) { const p = this.playlists.find((x) => x.id === q.playlistId); const ids = new Set(p?.trackIds ?? []); list = list.filter((t) => ids.has(t.id)); }
    if (q.filter) list = list.filter((t) => this.match(t, q.filter));
    if (q.text) { const s = q.text.toLowerCase(); list = list.filter((t) => `${t.title} ${t.artist} ${t.album} ${t.genre}`.toLowerCase().includes(s)); }
    if (q.sort) {
      const { field, dir } = q.sort;
      const k = (t: TrackRecord) => (t as unknown as Record<string, unknown>)[field] as string | number | null;
      list = [...list].sort((a, b) => { const x = k(a) ?? '', y = k(b) ?? ''; return (x < y ? -1 : x > y ? 1 : 0) * (dir === 'asc' ? 1 : -1); });
    }
    const off = q.offset ?? 0;
    await new Promise((r) => setTimeout(r, 5));
    return { tracks: list.slice(off, off + (q.limit ?? 200)), total: list.length };
  }
  async updateTrack(id: TrackId, patch: Partial<TrackRecord>): Promise<TrackRecord> {
    const i = Number(id.slice(1));
    this.tracks[i] = { ...this.tracks[i], ...patch };
    this.em.emit('changed', { kind: 'tracks', ids: [id] });
    return this.tracks[i];
  }
  async removeTracks(): Promise<void> {}
  async getAudioBlob(): Promise<Blob> { return new Blob(); }
  async getArtworkUrl(id: string): Promise<string | null> { return artworkDataUrl(Number(id.slice(1)) % 5); }
  async getAnalysis(id: TrackId): Promise<AnalysisResult | undefined> { return analysisFor(this.tracks[Number(id.slice(1))]); }
  async saveAnalysis(): Promise<void> {}
  async getCues(id: TrackId): Promise<CuePoint[]> { return this.cues.get(id) ?? []; }
  async saveCues(id: TrackId, c: CuePoint[]): Promise<void> { this.cues.set(id, c); }
  async saveBeatGrid(id: TrackId, g: BeatGrid): Promise<void> { this.grids.set(id, g); }
  async listPlaylists(): Promise<PlaylistNode[]> { return this.playlists; }
  async createPlaylist(n: Omit<PlaylistNode, 'id' | 'order'>): Promise<PlaylistNode> { const p = { ...n, id: `p${Date.now()}`, order: this.playlists.length }; this.playlists = [...this.playlists, p]; this.em.emit('changed', { kind: 'playlists' }); return p; }
  async updatePlaylist(id: string, patch: Partial<PlaylistNode>): Promise<PlaylistNode> { this.playlists = this.playlists.map((p) => (p.id === id ? { ...p, ...patch } : p)); this.em.emit('changed', { kind: 'playlists' }); return this.playlists.find((p) => p.id === id)!; }
  async deletePlaylist(id: string): Promise<void> { this.playlists = this.playlists.filter((p) => p.id !== id); this.em.emit('changed', { kind: 'playlists' }); }
  async addToPlaylist(id: string, ids: TrackId[]): Promise<void> { this.playlists = this.playlists.map((p) => (p.id === id ? { ...p, trackIds: [...(p.trackIds ?? []), ...ids] } : p)); this.em.emit('changed', { kind: 'playlists' }); }
  async removeFromPlaylist(id: string, ids: TrackId[]): Promise<void> { this.playlists = this.playlists.map((p) => (p.id === id ? { ...p, trackIds: (p.trackIds ?? []).filter((x) => !ids.includes(x)) } : p)); this.em.emit('changed', { kind: 'playlists' }); }
  async recordPlay(): Promise<void> {}
  async getHistory(): Promise<HistoryEntry[]> { return this.history; }
  async findDuplicates(): Promise<TrackId[][]> { return [['t1', 't4001'], ['t1', 't8001']]; }
  async checkMissing(): Promise<TrackId[]> { return this.tracks.filter((t) => t.missing).map((t) => t.id); }
  async relink(id: TrackId): Promise<TrackRecord> { return this.updateTrack(id, { missing: false }); }
  async relinkFromDirectory(): Promise<number> { return 0; }
  async backup(): Promise<{ id: string; createdAt: number; bytes: number }> { return { id: 'b1', createdAt: Date.now(), bytes: 1.2e6 }; }
  async listBackups() { return [{ id: 'b0', createdAt: Date.now() - 86400e3, bytes: 1.1e6, reason: 'auto' }]; }
  async restoreBackup(): Promise<void> {}
  async exportLibrary(): Promise<Blob> { return new Blob(['{}']); }
  async importLibrary(): Promise<void> {}
  async checkIntegrity() { return { ok: true, problems: [], repaired: 0 }; }
  async getSetting<T>(k: string): Promise<T | undefined> { return this.settings.get(k) as T | undefined; }
  async setSetting<T>(k: string, v: T): Promise<void> { this.settings.set(k, v); }
  on(ev: 'changed', cb: (e: { kind: 'tracks' | 'playlists' | 'history'; ids?: string[] }) => void): () => void { return this.em.on(ev, cb); }
}

const analysisCache = new Map<string, AnalysisResult>();
export function analysisFor(t: TrackRecord): AnalysisResult {
  let a = analysisCache.get(t.id);
  if (a) return a;
  const bpm = t.bpm ?? 124;
  const dur = t.duration ?? 300;
  const bar = 240 / bpm;
  const kinds = ['intro', 'build', 'drop', 'break', 'build', 'drop', 'outro'] as const;
  const lens = [16, 16, 32, 16, 8, 32, 0];
  const phrases = [];
  let s = 0.12;
  for (let i = 0; i < kinds.length && s < dur; i++) {
    const e = i === kinds.length - 1 ? dur : Math.min(dur, s + lens[i] * bar);
    phrases.push({ startSec: s, endSec: e, bars: Math.round((e - s) / bar), kind: kinds[i], energy: i % 3 === 2 ? 0.9 : 0.5 });
    s = e;
  }
  a = {
    version: 1, duration: dur, bpm, bpmConfidence: 0.95, beatGrid: { anchors: [{ sec: 0.12, bpm, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 0 },
    key: t.key, keyConfidence: 0.8, lufs: -9, peakDb: -0.3, autoGainDb: -5, silence: { startSec: 0, endSec: dur }, phrases, energy: 0.7,
    waveform: synthWaveform(Number(t.id.slice(1)) + 1, dur, bpm),
  };
  analysisCache.set(t.id, a);
  return a;
}
