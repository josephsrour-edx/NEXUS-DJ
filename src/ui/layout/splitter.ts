/** Drag splitters for resizable panels; sizes persisted via UiSettings.panelSizes. */
import { h, Scope } from '../core/dom';
import type { Ui } from '../core/ui';

/**
 * @param dir 'row' = horizontal bar changing a height, 'col' = vertical bar changing a width
 * @param invert true when the resized panel is below / right of the bar
 */
export function splitter(u: Ui, scope: Scope, dir: 'row' | 'col', key: string, initial: number, min: number, max: number, apply: (px: number) => void, invert = false, def = initial): HTMLElement {
  const el = h('div', { class: `nx-split ${dir}`, role: 'separator', tabIndex: 0, title: 'Drag to resize · double-click to reset', aria: { orientation: dir === 'row' ? 'horizontal' : 'vertical' } });
  let size = initial;
  const set = (px: number, persist: boolean) => {
    const lim = Math.min(max, dir === 'row' ? window.innerHeight - 120 : window.innerWidth - 200);
    size = Math.round(Math.max(min, Math.min(Math.max(min, lim), px)));
    apply(size);
    if (persist) u.setPanelSize(key, size);
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('active');
    const p0 = dir === 'row' ? e.clientY : e.clientX;
    const s0 = size;
    const move = (ev: PointerEvent) => {
      const d = (dir === 'row' ? ev.clientY : ev.clientX) - p0;
      set(s0 + (invert ? -d : d), false);
    };
    const up = () => {
      el.classList.remove('active');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      set(size, true);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
  el.addEventListener('dblclick', () => set(def, true));
  el.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 10;
    const grow = dir === 'row' ? (invert ? 'ArrowUp' : 'ArrowDown') : (invert ? 'ArrowLeft' : 'ArrowRight');
    const shrink = dir === 'row' ? (invert ? 'ArrowDown' : 'ArrowUp') : (invert ? 'ArrowRight' : 'ArrowLeft');
    if (e.key === grow) { set(size + step, true); e.preventDefault(); }
    if (e.key === shrink) { set(size - step, true); e.preventDefault(); }
  });
  void scope;
  return el;
}
