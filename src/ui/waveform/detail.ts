/**
 * Detailed scrolling waveform for one deck (playhead centred).
 * The waveform is pre-rendered into tiles per zoom level and blitted each
 * frame; only grid / cue / loop / playhead overlays are drawn per frame.
 */
import type { DeckId, DeckState } from '../../core/types';
import { h, fitCanvas, observeSize, dpr, Scope, setText } from '../core/dom';
import type { Ui } from '../core/ui';
import { deckCues } from '../core/cues';
import { acceptTracks } from '../core/dnd';
import { drawWave, makeCanvas, objId, TileCache } from './render';
import { nearestZoom, stepZoom, tileRange } from './wavemath';
import { drawCues, drawGhost, drawGrid, drawLoop, drawPlayhead, type View, PhraseCache } from './markers';
import { formatBpm, formatKey, formatRemaining } from '../util/format';
import { trackKey } from '../core/ui';

const TILE_W = 256; // device px
const TILES_PER_FRAME = 2; // render budget per lane per frame (keeps frames smooth)
const JOG_SEC_PER_REV = 1.8;

export class DetailLane {
  readonly el: HTMLElement;
  private canvas = h('canvas', { class: 'wf-canvas' });
  private ctx = this.canvas.getContext('2d', { alpha: false })!;
  private cache = new TileCache(64);
  private cssW = 0;
  private cssH = 0;
  private hud: { badge: HTMLElement; title: HTMLElement; info: HTMLElement; msg: HTMLElement };
  private lastSig = '';

  constructor(private u: Ui, scope: Scope, private deck: DeckId, private phrases: PhraseCache) {
    const badge = h('span', { class: 'wf-badge', text: String(deck + 1) });
    const title = h('span', { class: 'wf-title' });
    const info = h('span', { class: 'wf-info' });
    const msg = h('div', { class: 'wf-msg' });
    this.hud = { badge, title, info, msg };
    const zoomIn = h('button', { class: 'nx-icon-btn sm', text: '+', title: 'Zoom in (or mouse wheel)', on: { click: () => this.zoom(-1) } });
    const zoomOut = h('button', { class: 'nx-icon-btn sm', text: '−', title: 'Zoom out (or mouse wheel)', on: { click: () => this.zoom(1) } });
    this.el = h('div', { class: 'wf-lane', data: { deck: String(deck) }, tabIndex: -1 },
      this.canvas,
      h('div', { class: 'wf-hud' }, badge, title, h('span', { class: 'wf-spacer' }), info, zoomOut, zoomIn),
      msg);
    observeSize(scope, this.canvas, (w, hh) => { this.cssW = w; this.cssH = hh; fitCanvas(this.canvas, w, hh); this.lastSig = ''; });
    scope.add(u.loop.add(() => this.frame()));
    this.bindPointer(scope);
    acceptTracks(scope, this.el, (ids) => { void u.guard('Load', () => u.app.loadTrack(deck, ids[0])); });
  }

  private zoom(dir: number): void {
    this.u.setSettings({ waveformZoom: stepZoom(this.u.settings.waveformZoom, dir) });
  }

  private pxPerSec(): number {
    const z = nearestZoom(this.u.settings.waveformZoom);
    return (this.canvas.width / 2) / z;
  }

