/** Minimal DOM helpers (no framework). */

type Child = Node | string | number | null | undefined | false;
export interface Attrs {
  class?: string;
  text?: string;
  title?: string;
  style?: Partial<CSSStyleDeclaration> | string;
  data?: Record<string, string>;
  attrs?: Record<string, string | number | boolean>;
  on?: { [K in keyof HTMLElementEventMap]?: (e: HTMLElementEventMap[K]) => void };
  tabIndex?: number;
  role?: string;
  aria?: Record<string, string>;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, a?: Attrs | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (a) {
    if (a.class) el.className = a.class;
    if (a.text != null) el.textContent = a.text;
    if (a.title) el.title = a.title;
    if (a.style) {
      if (typeof a.style === 'string') el.setAttribute('style', a.style);
      else Object.assign(el.style, a.style);
    }
    if (a.data) for (const [k, v] of Object.entries(a.data)) el.dataset[k] = v;
    if (a.attrs) for (const [k, v] of Object.entries(a.attrs)) {
      if (v === false) continue;
      el.setAttribute(k, v === true ? '' : String(v));
    }
    if (a.aria) for (const [k, v] of Object.entries(a.aria)) el.setAttribute(`aria-${k}`, v);
    if (a.role) el.setAttribute('role', a.role);
    if (a.tabIndex != null) el.tabIndex = a.tabIndex;
    if (a.on) for (const [k, fn] of Object.entries(a.on)) el.addEventListener(k, fn as EventListener);
  }
  append(el, ...children);
  return el;
}

export function append(el: Element, ...children: Child[]): void {
  for (const c of children) {
    if (c == null || c === false) continue;
    el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

export function clear(el: Element): void { while (el.firstChild) el.removeChild(el.firstChild); }

/** Set text only when it changed (avoids layout / style recalcs). */
export function setText(el: Node, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Toggle a class only when it changed. */
export function setClass(el: Element, cls: string, on: boolean): void {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

export function setStyleVar(el: HTMLElement, name: string, value: string): void {
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

/** Collects disposers; components register their teardown here. */
export class Scope {
  private fns: (() => void)[] = [];
  private disposed = false;
  add(fn: (() => void) | undefined | null): void {
    if (!fn) return;
    if (this.disposed) { fn(); return; }
    this.fns.push(fn);
  }
  listen<K extends keyof HTMLElementEventMap>(el: EventTarget, ev: K | string, fn: (e: any) => void, opts?: AddEventListenerOptions): void {
    el.addEventListener(ev, fn, opts);
    this.add(() => el.removeEventListener(ev, fn, opts));
  }
  child(): Scope { const s = new Scope(); this.add(() => s.dispose()); return s; }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const fn of this.fns.splice(0).reverse()) { try { fn(); } catch (e) { console.error('[ui] dispose failed', e); } }
  }
  get isDisposed(): boolean { return this.disposed; }
}

/**
 * One shared requestAnimationFrame loop for the whole UI.
 * Callbacks receive (nowMs, dtSec, frameNo).
 */
export class FrameLoop {
  private cbs = new Set<(now: number, dt: number, frame: number) => void>();
  private raf = 0;
  private last = 0;
  private frame = 0;
  /** Wall-clock ms spent in UI callbacks last frame (shown in status bar). */
  lastCost = 0;
  add(cb: (now: number, dt: number, frame: number) => void): () => void {
    this.cbs.add(cb);
    return () => this.cbs.delete(cb);
  }
  start(): void {
    if (this.raf) return;
    const tick = (now: number) => {
      this.raf = requestAnimationFrame(tick);
      const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 1 / 60;
      this.last = now;
      this.frame++;
      const t0 = performance.now();
      for (const cb of this.cbs) {
        try { cb(now, dt, this.frame); } catch (e) { console.error('[ui] frame callback failed', e); }
      }
      this.lastCost = performance.now() - t0;
    };
    this.raf = requestAnimationFrame(tick);
  }
  stop(): void { cancelAnimationFrame(this.raf); this.raf = 0; this.cbs.clear(); }
}

/** Size-tracking for canvases: keeps backing store at CSS size × devicePixelRatio. */
export function observeSize(scope: Scope, el: Element, cb: (w: number, h: number) => void): void {
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      const r = e.contentRect;
      cb(Math.max(0, Math.round(r.width)), Math.max(0, Math.round(r.height)));
    }
  });
  ro.observe(el);
  scope.add(() => ro.disconnect());
}

export function dpr(): number { return Math.max(1, Math.min(3, window.devicePixelRatio || 1)); }

/** Resize a canvas backing store; returns true when it changed. */
export function fitCanvas(c: HTMLCanvasElement, cssW: number, cssH: number): boolean {
  const r = dpr();
  const w = Math.max(1, Math.round(cssW * r));
  const hh = Math.max(1, Math.round(cssH * r));
  if (c.width === w && c.height === hh) return false;
  c.width = w;
  c.height = hh;
  return true;
}

export function downloadBlob(blob: Blob, name: string): string {
  const url = URL.createObjectURL(blob);
  const a = h('a', { attrs: { href: url, download: name } });
  document.body.append(a);
  a.click();
  a.remove();
  return url;
}

export function isTextInput(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit'].includes(el.type);
  return false;
}
