// Pure helpers behind the trend, delta, undo, selection and shortcut features (no DOM, no React: tested on their own in
// tests/insight.test.ts). Everything here works from data Dashed really holds (runs with createdAt, costUsd and
// durationMs, requests, tasks, needs). Nothing is estimated or invented: where the data cannot answer, a helper returns
// null or a "sparse" state and the screen shows a calm empty line instead.
import { isDone } from '../../../shared/tasks.ts';
import { OPEN_RUN_STATUSES, type EmployeeRequest, type NeedItem, type Run, type Task } from '../../../shared/types.ts';

export const DAY_MS = 86_400_000;

/** The server sends the newest 150 runs (plus open sessions), so a longer history is not in the browser. */
export const RUN_WINDOW = 150;

// ---------------------------------------------------------------- days

/** Local midnight of the day that holds `ms`. */
export function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Local midnight `n` days after (or before, when negative) a local midnight. Safe across clock changes. */
export function addDays(start: number, n: number): number {
  const d = new Date(start);
  d.setDate(d.getDate() + n);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export interface Point {
  /** When it happened, in milliseconds. */
  t: number;
  costUsd?: number;
  /** How long it took, in milliseconds (finished runs only). */
  ms?: number;
}

export interface DayBucket {
  start: number;
  count: number;
  costUsd: number;
  ms: number;
  /** False for a day the browser has no complete history for (before the window). Never drawn as zero. */
  known: boolean;
}

export const runPoint = (r: Pick<Run, 'createdAt' | 'costUsd' | 'durationMs' | 'endedAt'>): Point => ({
  t: Date.parse(r.createdAt),
  costUsd: typeof r.costUsd === 'number' && Number.isFinite(r.costUsd) ? r.costUsd : undefined,
  ms: r.endedAt && typeof r.durationMs === 'number' ? r.durationMs : undefined,
});

/**
 * The first moment the browser's list is complete from. A list shorter than its cap holds everything there is, so
 * nothing is missing. A list at its cap may have dropped older items, so the day of its oldest item is not complete.
 */
export function coverageFloor(times: readonly number[], cap: number): number {
  if (times.length < cap) return Number.NEGATIVE_INFINITY;
  let oldest = Infinity;
  for (const t of times) if (Number.isFinite(t) && t < oldest) oldest = t;
  return Number.isFinite(oldest) ? addDays(dayStart(oldest), 1) : Number.NEGATIVE_INFINITY;
}

/** Floor for the run list: open sessions can be older than the window, so only closed runs say where it ends. */
export function runFloor(runs: readonly Pick<Run, 'createdAt' | 'status'>[]): number {
  if (runs.length < RUN_WINDOW) return Number.NEGATIVE_INFINITY;
  const closed = runs.filter((r) => !OPEN_RUN_STATUSES.includes(r.status)).map((r) => Date.parse(r.createdAt));
  return coverageFloor(closed, 0);
}

/** Counts, cost and time per local day for the last `days` days, oldest first, ending with today. */
export function bucketPoints(points: readonly Point[], days: number, now: number, floor = Number.NEGATIVE_INFINITY): DayBucket[] {
  const n = Math.max(1, Math.floor(days));
  const last = dayStart(now);
  const buckets: DayBucket[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const start = addDays(last, -i);
    buckets.push({ start, count: 0, costUsd: 0, ms: 0, known: start >= floor });
  }
  const index = new Map(buckets.map((b, i) => [b.start, i]));
  for (const p of points) {
    if (!Number.isFinite(p.t) || p.t > now) continue;
    const i = index.get(dayStart(p.t));
    if (i === undefined) continue;
    const b = buckets[i];
    b.count += 1;
    if (p.costUsd !== undefined) b.costUsd += p.costUsd;
    if (p.ms !== undefined) b.ms += p.ms;
  }
  return buckets;
}

/**
 * The buckets worth drawing: days with no complete history are cut, and so are leading days before anything ever
 * happened (a product that is five days old shows five days, not nine invented flat ones).
 */
export function trimBuckets(buckets: readonly DayBucket[], earliest: number | undefined): DayBucket[] {
  const known = buckets.filter((b) => b.known);
  if (earliest === undefined || !Number.isFinite(earliest)) return [];
  const first = dayStart(earliest);
  return known.filter((b) => b.start >= first);
}

export interface Trend {
  buckets: DayBucket[];
  /** Days with at least one item. A trend needs two. */
  active: number;
  ready: boolean;
}

export const MIN_TREND_DAYS = 2;

export function makeTrend(points: readonly Point[], days: number, now: number, floor = Number.NEGATIVE_INFINITY): Trend {
  const earliest = points.reduce<number | undefined>((m, p) => (Number.isFinite(p.t) && (m === undefined || p.t < m) ? p.t : m), undefined);
  const buckets = trimBuckets(bucketPoints(points, days, now, floor), earliest);
  const active = buckets.filter((b) => b.count > 0).length;
  return { buckets, active, ready: active >= MIN_TREND_DAYS };
}

// ---------------------------------------------------------------- deltas

export type DeltaDir = 'up' | 'down' | 'flat';
export interface Delta {
  dir: DeltaDir;
  diff: number;
  /** Whole percent against the earlier value, or null when the earlier value was zero. */
  pct: number | null;
  /** "+3", "−2" or "0" (a real minus sign). */
  text: string;
}

export function deltaInfo(current: number, previous: number | null | undefined): Delta | null {
  if (previous === null || previous === undefined || !Number.isFinite(previous) || !Number.isFinite(current)) return null;
  const diff = Math.round((current - previous) * 100) / 100;
  const dir: DeltaDir = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat';
  const pct = previous === 0 ? null : Math.round((diff / previous) * 100);
  const text = diff > 0 ? `+${trimNum(diff)}` : diff < 0 ? `−${trimNum(Math.abs(diff))}` : '0';
  return { dir, diff, pct, text };
}

const trimNum = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''));

