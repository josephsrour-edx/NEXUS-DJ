/** Deck panel: track info, overview, transport, tempo, loops, beat jump, jog, pads. */
import type { DeckId, DeckState } from '../../core/types';
import { h, setClass, setText, Scope } from '../core/dom';
import { type Ui, trackBpm, trackKey } from '../core/ui';
import { acceptTracks } from '../core/dnd';
import { ctlButton, fader, type LitState } from '../widgets/controls';
import { Overview } from '../waveform/overview';
import type { PhraseCache } from '../waveform/markers';
import { formatBeats, formatBpm, formatKey, formatRatePct, formatRemaining, formatSemitones, formatTempoPct, formatTime } from '../util/format';
import { jogWheel, phaseMeter } from './jog';
import { padSection } from './pads';
import { openGridEditor } from '../gridedit/grid-editor';
import { stemStrip } from './stems';

/** Optional extra state fields the engine may publish (see INTERFACE_REQUESTS). */
type DeckStateExt = DeckState & { beatJumpBeats?: number; loopSizeBeats?: number };

export type DeckVariant = 'full' | 'compact' | 'perf' | 'strip';

const artCache = new Map<string, Promise<string | null>>();

export function deckPanel(u: Ui, scope: Scope, deck: DeckId, variant: DeckVariant, phrases: PhraseCache): HTMLElement {
  const n = deck + 1;
  const id = (s: string) => `deck.${n}.${s}`;
  const st = (): DeckStateExt | null => (u.app.engine.decks[deck]?.getState() as DeckStateExt | undefined) ?? null;
  const btn = (name: string, label: string | Node, title: string, cls = '', lit?: () => LitState) =>
    ctlButton(u, scope, { id: id(name), label, title, className: cls, lit });
  /** relative control as a pair of step buttons */
  const step = (name: string, delta: number, label: string, title: string) =>
    ctlButton(u, scope, { id: id(name), label, title, className: 'sm adv', lit: () => false, press: (down, e) => { if (down) u.dispatch(id(name), delta, { fine: e.shiftKey }); } });

  // ───── header ─────
  const art = h('img', { class: 'deck-art', attrs: { alt: '', draggable: 'false' } });
  const title = h('div', { class: 'deck-title' });
  const artist = h('div', { class: 'deck-artist' });
  const keyEl = h('span', { class: 'deck-key', title: 'Key (shifted key when key shift is active)' });
  const bpmEl = h('span', { class: 'deck-bpm' });
  const bpmOrig = h('span', { class: 'deck-bpm-orig' });
  const tempoPct = h('span', { class: 'deck-tempo-pct' });
  const tElapsed = h('span', { class: 'deck-t-el' });
  const tRemain = h('span', { class: 'deck-t-rem' });
  const tDur = h('span', { class: 'deck-t-dur' });
  const masterTag = h('span', { class: 'tag master', text: 'MASTER' });
  const syncTag = h('span', { class: 'tag sync', text: 'SYNC' });
  const status = h('div', { class: 'deck-status', role: 'status' });
  const header = h('div', { class: 'deck-head' },
    h('div', { class: 'deck-num', text: String(n), title: `Deck ${n}` }),
    art,
    h('div', { class: 'deck-meta' }, title, artist),
    h('div', { class: 'deck-keyblock' }, keyEl, h('span', { class: 'deck-tags' }, masterTag, syncTag)),
    h('div', { class: 'deck-bpmblock' }, bpmEl, h('span', { class: 'deck-bpm-sub' }, bpmOrig, tempoPct)),
    h('div', { class: 'deck-time' }, tElapsed, h('span', { class: 'deck-t-sub' }, tRemain, tDur)));

  const ov = new Overview(u, scope, deck, phrases);

  // ───── transport ─────
  const cueBtn = btn('cue', 'CUE', 'Cue (hold to preview when paused)', 'cue big', () => {
    const s = st();
    if (!s?.trackId) return false;
    if (s.playState === 'cueing') return true;
    if (s.playState === 'stopped') return Math.abs(s.position - s.cuePoint) < 0.02 ? true : 'blink';
    return false;
  });
  const playBtn = btn('play', '▶ ❚❚', 'Play / Pause', 'play big', () => {
    const s = st();
    if (!s?.trackId) return false;
    return s.playState === 'playing' ? true : s.playState === 'stopped' ? 'blink' : false;
  });
  const transport = h('div', { class: 'deck-transport' }, cueBtn, playBtn);

  // ───── performance buttons ─────
  const lit = (f: (s: DeckStateExt) => boolean) => () => { const s = st(); return !!s && f(s); };
  const keyShiftEl = h('span', { class: 'mini-readout', title: 'Key shift (semitones)' });
  const perfRow = h('div', { class: 'deck-buttons' },
    btn('sync', 'SYNC', 'Beat sync', 'sync', lit((s) => s.sync)),
    btn('master', 'MASTER', 'Make this deck the tempo master', 'master', lit((s) => s.isMaster)),
    btn('quantize', 'Q', 'Quantize', 'adv', lit((s) => s.quantize)),
    btn('keylock', 'KEY LOCK', 'Key lock (master tempo)', '', lit((s) => s.keyLock)),
    btn('slip', 'SLIP', 'Slip mode', 'adv', lit((s) => s.slip)),
    btn('reverse', 'REV', 'Reverse', 'adv', lit((s) => s.reverse)),
    btn('vinyl', 'VINYL', 'Jog mode: vinyl (lit) / CDJ', 'adv', lit((s) => s.jogMode === 'vinyl')),
  );
  const keyRow = h('div', { class: 'deck-buttons keyshift adv' },
    h('span', { class: 'row-label', text: 'KEY' }),
    btn('keyshift_down', '♭', 'Key shift down', 'sm', () => false),
    keyShiftEl,
    btn('keyshift_up', '♯', 'Key shift up', 'sm', () => false),
    btn('keyshift_reset', '0', 'Reset key shift', 'sm', () => false),
    h('span', { class: 'row-sep' }),
    btn('cue_prev', '◂CUE', 'Previous cue', 'sm', () => false),
    btn('memory_cue', 'MEM', 'Store memory cue', 'sm', () => false),
    btn('cue_next', 'CUE▸', 'Next cue', 'sm', () => false),
    h('button', { class: 'nx-cbtn sm', text: 'GRID', title: 'Beat-grid editor', on: { click: () => openGridEditor(u, deck) } }),
    btn('eject', '⏏', 'Eject track', 'sm', () => false));

  // ───── loop + beat jump ─────
  const loopSize = h('span', { class: 'mini-readout wide', title: 'Auto-loop size (beats)' });
  const jumpSize = h('span', { class: 'mini-readout wide', title: 'Beat-jump size (beats)' });
  const loopRow = h('div', { class: 'deck-buttons loop' },
    h('span', { class: 'row-label', text: 'LOOP' }),
    btn('loop_in', 'IN', 'Loop in', 'sm', lit((s) => s.loop.inSec != null && !s.loop.active)),
    btn('loop_out', 'OUT', 'Loop out', 'sm', lit((s) => s.loop.active)),
    btn('reloop', 'RELOOP', 'Reloop / exit', 'sm adv', lit((s) => s.loop.active)),
    btn('loop_exit', 'EXIT', 'Exit loop', 'sm adv', () => false),
    btn('loop_halve', '½', 'Halve loop', 'sm', () => false),
    btn('autoloop', loopSize, 'Auto loop (current size)', 'sm auto', lit((s) => s.loop.active && !s.loop.roll)),
    btn('loop_double', '×2', 'Double loop', 'sm', () => false),
    step('loop_size', -1, '−', 'Smaller auto-loop size'),
    step('loop_size', 1, '+', 'Larger auto-loop size'));
  const jumpRow = h('div', { class: 'deck-buttons jump adv' },
    h('span', { class: 'row-label', text: 'JUMP' }),
    btn('beatjump_back', '◀◀', 'Beat jump back', 'sm', () => false),
    jumpSize,
    btn('beatjump_fwd', '▶▶', 'Beat jump forward', 'sm', () => false),
    step('beatjump_size', -1, '−', 'Smaller beat-jump size'),
    step('beatjump_size', 1, '+', 'Larger beat-jump size'),
    h('span', { class: 'row-sep' }),
    btn('loop_move_back', '◀L', 'Move loop back', 'sm', () => false),
    btn('loop_move_fwd', 'L▶', 'Move loop forward', 'sm', () => false));

  // ───── tempo column ─────
  const rangeBtn = btn('tempo_range', h('span'), 'Tempo range (cycle)', 'sm range adv', () => false);
  const tempoCol = h('div', { class: 'deck-tempo' },
    rangeBtn,
    fader(u, scope, {
      id: id('pitch'), bipolar: true, inverted: true, className: 'pitch', title: 'Tempo (pitch) fader — top = slower, double-click to reset',
      read: () => { const s = st(); return s ? (s.pitchFader + 1) / 2 : null; },
    }),
    h('div', { class: 'bend adv' },
      btn('pitch_bend_down', '−', 'Pitch bend down (hold)', 'sm', () => false),
      btn('pitch_bend_up', '+', 'Pitch bend up (hold)', 'sm', () => false)));

  // ───── assemble ─────
  const phase = phaseMeter(u, scope, deck);
  const body = h('div', { class: 'deck-body' });
  const controls = h('div', { class: 'deck-controls' }, perfRow, stemStrip(u, scope, deck), keyRow, loopRow, jumpRow);
  if (variant === 'full') {
    body.append(h('div', { class: 'deck-jogcol' }, jogWheel(u, scope, deck), transport), controls, tempoCol);
  } else {
    body.append(transport, controls, tempoCol);
  }
  const el = h('section', { class: `deck v-${variant}`, data: { deck: String(deck) }, tabIndex: -1, aria: { label: `Deck ${n}` } },
    header, h('div', { class: 'deck-ovrow' }, ov.el, phase), body,
    variant === 'strip' ? null : padSection(u, scope, deck, variant === 'perf'),
    status);
  acceptTracks(scope, el, (ids) => { void u.guard('Load', () => u.app.loadTrack(deck, ids[0])); });

  // ───── load state / errors ─────
  let statusMsg = '';
  let statusLevel = '';
  const setStatus = (msg: string, level: '' | 'loading' | 'error') => { statusMsg = msg; statusLevel = level; };
  scope.add(u.app.events.on('track-loading', (d) => { if (d === deck) setStatus('Loading…', 'loading'); }));
  scope.add(u.app.events.on('track-loaded', (d) => { if (d === deck) setStatus('', ''); }));
  scope.add(u.app.events.on('track-load-error', (d, _t, err) => {
    if (d !== deck) return;
    setStatus(`Load failed: ${err}`, 'error');
    u.toast(`Deck ${n}: ${err}`, 'error');
  }));
  status.addEventListener('click', () => { if (statusLevel === 'error') setStatus('', ''); });

  // ───── per-frame state ─────
  let artId: string | null | undefined;
  scope.add(u.loop.add((now) => {
    const s = st();
    const t = u.tracks.get(s?.trackId);
    el.style.setProperty('--deck', u.deckColor(deck));
    const loaded = !!s?.trackId;
    setClass(el, 'empty', !loaded);
    setText(title, t?.title || (loaded ? '…' : 'No track loaded'));
    setText(artist, t?.artist ?? (loaded ? '' : 'Drag a track here or use Load ▸ in the browser'));
    const notation = u.settings.keyNotation;
    const k = trackKey(t);
    const ks = s?.keyShift ?? 0;
    setText(keyEl, ks ? `${formatKey(k, notation)} → ${formatKey(k, notation, ks)}` : formatKey(k, notation));
    setText(keyShiftEl, formatSemitones(ks));
    setText(bpmEl, formatBpm(s?.bpm ?? (loaded ? trackBpm(t) : null)));
    setText(bpmOrig, s?.originalBpm ? formatBpm(s.originalBpm) : '');
    setText(tempoPct, s ? (s.sync ? formatRatePct(s.rate) : formatTempoPct(s.pitchFader, s.tempoRange)) : '');
    setText(rangeBtn.firstChild as HTMLElement, `±${s?.tempoRange ?? 10}%`);
    setText(tElapsed, loaded ? formatTime(s!.position) : '--:--.-');
    setText(tRemain, loaded ? formatRemaining(s!.position, s!.duration) : '');
    setText(tDur, loaded ? formatTime(s!.duration, false) : '');
    setClass(masterTag, 'on', !!s?.isMaster);
    setClass(syncTag, 'on', !!s?.sync);
    setText(loopSize, s?.loop.active && s.loop.beats ? formatBeats(s.loop.beats) : s?.loopSizeBeats ? formatBeats(s.loopSizeBeats) : 'AUTO');
    setText(jumpSize, s?.beatJumpBeats ? formatBeats(s.beatJumpBeats) : '—');
    const warn = !!s?.endWarning && s.playState === 'playing';
    setClass(el, 'end-warn', warn);
    setClass(el, 'end-flash', warn && Math.floor(now / 400) % 2 === 0);
    setClass(el, 'playing', s?.playState === 'playing');
    const loading = s?.playState === 'loading' || statusLevel === 'loading';
    setText(status, loading ? 'Loading…' : statusMsg);
    setClass(status, 'show', loading || !!statusMsg);
    setClass(status, 'error', statusLevel === 'error');
    if (statusLevel === 'loading' && s?.playState !== 'loading' && loaded && t) setStatus('', '');
    // artwork
    const aid = t?.artworkId ?? null;
    if (aid !== artId) {
      artId = aid;
      art.removeAttribute('src');
      setClass(art, 'has', false);
      if (aid) {
        let p = artCache.get(aid);
        if (!p) { p = u.app.library.getArtworkUrl(aid).catch(() => null); artCache.set(aid, p); }
        void p.then((url) => { if (artId === aid && url) { art.src = url; setClass(art, 'has', true); } });
      }
    }
  }));
  return el;
}
