// The windowed list hook (PERF-01). It draws only the rows near the viewport of one scroll area, measures the rows it has
// drawn, and keeps the one that has focus, the one being dragged and the one a caller asked to reveal. Keyboard stays whole:
// J and K, the arrow keys and "reveal this task" all work on rows that are not drawn yet, by scrolling to them first.
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { computeWindow, scrollTopFor, type WindowResult } from './windowing.ts';

/** The row being dragged stays drawn wherever the list is scrolled to, so its dragend always arrives. */
let dragKey: string | null = null;
const dragListeners = new Set<() => void>();
export function setDragPin(key: string | null): void {
  if (dragKey === key) return;
  dragKey = key;
  for (const l of dragListeners) l();
}
const subscribeDrag = (l: () => void) => {
  dragListeners.add(l);
  return () => dragListeners.delete(l);
};
const readDrag = () => dragKey;
// A card dropped into another column is re-parented, so the node that started the drag is gone and its own dragend never
// arrives. The drop and the end of any drag, seen at the window, let the pin go whatever happened to the source.
if (typeof window !== 'undefined') {
  const release = () => setDragPin(null);
  window.addEventListener('dragend', release, true);
  window.addEventListener('drop', release, true);
}

interface Registered {
  el: HTMLElement;
  /** Indexes of the keys that are rows a person can focus (a table's group headings are not). */
  rows: () => number[];
  indexOfFocused: () => number;
  focusIndex: (i: number) => void;
  reveal: (key: string) => boolean;
}
const lists = new Set<Registered>();

/** Scrolls whichever list holds this key so its row is drawn. Used when a dialog closes and focus must return to a card. */
export function revealRow(key: string): boolean {
  for (const l of lists) if (l.reveal(key)) return true;
  return false;
}

const inDocumentOrder = (a: Registered, b: Registered) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

/**
 * J and K across windowed lists: the next row in the list that has focus, and past its end the first or last row of the next
 * list (the next board column). Returns false when focus is not in a windowed list, so the plain row handling takes over.
 */
export function windowedStep(step: 1 | -1): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  const ordered = [...lists].filter((l) => l.el.isConnected && !l.el.closest('[inert]')).sort(inDocumentOrder);
  const at = ordered.findIndex((l) => l.el.contains(active));
  if (at < 0) return false;
  const here = ordered[at];
  const i = here.indexOfFocused();
  if (i < 0) return false;
  const rows = here.rows();
  const pos = rows.indexOf(i);
  const next = rows[pos + step];
  if (next !== undefined) {
    here.focusIndex(next);
    return true;
  }
  for (let j = at + step; j >= 0 && j < ordered.length; j += step) {
    const r = ordered[j].rows();
    if (!r.length) continue;
    ordered[j].focusIndex(step === 1 ? r[0] : r[r.length - 1]);
    return true;
  }
  return true; // the first or last row of the whole page: stay (the plain handler stops at the ends too)
}

export interface WindowOptions {
  /** One key per entry of the list, in order. */
  keys: readonly string[];
  /** The height to assume for a row that has not been drawn yet. */
  estimate: number;
  /** The space between rows, or "css" to read the row gap of the scroll area (a column). */
  gap: number | 'css';
  overscan?: number;
  /** False for entries that are not focusable rows, like a table's group headings. */
  isRow?: (key: string) => boolean;
}

export interface WindowApi extends WindowResult {
  /** Attach to the scroll area. */
  setScroll: (el: HTMLElement | null) => void;
  /** The scroll area, once attached. */
  el: HTMLElement | null;
  /** Reveal a row (scroll it into the drawn range) and report whether this list has it. */
  reveal: (key: string) => boolean;
  /** Arrow keys, Home and End on a focused row move through the list, including rows that are not drawn yet. */
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
  /** Whether anything is drawn from a stand-in (the list is windowed) rather than whole. */
  windowed: boolean;
}

