// Task lists: statuses with a role, priorities and categories. Shared by the server (validation, migration, every
// "is it done" check) and the web app (pickers, columns). Pure functions only.
import type { NotionField, StatusRole, Task, TaskOption, TaskStatusDef } from './types.ts';

export const STATUS_ROLES: readonly StatusRole[] = ['todo', 'active', 'waiting', 'done', 'parked'];

export const ROLE_LABEL: Record<StatusRole, string> = {
  todo: 'To do',
  active: 'In progress',
  waiting: 'Waiting',
  done: 'Done',
  parked: 'Parked',
};
export const ROLE_HINT: Record<StatusRole, string> = {
  todo: 'Not started yet. The Chief of Staff counts it as open work.',
  active: 'Someone is working on it now.',
  waiting: 'It is waiting on a person or a reply.',
  done: 'Finished. It leaves the open count.',
  parked: 'Set aside on purpose. It stays open but quiet.',
};

export const LIMITS = {
  statuses: 12,
  priorities: 10,
  categories: 30,
  label: 40,
  assignees: 10,
  assigneeName: 60,
  title: 500,
  description: 8000,
  notes: 20_000,
  outstanding: 4000,
} as const;

export const DEFAULT_TASK_STATUSES: TaskStatusDef[] = [
  { id: 'not-started', label: 'Not Started', role: 'todo' },
  { id: 'planning', label: 'Planning', role: 'todo' },
  { id: 'in-progress', label: 'In Progress', role: 'active' },
  { id: 'waiting', label: 'Waiting', role: 'waiting' },
  { id: 'testing', label: 'Testing', role: 'active' },
  { id: 'completed', label: 'Completed', role: 'done' },
  { id: 'on-hold', label: 'On Hold', role: 'parked' },
];
export const DEFAULT_TASK_PRIORITIES: TaskOption[] = [
  { id: 'p1', label: 'P1 - Urgent' },
  { id: 'p2', label: 'P2 - High' },
  { id: 'p3', label: 'P3 - Medium' },
  { id: 'p4', label: 'P4 - Low' },
];
export const DEFAULT_TASK_CATEGORIES: TaskOption[] = ['Operations', 'Marketing', 'Sales', 'Finance', 'Product', 'Support', 'Other'].map((label) => ({
  id: label.toLowerCase(),
  label,
}));

// ---------------------------------------------------------------- roles

/** A first guess at what a status name means. The person can change it. */
export function guessRole(name: string): StatusRole {
  const n = name.toLowerCase();
  if (/(done|complete|closed|finish|shipped|resolved)/.test(n)) return 'done';
  if (/(hold|paused|parked|someday|backlog|later)/.test(n)) return 'parked';
  if (/(wait|blocked|pending|review)/.test(n)) return 'waiting';
  if (/(progress|doing|active|working|started|testing|underway)/.test(n) && !/not started|not-started/.test(n)) return 'active';
  return 'todo';
}

/**
 * Guesses a role for each status name in a list, then repairs the list so it keeps at least one to do, one in progress
 * and one done (the person can change every guess).
 */
export function guessRoles(names: readonly string[]): StatusRole[] {
  const roles = names.map((n) => guessRole(n));
  const has = (r: StatusRole) => roles.includes(r);
  const firstOpen = () => roles.findIndex((r) => r !== 'done' && r !== 'parked');
  if (names.length && !has('done')) roles[names.length - 1] = 'done';
  if (names.length && !has('todo')) {
    const i = firstOpen();
    if (i !== -1) roles[i] = 'todo';
  }
  if (names.length > 1 && !has('active')) {
    let j = roles.findIndex((r, k) => k > 0 && r === 'todo');
    if (j === -1) j = roles.findIndex((r) => r === 'waiting');
    if (j !== -1) roles[j] = 'active';
  }
  return roles;
}

const norm = (s: string) => s.trim().toLowerCase();

export function findStatus(statuses: readonly TaskStatusDef[], ref: { id?: string; label?: string }): TaskStatusDef | undefined {
  if (ref.id) {
    const byId = statuses.find((s) => s.id === ref.id);
    if (byId) return byId;
  }
  if (ref.label) return statuses.find((s) => norm(s.label) === norm(ref.label as string));
  return undefined;
}
export function findOption(options: readonly TaskOption[], ref: { id?: string; label?: string }): TaskOption | undefined {
  if (ref.id) {
    const byId = options.find((o) => o.id === ref.id);
    if (byId) return byId;
  }
  if (ref.label) return options.find((o) => norm(o.label) === norm(ref.label as string));
  return undefined;
}
/** A value sent by a client: an id or a label. */
export const findStatusByRef = (statuses: readonly TaskStatusDef[], v: string) => findStatus(statuses, { id: v, label: v });
export const findOptionByRef = (options: readonly TaskOption[], v: string) => findOption(options, { id: v, label: v });

