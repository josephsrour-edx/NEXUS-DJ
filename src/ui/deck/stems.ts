/**
 * Stem strip for a deck: VOCALS / DRUMS / BASS / MELODY buttons (tap = on/off, mouse wheel =
 * volume, double-click = full volume), plus a status line while the AI separates the track.
 * Buttons dispatch the `deck.N.stem.*` controls, so MIDI mappings and the UI stay in step.
 */
import type { DeckId, StemDeckState, StemName } from '../../core/types';
import { STEM_NAMES } from '../../core/types';
import { h, setClass, setText, type Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { ctlButton } from '../widgets/controls';

const LABEL: Record<StemName, string> = { vocals: 'VOCAL', drums: 'DRUMS', bass: 'BASS', melody: 'MELODY' };
const TITLE: Record<StemName, string> = {
  vocals: 'Vocals', drums: 'Drums', bass: 'Bass', melody: 'Melody (everything that is not vocals, drums or bass)',
};

function statusText(s: StemDeckState, backend: string | null): string {
  switch (s.status) {
    case 'queued': return 'Stems: waiting…';
    case 'separating': return `Stems ${Math.round(s.progress * 100)}%${backend ? ` · ${backend === 'webgpu' ? 'GPU' : 'CPU'}` : ''}`;
    case 'error': return 'Stems failed · retry';
    case 'unavailable': return 'Stems: model not installed';
    case 'none': return 'Stems: split';
    default: return '';
  }
}

export function stemStrip(u: Ui, scope: Scope, deck: DeckId): HTMLElement {
  const n = deck + 1;
  const stems = u.app.stems;
  const state = (): StemDeckState | null => (stems && u.app.engine.decks[deck].getState().trackId ? stems.getDeckState(deck) : null);

  const buttons = STEM_NAMES.map((name, i) => {
    const fill = h('span', { class: 'stem-fill' });
    const b = ctlButton(u, scope, {
      id: `deck.${n}.stem.${name}`,
      label: h('span', { class: 'stem-label' }, fill, h('span', { class: 'stem-name', text: LABEL[name] })),
      title: `${TITLE[name]} on/off · wheel = volume · double-click = full`,
      className: `sm stem stem-${name}`,
      lit: () => { const s = state(); return !!s && s.status === 'ready' && !s.muted[i]; },
    });
    b.addEventListener('wheel', (e) => {
      const s = state();
      if (!s || s.status !== 'ready') return;
      e.preventDefault();
      const g = Math.max(0, Math.min(1, s.gains[i] - Math.sign(e.deltaY) * (e.shiftKey ? 0.01 : 0.05)));
      u.dispatch(`deck.${n}.stem.${name}.vol`, g);
    }, { passive: false });
    b.addEventListener('dblclick', () => u.dispatch(`deck.${n}.stem.${name}.vol`, 1));
    return { b, fill };
  });

  const info = h('button', { class: 'nx-cbtn sm stem-status', attrs: { type: 'button' }, title: 'Stem separation status' });
  info.addEventListener('click', () => {
    const s = state();
    if (!s || !stems) return;
    if (s.status === 'none' || s.status === 'error') stems.separateDeck(deck);
    if (s.status === 'unavailable') u.toast('Stems need the AI model: run "npm run stems:model" once in the nexus-dj folder, then reload.', 'warn');
  });
  const acap = ctlButton(u, scope, { id: `deck.${n}.stem.acapella`, label: 'ACAP', title: 'Acapella: vocals only (press again for all)', className: 'sm stem-macro',
    lit: () => { const s = state(); return !!s && s.status === 'ready' && !s.muted[0] && s.muted[1] && s.muted[2] && s.muted[3]; } });
  const inst = ctlButton(u, scope, { id: `deck.${n}.stem.instrumental`, label: 'INST', title: 'Instrumental: everything but vocals (press again for all)', className: 'sm stem-macro',
    lit: () => { const s = state(); return !!s && s.status === 'ready' && s.muted[0] && !s.muted[1] && !s.muted[2] && !s.muted[3]; } });

  const bar = h('span', { class: 'stem-progress' });
  const el = h('div', { class: 'deck-buttons stems' },
    h('span', { class: 'row-label', text: 'STEMS' }),
    ...buttons.map((x) => x.b), h('span', { class: 'row-sep' }), acap, inst, info, bar);

  if (!stems) { el.hidden = true; return el; }
  scope.add(u.loop.add(() => {
    const s = state();
    const ready = s?.status === 'ready';
    setClass(el, 'ready', ready);
    setClass(el, 'busy', s?.status === 'queued' || s?.status === 'separating');
    setClass(el, 'off', !s);
    for (const [i, { b, fill }] of buttons.entries()) {
      b.disabled = !ready;
      const g = s?.gains[i] ?? 1;
      fill.style.transform = `scaleX(${ready && !s!.muted[i] ? g : 0})`;
      setClass(b, 'partial', ready && !s!.muted[i] && g < 0.999);
    }
    acap.disabled = inst.disabled = !ready;
    const txt = s ? statusText(s, stems.backend()) : '';
    setText(info, txt);
    info.title = s?.error ? `Stems: ${s.error}` : 'Stem separation status';
    setClass(info, 'show', !!txt);
    setClass(info, 'error', s?.status === 'error' || s?.status === 'unavailable');
    bar.style.transform = `scaleX(${s?.status === 'separating' ? s.progress : 0})`;
  }));
  return el;
}
