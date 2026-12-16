/**
 * Composition root: constructs every module behind its interface and wires
 * them together. The UI only ever sees the resulting AppContext.
 */
import type { AnalysisSettings, DeckId, TrackId, UiSettings } from '../core/types';
import { DEFAULT_ANALYSIS_SETTINGS } from '../core/types';
import { normaliseAnalysisSettings } from './analysis-settings';
import { DECK_IDS } from '../core/types';
import { Emitter } from '../core/emitter';
import { ControlRegistry, button } from '../core/controls';
import type { AppContext, AppEvents, Capabilities } from './context';
import { createAudioEngine, registerAudioControls } from '../audio';
import { createAnalyzer, fxFactory } from '../dsp';
import { createControllerManager } from '../controllers';
import { createLibrary } from '../library';
import { DEFAULT_UI } from '../ui';
import { KeyboardManager } from './keyboard';
import { Pads, DEFAULT_CUSTOM_PADS } from './pads';
import { TrackLoader } from './loader';
import { resumableAnalysis } from './resume';
import { StemsController } from './stems';

export function detectCapabilities(): Capabilities {
  const g = globalThis as any;
  const AC = g.AudioContext;
  return {
    audioWorklet: !!(AC && 'audioWorklet' in AC.prototype),
    setSinkId: !!(AC && 'setSinkId' in AC.prototype),
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined' && g.crossOriginIsolated === true,
    webMidi: typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator,
    webMidiSysex: typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator, // confirmed at init
    webHid: typeof navigator !== 'undefined' && 'hid' in navigator,
    fileSystemAccess: typeof g.showDirectoryPicker === 'function',
    offscreenCanvas: typeof g.OffscreenCanvas !== 'undefined',
    persistentStorage: !!(typeof navigator !== 'undefined' && navigator.storage && 'persist' in navigator.storage),
  };
}

export interface App extends AppContext {
  pads: Pads;
  stems: StemsController;
  loader: TrackLoader;
  start(): Promise<void>;
  getPadInfo(deck: DeckId, pad: number): ReturnType<Pads['info']>;
  dispose(): Promise<void>;
}

