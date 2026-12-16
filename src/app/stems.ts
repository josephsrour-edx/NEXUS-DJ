/**
 * Stems integration (architect layer): connects StemService (separation + cache) to the decks,
 * the control registry (MIDI / keyboard / UI) and settings. Per deck it tracks the separation
 * status of the loaded track and attaches stems as soon as they exist.
 */
import { absolute, button, toggle } from '../core/controls';
import type { Emitter } from '../core/emitter';
import type { DeckId, IAudioEngine, IControlRegistry, ILibrary, PcmData, StemDeckState, StemName, TrackId } from '../core/types';
import { DECK_IDS, STEM_NAMES } from '../core/types';
import { DEFAULT_STEM_SETTINGS, StemService, type StemBackend, type StemSettings } from '../stems';
import type { AppEvents, IStems } from './context';

const SETTINGS_KEY = 'stems';
const DECK_PRIORITY = 10;

interface DeckSlot { trackId: TrackId | null; sampleRate: number; length: number; status: StemDeckState['status']; progress: number; error?: string }

export class StemsController implements IStems {
  readonly service: StemService;
  private slots: DeckSlot[] = DECK_IDS.map(() => ({ trackId: null, sampleRate: 0, length: 0, status: 'none', progress: 0 }));
  private model: Promise<boolean> | null = null;
  private off: (() => void)[] = [];

  constructor(
    private engine: IAudioEngine,
    private library: ILibrary,
    private events: Emitter<AppEvents>,
    private decode: (trackId: TrackId) => Promise<PcmData>,
    service?: StemService,
  ) {
    this.service = service ?? new StemService();
    this.off.push(this.service.events.on('job', (info) => {
      for (const d of DECK_IDS) {
        const s = this.slots[d];
        if (s.trackId !== info.trackId || s.status === 'ready') continue;
        if (info.status === 'queued' || info.status === 'separating') {
          s.status = info.status === 'queued' ? 'queued' : 'separating';
          s.progress = info.progress;
          this.emit(d);
        }
      }
    }));
    for (const d of DECK_IDS) {
      const deck = this.engine.decks[d];
      this.off.push(deck.on('stems', () => {
        if (!deck.getState().trackId && this.slots[d].trackId) { this.dropQueued(d, null); this.reset(d); } else this.emit(d);
      }));
    }
  }

  async init(): Promise<void> {
    const saved = await this.library.getSetting<Partial<StemSettings>>(SETTINGS_KEY).catch(() => null);
    if (saved) this.service.settings = { ...DEFAULT_STEM_SETTINGS, ...saved };
  }

  dispose(): void {
    for (const f of this.off) f();
    this.off = [];
    this.service.dispose();
  }

  // ───────── settings / info ─────────
  getSettings(): StemSettings { return { ...this.service.settings }; }
  async setSettings(patch: Partial<StemSettings>): Promise<void> {
    this.service.settings = { ...this.service.settings, ...patch };
    await this.library.setSetting(SETTINGS_KEY, this.service.settings);
    this.events.emit('stems', null);
  }
  modelAvailable(): Promise<boolean> {
    if (!this.model) this.model = this.service.modelAvailable().then((ok) => { if (!ok) this.model = null; return ok; });
    return this.model;
  }
  backend(): StemBackend | null { return this.service.lastBackend; }
  usage() { return this.service.cache.usage(); }
  async clearCache(): Promise<void> {
    await this.service.cache.clear();
    this.events.emit('stems', null);
  }

  // ───────── per deck ─────────
  getDeckState(d: DeckId): StemDeckState {
    const s = this.slots[d];
    const deck = this.engine.decks[d];
    const mix = deck.getStemMix?.() ?? { gains: [1, 1, 1, 1], muted: [false, false, false, false] };
    const ready = !!deck.hasStems?.();
    return { status: ready ? 'ready' : s.status, progress: ready ? 1 : s.progress, gains: mix.gains, muted: mix.muted, error: s.error };
  }

  /** Called by the loader right after a track is on a deck. */
  onTrackLoaded(d: DeckId, trackId: TrackId, sampleRate: number, length: number): void {
    const s = this.slots[d];
    this.dropQueued(d, trackId);
    Object.assign(s, { trackId, sampleRate, length, status: 'none', progress: 0, error: undefined });
    this.emit(d);
    void this.attach(d, trackId, this.service.settings.autoOnLoad);
  }

  /** Separate the track on deck d now (manual trigger, or retry after an error). */
  separateDeck(d: DeckId): void {
    const s = this.slots[d];
    if (s.trackId) void this.attach(d, s.trackId, true);
  }

  /** Separate library tracks in the background so they are ready when loaded. */
  prepare(ids: TrackId[]): void {
    void (async () => {
      if (!(await this.modelAvailable())) { this.modelMissingToast(); return; }
      for (const id of ids) {
        if (await this.service.cache.has(id).catch(() => false)) continue;
        this.service.enqueue(id, () => this.decode(id), 0).catch(() => {});
      }
    })();
  }

