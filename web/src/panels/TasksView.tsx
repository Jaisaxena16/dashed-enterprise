// Tasks: your task list as a board or a table, with the Chief of Staff's update on every task. It is Dashed's own list;
// when Notion is connected in Settings the same list is read from, and written to, a Notion source.
// Cards drag between columns to change status (a grip does it with a spring, the card menu does it from the keyboard),
// and onto a figure on the Floor to start that agent.
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { animate, motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GripVertical,
  ListTodo,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Play,
  PlugZap,
  Plus,
  FolderKanban,
  RefreshCw,
  Search,
  Send,
  Trash2,
  TriangleAlert,
  UserPlus,
  X,
} from 'lucide-react';
import { ROUTES, type UpdateTaskRequest } from '../../../shared/api.ts';
import { DEFAULT_TASK_STATUSES, isDone, taskRole } from '../../../shared/tasks.ts';
import type { AgentDef, StatusRole, Task, TaskState, TaskStatusDef, TaskUpdate, WaitingOn } from '../../../shared/types.ts';
import { ROLE_COLOR, announce, statusOf, useAnnouncement, useNotionLinked, useTaskLists } from '../taskLists.ts';
import { api, path } from '../api.ts';
import { TASK_DRAG_TYPE, errorText, hasTaskDrag, isLive, setTaskDrag, startRun, taskPrompt, useMediaQuery } from '../hooks.ts';
import { PHONE_QUERY } from '../phone/nav.ts';
import { forgetTask, useDashed, type ToastAction } from '../store.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { GLIDE, MATERIALISE } from '../fx/motion.ts';
import { motionReduced } from '../fx/prefs.ts';
import { AgentAvatar, Button, Empty, IconButton, SPRING, SPRING_SOFT, Segmented, cx, daysSince, timeAgo, type Tone } from '../ui/kit.tsx';
import { BulkBar, SelectBox } from '../ui/insightKit.tsx';
import { useRovingCards } from '../ui/roving.ts';
import { setDragPin, useWindowedList } from '../ui/useWindow.ts';
import { createTaskChanges, taskAssignUndo, taskMoveUndo, tasksNeedingYou } from '../ui/insight.ts';
import { useTaskSelection } from './taskSelect.ts';
import { Badge, LeadStat, PageHero } from './vwKit.tsx';
import { ResultMark } from './ResultBlock.tsx';
import { Select } from '../ui/Select.tsx';
import { BoardSkeleton } from '../ui/ViewFallback.tsx';
import { fileCountLabel } from '../ui/attachLogic.ts';
import { LiveRing, PopOnChange, RollNumber, Swap, pickAssignedTask, pickCreatedTask, useFreshIds, useFxCounts } from './fxTasks.tsx';
import { splitOptimistic } from './fxLogic.ts';
import { ChiefChecklist, useVisiblePicks } from './ChiefChecklist.tsx';
import { updatePicks } from './chiefPicks.ts';

// ---------------------------------------------------------------- vocabulary

/** Colour only where it means something: green is live work, amber waits on someone, the rest are quiet. By role, so a renamed status keeps its colour. */
const statusColor = (role: StatusRole) => ROLE_COLOR[role];

/** The pieces of a task's status that a change to it carries, so the card shows the move before the server answers. */
const statusPatch = (def: TaskStatusDef): Partial<Task> => ({ status: def.label, statusId: def.id, statusRole: def.role });

const TASK_STATE_LABEL: Record<TaskState, string> = {
  on_track: 'On track',
  blocked: 'Blocked',
  needs_you: 'Needs you',
  waiting_manager: 'Waiting on manager',
  waiting_ceo: 'Waiting on CEO',
  waiting_external: 'Waiting on others',
  done_check: 'Ready to confirm',
  not_started: 'Not started',
  stale: 'No recent activity',
};
const TASK_STATE_TONE: Record<TaskState, Tone> = {
  on_track: 'mint',
  blocked: 'coral',
  needs_you: 'amber',
  waiting_manager: 'neutral',
  waiting_ceo: 'neutral',
  waiting_external: 'neutral',
  done_check: 'iris',
  not_started: 'neutral',
  stale: 'amber',
};
const WAITING_LABEL: Record<WaitingOn, string> = {
  you: 'Waiting on you',
  manager: 'Waiting on the manager',
  ceo: 'Waiting on the CEO',
  agent: 'Waiting on an agent',
  external: 'Waiting on someone outside the team',
  nobody: '',
};
const WAITING_STATES = new Set<TaskState>(['waiting_manager', 'waiting_ceo', 'waiting_external']);

/** The day count turns amber at 3 days and coral at 7. */
const dayTone = (d: number): Tone => (d >= 7 ? 'coral' : d >= 3 ? 'amber' : 'neutral');
const dayText = (d: number) => (d <= 0 ? 'since today' : d === 1 ? '1 day' : `${d} days`);
/** "Waiting on the CEO for 8 days", "Waiting on you since today". */
const waitSentence = (label: string, d?: number) => (d === undefined ? label : d <= 0 ? `${label} since today` : `${label} for ${dayText(d)}`);

const PRIORITY_ORDER = ['urgent', 'critical', 'highest', 'high', 'medium', 'normal', 'low', 'lowest'];
function priorityRank(p?: string): number {
  if (!p) return 99;
  const pn = /^p(\d)\b/i.exec(p.trim());
  if (pn) return Number(pn[1]) * 2;
  const i = PRIORITY_ORDER.findIndex((x) => p.toLowerCase().includes(x));
  return i === -1 ? 50 : i;
}
function priorityTone(p: string): Tone {
  const r = priorityRank(p);
  return r <= 2 ? 'coral' : r === 3 ? 'amber' : r <= 5 ? 'accent' : 'neutral';
}

function waitDays(t: Task): number | undefined {
  const u = t.update;
  if (!u || !u.waitingOn || u.waitingOn === 'nobody') return undefined;
  return daysSince(u.waitingSince);
}

function dueInfo(due: string, done: boolean, now = Date.now()): { text: string; tone: 'coral' | 'amber' | 'neutral' } | null {
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(due) ? `${due}T00:00:00` : due);
  if (Number.isNaN(d.getTime())) return null;
  const label = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  if (done) return { text: `Due ${label}`, tone: 'neutral' };
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const diff = Math.round((day.getTime() - today.getTime()) / 86_400_000);
  if (diff < 0) return { text: `Overdue, ${label}`, tone: 'coral' };
  if (diff === 0) return { text: 'Due today', tone: 'amber' };
  if (diff === 1) return { text: 'Due tomorrow', tone: 'amber' };
  if (diff <= 3) return { text: `Due ${label}`, tone: 'amber' };
  return { text: `Due ${label}`, tone: 'neutral' };
}

const dueKey = (t: Task) => {
  const d = t.due ? Date.parse(t.due) : NaN;
  return Number.isFinite(d) ? d : Number.MAX_SAFE_INTEGER;
};
const compareTasks = (a: Task, b: Task) => priorityRank(a.priority) - priorityRank(b.priority) || dueKey(a) - dueKey(b) || a.title.localeCompare(b.title);

const cssVar = (name: string, value: string): CSSProperties => ({ [name]: value }) as CSSProperties;

function haystack(t: Task): string {
  const u = t.update;
  return [t.title, t.description, t.category, t.priority, t.status, u?.whereItIs, u?.nextStep].filter(Boolean).join(' ').toLowerCase();
}

/** A per-viewer setting kept in the browser (layout, completed column). Works without storage too. */
function useStored<T extends string | boolean>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === typeof initial) return parsed as T;
      }
    } catch {
      /* storage can be blocked; the default works */
    }
    return initial;
  });
  const set = useCallback(
    (next: T) => {
      setV(next);
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* not remembered, still works */
      }
    },
    [key],
  );
  return [v, set];
}

// ---------------------------------------------------------------- actions

const taskChanges = createTaskChanges();

/**
 * PATCH a task. The change shows at once and rolls back if the server refuses it. Setting an agent is
 * the exception: it celebrates the moment the store sees it, so it shows only from the confirmed task
 * (a refused assignment never celebrates and leaves nothing to undo).
 */
async function patchTask(task: Task, body: UpdateTaskRequest, optimistic: Partial<Task>, okText?: string, undo?: ToastAction): Promise<boolean> {
  const { now, held } = splitOptimistic(optimistic);
  const before: Record<string, unknown> = {};
  for (const k of Object.keys(now) as (keyof Task)[]) before[k] = task[k];
  const showNow = Object.keys(now).length > 0;
  // Numbered, so only the newest change to a field decides what a failure shows (ui/insight.ts).
  const change = taskChanges.begin(task.id, before);
  if (showNow) useDashed.getState().apply({ t: 'task', task: { ...task, ...now } });
  try {
    const updated = await api.patch<Task>(path(ROUTES.tasksUpdate, { id: task.id }), body);
    taskChanges.saved(task.id, updated?.id ? (updated as unknown as Record<string, unknown>) : now);
    const st = useDashed.getState();
    if (updated?.id) st.apply({ t: 'task', task: updated });
    else {
      // No task came back: show the held change from the stored task, now that the server accepted it.
      const cur = st.tasks.find((t) => t.id === task.id);
      if (cur && Object.keys(held).length) st.apply({ t: 'task', task: { ...cur, ...held } });
    }
    if (okText) useDashed.getState().toast('success', okText, undo);
    return true;
  } catch (err) {
    const st = useDashed.getState();
    const cur = st.tasks.find((t) => t.id === task.id);
    const back = taskChanges.failed(task.id, change, cur ?? task, now as Partial<Task>);
    if (cur && showNow) st.apply({ t: 'task', task: { ...cur, ...back } });
    st.toast('error', `That change was not saved. ${errorText(err)}`);
    announce(`That change was not saved. ${errorText(err)}`);
    return false;
  }
}