export function createApp(): App {
  const events = new Emitter<AppEvents>();
  const controls = new ControlRegistry();
  const library = createLibrary();
  const analyzer = createAnalyzer();
  const engine = createAudioEngine({ fxFactory, settings: library });
  const controllers = createControllerManager({ registry: controls, storage: { get: (k) => library.getSetting(k), set: (k, v) => library.setSetting(k, v) }, clock: () => engine.getMasterClock() });
  const keyboard = new KeyboardManager(controls, library);
  const loader = new TrackLoader(engine, library, analyzer, events);
  const capabilities = detectCapabilities();
  const stems = new StemsController(engine, library, events, (id) => loader.decode(id));
  loader.onDeckLoaded = (d, id, rate, len) => stems.onTrackLoaded(d, id, rate, len);

  let ui: UiSettings = { ...DEFAULT_UI };
  let uiSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let selection: TrackId[] = [];
  let customPads: string[][] = DECK_IDS.map(() => [...DEFAULT_CUSTOM_PADS]);

  const setUiSettings = (patch: Partial<UiSettings>) => {
    ui = { ...ui, ...patch };
    events.emit('ui-settings', ui);
    if (uiSaveTimer) clearTimeout(uiSaveTimer);
    uiSaveTimer = setTimeout(() => { library.setSetting('ui', ui).catch(() => {}); }, 300);
  };

  const setAnalysisSettings = (patch: Partial<AnalysisSettings>) => {
    loader.analysisSettings = normaliseAnalysisSettings({ ...loader.analysisSettings, ...patch });
    events.emit('analysis-settings', loader.analysisSettings);
    library.setSetting('analysis', loader.analysisSettings).catch(() => {});
  };

  const pads = new Pads({ engine, controls, getUi: () => ui, setUi: setUiSettings, getCustom: (d) => customPads[d] });
  const unregister: (() => void)[] = [];

  const app: App = {
    engine, library, analyzer, controllers, controls, keyboard, events, capabilities, pads, loader, stems,
    loadTrack: (d, id) => loader.loadTrack(d, id),
    loadSample: (slot, id) => loader.loadSample(slot, id),
    analyze: (ids, force) => loader.analyze(ids, force),
    getAnalysisSettings: () => loader.analysisSettings,
    setAnalysisSettings,
    getUiSettings: () => ui,
    setUiSettings,
    getBrowserSelection: () => selection,
    setBrowserSelection: (ids) => { selection = [...ids]; events.emit('browser-selection', selection); },
    getPadInfo: (d, k) => pads.info(d, k),

    async start() {
      await library.init();
      const saved = await library.getSetting<UiSettings>('ui');
      if (saved) {
        ui = { ...DEFAULT_UI, ...saved };
        // Settings saved before the simple/pro redesign: start on the new two-deck simple view once.
        if (!('uiMode' in saved)) ui = { ...ui, uiMode: 'simple', layout: 'two-deck', showFxPanel: false };
      }
      const savedAnalysis = await library.getSetting<Partial<AnalysisSettings>>('analysis');
      if (savedAnalysis) loader.analysisSettings = normaliseAnalysisSettings({ ...DEFAULT_ANALYSIS_SETTINGS, ...savedAnalysis });
      const cp = await library.getSetting<string[][]>('pads.custom');
      if (Array.isArray(cp) && cp.length === 4) customPads = cp;
      await keyboard.load();
      keyboard.attach(window);

      unregister.push(registerAudioControls(controls, engine, {
        onRecordingFinished: ({ blob, fileName }) => {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = fileName; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
          events.emit('toast', `Recording saved: ${fileName}`, 'info');
        },
        onError: (e) => events.emit('toast', String((e as Error)?.message ?? e), 'error'),
      }));
      await stems.init().catch((e) => console.warn('[app] stems settings', e));
      unregister.push(stems.registerControls(controls));
      for (const d of DECK_IDS) {
        unregister.push(controls.register(button(`deck.${d + 1}.load`, `Deck ${d + 1} load selected track`, 'deck', () => {
          const id = selection[0];
          if (id) loader.loadTrack(d, id).catch(() => {});
          else events.emit('toast', 'Select a track in the browser first', 'warn');
        }, undefined, 'trigger')));
      }

      const audioSettings = await library.getSetting<Parameters<typeof engine.init>[0]>('audio');
      await engine.init(audioSettings ?? undefined);
      engine.on('error', (e) => events.emit('toast', `Audio: ${String((e as Error)?.message ?? e)}`, 'error'));

      const caps = await controllers.init().catch((e) => { console.warn('[app] controllers init failed', e); return { midi: false, hid: false, sysex: false }; });
      capabilities.webMidi = caps.midi; capabilities.webMidiSysex = caps.sysex; capabilities.webHid = caps.hid;

      // persist audio settings whenever they're applied
      const apply = engine.applySettings.bind(engine);
      engine.applySettings = async (s) => { await apply(s); await library.setSetting('audio', engine.getSettings()); };

      // analyse anything imported that hasn't been analysed (background, never blocks playback)
      library.on('changed', async (e) => {
        if (e.kind !== 'tracks' || !e.ids?.length || !loader.analysisSettings.autoAnalyze) return;
        const fresh: TrackId[] = [];
        for (const id of e.ids) { const t = await library.getTrack(id); if (t && t.analysisStatus === 'none' && !t.missing) fresh.push(id); }
        if (fresh.length) loader.analyze(fresh);
      });

      // Resume background analysis interrupted by a crash/reload: the library resets transient
      // 'queued'/'running' statuses to 'none' on open, so anything not analysed (and present) is re-queued.
      const pendingAnalysis = await resumableAnalysis(library).catch(() => [] as TrackId[]);
      if (pendingAnalysis.length) loader.analyze(pendingAnalysis);

      window.addEventListener('beforeunload', () => { library.setSetting('ui', ui).catch(() => {}); });
    },

    async dispose() {
      keyboard.detach();
      for (const u of unregister) u();
      pads.destroy();
      stems.dispose();
      controllers.dispose();
      analyzer.dispose();
      await engine.dispose();
      controls.dispose();
    },
  };
  return app;
}

