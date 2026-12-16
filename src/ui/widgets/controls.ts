/**
 * On-screen controls. Every widget dispatches through ctx.controls (source 'ui')
 * and reflects state by polling a getter in the shared frame loop, touching the
 * DOM only when the value changes.
 */
import { h, setClass, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { rawToValue, valueToRaw, dragRaw, wheelRaw, valueToAngle, valueArc, arcPath, KNOB_SWEEP_DEG, faderPosToValue, clamp01 } from '../util/knobmath';

const SVG = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function unboundTitle(id: string, title: string): string {
  return `${title}\n(not available: control "${id}" is not registered by the engine)`;
}

/** Track bound/unbound state for a control and reflect it as a CSS class. */
function bindAvailability(u: Ui, el: HTMLElement, id: string, title: string, frame: number): void {
  if (frame % 30 !== 0) return;
  const ok = u.has(id);
  if (el.classList.contains('unbound') === ok) {
    setClass(el, 'unbound', !ok);
    el.title = ok ? title : unboundTitle(id, title);
  }
}

// ───────────────────────────── Knob ─────────────────────────────
export interface KnobOpts {
  id: string;
  label: string;
  bipolar?: boolean;
  /** value used on double-click (default 0.5 bipolar / 0 unipolar) */
  def?: number;
  /** feedback getter 0..1; default: control getValue */
  read?: () => number | null;
  /** formats the value for the tooltip / readout */
  format?: (v: number) => string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  color?: string;
  title?: string;
  /** custom dispatch (e.g. direct API when no control id exists) */
  write?: (v: number, fine: boolean) => void;
}

export function knob(u: Ui, scope: Scope, o: KnobOpts): HTMLElement {
  const bip = !!o.bipolar;
  const def = o.def ?? (bip ? 0.5 : 0);
  const R = 16;
  const C = 20;
  const track = svg('path', { d: arcPath(C, C, R, -KNOB_SWEEP_DEG / 2, KNOB_SWEEP_DEG / 2), class: 'k-track' });
  const val = svg('path', { d: '', class: 'k-val' });
  const body = svg('circle', { cx: C, cy: C, r: 12.5, class: 'k-body' });
  const ptr = svg('line', { x1: C, y1: C - 4, x2: C, y2: C - 12, class: 'k-ptr' });
  const s = svg('svg', { viewBox: '0 0 40 40', class: 'k-svg' });
  s.append(track, val, body, ptr);
  if (bip) s.append(svg('circle', { cx: C, cy: 2.2, r: 1.2, class: 'k-detent' }));
  const readout = h('span', { class: 'k-readout' });
  const title = o.title ?? o.label;
  const el = h('div', { class: `nx-knob ${o.size ?? 'md'}`, tabIndex: 0, title, role: 'slider', aria: { label: o.label, valuemin: '0', valuemax: '1' } },
    s, h('span', { class: 'k-label', text: o.label }), readout);
  if (o.color) el.style.setProperty('--kc', o.color);

  let local = def;
  let raw = valueToRaw(def, bip);
  let last = NaN;
  let dragging = false;

  const send = (v: number, fine: boolean) => {
    local = v;
    if (o.write) o.write(v, fine); else u.dispatch(o.id, v, { fine });
    render(v);
  };
  const render = (v: number) => {
    if (v === last) return;
    last = v;
    ptr.setAttribute('transform', `rotate(${valueToAngle(v).toFixed(1)} ${C} ${C})`);
    val.setAttribute('d', valueArc(C, C, R, v, bip));
    setClass(el, 'centred', bip && Math.abs(v - 0.5) < 1e-4);
    el.setAttribute('aria-valuenow', v.toFixed(3));
    setText(readout, o.format ? o.format(v) : String(Math.round(v * 100)));
  };

  const read = o.read ?? (() => u.ctlValue(o.id));
  scope.add(u.loop.add((_n, _d, frame) => {
    if (!o.write) bindAvailability(u, el, o.id, title, frame);
    if (dragging) return;
    const v = read();
    render(v == null || !Number.isFinite(v) ? local : clamp01(v));
  }));

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.focus();
    el.setPointerCapture(e.pointerId);
    dragging = true;
    el.classList.add('active');
    raw = valueToRaw(Number.isFinite(last) ? last : local, bip);
    let y = e.clientY;
    const move = (ev: PointerEvent) => {
      const dy = y - ev.clientY;
      y = ev.clientY;
      if (!dy) return;
      raw = dragRaw(raw, dy, ev.shiftKey);
      send(rawToValue(raw, bip), ev.shiftKey);
    };
    const up = () => {
      dragging = false;
      el.classList.remove('active');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    raw = wheelRaw(valueToRaw(Number.isFinite(last) ? last : local, bip), e.deltaY, e.shiftKey);
    send(rawToValue(raw, bip), e.shiftKey);
  }, { passive: false });
  el.addEventListener('dblclick', () => send(def, false));
  el.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.005 : 0.02;
    const cur = Number.isFinite(last) ? last : local;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { send(clamp01(cur + step), e.shiftKey); e.preventDefault(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { send(clamp01(cur - step), e.shiftKey); e.preventDefault(); }
    else if (e.key === 'Home' || e.key === 'Delete') { send(def, false); e.preventDefault(); }
  });
  return el;
}