export interface DayCompare {
  today: number;
  yesterday: number;
}

/**
 * Items so far today against items by the same time of day yesterday. Null when the history does not reach back to
 * yesterday's start (so a missing day is never read as a quiet one).
 */
export function vsYesterday(times: readonly number[], now: number, floor = Number.NEGATIVE_INFINITY): DayCompare | null {
  const todayStart = dayStart(now);
  const yStart = addDays(todayStart, -1);
  if (floor > yStart) return null;
  const cutoff = yStart + (now - todayStart);
  let today = 0;
  let yesterday = 0;
  for (const t of times) {
    if (!Number.isFinite(t)) continue;
    if (t >= todayStart && t <= now) today += 1;
    else if (t >= yStart && t <= cutoff) yesterday += 1;
  }
  return { today, yesterday };
}

// ---------------------------------------------------------------- per-agent week

export interface AgentWeek {
  runs: number;
  /** Mean time of the finished runs, or null when none finished. */
  avgMs: number | null;
  /** Sum of the runs that reported a cost, or null when none did. */
  costUsd: number | null;
  /** True when the browser's history starts after the week began, so the numbers are "since" a later day. */
  partialSince: number | null;
}

export function agentWeek(runs: readonly Run[], agentId: string, now: number, floor = Number.NEGATIVE_INFINITY): AgentWeek {
  const from = addDays(dayStart(now), -6);
  let count = 0;
  let timed = 0;
  let timeSum = 0;
  let costed = 0;
  let costSum = 0;
  for (const r of runs) {
    if (r.agentId !== agentId) continue;
    const t = Date.parse(r.createdAt);
    if (!Number.isFinite(t) || t < from || t > now) continue;
    count += 1;
    if (r.endedAt && typeof r.durationMs === 'number') {
      timed += 1;
      timeSum += r.durationMs;
    }
    if (typeof r.costUsd === 'number' && Number.isFinite(r.costUsd)) {
      costed += 1;
      costSum += r.costUsd;
    }
  }
  return {
    runs: count,
    avgMs: timed ? timeSum / timed : null,
    costUsd: costed ? costSum : null,
    partialSince: floor > from ? floor : null,
  };
}

// ---------------------------------------------------------------- requests