  private bindPointer(scope: Scope): void {
    scope.listen(this.el, 'wheel', (e: WheelEvent) => { e.preventDefault(); this.zoom(e.deltaY > 0 ? 1 : -1); }, { passive: false });
    scope.listen(this.canvas, 'pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;
      const deck = this.u.app.engine.decks[this.deck];
      if (!deck) return;
      const st = deck.getState();
      if (!st.trackId) return;
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      const playing = st.playState === 'playing';
      let lastX = e.clientX;
      const id = `deck.${this.deck + 1}`;
      if (playing) this.u.dispatch(`${id}.jog_touch`, 0);
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - lastX;
        lastX = ev.clientX;
        if (!dx) return;
        const dSec = -(dx * dpr()) / this.pxPerSec();
        if (playing) {
          // nudge: jog turn without touch = temporary pitch bend
          this.u.dispatch(`${id}.jog`, dSec / JOG_SEC_PER_REV, { touch: false });
        } else {
          const s = deck.getState();
          deck.seek(Math.max(0, Math.min(s.duration, s.position + dSec)));
        }
      };
      const up = () => {
        this.canvas.removeEventListener('pointermove', move);
        this.canvas.removeEventListener('pointerup', up);
        this.canvas.removeEventListener('pointercancel', up);
      };
      this.canvas.addEventListener('pointermove', move);
      this.canvas.addEventListener('pointerup', up);
      this.canvas.addEventListener('pointercancel', up);
    });
  }

  private frame(): void {
    const w = this.canvas.width;
    const hh = this.canvas.height;
    if (!this.cssW || !this.cssH) return;
    const deck = this.u.app.engine.decks[this.deck];
    const st: DeckState | null = deck ? deck.getState() : null;
    const wf = deck?.getWaveform() ?? null;
    const grid = deck?.getBeatGrid() ?? null;
    const cues = deckCues(this.u, this.deck);
    const s = this.u.settings;
    const colour = s.deckColors[this.deck];
    this.el.style.setProperty('--deck', colour);

    // HUD text (cheap; only touches DOM on change)
    const t = this.u.tracks.get(st?.trackId);
    setText(this.hud.title, t ? `${t.title}${t.artist ? ' — ' + t.artist : ''}` : st?.trackId ? '…' : '');
    setText(this.hud.info, st?.trackId ? `${formatBpm(st.bpm, 1)} BPM · ${formatKey(trackKey(t), s.keyNotation, st.keyShift)} · ${formatRemaining(st.position, st.duration)}` : '');
    const msg = !st || !st.trackId ? (st?.playState === 'loading' ? 'Loading…' : `Deck ${this.deck + 1} — drop a track here`) : !wf ? 'Analysing…' : '';
    setText(this.hud.msg, msg);

    const z = nearestZoom(s.waveformZoom);
    const pos = st?.position ?? 0;
    const sig = `${objId(wf)}|${pos.toFixed(4)}|${objId(grid)}|${objId(cues)}|${cues.length}|${z}|${s.waveformStyle}|${w}x${hh}|${colour}|${st?.loop.active}|${st?.loop.inSec}|${st?.loop.outSec}|${st?.slip}|${st?.slipPosition?.toFixed(3)}|${st?.cuePoint}`;
    if (sig === this.lastSig && this.cache.size > 0) return;
    this.lastSig = sig;

    const ctx = this.ctx;
    ctx.fillStyle = '#07090c';
    ctx.fillRect(0, 0, w, hh);
    // centre line
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(0, Math.round(hh / 2), w, 1);
    if (!st || !st.trackId || !wf) { this.cache.sync(''); return; }

    const r = dpr();
    const pps = (w / 2) / z;
    const spp = 1 / pps;
    const left = pos - z;
    const right = pos + z;
    const tileSec = TILE_W * spp;
    this.cache.sync(`${objId(wf)}|${s.waveformStyle}|${z}|${w}|${hh}|${colour}`);
    const [k0, k1] = tileRange(Math.max(0, left), right, tileSec);
    let budget = TILES_PER_FRAME;
    const dur = st.duration || wf.peak.length / wf.pointsPerSecond;
    for (let k = k0; k <= k1 + 1; k++) {
      if (k * tileSec > dur) break;
      let tile = this.cache.get(k);
      if (!tile && budget > 0) {
        budget--;
        tile = makeCanvas(TILE_W, hh);
        const tctx = tile.getContext('2d') as CanvasRenderingContext2D;
        drawWave(tctx, wf, s.waveformStyle, k * tileSec, spp, TILE_W, hh, colour);
        this.cache.set(k, tile);
      }
      if (tile && k <= k1) ctx.drawImage(tile as CanvasImageSource, Math.round((k * tileSec - left) * pps), 0);
    }
    if (budget === 0) this.lastSig = ''; // more tiles pending → redraw next frame

    // dim the already-played half slightly for orientation
    ctx.fillStyle = 'rgba(7,9,12,0.28)';
    ctx.fillRect(0, 0, Math.round(w / 2), hh);

    const view: View = { x: (sec) => (sec - left) * pps, t0: left, t1: right, w, h: hh, r };
    drawGrid(ctx, view, grid, this.phrases.get(st.trackId), true);
    drawLoop(ctx, view, st.loop);
    drawCues(ctx, view, cues, st.cuePoint, hh < 60 * r);
    if (st.slip && st.slipPosition != null) drawGhost(ctx, view.x(st.slipPosition), hh, r);
    drawPlayhead(ctx, w / 2, hh, r);
  }
}

/** Vertical stack of detailed lanes (1–4 decks). */
export class WaveformStack {
  readonly el = h('div', { class: 'wf-stack' });
  private scope = new Scope();
  constructor(private u: Ui, parent: Scope, private phrases: PhraseCache) {
    parent.add(() => this.scope.dispose());
  }
  setDecks(decks: DeckId[]): void {
    this.scope.dispose();
    this.scope = new Scope();
    this.el.replaceChildren();
    this.el.style.setProperty('--lanes', String(decks.length));
    for (const d of decks) this.el.append(new DetailLane(this.u, this.scope, d, this.phrases).el);
  }
  dispose(): void { this.scope.dispose(); }
}
