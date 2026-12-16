/** Waveform raster rendering into (offscreen) canvases + tile cache. */
import type { WaveformData } from '../../core/types';
import { aggregate, rgbColour, hexToRgb, rgbCss, type Column, type WaveStyle } from './wavemath';

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

const BAND_LOW = '#2a6bff';
const BAND_MID = '#f2a33a';
const BAND_HIGH = '#f4f1e6';

/**
 * Draw columns [0, w) device px where column x covers
 * [startSec + x*secPerPx, startSec + (x+1)*secPerPx).
 * `halfOnly` draws an upward-only (bottom anchored) waveform.
 */
export function drawWave(ctx: Ctx2D, wf: WaveformData, style: WaveStyle, startSec: number, secPerPx: number, w: number, h: number, monoColour: string, halfOnly = false): void {
  const col: Column = { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
  const mid = halfOnly ? h : h / 2;
  const amp = (halfOnly ? h : h / 2) * 0.96;
  const [mr, mg, mb] = hexToRgb(monoColour);
  const monoOuter = rgbCss(mr * 0.55, mg * 0.55, mb * 0.55);
  const monoInner = rgbCss(Math.min(255, mr * 0.9 + 30), Math.min(255, mg * 0.9 + 30), Math.min(255, mb * 0.9 + 30));
  const bar = (x: number, v: number) => {
    const hh = Math.max(0.5, (v / 255) * amp);
    if (halfOnly) ctx.fillRect(x, mid - hh, 1, hh);
    else ctx.fillRect(x, mid - hh, 1, hh * 2);
  };
  for (let x = 0; x < w; x++) {
    const t0 = startSec + x * secPerPx;
    aggregate(wf, t0, t0 + secPerPx, col);
    if (col.peak <= 0) continue;
    if (style === 'rgb') {
      const [r, g, b] = rgbColour(col.low, col.mid, col.high);
      ctx.fillStyle = rgbCss(r * 0.62, g * 0.62, b * 0.62);
      bar(x, col.peak);
      ctx.fillStyle = rgbCss(r, g, b);
      bar(x, Math.max(col.rms, col.peak * 0.55));
    } else if (style === '3band') {
      ctx.fillStyle = BAND_LOW;
      bar(x, Math.max(col.low, col.peak * 0.35));
      ctx.fillStyle = BAND_MID;
      bar(x, col.mid * 0.85);
      ctx.fillStyle = BAND_HIGH;
      bar(x, col.high * 0.6);
    } else {
      ctx.fillStyle = monoOuter;
      bar(x, col.peak);
      ctx.fillStyle = monoInner;
      bar(x, col.rms);
    }
  }
}

/**
 * Cache of pre-rendered strips ("tiles") for the scrolling view at one zoom
 * level. Tile i covers [i*tileSec, (i+1)*tileSec). LRU-evicted.
 */
export class TileCache {
  private tiles = new Map<number, AnyCanvas>();
  private key = '';
  constructor(private max = 48) {}
  /** Clear when the render key (waveform identity / zoom / size / style) changes. */
  sync(key: string): void {
    if (key !== this.key) { this.key = key; this.tiles.clear(); }
  }
  get(i: number): AnyCanvas | undefined {
    const t = this.tiles.get(i);
    if (t) { this.tiles.delete(i); this.tiles.set(i, t); } // LRU touch
    return t;
  }
  set(i: number, c: AnyCanvas): void {
    this.tiles.set(i, c);
    while (this.tiles.size > this.max) {
      const first = this.tiles.keys().next().value as number;
      this.tiles.delete(first);
    }
  }
  has(i: number): boolean { return this.tiles.has(i); }
  get size(): number { return this.tiles.size; }
}

/** Identity tag for waveform objects (so caches invalidate when analysis replaces data). */
const ids = new WeakMap<object, number>();
let nextId = 1;
export function objId(o: object | null | undefined): number {
  if (!o) return 0;
  let v = ids.get(o);
  if (!v) { v = nextId++; ids.set(o, v); }
  return v;
}
