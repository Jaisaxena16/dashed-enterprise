// Shared hooks and actions for the app shell and the Home view.
// Every request goes through api.ts (CSRF header, locked handling); every result lands in the store.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Variants } from 'motion/react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { fx } from './fx/bus.ts';
import { DONE_HOLD_MS, ERROR_HOLD_MS, figureFor, type FigureView } from '../../shared/figure.ts';
import {
  ROUTES,
  type CreateJobChainRequest,
  type DecideRequest,
  type ListResponse,
  type SnoozeNeedRequest,
  type McpResponse,
  type RunMessageRequest,
  type SkillsResponse,
  type StartRunRequest,
} from '../../shared/api.ts';
import { isOpenRun } from '../../shared/types.ts';
import { snoozeUntil, type SnoozeChoice } from '../../shared/snooze.ts';
import type {
  AgentDef,
  Brief,
  ChainRun,
  Decision,
  DiffStat,
  JobChain,
  JobChainStep,
  McpServerInfo,
  NeedItem,
  Risk,
  Run,
  RunOrigin,
  RunStatus,
  RunStep,
  Settings,
  SkillInfo,
  Task,
} from '../../shared/types.ts';
import { ApiError, api, path } from './api.ts';
import { MAIN_VIEW_IDS, VIEW_GO_KEYS, VIEW_IDS, VIEW_LABELS } from '../../shared/views.ts';
import { useDashed, type View } from './store.ts';
import { SPRING, type Tone } from './ui/kit.tsx';
import {
  countsOf,
  listStep,
  makeTrend,
  nextRow,
  runFloor,
  runPoint,
  shortcutAllowed,
  viewIndexForKey,
  vsYesterday,
  type Counts,
  type DayCompare,
  type Trend,
} from './ui/insight.ts';
import { windowedStep } from './ui/useWindow.ts';
import { activeNeeds, faviconSvg, runAlerts, tabTitle } from './home/ops.ts';
import { useShortcuts } from './home/keymap.ts';
import { isWelcomeOpen } from './welcome/welcomeOpen.ts';

// ---------------------------------------------------------------- motion (one rhythm for the whole shell)

/** Parent of a staged entrance: children rise in 40 ms apart. */
export const STAGGER: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.04, delayChildren: 0.04 } } };
/** A child of STAGGER: rises a little and fades in on the calm spring. */
export const RISE: Variants = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0, transition: SPRING } };

/** Stable formatter for NumberTicker (a new function each render would restart its animation). */
export const fmtInt = (n: number): string => String(Math.round(n));

/** Keep Tab and Shift+Tab inside a dialog. Put it on the dialog's root onKeyDown. */
export function trapTab(e: ReactKeyboardEvent<HTMLElement>): void {
  if (e.key !== 'Tab') return;
  const root = e.currentTarget;
  const items = Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.getClientRects().length > 0);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

// ---------------------------------------------------------------- constants and small helpers

export const VIEWS: View[] = [...VIEW_IDS];
export const VIEW_LABEL: Record<View, string> = VIEW_LABELS;
/** g then one of these keys jumps to a view. */
export const VIEW_KEYS: Record<string, View> = VIEW_GO_KEYS;

export const isView = (v: unknown): v is View => typeof v === 'string' && (VIEWS as string[]).includes(v);

/** Every open run or session: busy ones plus a keep-working session resting between turns (idle) or parked. */
export const LIVE_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>(['queued', 'starting', 'working', 'waiting', 'idle', 'parked']);
export const isLive = (r: Pick<Run, 'status'>) => LIVE_STATUSES.has(r.status);
/** Busy right now: a turn is queued or running, or waiting on an approval. Idle and parked sessions are open but not busy. */
export const BUSY_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>(['queued', 'starting', 'working', 'waiting']);
export const isBusy = (r: Pick<Run, 'status'>) => BUSY_STATUSES.has(r.status);
/** A keep-working session: it stays open until you end it. */
export const isKeepSession = (r: Pick<Run, 'keepWorking'>) => r.keepWorking === true;

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: 'Queued',
  starting: 'Starting',
  working: 'Working',
  waiting: 'Needs you',
  idle: 'Open, waiting for you',
  parked: 'Parked',
  done: 'Done',
  failed: 'Error',
  stopped: 'Stopped',
  interrupted: 'Interrupted',
};
export const RUN_STATUS_TONE: Record<RunStatus, Tone> = {
  queued: 'amber',
  starting: 'azure',
  working: 'azure',
  waiting: 'amber',
  idle: 'neutral',
  parked: 'amber',
  done: 'mint',
  failed: 'coral',
  stopped: 'neutral',
  interrupted: 'coral',
};
/** Status words for one run: an idle session with a question says so, a parked one says when it resumes. */
export function runStatusLabel(run: Pick<Run, 'status' | 'waitingForOwner' | 'parkedUntil'>, now = Date.now()): string {
  if (run.status === 'idle') return run.waitingForOwner ? 'Waiting for you' : RUN_STATUS_LABEL.idle;
  if (run.status === 'parked') {
    const t = run.parkedUntil ? Date.parse(run.parkedUntil) : NaN;
    return Number.isFinite(t) && t > now ? `Resumes at ${clockTime(run.parkedUntil)}` : 'Resuming';
  }
  return RUN_STATUS_LABEL[run.status];
}
export function runStatusTone(run: Pick<Run, 'status' | 'waitingForOwner'>): Tone {
  return run.status === 'idle' && run.waitingForOwner ? 'amber' : RUN_STATUS_TONE[run.status];
}
export const ORIGIN_LABEL: Record<RunOrigin, string> = {
  manual: 'Started by you',
  command: 'Command bar',
  chief: 'Chief of Staff',
  autopilot: 'Autopilot',
  chain: 'Chain step',
  session: 'Continued session',
  drag: 'Task dropped on the agent',
};
export const RISK_LABEL: Record<Risk, string> = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' };
export const RISK_TONE: Record<Risk, Tone> = { low: 'neutral', medium: 'amber', high: 'coral' };

