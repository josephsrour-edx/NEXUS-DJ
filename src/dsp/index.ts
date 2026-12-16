/**
 * NEXUS DJ — DSP module public API.
 * Analysis (worker pool + pure algorithms) and effect algorithms (FxFactory).
 */
export { createAnalyzer, AnalyzerPool, AnalysisCancelledError, InlineWorker, type AnalyzerOptions, type WorkerLike } from './analyzer';
export { ANALYSIS_VERSION, ANALYSIS_RATE, analyzePcm, type AnalyzeOptions, type AnalysisDetails } from './analyze';
export { computeWaveform, waveformCurve, waveformCurveInverse, DEFAULT_POINTS_PER_SECOND } from './waveform';
export { formatKey, parseKey, isKeyCompatible, transposeKey, camelot, rateToSemitones } from './key-notation';
export { chromagram, detectKey, type KeyProfile } from './key';
export { measureLoudness, autoGain, detectSilence, DEFAULT_REFERENCE_LUFS } from './loudness';
export { beatTime, beatIndexAt, gridBeats, roundBpm } from './grid';
export { DEFAULT_BPM_RANGE } from './tempo';
export { fxFactory } from './fx/factory';
export { FX_DESCRIPTORS } from './fx/descriptors';
