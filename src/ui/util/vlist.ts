/** Pure virtual-list windowing (unit-tested). Renders only visible rows. */
export interface ListWindow {
  /** first row index to render (inclusive) */
  start: number;
  /** last row index to render (exclusive) */
  end: number;
  /** translateY for the first rendered row */
  offset: number;
  /** total scroll height */
  height: number;
}

export function computeWindow(scrollTop: number, viewportH: number, rowH: number, total: number, overscan = 6): ListWindow {
  const height = Math.max(0, total * rowH);
  if (total <= 0 || rowH <= 0 || viewportH <= 0) return { start: 0, end: 0, offset: 0, height };
  const maxScroll = Math.max(0, height - viewportH);
  const top = Math.min(Math.max(0, scrollTop), maxScroll);
  const first = Math.floor(top / rowH);
  const visible = Math.ceil(viewportH / rowH) + 1;
  const start = Math.max(0, first - overscan);
  const end = Math.min(total, first + visible + overscan);
  return { start, end, offset: start * rowH, height };
}

/** scrollTop that makes row `index` visible (minimal movement); returns current if already visible. */
export function scrollToRow(index: number, scrollTop: number, viewportH: number, rowH: number): number {
  const top = index * rowH;
  const bottom = top + rowH;
  if (top < scrollTop) return top;
  if (bottom > scrollTop + viewportH) return Math.max(0, bottom - viewportH);
  return scrollTop;
}

/** Page numbers (of size `pageSize`) needed to cover rows [start, end). */
export function pagesFor(start: number, end: number, pageSize: number): number[] {
  if (end <= start) return [];
  const out: number[] = [];
  for (let p = Math.floor(start / pageSize); p <= Math.floor((end - 1) / pageSize); p++) out.push(p);
  return out;
}

/** Column width clamp used by resizable headers. */
export function resizeColumn(startWidth: number, dx: number, min = 32, max = 900): number {
  return Math.round(Math.min(max, Math.max(min, startWidth + dx)));
}

/** Range selection with shift-click semantics. */
export function selectRange(anchor: number, index: number): [number, number] {
  return anchor <= index ? [anchor, index] : [index, anchor];
}
