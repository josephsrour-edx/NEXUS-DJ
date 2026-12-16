/**
 * DEV-ONLY UI harness entry. Renders mountApp() against an in-memory stub
 * context so the UI can be developed and screenshotted without the real
 * engine/library. Query params: ?mode=pro&layout=four-deck&fx=1&sampler=0&tracks=50000&play=1&start=1&settings=audio
 */
import { mountApp } from '../../src/ui/index';
import { createStubContext } from './stub-app';
import type { LayoutMode } from '../../src/core/types';

const q = new URLSearchParams(location.search);
const { ctx, engine } = createStubContext({
  tracks: Number(q.get('tracks') ?? 50000),
  preload: q.get('empty') !== '1',
  play: q.get('play') !== '0',
  ui: {
    uiMode: q.get('mode') === 'pro' ? 'pro' : 'simple',
    layout: (q.get('layout') as LayoutMode) ?? 'four-deck',
    showFxPanel: q.get('fx') === '1',
    showSampler: q.get('sampler') === '1',
    waveformStyle: (q.get('style') as 'rgb' | '3band' | 'mono') ?? 'rgb',
    padMode: ['hotcue', 'hotcue', 'roll', 'sampler'],
  },
});
const app = mountApp(document.getElementById('app')!, ctx);
if (q.get('start') !== '1') void engine.resume();
(window as unknown as { __nexus: unknown }).__nexus = { ctx, engine, app };