export function median(values: readonly number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export interface RequestFacts {
  open: number;
  /** Median time from sent to read by the Service Desk, or null when none has been read. */
  medianTriageMs: number | null;
  triaged: number;
  /** Won't do as a share of the requests that are closed, or null when none is closed. */
  wontDoShare: number | null;
  closed: number;
}

export function requestFacts(list: readonly Pick<EmployeeRequest, 'status' | 'createdAt' | 'triage'>[]): RequestFacts {
  const gaps: number[] = [];
  let open = 0;
  let done = 0;
  let wont = 0;
  for (const r of list) {
    if (r.status === 'Done') done += 1;
    else if (r.status === "Won't do") wont += 1;
    else open += 1;
    if (r.triage?.at) {
      const gap = Date.parse(r.triage.at) - Date.parse(r.createdAt);
      if (Number.isFinite(gap) && gap >= 0) gaps.push(gap);
    }
  }
  const closed = done + wont;
  return { open, medianTriageMs: median(gaps), triaged: gaps.length, wontDoShare: closed ? wont / closed : null, closed };
}

/** "42 s", "5 min", "3 h 10 min", "2 days". Plain words for spans of time. */
export function fmtSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) {
    const rest = m % 60;
    return rest ? `${h} h ${rest} min` : `${h} h`;
  }
  return `${Math.round(h / 24)} days`;
}

/** A span as a figure and a unit for a big number: 42 s, 5 min, 3 h, 2 days. */
export function spanParts(ms: number): { value: number; unit: string } {
  const s = Math.max(0, ms / 1000);
  if (s < 90) return { value: Math.round(s), unit: 's' };
  const m = s / 60;
  if (m < 90) return { value: Math.round(m), unit: 'min' };
  const h = m / 60;
  if (h < 48) return { value: Math.round(h), unit: 'h' };
  return { value: Math.round(h / 24), unit: 'days' };
}

// ---------------------------------------------------------------- one count for every place that shows it

export interface Counts {
  needs: number;
  working: number;
  sessions: number;
  requestsAttention: number;
  requestsOpen: number;
  tasksOpen: number;
}

/**
 * Every headline count from one place, so the spec row, the rail badge, the filter pills and the page lines agree
 * the moment something changes.
 */
export function countsOf(s: {
  needs: readonly Pick<NeedItem, 'status'>[];
  runs: readonly Pick<Run, 'status'>[];
  requests: readonly Pick<EmployeeRequest, 'status'>[];
  tasks: readonly Pick<Task, 'status' | 'statusRole'>[];
}): Counts {
  return {
    needs: s.needs.filter((n) => n.status === 'pending').length,
    working: s.runs.filter((r) => r.status === 'working' || r.status === 'starting').length,
    sessions: s.runs.filter((r) => OPEN_RUN_STATUSES.includes(r.status)).length,
    requestsAttention: s.requests.filter((r) => r.status === 'New' || r.status === 'Waiting on you').length,
    requestsOpen: s.requests.filter((r) => r.status !== 'Done' && r.status !== "Won't do").length,
    tasksOpen: s.tasks.filter((t) => !isDone(t)).length,
  };
}

export const sameCounts = (a: Counts, b: Counts): boolean => (Object.keys(a) as (keyof Counts)[]).every((k) => a[k] === b[k]);

/**
 * Tasks that need you: an open task whose update asks for you, or a task with a Review item waiting in Needs you. The
 * Review item, not the result on the card, is what counts, so the Tasks page and the Needs you list always agree (a
 * dismissed item or a result on a finished task is not counted twice or shown where it cannot be found).
 */
export function tasksNeedingYou(
  tasks: readonly (Pick<Task, 'id' | 'status' | 'update'> & Partial<Pick<Task, 'statusRole'>>)[],
  needs: readonly Pick<NeedItem, 'kind' | 'status' | 'taskId'>[],
): number {
  const reviews = new Set(needs.filter((n) => n.kind === 'review' && n.status === 'pending' && n.taskId).map((n) => n.taskId));
  return tasks.filter((t) => (!isDone(t) && t.update?.state === 'needs_you') || reviews.has(t.id)).length;
}

// ---------------------------------------------------------------- sparklines

export interface SparkGeometry {
  line: string;
  area: string;
  points: { x: number; y: number; v: number; i: number }[];
}

/**
 * Path data for a small line over `values` in a w by h box. Null values break the line. The vertical range always
 * includes zero, so a week of one run a day does not look like a climb.
 */
