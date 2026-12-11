// Off-screen landings for the assignment flight.
// At 1600 x 980 the agent cards can sit below the fold. The page never scrolls on its own (the owner may be reading or
// typing), so when the target card's lamp is outside what the eye can see, the token lands on a small "New work below"
// marker pinned to the edge of the visible area over Mission control instead. The marker names the agents waiting
// below (or above); each card traces its border in the accent when it is scrolled into view, and a click on the marker
// brings the first one into view. Pure geometry lives here so it can be tested without a browser.

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type Edge = 'below' | 'above';

/** How far inside the visible area a lamp must be to count as seen (px). */
export const LAMP_MARGIN = 10;
/** The marker's distance from the edge of the visible area, and its height (px). */
export const MARKER_GAP = 12;
export const MARKER_H = 36;
/** The marker's lamp sits this far in from its left edge (px); the token lands on it. */
export const MARKER_DOT_X = 16;
/** The marker's widest likely size, used to keep it inside Mission control's columns (px). */
export const MARKER_W = 380;

export const intersect = (a: Rect, b: Rect): Rect => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

export const isEmpty = (r: Rect) => r.right - r.left < 1 || r.bottom - r.top < 1;

/** Where a lamp is against the visible area: inside it, or which edge it lies past. Left and right count as inside. */
export function edgeOf(lamp: { x: number; y: number }, area: Rect, margin = LAMP_MARGIN): Edge | undefined {
  if (lamp.y > area.bottom - margin) return 'below';
  if (lamp.y < area.top + margin) return 'above';
  return undefined;
}

/**
 * The marker's lamp: horizontally a little left of the middle of Mission control's part of the visible area (so a
 * marker about MARKER_W wide sits centred there), vertically MARKER_GAP inside the edge the work lies past.
 */
export function markerPoint(edge: Edge, area: Rect, wall: Rect): { x: number; y: number } {
  const span = intersect(area, { left: wall.left, right: wall.right, top: area.top, bottom: area.bottom });
  const l = isEmpty(span) ? area.left : span.left;
  const r = isEmpty(span) ? area.right : span.right;
  const mid = (l + r) / 2;
  const x = Math.max(l + MARKER_DOT_X + 4, Math.min(r - MARKER_W + MARKER_DOT_X, mid - MARKER_W / 2 + MARKER_DOT_X));
  const y = edge === 'below' ? area.bottom - MARKER_GAP - MARKER_H / 2 : area.top + MARKER_GAP + MARKER_H / 2;
  return { x: Math.round(x), y: Math.round(y) };
}

/** A card counts as scrolled into view when its lamp is inside the area and at least 40 percent of it shows. */
export function seenIn(card: Rect, lamp: { x: number; y: number }, area: Rect): boolean {
  if (edgeOf(lamp, area) !== undefined) return false;
  const v = intersect(card, area);
  if (isEmpty(v)) return false;
  const h = card.bottom - card.top;
  return h <= 0 || (v.bottom - v.top) / h >= 0.4;
}

/** The marker's words: "New work for Tester below", "New work for Tester and Builder below", "New work for 5 agents below". */
export function markerLabel(edge: Edge, names: string[]): string {
  if (!names.length) return `New work ${edge}`;
  if (names.length === 1) return `New work for ${names[0]} ${edge}`;
  if (names.length === 2) return `New work for ${names[0]} and ${names[1]} ${edge}`;
  return `New work for ${names.length} agents ${edge}`;
}

/**
 * The visible area for an element: the window, cut by every ancestor that clips (overflow other than visible), less
 * the sticky keycap line at the foot of the view when the element sits in that view.
 */
export function visibleArea(el: Element): Rect {
  let area: Rect = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
      const r = p.getBoundingClientRect();
      area = intersect(area, { left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }
    if (p.classList.contains('view')) {
      const hint = p.querySelector(':scope > .key-hint');
      if (hint) {
        const h = hint.getBoundingClientRect();
        if (h.height > 0 && h.top < area.bottom) area = { ...area, bottom: Math.max(area.top, h.top) };
      }
    }
  }
  return area;
}
