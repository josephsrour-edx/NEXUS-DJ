/** Context menus, modal dialogs and toasts. */
import { h, clear, Scope } from './dom';

export interface MenuItem {
  label: string;
  action?: () => void;
  submenu?: MenuItem[];
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  /** colour swatch shown before the label */
  swatch?: string;
  separator?: boolean;
  hint?: string;
}

export class Overlays {
  private layer: HTMLElement;
  private toasts: HTMLElement;
  private menuEl: HTMLElement | null = null;
  private onDocDown = (e: PointerEvent) => {
    if (this.menuEl && !this.menuEl.contains(e.target as Node)) this.closeMenu();
  };
  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (this.menuEl) { this.closeMenu(); e.stopPropagation(); return; }
      const top = this.modals[this.modals.length - 1];
      if (top) { top(); e.stopPropagation(); }
    }
  };
  private modals: (() => void)[] = [];

  constructor(root: HTMLElement, scope: Scope) {
    this.layer = h('div', { class: 'nx-overlay-layer' });
    this.toasts = h('div', { class: 'nx-toasts', aria: { live: 'polite' } });
    root.append(this.layer, this.toasts);
    scope.listen(document, 'pointerdown', this.onDocDown, { capture: true });
    scope.listen(document, 'keydown', this.onKey, { capture: true });
    scope.add(() => { this.layer.remove(); this.toasts.remove(); });
  }

  // ───────── context menu ─────────
  menu(items: MenuItem[], x: number, y: number): void {
    this.closeMenu();
    const el = this.buildMenu(items);
    this.menuEl = el;
    this.layer.append(el);
    this.place(el, x, y);
    (el.querySelector('button:not([disabled])') as HTMLElement | null)?.focus();
  }

  closeMenu(): void { this.menuEl?.remove(); this.menuEl = null; }

  private place(el: HTMLElement, x: number, y: number): void {
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    el.style.left = `${Math.max(4, Math.min(x, vw - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, vh - r.height - 4))}px`;
  }

  private buildMenu(items: MenuItem[]): HTMLElement {
    const el = h('div', { class: 'nx-menu', role: 'menu' });
    el.addEventListener('keydown', (e) => {
      const btns = [...el.querySelectorAll<HTMLButtonElement>(':scope > button:not([disabled])')];
      const i = btns.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') { btns[(i + 1) % btns.length]?.focus(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { btns[(i - 1 + btns.length) % btns.length]?.focus(); e.preventDefault(); }
    });
    for (const it of items) {
      if (it.separator) { el.append(h('div', { class: 'nx-menu-sep' })); continue; }
      const b = h('button', {
        class: `nx-menu-item${it.danger ? ' danger' : ''}${it.submenu ? ' has-sub' : ''}`,
        role: 'menuitem',
        attrs: { disabled: !!it.disabled },
      },
      h('span', { class: 'chk', text: it.checked ? '✓' : '' }),
      it.swatch ? h('span', { class: 'sw', style: { background: it.swatch } }) : null,
      h('span', { class: 'lbl', text: it.label }),
      it.hint ? h('span', { class: 'hint', text: it.hint }) : null,
      it.submenu ? h('span', { class: 'arr', text: '▸' }) : null);
      if (it.submenu) {
        let sub: HTMLElement | null = null;
        const open = () => {
          el.querySelectorAll('.nx-menu.sub').forEach((s) => s.remove());
          sub = this.buildMenu(it.submenu!);
          sub.classList.add('sub');
          this.layer.append(sub);
          const r = b.getBoundingClientRect();
          const sr = sub.getBoundingClientRect();
          const left = r.right + sr.width > window.innerWidth ? r.left - sr.width : r.right;
          this.place(sub, left, r.top);
          // keep sub-menus inside the main menu element tree for outside-click detection
          el.append(sub);
          sub.style.position = 'fixed';
        };
        b.addEventListener('pointerenter', open);
        b.addEventListener('click', open);
        b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') { open(); (sub?.querySelector('button') as HTMLElement | null)?.focus(); } });
      } else {
        b.addEventListener('pointerenter', () => el.querySelectorAll(':scope > .nx-menu.sub').forEach((s) => s.remove()));
        b.addEventListener('click', () => { this.closeMenu(); it.action?.(); });
      }
      el.append(b);
    }
    return el;
  }

  // ───────── modal dialogs ─────────
  /** Opens a modal; returns a close function. `onClose` runs once however it closes. */
  modal(title: string, body: HTMLElement, opts: { wide?: boolean; className?: string; onClose?: () => void; buttons?: { label: string; primary?: boolean; danger?: boolean; action: () => void | boolean | Promise<void | boolean> }[] } = {}): () => void {
    const prevFocus = document.activeElement as HTMLElement | null;
    const back = h('div', { class: 'nx-modal-back' });
    const footer = h('div', { class: 'nx-modal-foot' });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      back.remove();
      this.modals = this.modals.filter((m) => m !== close);
      opts.onClose?.();
      prevFocus?.focus?.();
    };
    for (const b of opts.buttons ?? []) {
      const btn = h('button', { class: `nx-btn${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}`, text: b.label });
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const r = await b.action();
          if (r !== false) close();
        } finally { btn.disabled = false; }
      });
      footer.append(btn);
    }
    const dlg = h('div', { class: `nx-modal${opts.wide ? ' wide' : ''} ${opts.className ?? ''}`, role: 'dialog', aria: { modal: 'true', label: title } },
      h('div', { class: 'nx-modal-head' },
        h('h2', { text: title }),
        h('button', { class: 'nx-icon-btn', title: 'Close (Esc)', text: '✕', on: { click: close } })),
      h('div', { class: 'nx-modal-body' }, body),
      opts.buttons?.length ? footer : null);
    back.append(dlg);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
    this.layer.append(back);
    this.modals.push(close);
    queueMicrotask(() => (dlg.querySelector('input,select,textarea,button.primary') as HTMLElement | null ?? dlg).focus?.());
    return close;
  }

  confirm(title: string, message: string, okLabel = 'OK', danger = false): Promise<boolean> {
    return new Promise((resolve) => {
      let result = false;
      this.modal(title, h('p', { class: 'nx-confirm', text: message }), {
        onClose: () => resolve(result),
        buttons: [
          { label: 'Cancel', action: () => { result = false; } },
          { label: okLabel, primary: !danger, danger, action: () => { result = true; } },
        ],
      });
    });
  }

  prompt(title: string, label: string, value = ''): Promise<string | null> {
    return new Promise((resolve) => {
      let result: string | null = null;
      const input = h('input', { class: 'nx-input', attrs: { type: 'text', value } });
      const close = this.modal(title, h('label', { class: 'nx-field' }, h('span', { text: label }), input), {
        onClose: () => resolve(result),
        buttons: [
          { label: 'Cancel', action: () => {} },
          { label: 'OK', primary: true, action: () => { result = input.value; } },
        ],
      });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { result = input.value; close(); } });
      queueMicrotask(() => { input.focus(); input.select(); });
    });
  }

  // ───────── toasts ─────────
  toast(msg: string, level: 'info' | 'warn' | 'error' = 'info', ms = level === 'error' ? 7000 : 3500): void {
    const t = h('div', { class: `nx-toast ${level}`, role: level === 'error' ? 'alert' : 'status' }, h('span', { text: msg }),
      h('button', { class: 'nx-icon-btn', text: '✕', title: 'Dismiss', on: { click: () => t.remove() } }));
    this.toasts.append(t);
    while (this.toasts.childElementCount > 5) this.toasts.firstElementChild?.remove();
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
  }

  clearAll(): void { clear(this.layer); this.modals = []; this.menuEl = null; }
}