  setMute(d: DeckId, stem: StemName, muted: boolean): void { this.engine.decks[d].setStemMute?.(stem, muted); }
  toggleMute(d: DeckId, stem: StemName): void {
    const i = STEM_NAMES.indexOf(stem);
    const m = this.engine.decks[d].getStemMix?.();
    if (m && i >= 0) this.setMute(d, stem, !m.muted[i]);
  }
  setGain(d: DeckId, stem: StemName, gain: number): void { this.engine.decks[d].setStemGain?.(stem, gain); }

  /** Vocals only (toggle back to everything). */
  toggleAcapella(d: DeckId): void {
    const m = this.engine.decks[d].getStemMix?.();
    if (!m) return;
    const isAcapella = !m.muted[0] && m.muted[1] && m.muted[2] && m.muted[3];
    STEM_NAMES.forEach((n, i) => this.setMute(d, n, isAcapella ? false : i !== 0));
  }
  /** Everything but vocals (toggle back to everything). */
  toggleInstrumental(d: DeckId): void {
    const m = this.engine.decks[d].getStemMix?.();
    if (!m) return;
    const isInst = m.muted[0] && !m.muted[1] && !m.muted[2] && !m.muted[3];
    STEM_NAMES.forEach((n, i) => this.setMute(d, n, isInst ? false : i === 0));
  }

  registerControls(registry: IControlRegistry): () => void {
    const off: (() => void)[] = [];
    for (const d of DECK_IDS) {
      const deck = this.engine.decks[d];
      const N = d + 1;
      STEM_NAMES.forEach((name, i) => {
        const label = `Deck ${N} ${name}`;
        off.push(registry.register(toggle(`deck.${N}.stem.${name}`, `${label} on/off`, 'deck',
          () => !(deck.getStemMix?.().muted[i] ?? false),
          (on) => this.setMute(d, name, !on))));
        off.push(registry.register(absolute(`deck.${N}.stem.${name}.vol`, `${label} volume`, 'deck',
          () => deck.getStemMix?.().gains[i] ?? 1,
          (v) => this.setGain(d, name, v))));
      });
      off.push(registry.register(button(`deck.${N}.stem.acapella`, `Deck ${N} acapella (vocals only)`, 'deck', () => this.toggleAcapella(d), undefined, 'trigger')));
      off.push(registry.register(button(`deck.${N}.stem.instrumental`, `Deck ${N} instrumental (no vocals)`, 'deck', () => this.toggleInstrumental(d), undefined, 'trigger')));
      off.push(registry.register(button(`deck.${N}.stem.reset`, `Deck ${N} all stems on`, 'deck', () => STEM_NAMES.forEach((n) => { this.setMute(d, n, false); this.setGain(d, n, 1); }), undefined, 'trigger')));
    }
    return () => off.forEach((f) => f());
  }

  // ───────── internals ─────────
  private reset(d: DeckId): void {
    Object.assign(this.slots[d], { trackId: null, status: 'none', progress: 0, error: undefined });
    this.emit(d);
  }

  /** The deck moves on from its track: a separation that has not started yet is no longer wanted. */
  private dropQueued(d: DeckId, next: TrackId | null): void {
    const prev = this.slots[d].trackId;
    if (!prev || prev === next || this.slots.some((o, i) => i !== d && o.trackId === prev)) return;
    if (this.service.info(prev)?.status === 'queued') this.service.cancel(prev);
  }

  private emit(d: DeckId): void { this.events.emit('stems', d); }

  private modelMissingToast(): void {
    this.events.emit('toast', 'Stems need the AI model file. Run "npm run stems:model" once in the nexus-dj folder, then reload.', 'warn');
  }

  private async attach(d: DeckId, trackId: TrackId, separateIfMissing: boolean): Promise<void> {
    const s = this.slots[d];
    const deck = this.engine.decks[d];
    const still = () => s.trackId === trackId && deck.getState().trackId === trackId;
    try {
      const cached = await this.service.cache.get(trackId, s.sampleRate, s.length).catch(() => null);
      if (!still()) return;
      if (cached) { deck.setStems?.(cached); s.status = 'ready'; this.emit(d); return; }
      if (!separateIfMissing) return;
      if (!(await this.modelAvailable())) {
        if (!still()) return;
        s.status = 'unavailable';
        s.error = 'AI model not installed';
        this.emit(d);
        this.modelMissingToast();
        return;
      }
      s.status = 'queued';
      this.emit(d);
      const stems = await this.service.get(trackId, s.sampleRate, s.length, () => this.decode(trackId), DECK_PRIORITY);
      if (!still()) return;
      if (stems.sampleRate !== s.sampleRate || stems.length !== s.length) throw new Error('Separated stems do not match the loaded track');
      deck.setStems?.(stems);
      s.status = 'ready';
      s.progress = 1;
      this.emit(d);
    } catch (e) {
      if (!still()) return;
      const msg = e instanceof Error ? e.message : String(e);
      s.status = 'error';
      s.error = msg;
      this.emit(d);
      if (!/cancel/i.test(msg)) this.events.emit('toast', `Deck ${d + 1} stems: ${msg}`, 'error');
    }
  }
}
