// Windowing for long lists (PERF-01): only the rows near the viewport are drawn, and spacers stand in for the rest so the
// scroll bar and the scroll position stay true. The maths here is pure (no DOM), so the tests run it as it is.

export interface WindowInput {
  count: number;
  /** The height of row i: its measured height when it has been drawn, an estimate before that. */
  heightOf: (i: number) => number;
  /** The space between rows (the flex gap of a column, 0 for table rows). */
  gap: number;
  scrollTop: number;
  viewport: number;
  /** How far above and below the viewport rows are still drawn, in px. */
  overscan: number;
  /** Rows that must stay drawn wherever they are (the focused row, the row being dragged, a row about to get focus). */
  pinned?: readonly number[];
}

export interface WindowSegment {
  start: number;
  /** Exclusive. */
  end: number;
  /** The spacer drawn before this run of rows, 0 when the rows follow on directly. */
  pad: number;
}

export interface WindowResult {
  segments: WindowSegment[];
  /** The spacer drawn after the last run. */
  tail: number;
  /** The distance from the top of the content to the top of each row (offsets[count] is the end, past the last gap). */
  offsets: number[];
  total: number;
  /** How many rows are drawn. */
  drawn: number;
}

export function computeWindow(input: WindowInput): WindowResult {
  const { count, heightOf, gap, scrollTop, viewport, overscan } = input;
  const offsets = new Array<number>(count + 1);
  let y = 0;
  for (let i = 0; i < count; i++) {
    offsets[i] = y;
    y += Math.max(0, heightOf(i)) + gap;
  }
  offsets[count] = y;
  const total = Math.max(0, y - gap);
  if (!count) return { segments: [], tail: 0, offsets, total: 0, drawn: 0 };

  const top = Math.max(0, scrollTop - overscan);
  const bottom = scrollTop + viewport + overscan;
  // First row whose bottom edge is below the top of the window (binary search on the row tops).
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] - gap > top) hi = mid;
    else lo = mid + 1;
  }
  const start = lo;
  let end = start;
  while (end < count && offsets[end] < bottom) end++;
  if (end === start) end = Math.min(count, start + 1);

  // Pinned rows outside the run become runs of their own.
  const runs: { start: number; end: number }[] = [{ start, end }];
  for (const p of input.pinned ?? []) {
    if (!Number.isInteger(p) || p < 0 || p >= count) continue;
    if (p >= start && p < end) continue;
    runs.push({ start: p, end: p + 1 });
  }
  runs.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }

  const segments: WindowSegment[] = [];
  let prevEnd = 0;
  let drawn = 0;
  for (const r of merged) {
    // A spacer is followed by a gap, so it is one gap shorter than the distance it stands for.
    segments.push({ start: r.start, end: r.end, pad: r.start === prevEnd ? 0 : Math.max(0, offsets[r.start] - offsets[prevEnd] - gap) });
    drawn += r.end - r.start;
    prevEnd = r.end;
  }
  const tail = prevEnd >= count ? 0 : Math.max(0, offsets[count] - offsets[prevEnd] - gap);
  return { segments, tail, offsets, total, drawn };
}

/** The scrollTop that brings row i fully into view with a little room, or the current one when it already is. */
export function scrollTopFor(offsets: readonly number[], gap: number, i: number, scrollTop: number, viewport: number, room = 8): number {
  const top = offsets[i];
  const bottom = offsets[i + 1] - gap;
  if (top - room < scrollTop) return Math.max(0, top - room);
  if (bottom + room > scrollTop + viewport) return Math.max(0, bottom + room - viewport);
  return scrollTop;
}
