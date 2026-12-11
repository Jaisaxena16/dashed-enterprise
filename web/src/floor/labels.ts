// Screen-space placement of the floor's pills (name plates, name labels, step bubbles). The pills are
// page elements over the canvas; each frame the scene projects their anchors and this stacker moves any
// pill that would overlap one already placed, so no two pills ever overlap. Pure (no DOM, no three.js),
// unit-tested in tests/floor-studio.test.ts. Allocates only when the number of pills grows.

/** Pill text size for a canvas this wide: 12.5 px up to 1600 px, growing with the width, at most 17 px. */
export function labelFontPx(canvasWidth: number): number {
  const w = canvasWidth > 0 ? canvasWidth : 1600;
  const px = 12.5 * Math.sqrt(w / 1600);
  return Math.round(Math.min(17, Math.max(12.5, px)) * 2) / 2;
}

export interface Pill {
  /** Anchor in canvas CSS pixels: horizontal centre, and the edge the pill grows from. */
  x: number;
  y: number;
  /** Measured size in CSS pixels. */
  w: number;
  h: number;
  /** -1: the pill sits above its anchor and moves up when crowded; 1: below, moving down. */
  dir: -1 | 1;
  /** Lower places first and keeps its spot. */
  priority: number;
  /** The scene wants it shown (in front of the camera, state calls for it). */
  want: boolean;
  /** Results: top-left corner and whether it is shown. */
  left: number;
  top: number;
  shown: boolean;
}

export function makePill(): Pill {
  return { x: 0, y: 0, w: 0, h: 0, dir: -1, priority: 0, want: false, left: 0, top: 0, shown: false };
}

/** Space kept between two pills, in CSS pixels. */
export const PILL_GAP = 4;
/** How far a pill may be pushed from its anchor before it is hidden instead. */
const MAX_SHIFT = 96;
const MAX_TRIES = 8;

export class PillStacker {
  private order = new Int32Array(16);
  private placed = new Int32Array(16);

  /**
   * Place pills[0..count) inside a canvas of width x height. A pill that cannot be placed within
   * MAX_SHIFT of its anchor without overlapping, or whose anchor is off the canvas, is hidden.
   */
  place(pills: readonly Pill[], count: number, width: number, height: number, gap: number = PILL_GAP): void {
    if (this.order.length < count) {
      this.order = new Int32Array(count * 2);
      this.placed = new Int32Array(count * 2);
    }
    const order = this.order;
    // Stable insertion sort by priority (count is small).
    for (let i = 0; i < count; i++) {
      let j = i - 1;
      while (j >= 0 && pills[order[j]].priority > pills[i].priority) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = i;
    }
    let n = 0;
    for (let k = 0; k < count; k++) {
      const p = pills[order[k]];
      p.shown = false;
      if (!p.want || p.w <= 0 || p.h <= 0) continue;
      if (p.x < -p.w / 2 || p.x > width + p.w / 2 || p.y < -p.h || p.y > height + p.h) continue;
      const left = p.x - p.w / 2;
      const start = p.dir < 0 ? p.y - p.h : p.y;
      let top = start;
      let ok = false;
      for (let tries = 0; tries < MAX_TRIES; tries++) {
        let hit = -1;
        for (let m = 0; m < n; m++) {
          const q = pills[this.placed[m]];
          if (left < q.left + q.w + gap && left + p.w + gap > q.left && top < q.top + q.h + gap && top + p.h + gap > q.top) {
            hit = this.placed[m];
            break;
          }
        }
        if (hit < 0) {
          ok = true;
          break;
        }
        const q = pills[hit];
        top = p.dir < 0 ? q.top - gap - p.h : q.top + q.h + gap;
        if (Math.abs(top - start) > MAX_SHIFT) break;
      }
      if (!ok) continue;
      p.left = left;
      p.top = top;
      p.shown = true;
      this.placed[n++] = order[k];
    }
  }
}

/** True when two placed pills overlap (for tests and checks). */
export function pillsOverlap(a: Pill, b: Pill): boolean {
  return a.left < b.left + b.w && a.left + a.w > b.left && a.top < b.top + b.h && a.top + a.h > b.top;
}

// ---------------------------------------------------------------- the pill list

export type PillKind = 'plate' | 'name' | 'bubble';

export interface PillItem {
  key: string;
  agentId: string;
  kind: PillKind;
  /** Plate and name: the agent's name. Bubble: the step or the reason it needs you. */
  text: string;
  /** Open sessions (plate and name show the count from 2 up). */
  count: number;
  /** One of the sessions needs you (the count turns red); for a bubble, the needs-you style. */
  needs: boolean;
}

/** The list of pills the scene wants, as a tiny external store (React reads it with useSyncExternalStore). */
export class PillStore {
  private items: readonly PillItem[] = [];
  private readonly subs = new Set<() => void>();

  get(): readonly PillItem[] {
    return this.items;
  }

  set(items: readonly PillItem[]): void {
    if (samePills(this.items, items)) return;
    this.items = items;
    for (const fn of this.subs) fn();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };
}

function samePills(a: readonly PillItem[], b: readonly PillItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i];
    const q = b[i];
    if (p.key !== q.key || p.text !== q.text || p.count !== q.count || p.needs !== q.needs) return false;
  }
  return true;
}

/** One rendered pill element with its measured size and the last transform written to it. */
export interface PillEl {
  el: HTMLElement;
  w: number;
  h: number;
  shown: boolean;
  transform: string;
}
