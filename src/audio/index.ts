/**
 * Public entry of the audio module (browser WebAudio + AudioWorklet backend).
 */
import type { IAudioEngine } from '../core/types';
import { AudioEngine, type AudioEngineOptions } from './engine';

export type { AudioEngineOptions } from './engine';
export type { SettingsStore } from './effects';
export { AudioEngine, defaultSettings } from './engine';
export { registerAudioControls, type AudioControlOptions } from './controls';
export { supportsSetSinkId } from './outputs';
export * as beatgrid from './beatgrid';
export * as mixmath from './mixmath';
export { TEMPO_RANGES } from './deck';
export { LOOP_SIZES, LOOP_SIZE_TOKENS } from './beatgrid';

/**
 * Create the browser audio engine. Call `init()` (or `resume()` from a user
 * gesture) before playback. `opts.settings` (e.g. the ILibrary) persists FX presets.
 */
export function createAudioEngine(opts: AudioEngineOptions): IAudioEngine & AudioEngine {
  const mp3Worker = opts.mp3Worker ?? (() => new Worker(new URL('./workers/mp3.worker.ts', import.meta.url), { type: 'module' }));
  return new AudioEngine({ ...opts, mp3Worker });
}

/** Master tempo source for sync / MIDI clock out. */
export function getMasterClock(engine: IAudioEngine): { bpm: number; deck: number | null; beatPhase: number } | null {
  return engine.getMasterClock();
}