export function firstWithRole(statuses: readonly TaskStatusDef[], role: StatusRole): TaskStatusDef | undefined {
  return statuses.find((s) => s.role === role);
}

/** The role of a task: what the server stamped on it, else a guess from the status name (a fixture or an old copy). */
export function taskRole(t: Pick<Task, 'status'> & { statusRole?: StatusRole }): StatusRole {
  return t.statusRole ?? guessRole(String(t.status ?? ''));
}
export const isDone = (t: Pick<Task, 'status'> & { statusRole?: StatusRole }): boolean => taskRole(t) === 'done';

// ---------------------------------------------------------------- validation

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function cleanLabel(v: unknown, what: string): Checked<string> {
  if (typeof v !== 'string') return fail(`Every ${what} needs a name.`);
  const label = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!label) return fail(`Every ${what} needs a name.`);
  if (label.length > LIMITS.label) return fail(`Keep each ${what} name under ${LIMITS.label} characters.`);
  return { ok: true, value: label };
}

/** A short, readable id for a new item: its name in lower case, made unique among the ids already taken. */
export function newId(label: string, taken: ReadonlySet<string>): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'item';
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now().toString(36)}`;
}

const ID_OK = /^\S{1,100}$/;

function checkList<T extends { id?: unknown; label?: unknown }>(
  input: unknown,
  what: string,
  cap: number,
  min: number,
  extra: (item: T, label: string) => Checked<Record<string, unknown>>,
): Checked<{ id: string; label: string }[]> {
  if (!Array.isArray(input)) return fail(`The ${what} list must be a list.`);
  if (input.length < min) return fail(min === 1 ? `Keep at least one ${what}.` : `The ${what} list is empty.`);
  if (input.length > cap) return fail(`You can have at most ${cap} ${what === 'status' ? 'statuses' : what === 'priority' ? 'priorities' : 'categories'}.`);
  const taken = new Set<string>();
  for (const raw of input) {
    const id = (raw as T)?.id;
    if (typeof id === 'string' && id) taken.add(id);
  }
  const seenId = new Set<string>();
  const seenLabel = new Set<string>();
  const out: { id: string; label: string }[] = [];
  for (const raw of input) {
    if (raw === null || typeof raw !== 'object') return fail(`Every ${what} needs a name.`);
    const item = raw as T;
    const l = cleanLabel(item.label, what);
    if (!l.ok) return l;
    if (seenLabel.has(norm(l.value))) return fail(`Two ${what === 'status' ? 'statuses' : what === 'priority' ? 'priorities' : 'categories'} are called "${l.value}". Each name must be different.`);
    seenLabel.add(norm(l.value));
    let id = typeof item.id === 'string' && item.id ? item.id : '';
    if (id && !ID_OK.test(id)) return fail(`That ${what} has an id Dashed cannot use.`);
    if (!id || seenId.has(id)) {
      if (id && seenId.has(id)) return fail(`Two ${what} entries share one id.`);
      id = newId(l.value, new Set([...taken, ...seenId]));
    }
    seenId.add(id);
    const e = extra(item, l.value);
    if (!e.ok) return e;
    out.push({ id, label: l.value, ...e.value });
  }
  return { ok: true, value: out };
}

/** Shown wherever Autopilot status is shown when no status in the list means finished. */
export const AUTOPILOT_PAUSED = 'Autopilot is paused because no status means finished. Set one in Settings, Task lists.';

/** True when the list has a status that means finished. Without one nothing is ever done, so Autopilot waits. */
export const hasDoneRole = (list: readonly Pick<TaskStatusDef, 'role'>[] | undefined): boolean => !list || list.some((s) => s.role === 'done');

/**
 * Checks a status list from a client: caps, unique names, a role on each, and (when strict) at least one to do, one in
 * progress and one done. A list read from Notion is not strict, because a tracker may have only two states.
 */
export function checkStatuses(input: unknown, strict = true): Checked<TaskStatusDef[]> {
  const r = checkList<{ id?: unknown; label?: unknown; role?: unknown }>(input, 'status', LIMITS.statuses, 1, (item) =>
    STATUS_ROLES.includes(item.role as StatusRole) ? { ok: true, value: { role: item.role } } : fail('Every status needs a role.'),
  );
  if (!r.ok) return r;
  const list = r.value as TaskStatusDef[];
  for (const role of strict ? (['todo', 'active', 'done'] as const) : []) {
    if (!list.some((s) => s.role === role)) return fail(`Keep at least one status that means ${ROLE_LABEL[role].toLowerCase()}.`);
  }
  return { ok: true, value: list };
}
/** The roles a list must have (to do, in progress, done) and does not. */
export function missingRoles(list: readonly TaskStatusDef[]): StatusRole[] {
  return (['todo', 'active', 'done'] as const).filter((r) => !list.some((s) => s.role === r));
}

/**
 * Gives a list read from Notion a to do or in progress status it has none of. Only a role with no status at all is
 * filled, only from a status whose role the person did not choose (`unset`: still Dashed's guess), and never from the
 * only status holding another needed role. Done is never filled: a list with no finished status is left as it is and
 * Settings asks the person. To do takes the first unset open status; in progress takes the last unset open one that is
 * not the only to do.
 */
export function repairRoles(list: readonly TaskStatusDef[], unset: ReadonlySet<string> = new Set(list.map((s) => s.id))): TaskStatusDef[] {
  const out = list.map((s) => ({ ...s }));
  const sole = (s: TaskStatusDef) => s.role !== 'waiting' && s.role !== 'parked' && out.filter((x) => x.role === s.role).length === 1;
  for (const role of ['todo', 'active'] as const) {
    if (out.some((s) => s.role === role)) continue;
    const pool = out.filter((s) => unset.has(s.id) && s.role !== 'done' && !sole(s));
    const pick = role === 'todo' ? pool[0] : pool[pool.length - 1];
    if (pick) pick.role = role;
  }
  return out;
}
export function checkOptions(input: unknown, kind: 'priority' | 'category'): Checked<TaskOption[]> {
  const r = checkList(input, kind, kind === 'priority' ? LIMITS.priorities : LIMITS.categories, 0, () => ({ ok: true, value: {} }));
  return r.ok ? { ok: true, value: r.value as TaskOption[] } : r;
}

/** Settings read from disk: any bad or missing list falls back to the defaults, so a damaged file never blocks the app. */
export function loadStatuses(v: unknown, strict = true): TaskStatusDef[] {
  const c = checkStatuses(v, strict);
  return c.ok ? c.value : DEFAULT_TASK_STATUSES.map((s) => ({ ...s }));
}
export function loadOptions(v: unknown, kind: 'priority' | 'category'): TaskOption[] {
  if (v === undefined) return (kind === 'priority' ? DEFAULT_TASK_PRIORITIES : DEFAULT_TASK_CATEGORIES).map((o) => ({ ...o }));
  const c = checkOptions(v, kind);
  return c.ok ? c.value : (kind === 'priority' ? DEFAULT_TASK_PRIORITIES : DEFAULT_TASK_CATEGORIES).map((o) => ({ ...o }));
}

// ---------------------------------------------------------------- Notion mapping vocabulary (shared by the server and Settings)

export const NOTION_FIELDS: readonly NotionField[] = ['title', 'status', 'priority', 'category', 'assignees', 'due', 'progress', 'notes', 'description', 'outstanding'];
export const NOTION_FIELD_LABEL: Record<NotionField, string> = {
  title: 'Title',
  status: 'Status',
  priority: 'Priority',
  category: 'Category',
  assignees: 'Assignees',
  due: 'Due date',
  progress: 'Progress',
  notes: 'Notes',
  description: 'Description',
  outstanding: 'Outstanding',
};
/** Which Notion property types can carry each field. */
export const NOTION_FIELD_TYPES: Record<NotionField, readonly string[]> = {
  title: ['title'],
  status: ['status', 'select'],
  priority: ['select', 'status'],
  category: ['select'],
  assignees: ['people', 'multi_select', 'rich_text'],
  due: ['date'],
  progress: ['number', 'formula'],
  notes: ['rich_text'],
  description: ['rich_text'],
  outstanding: ['rich_text'],
};