/**
 * A task move and an assignment are the two changes Undo is offered for: both are a plain write that can be written
 * back (the Notion status, the local agent), and nothing was sent or started. The Undo checks the task is still as the
 * change left it (ui/insight.ts), so it never overwrites something that changed since.
 */
function undoMove(id: string, from: string, to: string): void {
  const st = useDashed.getState();
  const cur = st.tasks.find((t) => t.id === id);
  const statuses = st.settings?.taskStatuses ?? DEFAULT_TASK_STATUSES;
  const v = taskMoveUndo({ from, to, current: cur?.status, known: statuses.map((s) => s.label) });
  const def = statuses.find((s) => s.label === from);
  if (!v.ok || !cur || !def) {
    st.toast('info', !cur ? 'That task is no longer here.' : v.ok ? 'That status is no longer in your list.' : v.reason);
    return;
  }
  void patchTask(cur, { status: def.id }, statusPatch(def), `Moved ${cur.title} back to ${from}.`);
}

function moveTask(task: Task, def: TaskStatusDef): void {
  if (task.statusId ? task.statusId === def.id : task.status === def.label) return;
  const from = task.status;
  announce(`Moved ${task.title} to ${def.label}.`);
  void patchTask(task, { status: def.id }, statusPatch(def), `Moved ${task.title} to ${def.label}.`, { label: 'Undo', run: () => undoMove(task.id, from, def.label) });
}

/** Set or clear the priority from the inline picker. */
function setPriority(task: Task, id: string, label: string | undefined): void {
  if ((task.priorityId ?? '') === id) return;
  void patchTask(
    task,
    { priority: id || null },
    { priority: label, priorityId: id || undefined },
    label ? `Set the priority of ${task.title} to ${label}.` : `Cleared the priority of ${task.title}.`,
  );
}

function undoAssign(id: string, from: string | undefined, to: string | undefined): void {
  const st = useDashed.getState();
  const cur = st.tasks.find((t) => t.id === id);
  const v = taskAssignUndo({ from, to, current: cur?.agentId });
  if (!v.ok || !cur) {
    st.toast('info', v.ok ? 'That task is no longer here.' : v.reason);
    return;
  }
  const name = from ? (st.agents.find((a) => a.id === from)?.name ?? 'the earlier agent') : undefined;
  void patchTask(cur, { agentId: from ?? null }, { agentId: from }, name ? `${name} is assigned to ${cur.title} again.` : `${cur.title} has no agent assigned now.`);
}

function assignTask(task: Task, agent: AgentDef | null): void {
  if ((task.agentId ?? null) === (agent?.id ?? null)) return;
  const from = task.agentId;
  void patchTask(
    task,
    { agentId: agent ? agent.id : null },
    { agentId: agent?.id },
    agent ? `${agent.name} is assigned to ${task.title}.` : `${task.title} has no agent assigned now.`,
    { label: 'Undo', run: () => undoAssign(task.id, from, agent?.id) },
  );
}

async function postUpdate(task: Task): Promise<void> {
  try {
    const updated = await api.post<Task>(path(ROUTES.tasksPostUpdate, { id: task.id }));
    if (updated?.id) useDashed.getState().apply({ t: 'task', task: updated });
    useDashed.getState().toast('success', `Posted the latest update on ${task.title} to Notion.`);
  } catch (err) {
    useDashed.getState().toast('error', `The update was not posted to Notion. ${errorText(err)}`);
  }
}

/**
 * Delete a task (2026-12-04). A Notion task goes to Notion's trash, where it can be restored for 30 days; a Dashed-only
 * task is removed. Dashed refuses while an agent is still working on it. Returns true when it went.
 */
async function removeTask(task: Task, quiet = false): Promise<boolean> {
  try {
    await api.del(path(ROUTES.tasksRemove, { id: task.id }));
    forgetTask(task.id);
    const st = useDashed.getState();
    st.apply({ t: 'tasks', tasks: st.tasks.filter((t) => t.id !== task.id) });
    if (!quiet) {
      st.toast('success', task.source === 'notion' ? `Moved ${task.title} to the Notion trash. You can restore it there for 30 days.` : `Deleted ${task.title}.`);
    }
    return true;
  } catch (err) {
    useDashed.getState().toast('error', `${task.title} was not deleted. ${errorText(err)}`);
    return false;
  }
}

function openComposer(task: Task, agentId: string): void {
  const u = task.update;
  const prompt = u?.suggestedPrompt && (!u.suggestedAgent || u.suggestedAgent === agentId) ? u.suggestedPrompt : taskPrompt(task);
  useDashed.getState().openRunComposer({ agentId, taskId: task.id, prompt, fromText: true, ...(task.folder ? { folder: task.folder } : {}) });
}

// ---------------------------------------------------------------- popover and menus

/** Arrow keys, Home and End move between [data-opt] items. */
function roveKeys(e: KeyboardEvent<HTMLElement>): void {
  const k = e.key;
  if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return;
  if ((k === 'Home' || k === 'End') && (e.target as HTMLElement).tagName === 'INPUT') return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-opt]')).filter((el) => !(el instanceof HTMLButtonElement && el.disabled));
  if (!items.length) return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const n =
    k === 'Home'
      ? 0
      : k === 'End'
        ? items.length - 1
        : i === -1
          ? k === 'ArrowDown'
            ? 0
            : items.length - 1
          : k === 'ArrowDown'
            ? (i + 1) % items.length
            : (i - 1 + items.length) % items.length;
  items[n]?.focus();
}

/**
 * A small panel anchored to a button, drawn in a portal with fixed positioning so scrolling columns
 * never clip it. Escape or a click outside closes it and focus returns to the button.
 */
function Popover({
  anchor,
  open,
  onClose,
  label,
  width = 288,
  children,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  label: string;
  width?: number;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number; up: boolean } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) {
      setPlace(null);
      return;
    }
    const measure = () => {
      const r = anchor.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      const below = vh - r.bottom - 16;
      const above = r.top - 16;
      const up = below < 300 && above > below;
      const left = Math.max(12, Math.min(r.right - width, vw - width - 12));
      setPlace(
        up
          ? { left, bottom: vh - r.top + 6, maxHeight: Math.max(160, Math.min(460, above - 6)), up }
          : { left, top: r.bottom + 6, maxHeight: Math.max(160, Math.min(460, below - 6)), up },
      );
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, anchor, width]);

  useEffect(() => {
    if (!open) return;
    const backToAnchor = () => {
      const el = anchor?.matches('button, a') ? anchor : anchor?.querySelector<HTMLElement>('button, a');
      el?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (panel.current?.contains(t) || anchor?.contains(t))) return;
      closeRef.current();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        backToAnchor();
      } else if (e.key === 'Tab' && panel.current?.contains(document.activeElement)) {
        e.preventDefault();
        closeRef.current();
        backToAnchor();
      }
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    const raf = requestAnimationFrame(() => {
      const root = panel.current;
      const first =
        root?.querySelector<HTMLElement>('[data-autofocus]') ??
        root?.querySelector<HTMLElement>('[aria-checked="true"][data-opt], [aria-current="true"][data-opt]') ??
        root?.querySelector<HTMLElement>('[data-opt]:not(:disabled)');
      first?.focus();
    });
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(raf);
      // Picking an item closes the panel and takes the focused item with it: put focus back on the
      // button, unless something else (such as the run composer) has already taken it.
      const active = document.activeElement;
      if (anchor?.isConnected && (!active || active === document.body)) backToAnchor();
    };
  }, [open, anchor]);

  if (!open || !place) return null;
  return createPortal(
    <motion.div
      ref={panel}
      role="dialog"
      aria-label={label}
      className="vw-pop"
      style={{ left: place.left, top: place.top, bottom: place.bottom, width, maxHeight: place.maxHeight }}
      initial={{ opacity: 0, y: place.up ? 6 : -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING}
    >
      {children}
    </motion.div>,
    document.body,
  );
}

function AgentPicker({
  agents,
  current,
  suggested,
  heading,
  onPick,
  allowNone,
}: {
  agents: AgentDef[];
  current?: string;
  suggested?: string;
  heading: string;
  onPick: (agent: AgentDef | null) => void;
  allowNone?: boolean;
}) {
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return agents
      .filter((a) => !ql || `${a.name} ${a.role}`.toLowerCase().includes(ql))
      .sort((a, b) => Number(b.id === suggested) - Number(a.id === suggested) || a.name.localeCompare(b.name));
  }, [agents, q, suggested]);
  return (
    <div className="vw-pick" onKeyDown={roveKeys}>
      <div className="vw-menu__label">{heading}</div>
      {agents.length > 6 ? (
        <label className="vw-search vw-search--block">
          <Search aria-hidden />
          <input
            className="input"
            type="search"
            placeholder="Find an agent"
            aria-label="Find an agent"
            value={q}
            data-autofocus
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && list[0]) {
                e.preventDefault();
                onPick(list[0]);
              }
            }}
          />
        </label>
      ) : null}
      <div className="vw-pick__list">
        {list.map((a) => (
          <button
            key={a.id}
            type="button"
            data-opt
            className="vw-menu__item vw-menu__item--agent"
            aria-current={a.id === current ? 'true' : undefined}
            onClick={() => onPick(a)}
          >
            <AgentAvatar agent={a} size={28} />
            <span className="vw-menu__text">
              <span className="vw-menu__name">{a.name}</span>
              <span className="vw-menu__meta">{a.role}</span>
            </span>
            {a.id === suggested ? <Badge tone="accent">Suggested</Badge> : null}
            {a.id === current ? <Check className="vw-menu__check" aria-label="Assigned now" /> : null}
          </button>
        ))}
        {!list.length ? <p className="vw-pop__empty">No agent matches that.</p> : null}
      </div>
      {allowNone && current ? (
        <>
          <div className="vw-menu__sep" role="separator" />
          <button type="button" data-opt className="vw-menu__item" onClick={() => onPick(null)}>
            <X aria-hidden />
            <span className="vw-menu__text">Remove the agent</span>
          </button>
        </>
      ) : null}
    </div>
  );
}