/** The drag type the Tasks board, Today and the Floor agree on. */
export const TASK_DRAG_TYPE = 'application/x-dashed-task';

export function hasTaskDrag(e: { dataTransfer: DataTransfer | null }): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(TASK_DRAG_TYPE);
}

/** Mark a drag as carrying one task (plus its title as plain text for text fields). */
export function setTaskDrag(e: { dataTransfer: DataTransfer | null }, task: Pick<Task, 'id' | 'title'>): void {
  if (!e.dataTransfer) return;
  e.dataTransfer.setData(TASK_DRAG_TYPE, task.id);
  e.dataTransfer.setData('text/plain', task.title);
  e.dataTransfer.effectAllowed = 'copy';
}

/** The text an agent gets for a task: its title and description, nothing else. */
export function taskPrompt(task: Pick<Task, 'title' | 'description'>): string {
  return [task.title, task.description].filter(Boolean).join('\n\n');
}

/** Plain-English error text. Server messages are already redacted. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Dashed is locked. Open it again from its desktop shortcut.';
    const text = err.message === 'Something went wrong' && err.detail ? err.detail : err.message;
    return sentence(text || 'The request failed');
  }
  if (err instanceof TypeError) return 'Dashed is not answering. Check that it is still running.';
  return sentence(err instanceof Error ? err.message : String(err));
}

function sentence(s: string): string {
  const t = s.trim();
  if (!t) return '';
  const first = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

/** True while the user is typing in a field, so single-key shortcuts stay out of the way. */
export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  return false;
}

