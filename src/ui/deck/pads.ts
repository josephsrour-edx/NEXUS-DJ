/** Performance pads (8 per deck) with mode selector and hot-cue editing. */
import type { DeckId, PadMode } from '../../core/types';
import { h, setClass, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { ctlButton } from '../widgets/controls';
import { deckCues, editCue } from '../core/cues';
import { PAD_MODES, padInfo, CUE_PALETTE, MODE_COLOURS, type PadInfo } from './padinfo';
import type { MenuItem } from '../core/overlay';

type AppWithPadInfo = { getPadInfo?: (deck: DeckId, pad: number) => { label: string; color?: string | null; lit?: boolean } | null };

export function padSection(u: Ui, scope: Scope, deck: DeckId, big = false): HTMLElement {
  const n = deck + 1;
  const mode = () => u.settings.padMode[deck] ?? 'hotcue';
  const tabs = h('div', { class: 'pad-modes', role: 'tablist' });
  for (const m of PAD_MODES) {
    tabs.append(ctlButton(u, scope, {
      id: `deck.${n}.pad_mode.${m.mode}`,
      label: m.short,
      title: `${m.label} pad mode`,
      className: ['hotcue', 'savedloop', 'roll'].includes(m.mode) ? 'pad-mode' : 'pad-mode adv',
      color: MODE_COLOURS[m.mode],
      lit: () => mode() === m.mode,
    }));
  }
  const grid = h('div', { class: `pads${big ? ' big' : ''}` });
  for (let k = 0; k < 8; k++) grid.append(pad(u, scope, deck, k, mode));
  return h('div', { class: 'pad-section' }, tabs, grid);
}

function pad(u: Ui, scope: Scope, deck: DeckId, k: number, mode: () => PadMode): HTMLElement {
  const n = deck + 1;
  const label = h('span', { class: 'pad-label' });
  const sub = h('span', { class: 'pad-sub' });
  const b = ctlButton(u, scope, {
    id: `deck.${n}.pad.${k + 1}`,
    label: h('span', { class: 'pad-inner' }, label, sub),
    title: `Pad ${k + 1} (right-click for options)`,
    className: 'pad',
    lit: () => false, // the pad paints itself below
  });
  let lastSig = '';
  scope.add(u.loop.add(() => {
    const d = u.app.engine.decks[deck];
    const st = d?.getState() ?? null;
    const m = mode();
    const ext = (u.app as unknown as AppWithPadInfo).getPadInfo?.(deck, k);
    const info: PadInfo = ext
      ? { label: ext.label, color: ext.color ?? null, lit: !!ext.lit }
      : padInfo(m, deck, k, st, deckCues(u, deck), m === 'sampler' ? u.app.engine.sampler.getSlots() : null);
    const sig = `${m}|${info.label}|${info.sub}|${info.color}|${info.lit}`;
    if (sig === lastSig) return;
    lastSig = sig;
    setText(label, info.label);
    setText(sub, info.sub ?? '');
    b.style.setProperty('--pc', info.color ?? 'transparent');
    setClass(b, 'filled', !!info.color && info.lit);
    setClass(b, 'tinted', !!info.color && !info.lit);
    setClass(b, 'empty', !info.color);
  }));
  b.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const m = mode();
    const items: MenuItem[] = [];
    if (m === 'hotcue') {
      const cue = deckCues(u, deck).find((c) => (c.kind === 'hot' || c.kind === 'loop') && c.slot === k);
      if (cue) {
        items.push({
          label: 'Colour',
          submenu: CUE_PALETTE.map((c) => ({ label: c, swatch: c, checked: c.toLowerCase() === cue.color.toLowerCase(), action: () => { void u.guard('Cue colour', () => editCue(u, deck, cue.id, { color: c })); } })),
        });
        items.push({
          label: 'Edit label…',
          action: async () => {
            const v = await u.overlays.prompt(`Hot cue ${String.fromCharCode(65 + k)}`, 'Label', cue.label ?? '');
            if (v != null) void u.guard('Cue label', () => editCue(u, deck, cue.id, { label: v.trim() || undefined }));
          },
        });
        items.push({ separator: true, label: '' });
        items.push({ label: 'Delete hot cue', danger: true, action: () => { u.dispatch(`deck.${n}.hotcue.${k + 1}.delete`, 1); } });
      } else {
        items.push({ label: 'Set hot cue here', action: () => { u.dispatch(`deck.${n}.hotcue.${k + 1}`, 1); u.dispatch(`deck.${n}.hotcue.${k + 1}`, 0); } });
      }
    }
    items.push({ label: 'Pad mode', submenu: PAD_MODES.map((pm) => ({ label: pm.label, checked: pm.mode === m, action: () => { u.dispatch(`deck.${n}.pad_mode.${pm.mode}`, 1); } })) });
    u.overlays.menu(items, e.clientX, e.clientY);
  });
  return b;
}
