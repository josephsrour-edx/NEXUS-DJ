/** Beat-grid editor modal: shift, downbeat, BPM adjust, tap tempo, lock → deck + library. */
import type { BeatGrid, DeckId } from '../../core/types';
import { h, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { ctlButton } from '../widgets/controls';
import { DetailLane } from '../waveform/detail';
import { PhraseCache } from '../waveform/markers';
import { beatAt, bpmAt, constantGrid, scaleBpm, secAtBeat, setBpmAt, setDownbeatAt, shiftGrid, tapTempo } from '../util/gridmath';
import { formatBpm } from '../util/format';

export function openGridEditor(u: Ui, deck: DeckId): void {
  const d = u.app.engine.decks[deck];
  const st0 = d?.getState();
  if (!d || !st0?.trackId) { u.toast(`Deck ${deck + 1}: load a track first`, 'warn'); return; }
  const trackId = st0.trackId;
  const original = d.getBeatGrid();
  const scope = new Scope();
  const n = deck + 1;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const taps: number[] = [];

  const persist = () => {
    const g = d.getBeatGrid();
    if (!g) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; void u.guard('Save grid', () => u.app.library.saveBeatGrid(trackId, g)); }, 400);
  };
  const apply = (fn: (g: BeatGrid, pos: number) => BeatGrid | null) => {
    if (d.getState().trackId !== trackId) { u.toast('Track changed — grid editor closed', 'warn'); close(); return; }
    const g = d.getBeatGrid();
    const pos = d.getState().position;
    if (g?.locked && fn !== unlock) { u.toast('Grid is locked — unlock to edit', 'warn'); return; }
    const next = g ? fn(g, pos) : null;
    if (!next) return;
    d.setBeatGrid(next);
    persist();
  };
  const unlock = (g: BeatGrid) => ({ ...g, locked: !g.locked });

  const bpmInput = h('input', { class: 'nx-input num', attrs: { type: 'number', step: '0.01', min: '20', max: '400' } });
  const info = h('div', { class: 'ge-info' });
  const lockBtn = h('button', { class: 'nx-btn', on: { click: () => apply(unlock) } });
  const b = (label: string, title: string, fn: () => void, cls = '') => h('button', { class: `nx-btn ${cls}`, text: label, title, on: { click: fn } });

  const lane = new DetailLane(u, scope, deck, new PhraseCache(u.app.library));
  lane.el.classList.add('ge-lane');

  const tap = () => {
    const now = performance.now();
    taps.push(now);
    while (taps.length > 16) taps.shift();
    const bpm = tapTempo(taps);
    if (bpm == null) { setText(info, 'Tap again…'); return; }
    const pos = d.getState().position;
    const g = d.getBeatGrid();
    if (!g) {
      d.setBeatGrid(constantGrid(bpm, pos));
      persist();
    } else apply((gg) => setBpmAt(gg, pos, Math.round(bpm * 100) / 100));
  };

  const body = h('div', { class: 'grid-editor' },
    lane.el,
    h('div', { class: 'ge-row' },
      h('span', { class: 'row-label', text: 'TRANSPORT' }),
      ctlButton(u, scope, { id: `deck.${n}.cue`, label: 'CUE', className: 'cue' }),
      ctlButton(u, scope, { id: `deck.${n}.play`, label: 'PLAY', className: 'play', lit: () => d.getState().playState === 'playing' }),
      ctlButton(u, scope, { id: `deck.${n}.beatjump_back`, label: '◀ jump', lit: () => false }),
      ctlButton(u, scope, { id: `deck.${n}.beatjump_fwd`, label: 'jump ▶', lit: () => false }),
      h('span', { class: 'ge-hint', text: 'Drag the waveform to scrub while paused · wheel to zoom' })),
    h('div', { class: 'ge-row' },
      h('span', { class: 'row-label', text: 'SHIFT GRID' }),
      b('◀◀ 10 ms', 'Shift grid earlier by 10 ms', () => apply((g) => shiftGrid(g, -0.010))),
      b('◀ 1 ms', 'Shift grid earlier by 1 ms', () => apply((g) => shiftGrid(g, -0.001))),
      b('1 ms ▶', 'Shift grid later by 1 ms', () => apply((g) => shiftGrid(g, 0.001))),
      b('10 ms ▶▶', 'Shift grid later by 10 ms', () => apply((g) => shiftGrid(g, 0.010))),
      b('Beat here', 'Move the grid so the nearest beat sits on the playhead', () => apply((g, pos) => shiftGrid(g, pos - secAtBeat(g, Math.round(beatAt(g, pos)))))),
      b('Downbeat here', 'Make the beat at the playhead the first beat of the bar', () => apply((g, pos) => setDownbeatAt(g, pos)), 'primary')),
    h('div', { class: 'ge-row' },
      h('span', { class: 'row-label', text: 'BPM' }),
      b('−1', 'BPM −1', () => apply((g, pos) => setBpmAt(g, pos, bpmAt(g, pos) - 1))),
      b('−0.01', 'BPM −0.01', () => apply((g, pos) => setBpmAt(g, pos, bpmAt(g, pos) - 0.01))),
      bpmInput,
      b('+0.01', 'BPM +0.01', () => apply((g, pos) => setBpmAt(g, pos, bpmAt(g, pos) + 0.01))),
      b('+1', 'BPM +1', () => apply((g, pos) => setBpmAt(g, pos, bpmAt(g, pos) + 1))),
      b('/2', 'Half tempo', () => apply((g) => scaleBpm(g, 0.5))),
      b('×2', 'Double tempo', () => apply((g) => scaleBpm(g, 2))),
      b('TAP', 'Tap tempo (tap at least twice on the beat)', tap, 'tap')),
    h('div', { class: 'ge-row' }, lockBtn, b('Revert', 'Restore the grid as it was when the editor opened', () => {
      if (original) { d.setBeatGrid(original); persist(); }
    }), info));

  bpmInput.addEventListener('change', () => {
    const v = Number(bpmInput.value);
    if (!(v >= 20 && v <= 400)) return;
    const g = d.getBeatGrid();
    if (!g) { d.setBeatGrid(constantGrid(v, d.getState().position)); persist(); }
    else apply((gg, pos) => setBpmAt(gg, pos, v));
  });

  scope.add(u.loop.add(() => {
    const g = d.getBeatGrid();
    const pos = d.getState().position;
    if (document.activeElement !== bpmInput) {
      const v = g ? bpmAt(g, pos).toFixed(2) : '';
      if (bpmInput.value !== v) bpmInput.value = v;
    }
    setText(lockBtn, g?.locked ? '🔒 Locked (click to unlock)' : 'Lock grid');
    lockBtn.classList.toggle('lit', !!g?.locked);
    if (!g) setText(info, 'No beat grid yet — type a BPM or tap to create one at the playhead.');
    else if (!taps.length || performance.now() - taps[taps.length - 1] > 2500) {
      const beat = beatAt(g, pos);
      setText(info, `${formatBpm(bpmAt(g, pos))} BPM · beat ${Math.floor(beat)} · ${g.anchors.length} anchor${g.anchors.length > 1 ? 's' : ''} · ${g.beatsPerBar}/4${g.locked ? ' · locked' : ''}`);
    } else {
      setText(info, `Tap: ${formatBpm(tapTempo(taps))} BPM`);
    }
  }));

  const close = u.overlays.modal(`Beat grid — Deck ${n}`, body, {
    wide: true,
    onClose: () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        const g = d.getBeatGrid();
        if (g) void u.guard('Save grid', () => u.app.library.saveBeatGrid(trackId, g));
      }
      scope.dispose();
    },
    buttons: [{ label: 'Done', primary: true, action: () => {} }],
  });
}
