/**
 * Track loading + background analysis orchestration.
 *   library blob → engine.decode → cached analysis (or waveform fast path + full analysis in workers) → deck.load
 * Persists cue/grid edits back to the library and records play history.
 */
import type { AnalysisResult, AnalysisSettings, DeckId, IAnalyzer, IAudioEngine, ILibrary, PcmData, TrackId } from '../core/types';
import { DECK_IDS, DEFAULT_ANALYSIS_SETTINGS } from '../core/types';
import type { Emitter } from '../core/emitter';
import type { AppEvents } from './context';
import { ANALYSIS_VERSION } from '../dsp';

const isolated = () => (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
/** Deck.load may take ownership (transfer) of PCM when not cross-origin isolated; analysis then needs its own copy. */
const clonePcm = (p: PcmData): PcmData => ({ ...p, channels: p.channels.map((c) => c.slice()) });

export class TrackLoader {
  private loadSeq = [0, 0, 0, 0];
  private persisted = DECK_IDS.map(() => ({ cues: '', grid: '' }));
  private played = DECK_IDS.map(() => false);
  private queue: TrackId[] = [];
  private running = new Map<TrackId, Promise<AnalysisResult | null>>();
  private readonly maxParallel: number;
  /** Current analysis preferences (BPM range, constant/dynamic grid, rounding). */
  analysisSettings: AnalysisSettings = { ...DEFAULT_ANALYSIS_SETTINGS };

  constructor(private engine: IAudioEngine, private library: ILibrary, private analyzer: IAnalyzer, private events: Emitter<AppEvents>) {
    this.maxParallel = Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1));
    for (const d of DECK_IDS) this.watchDeck(d);
  }

  private watchDeck(d: DeckId) {
    const deck = this.engine.decks[d];
    deck.on('cues', () => {
      const id = deck.getState().trackId;
      if (!id) return;
      const cues = deck.getCues();
      const s = JSON.stringify(cues);
      if (s === this.persisted[d].cues) return;
      this.persisted[d].cues = s;
      this.library.saveCues(id, cues).catch((e) => this.events.emit('toast', `Could not save cues: ${e}`, 'error'));
    });
    deck.on('grid', () => {
      const id = deck.getState().trackId;
      const g = deck.getBeatGrid();
      if (!id || !g) return;
      const s = JSON.stringify(g);
      if (s === this.persisted[d].grid) return;
      this.persisted[d].grid = s;
      this.library.saveBeatGrid(id, g).catch((e) => this.events.emit('toast', `Could not save beat grid: ${e}`, 'error'));
    });
    deck.on('state', () => {
      const st = deck.getState();
      if (st.playState === 'playing' && st.trackId && !this.played[d]) {
        this.played[d] = true;
        this.library.recordPlay(st.trackId, d).catch(() => {});
      }
    });
  }

  /** Optional hook: a track is now on a deck (stems use it). */
  onDeckLoaded: ((d: DeckId, trackId: TrackId, sampleRate: number, length: number) => void) | null = null;

  /** Decode a library track (used by background jobs that need PCM later, e.g. stems). */
  decode(trackId: TrackId): Promise<PcmData> { return this.decodeTrack(trackId); }

  private async decodeTrack(trackId: TrackId): Promise<PcmData> {
    const blob = await this.library.getAudioBlob(trackId);
    return this.engine.decode(await blob.arrayBuffer());
  }

  async loadTrack(d: DeckId, trackId: TrackId): Promise<void> {
    const seq = ++this.loadSeq[d];
    const deck = this.engine.decks[d];
    this.events.emit('track-loading', d, trackId);
    try {
      const [pcm, cached, cues, track] = await Promise.all([
        this.decodeTrack(trackId),
        this.library.getAnalysis(trackId),
        this.library.getCues(trackId),
        this.library.getTrack(trackId),
      ]);
      void track;
      if (seq !== this.loadSeq[d]) return; // superseded by a newer load
      const valid = cached && cached.version === ANALYSIS_VERSION ? cached : undefined;
      const analysisPcm = valid ? null : isolated() ? pcm : clonePcm(pcm);
      this.persisted[d] = { cues: JSON.stringify(cues), grid: valid ? JSON.stringify(valid.beatGrid) : '' };
      this.played[d] = false;
      const { sampleRate, length } = pcm;
      await deck.load({ trackId, pcm, analysis: valid, cues });
      this.events.emit('track-loaded', d, trackId);
      this.onDeckLoaded?.(d, trackId, sampleRate, length);
      if (analysisPcm) {
        // fast path: waveform first so the deck shows something immediately
        this.analyzer.waveform(analysisPcm).then((w) => {
          const wf = w;
          if (seq === this.loadSeq[d] && deck.getState().trackId === trackId && !deck.getWaveform()) {
            (deck as unknown as { setWaveform?: (w: typeof wf) => void }).setWaveform?.(w);
          }
        }).catch(() => {});
        const a = await this.runAnalysis(trackId, analysisPcm);
        if (a && seq === this.loadSeq[d] && deck.getState().trackId === trackId) {
          const stored = await this.library.getAnalysis(trackId); // respects a locked user grid
          deck.setAnalysis(stored ?? a);
          this.persisted[d].grid = JSON.stringify((stored ?? a).beatGrid);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.events.emit('track-load-error', d, trackId, msg);
      this.events.emit('toast', `Deck ${d + 1}: ${msg}`, 'error');
      throw e;
    }
  }

  async loadSample(slot: number, trackId: TrackId) {
    const [pcm, track, a] = await Promise.all([this.decodeTrack(trackId), this.library.getTrack(trackId), this.library.getAnalysis(trackId)]);
    this.engine.sampler.loadSlot(slot, pcm, track ? `${track.title || track.fileName}` : 'Sample', track?.userBpm ?? a?.bpm ?? track?.bpm ?? null);
  }

  /** Queue background analysis (decodes in the main thread, analyses in workers). */
  analyze(ids: TrackId[], force = false) {
    for (const id of ids) if (!this.queue.includes(id) && !this.running.has(id)) this.queue.push(id);
    void (async () => {
      for (const id of [...ids]) {
        if (!force) {
          const a = await this.library.getAnalysis(id);
          if (a && a.version === ANALYSIS_VERSION) { this.queue = this.queue.filter((x) => x !== id); continue; }
        }
        await this.library.updateTrack(id, { analysisStatus: 'queued' }).catch(() => {});
      }
      this.pump();
    })();
  }

  private pump() {
    while (this.running.size < this.maxParallel && this.queue.length) {
      const id = this.queue.shift()!;
      const p = this.decodeTrack(id)
        .then((pcm) => this.runAnalysis(id, pcm))
        .catch(async (e) => {
          await this.library.updateTrack(id, { analysisStatus: 'error', analysisError: String(e?.message ?? e) }).catch(() => {});
          return null;
        })
        .finally(() => { this.running.delete(id); this.pump(); });
      this.running.set(id, p);
    }
  }

  private async runAnalysis(trackId: TrackId, pcm: PcmData): Promise<AnalysisResult | null> {
    await this.library.updateTrack(trackId, { analysisStatus: 'running' }).catch(() => {});
    try {
      const { bpmRange, gridMode, bpmRounding } = this.analysisSettings;
      const a = await this.analyzer.analyze(trackId, pcm, { bpmRange, gridMode, bpmRounding, onProgress: (p) => this.events.emit('analysis-progress', p) });
      await this.library.saveAnalysis(trackId, a);
      this.events.emit('analysis-done', trackId);
      return a;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/cancel/i.test(msg)) { await this.library.updateTrack(trackId, { analysisStatus: 'none' }).catch(() => {}); return null; }
      await this.library.updateTrack(trackId, { analysisStatus: 'error', analysisError: msg }).catch(() => {});
      this.events.emit('toast', `Analysis failed: ${msg}`, 'warn');
      return null;
    }
  }

  pending() { return this.queue.length + this.running.size; }
}
