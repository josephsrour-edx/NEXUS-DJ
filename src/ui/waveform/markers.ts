/** Per-frame overlays: beat grid, phrases, cues, loops, playheads. */
import type { BeatGrid, CuePoint, ILibrary, LoopState, Phrase, TrackId } from '../../core/types';
import { beatsInRange } from '../util/gridmath';

type Ctx = CanvasRenderingContext2D;

export const PHRASE_COLOURS: Record<Phrase['kind'], string> = {
  intro: '#4f8cff', verse: '#57c785', build: '#f4c542', drop: '#ff5a5a', break: '#9b6bff', outro: '#4fc9d9', unknown: '#808a99',
};

export const HOTCUE_LETTERS = 'ABCDEFGH';

/** Phrases come from stored analysis (library); fetched once per track. */
export class PhraseCache {
  private map = new Map<TrackId, Phrase[] | null>();
  constructor(private lib: ILibrary) {}
  get(id: TrackId | null): Phrase[] | null {
    if (!id) return null;
    if (this.map.has(id)) return this.map.get(id) ?? null;
    this.map.set(id, null);
    this.lib.getAnalysis(id).then((a) => { if (a?.phrases?.length) this.map.set(id, a.phrases); }).catch(() => {});
    return null;
  }
  invalidate(id: TrackId): void { this.map.delete(id); }
}

export interface View {
  /** seconds → device px */
  x: (sec: number) => number;
  t0: number;
  t1: number;
  w: number;
  h: number;
  r: number; // devicePixelRatio
}

export function drawGrid(ctx: Ctx, v: View, grid: BeatGrid | null, phrases: Phrase[] | null, showPhraseLabels: boolean): void {
  if (!grid) return;
  const beats = beatsInRange(grid, v.t0, v.t1, 3000);
  if (beats.length < 2) return;
  const spacing = Math.abs(v.x(beats[1].sec) - v.x(beats[0].sec));
  const drawBeats = spacing >= 5 * v.r;
  const bpb = grid.beatsPerBar || 4;
  const drawBars = spacing * bpb >= 4 * v.r;
  const tick = Math.round(v.h * 0.14);
  for (const b of beats) {
    if (!b.downbeat && !drawBeats) continue;
    if (b.downbeat && !drawBars) continue;
    const x = Math.round(v.x(b.sec)) + 0.5;
    if (!phrases && b.phrase) {
      ctx.fillStyle = 'rgba(255,214,90,0.9)';
      ctx.fillRect(x - v.r, 0, 2 * v.r, v.h);
    } else if (b.downbeat) {
      ctx.fillStyle = 'rgba(255,255,255,0.42)';
      ctx.fillRect(x - 0.5 * v.r, 0, v.r, v.h);
      ctx.fillStyle = '#ff3b3b';
      ctx.fillRect(x - v.r, 0, 2 * v.r, tick);
      ctx.fillRect(x - v.r, v.h - tick, 2 * v.r, tick);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.2)';
      ctx.fillRect(x - 0.5 * v.r, 0, v.r, v.h);
      const t2 = Math.round(tick * 0.6);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillRect(x - 0.5 * v.r, 0, v.r, t2);
      ctx.fillRect(x - 0.5 * v.r, v.h - t2, v.r, t2);
    }
  }
  if (phrases) drawPhrases(ctx, v, phrases, showPhraseLabels, false);
}