export function sparkGeometry(values: readonly (number | null)[], w: number, h: number, pad = 3): SparkGeometry {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
  const max = Math.max(1e-9, ...finite);
  const n = values.length;
  const x = (i: number) => (n <= 1 ? w / 2 : pad + (i * (w - pad * 2)) / (n - 1));
  const y = (v: number) => h - pad - (v / max) * (h - pad * 2);
  const points: SparkGeometry['points'] = [];
  let line = '';
  let area = '';
  let run: { x: number; y: number }[] = [];
  const flush = () => {
    if (run.length) {
      line += run.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ') + ' ';
      if (run.length > 1) {
        const first = run[0];
        const lastPt = run[run.length - 1];
        area += `M${first.x.toFixed(2)} ${(h - pad).toFixed(2)} ` + run.map((p) => `L${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ') + ` L${lastPt.x.toFixed(2)} ${(h - pad).toFixed(2)} Z `;
      }
    }
    run = [];
  };
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      flush();
      return;
    }
    const p = { x: x(i), y: y(v) };
    points.push({ ...p, v, i });
    run.push(p);
  });
  flush();
  return { line: line.trim(), area: area.trim(), points };
}

/** The bucket nearest a pointer, by its horizontal share of the sparkline's width. */
export function nearestIndex(share: number, n: number): number {
  if (n <= 1) return 0;
  return Math.max(0, Math.min(n - 1, Math.round(share * (n - 1))));
}

// ---------------------------------------------------------------- rings

export interface Arc {
  /** Start and end of the arc on a circle of circumference 1, with a small gap between arcs. */
  from: number;
  to: number;
}

/** `n` equal arcs around a circle with a gap between them. One arc is a full circle with no gap. */
export function ringArcs(n: number, gap = 0.025): Arc[] {
  const count = Math.max(1, Math.floor(n));
  if (count === 1) return [{ from: 0, to: 1 }];
  const span = 1 / count;
  return Array.from({ length: count }, (_, i) => ({ from: i * span + gap / 2, to: (i + 1) * span - gap / 2 }));
}

// ---------------------------------------------------------------- undo (only what truly reverses)

export type UndoVerdict = { ok: true } | { ok: false; reason: string };

const CLOSING_STATUSES: ReadonlySet<string> = new Set(['Done', "Won't do"]);

/**
 * A request status change can be taken back only while the request stays open. Closing, finishing or reopening
 * is final, so none of those can be reversed.
 */
export function requestChangeUndo(from: string, to: string): UndoVerdict {
  if (from === to) return { ok: false, reason: 'Nothing changed.' };
  if (CLOSING_STATUSES.has(to) || CLOSING_STATUSES.has(from)) return { ok: false, reason: 'Closing or reopening a request cannot be taken back here.' };
  return { ok: true };
}

/**
 * Numbers every task change on its way to the server and remembers, per field, the last value the server confirmed.
 * Only the newest change to a field decides what a failure shows: an older change's failure puts nothing back, and
 * the newest change's failure puts back the confirmed value (not the value just before it, which may be an older
 * change that failed too). Nothing is put back when the task no longer shows every field the change set, so a change
 * from elsewhere is kept and a status and its role are never split.
 */
export function createTaskChanges() {
  let seq = 0;
  const open = new Map<string, { count: number; latest: Record<string, number>; saved: Record<string, unknown> }>();
  const done = (id: string): void => {
    const t = open.get(id);
    if (t && --t.count <= 0) open.delete(id);
  };
  return {
    /** A change starts: `before` holds the fields it sets as the task showed them. Returns its number. */
    begin(id: string, before: Record<string, unknown>): number {
      const t = open.get(id) ?? { count: 0, latest: {}, saved: {} };
      const n = ++seq;
      for (const k of Object.keys(before)) {
        if (!(k in t.latest)) t.saved[k] = before[k];
        t.latest[k] = n;
      }
      t.count++;
      open.set(id, t);
      return n;
    },
    /** A change was saved: `values` are what the server now holds (the task it returned, or the fields sent). */
    saved(id: string, values: Record<string, unknown>): void {
      const t = open.get(id);
      if (!t) return;
      for (const k of Object.keys(t.saved)) if (k in values) t.saved[k] = values[k];
      done(id);
    },
    /** Change `n` failed: the fields to put back on the task now (empty when nothing should change). */
    failed<T extends object>(id: string, n: number, cur: T, shown: Partial<T>): Partial<T> {
      const t = open.get(id);
      const out: Partial<T> = {};
      if (t) {
        const mine = (Object.keys(shown) as (keyof T & string)[]).filter((k) => t.latest[k] === n);
        if (mine.length && mine.every((k) => JSON.stringify(cur[k]) === JSON.stringify(shown[k]))) for (const k of mine) out[k] = t.saved[k] as T[keyof T & string];
      }
      done(id);
      return out;
    },
  };
}

/** A task move is undone only while the task still has the status the move gave it, and the old status is a real one. */
export function taskMoveUndo(args: { from: string; to: string; current: string | undefined; known: readonly string[] }): UndoVerdict {
  if (args.from === args.to) return { ok: false, reason: 'Nothing changed.' };
  if (!args.known.includes(args.from)) return { ok: false, reason: 'The old status is no longer in your list.' };
  if (args.current !== args.to) return { ok: false, reason: 'The task has changed since, so the move was left as it is.' };
  return { ok: true };
}

/** An assignment is undone only while the task still has the agent the assignment gave it. */
export function taskAssignUndo(args: { from: string | undefined; to: string | undefined; current: string | undefined }): UndoVerdict {
  if ((args.from ?? null) === (args.to ?? null)) return { ok: false, reason: 'Nothing changed.' };
  if ((args.current ?? null) !== (args.to ?? null)) return { ok: false, reason: 'The task has changed since, so the assignment was left as it is.' };
  return { ok: true };
}

// ---------------------------------------------------------------- selection

export function toggleSelected(set: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Keeps only ids that still exist, and returns the same set when nothing was dropped. */
export function pruneSelected(set: ReadonlySet<string>, existing: ReadonlySet<string>): ReadonlySet<string> {
  let drop = false;
  for (const id of set) {
    if (!existing.has(id)) {
      drop = true;
      break;
    }
  }
  if (!drop) return set;
  return new Set([...set].filter((id) => existing.has(id)));
}

export const selectedLabel = (n: number): string => `${n} selected`;

// ---------------------------------------------------------------- keyboard

export interface KeyContext {
  /** A field, select or editable area has focus. */
  typing: boolean;
  /** A dialog, drawer, menu or list box is open. */
  overlay: boolean;
  /** The command bar or another modal host is open. */
  modal: boolean;
}

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
}

/**
 * Single-key shortcuts (number keys, J and K) fire only on a plain key press with nothing else in the way: no
 * modifier, not while composing text, not while typing, and not while any dialog, drawer, menu or the command bar is open.
 */
export function shortcutAllowed(e: KeyLike, ctx: KeyContext): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || e.repeat) return false;
  return !(ctx.typing || ctx.overlay || ctx.modal);
}

/** "1" to "7" pick the first seven rail views in order. */
export function viewIndexForKey(key: string, viewCount: number): number | null {
  if (!/^[1-9]$/.test(key)) return null;
  const i = Number(key) - 1;
  return i < viewCount ? i : null;
}

/** J moves down a list, K moves up. */
export function listStep(key: string): 1 | -1 | null {
  const k = key.toLowerCase();
  return k === 'j' ? 1 : k === 'k' ? -1 : null;
}

/** The next index in a list of `len` rows from `current` (-1 when no row is focused). It stops at both ends. */
export function nextRow(len: number, current: number, step: 1 | -1): number {
  if (len <= 0) return -1;
  if (current < 0) return step === 1 ? 0 : len - 1;
  return Math.max(0, Math.min(len - 1, current + step));
}

// ---------------------------------------------------------------- view changes

export interface Slide {
  x: number;
  y: number;
}

/**
 * Where the incoming view starts, so it comes out of the rail: 24 px in from the rail's side, and 12 px from above
 * or below depending on whether the rail icon clicked is under or over the one before. Reduced motion has no travel.
 */
export function viewSlide(fromIndex: number, toIndex: number, reduced: boolean): Slide {
  if (reduced) return { x: 0, y: 0 };
  const dir = toIndex === fromIndex ? 0 : toIndex > fromIndex ? 1 : -1;
  return { x: -24, y: dir * 12 };
}
