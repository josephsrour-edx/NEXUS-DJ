import { describe, expect, it } from 'vitest';
import { normaliseAnalysisSettings } from '../../../src/app/analysis-settings';
import { DEFAULT_ANALYSIS_SETTINGS } from '../../../src/core/types';

describe('analysis settings', () => {
  it('defaults to a constant grid', () => {
    expect(DEFAULT_ANALYSIS_SETTINGS.gridMode).toBe('constant');
    expect(normaliseAnalysisSettings({})).toEqual(DEFAULT_ANALYSIS_SETTINGS);
  });
  it('keeps valid values and rejects garbage field by field', () => {
    expect(normaliseAnalysisSettings({ bpmRange: [150, 78], gridMode: 'dynamic', bpmRounding: 'whole', autoAnalyze: false }))
      .toEqual({ bpmRange: [78, 150], gridMode: 'dynamic', bpmRounding: 'whole', autoAnalyze: false });
    const bad = normaliseAnalysisSettings({ bpmRange: [100, 105], gridMode: 'x' as never, bpmRounding: 'y' as never });
    expect(bad.bpmRange).toEqual(DEFAULT_ANALYSIS_SETTINGS.bpmRange);
    expect(bad.gridMode).toBe('constant');
    expect(bad.bpmRounding).toBe('auto');
  });
});
