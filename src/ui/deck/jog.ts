/**
 * Virtual jog wheel. Top plate drag = touch jog (scratch in vinyl mode),
 * outer ring drag = pitch bend (no touch), shift+drag = search.
 * The platter marker rotates with the audible position (1 rev = 1.8 s).
 */
import type { DeckId } from '../../core/types';
import { h, fitCanvas, observeSize, dpr, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { phaseDiff } from '../util/gridmath';
import { formatBpm, formatRemaining } from '../util/format';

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
    const s = `${angle.toFixed(3)}|${prog.toFixed(3)}|${st?.jogTouched || touching}|${st?.jogMode}|${st?.playState}|${canvas.width}|${colour}|${st?.loop.active}|${st?.bpm?.toFixed(2)}|${Math.floor((st?.position ?? 0) * 10)}|${st?.endWarning}`;
    if (s === sig) return;
    sig = s;
    const W = canvas.width;
    const H = canvas.height;
    const r = Math.min(W, H) / 2 - 2 * dpr();
    const cx = W / 2;
    const cy = H / 2;
    ctx.clearRect(0, 0, W, H);
    const touched = !!st?.jogTouched || touching;
    const k = dpr();
    // platter body
    ctx.fillStyle = '#141414';
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = touched ? colour : '#2e2e2e';
    ctx.lineWidth = 1.5 * k;
    ctx.beginPath(); ctx.arc(cx, cy, r - k, 0, Math.PI * 2); ctx.stroke();
    // rotating tick ring
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = k;
    for (let i = 0; i < 72; i++) {
      const t = (i / 72) * Math.PI * 2 + angle;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(t) * r * 0.80, cy + Math.sin(t) * r * 0.80);
      ctx.lineTo(cx + Math.cos(t) * r * 0.88, cy + Math.sin(t) * r * 0.88);
      ctx.stroke();
    }
    // track progress arc
    const ar = r * 0.93;
    ctx.lineWidth = Math.max(2 * k, r * 0.045);
    ctx.lineCap = 'butt';
    ctx.strokeStyle = '#262626';
    ctx.beginPath(); ctx.arc(cx, cy, ar, 0, Math.PI * 2); ctx.stroke();
    if (prog > 0) {
      ctx.strokeStyle = st?.endWarning ? '#ff4d4d' : colour;
      ctx.beginPath(); ctx.arc(cx, cy, ar, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2); ctx.stroke();
    }
    // position marker on the ring
    const a = angle - Math.PI / 2;
    ctx.fillStyle = '#f2f2f2';
    ctx.beginPath(); ctx.arc(cx + Math.cos(a) * r * 0.84, cy + Math.sin(a) * r * 0.84, Math.max(2.5 * k, r * 0.04), 0, Math.PI * 2); ctx.fill();
    // centre display
    const dr = r * 0.72;
    ctx.fillStyle = touched ? '#1c1c1c' : '#0b0b0b';
    ctx.beginPath(); ctx.arc(cx, cy, dr, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#242424';
    ctx.lineWidth = k;
    ctx.beginPath(); ctx.arc(cx, cy, dr, 0, Math.PI * 2); ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const font = 'Inter, system-ui, sans-serif';
    const loaded = !!st?.trackId;
    ctx.fillStyle = '#8a8a8a';
    ctx.font = `600 ${Math.round(dr * 0.15)}px ${font}`;
    ctx.fillText(st?.jogMode === 'cdj' ? 'CDJ' : 'VINYL', cx, cy - dr * 0.52);
    ctx.fillStyle = '#f2f2f2';
    ctx.font = `700 ${Math.round(dr * 0.36)}px ${font}`;
    ctx.fillText(loaded ? formatBpm(st!.bpm) : '--.--', cx, cy - dr * 0.08);
    ctx.fillStyle = '#8a8a8a';
    ctx.font = `600 ${Math.round(dr * 0.13)}px ${font}`;
    ctx.fillText('BPM', cx, cy + dr * 0.2);
    ctx.fillStyle = st?.endWarning ? '#ff6b6b' : '#cfcfcf';
    ctx.font = `600 ${Math.round(dr * 0.17)}px ${font}`;
    ctx.fillText(loaded ? formatRemaining(st!.position, st!.duration) : '', cx, cy + dr * 0.46);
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
