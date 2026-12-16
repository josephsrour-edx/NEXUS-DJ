/**
 * Virtual jog wheel. Top plate drag = touch jog (scratch in vinyl mode),
 * outer ring drag = pitch bend (no touch), shift+drag = search.
 * The platter marker rotates with the audible position (1 rev = 1.8 s).
 */
import type { DeckId } from '../../core/types';
import { h, fitCanvas, observeSize, dpr, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { phaseDiff } from '../util/gridmath';

const SEC_PER_REV = 1.8;

/** Angle delta (radians) between two pointer positions around a centre, wrapped to (−π, π]. */
export function angleDelta(cx: number, cy: number, x0: number, y0: number, x1: number, y1: number): number {
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  const a1 = Math.atan2(y1 - cy, x1 - cx);
  let d = a1 - a0;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

export function jogWheel(u: Ui, scope: Scope, deck: DeckId): HTMLElement {
  const n = deck + 1;
  const canvas = h('canvas', { class: 'jog-canvas' });
  const el = h('div', { class: 'jog', title: 'Jog: drag the platter to scratch/scrub (touch), drag the outer ring to bend, Shift+drag to search' }, canvas);
  const ctx = canvas.getContext('2d')!;
  let size = 0;
  let sig = '';
  let touching = false;
  observeSize(scope, canvas, (w, hh) => { size = Math.min(w, hh); fitCanvas(canvas, w, hh); sig = ''; });

  scope.add(u.loop.add(() => {
    if (!size) return;
    const d = u.app.engine.decks[deck];
    const st = d?.getState();
    const angle = st ? ((st.position / SEC_PER_REV) % 1) * Math.PI * 2 : 0;
    const colour = u.deckColor(deck);
    const prog = st && st.duration > 0 ? Math.min(1, Math.max(0, st.position / st.duration)) : 0;
    const s = `${angle.toFixed(3)}|${prog.toFixed(3)}|${st?.jogTouched || touching}|${st?.jogMode}|${st?.playState}|${canvas.width}|${colour}|${st?.loop.active}`;
    if (s === sig) return;
    sig = s;
    const W = canvas.width;
    const H = canvas.height;
    const r = Math.min(W, H) / 2 - 2 * dpr();
    const cx = W / 2;
    const cy = H / 2;
    ctx.clearRect(0, 0, W, H);
    // outer ring
    const ring = ctx.createRadialGradient(cx, cy, r * 0.7, cx, cy, r);
    ring.addColorStop(0, '#16171b');
    ring.addColorStop(1, '#0b0c0e');
    ctx.fillStyle = ring;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    // ring ticks
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = dpr();
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2 + angle;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.86);
      ctx.lineTo(cx + Math.cos(a) * r * 0.97, cy + Math.sin(a) * r * 0.97);
      ctx.stroke();
    }
    // track progress arc (elapsed portion in the deck colour)
    ctx.lineWidth = Math.max(2, r * 0.05);
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.93, 0, Math.PI * 2); ctx.stroke();
    if (prog > 0) {
      ctx.strokeStyle = colour;
      ctx.beginPath(); ctx.arc(cx, cy, r * 0.93, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2); ctx.stroke();
    }
    // top plate
    const touched = !!st?.jogTouched || touching;
    const plate = ctx.createRadialGradient(cx, cy - r * 0.2, r * 0.1, cx, cy, r * 0.78);
    plate.addColorStop(0, touched ? '#33363e' : '#24262b');
    plate.addColorStop(1, touched ? '#1d1f24' : '#141518');
    ctx.fillStyle = plate;
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.78, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = touched ? colour : 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 2 * dpr();
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.78, 0, Math.PI * 2); ctx.stroke();
    // rotating indicator
    const a = angle - Math.PI / 2;
    ctx.strokeStyle = colour;
    ctx.lineWidth = Math.max(3, r * 0.06);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r * 0.42, cy + Math.sin(a) * r * 0.42);
    ctx.lineTo(cx + Math.cos(a) * r * 0.74, cy + Math.sin(a) * r * 0.74);
    ctx.stroke();
    // centre label
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = `600 ${Math.round(r * 0.16)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(st?.jogMode === 'cdj' ? 'CDJ' : 'VINYL', cx, cy);
  }));

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const rad = Math.min(rect.width, rect.height) / 2;
    const dist = Math.hypot(e.clientX - cx, e.clientY - cy);
    const onPlate = dist <= rad * 0.78;
    const search = e.shiftKey;
    touching = onPlate && !search;
    if (touching) u.dispatch(`deck.${n}.jog_touch`, 1);
    let px = e.clientX;
    let py = e.clientY;
    const move = (ev: PointerEvent) => {
      const da = angleDelta(cx, cy, px, py, ev.clientX, ev.clientY);
      px = ev.clientX;
      py = ev.clientY;
      if (!da) return;
      const revs = da / (Math.PI * 2);
      if (search || ev.shiftKey) u.dispatch(`deck.${n}.jog_search`, revs);
      else u.dispatch(`deck.${n}.jog`, revs, { touch: touching });
    };
    const up = () => {
      if (touching) u.dispatch(`deck.${n}.jog_touch`, 0);
      touching = false;
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
  });
  return el;
}

/** Beat-phase meter: current beat in bar + phase offset vs. master clock. */
export function phaseMeter(u: Ui, scope: Scope, deck: DeckId): HTMLElement {
  const canvas = h('canvas', { class: 'phase-canvas' });
  const el = h('div', { class: 'phase', title: 'Beat position in bar / phase offset vs master' }, canvas);
  const ctx = canvas.getContext('2d')!;
  let ok = false;
  let sig = '';
  observeSize(scope, canvas, (w, hh) => { ok = w > 0 && hh > 0; fitCanvas(canvas, w, hh); sig = ''; });
  scope.add(u.loop.add(() => {
    if (!ok) return;
    const d = u.app.engine.decks[deck];
    const st = d?.getState();
    const grid = d?.getBeatGrid();
    const bpb = grid?.beatsPerBar || 4;
    const master = u.app.engine.getMasterClock();
    const hasBeat = !!st?.trackId && st.originalBpm != null;
    const off = hasBeat && master && master.deck !== deck ? phaseDiff(st!.beatPhase, master.beatPhase) : null;
    const s = `${hasBeat ? st!.beatInBar : -1}|${off == null ? 'x' : off.toFixed(2)}|${canvas.width}|${u.deckColor(deck)}`;
    if (s === sig) return;
    sig = s;
    const W = canvas.width;
    const H = canvas.height;
    const r = dpr();
    ctx.clearRect(0, 0, W, H);
    const gap = 2 * r;
    const segW = (W - gap * (bpb - 1)) / bpb;
    const barH = Math.round(H * 0.55);
    for (let i = 0; i < bpb; i++) {
      const on = hasBeat && st!.beatInBar === i;
      ctx.fillStyle = on ? (i === 0 ? '#ff4d4d' : u.deckColor(deck)) : '#232a34';
      ctx.fillRect(i * (segW + gap), 0, segW, barH);
    }
    // phase offset vs master
    const y = barH + 2 * r;
    const hh = H - y;
    ctx.fillStyle = '#161b22';
    ctx.fillRect(0, y, W, hh);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(Math.round(W / 2) - r / 2, y, r, hh);
    if (off != null) {
      const x = W / 2 + off * W;
      ctx.fillStyle = Math.abs(off) < 0.03 ? '#3be07a' : '#ffb21f';
      ctx.fillRect(Math.min(W / 2, x), y, Math.max(2 * r, Math.abs(x - W / 2)), hh);
    }
  }));
  return el;
}