/** Phrase markers: coloured boundary + label (detail) or a strip (overview). */
export function drawPhrases(ctx: Ctx, v: View, phrases: Phrase[], labels: boolean, strip: boolean): void {
  const sh = Math.max(3 * v.r, Math.round(v.h * 0.06));
  ctx.font = `${Math.round(9 * v.r)}px system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  for (const p of phrases) {
    if (p.endSec < v.t0 || p.startSec > v.t1) continue;
    const x0 = v.x(p.startSec);
    const x1 = v.x(p.endSec);
    const c = PHRASE_COLOURS[p.kind] ?? PHRASE_COLOURS.unknown;
    ctx.fillStyle = c;
    if (strip) {
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x0, v.h - sh, Math.max(1, x1 - x0 - v.r), sh);
      ctx.globalAlpha = 1;
    } else {
      ctx.fillRect(Math.round(x0) - v.r, 0, 2 * v.r, v.h);
      if (labels && x1 - x0 > 40 * v.r) {
        ctx.globalAlpha = 0.9;
        const label = `${p.kind.toUpperCase()} · ${p.bars}`;
        const tw = ctx.measureText(label).width + 6 * v.r;
        ctx.fillRect(Math.round(x0), v.h - 13 * v.r, tw, 13 * v.r);
        ctx.fillStyle = '#0b0d10';
        ctx.fillText(label, Math.round(x0) + 3 * v.r, v.h - 11.5 * v.r);
        ctx.globalAlpha = 1;
      }
    }
  }
}

export function drawLoop(ctx: Ctx, v: View, loop: LoopState): void {
  if (loop.inSec == null) return;
  const x0 = v.x(loop.inSec);
  const x1 = loop.outSec != null ? v.x(loop.outSec) : x0;
  const col = loop.roll ? '74,200,255' : '255,176,32';
  if (loop.outSec != null) {
    ctx.fillStyle = `rgba(${col},${loop.active ? 0.22 : 0.08})`;
    ctx.fillRect(x0, 0, x1 - x0, v.h);
  }
  ctx.fillStyle = `rgba(${col},${loop.active ? 0.95 : 0.45})`;
  ctx.fillRect(Math.round(x0) - v.r, 0, 2 * v.r, v.h);
  if (loop.outSec != null) ctx.fillRect(Math.round(x1) - v.r, 0, 2 * v.r, v.h);
}

export function drawCues(ctx: Ctx, v: View, cues: CuePoint[], mainCue: number | null, compact: boolean): void {
  const r = v.r;
  const fs = Math.round((compact ? 8 : 10) * r);
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  // saved loops first (behind)
  for (const c of cues) {
    if (c.kind !== 'loop' || c.endSec == null) continue;
    if (c.endSec < v.t0 || c.sec > v.t1) continue;
    const x0 = v.x(c.sec);
    const x1 = v.x(c.endSec);
    ctx.fillStyle = c.color;
    ctx.globalAlpha = 0.35;
    ctx.fillRect(x0, v.h - 4 * r, x1 - x0, 4 * r);
    ctx.globalAlpha = 1;
    ctx.fillRect(Math.round(x0) - 0.5 * r, v.h - 10 * r, r, 10 * r);
    ctx.fillRect(Math.round(x1) - 0.5 * r, v.h - 10 * r, r, 10 * r);
  }
  for (const c of cues) {
    if (c.sec < v.t0 - 1 || c.sec > v.t1 + 1) continue;
    const x = Math.round(v.x(c.sec));
    if (c.kind === 'memory') {
      ctx.fillStyle = c.color || '#ff3d3d';
      tri(ctx, x, v.h, 5 * r, true);
      continue;
    }
    if (c.kind === 'hot' || (c.kind === 'loop' && c.slot != null)) {
      ctx.fillStyle = c.color;
      ctx.fillRect(x - 0.5 * r, 0, r * (compact ? 1 : 1.5), v.h);
      const letter = c.slot != null ? HOTCUE_LETTERS[c.slot] ?? '?' : '•';
      const label = !compact && c.label ? `${letter} ${c.label}` : letter;
      const tw = Math.ceil(ctx.measureText(label).width) + 6 * r;
      const fh = fs + 4 * r;
      ctx.fillRect(x, 0, tw, fh);
      ctx.fillStyle = luminance(c.color) > 0.55 ? '#0b0d10' : '#ffffff';
      ctx.fillText(label, x + 3 * r, fh / 2 + 0.5 * r);
    }
  }
  if (mainCue != null && mainCue >= v.t0 - 1 && mainCue <= v.t1 + 1) {
    ctx.fillStyle = '#ff9d1c';
    tri(ctx, Math.round(v.x(mainCue)), 0, 5 * r, false);
  }
}

function tri(ctx: Ctx, x: number, y: number, s: number, up: boolean): void {
  ctx.beginPath();
  if (up) { ctx.moveTo(x, y - s * 1.4); ctx.lineTo(x - s, y); ctx.lineTo(x + s, y); }
  else { ctx.moveTo(x, y + s * 1.4); ctx.lineTo(x - s, y); ctx.lineTo(x + s, y); }
  ctx.closePath();
  ctx.fill();
}

export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0.5;
  const v = parseInt(m[1], 16);
  return (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255;
}

export function drawPlayhead(ctx: Ctx, x: number, h: number, r: number, colour = '#ff2d2d'): void {
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(Math.round(x) - 2 * r, 0, 4 * r, h);
  ctx.fillStyle = colour;
  ctx.fillRect(Math.round(x) - r, 0, 2 * r, h);
}

export function drawGhost(ctx: Ctx, x: number, h: number, r: number): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 1.5 * r;
  ctx.setLineDash([4 * r, 3 * r]);
  ctx.beginPath();
  ctx.moveTo(Math.round(x) + 0.5, 0);
  ctx.lineTo(Math.round(x) + 0.5, h);
  ctx.stroke();
  ctx.restore();
}