/**
 * The assigned agent's avatar. While the bus says it was just assigned (`pulse` is above 0, which lasts
 * a moment only) it pops in with a ring in the agent's colour. The key is the agent alone, so the pulse
 * running out never remounts it, and a later remount (another column, list view) does not replay it.
 */
function AssignedAvatar({ agent, pulse }: { agent: AgentDef; pulse: number }) {
  return (
    <motion.span
      key={agent.id}
      className="fx-pop"
      style={cssVar('--fx-c', 'var(--live)')}
      initial={pulse > 0 ? { scale: 0.4, opacity: 0 } : false}
      animate={{ scale: 1, opacity: 1 }}
      transition={GLIDE}
    >
      <AgentAvatar agent={agent} size={28} />
      {pulse > 0 ? <span className="fx-pop__ring" aria-hidden /> : null}
    </motion.span>
  );
}

function AssignControl({ task, agent, agents, pulse = 0 }: { task: Task; agent?: AgentDef; agents: AgentDef[]; pulse?: number }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={setAnchor}
        type="button"
        className="vw-assign"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={agent ? `Assigned to ${agent.name}. Change the agent` : 'Assign an agent'}
        onClick={() => setOpen((v) => !v)}
      >
        {agent ? (
          <AssignedAvatar agent={agent} pulse={pulse} />
        ) : (
          <span className="vw-assign__empty" aria-hidden>
            <UserPlus />
          </span>
        )}
        <span className="vw-assign__name">{agent ? agent.name : 'Assign'}</span>
        <ChevronDown className="vw-assign__chev" aria-hidden />
      </button>
      <Popover anchor={anchor} open={open} onClose={close} label={`Assign an agent to ${task.title}`}>
        <AgentPicker
          agents={agents}
          current={task.agentId}
          suggested={task.update?.suggestedAgent}
          heading="Assign to"
          allowNone
          onPick={(a) => {
            close();
            assignTask(task, a);
          }}
        />
      </Popover>
    </>
  );
}

function RunControl({ task, agents }: { task: Task; agents: AgentDef[] }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const target = agents.find((a) => a.id === (task.agentId ?? task.update?.suggestedAgent));
  return (
    <>
      <Button
        ref={setAnchor}
        variant="quiet"
        icon={Play}
        className="vw-runbtn"
        aria-label={target ? `Run ${target.name} on ${task.title}` : `Run an agent on ${task.title}`}
        aria-haspopup={target ? undefined : 'dialog'}
        aria-expanded={target ? undefined : open}
        onClick={() => (target ? openComposer(task, target.id) : setOpen((v) => !v))}
      >
        Run
      </Button>
      <Popover anchor={anchor} open={open} onClose={close} label={`Choose an agent to run on ${task.title}`}>
        <AgentPicker
          agents={agents}
          suggested={task.update?.suggestedAgent}
          heading="Run with"
          onPick={(a) => {
            close();
            if (a) openComposer(task, a.id);
          }}
        />
      </Popover>
    </>
  );
}

/** A paperclip and how many files a task has. Nothing shows when it has none. */
function AttachCount({ task }: { task: Task }) {
  const n = task.attachments?.length ?? 0;
  if (!n) return null;
  return (
    <span className="attach-count" title={`${fileCountLabel(n)} attached`}>
      <Paperclip aria-hidden />
      <span className="num">{n}</span>
      <span className="fx-sr">{fileCountLabel(n)} attached</span>
    </span>
  );
}

