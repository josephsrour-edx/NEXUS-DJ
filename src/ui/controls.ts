/** UI-owned controls (app.browser.*, app.layout.next, app.fullscreen, app.view.library). */
import type { ControlHandler } from '../core/types';
import type { Ui } from './core/ui';
import type { Workspace } from './layout/workspace';

export function registerUiControls(u: Ui, ws: Workspace): () => void {
  const reg = u.app.controls;
  const handlers: ControlHandler[] = [
    {
      descriptor: { id: 'app.browser.scroll', label: 'Browser scroll', group: 'browser', kind: 'relative' },
      apply: (i) => { const steps = Math.round(i.value); if (steps) ws.browser.scroll(steps); },
    },
    {
      descriptor: { id: 'app.browser.up', label: 'Browser up', group: 'browser', kind: 'trigger' },
      apply: (i) => { if (i.value > 0) ws.browser.scroll(-1); },
    },
    {
      descriptor: { id: 'app.browser.down', label: 'Browser down', group: 'browser', kind: 'trigger' },
      apply: (i) => { if (i.value > 0) ws.browser.scroll(1); },
    },
    {
      descriptor: { id: 'app.browser.focus_next', label: 'Browser: switch tree / tracks', group: 'browser', kind: 'trigger' },
      apply: (i) => { if (i.value > 0) ws.browser.focusNext(); },
    },
    {
      descriptor: { id: 'app.layout.next', label: 'Next layout', group: 'app', kind: 'trigger' },
      apply: (i) => { if (i.value > 0) ws.nextLayout(); },
    },
    {
      descriptor: { id: 'app.fullscreen', label: 'Full screen', group: 'app', kind: 'toggle', feedback: true },
      apply: (i) => {
        if (i.value <= 0) return;
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        else void document.documentElement.requestFullscreen().catch((e) => u.toast(`Full screen refused: ${e instanceof Error ? e.message : e}`, 'warn'));
      },
      getValue: () => (document.fullscreenElement ? 1 : 0),
    },
    {
      descriptor: { id: 'app.view.library', label: 'Maximise library', group: 'app', kind: 'toggle', feedback: true },
      apply: (i) => { if (i.value > 0) ws.toggleLibrary(); },
      getValue: () => (ws.libMax ? 1 : 0),
    },
  ];
  const offs = handlers.map((h) => reg.register(h));
  return () => offs.forEach((f) => f());
}
