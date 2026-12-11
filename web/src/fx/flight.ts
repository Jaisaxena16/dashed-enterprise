// Pure helpers for the 2D effect layer (FxLayer.tsx): flight paths, timing, pool caps and the
// live-region gate. No DOM and no React, so every function here is unit-tested (tests/fx-flight.test.ts).
// Functions that run once per frame take an `out` object and write into it, so the animation loop
// never allocates.

export interface Pt {
  x: number;
  y: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

// ------------------------------------------------------------------ limits

/** At most this many relay orbs and blooms are alive at once; extra effects are dropped, never queued. */
export const MAX_ORBS = 6;
export const MAX_BLOOMS = 8;

export const MIN_FLIGHT_MS = 650;
export const MAX_FLIGHT_MS = 900;
/** An orb that would travel less than this many pixels does not fly: it blooms at the target instead. */
export const MIN_FLIGHT_PX = 24;
export const BLOOM_MS = 600;
/** The live region speaks at most once per this many milliseconds. */
export const LIVE_GAP_MS = 1500;
/** Number of ghost dots behind an orb. */
export const TRAIL_DOTS = 8;
export const SPARK_COUNT = 8;
/** The effect canvas never renders above this device pixel ratio or this many backing pixels (orbs and blooms are soft shapes). */
export const FX_MAX_DPR = 1.5;
export const FX_MAX_PIXELS = 4_000_000;
/** Waiting live-region messages kept at most; the least important and oldest go first. */
export const ANNOUNCE_QUEUE_MAX = 4;

// ------------------------------------------------------------------ pool caps

/** True when another effect fits under the cap. */
export function admit(active: number, cap: number): boolean {
  return active < cap;
}

/** Index of the first free slot in a fixed pool, or -1 when the pool is full (the effect is dropped). */
export function firstFree(pool: ArrayLike<{ active: boolean }>): number {
  for (let i = 0; i < pool.length; i++) if (!pool[i].active) return i;
  return -1;
}

// ------------------------------------------------------------------ timing and easing

/** Cubic ease-in-out on 0..1; input outside the range is clamped. */
export function easeInOut(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Cubic ease-out on 0..1, used by blooms. */
export function easeOut(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : Number.isFinite(n) ? n : 0;
}

export function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

export function distance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

/** Flight time: 650 ms for short hops, rising linearly to 900 ms for a cross-screen flight (700 px or more). */
export function flightDuration(distancePx: number): number {
  const k = clamp01((distancePx - 100) / 700);
  return Math.round(MIN_FLIGHT_MS + k * (MAX_FLIGHT_MS - MIN_FLIGHT_MS));
}

// ------------------------------------------------------------------ the curve

/**
 * Control point of the quadratic curve from a to b. The curve bulges perpendicular to the straight
 * line by 28 percent of the distance (at most 140 px). side 1 bulges upward on screen, -1 downward.
 * Writes into `out` and returns it.
 */
export function controlPoint(ax: number, ay: number, bx: number, by: number, side: 1 | -1, out: Pt): Pt {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  if (len < 1e-6) {
    out.x = mx;
    out.y = my;
    return out;
  }
  // unit normal, flipped so that side 1 points up (negative y)
  let nx = dy / len;
  let ny = -dx / len;
  if (ny > 0 || (ny === 0 && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  const bulge = Math.min(len * 0.28, 140) * side;
  out.x = mx + nx * bulge;
  out.y = my + ny * bulge;
  return out;
}

/** Point at t (0..1) on the quadratic curve a, c, b. Writes into `out` and returns it. */
export function curvePoint(ax: number, ay: number, cx: number, cy: number, bx: number, by: number, t: number, out: Pt): Pt {
  const u = 1 - t;
  const a = u * u;
  const b = 2 * u * t;
  const c = t * t;
  out.x = a * ax + b * cx + c * bx;
  out.y = a * ay + b * cy + c * by;
  return out;
}

/** Ghost-dot opacity for trail index k (1 is closest to the orb), fading to nothing. */
export function trailAlpha(k: number): number {
  return Math.max(0, (1 - k / (TRAIL_DOTS + 1)) * 0.5);
}

/** How far behind the orb (in curve progress) ghost dot k sits. */
export function trailLag(k: number): number {
  return k * 0.045;
}

// ------------------------------------------------------------------ blooms

/** Where a bloom is drawn on an element: its centre, or the left end of a wide row (where its status mark sits). */
export function bloomPoint(r: Box, out: Pt): Pt {
  if (r.width > r.height * 2.5) {
    out.x = r.left + Math.min(r.height * 0.75, 44);
    out.y = r.top + r.height / 2;
  } else {
    out.x = r.left + r.width / 2;
    out.y = r.top + r.height / 2;
  }
  return out;
}

/** Ring radius for an element: scales with its smaller side, kept between 26 and 72 px. */
export function bloomRadius(r: Box): number {
  return clamp(Math.min(r.width, r.height) * 0.9, 26, 72);
}

/** Angle of spark line i of n, offset half a step so a spark never points straight up. */
export function sparkAngle(i: number, n: number = SPARK_COUNT): number {
  return ((i + 0.5) / n) * Math.PI * 2;
}

// ------------------------------------------------------------------ colour

const HEX = /^#([0-9a-f]{6})$/i;

/** Parse #rrggbb into [r, g, b]; null for anything else. */
export function hexToRgb(hex: string): [number, number, number] | null {
  const m = HEX.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** A usable #rrggbb colour: the input when valid, otherwise the fallback. */
export function safeColor(input: string | undefined | null, fallback: string): string {
  return typeof input === 'string' && HEX.test(input.trim()) ? input.trim() : fallback;
}

// ------------------------------------------------------------------ effect canvas size

/**
 * Backing-store size for the effect canvas: css size times a scale of at most FX_MAX_DPR, reduced so the pixel
 * count stays under FX_MAX_PIXELS. Never zero and always finite, so a broken window size cannot break the canvas.
 */
export function fxBackingSize(cssW: number, cssH: number, dpr: number): { pw: number; ph: number } {
  const w = Number.isFinite(cssW) ? Math.max(1, cssW) : 1;
  const h = Number.isFinite(cssH) ? Math.max(1, cssH) : 1;
  const d = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, FX_MAX_DPR) : 1;
  const scale = Math.min(d, Math.sqrt(FX_MAX_PIXELS / (w * h)));
  return { pw: Math.max(1, Math.round(w * scale)), ph: Math.max(1, Math.round(h * scale)) };
}

// ------------------------------------------------------------------ relay source marks

export interface SourceEvent {
  runId: string;
  agentId: string;
  taskId?: string;
  origin?: string;
}

/** The mark keys one started run may take, in the order they are tried. */
export function sourceKeys(ev: SourceEvent, preview: boolean): string[] {
  const keys = ['run:' + ev.runId, 'agent:' + ev.agentId];
  if (ev.taskId) keys.push('task:' + ev.taskId);
  if (preview) keys.push('preview:card');
  // The server starts chain runs with origin 'chain'; both come from the command bar.
  if (ev.origin === 'command' || ev.origin === 'chain') keys.push('cmd');
  return keys;
}

/**
 * Takes the first fresh mark for a started run. Every key is taken (and so removed, because taking is
 * destructive), so the sibling marks of the same request cannot be attached to a different run later.
 */
export function pickSource<R>(ev: SourceEvent, preview: boolean, take: (key: string) => R | null, clear: (key: string) => void): R | null {
  const keys = sourceKeys(ev, preview);
  let found: R | null = null;
  for (const k of keys) {
    const r = take(k);
    if (r && !found) found = r;
  }
  // A source whose take() does not remove the mark still gets the siblings dropped.
  if (found !== null) for (const k of keys) clear(k);
  return found;
}

// ------------------------------------------------------------------ live region

/** Milliseconds to wait before the live region may speak again (0 means now). */
export function liveDelay(lastAt: number, now: number, gap: number = LIVE_GAP_MS): number {
  if (!Number.isFinite(lastAt)) return 0;
  return Math.max(0, lastAt + gap - now);
}

export type AnnounceKind = 'started' | 'finished' | 'needs' | 'failed' | 'stopped' | 'allowed' | 'denied' | 'cleared';

/** The sentence for the live region, e.g. "Reviewer finished." Preview envelopes get "Preview: " in front. */
export function announcement(kind: AnnounceKind, agentName: string | undefined, preview: boolean): string {
  const who = agentName && agentName.trim() ? agentName.trim() : 'An agent';
  let text: string;
  switch (kind) {
    case 'started':
      text = `${who} started.`;
      break;
    case 'finished':
      text = `${who} finished.`;
      break;
    case 'needs':
      text = `${who} needs you.`;
      break;
    case 'failed':
      text = `${who} stopped with an error.`;
      break;
    case 'stopped':
      text = `${who} was stopped.`;
      break;
    case 'allowed':
      text = agentName && agentName.trim() ? `Allowed: ${who}.` : 'Allowed.';
      break;
    case 'denied':
      text = agentName && agentName.trim() ? `Denied: ${who}.` : 'Denied.';
      break;
    case 'cleared':
      text = 'Nothing needs you now.';
      break;
  }
  return preview ? `Preview: ${text}` : text;
}

// ------------------------------------------------------------------ live region queue

export interface Announce {
  kind: AnnounceKind;
  text: string;
}

/** How much a message matters when the queue is full: decisions the owner must act on or has made come first. */
const ANNOUNCE_RANK: Record<AnnounceKind, number> = {
  needs: 3,
  failed: 3,
  allowed: 2,
  denied: 2,
  cleared: 2,
  stopped: 1,
  finished: 1,
  started: 0,
};

/** Kinds where only the latest waiting message matters ("Reviewer started" then "Tester started" says one thing). */
const LATEST_WINS = new Set<AnnounceKind>(['started', 'finished', 'stopped']);

export function announceRank(kind: AnnounceKind): number {
  return ANNOUNCE_RANK[kind];
}

/**
 * Adds a message to the waiting queue (returns a new array). A repeat of a waiting message is dropped, the latest
 * of a low-importance kind replaces the earlier one, and "needs you", "failed" and decisions are never replaced by
 * "started" or "finished". Over the cap, the least important and oldest message goes first.
 */
export function queueAnnouncement(queue: readonly Announce[], item: Announce, max: number = ANNOUNCE_QUEUE_MAX): Announce[] {
  let next = queue.filter((q) => q.text !== item.text && !(LATEST_WINS.has(item.kind) && q.kind === item.kind));
  next = [...next, item];
  while (next.length > Math.max(1, max)) {
    let drop = 0;
    for (let i = 1; i < next.length; i++) if (ANNOUNCE_RANK[next[i].kind] < ANNOUNCE_RANK[next[drop].kind]) drop = i;
    next.splice(drop, 1);
  }
  return next;
}

/** The waiting messages as one utterance, most important first, otherwise in the order they arrived. */
export function flushAnnouncements(queue: readonly Announce[]): string {
  return queue
    .map((q, i) => ({ q, i }))
    .sort((a, b) => ANNOUNCE_RANK[b.q.kind] - ANNOUNCE_RANK[a.q.kind] || a.i - b.i)
    .map((x) => x.q.text)
    .join(' ');
}