function TaskMenu({ task, showMove = true }: { task: Task; showMove?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    setConfirmDel(false);
  }, []);
  const isNotion = task.source === 'notion';
  const linked = useNotionLinked();
  const { statuses } = useTaskLists();
  const current = statusOf(task, statuses);
  const posted = task.update?.postedToNotion;
  const postBlocked = !isNotion ? 'This task is kept in Dashed only.' : !task.update ? 'The Chief of Staff has not written an update yet.' : undefined;
  return (
    <>
      <span ref={setAnchor} className="vw-anchor">
        <IconButton
          icon={MoreHorizontal}
          label={`More actions for ${task.title}`}
          aria-haspopup="menu"
          aria-expanded={open}
          data-focus-key={`menu:${task.id}`}
          onClick={() => setOpen((v) => !v)}
        />
      </span>
      <Popover anchor={anchor} open={open} onClose={close} label={`Actions for ${task.title}`} width={300}>
        <div role="menu" aria-label={`Actions for ${task.title}`} onKeyDown={roveKeys}>
          <button
            type="button"
            role="menuitem"
            data-opt
            className="vw-menu__item"
            onClick={() => {
              close();
              useDashed.getState().openTaskForm({ taskId: task.id, returnTo: `menu:${task.id}` });
            }}
          >
            <Pencil aria-hidden />
            <span className="vw-menu__text">
              <span className="vw-menu__name">Edit task</span>
              <span className="vw-menu__meta">Change the title, status, dates, notes and more.</span>
            </span>
          </button>
          {showMove ? (
            <>
              <div className="vw-menu__sep" role="separator" />
              <div role="group" aria-labelledby={`move-${task.id}`}>
                <div className="vw-menu__label" id={`move-${task.id}`} aria-hidden>
                  Move to
                </div>
                {statuses.map((s) => {
                  const on = current?.id === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={on}
                      data-opt
                      className="vw-menu__item"
                      onClick={() => {
                        close();
                        moveTask(task, s);
                      }}
                    >
                      <span className="vw-dot" style={cssVar('--c', statusColor(s.role))} aria-hidden />
                      <span className="vw-menu__text">{s.label}</span>
                      {on ? <Check className="vw-menu__check" aria-hidden /> : null}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
          <div className="vw-menu__sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            data-opt
            className="vw-menu__item"
            onClick={() => {
              close();
              useDashed.getState().openTaskForm({ taskId: task.id, files: true, returnTo: `menu:${task.id}` });
            }}
          >
            <Paperclip aria-hidden />
            <span className="vw-menu__text">
              <span className="vw-menu__name">Task files</span>
              <span className="vw-menu__meta">{task.attachments?.length ? `${fileCountLabel(task.attachments.length)} attached. Add or remove files.` : 'Attach files to this task.'}</span>
            </span>
          </button>
          {linked || isNotion ? (
            <button
              type="button"
              role="menuitem"
              data-opt
              className="vw-menu__item"
              disabled={!!postBlocked}
              onClick={() => {
                close();
                void postUpdate(task);
              }}
            >
              <Send aria-hidden />
              <span className="vw-menu__text">
                <span className="vw-menu__name">Post update to Notion</span>
                <span className="vw-menu__meta">
                  {postBlocked ?? (posted ? `Last posted ${timeAgo(posted)}.` : 'Adds the Chief of Staff update as a comment on the page.')}
                </span>
              </span>
            </button>
          ) : null}
          {task.url ? (
            <a role="menuitem" data-opt className="vw-menu__item" href={task.url} target="_blank" rel="noreferrer noopener" onClick={close}>
              <ExternalLink aria-hidden />
              <span className="vw-menu__text">Open in Notion</span>
            </a>
          ) : null}
          <div className="vw-menu__sep" role="separator" />
          {confirmDel ? (
            <div className="vw-del" role="group" aria-label={`Delete ${task.title}?`}>
              <span className="vw-del__q">Delete this task?</span>
              <span className="vw-del__note">
                {isNotion ? 'It moves to the Notion trash. You can restore it there for 30 days.' : 'It is kept in Dashed only, so it is removed for good.'}
              </span>
              <span className="vw-del__btns">
                <Button
                  size="sm"
                  variant="danger"
                  icon={Trash2}
                  data-opt
                  autoFocus
                  onClick={() => {
                    close();
                    void removeTask(task);
                  }}
                >
                  Delete
                </Button>
                <Button size="sm" variant="quiet" data-opt onClick={() => setConfirmDel(false)}>
                  Cancel
                </Button>
              </span>
            </div>
          ) : (
            <button type="button" role="menuitem" data-opt className="vw-menu__item vw-menu__item--danger" onClick={() => setConfirmDel(true)}>
              <Trash2 aria-hidden />
              <span className="vw-menu__text">
                <span className="vw-menu__name">Delete task</span>
                <span className="vw-menu__meta">{isNotion ? 'Moves it to the Notion trash.' : 'Removes it from Dashed.'}</span>
              </span>
            </button>
          )}
        </div>
      </Popover>
    </>
  );
}

// ---------------------------------------------------------------- card pieces

function ChiefUpdate({ update, compact }: { update: TaskUpdate; compact?: boolean }) {
  const waiting = update.waitingOn && update.waitingOn !== 'nobody' ? update.waitingOn : undefined;
  const days = waiting ? daysSince(update.waitingSince) : undefined;
  const merged = WAITING_STATES.has(update.state) && days !== undefined;
  return (
    <div className={cx('vw-chief', compact && 'vw-chief--compact')}>
      <div className="vw-chief__row">
        {merged && days !== undefined ? (
          <Swap k={update.state}>
            <Badge tone={dayTone(days)} dot>
              {TASK_STATE_LABEL[update.state]} · {dayText(days)}
            </Badge>
          </Swap>
        ) : (
          <>
            <Swap k={update.state}>
              <Badge tone={TASK_STATE_TONE[update.state] ?? 'neutral'} dot>
                {TASK_STATE_LABEL[update.state] ?? 'Updated'}
              </Badge>
            </Swap>
            {waiting ? (
              <span className={cx('vw-days', days !== undefined && `vw-days--${dayTone(days)}`)}>{waitSentence(WAITING_LABEL[waiting], days)}</span>
            ) : null}
          </>
        )}
      </div>
      {!compact && update.whereItIs ? (
        <p>
          <span className="vw-chief__k">Where it is:</span> {update.whereItIs}
        </p>
      ) : null}
      {update.nextStep ? (
        <p>
          <span className="vw-chief__k">Next:</span> {update.nextStep}
        </p>
      ) : null}
    </div>
  );
}

function Progress({ value }: { value: number }) {
  const p = Math.max(0, Math.min(1, value > 1 ? value / 100 : value));
  const pct = Math.round(p * 100);
  return (
    <div className="vw-progress">
      <span className="vw-progress__track" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <motion.span
          className={cx('vw-progress__fill', p >= 1 && 'vw-progress__fill--done')}
          style={{ originX: 0 }}
          initial={false}
          animate={{ scaleX: p }}
          transition={SPRING_SOFT}
        />
      </span>
      <span className="vw-progress__num num">{pct}%</span>
    </div>
  );
}

function DueText({ task }: { task: Task }) {
  const due = task.due ? dueInfo(task.due, isDone(task)) : null;
  if (!due) return null;
  return (
    <span className={cx('vw-due', `vw-due--${due.tone}`)}>
      <CalendarDays aria-hidden />
      {due.text}
    </span>
  );
}

/** The status of a task as a picker: a menu of your statuses that moves the task. Quiet pill, 44 px to touch. */
function StatusSelect({ task, compact }: { task: Task; compact?: boolean }) {
  const { statuses } = useTaskLists();
  const cur = statusOf(task, statuses);
  const role = cur?.role ?? taskRole(task);
  return (
    <span className={cx('vw-status-select', compact && 'vw-status-select--compact')} style={cssVar('--c', statusColor(role))}>
      <Select
        wrapClassName="sel--auto"
        className="vw-status-field"
        variant={compact ? 'inline' : 'pill'}
        value={cur?.id ?? task.status}
        aria-label={`Status of ${task.title}`}
        onChange={(v) => {
          const def = statuses.find((s) => s.id === v);
          if (def) moveTask(task, def);
        }}
        searchable={false}
        leading={
          <PopOnChange k={task.status} scope={task.id}>
            <span className="vw-dot" />
          </PopOnChange>
        }
        options={[
          ...(!cur ? [{ value: task.status, label: task.status || 'No status', disabled: true, muted: true, title: 'Not in your list' }] : []),
          ...statuses.map((s) => ({ value: s.id, label: s.label, icon: <span className="vw-dot" style={cssVar('--c', statusColor(s.role))} /> })),
        ]}
      />
    </span>
  );
}

/** The category of a task. One that is no longer in the person's list still shows, quietly, with a tooltip. */
function CategoryText({ task, className }: { task: Task; className?: string }) {
  if (!task.category) return null;
  const legacy = !task.categoryId;
  return (
    <span className={cx(className, legacy && 'vw-legacy')} title={legacy ? 'Not in your list' : undefined}>
      {task.category}
    </span>
  );
}

/** The priority of a task as a picker, so it changes without opening the editor. */
function PriorityPick({ task }: { task: Task }) {
  const { priorities } = useTaskLists();
  if (!priorities.length && !task.priority) return null;
  const known = !task.priority || !!task.priorityId;
  return (
    <span className="vw-chip-select" data-tone={task.priority ? priorityTone(task.priority) : 'none'}>
      <Select
        wrapClassName="sel--auto"
        className="vw-chip-field"
        value={task.priorityId ?? (known ? '' : '__shown')}
        aria-label={`Priority of ${task.title}`}
        placeholder="Priority"
        searchable={false}
        menuMinWidth={200}
        onChange={(v) => {
          if (v === '__shown') return;
          const def = priorities.find((p) => p.id === v);
          setPriority(task, v, def?.label);
        }}
        options={[
          ...(!known ? [{ value: '__shown', label: task.priority ?? '', disabled: true, muted: true, title: 'Not in your list' }] : []),
          { value: '', label: 'No priority' },
          ...priorities.map((p) => ({ value: p.id, label: p.label })),
        ]}
      />
    </span>
  );
}

// ---------------------------------------------------------------- board

interface CardFx {
  /** The bus said this task was just created. */
  fresh: boolean;
  /** How many times the bus has said an agent was assigned to this task. */
  pulse: number;
  /** The agent with a live run on this task, if any. */
  liveAgentId?: string;
}

/**
 * Moving a card with a finger or a pen. A mouse keeps the browser's own drag (it also lets a card land on an agent on
 * the Floor); touch and pen have no such drag, so the grip on the card follows the pointer, the column under it lights
 * up, and on release the card settles with a spring (or snaps back when it was not over a column). The card menu's
 * "Move to" is the way that needs no pointer at all.
 */
function useGripDrag(task: Task) {
  const cardRef = useRef<HTMLElement | null>(null);
  const [active, setActive] = useState(false);
  const state = useRef<{ x: number; y: number; over: HTMLElement | null } | null>(null);

  const columnAt = (x: number, y: number): HTMLElement | null => {
    for (const el of document.elementsFromPoint(x, y)) {
      const col = (el as HTMLElement).closest?.('[data-col]') as HTMLElement | null;
      if (col) return col;
    }
    return null;
  };
  const lightUp = (col: HTMLElement | null) => {
    const s = state.current;
    if (!s || s.over === col) return;
    s.over?.classList.remove('vw-col--over');
    col?.classList.add('vw-col--over');
    s.over = col;
  };
  const settle = (to: { x: number; y: number }) => {
    const el = cardRef.current;
    if (!el) return;
    if (motionReduced()) {
      el.style.transform = '';
      return;
    }
    void animate(el, to, { type: 'spring', stiffness: 380, damping: 32 }).then(() => {
      el.style.transform = '';
    });
  };

  const gripProps = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      state.current = { x: e.clientX, y: e.clientY, over: null };
      setActive(true);
      announce(`Picked up ${task.title}. Move it over a column and let go.`);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const s = state.current;
      const el = cardRef.current;
      if (!s || !el) return;
      el.style.transform = `translate(${e.clientX - s.x}px, ${e.clientY - s.y}px)`;
      lightUp(columnAt(e.clientX, e.clientY));
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const s = state.current;
      const el = cardRef.current;
      if (!s || !el) return;
      const col = columnAt(e.clientX, e.clientY);
      lightUp(null);
      state.current = null;
      setActive(false);
      const key = col?.getAttribute('data-col');
      const statuses = useDashed.getState().settings?.taskStatuses ?? DEFAULT_TASK_STATUSES;
      const def = key ? statuses.find((x) => x.id === key) : undefined;
      if (def) {
        // The card is about to be re-rendered in its new column: drop the transform, the layout animation carries it.
        el.style.transform = '';
        moveTask(task, def);
      } else {
        announce(`${task.title} stayed where it was.`);
        settle({ x: 0, y: 0 });
      }
    },
    onPointerCancel: () => {
      lightUp(null);
      state.current = null;
      setActive(false);
      settle({ x: 0, y: 0 });
    },
  };
  return { cardRef, active, gripProps, ghost: null as ReactNode };
}

/**
 * What the pointer carries while a card is dragged with a mouse: a clone of the card, lifted with a shadow and a small
 * tilt (flat when you ask for reduced motion). The card itself stays behind, dimmed, so you can see where it came from.
 */
function liftDragImage(e: DragEvent<HTMLElement>): void {
  const src = e.currentTarget;
  const dt = e.dataTransfer;
  if (!dt || typeof dt.setDragImage !== 'function') return;
  const r = src.getBoundingClientRect();
  const clone = src.cloneNode(true) as HTMLElement;
  clone.removeAttribute('id');
  clone.classList.add('vw-task--ghost');
  if (motionReduced()) clone.classList.add('is-flat');
  clone.style.width = `${r.width}px`;
  clone.style.position = 'fixed';
  clone.style.top = '-1000px';
  clone.style.left = '-1000px';
  clone.setAttribute('aria-hidden', 'true');
  document.body.appendChild(clone);
  dt.setDragImage(clone, Math.max(0, e.clientX - r.left), Math.max(0, e.clientY - r.top));
  // The browser has taken its picture by the next frame.
  window.setTimeout(() => clone.remove(), 0);
}

const TaskCard = memo(function TaskCard({ task, agents, intro, index, setSize, fresh, pulse, liveAgentId }: { task: Task; agents: AgentDef[]; intro: boolean; index: number; setSize: number } & CardFx) {
  const [dragging, setDragging] = useState(false);
  const linked = useNotionLinked();
  const grip = useGripDrag(task);
  const picked = useTaskSelection((st) => st.ids.has(task.id));
  const togglePick = useTaskSelection((st) => st.toggle);
  const titleId = useId();
  const agent = task.agentId ? agents.find((a) => a.id === task.agentId) : undefined;
  const liveAgent = liveAgentId ? agents.find((a) => a.id === liveAgentId) : undefined;
  const delay = intro ? Math.min(index, 10) * 0.04 : 0;

  const cardRef = grip.cardRef;
  const anchor = useFxAnchor<HTMLElement>(`task:${task.id}`);
  const setCard = useCallback(
    (el: HTMLElement | null) => {
      cardRef.current = el;
      const off = anchor(el);
      return () => {
        cardRef.current = null;
        if (typeof off === 'function') off();
      };
    },
    [anchor, cardRef],
  );

  // A task the bus just created materialises (scale 0.94 to 1, rise 8 px, fade in); reduced motion fades only.
  useEffect(() => {
    const el = cardRef.current;
    if (!fresh || !el) return;
    const from = MATERIALISE.initial;
    const c = motionReduced()
      ? animate(el, { opacity: [0, 1] }, { duration: 0.25, ease: 'linear' })
      : animate(el, { opacity: [from.opacity, 1], scale: [from.scale, 1], y: [from.y, 0] }, GLIDE);
    return () => c.stop();
  }, [fresh]);

  return (
    <motion.div
      layout="position"
      data-win-key={task.id}
      initial={intro ? { opacity: 0, y: 10 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ layout: SPRING, opacity: { duration: 0.3, delay }, y: { ...SPRING, delay } }}
    >
      <article
        ref={setCard}
        className={cx('vw-task', 'fx-task', (dragging || grip.active) && 'vw-task--dragging', dragging && !grip.active && 'vw-task--lifted', isDone(task) && 'vw-task--done', picked && 'is-picked')}
        data-kn-row="focus"
        tabIndex={-1}
        draggable
        aria-labelledby={titleId}
        aria-posinset={index + 1}
        aria-setsize={setSize}
        onDragStart={(e) => {
          setTaskDrag(e, task);
          liftDragImage(e);
          setDragging(true);
          setDragPin(task.id);
        }}
        onDragEnd={() => {
          setDragging(false);
          setDragPin(null);
        }}
      >
        {liveAgent ? <LiveRing color="var(--live)" shape="card" /> : null}
        {fresh ? <span className="fx-sweep" aria-hidden /> : null}
        <button type="button" className="vw-grip" aria-hidden tabIndex={-1} title="Drag to another column" {...grip.gripProps}>
          <GripVertical aria-hidden />
        </button>
        <div className="vw-task__top">
          <PriorityPick task={task} />
          <CategoryText task={task} className="vw-task__dept" />
          <DueText task={task} />
          {linked && task.source === 'local' ? <Badge>Dashed only</Badge> : null}
          <AttachCount task={task} />
        </div>
        <h3 id={titleId} className="vw-task__title">
          <button type="button" className="vw-task__titlebtn" data-focus-key={`title:${task.id}`} onClick={() => useDashed.getState().openTaskForm({ taskId: task.id, returnTo: `title:${task.id}` })} title="Edit this task">
            {task.title}
          </button>
        </h3>
        <div className="vw-task__status">
          <StatusSelect task={task} compact />
        </div>
        {typeof task.progress === 'number' ? <Progress value={task.progress} /> : null}
        {task.update ? <ChiefUpdate update={task.update} /> : null}
        <ResultMark task={task} />
        <div className="vw-task__foot">
          <AssignControl task={task} agent={agent} agents={agents} pulse={pulse} />
          <span className="vw-spacer" />
          <RunControl task={task} agents={agents} />
          <TaskMenu task={task} />
        </div>
        <SelectBox className="sel-check--reveal vw-task__check" checked={picked} onChange={() => togglePick(task.id)} label={`Select ${task.title}`} />
      </article>
      {grip.ghost}
    </motion.div>
  );
});

function useColumnDrop(def: TaskStatusDef | undefined) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  useEffect(() => {
    if (!over) return;
    const reset = () => {
      depth.current = 0;
      setOver(false);
    };
    window.addEventListener('dragend', reset);
    window.addEventListener('drop', reset);
    return () => {
      window.removeEventListener('dragend', reset);
      window.removeEventListener('drop', reset);
    };
  }, [over]);
  if (!def) return { over: false, handlers: {} };
  const handlers = {
    onDragEnter: (e: DragEvent<HTMLElement>) => {
      if (!hasTaskDrag(e)) return;
      depth.current += 1;
      setOver(true);
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!hasTaskDrag(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setOver(false);
    },
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!hasTaskDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      depth.current = 0;
      setOver(false);
      const id = e.dataTransfer.getData(TASK_DRAG_TYPE);
      if (!id) return;
      e.preventDefault();
      const task = useDashed.getState().tasks.find((t) => t.id === id);
      if (task) moveTask(task, def);
    },
  };
  return { over, handlers };
}

/** What the bus and the run list say about the tasks on screen. */
interface BoardFx {
  fresh: ReadonlySet<string>;
  assigned: ReadonlyMap<string, number>;
  liveBy: ReadonlyMap<string, string>;
}

function Column({
  col,
  tasks,
  agents,
  intro,
  fx,
  collapsed,
  onToggle,
}: {
  col: ColumnDef;
  tasks: Task[];
  agents: AgentDef[];
  intro: boolean;
  fx: BoardFx;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const headId = useId();
  const status = col.label;
  const { over, handlers } = useColumnDrop(col.def);
  const color = cssVar('--c', statusColor(col.role));
  // Only the cards near the visible part of the column are drawn (PERF-01); spacers stand in for the rest. One tab stop per column.
  const keys = useMemo(() => tasks.map((t) => t.id), [tasks]);
  const win = useWindowedList({ keys, estimate: 148, gap: 'css' });
  useRovingCards(win.el);
  const cards: ReactNode[] = [];
  for (const seg of win.segments) {
    if (seg.pad) cards.push(<div key={`pad:${seg.start}`} className="vw-win-pad" style={{ height: seg.pad }} aria-hidden />);
    for (let i = seg.start; i < seg.end; i++) {
      const t = tasks[i];
      cards.push(
        <TaskCard
          key={t.id}
          task={t}
          agents={agents}
          intro={intro}
          index={i}
          setSize={tasks.length}
          fresh={fx.fresh.has(t.id)}
          pulse={fx.assigned.get(t.id) ?? 0}
          liveAgentId={fx.liveBy.get(t.id)}
        />,
      );
    }
  }
  if (win.tail) cards.push(<div key="pad:tail" className="vw-win-pad" style={{ height: win.tail }} aria-hidden />);
  if (collapsed) {
    return (
      <section className={cx('vw-col', 'vw-col--collapsed', over && 'vw-col--over')} aria-label={`${status}, ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`} data-col={col.key} {...handlers}>
        <button type="button" className="vw-col__toggle" data-focus-key={`col:${col.key}`} aria-expanded={false} onClick={onToggle} title={`Show the ${status.toLowerCase()} tasks`}>
          <span className="vw-dot" style={color} aria-hidden />
          <span className="vw-col__name">{status}</span>
          <span className="vw-col__count num">
            <RollNumber value={tasks.length} />
          </span>
          <ChevronDown aria-hidden />
        </button>
      </section>
    );
  }
  return (
    <section className={cx('vw-col', !tasks.length && 'vw-col--empty', over && 'vw-col--over')} aria-labelledby={headId} data-col={col.key} {...handlers}>
      <header className="vw-col__head">
        <span className="vw-dot" style={color} aria-hidden />
        <h2 className="vw-col__name" id={headId} tabIndex={-1} data-focus-key={`col:${col.key}`}>
          {status}
        </h2>
        <span className="vw-col__count num">
          <RollNumber value={tasks.length} />
        </span>
        {onToggle ? <IconButton icon={ChevronUp} label={`Collapse ${status}`} className="vw-col__collapse" aria-expanded onClick={onToggle} /> : null}
      </header>
      <motion.div layoutScroll ref={win.setScroll} onKeyDown={win.onKeyDown} className="vw-col__body">
        {tasks.length ? (
          cards
        ) : (
          <div className="vw-col__empty">{col.def ? 'No tasks here. Drag a card here to move it.' : 'No tasks here.'}</div>
        )}
      </motion.div>
    </section>
  );
}

/** A board column: one of your statuses, or a status a Notion task carries that is not in your list (it cannot be dropped on). */
interface ColumnDef {
  key: string;
  label: string;
  role: StatusRole;
  def?: TaskStatusDef;
}

/** The columns in your order, open statuses first, then statuses only a task carries, then the done ones. */
function groupByStatus(tasks: Task[], statuses: readonly TaskStatusDef[]): { col: ColumnDef; tasks: Task[] }[] {
  const known = new Set(statuses.map((s) => s.id));
  const keyOf = (t: Task) => (t.statusId && known.has(t.statusId) ? t.statusId : `x:${t.status}`);
  const extra = new Map<string, ColumnDef>();
  for (const t of tasks) {
    const k = keyOf(t);
    if (k.startsWith('x:') && !extra.has(k)) extra.set(k, { key: k, label: t.status || 'No status', role: taskRole(t) });
  }
  const mine = (done: boolean): ColumnDef[] =>
    statuses.filter((s) => (s.role === 'done') === done).map((s) => ({ key: s.id, label: s.label, role: s.role, def: s }));
  const order = [...mine(false), ...[...extra.values()].sort((a, b) => a.label.localeCompare(b.label)), ...mine(true)];
  const map = new Map<string, Task[]>(order.map((c) => [c.key, []]));
  for (const t of tasks) map.get(keyOf(t))?.push(t);
  for (const list of map.values()) list.sort(compareTasks);
  return order.map((col) => ({ col, tasks: map.get(col.key) ?? [] }));
}

function Board({ tasks, agents, intro, fx }: { tasks: Task[]; agents: AgentDef[]; intro: boolean; fx: BoardFx }) {
  const [showDone, setShowDone] = useStored<boolean>('dashed.tasks.showCompleted', false);
  const { statuses } = useTaskLists();
  const columns = useMemo(() => groupByStatus(tasks, statuses), [tasks, statuses]);
  const firstDone = columns.find((c) => c.col.role === 'done')?.col.key;
  return (
    // The lane scrolls sideways inside itself (snap per column); it takes focus so the arrow keys scroll it too.
    <motion.div layoutScroll className="vw-board" role="region" aria-label="Task board. Scroll sideways for more columns." tabIndex={0}>
      {columns.map((c) => (
        <Column
          key={c.col.key}
          col={c.col}
          tasks={c.tasks}
          agents={agents}
          intro={intro}
          fx={fx}
          collapsed={c.col.role === 'done' && !showDone}
          onToggle={c.col.key === firstDone ? () => setShowDone(!showDone) : undefined}
        />
      ))}
    </motion.div>
  );
}

// ---------------------------------------------------------------- table

type SortKey = 'title' | 'status' | 'waiting' | 'due';

function compareBy(a: Task, b: Task, key: SortKey, rank: ReadonlyMap<string, number>): number {
  switch (key) {
    case 'title':
      return a.title.localeCompare(b.title);
    case 'status':
      return (rank.get(a.statusId ?? '') ?? 99) - (rank.get(b.statusId ?? '') ?? 99);
    case 'waiting':
      return (waitDays(b) ?? -1) - (waitDays(a) ?? -1);
    case 'due':
      return dueKey(a) - dueKey(b);
  }
}

const TaskRow = memo(function TaskRow({ task, agents, fresh, pulse, rowIndex }: { task: Task; agents: AgentDef[]; fresh: boolean; pulse: number; rowIndex: number }) {
  const agent = task.agentId ? agents.find((a) => a.id === task.agentId) : undefined;
  const picked = useTaskSelection((st) => st.ids.has(task.id));
  const togglePick = useTaskSelection((st) => st.toggle);
  const days = waitDays(task);
  const linked = useNotionLinked();
  return (
    <tr
      ref={useFxAnchor<HTMLTableRowElement>(`task:${task.id}`)}
      draggable
      data-win-key={task.id}
      aria-rowindex={rowIndex}
      onDragStart={(e) => {
        setTaskDrag(e, task);
        setDragPin(task.id);
      }}
      onDragEnd={() => setDragPin(null)}
      className={cx(isDone(task) && 'vw-tt__done', fresh && 'fx-row-in', picked && 'is-picked')}
      data-kn-row="focus"
      tabIndex={-1}
    >
      <td className="c-sel">
        <SelectBox checked={picked} onChange={() => togglePick(task.id)} label={`Select ${task.title}`} />
      </td>
      <td className="c-task">
        <div className="vw-cell-title">
          <button type="button" className="vw-strong vw-task__titlebtn" data-focus-key={`title:${task.id}`} onClick={() => useDashed.getState().openTaskForm({ taskId: task.id, returnTo: `title:${task.id}` })} title="Edit this task">
            {task.title}
          </button>
          <span className="vw-cell-sub">
            <PriorityPick task={task} />
            <CategoryText task={task} />
            {linked && task.source === 'local' ? <Badge>Dashed only</Badge> : null}
            <AttachCount task={task} />
            <ResultMark task={task} />
          </span>
        </div>
      </td>
      <td className="c-status">
        <StatusSelect task={task} />
      </td>
      <td className="c-agent">
        <AssignControl task={task} agent={agent} agents={agents} pulse={pulse} />
      </td>
      <td className="c-update">{task.update ? <ChiefUpdate update={task.update} compact /> : <span className="vw-muted">No update yet</span>}</td>
      <td className="c-wait">
        {days !== undefined ? (
          <span className={cx('vw-days', 'num', `vw-days--${dayTone(days)}`)}>{dayText(days)}</span>
        ) : (
          <span className="vw-muted">None</span>
        )}
      </td>
      <td className="c-progress">{typeof task.progress === 'number' ? <Progress value={task.progress} /> : <span className="vw-muted">Not set</span>}</td>
      <td className="c-due">{task.due ? <DueText task={task} /> : <span className="vw-muted">None</span>}</td>
      <td className="c-actions">
        <div className="vw-row-actions">
          <RunControl task={task} agents={agents} />
          <TaskMenu task={task} showMove={false} />
        </div>
      </td>
    </tr>
  );
});

function TaskTable({ tasks, agents, fx }: { tasks: Task[]; agents: AgentDef[]; fx: BoardFx }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'status', dir: 1 });
  const [showDone, setShowDone] = useStored<boolean>('dashed.tasks.showCompleted', false);
  const { statuses } = useTaskLists();
  const rank = useMemo(() => new Map(statuses.map((s, i) => [s.id, i] as const)), [statuses]);
  const sorted = useMemo(() => [...tasks].sort((a, b) => compareBy(a, b, sort.key, rank) * sort.dir || compareTasks(a, b)), [tasks, sort, rank]);
  const open = sorted.filter((t) => !isDone(t));
  const done = sorted.filter((t) => isDone(t));
  const doneLabel = statuses.filter((s) => s.role === 'done').length === 1 ? (statuses.find((s) => s.role === 'done')?.label ?? 'Done') : 'Done';
  // Grouped by status in the board's order; the sort applies inside each group.
  const groups = useMemo(() => {
    const cols = groupByStatus(open, statuses);
    return cols.map((g) => ({ col: g.col, tasks: g.tasks.filter((t) => open.includes(t)) })).filter((g) => g.tasks.length);
  }, [open, statuses]);

  // The rows as one flat list (a heading row for each status, then its tasks), so the whole list can be windowed (PERF-01).
  const entries = useMemo(() => {
    const out: ({ key: string; kind: 'group'; label: string; role: StatusRole; n: number } | { key: string; kind: 'task'; task: Task })[] = [];
    for (const g of groups) {
      out.push({ key: `group:${g.col.key}`, kind: 'group', label: g.col.label, role: g.col.role, n: g.tasks.length });
      for (const t of g.tasks) out.push({ key: t.id, kind: 'task', task: t });
    }
    if (showDone && done.length) {
      out.push({ key: 'group:finished', kind: 'group', label: doneLabel, role: 'done', n: done.length });
      for (const t of done) out.push({ key: t.id, kind: 'task', task: t });
    }
    return out;
  }, [groups, done, showDone, doneLabel]);
  const keys = useMemo(() => entries.map((e) => e.key), [entries]);
  const win = useWindowedList({ keys, estimate: 76, gap: 0, isRow: (k) => !k.startsWith('group:') });
  useRovingCards(win.el);
  const bodyRows: ReactNode[] = [];
  const padRow = (key: string, h: number) => (
    <tr key={key} className="vw-tt__pad" aria-hidden>
      <td colSpan={9} style={{ height: h }} />
    </tr>
  );
  for (const seg of win.segments) {
    if (seg.pad) bodyRows.push(padRow(`pad:${seg.start}`, seg.pad));
    for (let i = seg.start; i < seg.end; i++) {
      const e = entries[i];
      bodyRows.push(
        e.kind === 'group' ? (
          <tr key={e.key} className="vw-tt__grouprow" data-win-key={e.key} aria-rowindex={i + 2}>
            <th colSpan={9} scope="colgroup">
              <span className="vw-dot" style={cssVar('--c', statusColor(e.role))} aria-hidden />
              {e.label}
              <span className="vw-tt__groupn num">{e.n}</span>
            </th>
          </tr>
        ) : (
          <TaskRow key={e.key} task={e.task} agents={agents} fresh={fx.fresh.has(e.task.id)} pulse={fx.assigned.get(e.task.id) ?? 0} rowIndex={i + 2} />
        ),
      );
    }
  }
  if (win.tail) bodyRows.push(padRow('pad:tail', win.tail));

  const th = (key: SortKey, label: string, className: string) => {
    const active = sort.key === key;
    return (
      <th className={className} aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className="vw-th-sort" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }))}>
          {label}
          {active ? sort.dir === 1 ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden /> : <ArrowUpDown aria-hidden className="vw-th-sort__idle" />}
        </button>
      </th>
    );
  };

  return (
    <div className="vw-table-panel" ref={win.setScroll} onKeyDown={win.onKeyDown}>
      <div className="vw-table-wrap">
        <table className="vw-table vw-tt" aria-rowcount={entries.length + 1}>
          <thead>
            <tr aria-rowindex={1}>
              <th className="c-sel">
                <span className="vw-sr">Select</span>
              </th>
              {th('title', 'Task', 'c-task')}
              {th('status', 'Status', 'c-status')}
              <th className="c-agent">Agent</th>
              <th className="c-update">Chief of Staff update</th>
              {th('waiting', 'Waiting', 'c-wait')}
              <th className="c-progress">Progress</th>
              {th('due', 'Due', 'c-due')}
              <th className="c-actions">
                <span className="vw-sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="vw-tt__group">{bodyRows}</tbody>
        </table>
        {!open.length ? <p className="vw-tt__none">No open tasks match.</p> : null}
      </div>
      {done.length ? (
        <div className="vw-tt__foot">
          <Button variant="ghost" iconRight={showDone ? ChevronUp : ChevronDown} aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
            {showDone ? 'Hide finished tasks' : `Show finished tasks (${done.length})`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- the view

const memory = { query: '', dept: '' };

const NOTION_FIX: Record<'not_shared', { title: string; fix: string; steps: string[] }> = {
  not_shared: {
    title: 'Notion is not shared with Dashed yet',
    fix: 'In Notion, open the source you chose, choose the ••• menu, then Connections, and add your Dashed integration. Then select Check again.',
    steps: [
      'In Notion, open the source you chose in Settings.',
      'Choose the ••• menu, then Connections, and add your Dashed integration.',
      'Come back here and select Check again.',
    ],
  },
};

/** Which tasks have a live run, and with which agent. A string selector, so the board re-renders only when this changes. */
function useLiveByTask(): ReadonlyMap<string, string> {
  const key = useDashed((s) => {
    let k = '';
    for (const r of s.runs) if (r.taskId && isLive(r)) k += `${r.taskId}>${r.agentId} `;
    return k;
  });
  return useMemo(() => {
    const m = new Map<string, string>();
    for (const part of key.split(' ')) {
      const i = part.indexOf('>');
      if (i > 0 && !m.has(part.slice(0, i))) m.set(part.slice(0, i), part.slice(i + 1));
    }
    return m;
  }, [key]);
}

/**
 * The Chief of Staff's per-task suggestions (an agent and a prompt on each task update) as one checklist, so
 * The owner can tick several tasks across the tracker and start them in one go.
 */
function ChiefSuggestionsPanel() {
  const tasks = useDashed((s) => s.tasks);
  const needs = useDashed((s) => s.needs);
  const runs = useDashed((s) => s.runs);
  const [open, setOpen] = useStored<boolean>('dashed.tasks.suggestions', true);
  const all = useMemo(() => updatePicks(tasks, needs, runs), [tasks, needs, runs]);
  const picks = useVisiblePicks(all);
  if (!picks.length) return null;
  return (
    <section className="cp-panel" aria-label="Suggested by the Chief of Staff">
      <div className="cp-panel__head">
        <button type="button" className="cp-panel__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronDown className={cx('chev', open && 'is-open')} aria-hidden />
          Suggested by the Chief of Staff
          <span className="cp-panel__count">{picks.length}</span>
        </button>
        <p className="cp-panel__sub">Tick the tasks you want worked on across the tracker, then start them in one go.</p>
      </div>
      {open ? <ChiefChecklist picks={picks} surface="tasks" /> : null}
    </section>
  );
}

/** The agent a task would run with: the one assigned, or the one the Chief of Staff suggested. */
const agentFor = (t: Task, agents: AgentDef[]): AgentDef | undefined => agents.find((a) => a.id === (t.agentId ?? t.update?.suggestedAgent));

/**
 * The floating bar for the ticked tasks: move them, assign them, or start them. Moves and assignments show one toast
 * with Undo (each task is checked again before it is put back). Starting runs the agents, so it has no Undo.
 */
function TasksBulk({ tasks, agents }: { tasks: Task[]; agents: AgentDef[] }) {
  const ids = useTaskSelection((st) => st.ids);
  const clear = useTaskSelection((st) => st.clear);
  const liveBy = useLiveByTask();
  const [starting, setStarting] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const chosen = useMemo(() => tasks.filter((t) => ids.has(t.id)), [tasks, ids]);
  const deletable = useMemo(() => chosen.filter((t) => !liveBy.has(t.id)), [chosen, liveBy]);
  const notionCount = deletable.filter((t) => t.source === 'notion').length;
  const startable = useMemo(() => chosen.filter((t) => !isDone(t) && !liveBy.has(t.id) && agentFor(t, agents)), [chosen, agents, liveBy]);
  const { statuses } = useTaskLists();

  const moveAll = async (def: TaskStatusDef) => {
    const moved: { id: string; from: string }[] = [];
    for (const t of chosen) {
      if (t.statusId ? t.statusId === def.id : t.status === def.label) continue;
      if (await patchTask(t, { status: def.id }, statusPatch(def))) moved.push({ id: t.id, from: t.status });
    }
    clear();
    if (!moved.length) return;
    useDashed.getState().toast('success', `Moved ${moved.length} ${moved.length === 1 ? 'task' : 'tasks'} to ${def.label}.`, {
      label: 'Undo',
      run: () => moved.forEach((m) => undoMove(m.id, m.from, def.label)),
    });
  };
  const assignAll = async (agent: AgentDef | null) => {
    const changed: { id: string; from: string | undefined }[] = [];
    for (const t of chosen) {
      if ((t.agentId ?? null) === (agent?.id ?? null)) continue;
      if (await patchTask(t, { agentId: agent ? agent.id : null }, { agentId: agent?.id })) changed.push({ id: t.id, from: t.agentId });
    }
    clear();
    if (!changed.length) return;
    useDashed.getState().toast(
      'success',
      agent ? `${agent.name} is assigned to ${changed.length} ${changed.length === 1 ? 'task' : 'tasks'}.` : `${changed.length} ${changed.length === 1 ? 'task has' : 'tasks have'} no agent assigned now.`,
      { label: 'Undo', run: () => changed.forEach((c) => undoAssign(c.id, c.from, agent?.id)) },
    );
  };
  const startAll = async () => {
    if (starting) return;
    setStarting(true);
    let started = 0;
    let failed = 0;
    for (const t of startable) {
      const target = agentFor(t, agents);
      if (!target) continue;
      const run = await startRun({ agentId: target.id, prompt: taskPrompt(t), title: t.title, taskId: t.id, ...(t.folder ? { folder: t.folder } : {}), origin: 'manual', untrustedInput: true }, { quiet: true });
      if (run) started += 1;
      else failed += 1;
    }
    setStarting(false);
    clear();
    const skipped = chosen.length - startable.length;
    const parts = [
      started ? `Started ${started} ${started === 1 ? 'run' : 'runs'}.` : '',
      failed ? `${failed} could not start.` : '',
      skipped ? `${skipped} ${skipped === 1 ? 'task was' : 'tasks were'} left out: no agent yet, already running, or completed.` : '',
    ].filter(Boolean);
    useDashed.getState().toast(failed || !started ? 'error' : 'success', parts.join(' ') || 'Nothing to start.');
  };

  const deleteAll = async () => {
    if (deleting) return;
    setDeleting(true);
    let gone = 0;
    for (const t of deletable) if (await removeTask(t, true)) gone += 1;
    setDeleting(false);
    setConfirmDel(false);
    clear();
    const kept = chosen.length - deletable.length;
    const parts = [
      gone ? `Deleted ${gone} ${gone === 1 ? 'task' : 'tasks'}.` : '',
      gone && notionCount ? 'Notion tasks are in the Notion trash for 30 days.' : '',
      kept ? `${kept} ${kept === 1 ? 'task was' : 'tasks were'} kept because an agent is still working on ${kept === 1 ? 'it' : 'them'}.` : '',
    ].filter(Boolean);
    if (parts.length) useDashed.getState().toast(gone ? 'success' : 'error', parts.join(' '));
  };

  if (confirmDel) {
    return (
      <BulkBar count={ids.size} onClear={() => setConfirmDel(false)} label="Confirm deleting the selected tasks">
        <span className="bulk__ask">
          {`Delete ${deletable.length} ${deletable.length === 1 ? 'task' : 'tasks'}?`}
          {notionCount ? <span className="bulk__ask-note"> Notion tasks go to the Notion trash for 30 days.</span> : null}
        </span>
        <Button variant="danger" size="sm" icon={Trash2} loading={deleting} disabled={!deletable.length} autoFocus onClick={() => void deleteAll()}>
          Delete
        </Button>
        <Button variant="quiet" size="sm" disabled={deleting} onClick={() => setConfirmDel(false)}>
          Cancel
        </Button>
      </BulkBar>
    );
  }

  return (
    <BulkBar count={ids.size} onClear={clear} label="Actions for the selected tasks">
      <Select
        wrapClassName="sel--auto bulk__select"
        aria-label="Move the selected tasks to"
        value=""
        placeholder="Move to"
        disabled={starting}
        searchable={false}
        onChange={(v) => {
          const def = statuses.find((s) => s.id === v);
          if (def) void moveAll(def);
        }}
        options={statuses.map((st) => ({ value: st.id, label: st.label, icon: <span className="vw-dot" style={cssVar('--c', statusColor(st.role))} /> }))}
      />
      <Select
        wrapClassName="sel--auto bulk__select"
        aria-label="Assign the selected tasks to"
        value=""
        placeholder="Assign to"
        disabled={starting}
        searchPlaceholder="Search agents"
        menuMinWidth={260}
        onChange={(v) => {
          if (v === '__none') void assignAll(null);
          else {
            const a = agents.find((x) => x.id === v);
            if (a) void assignAll(a);
          }
        }}
        options={[{ value: '__none', label: 'No agent' }, ...agents.map((a) => ({ value: a.id, label: a.name, keywords: a.role, icon: <AgentAvatar agent={a} size={24} /> }))]}
      />
      <Button variant="primary" size="sm" icon={Play} loading={starting} disabled={!startable.length} onClick={() => void startAll()}>
        <span className="num">{`Start (${startable.length})`}</span>
      </Button>
      <Button variant="ghost" size="sm" icon={Trash2} disabled={starting || !deletable.length} onClick={() => setConfirmDel(true)}>
        <span className="num">{`Delete (${deletable.length})`}</span>
      </Button>
    </BulkBar>
  );
}

export default function TasksView() {
  const tasks = useDashed((s) => s.tasks);
  const needs = useDashed((s) => s.needs);
  const agents = useDashed((s) => s.agents);
  const fresh = useFreshIds(pickCreatedTask);
  const assigned = useFxCounts(pickAssignedTask);
  const liveBy = useLiveByTask();
  const fx = useMemo<BoardFx>(() => ({ fresh, assigned, liveBy }), [fresh, assigned, liveBy]);
  const notion = useDashed((s) => s.status?.notion);
  const linked = useNotionLinked();
  const { categories } = useTaskLists();
  const announcement = useAnnouncement();
  // A phone opens the List by default and remembers its own choice; the board still works there.
  const phone = useMediaQuery(PHONE_QUERY);
  const [storedMode, setMode] = useStored<string>(phone ? 'dashed.tasks.mode.phone' : 'dashed.tasks.mode', phone ? 'list' : 'board');
  const mode = storedMode === 'list' ? 'list' : 'board';
  const [query, setQueryState] = useState(memory.query);
  const [dept, setDeptState] = useState(memory.dept);
  const [refreshing, setRefreshing] = useState(false);
  const [intro, setIntro] = useState(true);
  const q = useDeferredValue(query.trim().toLowerCase());
  const picked = useTaskSelection((st) => st.ids.size);

  // A task that leaves the list also leaves the selection, and leaving the page clears it.
  useEffect(() => {
    useTaskSelection.getState().prune(new Set(tasks.map((t) => t.id)));
  }, [tasks]);
  useEffect(() => () => useTaskSelection.getState().clear(), []);

  useEffect(() => {
    const t = setTimeout(() => setIntro(false), 900);
    return () => clearTimeout(t);
  }, []);

  const setQuery = (v: string) => {
    memory.query = v;
    setQueryState(v);
  };
  const setDept = (v: string) => {
    memory.dept = v;
    setDeptState(v);
  };

  const departments = useMemo(
    () => [...new Set([...categories.map((c) => c.label), ...tasks.map((t) => t.category?.trim()).filter((d): d is string => !!d)])].sort((a, b) => a.localeCompare(b)),
    [tasks, categories],
  );
  const visible = useMemo(() => tasks.filter((t) => (!dept || t.category === dept) && (!q || haystack(t).includes(q))), [tasks, dept, q]);
  const openCount = tasks.filter((t) => !isDone(t)).length;
  // A result waiting for review needs you through its Review item, so this count and the Needs you list agree.
  const needsYou = tasksNeedingYou(tasks, needs);
  const inProgress = tasks.filter((t) => taskRole(t) === 'active').length;
  const waitingCount = tasks.filter((t) => taskRole(t) === 'waiting').length;
  const doneCount = tasks.length - openCount;

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await api.post<{ items?: Task[] }>(path(ROUTES.tasksRefresh));
      if (Array.isArray(res?.items)) useDashed.getState().apply({ t: 'tasks', tasks: res.items });
      useDashed.getState().toast('success', 'The tasks are up to date.');
    } catch (err) {
      useDashed.getState().toast('error', `The tasks did not refresh. ${errorText(err)}`);
    } finally {
      setRefreshing(false);
    }
  };

  const state = notion?.state;
  // Only a connected Notion has anything to fix here. With no token the Tasks view is just your own list.
  const disconnected = linked && state === 'not_shared' ? state : undefined;
  const loading = state === 'checking' && !tasks.length;
  const filtered = !!q || !!dept;

  const sub = [
    `${openCount} open ${openCount === 1 ? 'task' : 'tasks'}.`,
    needsYou ? `${needsYou} ${needsYou === 1 ? 'needs' : 'need'} you.` : '',
    linked && notion?.checkedAt && state === 'ok' ? `Checked with ${notion.sourceTitle || 'Notion'} ${timeAgo(notion.checkedAt)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <div className={cx('vw vw-tasks', picked > 0 && 'has-selection')}>
        <header className="vw-head">
          <div className="vw-head__text">
            <h1>Tasks</h1>
            <p className="vw-sub">{sub}</p>
          </div>
          <div className="vw-tools">
            <label className="vw-search">
              <Search aria-hidden />
              <input
                className="input"
                type="search"
                placeholder="Search tasks"
                aria-label="Search tasks"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {departments.length > 1 ? (
              <Select wrapClassName="sel--auto" aria-label="Category" value={dept} onChange={setDept} menuMinWidth={240} options={[{ value: '', label: 'All categories' }, ...departments.map((d) => ({ value: d, label: d }))]} />
            ) : null}
            <Segmented
              label="Layout"
              value={mode}
              options={[
                { value: 'board', label: 'Board' },
                { value: 'list', label: 'List' },
              ]}
              onChange={(v) => setMode(v)}
            />
            {linked ? (
              <Button variant="quiet" icon={RefreshCw} loading={refreshing} onClick={refresh}>
                Refresh
              </Button>
            ) : null}
            <Button variant="quiet" icon={FolderKanban} data-focus-key="projects" onClick={() => useDashed.getState().openAgentEditor({ mode: 'projects' })}>
              Projects
            </Button>
            <Button variant={picked > 0 ? 'secondary' : 'accent'} icon={Plus} data-focus-key="new-task" onClick={() => useDashed.getState().openTaskForm({})}>
              New task
            </Button>
          </div>
        </header>

        {tasks.length ? (
          <section className="vw-lead" aria-label="Tasks at a glance">
            <PageHero
              label="In progress"
              value={inProgress}
              unit={`of ${openCount} open`}
              note={liveBy.size ? `${liveBy.size} ${liveBy.size === 1 ? 'has' : 'have'} an agent on ${liveBy.size === 1 ? 'it' : 'them'} right now` : 'No agent is on a task right now'}
            />
            <LeadStat label="Need you" value={needsYou} tone={needsYou ? 'amber' : undefined} note={needsYou ? 'A decision or an answer' : 'Nothing waiting on you'} />
            <LeadStat label="Waiting" value={waitingCount} note="On someone else" card="black" />
            <LeadStat label="Finished" value={doneCount} tone={doneCount ? 'mint' : undefined} note="Marked done" />
          </section>
        ) : null}

        {tasks.length ? <ChiefSuggestionsPanel /> : null}

        {disconnected && tasks.length ? (
          <div className="vw-banner" role="status">
            <PlugZap aria-hidden />
            <div className="vw-banner__body">
              <div className="vw-banner__title">{NOTION_FIX[disconnected].title}</div>
              <p className="vw-banner__text">{notion?.detail?.trim() || NOTION_FIX[disconnected].fix}</p>
            </div>
            <div className="vw-banner__actions">
              <Button variant="quiet" icon={RefreshCw} loading={refreshing} onClick={refresh}>
                Check again
              </Button>
            </div>
          </div>
        ) : linked && state === 'error' ? (
          <div className="vw-banner vw-banner--coral" role="status">
            <TriangleAlert aria-hidden />
            <div className="vw-banner__body">
              <div className="vw-banner__title">Notion did not answer</div>
              <p className="vw-banner__text">{notion?.detail?.trim() || 'The last check failed.'} The tasks below are from the last good check.</p>
            </div>
            <div className="vw-banner__actions">
              <Button variant="quiet" icon={RefreshCw} loading={refreshing} onClick={refresh}>
                Try again
              </Button>
            </div>
          </div>
        ) : null}

        {loading ? (
          <BoardSkeleton />
        ) : disconnected && !tasks.length ? (
          <section className="vw-connect" aria-labelledby="vw-connect-title">
            <span className="vw-connect__icon" aria-hidden>
              <PlugZap />
            </span>
            <h2 id="vw-connect-title">{NOTION_FIX[disconnected].title}</h2>
            <p className="vw-connect__lead">Dashed reads your tasks from the Notion source you chose in Settings. It takes three steps to share it.</p>
            <ol className="vw-connect__steps">
              {NOTION_FIX[disconnected].steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <Button variant="accent" icon={RefreshCw} loading={refreshing} onClick={refresh}>
              Check again
            </Button>
          </section>
        ) : !tasks.length ? (
          <div className="vw-empty-panel">
            <Empty
              icon={ListTodo}
              title="No tasks yet"
              action={
                <Button variant="accent" icon={Plus} onClick={() => useDashed.getState().openTaskForm({})}>
                  New task
                </Button>
              }
            >
              Add your first task. You can give it a status, a priority, a due date and an agent.
            </Empty>
          </div>
        ) : filtered && !visible.length ? (
          <div className="vw-empty-panel">
            <Empty
              icon={Search}
              title="No tasks match"
              action={
                <Button
                  variant="quiet"
                  onClick={() => {
                    setQuery('');
                    setDept('');
                  }}
                >
                  Clear the search
                </Button>
              }
            >
              Try fewer words, or a different category.
            </Empty>
          </div>
        ) : mode === 'list' ? (
          <TaskTable tasks={visible} agents={agents} fx={fx} />
        ) : (
          <Board tasks={visible} agents={agents} intro={intro} fx={fx} />
        )}
      </div>
      <TasksBulk tasks={tasks} agents={agents} />
      <div className="vw-sr" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </>
  );
}
