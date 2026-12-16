/** Customisable keyboard shortcuts that dispatch into the ControlRegistry (coexists with MIDI/HID). */
import type { IControlRegistry, ILibrary, KeyBinding } from '../core/types';
import type { IKeyboardManager } from './context';

type Mod = KeyBinding['mods'][number];
const SETTING = 'keyboard';

let seq = 0;
const kb = (key: string, control: string, mods: Mod[] = [], value?: number): KeyBinding => ({ id: `kb${++seq}`, key, mods, control, ...(value !== undefined ? { value } : {}) });

/** Defaults: decks 1/2 on the left/right hand, decks 3/4 with Shift. */
export function defaultBindings(): KeyBinding[] {
  const b: KeyBinding[] = [];
  const hands: [number, string[]][] = [
    [1, ['q', 'a', 'z', 'w', 's', 'x', 'e', 'd', 'c', '1', '2', '3', '4']],
    [2, ['p', 'l', 'm', 'o', 'k', 'n', 'i', 'j', 'b', '7', '8', '9', '0']],
  ];
  for (const [n, k] of hands) {
    for (const [deck, mods] of [[n, [] as Mod[]], [n + 2, ['shift'] as Mod[]]] as const) {
      b.push(kb(k[0], `deck.${deck}.play`, [...mods]), kb(k[1], `deck.${deck}.cue`, [...mods]), kb(k[2], `deck.${deck}.sync`, [...mods]),
        kb(k[3], `deck.${deck}.autoloop`, [...mods]), kb(k[4], `deck.${deck}.loop_halve`, [...mods]), kb(k[5], `deck.${deck}.loop_double`, [...mods]),
        kb(k[6], `deck.${deck}.pitch_bend_up`, [...mods]), kb(k[7], `deck.${deck}.pitch_bend_down`, [...mods]), kb(k[8], `deck.${deck}.loop_exit`, [...mods]));
      for (let h = 0; h < 4; h++) b.push(kb(k[9 + h], `deck.${deck}.hotcue.${h + 1}`, [...mods]));
    }
  }
  for (let d = 1; d <= 4; d++) b.push(kb(`F${d}`, `deck.${d}.load`));
  b.push(
    kb('ArrowUp', 'app.browser.up'), kb('ArrowDown', 'app.browser.down'), kb('Tab', 'app.browser.focus_next'),
    kb(',', 'mixer.xfader', [], 0), kb('.', 'mixer.xfader', [], 0.5), kb('/', 'mixer.xfader', [], 1),
    kb('F9', 'app.record'), kb('F11', 'app.fullscreen'), kb('F10', 'app.layout.next'), kb('F8', 'app.view.library'),
  );
  return b;
}

/** Normalise a KeyboardEvent key so bindings are layout/shift independent for letters. */
export function normKey(e: { key: string; code?: string }): string {
  if (e.code && /^Digit\d$/.test(e.code)) return e.code.slice(5);
  if (e.code && /^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}
export function modsOf(e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): Mod[] {
  const m: Mod[] = [];
  if (e.shiftKey) m.push('shift');
  if (e.ctrlKey) m.push('ctrl');
  if (e.altKey) m.push('alt');
  if (e.metaKey) m.push('meta');
  return m;
}
const sameMods = (a: Mod[], b: Mod[]) => a.length === b.length && a.every((x) => b.includes(x));

export class KeyboardManager implements IKeyboardManager {
  private bindings: KeyBinding[] = defaultBindings();
  private enabled = true;
  private held = new Map<string, KeyBinding>(); // code → binding pressed
  private capturing: ((k: Pick<KeyBinding, 'key' | 'mods'>) => void) | null = null;
  private target: EventTarget | null = null;

  constructor(private controls: IControlRegistry, private store: Pick<ILibrary, 'getSetting' | 'setSetting'>) {}

  async load() {
    const saved = await this.store.getSetting<KeyBinding[]>(SETTING);
    if (Array.isArray(saved)) this.bindings = saved;
  }

  attach(target: EventTarget = window) {
    this.target = target;
    target.addEventListener('keydown', this.onDown as EventListener, true);
    target.addEventListener('keyup', this.onUp as EventListener, true);
    target.addEventListener('blur', this.releaseAll);
  }
  detach() {
    this.target?.removeEventListener('keydown', this.onDown as EventListener, true);
    this.target?.removeEventListener('keyup', this.onUp as EventListener, true);
    this.target?.removeEventListener('blur', this.releaseAll);
  }

  getBindings() { return this.bindings.map((b) => ({ ...b, mods: [...b.mods] })); }
  async setBindings(b: KeyBinding[]) { this.bindings = b.map((x) => ({ ...x, mods: [...x.mods] })); await this.store.setSetting(SETTING, this.bindings); }
  async resetDefaults() { await this.setBindings(defaultBindings()); }
  setEnabled(on: boolean) { this.enabled = on; if (!on) this.releaseAll(); }
  capture(): Promise<Pick<KeyBinding, 'key' | 'mods'>> { return new Promise((res) => { this.capturing = res; }); }

  /** Exposed for tests */
  find(key: string, mods: Mod[]): KeyBinding | undefined {
    return this.bindings.find((b) => b.key.toLowerCase() === key.toLowerCase() && sameMods(b.mods, mods));
  }

  private isTyping(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (!t || !t.tagName) return false;
    return t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
  }

  private onDown = (e: KeyboardEvent) => {
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    if (this.capturing) {
      e.preventDefault(); e.stopPropagation();
      const c = this.capturing; this.capturing = null;
      c({ key: normKey(e), mods: modsOf(e) });
      return;
    }
    if (!this.enabled || this.isTyping(e) || e.repeat) { if (e.repeat && this.held.has(e.code)) e.preventDefault(); return; }
    const b = this.find(normKey(e), modsOf(e));
    if (!b) return;
    const h = this.controls.get(b.control);
    if (!h) return;
    e.preventDefault();
    this.held.set(e.code || e.key, b);
    const kind = h.descriptor.kind;
    const value = kind === 'absolute' || kind === 'relative' || kind === 'jog' ? (b.value ?? (kind === 'absolute' ? 1 : 1)) : 1;
    this.controls.dispatch(b.control, { value, source: 'keyboard' });
  };

  private onUp = (e: KeyboardEvent) => {
    const b = this.held.get(e.code || e.key);
    if (!b) return;
    this.held.delete(e.code || e.key);
    const kind = this.controls.get(b.control)?.descriptor.kind;
    if (kind === 'momentary') this.controls.dispatch(b.control, { value: 0, source: 'keyboard' });
  };

  private releaseAll = () => {
    for (const b of this.held.values()) if (this.controls.get(b.control)?.descriptor.kind === 'momentary') this.controls.dispatch(b.control, { value: 0, source: 'keyboard' });
    this.held.clear();
  };
}
