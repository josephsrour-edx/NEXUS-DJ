import type { AnalysisSettings } from '../core/types';
import { DEFAULT_ANALYSIS_SETTINGS } from '../core/types';

/** Validate persisted / patched analysis settings (falls back to defaults field by field). */
export function normaliseAnalysisSettings(s: Partial<AnalysisSettings>): AnalysisSettings {
  const d = DEFAULT_ANALYSIS_SETTINGS;
  const r = s.bpmRange;
  const okRange = Array.isArray(r) && r.length === 2 && r.every((v) => Number.isFinite(v) && v >= 30 && v <= 300) && Math.abs(r[1] - r[0]) >= 20;
  return {
    bpmRange: okRange ? [Math.min(r[0], r[1]), Math.max(r[0], r[1])] : [...d.bpmRange],
    gridMode: s.gridMode === 'dynamic' ? 'dynamic' : 'constant',
    bpmRounding: s.bpmRounding === 'whole' || s.bpmRounding === 'exact' ? s.bpmRounding : 'auto',
    autoAnalyze: typeof s.autoAnalyze === 'boolean' ? s.autoAnalyze : d.autoAnalyze,
  };
}