// ───────────────────────────── Fader ─────────────────────────────
export interface FaderOpts {
  id: string;
  label?: string;
  vertical?: boolean;
  bipolar?: boolean;
  /** visually inverted (e.g. CDJ pitch fader: top = minus) */
  inverted?: boolean;
  def?: number;
  read?: () => number | null;
  title?: string;
  className?: string;
  write?: (v: number, fine: boolean) => void;
}

export function fader(u: Ui, scope: Scope, o: FaderOpts): HTMLElement {
  const vertical = o.vertical !== false;
  const bip = !!o.bipolar;
  const def = o.def ?? (bip ? 0.5 : 0);
  const cap = h('div', { class: 'f-cap' });
  const fill = h('div', { class: 'f-fill' });
  const trackEl = h('div', { class: 'f-track' }, h('div', { class: 'f-groove' }), fill, bip ? h('div', { class: 'f-centre' }) : null, cap);
  const title = o.title ?? o.label ?? o.id;
  const el = h('div', { class: `nx-fader ${vertical ? 'v' : 'h'} ${o.className ?? ''}`, tabIndex: 0, title, role: 'slider', aria: { label: o.label ?? o.id, orientation: vertical ? 'vertical' : 'horizontal' } },
    trackEl, o.label ? h('span', { class: 'f-label', text: o.label }) : null);

  let local = def;
  let last = NaN;
  let dragging = false;
  /** visual position 0..1 along the track (0 = bottom/left) */
  const posOf = (v: number) => (o.inverted ? 1 - v : v);
  const render = (v: number) => {
    if (v === last) return;
    last = v;
    const p = posOf(v);
    el.style.setProperty('--pos', p.toFixed(4));
    if (bip) {
      const c = posOf(0.5);
      el.style.setProperty('--fill0', Math.min(p, c).toFixed(4));
      el.style.setProperty('--fill1', Math.max(p, c).toFixed(4));
    } else {
      el.style.setProperty('--fill0', '0');
      el.style.setProperty('--fill1', p.toFixed(4));
    }
    setClass(el, 'centred', bip && Math.abs(v - 0.5) < 1e-4);
    el.setAttribute('aria-valuenow', v.toFixed(3));
  };
  const send = (v: number, fine: boolean) => {
    local = v;
    if (o.write) o.write(v, fine); else u.dispatch(o.id, v, { fine });
    render(v);
  };
  const read = o.read ?? (() => u.ctlValue(o.id));
  scope.add(u.loop.add((_n, _d, frame) => {
    if (!o.write) bindAvailability(u, el, o.id, title, frame);
    if (dragging) return;
    const v = read();
    render(v == null || !Number.isFinite(v) ? local : clamp01(v));
  }));

  trackEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.focus();
    trackEl.setPointerCapture(e.pointerId);
    dragging = true;
    el.classList.add('active');
    const r = trackEl.getBoundingClientRect();
    const len = vertical ? r.height : r.width;
    const onCap = e.target === cap;
    let raw = valueToRaw(Number.isFinite(last) ? last : local, bip);
    if (!onCap) {
      const pos = vertical ? e.clientY - r.top : e.clientX - r.left;
      const v = faderPosToValue(pos, len, vertical, o.inverted);
      raw = valueToRaw(v, bip);
      send(v, false);
    }
    let prev = vertical ? e.clientY : e.clientX;
    const move = (ev: PointerEvent) => {
      const cur = vertical ? ev.clientY : ev.clientX;
      let d = (vertical ? prev - cur : cur - prev) / Math.max(20, len);
      prev = cur;
      if (!d) return;
      if (o.inverted) d = -d;
      raw = clamp01(raw + d * (ev.shiftKey ? 0.1 : 1));
      send(rawToValue(raw, bip, 0.025), ev.shiftKey);
    };
    const up = () => {
      dragging = false;
      el.classList.remove('active');
      trackEl.removeEventListener('pointermove', move);
      trackEl.removeEventListener('pointerup', up);
      trackEl.removeEventListener('pointercancel', up);
    };
    trackEl.addEventListener('pointermove', move);
    trackEl.addEventListener('pointerup', up);
    trackEl.addEventListener('pointercancel', up);
  });
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    const cur = Number.isFinite(last) ? last : local;
    let raw = wheelRaw(valueToRaw(cur, bip), o.inverted ? -e.deltaY : e.deltaY, e.shiftKey);
    if (!vertical && e.deltaX) raw = wheelRaw(valueToRaw(cur, bip), -e.deltaX, e.shiftKey);
    send(rawToValue(raw, bip), e.shiftKey);
  }, { passive: false });
  el.addEventListener('dblclick', (e) => { e.preventDefault(); send(def, false); });
  el.addEventListener('keydown', (e) => {
    const step = (e.shiftKey ? 0.005 : 0.02) * (o.inverted ? -1 : 1);
    const cur = Number.isFinite(last) ? last : local;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { send(clamp01(cur + step), e.shiftKey); e.preventDefault(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { send(clamp01(cur - step), e.shiftKey); e.preventDefault(); }
    else if (e.key === 'Home' || e.key === 'Delete') { send(def, false); e.preventDefault(); }
  });
  return el;
}

// ───────────────────────────── Button ─────────────────────────────
export type LitState = boolean | 'blink' | 'dim';
export interface ButtonOpts {
  id: string;
  label: string | Node;
  title?: string;
  className?: string;
  /** lit state; default: control getValue > 0.5 */
  lit?: () => LitState;
  /** override what pressing does (rare; e.g. buttons with no control id) */
  press?: (down: boolean, e: PointerEvent | KeyboardEvent) => void;
  color?: string;
}

export function ctlButton(u: Ui, scope: Scope, o: ButtonOpts): HTMLButtonElement {
  const title = o.title ?? (typeof o.label === 'string' ? o.label : o.id);
  const el = h('button', { class: `nx-cbtn ${o.className ?? ''}`, title, attrs: { type: 'button' } }, o.label);
  if (o.color) el.style.setProperty('--bc', o.color);
  let down = false;
  const press = (d: boolean, e: PointerEvent | KeyboardEvent) => {
    if (down === d) return;
    down = d;
    setClass(el, 'pressed', d);
    if (o.press) o.press(d, e);
    else u.dispatch(o.id, d ? 1 : 0, { fine: e.shiftKey });
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    el.setPointerCapture(e.pointerId);
    press(true, e);
  });
  el.addEventListener('pointerup', (e) => press(false, e));
  el.addEventListener('pointercancel', (e) => press(false, e));
  el.addEventListener('lostpointercapture', (e) => press(false, e));
  el.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press(true, e); }
  });
  el.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); press(false, e); } });
  el.addEventListener('blur', () => { if (down) { down = false; setClass(el, 'pressed', false); if (!o.press) u.dispatch(o.id, 0); } });

  const lit = o.lit ?? (() => (u.ctlValue(o.id) ?? 0) > 0.5);
  let lastLit: LitState | null = null;
  scope.add(u.loop.add((_n, _d, frame) => {
    if (!o.press) bindAvailability(u, el, o.id, title, frame);
    const l = lit();
    if (l === lastLit) return;
    lastLit = l;
    setClass(el, 'lit', l === true);
    setClass(el, 'blink', l === 'blink');
    setClass(el, 'dim', l === 'dim');
  }));
  return el;
}

/** Plain action button (not a mapped control: dialogs, toolbars). */
export function actionButton(label: string | Node, title: string, onClick: (e: MouseEvent) => void, className = ''): HTMLButtonElement {
  return h('button', { class: `nx-btn ${className}`, title, attrs: { type: 'button' }, on: { click: onClick } }, label);
}
