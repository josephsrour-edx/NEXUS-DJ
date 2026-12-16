/** Whole-track overview waveform: click / drag to seek, played portion dimmed. */
import type { DeckId } from '../../core/types';
import { h, fitCanvas, observeSize, dpr, Scope, setClass, setText } from '../core/dom';
import type { Ui } from '../core/ui';
import { deckCues } from '../core/cues';
import { drawWave, makeCanvas, objId, type AnyCanvas } from './render';
import { drawCues, drawLoop, drawPhrases, type View, PhraseCache } from './markers';
import { beatsInRange } from '../util/gridmath';

export class Overview {
  readonly el: HTMLElement;
  private canvas = h('canvas', { class: 'ov-canvas' });
  private ctx = this.canvas.getContext('2d')!;
  private base: AnyCanvas | null = null;
  private baseKey = '';
  private sig = '';
  private cssW = 0;
  private msg = h('div', { class: 'ov-msg' });

  constructor(private u: Ui, scope: Scope, private deck: DeckId, private phrases: PhraseCache) {
    this.el = h('div', { class: 'ov', title: 'Overview — click or drag to seek' }, this.canvas, this.msg);
    observeSize(scope, this.canvas, (w, hh) => { this.cssW = w; fitCanvas(this.canvas, w, hh); this.sig = ''; });
    scope.add(u.loop.add((now) => this.frame(now)));
    scope.listen(this.canvas, 'pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;
      const d = u.app.engine.decks[deck];
      const st = d?.getState();
      if (!d || !st?.trackId || !(st.duration > 0)) return;
      this.canvas.setPointerCapture(e.pointerId);
      const seek = (ev: PointerEvent) => {
        const r = this.canvas.getBoundingClientRect();
        const f = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
        d.seek(f * st.duration);
      };
      seek(e);
      const up = () => { this.canvas.removeEventListener('pointermove', seek); this.canvas.removeEventListener('pointerup', up); };
      this.canvas.addEventListener('pointermove', seek);
      this.canvas.addEventListener('pointerup', up);
    });
  }

  private frame(now: number): void {
    if (!this.cssW) return;
    const d = this.u.app.engine.decks[this.deck];
    const st = d?.getState();
    const wf = d?.getWaveform() ?? null;
    const cues = deckCues(this.u, this.deck);
    const grid = d?.getBeatGrid() ?? null;
    const s = this.u.settings;
    const w = this.canvas.width;
    const hh = this.canvas.height;
    const r = dpr();
    const has = !!st?.trackId;
    setText(this.msg, !has ? '' : !wf ? 'Analysing…' : '');
    const warn = !!st?.endWarning && st.playState === 'playing';
    setClass(this.el, 'warn', warn && Math.floor(now / 400) % 2 === 0);
    const dur = st && st.duration > 0 ? st.duration : wf ? wf.peak.length / wf.pointsPerSecond : 0;
    const colour = s.deckColors[this.deck];
    const posPx = dur > 0 && st ? Math.round((st.position / dur) * w) : -1;
    const phr = this.phrases.get(st?.trackId ?? null);
    const sig = `${objId(wf)}|${posPx}|${objId(cues)}|${cues.length}|${objId(grid)}|${w}x${hh}|${s.waveformStyle}|${colour}|${st?.loop.active}|${st?.loop.inSec}|${st?.loop.outSec}|${st?.cuePoint}|${!!phr}|${st?.slipPosition != null ? Math.round((st.slipPosition / dur) * w) : -1}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, hh);
    if (!st || !has || !wf || !(dur > 0)) return;

    const key = `${objId(wf)}|${w}|${hh}|${s.waveformStyle}|${colour}|${dur}`;
    if (key !== this.baseKey || !this.base) {
      this.baseKey = key;
      this.base = makeCanvas(w, hh);
      drawWave(this.base.getContext('2d') as CanvasRenderingContext2D, wf, s.waveformStyle, 0, dur / w, w, hh, colour);
    }
    ctx.drawImage(this.base as CanvasImageSource, 0, 0);
    const view: View = { x: (sec) => (sec / dur) * w, t0: 0, t1: dur, w, h: hh, r };
    // bar ticks every 16 bars along the bottom (from the beat grid)
    if (grid) {
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      for (const b of beatsInRange(grid, 0, dur, 20000)) if (b.phrase) ctx.fillRect(Math.round(view.x(b.sec)), hh - 3 * r, r, 3 * r);
    }
    if (phr) drawPhrases(ctx, view, phr, false, true);
    // played portion dimmed
    if (posPx > 0) {
      ctx.fillStyle = 'rgba(8,10,14,0.58)';
      ctx.fillRect(0, 0, posPx, hh);
    }
    drawLoop(ctx, view, st.loop);
    drawCues(ctx, view, cues, st.cuePoint, true);
    if (st.slip && st.slipPosition != null) {
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.fillRect(Math.round(view.x(st.slipPosition)), 0, r, hh);
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(posPx - r, 0, 2 * r, hh);
  }
}