const sameSegments = (a: WindowResult, b: WindowResult) =>
  a.tail === b.tail && a.segments.length === b.segments.length && a.segments.every((s, i) => s.start === b.segments[i].start && s.end === b.segments[i].end && s.pad === b.segments[i].pad);

export function useWindowedList(opts: WindowOptions): WindowApi {
  const { keys, estimate } = opts;
  const overscan = opts.overscan ?? 800;
  const [el, setEl] = useState<HTMLElement | null>(null);
  const heights = useRef(new Map<string, number>());
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [view, setView] = useState({ top: 0, height: 900 });
  const [focused, setFocused] = useState<string | null>(null);
  const [wanted, setWanted] = useState<string | null>(null);
  const dragging = useSyncExternalStore(subscribeDrag, readDrag, readDrag);
  const pendingFocus = useRef<string | null>(null);
  const lastFocus = useRef<{ key: string; index: number; node: HTMLElement } | null>(null);
  const gapRef = useRef(opts.gap === 'css' ? 12 : opts.gap);

  const indexOf = useMemo(() => new Map(keys.map((k, i) => [k, i] as const)), [keys]);
  const pinned = useMemo(() => {
    const out: number[] = [];
    for (const k of [focused, dragging, wanted]) {
      const i = k === null ? undefined : indexOf.get(k);
      if (i !== undefined) out.push(i);
    }
    return out;
  }, [focused, dragging, wanted, indexOf]);

  const gap = gapRef.current;
  // A row not drawn yet is assumed to be as tall as the average of the ones that were, so the scroll bar barely moves as rows are measured.
  let sum = 0;
  for (const v of heights.current.values()) sum += v;
  const assumed = heights.current.size >= 3 ? sum / heights.current.size : estimate;
  const result = computeWindow({
    count: keys.length,
    heightOf: (i) => heights.current.get(keys[i]) ?? assumed,
    gap,
    scrollTop: view.top,
    viewport: view.height,
    overscan,
    pinned,
  });
  const latest = useRef({ result, keys, indexOf, gap, view, assumed });
  latest.current = { result, keys, indexOf, gap, view, assumed };

  /** Where the top of the viewport is, in the list's own coordinates, read from the first drawn row. */
  const readView = useCallback((): { top: number; height: number } | null => {
    if (!el) return null;
    const l = latest.current;
    const first = el.querySelector<HTMLElement>('[data-win-key]');
    const idx = first ? l.indexOf.get(first.dataset.winKey ?? '') : undefined;
    const top = first && idx !== undefined ? l.result.offsets[idx] + (el.getBoundingClientRect().top - first.getBoundingClientRect().top) : el.scrollTop;
    return { top: Math.max(0, top), height: el.clientHeight || 900 };
  }, [el]);

  const refresh = useCallback(() => {
    const next = readView();
    if (!next) return;
    const l = latest.current;
    const probe = computeWindow({ count: l.keys.length, heightOf: (i) => heights.current.get(l.keys[i]) ?? l.assumed, gap: l.gap, scrollTop: next.top, viewport: next.height, overscan, pinned: [] });
    // Pins only ever add runs, so comparing without them is enough to know whether the drawn range has to move.
    const have = computeWindow({ count: l.keys.length, heightOf: (i) => heights.current.get(l.keys[i]) ?? l.assumed, gap: l.gap, scrollTop: l.view.top, viewport: l.view.height, overscan, pinned: [] });
    if (!sameSegments(probe, have) || next.height !== l.view.height) setView(next);
  }, [readView, overscan]);

  // The scroll area: scrolling, resizing, and the row gap.
  useEffect(() => {
    if (!el) return;
    if (opts.gap === 'css') {
      const g = parseFloat(getComputedStyle(el).rowGap);
      if (Number.isFinite(g)) gapRef.current = g;
    }
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        refresh();
      });
    };
    el.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    schedule();
    return () => {
      el.removeEventListener('scroll', schedule);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [el, refresh]);

  // Keep the row that has focus drawn.
  useEffect(() => {
    if (!el) return;
    const onIn = (e: FocusEvent) => {
      const k = (e.target as Element | null)?.closest?.('[data-win-key]')?.getAttribute('data-win-key') ?? null;
      setFocused((cur) => (cur === k ? cur : k));
      lastFocus.current = k === null ? null : { key: k, index: latest.current.indexOf.get(k) ?? 0, node: e.target as HTMLElement };
    };
    const onOut = (e: FocusEvent) => {
      if (!el.contains(e.relatedTarget as Node | null)) setFocused(null);
      // Focus that moved to another element forgets its place; one that went nowhere (the node was removed) keeps it for the
      // recovery below, which decides on the keys change itself, not in a microtask that could run before React unmounts.
      if (e.relatedTarget instanceof Element) lastFocus.current = null;
    };
    // A click on something outside the list ends the record too, so a later removal never pulls focus back in.
    const onPointer = (e: PointerEvent) => {
      if (!el.contains(e.target as Node | null)) lastFocus.current = null;
    };
    document.addEventListener('pointerdown', onPointer, true);
    el.addEventListener('focusin', onIn);
    el.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      el.removeEventListener('focusin', onIn);
      el.removeEventListener('focusout', onOut);
    };
  }, [el]);

  // Measure the rows that are drawn. A changed height moves every row below it, so the drawn range is worked out again.
  const observer = useRef<ResizeObserver | null>(null);
  const watched = useRef(new Set<Element>());
  useEffect(() => {
    const ro = new ResizeObserver((entries) => {
      let changed = false;
      for (const e of entries) {
        const t = e.target as HTMLElement;
        const key = t.dataset.winKey;
        if (!key) continue;
        const h = e.borderBoxSize?.[0]?.blockSize ?? t.getBoundingClientRect().height;
        if (!(h > 0)) continue;
        const was = heights.current.get(key);
        if (was === undefined || Math.abs(was - h) > 0.5) {
          heights.current.set(key, h);
          changed = true;
        }
      }
      if (changed) bump();
    });
    observer.current = ro;
    const seen = watched.current;
    return () => {
      ro.disconnect();
      seen.clear();
      observer.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const ro = observer.current;
    if (!el || !ro) return;
    const now = new Set<Element>(el.querySelectorAll('[data-win-key]'));
    for (const n of now) {
      if (!watched.current.has(n)) {
        ro.observe(n);
        watched.current.add(n);
      }
    }
    for (const n of [...watched.current]) {
      if (!now.has(n)) {
        ro.unobserve(n);
        watched.current.delete(n);
      }
    }
  });

  // Rows that left the list leave the measurements, so the map never outgrows the list.
  useEffect(() => {
    const live = new Set(keys);
    for (const k of [...heights.current.keys()]) if (!live.has(k)) heights.current.delete(k);
  }, [keys]);

  const focusRow = useCallback((key: string) => {
    const wrap = el?.querySelector<HTMLElement>(`[data-win-key="${CSS.escape(key)}"]`);
    const node = wrap?.matches('[data-kn-row]') ? wrap : wrap?.querySelector<HTMLElement>('[data-kn-row]');
    if (node) {
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: 'nearest' });
      return true;
    }
    return false;
  }, [el]);

  const reveal = useCallback(
    (key: string): boolean => {
      const l = latest.current;
      const i = l.indexOf.get(key);
      if (i === undefined || !el) return false;
      const rel = readView() ?? l.view;
      const want = scrollTopFor(l.result.offsets, l.gap, i, rel.top, rel.height);
      el.scrollTop = Math.max(0, el.scrollTop + (want - rel.top));
      setWanted(key);
      refresh();
      return true;
    },
    [el, readView, refresh],
  );

  // A row asked for by "reveal" stays drawn until focus has been given to it (or a moment passes), then is let go.
  useLayoutEffect(() => {
    if (pendingFocus.current && focusRow(pendingFocus.current)) {
      pendingFocus.current = null;
      setWanted(null);
    }
  });
  useEffect(() => {
    if (wanted === null) return;
    const t = window.setTimeout(() => {
      // Past the wait the row is let go, and a focus that was still pending for it is dropped (it may be gone, or come back later).
      if (pendingFocus.current === wanted) pendingFocus.current = null;
      setWanted((w) => (w === wanted ? null : w));
    }, 1500);
    return () => window.clearTimeout(t);
  }, [wanted]);

  const isRow = opts.isRow;
  const rowIndexes = useCallback(() => {
    const l = latest.current;
    const out: number[] = [];
    for (let i = 0; i < l.keys.length; i++) if (!isRow || isRow(l.keys[i])) out.push(i);
    return out;
  }, [isRow]);

  // The focused row was moved to another column, deleted or filtered out: focus goes to the next row that is still here (or the
  // one before it), and to the column's heading when nothing is left, instead of dropping to the page.
  const focusIndexRef = useRef<(i: number) => void>(() => undefined);
  useEffect(() => {
    const lost = lastFocus.current;
    if (!lost || !el) return;
    // Still in the list (or still on the page): nothing was lost, so the record is dropped. Gone from the page: recover.
    if (indexOf.has(lost.key) || lost.node.isConnected) {
      if (lost.node.isConnected && document.activeElement !== lost.node) lastFocus.current = null;
      return;
    }
    lastFocus.current = null;
    const a = document.activeElement;
    if (a && a !== document.body) return; // focus is somewhere real already (a dialog, another control)
    const rows = rowIndexes();
    const target = rows.find((i) => i >= lost.index) ?? rows[rows.length - 1];
    if (target !== undefined) {
      focusIndexRef.current(target);
      return;
    }
    const head = el.closest('section, .vw-panel')?.querySelector<HTMLElement>('header button, header [tabindex]');
    head?.focus({ preventScroll: true });
  }, [keys, indexOf, el, rowIndexes]);

  const focusIndex = useCallback(
    (i: number) => {
      const key = latest.current.keys[i];
      if (key === undefined) return;
      if (focusRow(key)) return;
      pendingFocus.current = key;
      reveal(key);
    },
    [focusRow, reveal],
  );

  focusIndexRef.current = focusIndex;

  // Register for J and K and for "reveal this task".
  useEffect(() => {
    if (!el) return;
    const entry: Registered = {
      el,
      rows: rowIndexes,
      indexOfFocused: () => {
        const k = (document.activeElement as Element | null)?.closest?.('[data-win-key]')?.getAttribute('data-win-key');
        return k ? (latest.current.indexOf.get(k) ?? -1) : -1;
      },
      focusIndex,
      reveal,
    };
    lists.add(entry);
    return () => {
      lists.delete(entry);
    };
  }, [el, rowIndexes, focusIndex, reveal]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const t = e.target as HTMLElement;
      // Only when the row itself has focus; inside one of its controls the arrow keys belong to that control.
      if (!t.hasAttribute('data-kn-row')) return;
      const rows = rowIndexes();
      const at = rows.indexOf(latest.current.indexOf.get(t.closest<HTMLElement>('[data-win-key]')?.dataset.winKey ?? '') ?? -1);
      if (at < 0) return;
      let to: number | undefined;
      if (e.key === 'ArrowDown') to = rows[at + 1];
      else if (e.key === 'ArrowUp') to = rows[at - 1];
      else if (e.key === 'Home') to = rows[0];
      else if (e.key === 'End') to = rows[rows.length - 1];
      else return;
      e.preventDefault();
      if (to !== undefined) focusIndex(to);
    },
    [rowIndexes, focusIndex],
  );

  return { ...result, setScroll: setEl, el, reveal, onKeyDown, windowed: result.drawn < keys.length };
}
