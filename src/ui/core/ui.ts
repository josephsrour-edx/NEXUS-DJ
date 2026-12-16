/** Shared UI context passed to every component. */
import type { AppContext } from '../../app/context';
import type { DeckId, MusicalKey, TrackId, TrackRecord, UiSettings } from '../../core/types';
import { FrameLoop, Scope } from './dom';
import { Overlays } from './overlay';

export const DEFAULT_UI: UiSettings = {
  uiMode: 'simple',
  layout: 'two-deck',
  theme: 'dark',
  accent: '#2fa8ff',
  deckColors: ['#2fa8ff', '#ff8a1f', '#3ddc84', '#d36bff'],
  waveformStyle: 'rgb',
  waveformZoom: 6,
  keyNotation: 'camelot',
  panelSizes: {},
  twoDeckPair: [0, 1],
  showFxPanel: false,
  showSampler: false,
  padMode: ['hotcue', 'hotcue', 'hotcue', 'hotcue'],
};

/** Small cache in front of ILibrary.getTrack (sync reads for per-frame code). */
export class TrackCache {
  private map = new Map<TrackId, TrackRecord | null>();
  private pending = new Set<TrackId>();
  private listeners = new Set<(id: TrackId) => void>();
  constructor(private app: AppContext) {}
  get(id: TrackId | null | undefined): TrackRecord | undefined {
    if (!id) return undefined;
    const v = this.map.get(id);
    if (v !== undefined) return v ?? undefined;
    if (!this.pending.has(id)) {
      this.pending.add(id);
      this.app.library.getTrack(id).then((t) => {
        this.map.set(id, t ?? null);
        for (const l of this.listeners) l(id);
      }).catch(() => this.map.set(id, null)).finally(() => this.pending.delete(id));
    }
    return undefined;
  }
  put(t: TrackRecord): void { this.map.set(t.id, t); for (const l of this.listeners) l(t.id); }
  invalidate(ids?: string[]): void {
    if (!ids) this.map.clear();
    else for (const id of ids) this.map.delete(id);
  }
  onUpdate(cb: (id: TrackId) => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }
}

/** Effective key / bpm of a track (user override > tag/analysis). */
export function trackKey(t: TrackRecord | undefined): MusicalKey | null { return t ? (t.userKey ?? t.key ?? null) : null; }
export function trackBpm(t: TrackRecord | undefined): number | null { return t ? (t.userBpm ?? t.bpm ?? null) : null; }

export class Ui {
  readonly loop = new FrameLoop();
  readonly overlays: Overlays;
  readonly tracks: TrackCache;
  private settingsCache: UiSettings;
  private settingsCbs = new Set<(s: UiSettings) => void>();
  private boundCache = new Map<string, boolean>();
  private boundCheckedAt = 0;

  constructor(readonly app: AppContext, readonly root: HTMLElement, readonly scope: Scope) {
    this.overlays = new Overlays(root, scope);
    this.tracks = new TrackCache(app);
    this.settingsCache = this.normalise(app.getUiSettings());
    scope.add(app.events.on('ui-settings', (s) => {
      this.settingsCache = this.normalise(s);
      for (const cb of this.settingsCbs) cb(this.settingsCache);
    }));
    scope.add(app.library.on('changed', (e) => { if (e.kind === 'tracks') this.tracks.invalidate(e.ids); }));
    scope.add(() => this.loop.stop());
  }

  private normalise(s: Partial<UiSettings> | undefined): UiSettings {
    const m = { ...DEFAULT_UI, ...(s ?? {}) } as UiSettings;
    if (!Array.isArray(m.deckColors) || m.deckColors.length !== 4) m.deckColors = DEFAULT_UI.deckColors;
    if (!Array.isArray(m.padMode) || m.padMode.length !== 4) m.padMode = DEFAULT_UI.padMode;
    if (!m.panelSizes) m.panelSizes = {};
    if (m.uiMode !== 'pro') m.uiMode = 'simple';
    return m;
  }

  get settings(): UiSettings { return this.settingsCache; }

  /** Re-read settings from the app (cheap); used by the frame loop as a fallback when no event was emitted. */
  refreshSettings(): void {
    const s = this.app.getUiSettings();
    if (s && s !== this.rawLast) {
      this.rawLast = s;
      const n = this.normalise(s);
      if (JSON.stringify(n) !== JSON.stringify(this.settingsCache)) {
        this.settingsCache = n;
        for (const cb of this.settingsCbs) cb(n);
      }
    }
  }
  private rawLast: UiSettings | null = null;

  onSettings(cb: (s: UiSettings) => void): () => void { this.settingsCbs.add(cb); return () => this.settingsCbs.delete(cb); }

  setSettings(patch: Partial<UiSettings>): void {
    this.app.setUiSettings(patch);
    // Apply locally too so the UI responds even if the app emits no event.
    this.settingsCache = this.normalise({ ...this.settingsCache, ...patch });
    for (const cb of this.settingsCbs) cb(this.settingsCache);
  }

  setPanelSize(key: string, px: number): void {
    this.setSettings({ panelSizes: { ...this.settingsCache.panelSizes, [key]: Math.round(px) } });
  }

  /** Dispatch a control from the on-screen UI (same path as MIDI / keyboard). */
  dispatch(id: string, value: number, extra?: { fine?: boolean; touch?: boolean }): boolean {
    const ok = this.app.controls.dispatch(id, { value, source: 'ui', ...extra });
    if (!ok && !this.app.controls.get(id)) console.warn(`[ui] control not registered: ${id}`);
    return ok;
  }

  /** Normalised control value for feedback, or null if the control has no getter. */
  ctlValue(id: string): number | null {
    const g = this.app.controls.get(id)?.getValue;
    if (!g) return null;
    try { return g(); } catch { return null; }
  }

  /** Whether a control is registered (cached ~1 s so it is cheap to ask per frame). */
  has(id: string): boolean {
    const now = performance.now();
    if (now - this.boundCheckedAt > 1000) { this.boundCache.clear(); this.boundCheckedAt = now; }
    let v = this.boundCache.get(id);
    if (v === undefined) { v = !!this.app.controls.get(id); this.boundCache.set(id, v); }
    return v;
  }

  deckColor(d: DeckId | number): string { return this.settingsCache.deckColors[d] ?? '#888'; }

  toast(msg: string, level: 'info' | 'warn' | 'error' = 'info'): void { this.overlays.toast(msg, level); }

  /** Run an async action and surface errors as toasts. */
  async guard<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
    try { return await fn(); } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.toast(`${what}: ${msg}`, 'error');
      return undefined;
    }
  }
}