export function greeting(now = Date.now()): string {
  const h = new Date(now).getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

// ---------------------------------------------------------------- time formatting

/** Short age for lists: "just now", "4 min", "2 h", "3 days". */
export function ageShort(iso?: string, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return '';
  if (s < 45) return 'just now';
  const m = Math.max(1, Math.round(s / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day' : `${d} days`;
}

/** Time left until an ISO time: "in 40 min", "in 3 h". Empty when past. */
export function untilShort(iso?: string, now = Date.now()): string {
  if (!iso) return '';
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `in ${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `in ${h} h` : `in ${Math.round(h / 24)} days`;
}

/** "8:31 am" in the local (local) time of this computer. */
export function clockTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "today", "yesterday", "Friday" or "12 Nov". */
export function dayLabel(iso?: string, now = Date.now()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date(now);
  if (sameLocalDay(d, today)) return 'today';
  const y = new Date(now - 86_400_000);
  if (sameLocalDay(d, y)) return 'yesterday';
  if (now - d.getTime() < 6 * 86_400_000) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Running clock for timers: "4:05" or "1:02:03". */
export function fmtClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** How long a run has been going (or went). */
export function elapsedMs(run: Pick<Run, 'startedAt' | 'createdAt' | 'endedAt' | 'durationMs'>, now = Date.now()): number {
  if (run.endedAt && run.durationMs !== undefined) return run.durationMs;
  const start = Date.parse(run.startedAt ?? run.createdAt);
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
}

/** "3 files, +42 −7" */
export function diffSummary(stat?: DiffStat): string {
  if (!stat) return '';
  return `${stat.files} ${stat.files === 1 ? 'file' : 'files'}, +${stat.insertions} −${stat.deletions}`;
}

// ---------------------------------------------------------------- hooks

/** A ticking clock. Pass enabled=false to stop ticking when nothing on screen needs it. */
export function useNow(intervalMs = 1000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, enabled]);
  return now;
}

/** Derived boolean from a media query, so components re-render only when it flips. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const m = window.matchMedia(query);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** The last value that was not undefined, so a closing drawer keeps its content while it animates out. */
export function useLastDefined<T>(value: T | undefined): T | undefined {
  const ref = useRef(value);
  if (value !== undefined) ref.current = value;
  return value ?? ref.current;
}

/** Pending "Needs you" items, newest first. */
export function usePendingNeeds(): NeedItem[] {
  const needs = useDashed((s) => s.needs);
  return useMemo(
    () => needs.filter((n) => n.status === 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [needs],
  );
}

/**
 * Every headline count from one selector, so the spec row, the rail badge, the filter pills and the page lines
 * change in the same render (ui/insight.ts countsOf). Shallow-compared, so it re-renders only when a number moves.
 */
export function useCounts(): Counts {
  return useDashed(useShallow((s) => countsOf(s)));
}

/** The 14-day run trend (counts, cost, time) and today against yesterday at the same time, from the runs in the browser. */
export function useRunTrend(days = 14): { trend: Trend; compare: DayCompare | null } {
  const runs = useDashed((s) => s.runs);
  const now = useNow(60_000);
  return useMemo(() => {
    const floor = runFloor(runs);
    const points = runs.map(runPoint);
    return { trend: makeTrend(points, days, now, floor), compare: vsYesterday(points.map((p) => p.t), now, floor) };
  }, [runs, days, now]);
}

/** Agents by id, rebuilt only when the roster changes. */
export function useAgentMap(): Record<string, AgentDef> {
  const agents = useDashed((s) => s.agents);
  return useMemo(() => Object.fromEntries(agents.map((a) => [a.id, a])), [agents]);
}

/** Runs that are queued, starting, working or waiting, oldest first so rows keep their place. */
export function useLiveRuns(): Run[] {
  const runs = useDashed((s) => s.runs);
  return useMemo(() => runs.filter(isLive).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [runs]);
}

const NO_RUNS: Run[] = [];

/** Open runs and sessions of one agent (queued, working, waiting, idle or parked), oldest first so tabs keep their place. */
export function useAgentSessions(agentId?: string): Run[] {
  const runs = useDashed((s) => s.runs);
  return useMemo(
    () => (agentId ? runs.filter((r) => r.agentId === agentId && isOpenRun(r)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : NO_RUNS),
    [runs, agentId],
  );
}

/** Pending items that are not snoozed, oldest first (home/ops.ts activeNeeds); re-read each half minute so a snooze ends on time. */
export function useActiveNeeds(): NeedItem[] {
  const needs = useDashed((s) => s.needs);
  const now = useNow(30_000);
  return useMemo(() => activeNeeds(needs, now), [needs, now]);
}

/** "(3) Dashed" in the tab title and a count badge on the favicon while items need you (snoozed ones do not count). */
export function useTabTitleCount(): void {
  // Devices waiting to sign in ("Add a device") count with Needs you.
  const count = useActiveNeeds().length + useDashed((s) => s.pairing.length);
  useEffect(() => {
    document.title = tabTitle(count);
    try {
      let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
      }
      link.type = 'image/svg+xml';
      link.href = `data:image/svg+xml,${encodeURIComponent(faviconSvg(count))}`;
    } catch {
      /* the title still carries the count */
    }
  }, [count]);
}

/**
 * Figure state for every agent, from the one shared rule in shared/figure.ts.
 * Recomputed when agents, runs or needs change, and once more when a "done" or "error" hold runs out.
 */
export function useFigures(): Record<string, FigureView> {
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const needs = useDashed((s) => s.needs);
  const [tick, setTick] = useState(0);
  const figures = useMemo(() => {
    const now = Date.now();
    const out: Record<string, FigureView> = {};
    for (const a of agents) out[a.id] = figureFor(a, runs, needs, now);
    return out;
    // tick forces a recompute when a hold expires
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, runs, needs, tick]);
  useEffect(() => {
    const now = Date.now();
    let soonest = Infinity;
    for (const f of Object.values(figures)) {
      if ((f.state === 'done' || f.state === 'error') && f.since) {
        const end = Date.parse(f.since) + (f.state === 'done' ? DONE_HOLD_MS : ERROR_HOLD_MS);
        if (end > now) soonest = Math.min(soonest, end);
      }
    }
    if (!Number.isFinite(soonest)) return;
    const id = setTimeout(() => setTick((t) => t + 1), Math.min(soonest - now + 60, 2_147_000_000));
    return () => clearTimeout(id);
  }, [figures]);
  return figures;
}

// ---------------------------------------------------------------- keyboard

/** The pages that have a number key, in rail order: what the number keys 1 to N open. Settings has none. */
export const MAIN_VIEWS: View[] = [...MAIN_VIEW_IDS];

/** A dialog, drawer, menu or list box is open: single-key shortcuts stand down. */
function overlayOpen(): boolean {
  return document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [aria-modal="true"]') !== null;
}

/** The rows J and K move between: elements marked data-kn-row that are on screen. */
function visibleRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-kn-row]')).filter((el) => !el.closest('[inert]') && (el.offsetParent !== null || getComputedStyle(el).position === 'fixed'));
}

/**
 * Ctrl+K or / opens the command bar, Escape closes it, g then h/t/a/r/n/s jumps views.
 * Listens in the capture phase so a "g a" jump never reaches a focused "Needs you" row as "allow".
 */
export function useHotkeys(): void {
  useEffect(() => {
    let gUntil = 0;
    const onKey = (e: KeyboardEvent) => {
      const st = useDashed.getState();
      if (st.locked || !st.ready) return;
      const otherModal = !!(st.runComposer || st.agentEditor || st.taskForm) || isWelcomeOpen();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        gUntil = 0;
        if (!otherModal || st.commandOpen) st.setCommandOpen(!st.commandOpen);
        return;
      }
      // Ctrl+Z takes back the newest change that shows an Undo (a task move or assignment). Never inside a field,
      // where it belongs to the field's own undo, and only while that toast is still on screen.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z' && !isTypingTarget(e.target) && !st.commandOpen && !otherModal) {
        const toast = [...st.toasts].reverse().find((t) => t.action);
        if (toast?.action) {
          e.preventDefault();
          st.dismissToast(toast.id);
          toast.action.run();
        }
        return;
      }
      if (e.key === 'Escape') {
        gUntil = 0;
        if (st.commandOpen) {
          // Mark it used, so the Preview bar does not also take this Escape.
          e.preventDefault();
          st.setCommandOpen(false);
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (st.commandOpen || otherModal || isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (gUntil) {
        const live = Date.now() < gUntil;
        gUntil = 0;
        const target = VIEW_KEYS[key];
        if (live && target) {
          e.preventDefault();
          e.stopPropagation();
          st.setView(target);
          return;
        }
      }
      if (key === 'g' && !e.shiftKey) {
        gUntil = Date.now() + 1200;
        return;
      }
      if (e.key === '/') {
        e.preventDefault();
        st.setCommandOpen(true);
        return;
      }
      // "?" shows the shortcuts (home/Shortcuts.tsx), from any page, never in a field or over another dialog.
      if (e.key === '?' && !isTypingTarget(e.target) && !st.commandOpen && !otherModal) {
        e.preventDefault();
        const help = useShortcuts.getState();
        help.set(!help.open);
        return;
      }
      // N jumps to Next up: the most urgent Needs you item on Home (home/NeedsPanel.tsx).
      if (key === 'n' && !e.shiftKey && !overlayOpen()) {
        e.preventDefault();
        if (st.view !== 'home') st.setView('home');
        requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-next-up]')?.focus()));
        return;
      }
      // Single keys on the pages: the number keys pick a page from the rail, J and K move down and up the rows, Enter opens the
      // focused row. Only on a plain press, never in a field, never with a dialog, drawer, menu or the command bar open.
      const ctx = { typing: isTypingTarget(e.target), overlay: overlayOpen(), modal: st.commandOpen || otherModal };
      // Holding J or K keeps moving, so the repeat flag is ignored for the list keys only.
      const moving = listStep(e.key) !== null;
      const plain = { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, isComposing: e.isComposing, repeat: moving ? false : e.repeat };
      if (!shortcutAllowed(plain, ctx)) return;
      const vi = viewIndexForKey(e.key, MAIN_VIEWS.length);
      if (vi !== null) {
        e.preventDefault();
        if (st.view !== MAIN_VIEWS[vi]) st.setView(MAIN_VIEWS[vi]);
        return;
      }
      if (e.key === 'Enter') {
        // Enter opens the row a key press landed on. A row that is not itself a button or link is clicked; a card with
        // controls inside (a task) passes focus to its first control instead.
        const el = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (el?.hasAttribute('data-kn-row') && el.tagName !== 'BUTTON' && el.tagName !== 'A') {
          e.preventDefault();
          if (el.dataset.knRow === 'focus') el.querySelector<HTMLElement>('button:not([aria-hidden]), select, a[href], input:not(.sel-check)')?.focus();
          else el.click();
        }
        return;
      }
      const step = listStep(e.key);
      if (step) {
        // A windowed list (the task board and list) knows rows that are not drawn yet: it moves through all of them.
        if (windowedStep(step)) {
          e.preventDefault();
          return;
        }
        const rows = visibleRows();
        if (!rows.length) return;
        const at = rows.findIndex((r) => r === document.activeElement || r.contains(document.activeElement));
        const next = rows[nextRow(rows.length, at, step)];
        if (next) {
          e.preventDefault();
          next.focus({ preventScroll: true });
          next.scrollIntoView({ block: 'nearest' });
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

// ---------------------------------------------------------------- browser notifications

type Permission = NotificationPermission | 'unsupported';
const permListeners = new Set<() => void>();
const readPermission = (): Permission =>
  typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';

function subscribePermission(cb: () => void): () => void {
  permListeners.add(cb);
  // The permission can change in the browser's site settings; re-read when the window regains focus.
  window.addEventListener('focus', cb);
  return () => {
    permListeners.delete(cb);
    window.removeEventListener('focus', cb);
  };
}

export function useNotificationPermission(): Permission {
  return useSyncExternalStore(subscribePermission, readPermission, () => 'unsupported');
}

/** Ask for permission. Only ever called from a button, never on load. */
export async function requestNotificationPermission(): Promise<Permission> {
  if (readPermission() === 'unsupported') return 'unsupported';
  try {
    await Notification.requestPermission();
  } catch {
    /* older browsers: fall through and read the result */
  }
  for (const fn of permListeners) fn();
  return readPermission();
}

/**
 * A desktop notification for each new pending item while Dashed is not in front, when
 * settings.notifications is on and the browser permission is granted. Titles are server-derived
 * and redacted, so no client data reaches the notification.
 */
export function useNotifications(): void {
  const ready = useDashed((s) => s.ready);
  const enabled = useDashed((s) => s.settings?.notifications ?? false);
  const runsOn = useDashed((s) => s.settings?.notifyRuns ?? false);
  const runs = useDashed((s) => s.runs);
  const pending = usePendingNeeds();
  const lastRuns = useRef<Map<string, Run['status']> | null>(null);
  // Finished and failed runs (Settings: "Notify me when a run finishes or fails", off by default).
  useEffect(() => {
    if (!ready) return;
    const alerts = runAlerts(lastRuns.current, runs);
    lastRuns.current = new Map(runs.map((r) => [r.id, r.status]));
    if (!alerts.length || !runsOn || readPermission() !== 'granted') return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    for (const a of alerts.slice(0, 3)) {
      try {
        const note = new Notification(a.kind === 'finished' ? 'Run finished' : 'Run failed', { body: a.title, tag: `dashed-run-${a.id}`, icon: '/favicon.svg' });
        note.onclick = () => {
          window.focus();
          useDashed.getState().selectRun(a.id);
          note.close();
        };
      } catch {
        /* notifications can be blocked at any time */
      }
    }
  }, [ready, runs, runsOn]);
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (seen.current === null) {
      seen.current = new Set(pending.map((n) => n.id));
      return;
    }
    const known = seen.current;
    const fresh = pending.filter((n) => !known.has(n.id));
    for (const n of pending) known.add(n.id);
    if (!fresh.length || !enabled || readPermission() !== 'granted') return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    for (const n of fresh.slice(0, 3)) {
      try {
        const note = new Notification('Dashed needs you', { body: n.title, tag: `dashed-need-${n.id}`, icon: '/favicon.svg' });
        note.onclick = () => {
          window.focus();
          useDashed.getState().setView('home');
          note.close();
        };
      } catch {
        /* notifications can be blocked at any time; the tab title still shows the count */
      }
    }
  }, [ready, enabled, pending]);
}

// ---------------------------------------------------------------- data loaders

/** Add a run the server just returned, unless the live stream already delivered a newer copy. */
export function rememberRun(run: Run | undefined): void {
  if (!run?.id) return;
  const st = useDashed.getState();
  if (!st.runs.some((r) => r.id === run.id)) st.apply({ t: 'run', run });
}

/** Union of two step lists by sequence number, in order. */
export function mergeSteps(a: RunStep[], b: RunStep[]): RunStep[] {
  const bySeq = new Map<number, RunStep>();
  for (const s of a) bySeq.set(s.seq, s);
  for (const s of b) bySeq.set(s.seq, s);
  return [...bySeq.values()].sort((x, y) => x.seq - y.seq).slice(-400);
}

/** Fetch a run's steps and merge them with whatever the live stream already delivered. */
export async function loadSteps(runId: string): Promise<void> {
  try {
    const res = await api.get<ListResponse<RunStep>>(path(ROUTES.runSteps, { id: runId }));
    const st = useDashed.getState();
    st.setSteps(runId, mergeSteps(st.steps[runId] ?? [], res?.items ?? []));
  } catch {
    /* the live stream keeps filling in; the drawer shows what it has */
  }
}

/** Union by sequence number with no cap, for a long session whose earlier turns were asked for. */
export function mergeAllSteps(a: readonly RunStep[], b: readonly RunStep[]): RunStep[] {
  const bySeq = new Map<number, RunStep>();
  for (const s of a) bySeq.set(s.seq, s);
  for (const s of b) bySeq.set(s.seq, s);
  return [...bySeq.values()].sort((x, y) => x.seq - y.seq);
}

/** How many more steps each "Earlier turns" click reveals. */
export const EARLIER_PAGE = 200;

/**
 * A long session keeps only its newest 400 steps live in the store. This adds the rest on request from the
 * same steps endpoint. `total` is run.stepCount, so the button shows only while steps are hidden.
 * Returns the steps to show: the live window plus any earlier ones revealed so far.
 */
export function useEarlierSteps(runId: string, live: RunStep[], total: number): { steps: RunStep[]; hidden: number; loading: boolean; loadEarlier: () => void } {
  const [full, setFull] = useState<RunStep[] | null>(null);
  const [extra, setExtra] = useState(0);
  const [loading, setLoading] = useState(false);
  const firstLive = live.length ? live[0].seq : undefined;
  const { steps, olderLeft } = useMemo(() => {
    if (!full || firstLive === undefined) return { steps: live, olderLeft: -1 };
    const older = full.filter((s) => s.seq < firstLive);
    const shown = Math.min(older.length, extra);
    return { steps: [...older.slice(older.length - shown), ...live], olderLeft: older.length - shown };
  }, [full, live, extra, firstLive]);
  // Before the full list is fetched only run.stepCount knows how many are hidden; after, the list itself does.
  const hidden = olderLeft >= 0 ? olderLeft : Math.max(0, total - live.length);
  const loadEarlier = useCallback(() => {
    if (loading) return;
    if (full) {
      setExtra((n) => n + EARLIER_PAGE);
      return;
    }
    setLoading(true);
    api.get<ListResponse<RunStep>>(path(ROUTES.runSteps, { id: runId })).then(
      (res) => {
        setFull(res?.items ?? []);
        setExtra(EARLIER_PAGE);
        setLoading(false);
      },
      (err: unknown) => {
        setLoading(false);
        useDashed.getState().toast('error', `The earlier turns could not be loaded. ${errorText(err)}`);
      },
    );
  }, [loading, full, runId]);
  return { steps, hidden, loading, loadEarlier };
}

const NO_STEPS: RunStep[] = [];

/** Steps for one run: loaded once when shown, then kept live by the event stream. */
export function useRunSteps(runId?: string): RunStep[] {
  const steps = useDashed((s) => (runId ? s.steps[runId] : undefined));
  const connected = useDashed((s) => s.connected);
  const bootId = useDashed((s) => s.bootId);
  // Reload on a reconnect or a server restart too: a snapshot answer does not replay missed steps.
  useEffect(() => {
    if (runId && connected) void loadSteps(runId);
  }, [runId, connected, bootId]);
  return steps ?? NO_STEPS;
}

const diffCache = new Map<string, { at: number; version: string; diff: string }>();

/** A run's diff (redacted by the server). Cached for a minute; a different version (the diff stat) skips the cache. */
export async function loadDiff(runId: string, version = ''): Promise<string> {
  const hit = diffCache.get(runId);
  if (hit && hit.version === version && Date.now() - hit.at < 60_000) return hit.diff;
  const res = await api.get<{ diff: string }>(path(ROUTES.runDiff, { id: runId }));
  const diff = typeof res?.diff === 'string' ? res.diff : '';
  diffCache.set(runId, { at: Date.now(), version, diff });
  return diff;
}

let skillsCache: Promise<SkillInfo[]> | null = null;
let mcpCache: Promise<McpServerInfo[]> | null = null;

/** The skills catalogue, fetched once per page load. */
export function loadSkills(): Promise<SkillInfo[]> {
  skillsCache ??= api
    .get<SkillsResponse>(path(ROUTES.skills))
    .then((r) => r?.items ?? [])
    .catch((err: unknown) => {
      skillsCache = null;
      throw err;
    });
  return skillsCache;
}

/** The MCP server catalogue, fetched once per page load. */
export function loadMcp(): Promise<McpServerInfo[]> {
  mcpCache ??= api
    .get<McpResponse>(path(ROUTES.mcp))
    .then((r) => r?.items ?? [])
    .catch((err: unknown) => {
      mcpCache = null;
      throw err;
    });
  return mcpCache;
}

// ---------------------------------------------------------------- actions

/** Start a run and toast the outcome. Returns the run, or undefined when it did not start. */
export async function startRun(req: StartRunRequest, opts: { quiet?: boolean } = {}): Promise<Run | undefined> {
  const st = useDashed.getState();
  const name = st.agents.find((a) => a.id === req.agentId)?.name ?? 'The agent';
  try {
    const run = await api.post<Run>(path(ROUTES.runStart), req);
    rememberRun(run);
    if (!opts.quiet) {
      useDashed
        .getState()
        .toast('success', run?.status === 'queued' ? 'Queued. It starts when a slot is free.' : `${name} has started${run?.title ? ` on ${run.title}` : ''}.`);
    }
    return run;
  } catch (err) {
    // The request failed, so no run will start: drop the relay marks made for it.
    fx.clearSource('agent:' + req.agentId);
    if (req.taskId) fx.clearSource('task:' + req.taskId);
    useDashed.getState().toast('error', `${name} could not start. ${errorText(err)}`);
    return undefined;
  }
}

/**
 * What a command that started a run says once it is in the store: "Started a session with <Agent>" or, when the
 * run waits for a free slot, "Queued. <Agent> starts when a slot is free." The run event can land a moment after
 * the answer, so wait briefly for it and fall back to the server's own words.
 */
export function sessionStartedText(runId: string, fallback: string, waitMs = 800): Promise<string> {
  const read = (): string | undefined => {
    const st = useDashed.getState();
    const run = st.runs.find((r) => r.id === runId);
    const agent = run ? st.agents.find((a) => a.id === run.agentId) : undefined;
    if (!run || !agent) return undefined;
    return run.status === 'queued' ? `Queued. ${agent.name} starts when a slot is free.` : `Started a session with ${agent.name}`;
  };
  const now = read();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = (text: string) => {
      off();
      clearTimeout(timer);
      resolve(text);
    };
    const off = useDashed.subscribe(() => {
      const text = read();
      if (text) done(text);
    });
    const timer = setTimeout(() => done(fallback), waitMs);
  });
}

/** A task dropped on a figure or chip: start that agent on the task's text, toast, nothing else. */
export async function startTaskOnAgent(taskId: string, agentId: string): Promise<void> {
  const st = useDashed.getState();
  const task = st.tasks.find((t) => t.id === taskId);
  if (!task) {
    fx.clearSource('agent:' + agentId);
    fx.clearSource('task:' + taskId);
    st.toast('warn', 'That task is no longer in the list. Refresh the tasks and try again.');
    return;
  }
  const name = st.agents.find((a) => a.id === agentId)?.name ?? 'The agent';
  try {
    const req: StartRunRequest = { agentId, prompt: taskPrompt(task), title: task.title, taskId: task.id, origin: 'drag', untrustedInput: true };
    if (task.folder) req.folder = task.folder;
    const run = await api.post<Run>(path(ROUTES.runStart), req);
    rememberRun(run);
    useDashed.getState().toast('success', `${name} is starting on ${task.title}.`);
  } catch (err) {
    fx.clearSource('agent:' + agentId);
    fx.clearSource('task:' + taskId);
    useDashed.getState().toast('error', `${name} could not start on that task. ${errorText(err)}`);
  }
}

/** Stable callback for the Floor, the dock and the fallback grid. */
export function dropTaskOnAgent(taskId: string, agentId: string): void {
  startTaskOnAgent(taskId, agentId).catch(() => {
    // startTaskOnAgent handles its own errors; this is the last resort so a stale mark never lingers
    fx.clearSource('agent:' + agentId);
    fx.clearSource('task:' + taskId);
  });
}

/** Decide a "Needs you" item. Returns the updated item, or null when it failed (already toasted). */
/**
 * Put a Needs you item aside (shared/snooze.ts): for an hour, or until 8:30 tomorrow in local time. The toast offers Undo,
 * which brings it straight back. `until: null` brings a snoozed item back.
 */
export async function snoozeNeed(need: Pick<NeedItem, 'id' | 'title'>, choice: SnoozeChoice | null, opts: { quiet?: boolean } = {}): Promise<boolean> {
  const until = choice ? new Date(snoozeUntil(choice, Date.now())).toISOString() : null;
  try {
    const updated = await api.post<NeedItem>(path(ROUTES.needSnooze, { id: need.id }), { until } satisfies SnoozeNeedRequest);
    if (updated && typeof updated === 'object' && 'id' in updated) useDashed.getState().apply({ t: 'need', need: updated });
    if (!opts.quiet) {
      const st = useDashed.getState();
      if (choice) st.toast('info', `Snoozed ${choice === '1h' ? 'for an hour' : 'until 8:30 tomorrow'}: ${need.title}`, { label: 'Undo', run: () => void snoozeNeed(need, null, { quiet: true }) });
      else st.toast('info', `Back in Needs you: ${need.title}`);
    }
    return true;
  } catch (err) {
    useDashed.getState().toast('error', `That snooze did not go through. ${errorText(err)}`);
    return false;
  }
}

export async function decideNeed(need: NeedItem, decision: Decision, note?: string, text?: string): Promise<NeedItem | null> {
  try {
    const body: DecideRequest = { decision, ...(note?.trim() ? { note: note.trim() } : {}), ...(text?.trim() ? { text: text.trim() } : {}) };
    const updated = await api.post<NeedItem>(path(ROUTES.needDecide, { id: need.id }), body);
    if (updated && typeof updated === 'object' && 'id' in updated) useDashed.getState().apply({ t: 'need', need: updated });
    return updated ?? null;
  } catch (err) {
    useDashed.getState().toast('error', `That decision did not go through. ${errorText(err)}`);
    return null;
  }
}

/** Stop a run. For a keep-working session this is "End session": the only way the owner ends one. */
export async function stopRun(run: Pick<Run, 'id' | 'title'> & { keepWorking?: boolean }): Promise<boolean> {
  try {
    await api.post(path(ROUTES.runStop, { id: run.id }));
    useDashed.getState().toast('info', run.keepWorking ? `Ending the session ${run.title}.` : `Stopping ${run.title}.`);
    return true;
  } catch (err) {
    useDashed.getState().toast('error', `Could not ${run.keepWorking ? 'end' : 'stop'} ${run.title}. ${errorText(err)}`);
    return false;
  }
}

/** Send a message into a keep-working session. It starts the next turn now when the session is idle or parked, else it joins the next turn. */
export async function sendMessage(runId: string, text: string, attachments?: string[]): Promise<boolean> {
  const t = text.trim();
  if (!t) return false;
  try {
    const body: RunMessageRequest = { text: t };
    if (attachments?.length) body.attachments = attachments;
    await api.post(path(ROUTES.runMessage, { id: runId }), body);
    return true;
  } catch (err) {
    useDashed.getState().toast('error', `The message was not sent. ${errorText(err)}`);
    return false;
  }
}

/** End the current turn of a keep-working session. The session stays open and rests. */
export async function pauseRun(run: Pick<Run, 'id' | 'title'>): Promise<boolean> {
  try {
    await api.post(path(ROUTES.runPause, { id: run.id }));
    useDashed.getState().toast('info', `Pausing ${run.title}. The session stays open.`);
    return true;
  } catch (err) {
    useDashed.getState().toast('error', `Could not pause ${run.title}. ${errorText(err)}`);
    return false;
  }
}

export async function openFolder(folder: string): Promise<void> {
  try {
    await api.post(path(ROUTES.openFolder), { folder });
    useDashed.getState().toast('info', 'Opening the folder in VS Code.');
  } catch (err) {
    useDashed.getState().toast('error', `Could not open the folder. ${errorText(err)}`);
  }
}

export async function startChain(chainId: string, input: { prompt?: string; taskId?: string; folder?: string; attachments?: string[] }): Promise<ChainRun | undefined> {
  const st = useDashed.getState();
  const name = st.chains.find((c) => c.id === chainId)?.name ?? 'The chain';
  try {
    const chainRun = await api.post<ChainRun>(path(ROUTES.chainStart, { id: chainId }), input);
    if (chainRun?.id) useDashed.getState().apply({ t: 'chainRun', chainRun });
    useDashed.getState().toast('success', `${name} has started.`);
    return chainRun;
  } catch (err) {
    fx.clearSource('cmd');
    useDashed.getState().toast('error', `${name} could not start. ${errorText(err)}`);
    return undefined;
  }
}

/** Save part of the settings. The server answers with the full settings and also broadcasts them. */
export async function saveSettings(patch: Partial<Settings>): Promise<Settings | undefined> {
  try {
    const next = await api.put<Settings>(path(ROUTES.settingsUpdate), patch);
    if (next && typeof next === 'object') useDashed.getState().apply({ t: 'settings', settings: next });
    return next;
  } catch (err) {
    useDashed.getState().toast('error', `The setting was not saved. ${errorText(err)}`);
    return undefined;
  }
}

export async function copyText(text: string, done: string): Promise<void> {
  const st = useDashed.getState();
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    st.toast('success', done);
  } catch {
    st.toast('error', 'Copying did not work in this browser. Select the text and copy it by hand.');
  }
}

// ---------------------------------------------------------------- triage (shared by the top bar and Today)

interface TriageState {
  running: boolean;
  /** True when the last run ended with a new briefing, false when it failed (read by the animation trigger). */
  lastOk: boolean;
  run: (full?: boolean) => Promise<Brief | undefined>;
}

export const useTriage = create<TriageState>((set, get) => ({
  running: false,
  lastOk: true,
  run: async (full) => {
    if (get().running) return undefined;
    set({ running: true });
    let ok = false;
    try {
      const brief = await api.post<Brief>(path(ROUTES.triage), full ? { full: true } : {});
      if (brief?.headline !== undefined) {
        useDashed.getState().apply({ t: 'brief', brief });
        ok = true;
      }
      useDashed.getState().toast('success', "Today's briefing is ready.");
      return brief;
    } catch (err) {
      useDashed.getState().toast('error', `Triage did not finish. ${errorText(err)}`);
      return undefined;
    } finally {
      set({ running: false, lastOk: ok });
    }
  },
}));

// ---------------------------------------------------------------- chains from Home

/** Build and start (or save) a chain: steps in order, each an agent and what to do. Returns the chain, or undefined. */
export async function createJobChain(body: CreateJobChainRequest): Promise<JobChain | undefined> {
  try {
    const chain = await api.post<JobChain>(path(ROUTES.jobChainCreate), body);
    if (chain?.id) useDashed.getState().apply({ t: 'jobChain', chain });
    useDashed.getState().toast('success', body.draft ? `Saved "${chain.name}" as a draft.` : `"${chain.name}" has started: ${chain.steps.length} ${chain.steps.length === 1 ? 'step' : 'steps'}, one after another.`);
    return chain;
  } catch (err) {
    useDashed.getState().toast('error', `The chain was not ${body.draft ? 'saved' : 'started'}. ${errorText(err)}`);
    return undefined;
  }
}

/** Start a draft, pause or carry on, cancel, or add a step. Each answers with the chain as it now stands. */
export async function jobChainAction(chain: Pick<JobChain, 'id' | 'name'>, action: 'start' | 'pause' | 'resume' | 'cancel' | { append: JobChainStep }): Promise<JobChain | undefined> {
  const st = useDashed.getState();
  try {
    let next: JobChain;
    if (action === 'start') next = await api.post<JobChain>(path(ROUTES.jobChainStart, { id: chain.id }));
    else if (action === 'pause' || action === 'resume') next = await api.post<JobChain>(path(ROUTES.jobChainPause, { id: chain.id }), { paused: action === 'pause' });
    else if (action === 'cancel') next = await api.post<JobChain>(path(ROUTES.jobChainCancel, { id: chain.id }));
    else next = await api.post<JobChain>(path(ROUTES.jobChainAppend, { id: chain.id }), action.append);
    if (next?.id) {
      if (action === 'cancel' && next.status === 'cancelled' && !st.jobChains.find((c) => c.id === chain.id && c.status !== 'draft')) useDashed.getState().apply({ t: 'jobChain.removed', id: chain.id });
      else useDashed.getState().apply({ t: 'jobChain', chain: next });
    }
    const said =
      action === 'start' ? `"${chain.name}" has started.` : action === 'pause' ? `"${chain.name}" is paused. The step at work finishes; the next one waits.` : action === 'resume' ? `"${chain.name}" carries on.` : action === 'cancel' ? `"${chain.name}" was cancelled.` : `Added a step to "${chain.name}".`;
    useDashed.getState().toast(action === 'cancel' ? 'info' : 'success', said);
    return next;
  } catch (err) {
    useDashed.getState().toast('error', `${errorText(err)}`);
    return undefined;
  }
}

/** Opens the chain builder on Home (the studio's New chain button, Ctrl K "New chain", a task dropped on Chains). */
export function openChainBuilder(seed?: { steps?: JobChainStep[] }): void {
  window.dispatchEvent(new CustomEvent('dashed:chain-builder', { detail: seed ?? {} }));
}
