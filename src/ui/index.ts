/**
 * NEXUS DJ user interface — public entry.
 *
 *   mountApp(root, ctx) → { dispose }
 *
 * The UI talks only to the AppContext interfaces. All on-screen controls
 * dispatch through ctx.controls (source 'ui') so UI, MIDI, HID and keyboard
 * share one code path; state is reflected by polling engine getters in one
 * shared requestAnimationFrame loop.
 */
import '../styles/app.css';
import type { AppContext } from '../app/context';
import { Scope, isTextInput } from './core/dom';
import { Ui } from './core/ui';
import { Workspace } from './layout/workspace';
import { registerUiControls } from './controls';
import { openSettings } from './settings/settings';

export interface MountedApp { dispose(): void }

export function mountApp(root: HTMLElement, ctx: AppContext): MountedApp {
  const scope = new Scope();
  root.classList.add('nx-root');
  const u = new Ui(ctx, root, scope);
  const ws = new Workspace(u, scope, (tab) => openSettings(u, tab));
  root.append(ws.el);
  scope.add(() => { ws.el.remove(); root.classList.remove('nx-root'); });
  scope.add(registerUiControls(u, ws));

  // ───── keyboard focus handling ─────
  // Global shortcuts (ctx.keyboard) are suspended while a text field has focus.
  const syncKeyboard = () => { try { ctx.keyboard.setEnabled(!isTextInput(document.activeElement)); } catch { /* keyboard not ready */ } };
  scope.listen(document, 'focusin', syncKeyboard);
  scope.listen(document, 'focusout', () => setTimeout(syncKeyboard, 0));
  scope.listen(document, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape' && isTextInput(document.activeElement)) { (document.activeElement as HTMLElement).blur(); return; }
    if (isTextInput(e.target)) return;
    // A key already consumed by a global shortcut (ctx.keyboard listens in the window capture phase and
    // calls preventDefault) must not also trigger the UI fallbacks; e.g. '/' is bound to the crossfader by default.
    if (e.defaultPrevented) return;
    if ((e.key === 'f' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
      e.preventDefault();
      ws.browser.focusSearch();
    } else if (e.key === ',' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      openSettings(u);
    }
  });
  // Block the browser context menu inside the app (we provide our own menus) except in text fields.
  scope.listen(root, 'contextmenu', (e: MouseEvent) => { if (!isTextInput(e.target)) e.preventDefault(); });

  // ───── start overlay (audio needs a user gesture) ─────
  bindStartOverlay(ctx, scope, u);

  u.loop.start();
  return { dispose: () => scope.dispose() };
}

function bindStartOverlay(ctx: AppContext, scope: Scope, u: Ui): void {
  const overlay = document.getElementById('nx-start');
  if (!overlay) return;
  const running = () => { try { return ctx.engine.getStats().state === 'running'; } catch { return false; } };
  const hide = () => overlay.classList.add('hidden');
  if (running()) { hide(); return; }
  overlay.classList.remove('hidden');
  const status = overlay.querySelector<HTMLElement>('[data-start-status]');
  const start = async () => {
    if (status) status.textContent = 'Starting audio…';
    try {
      await ctx.engine.resume();
      hide();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (status) status.textContent = `Audio could not start: ${msg}. Click to retry.`;
      u.toast(`Audio could not start: ${msg}`, 'error');
    }
  };
  const onKey = (e: KeyboardEvent) => { if (!overlay.classList.contains('hidden') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); void start(); } };
  scope.listen(overlay, 'click', () => void start());
  scope.listen(document, 'keydown', onKey);
  // If the context gets suspended later (e.g. device change), show the overlay again.
  scope.add(u.loop.add((_n, _d, f) => {
    if (f % 20) return;
    let st = '';
    try { st = ctx.engine.getStats().state; } catch { return; }
    if (st === 'running' && !overlay.classList.contains('hidden')) { hide(); return; }
    if (st === 'suspended' && overlay.classList.contains('hidden') && overlay.dataset.reshow !== 'off') {
      overlay.classList.remove('hidden');
      if (status) status.textContent = 'Audio was suspended by the browser — click to resume.';
    }
  }));
}

export { DEFAULT_UI } from './core/ui';
export { formatKey, formatTime, formatBpm } from './util/format';
