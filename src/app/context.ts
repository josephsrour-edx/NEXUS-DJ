import type {
  DeckId, IAnalyzer, IAudioEngine, IControlRegistry, IControllerManager, ILibrary,
  KeyBinding, TrackId, UiSettings, AnalysisProgress, AnalysisSettings, StemDeckState, StemName,
} from '../core/types';
import type { StemBackend, StemSettings } from '../stems';
import type { Emitter } from '../core/emitter';

/** App-level events (integration layer). */
export type AppEvents = {
  'track-loading': [deck: DeckId, trackId: TrackId];
  'track-loaded': [deck: DeckId, trackId: TrackId];
  'track-load-error': [deck: DeckId, trackId: TrackId, error: string];
  'analysis-progress': [p: AnalysisProgress];
  'analysis-done': [trackId: TrackId];
  'ui-settings': [s: UiSettings];
  'analysis-settings': [s: AnalysisSettings];
  'toast': [msg: string, level: 'info' | 'warn' | 'error'];
  'browser-selection': [trackIds: TrackId[]];
  /** Stem status / mix changed on a deck (null = settings or cache changed). */
  'stems': [deck: DeckId | null];
};

/** AI stem separation (vocals / drums / bass / melody) for the decks. */
export interface IStems {
  getDeckState(d: DeckId): StemDeckState;
  separateDeck(d: DeckId): void;
  /** Separate library tracks in the background. */
  prepare(trackIds: TrackId[]): void;
  setMute(d: DeckId, stem: StemName, muted: boolean): void;
  toggleMute(d: DeckId, stem: StemName): void;
  setGain(d: DeckId, stem: StemName, gain: number): void;
  toggleAcapella(d: DeckId): void;
  toggleInstrumental(d: DeckId): void;
  getSettings(): StemSettings;
  setSettings(patch: Partial<StemSettings>): Promise<void>;
  modelAvailable(): Promise<boolean>;
  backend(): StemBackend | null;
  usage(): Promise<{ tracks: number; bytes: number }>;
  clearCache(): Promise<void>;
}

export interface IKeyboardManager {
  getBindings(): KeyBinding[];
  setBindings(b: KeyBinding[]): Promise<void>;
  resetDefaults(): Promise<void>;
  /** Suspend while a text field has focus or while capturing a new binding */
  setEnabled(on: boolean): void;
  /** Capture next key combo (for the shortcut editor) */
  capture(): Promise<Pick<KeyBinding, 'key' | 'mods'>>;
}

/**
 * Composition root handed to the UI. The UI never constructs engines itself;
 * it only talks to these interfaces (so Stage B can swap in native backends).
 */
export interface AppContext {
  engine: IAudioEngine;
  library: ILibrary;
  analyzer: IAnalyzer;
  controllers: IControllerManager;
  controls: IControlRegistry;
  keyboard: IKeyboardManager;
  events: Emitter<AppEvents>;
  /** Load a library track onto a deck: fetch blob → decode → analysis (cached or background) → deck.load */
  loadTrack(deck: DeckId, trackId: TrackId): Promise<void>;
  /** Load a library track into a sampler slot */
  loadSample(slot: number, trackId: TrackId): Promise<void>;
  /** Queue analysis for tracks (background workers). */
  analyze(trackIds: TrackId[], force?: boolean): void;
  /** Analysis preferences (BPM range, constant/dynamic grid, rounding, auto-analyse). Apply to the next analysis. */
  getAnalysisSettings(): AnalysisSettings;
  setAnalysisSettings(patch: Partial<AnalysisSettings>): void;
  getUiSettings(): UiSettings;
  setUiSettings(patch: Partial<UiSettings>): void;
  /** Currently selected tracks in the browser (for load-to-deck controls) */
  getBrowserSelection(): TrackId[];
  setBrowserSelection(ids: TrackId[]): void;
  /** Capability report (browser limitations surfaced in UI) */
  capabilities: Capabilities;
  /** Stem separation (absent in builds without it). */
  stems?: IStems;
}

export interface Capabilities {
  audioWorklet: boolean;
  setSinkId: boolean;
  sharedArrayBuffer: boolean;
  webMidi: boolean;
  webMidiSysex: boolean;
  webHid: boolean;
  fileSystemAccess: boolean;
  offscreenCanvas: boolean;
  persistentStorage: boolean;
}
