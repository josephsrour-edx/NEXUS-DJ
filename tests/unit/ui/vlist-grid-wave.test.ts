import { describe, expect, it } from 'vitest';
import { computeWindow, pagesFor, resizeColumn, scrollToRow, selectRange } from '../../../src/ui/util/vlist';
import { beatAt, beatsInRange, bpmAt, constantGrid, isDownbeat, phaseDiff, scaleBpm, secAtBeat, setBpmAt, setDownbeatAt, shiftGrid, tapTempo } from '../../../src/ui/util/gridmath';
import { aggregate, nearestZoom, rgbColour, stepZoom, tileRange, ZOOM_LEVELS } from '../../../src/ui/waveform/wavemath';
import type { BeatGrid, WaveformData } from '../../../src/core/types';

describe('virtual list windowing', () => {
  it('renders only the visible rows plus overscan for 50k rows', () => {
    const w = computeWindow(26 * 25000, 520, 26, 50000, 6);
    expect(w.start).toBe(25000 - 6);
    expect(w.end).toBe(25000 + 21 + 6);
    expect(w.end - w.start).toBeLessThan(40);
    expect(w.offset).toBe(w.start * 26);
    expect(w.height).toBe(50000 * 26);
  });
  it('clamps at the ends', () => {
    expect(computeWindow(-50, 520, 26, 100).start).toBe(0);
    const end = computeWindow(1e9, 520, 26, 100);
    expect(end.end).toBe(100);
    expect(end.start).toBeGreaterThan(70);
  });
  it('handles empty and degenerate input', () => {
    expect(computeWindow(0, 500, 26, 0)).toEqual({ start: 0, end: 0, offset: 0, height: 0 });
    expect(computeWindow(0, 0, 26, 10).end).toBe(0);
  });
  it('scrollToRow moves minimally', () => {
    expect(scrollToRow(5, 0, 260, 26)).toBe(0);
    expect(scrollToRow(20, 0, 260, 26)).toBe(21 * 26 - 260);
    expect(scrollToRow(2, 260, 260, 26)).toBe(52);
  });
  it('pages for a window', () => {
    expect(pagesFor(0, 10, 200)).toEqual([0]);
    expect(pagesFor(190, 410, 200)).toEqual([0, 1, 2]);
    expect(pagesFor(5, 5, 200)).toEqual([]);
  });
  it('column resize + range selection', () => {
    expect(resizeColumn(100, -500)).toBe(32);
    expect(resizeColumn(100, 30.4)).toBe(130);
    expect(selectRange(9, 3)).toEqual([3, 9]);
  });
});

