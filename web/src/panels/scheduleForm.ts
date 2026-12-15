// The Schedules form: what the person types, and the request it becomes. Kept apart from the dialog so the rules can be tested.
import { cadenceWords, checkCadence, comingUp, type Cadence } from '../../../shared/cadence.ts';
import type { ScheduleInput } from '../../../shared/api.ts';
import type { ScheduleView } from '../../../shared/types.ts';

export type CadenceKind = Cadence['kind'];

export interface ScheduleForm {
  name: string;
  agentId: string;
  targetKind: 'prompt' | 'task';
  prompt: string;
  taskId: string;
  kind: CadenceKind;
  time: string;
  days: number[];
  weekday: number;
  monthDay: string;
  every: string;
  from: string;
  to: string;
  budget: string;
  holdTask: boolean;
  category: string;
  assignee: string;
  enabled: boolean;
}

export const WEEKDAYS = [1, 2, 3, 4, 5];

export const blankForm = (agentId = ''): ScheduleForm => ({
  name: '',
  agentId,
  targetKind: 'prompt',
  prompt: '',
  taskId: '',
  kind: 'daily',
  time: '08:30',
  days: WEEKDAYS,
  weekday: 1,
  monthDay: '1',
  every: '2',
  from: '09:00',
  to: '17:00',
  budget: '',
  holdTask: false,
  category: '',
  assignee: '',
  enabled: true,
});

/** A saved schedule laid out in the form. */
export function formFrom(s: ScheduleView): ScheduleForm {
  const f = blankForm(s.agentId);
  f.name = s.name;
  f.enabled = s.enabled;
  if (s.target.kind === 'prompt') f.prompt = s.target.prompt;
  else {
    f.targetKind = 'task';
    f.taskId = s.target.taskId;
  }
  const c = s.cadence;
  f.kind = c.kind;
  if (c.kind === 'daily') {
    f.time = c.time;
    f.days = c.days;
  } else if (c.kind === 'weekly') {
    f.time = c.time;
    f.weekday = c.day;
  } else if (c.kind === 'monthly') {
    f.time = c.time;
    f.monthDay = String(c.day);
  } else {
    f.every = String(c.every);
    f.from = c.from;
    f.to = c.to;
    f.days = c.days;
  }
  f.budget = s.budgetUsd ? String(s.budgetUsd) : '';
  if (s.holdTask) {
    f.holdTask = true;
    f.category = s.holdTask.category ?? '';
    f.assignee = s.holdTask.assignee ?? '';
  }
  return f;
}

export function cadenceFrom(f: ScheduleForm): Cadence | { error: string } {
  const raw =
    f.kind === 'daily'
      ? { kind: 'daily', time: f.time, days: f.days }
      : f.kind === 'weekly'
        ? { kind: 'weekly', time: f.time, day: f.weekday }
        : f.kind === 'monthly'
          ? { kind: 'monthly', time: f.time, day: f.monthDay === 'last' ? 'last' : Number(f.monthDay) }
          : { kind: 'hours', every: Number(f.every), from: f.from, to: f.to, days: f.days };
  const c = checkCadence(raw);
  return c.ok ? c.value : { error: c.error };
}

export type FormErrors = Partial<Record<'name' | 'agentId' | 'prompt' | 'taskId' | 'cadence' | 'budget', string>>;

/** Checks the form in plain sentences. Returns the request when it is good. */
export function formToInput(f: ScheduleForm, mode: 'new' | 'edit'): { input: ScheduleInput } | { errors: FormErrors } {
  const errors: FormErrors = {};
  if (!f.name.trim()) errors.name = 'Give this schedule a name.';
  if (!f.agentId) errors.agentId = 'Choose which agent does the work.';
  if (f.targetKind === 'prompt' && !f.prompt.trim()) errors.prompt = 'Say what the agent should do each time.';
  if (f.targetKind === 'task' && !f.taskId) errors.taskId = 'Choose the task to run each time.';
  const cadence = cadenceFrom(f);
  if ('error' in cadence) errors.cadence = cadence.error;
  let budgetUsd: number | null = null;
  if (f.budget.trim()) {
    const n = Number(f.budget);
    if (!Number.isFinite(n) || n <= 0) errors.budget = 'Give the most one run may spend as a dollar amount, or leave it empty.';
    else budgetUsd = n;
  }
  if (Object.keys(errors).length || 'error' in cadence) return { errors };
  const input: ScheduleInput = {
    name: f.name.trim(),
    agentId: f.agentId,
    cadence,
    enabled: f.enabled,
    budgetUsd: budgetUsd ?? (mode === 'edit' ? null : undefined),
    holdTask: f.holdTask && f.targetKind === 'prompt' ? { category: f.category.trim() || undefined, assignee: f.assignee.trim() || undefined } : mode === 'edit' ? null : undefined,
  };
  if (f.targetKind === 'prompt') input.prompt = f.prompt.trim();
  else input.taskId = f.taskId;
  return { input };
}

const timeOf = (d: Date): string => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: false });
const dayOf = (d: Date, now: Date): string =>
  d.toDateString() === now.toDateString() ? 'Today' : new Date(now.getTime() + 86_400_000).toDateString() === d.toDateString() ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'long' });
const joinWords = (parts: string[]): string => (parts.length < 2 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** Several runs of one schedule in one calm line: "Tomorrow and Thursday at 08:30", or each day with its own time when they differ. */
export function groupWords(isos: readonly string[], now: Date): string {
  const ds = isos.map((i) => new Date(i));
  if (!ds.length) return 'Not scheduled';
  const times = new Set(ds.map(timeOf));
  if (times.size === 1) return `${joinWords(ds.map((d) => dayOf(d, now)))} at ${timeOf(ds[0])}`;
  return joinWords(ds.map((d) => `${dayOf(d, now)} at ${timeOf(d)}`));
}

export interface ComingLine {
  id: string;
  name: string;
  at: string[];
  /** Set for an every-few-hours schedule: its pattern and its next run, instead of a list of hours. */
  words?: string;
  agentId?: string;
}

/**
 * Coming up: one line per schedule that is on. Each schedule's next runs are worked out on its own and the lines are merged by
 * their first run, so a busy hourly schedule cannot use up the room and push the others off the card.
 */
export function comingLines(schedules: readonly ScheduleView[], now: Date, zone?: string, lines = 5, perLine = 3): ComingLine[] {
  const out: ComingLine[] = [];
  for (const s of schedules) {
    if (!s.enabled || (s.builtin && !s.nextRun)) continue;
    const runs = comingUp([s], now, 7, perLine, zone);
    if (!runs.length) continue;
    const at = runs.map((u) => u.at.toISOString());
    out.push({
      id: s.id,
      name: s.name,
      at,
      ...(s.cadence.kind === 'hours' ? { words: `${cadenceWords(s.cadence)}. Next: ${whenWords(at[0], now).toLowerCase()}` } : {}),
      ...(s.builtin ? {} : { agentId: s.agentId }),
    });
  }
  return out.sort((a, b) => a.at[0].localeCompare(b.at[0])).slice(0, lines);
}

/** "Tomorrow at 08:30" style words for a moment, in the person's time. */
export function whenWords(iso: string | undefined, now: Date): string {
  if (!iso) return 'Not scheduled';
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: false });
  const sameDay = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now.getTime() + 86_400_000).toDateString() === d.toDateString();
  if (sameDay) return `Today at ${time}`;
  if (tomorrow) return `Tomorrow at ${time}`;
  return `${d.toLocaleDateString([], { weekday: 'long' })} at ${time}`;
}
