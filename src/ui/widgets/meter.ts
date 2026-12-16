/** Segmented VU meter on canvas (peak + hold + clip), redrawn only when values change. */
import { h, fitCanvas, observeSize, dpr, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import type { MeterReading } from '../../core/types';
import { meterFraction, PeakHold, meterBallistics, METER_MIN_DB, METER_MAX_DB } from '../util/knobmath';

export interface MeterOpts {
  read: () => MeterReading | null | undefined;
  stereo?: boolean;
  horizontal?: boolean;
  className?: string;
  title?: string;
}

const SEG_PX = 3; // segment pitch in CSS px
const ZERO_FRAC = (0 - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB);
const WARN_FRAC = (-6 - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB);

export function vuMeter(u: Ui, scope: Scope, o: MeterOpts): HTMLElement {
  const canvas = h('canvas', { class: 'vu-canvas' });
  const clipEl = h('div', { class: 'vu-clip', title: 'Clip (click to reset)' });
  const el = h('div', { class: `nx-vu ${o.horizontal ? 'h' : 'v'} ${o.className ?? ''}`, title: o.title ?? 'Level' }, clipEl, canvas);
  const ctx = canvas.getContext('2d')!;
  let W = 0;
  let H = 0;
  const holds = [new PeakHold(), new PeakHold()];
  const lvl = [0, 0];
  let clipUntil = 0;
  let sig = '';
  observeSize(scope, canvas, (w, hh) => { W = w; H = hh; fitCanvas(canvas, w, hh); sig = ''; });
  clipEl.addEventListener('click', () => { clipUntil = 0; });

  const draw = (fr: number[], hold: number[]) => {
    const r = dpr();
    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);
    const n = o.stereo ? 2 : 1;
    const gap = Math.max(1, Math.round(r));
    const along = o.horizontal ? cw : ch;
    const across = o.horizontal ? ch : cw;
    const barW = Math.floor((across - gap * (n - 1)) / n);
    const seg = Math.max(2, Math.round(SEG_PX * r));
    const segs = Math.floor(along / seg);
    for (let c = 0; c < n; c++) {
      const off = c * (barW + gap);
      const litSegs = Math.round(fr[c] * segs);
      const holdSeg = Math.round(hold[c] * segs);
      for (let i = 0; i < segs; i++) {
        const f = i / segs;
        const on = i < litSegs || (i === holdSeg - 1 && holdSeg > 0);
        const col = f >= ZERO_FRAC ? (on ? '#ff3b3b' : '#3a1414') : f >= WARN_FRAC ? (on ? '#ffc23a' : '#3a3014') : (on ? '#3be07a' : '#123222');
        ctx.fillStyle = col;
        const p = i * seg;
        if (o.horizontal) ctx.fillRect(p, off, seg - gap, barW);
        else ctx.fillRect(off, ch - p - seg + gap, barW, seg - gap);
      }
    }
  };

  scope.add(u.loop.add((now, dt) => {
    if (!W || !H) return;
    const m = o.read();
    const raw = m ? (o.stereo ? [m.peakL, m.peakR] : [Math.max(m.peakL, m.peakR)]) : [0, 0];
    const fr: number[] = [];
    const hd: number[] = [];
    for (let i = 0; i < raw.length; i++) {
      lvl[i] = meterBallistics(lvl[i], meterFraction(raw[i] || 0), dt);
      fr.push(lvl[i]);
      hd.push(holds[i].update(lvl[i], now));
    }
    if (m?.clip || raw.some((v) => v >= 1)) clipUntil = now + 2000;
    const clipping = now < clipUntil;
    const s = `${fr.map((v) => v.toFixed(3)).join()}|${hd.map((v) => v.toFixed(3)).join()}|${clipping}`;
    if (s === sig) return;
    sig = s;
    if (clipEl.classList.contains('on') !== clipping) clipEl.classList.toggle('on', clipping);
    draw(fr, hd);
  }));
  return el;
}
