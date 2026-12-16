/** Workspace: top bar + layout-dependent arrangement of waveforms, decks, mixer, FX/sampler, browser. */
import type { DeckId, LayoutMode, UiSettings } from '../../core/types';
import { h, setClass, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { ctlButton } from '../widgets/controls';
import { WaveformStack } from '../waveform/detail';
import { PhraseCache } from '../waveform/markers';
import { deckPanel, type DeckVariant } from '../deck/deck';
import { mixerPanel } from '../mixer/mixer';
import { fxPanel } from '../fx/fx-panel';
import { samplerPanel } from '../sampler/sampler-panel';
import { Browser } from '../library/browser';
import { splitter } from './splitter';
import { statusBar } from './statusbar';
import { formatBpm } from '../util/format';

export const LAYOUTS: { mode: LayoutMode; label: string; title: string }[] = [
  { mode: 'four-deck', label: '4 DECK', title: 'Four decks around a central 4-channel mixer' },
  { mode: 'two-deck', label: '2 DECK', title: 'Two large decks with jog wheels' },
  { mode: 'waveform', label: 'WAVE', title: 'Expanded waveforms' },
  { mode: 'compact-mixer', label: 'COMPACT', title: 'Wide decks around a compact mixer' },
  { mode: 'performance', label: 'PERFORM', title: 'Big performance pads' },
];

export const PAIRS: [DeckId, DeckId][] = [[0, 1], [2, 3], [0, 2], [1, 3], [2, 1], [0, 3]];

/** Default panel sizes relative to the viewport (used until the user drags a splitter). */
export function defaultSizes(layout: LayoutMode, vh: number): { waves: number; browser: number } {
  const f: Record<LayoutMode, [number, number]> = {
    'four-deck': [0.2, 0.27], 'two-deck': [0.2, 0.3], waveform: [0.4, 0.2], 'compact-mixer': [0.2, 0.25], performance: [0.17, 0.2],
  };
  const [w, b] = f[layout];
  // short screens: give the decks/mixer a larger share
  const k = vh < 900 ? 0.8 : 1;
  return { waves: Math.round(vh * w * k), browser: Math.round(vh * b * k) };
}

export class Workspace {
  readonly el: HTMLElement;
  readonly browser: Browser;
  private top: HTMLElement;
  private wavesHost = h('div', { class: 'ws-waves' });
  private mainHost = h('div', { class: 'ws-main' });
  private toolsHost = h('div', { class: 'ws-tools' });
  private browserHost = h('div', { class: 'ws-browser' });
  private splitA: HTMLElement | null = null;
  private splitB: HTMLElement | null = null;
  private stack: WaveformStack;
  private layoutScope = new Scope();
  private phrases: PhraseCache;
  private builtSig = '';
  libMax = false;

  constructor(private u: Ui, private scope: Scope, private openSettings: (tab?: string) => void) {
    this.phrases = new PhraseCache(u.app.library);
    scope.add(u.app.events.on('analysis-done', (id) => this.phrases.invalidate(id)));
    scope.add(() => this.layoutScope.dispose());
    this.stack = new WaveformStack(u, scope, this.phrases);
    this.wavesHost.append(this.stack.el);
    this.browser = new Browser(u, scope);
    this.browserHost.append(this.browser.el);
    this.top = this.topBar();
    this.el = h('div', { class: 'nx-app' }, this.top, this.wavesHost, h('div'), this.mainHost, this.toolsHost, h('div'), this.browserHost, statusBar(u, scope, openSettings));
    this.applyTheme(u.settings);
    this.rebuild();
    scope.add(u.onSettings((s) => { this.applyTheme(s); this.rebuild(); }));
    scope.add(u.loop.add((_n, _d, f) => { if (f % 30 === 0) u.refreshSettings(); }));
  }

  private applyTheme(s: UiSettings): void {
    const root = this.u.root;
    root.style.setProperty('--accent', s.accent);
    s.deckColors.forEach((c, i) => root.style.setProperty(`--deck${i + 1}`, c));
    for (const t of ['dark', 'darker', 'high-contrast']) setClass(root, `theme-${t}`, s.theme === t);
  }

  /** Rebuild layout-dependent parts when structure-relevant settings change. */
  rebuild(force = false): void {
    const s = this.u.settings;
    const simple = s.uiMode !== 'pro';
    const sig = `${s.uiMode}|${s.layout}|${s.twoDeckPair.join()}|${s.showFxPanel}|${s.showSampler}|${this.libMax}`;
    if (sig === this.builtSig && !force) return;
    this.builtSig = sig;
    this.layoutScope.dispose();
    this.layoutScope = new Scope();
    const sc = this.layoutScope;
    const u = this.u;
    // Simple mode always shows the two-deck view; Pro mode offers every layout.
    const layout: LayoutMode = simple ? 'two-deck' : s.layout;
    const vh = window.innerHeight;
    const def = defaultSizes(layout, vh);
    const wavesH = s.panelSizes[`${layout}.waves`] ?? def.waves;
    const browserH = s.panelSizes[`${layout}.browser`] ?? def.browser;
    const app = this.el;
    for (const l of LAYOUTS) setClass(app, `layout-${l.mode}`, l.mode === layout);
    setClass(app, 'lib-max', this.libMax);
    setClass(app, 'ui-simple', simple);
    setClass(app, 'ui-pro', !simple);
    app.style.setProperty('--waves-h', `${wavesH}px`);
    app.style.setProperty('--browser-h', `${browserH}px`);

    const pair: [DeckId, DeckId] = simple ? [0, 1] : s.twoDeckPair;
    const laneDecks: DeckId[] = layout === 'two-deck' ? [...pair] : [0, 1, 2, 3];
    this.stack.setDecks(laneDecks);

    // splitters (replace placeholders at grid positions 3 and 6)
    const sa = splitter(u, sc, 'row', `${layout}.waves`, wavesH, 60, 900, (px) => app.style.setProperty('--waves-h', `${px}px`), false, def.waves);
    const sb = splitter(u, sc, 'row', `${layout}.browser`, browserH, 90, 1400, (px) => app.style.setProperty('--browser-h', `${px}px`), true, def.browser);
    sa.classList.add('split-waves');
    sb.classList.add('split-browser');
    (this.splitA ?? app.children[2]).replaceWith(sa);
    (this.splitB ?? app.children[5]).replaceWith(sb);
    this.splitA = sa;
    this.splitB = sb;

    // main area
    this.mainHost.replaceChildren();
    const deck = (d: DeckId, v: DeckVariant) => deckPanel(u, sc, d, v, this.phrases);
    const main = h('div', { class: `main-grid m-${layout}` });
    switch (layout) {
      case 'two-deck':
        main.append(deck(pair[0], 'full'), mixerPanel(u, sc, [...pair]), deck(pair[1], 'full'));
        break;
      case 'compact-mixer':
        main.append(h('div', { class: 'deck-col' }, deck(0, 'compact'), deck(2, 'compact')), mixerPanel(u, sc, [0, 1, 2, 3], true), h('div', { class: 'deck-col' }, deck(1, 'compact'), deck(3, 'compact')));
        break;
      case 'waveform':
        main.append(h('div', { class: 'deck-col' }, deck(0, 'strip'), deck(2, 'strip')), mixerPanel(u, sc, [0, 1, 2, 3], true), h('div', { class: 'deck-col' }, deck(1, 'strip'), deck(3, 'strip')));
        break;
      case 'performance':
        main.append(h('div', { class: 'deck-col' }, deck(0, 'perf'), deck(2, 'perf')), mixerPanel(u, sc, [0, 1, 2, 3], true), h('div', { class: 'deck-col' }, deck(1, 'perf'), deck(3, 'perf')));
        break;
      default:
        main.append(h('div', { class: 'deck-col' }, deck(0, 'compact'), deck(2, 'compact')), mixerPanel(u, sc, [0, 1, 2, 3]), h('div', { class: 'deck-col' }, deck(1, 'compact'), deck(3, 'compact')));
    }
    this.mainHost.append(main);

    // tools row
    this.toolsHost.replaceChildren();
    const tools: HTMLElement[] = [];
    if (s.showFxPanel) tools.push(fxPanel(u, sc));
    if (s.showSampler && !simple) tools.push(samplerPanel(u, sc));
    this.toolsHost.append(...tools);
    setClass(this.toolsHost, 'empty', !tools.length);
    setClass(this.toolsHost, 'both', tools.length === 2);
  }

  toggleLibrary(on = !this.libMax): void { this.libMax = on; this.rebuild(); }

  nextLayout(): void {
    if (this.u.settings.uiMode !== 'pro') { this.u.setSettings({ uiMode: 'pro' }); return; }
    const i = LAYOUTS.findIndex((l) => l.mode === this.u.settings.layout);
    this.u.setSettings({ layout: LAYOUTS[(i + 1) % LAYOUTS.length].mode });
  }

  private topBar(): HTMLElement {
    const u = this.u;
    const sc = this.scope;
    const layoutBtns = h('div', { class: 'seg', role: 'group', aria: { label: 'Layout' } },
      ...LAYOUTS.map((l) => {
        const b = h('button', { class: 'seg-btn', text: l.label, title: l.title, on: { click: () => u.setSettings({ layout: l.mode }) } });
        sc.add(u.loop.add(() => setClass(b, 'on', u.settings.layout === l.mode)));
        return b;
      }));
    const pairSel = h('select', { class: 'nx-select xs', title: 'Decks shown in 2-deck layout' },
      ...PAIRS.map((p) => h('option', { attrs: { value: p.join(',') }, text: `${p[0] + 1} + ${p[1] + 1}` })));
    pairSel.addEventListener('change', () => { const [a, b] = pairSel.value.split(',').map(Number) as [DeckId, DeckId]; u.setSettings({ twoDeckPair: [a, b] }); });
    const modeSeg = h('div', { class: 'seg mode-seg', role: 'group', aria: { label: 'Interface mode' } },
      ...(['simple', 'pro'] as const).map((m) => {
        const b = h('button', { class: 'seg-btn', text: m === 'simple' ? 'SIMPLE' : 'PRO', title: m === 'simple' ? 'Simple: two decks with the essential controls' : 'Professional: every layout, FX, sampler and advanced deck controls', data: { mode: m }, on: { click: () => u.setSettings({ uiMode: m }) } });
        sc.add(u.loop.add(() => setClass(b, 'on', u.settings.uiMode === m)));
        return b;
      }));
    const WAVE_STYLES: { v: UiSettings['waveformStyle']; label: string; title: string }[] = [
      { v: 'rgb', label: 'RGB', title: 'RGB waveform: lows red, mids green, highs blue' },
      { v: '3band', label: '3-BAND', title: 'Layered 3-band waveform' },
      { v: 'mono', label: 'MONO', title: 'Single-colour waveform in the deck colour' },
    ];
    const waveSeg = h('div', { class: 'seg wave-seg', role: 'group', aria: { label: 'Waveform colours' } },
      ...WAVE_STYLES.map((w) => {
        const b = h('button', { class: 'seg-btn', text: w.label, title: w.title, data: { wave: w.v }, on: { click: () => u.setSettings({ waveformStyle: w.v }) } });
        sc.add(u.loop.add(() => setClass(b, 'on', u.settings.waveformStyle === w.v)));
        return b;
      }));
    const masterBpm = h('span', { class: 'tb-bpm' });
    const masterDeck = h('span', { class: 'tb-bpm-deck' });
    const toggle = (label: string, title: string, get: () => boolean, set: () => void) => {
      const b = h('button', { class: 'nx-cbtn sm', text: label, title, on: { click: set } });
      sc.add(u.loop.add(() => setClass(b, 'lit', get())));
      return b;
    };
    const samplerBtn = toggle('SAMPLER', 'Show / hide the sampler', () => u.settings.showSampler, () => u.setSettings({ showSampler: !u.settings.showSampler }));
    const el = h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }), h('span', { text: 'NEXUS' }), h('b', { text: 'DJ' })),
      modeSeg, layoutBtns, pairSel,
      h('span', { class: 'wf-spacer' }),
      h('div', { class: 'tb-master', title: 'Master tempo' }, h('span', { class: 'row-label', text: 'MASTER BPM' }), masterBpm, masterDeck),
      h('span', { class: 'wf-spacer' }),
      h('span', { class: 'row-label', text: 'WAVEFORM' }), waveSeg,
      toggle('FX', 'Show / hide the FX panel', () => u.settings.showFxPanel, () => u.setSettings({ showFxPanel: !u.settings.showFxPanel })),
      samplerBtn,
      ctlButton(u, sc, { id: 'app.view.library', label: 'LIBRARY', title: 'Maximise the library browser', className: 'sm', lit: () => this.libMax }),
      h('button', { class: 'nx-icon-btn', text: '⚙', title: 'Settings & hardware', on: { click: () => this.openSettings() } }),
      ctlButton(u, sc, { id: 'app.fullscreen', label: '⛶', title: 'Full screen', className: 'sm icon', lit: () => !!document.fullscreenElement }));
    sc.add(u.loop.add((_n, _d, f) => {
      if (f % 6) return;
      const s = u.settings;
      const pro = s.uiMode === 'pro';
      pairSel.style.display = pro && s.layout === 'two-deck' ? '' : 'none';
      layoutBtns.style.display = pro ? '' : 'none';
      samplerBtn.style.display = pro ? '' : 'none';
      if (document.activeElement !== pairSel) pairSel.value = s.twoDeckPair.join(',');
      const m = u.app.engine.getMasterClock();
      setText(masterBpm, m ? formatBpm(m.bpm) : '--.--');
      setText(masterDeck, m?.deck != null ? `DECK ${m.deck + 1}` : '');
    }));
    return el;
  }
}