describe('beat grid maths', () => {
  const g: BeatGrid = { anchors: [{ sec: 0.5, bpm: 120, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 0 };
  it('beat ↔ time', () => {
    expect(beatAt(g, 0.5)).toBe(0);
    expect(beatAt(g, 2.5)).toBe(4);
    expect(secAtBeat(g, 8)).toBe(4.5);
    expect(beatAt(g, 0)).toBe(-1); // extrapolated before the first anchor
  });
  it('enumerates beats with downbeats and 16-bar phrases', () => {
    const b = beatsInRange(g, 0.5, 2.6);
    expect(b.map((x) => x.beatIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(b.filter((x) => x.downbeat).map((x) => x.beatIndex)).toEqual([0, 4]);
    expect(b[0].phrase).toBe(true);
    expect(beatsInRange(g, 0, 40).filter((x) => x.phrase).map((x) => x.beatIndex)).toEqual([0, 64]);
    expect(beatsInRange(null, 0, 10)).toEqual([]);
  });
  it('variable tempo grids', () => {
    const v: BeatGrid = { anchors: [{ sec: 0, bpm: 120, beatIndex: 0 }, { sec: 4, bpm: 60, beatIndex: 8 }], beatsPerBar: 4, downbeatPhase: 0 };
    expect(beatAt(v, 6)).toBe(10);
    expect(secAtBeat(v, 10)).toBe(6);
    expect(bpmAt(v, 5)).toBe(60);
    expect(beatsInRange(v, 3, 6).map((x) => x.sec)).toEqual([3, 3.5, 4, 5, 6]);
  });
  it('editing operations', () => {
    expect(shiftGrid(g, 0.01).anchors[0].sec).toBeCloseTo(0.51);
    expect(g.anchors[0].sec).toBe(0.5); // immutable
    const d = setDownbeatAt(g, 1.0); // beat 1 becomes "1"
    expect(isDownbeat(d, 1)).toBe(true);
    expect(isDownbeat(d, 5)).toBe(true);
    expect(setBpmAt(g, 10, 124).anchors[0].bpm).toBe(124);
    expect(scaleBpm(g, 2).anchors[0].bpm).toBe(240);
    const v: BeatGrid = { anchors: [{ sec: 0, bpm: 120, beatIndex: 0 }, { sec: 4, bpm: 120, beatIndex: 8 }], beatsPerBar: 4, downbeatPhase: 0 };
    expect(scaleBpm(v, 0.5).anchors[1].beatIndex).toBe(4);
  });
  it('constant grid from a tapped beat keeps indices non-negative', () => {
    const c = constantGrid(120, 10.25);
    expect(c.anchors[0].sec).toBeCloseTo(0.25);
    expect(beatsInRange(c, 10, 10.5)[0].sec).toBeCloseTo(10.25);
  });
  it('tap tempo uses the median interval and resets after a gap', () => {
    expect(tapTempo([0])).toBeNull();
    expect(tapTempo([0, 500, 1000, 1500])).toBeCloseTo(120);
    expect(tapTempo([0, 500, 1010, 1500, 2000])).toBeCloseTo(120);
    expect(tapTempo([0, 400, 5000, 5469, 5938])).toBeCloseTo(60000 / 469, 1);
  });
  it('phase difference wraps', () => {
    expect(phaseDiff(0.1, 0.9)).toBeCloseTo(0.2);
    expect(phaseDiff(0.9, 0.1)).toBeCloseTo(-0.2);
    expect(phaseDiff(0.5, 0.5)).toBe(0);
  });
});

describe('waveform maths', () => {
  const wf: WaveformData = {
    pointsPerSecond: 10,
    peak: Uint8Array.from([0, 100, 200, 50, 0]), rms: Uint8Array.from([0, 50, 100, 25, 0]),
    low: Uint8Array.from([0, 200, 10, 0, 0]), mid: Uint8Array.from([0, 10, 200, 0, 0]), high: Uint8Array.from([0, 0, 0, 255, 0]),
  };
  const col = { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
  it('max-aggregates when zoomed out', () => {
    aggregate(wf, 0, 0.5, col);
    expect(col.peak).toBe(200);
    expect(col.low).toBe(200);
    expect(col.high).toBe(255);
  });
  it('interpolates when zoomed in', () => {
    aggregate(wf, 0.15, 0.16, col);
    expect(col.peak).toBeGreaterThan(100);
    expect(col.peak).toBeLessThan(200);
  });
  it('out of range is silent', () => {
    aggregate(wf, 10, 11, col);
    expect(col.peak).toBe(0);
    aggregate(wf, -2, -1, col);
    expect(col.peak).toBe(0);
  });
  it('RGB: dominant band is brightest', () => {
    const [r, g, b] = rgbColour(255, 0, 0);
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
    const [r2, g2, b2] = rgbColour(0, 0, 200);
    expect(b2).toBeGreaterThan(r2);
    expect(b2).toBeGreaterThan(g2);
    for (const v of rgbColour(0, 0, 0)) expect(v).toBeGreaterThanOrEqual(0);
  });
  it('zoom levels and tiles', () => {
    expect(nearestZoom(5)).toBe(4);
    expect(stepZoom(6, -1)).toBe(4);
    expect(stepZoom(ZOOM_LEVELS[ZOOM_LEVELS.length - 1], 1)).toBe(ZOOM_LEVELS[ZOOM_LEVELS.length - 1]);
    expect(tileRange(3.9, 10.1, 2)).toEqual([1, 5]);
  });
});
