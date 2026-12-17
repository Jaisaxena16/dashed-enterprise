// Tasks: Dashed's own task list, with Notion as an optional extra.
// - Without NOTION_TOKEN, or with no data source chosen in Settings, every task lives in Dashed on this computer and the
//   full editor works on all of it. Nothing is requested from Notion.
// - With a token and a chosen data source (Settings notion), tasks are read from Notion and the editor writes the mapped
//   fields back. A field with no mapped property stays in Dashed, in the local fields store.
// - Reads use Notion API version 2025-09-03, where a database holds data sources.
// - Every request goes through one queue: at most 2 requests a second, Retry-After honoured on 429
//   and 529 for reads and PATCH, and page or comment creation is never retried automatically.
// - Writes happen only when the person acts. Properties and select options are addressed by id.
// - The token comes from NOTION_TOKEN at call time and is never logged, stored or shown.
// - Agent, folder, Chief of Staff update, run links and files live in the store "tasks-local" and work
//   whether or not Notion is connected.
import fs from 'node:fs';
import type {
  CreateTaskRequest,
  NotionConnectRequest,
  NotionInspectResponse,
  NotionSource,
  TaskListsRequest,
  TaskListsResponse,
  UpdateTaskRequest,
} from '../../shared/api.ts';
import type {
  IntegrationStatus,
  NotionConnection,
  NotionField,
  NotionProps,
  ResultState,
  RunStatus,
  Settings,
  StatusRole,
  Task,
  TaskOption,
  TaskResult,
  TaskState,
  TaskStatusDef,
  TaskUpdate,
  WaitingOn,
} from '../../shared/types.ts';
import {
  LIMITS,
  NOTION_FIELDS,
  checkOptions,
  checkStatuses,
  repairRoles,
  ROLE_LABEL,
  guessRoles,
  missingRoles,
  findOption,
  findOptionByRef,
  findStatus,
  findStatusByRef,
  firstWithRole,
  guessRole,
  loadOptions,
  loadStatuses,
} from '../../shared/tasks.ts';
import type { BaseDeps, CreateTasks, Tasks } from '../contracts.ts';
import { MAX_ATTACHMENTS, cleanAttachmentIds } from '../attachments.ts';
import { isProjectId } from '../../shared/projects.ts';
import { HttpError } from '../http.ts';
import { canonical, exists } from '../paths.ts';
import { isAbsolutePath, pathExample } from '../platform.ts';
import { redact, redactDeep, truncate } from '../redact.ts';
import { UPLOAD_ID } from '../uploads.ts';
import { CAPS_NOTE, autoMap, checkMapping, listsFromSchema, parseSchema, type Schema, type SchemaProp } from './notion-map.ts';

export { autoMap, checkMapping, listsFromSchema, parseSchema } from './notion-map.ts';
export type { Schema, SchemaProp } from './notion-map.ts';

export const NOTION_API = 'https://api.notion.com';
export const NOTION_VERSION = '2025-09-03';
export const LOCAL_STORE = 'tasks-local';

const REFRESH_MS = 2 * 60_000;
const FOLLOW_UP_MS = 3_000;
const MIN_INTERVAL_MS = 500; // 2 requests per second
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 60_000;
const MAX_QUERY_PAGES = 50;
const MAX_SEARCH_PAGES = 5;
const CHUNK = 2000; // Notion's limit per rich text element
const MAX_RICH_TEXT = 100 * CHUNK; // and at most 100 elements
const MAX_NOTES = LIMITS.notes;
const MAX_RUN_IDS = 50;

/** What to do when there is no token. Mac and Linux can also keep it in the data folder's env file (server/user-env.ts). */
export function noTokenDetail(platform: NodeJS.Platform = process.platform): string {
  const base = 'Set NOTION_TOKEN to your Notion integration token in the environment Dashed starts from';
  if (platform === 'win32') return `${base}, then restart Dashed.`;
  return `${base}, or add the line NOTION_TOKEN=your-token to the file named env in Dashed's data folder (run chmod 600 on it), then restart Dashed.`;
}
export const NO_TOKEN_DETAIL = noTokenDetail();
export const NOT_CONFIGURED_DETAIL = 'Notion is reachable. Choose a data source in Settings to read your tasks from it.';

export function notSharedDetail(title?: string, integrationName?: string): string {
  return `In Notion, open ${title || 'the data source you chose'}, then ••• > Connections, and add ${integrationName || 'your integration'}.`;
}

type Json = Record<string, unknown>;
type Method = 'GET' | 'POST' | 'PATCH';
type NotionState = IntegrationStatus['notion'];

const obj = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const NOTION_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const UUIDISH = '[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}';

// ---------------------------------------------------------------- the only requests Dashed makes

interface NotionRoute {
  method: Method;
  re: RegExp;
  /** Safe to repeat after a 429 or 529. Creating a page or a comment never is. */
  retry: boolean;
}

const NOTION_ROUTES: NotionRoute[] = [
  { method: 'GET', re: /^\/v1\/users\/me$/, retry: true },
  { method: 'POST', re: /^\/v1\/search$/, retry: true },
  { method: 'GET', re: new RegExp(`^/v1/data_sources/${UUIDISH}$`), retry: true },
  { method: 'POST', re: new RegExp(`^/v1/data_sources/${UUIDISH}/query$`), retry: true },
  { method: 'POST', re: /^\/v1\/pages$/, retry: false },
  { method: 'PATCH', re: new RegExp(`^/v1/pages/${UUIDISH}$`), retry: true },
  { method: 'POST', re: /^\/v1\/comments$/, retry: false },
];

/** The route a request must match. Anything else is refused before it leaves the process. */
export function notionRoute(method: string, apiPath: string): NotionRoute {
  const route = NOTION_ROUTES.find((r) => r.method === method && r.re.test(apiPath));
  if (!route) throw new Error(`Dashed does not send ${String(method)} ${String(apiPath)} to Notion.`);
  return route;
}

/** Milliseconds to wait from a Retry-After header (seconds or an HTTP date). */
export function retryAfterMs(value: string | null, now: number): number {
  if (!value) return 1000;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs * 1000);
  const at = Date.parse(value);
  if (Number.isFinite(at)) return Math.max(0, at - now);
  return 1000;
}

export class NotionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

class ShapeError extends Error {}

export interface NotionClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  minIntervalMs: number;
  maxRetryWaitMs: number;
}

interface NotionClient {
  request(method: Method, apiPath: string, body?: unknown): Promise<Json>;
}

function createClient(token: () => string, clock: NotionClock): NotionClient {
  let chain: Promise<void> = Promise.resolve();
  let nextAt = 0;

  async function waitTurn(): Promise<void> {
    const wait = nextAt - clock.now();
    if (wait > 0) await clock.sleep(wait);
    nextAt = Math.max(clock.now(), nextAt) + clock.minIntervalMs;
  }

  async function send(method: Method, apiPath: string, body: unknown): Promise<Json> {
    const route = notionRoute(method, apiPath);
    for (let attempt = 0; ; attempt++) {
      const key = token();
      if (!key) throw new NotionError(0, 'no_token', NO_TOKEN_DETAIL);
      await waitTurn();
      let res: Response;
      try {
        res = await fetch(`${NOTION_API}${apiPath}`, {
          method,
          headers: {
            Authorization: `Bearer ${key}`,
            'Notion-Version': NOTION_VERSION,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        throw new NotionError(0, 'network', 'Dashed could not reach Notion.');
      }
      if ((res.status === 429 || res.status === 529) && route.retry && attempt < MAX_RETRIES) {
        const wait = retryAfterMs(res.headers.get('retry-after'), clock.now());
        if (wait <= clock.maxRetryWaitMs) {
          nextAt = Math.max(nextAt, clock.now() + wait);
          try {
            await res.body?.cancel();
          } catch {
            /* nothing to free */
          }
          continue;
        }
      }
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        data = undefined;
      }
      if (!res.ok) {
        const o = obj(data);
        throw new NotionError(res.status, str(o.code) || 'http_error', redact(truncate(str(o.message) || res.statusText || 'error', 300)));
      }
      return obj(data);
    }
  }

  return {
    request(method, apiPath, body) {
      const job = chain.then(() => send(method, apiPath, body));
      chain = job.then(
        () => undefined,
        () => undefined,
      );
      return job;
    },
  };
}

// ---------------------------------------------------------------- page mapping

function titleProp(schema: Schema): SchemaProp | undefined {
  for (const p of schema.values()) if (p.type === 'title') return p;
  return undefined;
}

function plain(richText: unknown): string {
  return arr(richText)
    .map((t) => str(obj(t).plain_text) || str(obj(obj(t).text).content))
    .join('');
}

function textOf(p: Json | undefined): string {
  if (!p) return '';
  switch (str(p.type)) {
    case 'title':
      return plain(p.title);
    case 'rich_text':
      return plain(p.rich_text);
    case 'select':
      return str(obj(p.select).name);
    case 'status':
      return str(obj(p.status).name);
    case 'date':
      return str(obj(p.date).start);
    default:
      return '';
  }
}

/** One line of display text: control characters removed, redacted, capped. */
function cleanLine(s: string, max: number): string {
  return redact(truncate(s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(), max));
}

/** Multi-line display text: redacted and capped. */
function cleanBlock(s: string, max: number): string | undefined {
  const t = s.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  return t ? redact(truncate(t, max)) : undefined;
}

function notionUrl(v: unknown): string | undefined {
  const s = str(v);
  return /^https:\/\/(www\.)?notion\.so\//.test(s) ? s : undefined;
}

function compact<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}

/** A progress value as 0 to 1: a percent-format number is already a fraction, a plain 0 to 100 number is divided. */
function toFraction(v: number, format?: string): number {
  const f = format === 'percent' ? v : format !== undefined ? v / 100 : v > 1 ? v / 100 : v;
  return Math.min(1, Math.max(0, f));
}

/** A Notion page as a Task, reading the properties the mapping names. Pages with an empty title are skipped. */
export function mapPage(raw: unknown, props: NotionProps, schema?: Schema): { task: Task; locked: readonly NotionField[] } | undefined {
  const page = obj(raw);
  if (str(page.object) && str(page.object) !== 'page') return undefined;
  if (page.in_trash === true || page.archived === true) return undefined;
  const id = str(page.id);
  if (!NOTION_ID.test(id)) return undefined;
  const pp = obj(page.properties);
  const get = (field: NotionField): Json | undefined => {
    const name = props[field];
    return name && pp[name] !== undefined ? obj(pp[name]) : undefined;
  };
  const titleRaw = get('title') ?? Object.values(pp).map(obj).find((p) => p.type === 'title');
  const title = cleanLine(textOf(titleRaw), LIMITS.title);
  if (!title) return undefined;
  const notesRaw = textOf(get('notes')).replace(/\r\n/g, '\n').trim();

  const prog = get('progress');
  const progRaw = prog?.type === 'formula' ? obj(prog.formula).number : prog?.number;
  const progFormat = props.progress ? schema?.get(props.progress)?.format : undefined;
  const progress = typeof progRaw === 'number' && Number.isFinite(progRaw) ? toFraction(progRaw, prog?.type === 'formula' ? undefined : progFormat) : undefined;

  const a = get('assignees');
  let names: string[] = [];
  if (a?.type === 'people') names = arr(a.people).map((p) => str(obj(p).name));
  else if (a?.type === 'multi_select') names = arr(a.multi_select).map((p) => str(obj(p).name));
  else if (a?.type === 'rich_text') names = plain(a.rich_text).split(',');
  const assignees = [...new Set(names.map((n) => cleanLine(n, LIMITS.assigneeName)).filter(Boolean))].slice(0, LIMITS.assignees);

  const task: Task = compact({
    id,
    source: 'notion' as const,
    title,
    status: cleanLine(textOf(get('status')), 100),
    priority: cleanLine(textOf(get('priority')), 100) || undefined,
    category: cleanLine(textOf(get('category')), 100) || undefined,
    description: cleanBlock(textOf(get('description')), LIMITS.description),
    notes: cleanBlock(notesRaw, MAX_NOTES),
    outstanding: cleanBlock(textOf(get('outstanding')), LIMITS.outstanding),
    progress,
    due: str(obj(get('due')?.date).start) || undefined,
    assignees: assignees.length ? assignees : undefined,
    url: notionUrl(page.url),
    lastEdited: str(page.last_edited_time) || undefined,
  });
  // Text that Dashed shows redacted, shortened or without its links, mentions or formatting must not be written back over the original.
  const shownAsIs = (p: Json | undefined, max: number): boolean => {
    const t = textOf(p).replace(/\r\n/g, '\n').trim();
    return t.length <= max && redact(t) === t && isPlainRichText(p);
  };
  const locked: NotionField[] = (['title', 'description', 'notes', 'outstanding'] as const).filter(
    (f) => !shownAsIs(f === 'title' ? titleRaw : get(f), LIMITS[f]),
  );
  // The same for names in a text or multi-select column: never write back names shown hidden, shortened or cut.
  if (a?.type === 'rich_text' || a?.type === 'multi_select') {
    const raw = names.map((n) => n.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const asIs = isPlainRichText(a) && new Set(raw).size <= LIMITS.assignees && raw.every((n) => n.length <= LIMITS.assigneeName && redact(n) === n);
    if (!asIs) locked.push('assignees');
  }
  return { task, locked };
}

const PLAIN_ANNOTATIONS: Record<string, unknown> = { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' };

/** True when the property's rich text is plain text only: no links, mentions, equations or formatting that plain text would lose. */
function isPlainRichText(p: Json | undefined): boolean {
  if (!p) return true;
  const type = str(p.type);
  if (type !== 'title' && type !== 'rich_text') return true;
  return arr(type === 'title' ? p.title : p.rich_text).every((raw) => {
    const t = obj(raw);
    if (str(t.type) !== 'text') return false;
    if (t.href || obj(t.text).link) return false;
    return Object.entries(obj(t.annotations)).every(([k, v]) => !(k in PLAIN_ANNOTATIONS) || v === PLAIN_ANNOTATIONS[k]);
  });
}

/** Why a text field that Dashed shows changed is not written back, in the person's words. */
const LOCKED_TEXT: Record<'title' | 'description' | 'notes' | 'outstanding' | 'assignees', string> = {
  assignees:
    'These assignees hold contact details, links, formatting, more than 10 names or a name longer than Dashed shows, so Dashed will not overwrite them. Change the assignees in Notion instead.',
  title: 'This task name holds contact details, links, mentions, formatting or more text than Dashed shows, so Dashed will not overwrite it. Rename the task in Notion instead.',
  description: 'This description holds contact details, links, mentions, formatting or more text than Dashed shows, so Dashed will not overwrite it. Edit the description in Notion instead.',
  notes: 'These notes hold contact details, links, mentions, formatting or more text than Dashed shows, so Dashed will not overwrite them. Edit the notes in Notion instead.',
  outstanding: 'This list of outstanding work holds contact details, links, mentions, formatting or more text than Dashed shows, so Dashed will not overwrite it. Edit it in Notion instead.',
};

/** Rich text in pieces of at most 2000 characters, never splitting a surrogate pair. */
export function richText(text: string): Json[] {
  const out: Json[] = [];
  let rest = text;
  while (rest.length) {
    let cut = Math.min(CHUNK, rest.length);
    if (cut < rest.length) {
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    }
    out.push({ type: 'text', text: { content: rest.slice(0, cut) } });
    rest = rest.slice(cut);
  }
  return out;
}

// ---------------------------------------------------------------- the Notion comment Dashed posts

const STATE_WORDS: Record<TaskState, string> = {
  on_track: 'On track',
  blocked: 'Blocked',
  needs_you: 'Needs you',
  waiting_manager: 'Waiting on the manager',
  waiting_ceo: 'Waiting on the CEO',
  waiting_external: 'Waiting on someone outside the team',
  done_check: 'Done, ready for a final check',
  not_started: 'Not started',
  stale: 'No recent progress',
};

const WAITING_WORDS: Record<WaitingOn, string> = {
  you: 'you',
  manager: 'the manager',
  ceo: 'the CEO',
  agent: 'a Dashed agent',
  external: 'someone outside the team',
  nobody: 'nobody',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function localDate(iso: string | undefined): string | undefined {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return undefined;
  // Day, month name, year in every locale, so the comment reads the same to everyone who opens the task.
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function sentence(s: string): string {
  const t = s.replace(/\s*\u2014\s*/g, ', ').replace(/\s+/g, ' ').trim();
  if (!t) return t;
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** The plain message posted as a Notion comment. Redacted, no em dashes. */
export function updateMessage(update: TaskUpdate, postedAt: Date = new Date()): string {
  const lines = [`Update from Dashed, ${localDate(postedAt.toISOString()) ?? postedAt.toISOString().slice(0, 10)}.`];
  lines.push(`State: ${STATE_WORDS[update.state] ?? 'Unknown'}.`);
  if (update.whereItIs?.trim()) lines.push(`Where it is: ${sentence(update.whereItIs)}`);
  if (update.nextStep?.trim()) lines.push(`Next step: ${sentence(update.nextStep)}`);
  if (update.waitingOn && update.waitingOn !== 'nobody') {
    const since = localDate(update.waitingSince);
    lines.push(`Waiting on ${WAITING_WORDS[update.waitingOn] ?? 'someone'}${since ? ` since ${since}` : ''}.`);
  }
  if (update.suggestedStatus) lines.push(`Suggested status: ${update.suggestedStatus}.`);
  return redact(lines.join('\n'));
}

// ---------------------------------------------------------------- local data

/** Values for fields Notion does not carry (no mapped property, or one Dashed cannot write): kept in Dashed. */
interface LocalValues {
  statusId?: string;
  priorityId?: string;
  categoryId?: string;
  description?: string;
  notes?: string;
  outstanding?: string;
  progress?: number;
  due?: string;
  assignees?: string[];
}

interface LocalFields {
  agentId?: string;
  folder?: string;
  update?: TaskUpdate;
  /** What the last run for this task came back with (server/results.ts). Dashed only: never written to Notion. */
  result?: TaskResult;
  runIds?: string[];
  /** Upload ids attached to the task. Dashed only: never written to Notion. */
  attachments?: string[];
  /** The project whose notes the task's runs get (server/projects.ts). Dashed only: never written to Notion. */
  projectId?: string;
  values?: LocalValues;
}

interface LocalData {
  version: 1;
  nextLocal: number;
  fields: Record<string, LocalFields>;
  tasks: Task[];
}

interface Lists {
  statuses: TaskStatusDef[];
  priorities: TaskOption[];
  categories: TaskOption[];
}

const TASK_STATES = Object.keys(STATE_WORDS) as TaskState[];
const WAITING_ON = Object.keys(WAITING_WORDS) as WaitingOn[];
const LOCAL_ID = /^local-\d{1,9}$/;

function loadValues(raw: unknown): LocalValues | undefined {
  const v = obj(raw);
  const out: LocalValues = {};
  for (const k of ['statusId', 'priorityId', 'categoryId', 'description', 'notes', 'outstanding', 'due'] as const) {
    if (typeof v[k] === 'string' && v[k]) out[k] = v[k] as string;
  }
  if (typeof v.progress === 'number' && Number.isFinite(v.progress)) out.progress = Math.min(1, Math.max(0, v.progress));
  // An empty list is kept: it means the person cleared the names, and Notion's must not come back.
  if (Array.isArray(v.assignees)) out.assignees = arr(v.assignees).filter((n): n is string => typeof n === 'string' && !!n).slice(0, LIMITS.assignees);
  return Object.keys(out).length ? out : undefined;
}

const RESULT_STATES: readonly ResultState[] = ['ready', 'accepted', 'sent-back', 'failed'];
const RESULT_RUN_STATUS: readonly RunStatus[] = ['done', 'failed', 'idle', 'stopped', 'interrupted'];

/** A saved result, checked: unknown fields are dropped and a broken one is ignored. */
function loadResult(raw: unknown): TaskResult | undefined {
  const v = obj(raw);
  if (!RESULT_STATES.includes(v.state as ResultState) || typeof v.runId !== 'string' || !v.runId || typeof v.at !== 'string') return undefined;
  const out: TaskResult = {
    state: v.state as ResultState,
    runId: v.runId,
    at: v.at,
    runStatus: RESULT_RUN_STATUS.includes(v.runStatus as RunStatus) ? (v.runStatus as RunStatus) : 'done',
    summary: typeof v.summary === 'string' ? v.summary : '',
    files: arr(v.files).filter((f): f is string => typeof f === 'string').slice(0, 200),
  };
  if (typeof v.error === 'string' && v.error) out.error = v.error;
  if (typeof v.note === 'string' && v.note) out.note = v.note;
  if (typeof v.decidedAt === 'string' && v.decidedAt) out.decidedAt = v.decidedAt;
  return out;
}

function loadLocal(raw: unknown, lists: Lists): LocalData {
  const o = obj(raw);
  const data: LocalData = { version: 1, nextLocal: 1, fields: {}, tasks: [] };
  for (const [id, f] of Object.entries(obj(o.fields))) {
    if (!(NOTION_ID.test(id) || LOCAL_ID.test(id))) continue;
    const v = obj(f);
    const fields: LocalFields = {};
    if (typeof v.agentId === 'string' && v.agentId) fields.agentId = v.agentId;
    if (typeof v.folder === 'string' && v.folder) fields.folder = v.folder;
    if (v.update && typeof v.update === 'object') fields.update = v.update as TaskUpdate;
    const result = loadResult(v.result);
    if (result) fields.result = result;
    const runs = arr(v.runIds).filter((r): r is string => typeof r === 'string');
    if (runs.length) fields.runIds = runs.slice(-MAX_RUN_IDS);
    const files = arr(v.attachments).filter((u): u is string => typeof u === 'string' && UPLOAD_ID.test(u)).slice(0, MAX_ATTACHMENTS);
    if (files.length) fields.attachments = files;
    if (isProjectId(v.projectId)) fields.projectId = v.projectId;
    const values = loadValues(v.values);
    if (values) fields.values = values;
    if (Object.keys(fields).length) data.fields[id] = fields;
  }
  let highest = 0;
  const fallback = firstWithRole(lists.statuses, 'todo') ?? lists.statuses[0];
  for (const t of arr(o.tasks)) {
    const task = obj(t) as unknown as Task;
    const id = str(task.id);
    if (!LOCAL_ID.test(id) || !str(task.title)) continue;
    highest = Math.max(highest, Number(id.slice(6)));
    const rec: Task = { ...(task as Task), id, source: 'local' };
    // Tasks saved before the lists carried ids: match the status by name, anything unknown becomes the first to-do status.
    const hit = findStatus(lists.statuses, { id: rec.statusId, label: rec.status });
    const def = hit ?? fallback;
    rec.statusId = def.id;
    rec.status = def.label;
    const legacy = rec as Task & { department?: string };
    if (legacy.department !== undefined) {
      if (rec.category === undefined && legacy.department) rec.category = legacy.department;
      delete legacy.department;
    }
    if (!rec.priorityId && rec.priority) {
      const p = findOption(lists.priorities, { label: rec.priority });
      if (p) rec.priorityId = p.id;
    }
    if (!rec.categoryId && rec.category) {
      const c = findOption(lists.categories, { label: rec.category });
      if (c) rec.categoryId = c.id;
    }
    data.tasks.push(rec);
  }
  const next = Number(o.nextLocal);
  data.nextLocal = Math.max(Number.isInteger(next) && next > 0 ? next : 1, highest + 1);
  return data;
}

// ---------------------------------------------------------------- input checks

function bad(message: string): HttpError {
  return new HttpError(400, message);
}

/** A text field: undefined when not mentioned, null when cleared, else the trimmed text. */
function fieldText(r: Json, key: string, what: string, max: number): string | null | undefined {
  const v = r[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') throw bad(`${what} must be text.`);
  const t = v.replace(/\r\n/g, '\n').trim();
  if (t.length > max) throw bad(`${what} is too long. Keep it under ${max.toLocaleString()} characters.`);
  return t || null;
}

function fieldDate(r: Json): string | null | undefined {
  const t = fieldText(r, 'due', 'The due date', 40);
  if (t === undefined || t === null) return t;
  const m = /^(\d{4})-(\d{2})-(\d{2})(T[0-9:.]+(Z|[+-]\d{2}:\d{2})?)?$/.exec(t);
  const real = (): boolean => {
    if (!m) return false;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
  };
  if (!m || !real() || !Number.isFinite(Date.parse(t))) {
    throw bad('The due date must be a real day, like 2026-11-30.');
  }
  return t;
}

function fieldProgress(r: Json): number | null | undefined {
  const v = r.progress;
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw bad('Progress must be a number from 0 to 1.');
  return Math.round(v * 1000) / 1000;
}

function fieldAssignees(r: Json): string[] | undefined {
  const v = r.assignees;
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw bad('Assignees must be a list of names.');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of v) {
    if (typeof n !== 'string') throw bad('Every assignee must be a name.');
    const name = n.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    if (name.length > LIMITS.assigneeName) throw bad(`Keep each assignee name under ${LIMITS.assigneeName} characters.`);
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  if (out.length > LIMITS.assignees) throw bad(`A task can have at most ${LIMITS.assignees} assignees.`);
  return out;
}

function fieldRef(r: Json, key: string, what: string, clearable: boolean): string | null | undefined {
  const v = r[key];
  if (v === undefined) return undefined;
  if (v === null || v === '') {
    if (!clearable) throw bad(`A task needs a ${what}.`);
    return null;
  }
  if (typeof v !== 'string' || v.length > 100) throw bad(`That is not a ${what} in your list.`);
  return v.trim();
}

/** What a create or an update asks for. A field that is undefined was not mentioned. */
interface Fields {
  title?: string;
  status?: string;
  priority?: string | null;
  category?: string | null;
  description?: string | null;
  notes?: string | null;
  outstanding?: string | null;
  progress?: number | null;
  due?: string | null;
  assignees?: string[];
}

function parseFields(r: Json, creating: boolean): Fields {
  const f: Fields = {};
  const title = fieldText(r, 'title', 'The title', LIMITS.title);
  if (title === null || (creating && !title)) throw bad('A task needs a title.');
  if (title !== undefined) f.title = title;
  const status = fieldRef(r, 'status', 'status', false);
  if (status !== undefined) f.status = status as string;
  for (const [k, what] of [['priority', 'priority'], ['category', 'category']] as const) {
    const v = fieldRef(r, k, what, true);
    if (v !== undefined) f[k] = v;
  }
  const text: [keyof Fields, string, number][] = [
    ['description', 'The description', LIMITS.description],
    ['notes', 'The notes', LIMITS.notes],
    ['outstanding', 'The outstanding text', LIMITS.outstanding],
  ];
  for (const [k, what, max] of text) {
    const v = fieldText(r, k, what, max);
    if (v !== undefined) (f as Record<string, unknown>)[k] = v;
  }
  const progress = fieldProgress(r);
  if (progress !== undefined) f.progress = progress;
  const due = fieldDate(r);
  if (due !== undefined) f.due = due;
  const assignees = fieldAssignees(r);
  if (assignees !== undefined) f.assignees = assignees;
  return f;
}

function inputAgent(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(v.trim())) throw bad('That is not an agent id.');
  return v.trim();
}

/** Upload ids kept with a task: undefined (not mentioned) or a list of at most 20 well-formed ids. The route checks that each still exists. */
function inputAttachments(v: unknown): string[] | undefined {
  try {
    return cleanAttachmentIds(v, () => true);
  } catch (err) {
    throw bad(err instanceof HttpError ? err.message : 'The attached files are not valid.');
  }
}

/** A project id kept with a task: undefined (not mentioned), null (cleared) or a well-formed id. The route checks that the project exists. */
function inputProject(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (!isProjectId(v)) throw bad('That is not a project. Pick one from the list.');
  return v;
}

function inputFolder(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !isAbsolutePath(v.trim())) {
    throw bad(`Choose a folder with a full path, such as ${pathExample()}.`);
  }
  const folder = v.trim();
  let isDir = false;
  try {
    isDir = exists(folder) && fs.statSync(folder).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw bad('That folder does not exist on this computer.');
  return canonical(folder);
}

// ---------------------------------------------------------------- error wording

function readProblem(err: unknown, title?: string, integrationName?: string): { state: NotionState['state']; detail: string; clear: boolean } {
  if (err instanceof ShapeError) return { state: 'error', detail: err.message, clear: true };
  if (err instanceof NotionError) {
    if (err.code === 'no_token') return { state: 'no_token', detail: NO_TOKEN_DETAIL, clear: true };
    if (err.status === 404 || err.code === 'object_not_found') {
      return { state: 'not_shared', detail: notSharedDetail(title, integrationName), clear: true };
    }
    if (err.status === 401) {
      return {
        state: 'error',
        detail: 'Notion did not accept the token in NOTION_TOKEN. Copy the token from the integration again, update the variable, then restart Dashed.',
        clear: true,
      };
    }
    if (err.status === 403) {
      return {
        state: 'error',
        detail: `Notion refused access. In Notion's integration settings, let ${integrationName || 'your integration'} read, update and insert content, and read and insert comments.`,
        clear: true,
      };
    }
    if (err.status === 429 || err.status === 529) {
      return { state: 'error', detail: 'Notion asked Dashed to slow down. It will try again in two minutes.', clear: false };
    }
    if (err.code === 'network') return { state: 'error', detail: 'Dashed could not reach Notion. It will try again in two minutes.', clear: false };
    return { state: 'error', detail: `Notion answered with an error (${err.status}). Dashed will try again in two minutes.`, clear: false };
  }
  return { state: 'error', detail: 'Reading your tasks from Notion failed. Dashed will try again in two minutes.', clear: false };
}

function writeProblem(err: unknown, creating = false): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof NotionError) {
    if (err.code === 'no_token') return new HttpError(503, `Notion is not connected. ${NO_TOKEN_DETAIL}`);
    if (err.code === 'network') {
      return creating
        ? new HttpError(502, 'Dashed could not confirm the new task in Notion. Check Notion before trying again, so it is not added twice.')
        : new HttpError(502, 'Dashed could not reach Notion. Nothing was changed.');
    }
    if (err.status === 404) {
      return new HttpError(404, 'Notion could not find that page. It may have been deleted, or the source is no longer shared with the integration.');
    }
    if (err.status === 400) return new HttpError(400, 'Notion did not accept the change.', err.message);
    if (err.status === 401) return new HttpError(503, 'Notion did not accept the token in NOTION_TOKEN.');
    if (err.status === 403) return new HttpError(403, 'Notion refused the change. Check that the integration may update content and add comments.');
    if (err.status === 409) return new HttpError(409, 'Notion reported a conflict with another edit. Try again in a moment.');
    if (err.status === 429 || err.status === 529) return new HttpError(503, 'Notion is busy right now. Try again in a minute.');
    return new HttpError(502, `Notion answered with an error (${err.status}).`, err.message);
  }
  return new HttpError(500, 'Dashed could not complete that change in Notion.');
}

const notConnected = (detail?: string) => new HttpError(503, 'Notion is not connected, so the task was not changed there.', detail);

// ---------------------------------------------------------------- module

/**
 * Tasks plus the methods the contract does not list: a plain comment on a Notion page, the task lists, and the Notion
 * connection. server/agents/dashed-tools.ts looks for addComment; without it a comment would overwrite the task's
 * Chief of Staff update.
 */
export type TasksWithComments = Tasks & { addComment(id: string, text: string): Promise<Task> };

export interface TasksFull extends TasksWithComments {
  /** Replace the lists, moving the tasks of every removed value in the same step. */
  changeLists(req: TaskListsRequest): Promise<TaskListsResponse>;
  notionSources(): Promise<NotionSource[]>;
  notionInspect(dataSourceId: string): Promise<NotionInspectResponse>;
  notionConnect(req: NotionConnectRequest): Promise<Settings>;
  notionDisconnect(): Promise<Settings>;
}

export interface TasksOptions {
  /** Environment to read NOTION_TOKEN from (tests pass their own). */
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Gap between request starts. 500 ms keeps Dashed at 2 requests a second. */
  minIntervalMs?: number;
  maxRetryWaitMs?: number;
  refreshMs?: number;
  /** Saves part of Settings and tells the web app. The route layer provides it. */
  updateSettings?: (patch: Partial<Settings>) => Promise<Settings>;
}

/** Fields whose Notion property types Dashed can write. */
const WRITABLE_TYPES: Record<NotionField, readonly string[]> = {
  title: ['title'],
  status: ['status', 'select'],
  priority: ['select', 'status'],
  category: ['select'],
  assignees: ['multi_select', 'rich_text'],
  due: ['date'],
  progress: ['number'],
  notes: ['rich_text'],
  description: ['rich_text'],
  outstanding: ['rich_text'],
};

/** The statuses whose role the person did not choose: no pick was sent, or the pick is just Dashed's own guess. */
function unsetRoles(list: readonly { id: string; label: string }[], picked: Record<string, StatusRole>): Set<string> {
  const guessed = guessRoles(list.map((s) => s.label));
  return new Set(list.filter((s, i) => picked[s.id] === undefined || picked[s.id] === guessed[i]).map((s) => s.id));
}

const STALE_LISTS = 'These lists changed in another window. Reload to see the latest.';

export function createTasksWith(deps: BaseDeps, opts: TasksOptions = {}): TasksFull {
  // One list edit at a time per instance.
  let listsQueue: Promise<void> = Promise.resolve();
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const token = (): string => (env.NOTION_TOKEN ?? '').trim();
  const client = createClient(token, {
    now,
    sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    minIntervalMs: opts.minIntervalMs ?? MIN_INTERVAL_MS,
    maxRetryWaitMs: opts.maxRetryWaitMs ?? MAX_RETRY_WAIT_MS,
  });
  const iso = (): string => new Date(now()).toISOString();

  const cfg = (): NotionConnection | undefined => deps.settings().notion;
  const lists = (): Lists => {
    const s = deps.settings();
    return {
      statuses: s.taskStatuses?.length ? s.taskStatuses : loadStatuses(undefined),
      priorities: s.taskPriorities ?? loadOptions(undefined, 'priority'),
      categories: s.taskCategories ?? loadOptions(undefined, 'category'),
    };
  };

  const data = loadLocal(deps.store.read<unknown>(LOCAL_STORE, undefined), lists());
  let notionTasks: Task[] = [];
  /** Per Notion task, the text fields Dashed shows changed (redacted, shortened, formatting lost), so they are never written back. */
  let lockedText = new Map<string, readonly NotionField[]>();
  let schema: Schema | undefined;
  let state: NotionState = { state: 'checking' };
  let integrationName: string | undefined;
  let lastKey = '';
  let lastProblem = '';
  let truncatedWarned = false;
  let editSeq = 0;
  let inflight: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let followUp: ReturnType<typeof setTimeout> | undefined;
  /** The data source the cached schema and tasks belong to. */
  let loadedFor = '';

  const connected = (): boolean => state.state === 'ok' && schema !== undefined && Boolean(token()) && Boolean(cfg());

  /** The mapped property for a field, only when Dashed can write that kind of property. */
  function writableProp(field: NotionField): SchemaProp | undefined {
    const name = cfg()?.props[field];
    const p = name ? schema?.get(name) : undefined;
    return p && WRITABLE_TYPES[field].includes(p.type) ? p : undefined;
  }

  /** Applies the local values to a copy of a task. A value shows only for a field Notion cannot carry. */
  function withValues(task: Task, v: LocalValues | undefined): Task {
    if (!v || task.source !== 'notion') return task;
    const out: Task = { ...task };
    const keep = (f: NotionField) => !writableProp(f);
    if (v.statusId && keep('status')) {
      out.statusId = v.statusId;
      out.status = '';
    }
    if (v.priorityId && keep('priority')) {
      out.priorityId = v.priorityId;
      delete out.priority;
    }
    if (v.categoryId && keep('category')) {
      out.categoryId = v.categoryId;
      delete out.category;
    }
    if (v.description !== undefined && keep('description')) out.description = v.description;
    if (v.notes !== undefined && keep('notes')) out.notes = v.notes;
    if (v.outstanding !== undefined && keep('outstanding')) out.outstanding = v.outstanding;
    if (v.progress !== undefined && keep('progress')) out.progress = v.progress;
    if (v.due !== undefined && keep('due')) out.due = v.due;
    if (v.assignees && keep('assignees')) {
      if (v.assignees.length) out.assignees = [...v.assignees];
      else delete out.assignees;
    }
    return out;
  }

  function merged(task: Task): Task {
    const f = data.fields[task.id];
    let out: Task = { ...task };
    if (f) {
      if (f.agentId) out.agentId = f.agentId;
      if (f.folder) out.folder = f.folder;
      if (f.update) out.update = f.update;
      if (f.result) out.result = { ...f.result, files: [...f.result.files] };
      if (f.runIds?.length) out.runIds = [...f.runIds];
      if (f.attachments?.length) out.attachments = [...f.attachments];
      if (f.projectId) out.projectId = f.projectId;
      out = withValues(out, f.values);
    }
    return present(out);
  }

  /** Stamps the status label, id and role (and the priority and category) the person's lists give a task right now. */
  function present(task: Task): Task {
    const L = lists();
    const out: Task = { ...task };
    let sdef = findStatus(L.statuses, { id: task.statusId, label: task.status });
    if (!sdef && (task.source === 'local' || !task.status)) sdef = firstWithRole(L.statuses, 'todo') ?? L.statuses[0];
    if (sdef) {
      out.statusId = sdef.id;
      out.status = sdef.label;
      out.statusRole = sdef.role;
    } else {
      delete out.statusId;
      out.statusRole = guessRole(task.status);
    }
    const pdef = findOption(L.priorities, { id: task.priorityId, label: task.priority });
    if (pdef) {
      out.priorityId = pdef.id;
      out.priority = pdef.label;
    } else {
      delete out.priorityId;
      // A Dashed task shows only values that are in the list; a Notion task keeps the label Notion sent.
      if (task.source === 'local') delete out.priority;
    }
    const cdef = findOption(L.categories, { id: task.categoryId, label: task.category });
    if (cdef) {
      out.categoryId = cdef.id;
      out.category = cdef.label;
    } else {
      delete out.categoryId;
      if (task.source === 'local') delete out.category;
    }
    return out;
  }

  function list(): Task[] {
    return [...notionTasks, ...data.tasks]
      .map(merged)
      .sort((a, b) => (b.lastEdited ?? '').localeCompare(a.lastEdited ?? '') || a.title.localeCompare(b.title));
  }

  function find(id: unknown): Task | undefined {
    if (typeof id !== 'string') return undefined;
    return notionTasks.find((t) => t.id === id) ?? data.tasks.find((t) => t.id === id);
  }

  function mustFind(id: unknown): Task {
    const task = find(id);
    if (!task) throw new HttpError(404, 'No such task. Refresh the tasks and try again.');
    return task;
  }

  /** The saved tasks as text, taken before a change so a failed save can put them back. */
  const snapshotData = (): string => JSON.stringify(data);

  /**
   * Saves the local tasks. When the disk refuses, the change is taken back from `before` (a snapshotData() taken before it
   * was made), so Dashed never shows a task that was not saved, and the error goes on to the route (503).
   */
  async function persist(before?: string): Promise<void> {
    try {
      await deps.store.write(LOCAL_STORE, data);
    } catch (err) {
      // Back to the last copy that reached the disk (not this call's own snapshot: another save may have been in flight).
      const durable = deps.store.durable<LocalData>(LOCAL_STORE) ?? (before !== undefined ? (JSON.parse(before) as LocalData) : undefined);
      if (durable) Object.assign(data, durable);
      throw err;
    }
  }

  function publishList(): void {
    const tasks = list();
    const key = JSON.stringify(tasks);
    if (key === lastKey) return;
    lastKey = key;
    deps.bus.emit({ t: 'tasks', tasks });
  }

  function publishTask(task: Task): Task {
    const out = merged(task);
    deps.bus.emit({ t: 'task', task: out });
    lastKey = JSON.stringify(list());
    return out;
  }

  /** Puts Notion's reply in the list. Only a create adds a task; one that left the list meanwhile (trashed) stays out. */
  function replaceNotionTask(raw: unknown, fallback: Task, add = false): Task {
    const mapped = mapPage(raw, cfg()?.props ?? {}, schema);
    const task = mapped?.task ?? fallback;
    const i = notionTasks.findIndex((t) => t.id === task.id);
    if (i === -1 && !add) return task;
    if (mapped) lockedText.set(task.id, mapped.locked);
    if (i === -1) notionTasks = [task, ...notionTasks];
    else notionTasks = [...notionTasks.slice(0, i), task, ...notionTasks.slice(i + 1)];
    editSeq += 1;
    return task;
  }

  function fieldsFor(id: string): LocalFields {
    return (data.fields[id] ??= {});
  }

  function tidyFields(id: string): void {
    const f = data.fields[id];
    if (!f) return;
    if (f.values && !Object.keys(f.values).length) delete f.values;
    if (!f.agentId && !f.folder && !f.update && !f.result && !f.runIds?.length && !f.attachments?.length && !f.projectId && !f.values) delete data.fields[id];
  }

  /** Applies agentId, folder and attachments. Returns true when anything changed. */
  function applyLocalFields(id: string, agentId: string | null | undefined, folder: string | null | undefined, attachments?: string[], projectId?: string | null): boolean {
    let changed = false;
    if (projectId !== undefined) {
      const f = fieldsFor(id);
      const next = projectId ?? undefined;
      if (f.projectId !== next) {
        if (next) f.projectId = next;
        else delete f.projectId;
        changed = true;
      }
    }
    if (attachments !== undefined) {
      const f = fieldsFor(id);
      if ((f.attachments ?? []).join(',') !== attachments.join(',')) {
        if (attachments.length) f.attachments = attachments;
        else delete f.attachments;
        changed = true;
      }
    }
    if (agentId !== undefined) {
      const f = fieldsFor(id);
      const next = agentId ?? undefined;
      if (f.agentId !== next) {
        if (next) f.agentId = next;
        else delete f.agentId;
        changed = true;
      }
    }
    if (folder !== undefined) {
      const f = fieldsFor(id);
      const next = folder ?? undefined;
      if (f.folder !== next) {
        if (next) f.folder = next;
        else delete f.folder;
        changed = true;
      }
    }
    tidyFields(id);
    return changed;
  }

  // ---- values: what each field becomes, in the lists and in Notion

  function statusOf(ref: string): TaskStatusDef {
    const def = findStatusByRef(lists().statuses, ref);
    if (!def) throw bad(`"${truncate(ref, 60)}" is not one of your statuses.`);
    return def;
  }
  function optionOf(kind: 'priority' | 'category', ref: string): TaskOption {
    const L = lists();
    const def = findOptionByRef(kind === 'priority' ? L.priorities : L.categories, ref);
    if (!def) throw bad(`"${truncate(ref, 60)}" is not in your ${kind === 'priority' ? 'priorities' : 'categories'}.`);
    return def;
  }

  function optionValue(p: SchemaProp, ref: string | null): Json {
    if (ref === null) {
      if (p.type === 'status') throw bad('A status cannot be cleared.');
      return { select: null };
    }
    const wanted = ref.trim();
    const opt = p.options.find((o) => o.id === wanted) ?? p.options.find((o) => o.name.toLowerCase() === wanted.toLowerCase());
    if (!opt) throw bad(`Notion's ${p.name} list has no option called "${truncate(wanted, 60)}".`);
    return p.type === 'status' ? { status: { id: opt.id } } : { select: { id: opt.id } };
  }

  /** The Notion property value for one field, or undefined when Dashed keeps that field itself. */
  function notionValue(field: NotionField, f: Fields): { prop: SchemaProp; value: Json } | undefined {
    const p = writableProp(field);
    if (!p) return undefined;
    switch (field) {
      case 'title':
        return f.title === undefined ? undefined : { prop: p, value: { title: richText(f.title) } };
      case 'status':
        return f.status === undefined ? undefined : { prop: p, value: optionValue(p, f.status) };
      case 'priority':
      case 'category': {
        const v = f[field];
        return v === undefined ? undefined : { prop: p, value: optionValue(p, v) };
      }
      case 'description':
      case 'notes':
      case 'outstanding': {
        const v = f[field];
        return v === undefined ? undefined : { prop: p, value: { rich_text: v ? richText(v) : [] } };
      }
      case 'progress': {
        if (f.progress === undefined) return undefined;
        const pct = f.progress === null ? null : Math.round(f.progress * 100);
        // With no format the reader takes 1 or less as a fraction (toFraction), so 1% goes as 0.01, not as 1 (which reads as 100%).
        const v = f.progress === null ? null : p.format === 'percent' || (p.format === undefined && (pct ?? 0) <= 1) ? f.progress : pct;
        return { prop: p, value: { number: v } };
      }
      case 'due':
        return f.due === undefined ? undefined : { prop: p, value: { date: f.due ? { start: f.due } : null } };
      case 'assignees': {
        if (f.assignees === undefined) return undefined;
        if (p.type === 'multi_select') return { prop: p, value: { multi_select: f.assignees.map((name) => ({ name })) } };
        return { prop: p, value: { rich_text: f.assignees.length ? richText(f.assignees.join(', ')) : [] } };
      }
    }
  }

  /** Resolves the status, priority and category references of a request against the person's lists. */
  function resolveRefs(f: Fields): { statusId?: string; priorityId?: string | null; categoryId?: string | null } {
    return {
      ...(f.status !== undefined ? { statusId: statusOf(f.status).id } : {}),
      ...(f.priority !== undefined ? { priorityId: f.priority === null ? null : optionOf('priority', f.priority).id } : {}),
      ...(f.category !== undefined ? { categoryId: f.category === null ? null : optionOf('category', f.category).id } : {}),
    };
  }

  /** The request as Notion needs it: option references rewritten to the option ids of the mapped properties. */
  function forNotion(f: Fields, ids: ReturnType<typeof resolveRefs>): Fields {
    return {
      ...f,
      ...(ids.statusId !== undefined ? { status: ids.statusId } : {}),
      ...(ids.priorityId !== undefined ? { priority: ids.priorityId } : {}),
      ...(ids.categoryId !== undefined ? { category: ids.categoryId } : {}),
    };
  }

  function setValue(id: string, v: Partial<Record<keyof LocalValues, unknown>>): void {
    const values = (fieldsFor(id).values ??= {});
    for (const [k, val] of Object.entries(v)) {
      if (val === undefined) continue;
      if (val === null || (Array.isArray(val) && !val.length && k !== 'assignees')) delete (values as Record<string, unknown>)[k];
      else (values as Record<string, unknown>)[k] = val;
    }
    tidyFields(id);
  }

  /** Every page of the source, up to MAX_QUERY_PAGES reads; `more` is true when Notion had more than that. */
  async function queryAll(dataSourceId: string): Promise<{ pages: unknown[]; more: boolean }> {
    const out: unknown[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < MAX_QUERY_PAGES; i++) {
      const body: Json = { page_size: 100 };
      if (cursor) body.start_cursor = cursor;
      const res = await client.request('POST', `/v1/data_sources/${dataSourceId}/query`, body);
      out.push(...arr(res.results));
      cursor = res.has_more === true ? str(res.next_cursor) || undefined : undefined;
      if (!cursor) break;
    }
    return { pages: out, more: !!cursor };
  }

  function setState(next: NotionState): void {
    const wasOk = state.state === 'ok';
    state = next;
    if (next.state === 'ok') {
      if (!wasOk) deps.log.info(`Notion connected: reading ${cfg()?.title ?? 'the chosen source'}.`);
      lastProblem = '';
      return;
    }
    const problem = `${next.state}:${next.detail ?? ''}`;
    if (problem !== lastProblem) {
      lastProblem = problem;
      deps.log.warn(`Notion tasks: ${next.detail ?? next.state}`);
    }
  }

  function dropNotion(): void {
    schema = undefined;
    notionTasks = [];
    lockedText = new Map();
    loadedFor = '';
  }

  async function doRefresh(): Promise<void> {
    const startSeq = editSeq;
    const checkedAt = iso();
    const c = cfg();
    if (!token()) {
      integrationName = undefined;
      dropNotion();
      setState({ state: 'no_token', detail: NO_TOKEN_DETAIL, checkedAt });
      publishList();
      return;
    }
    if (!c) {
      dropNotion();
      setState({ state: 'not_configured', detail: NOT_CONFIGURED_DETAIL, checkedAt });
      publishList();
      return;
    }
    if (loadedFor && loadedFor !== c.dataSourceId) dropNotion();
    try {
      if (!integrationName) {
        const me = await client.request('GET', '/v1/users/me');
        integrationName = cleanLine(str(me.name), 100) || undefined;
      }
      const nextSchema = parseSchema(await client.request('GET', `/v1/data_sources/${c.dataSourceId}`));
      if (!titleProp(nextSchema) || !nextSchema.has(c.props.title ?? '')) {
        throw new ShapeError(`The source "${c.title}" in Notion no longer has the title property Dashed reads, so Dashed has stopped reading it. Choose it again in Settings.`);
      }
      const { pages, more } = await queryAll(c.dataSourceId);
      schema = nextSchema;
      loadedFor = c.dataSourceId;
      if (editSeq === startSeq) {
        const tasks: Task[] = [];
        const locked = new Map<string, readonly NotionField[]>();
        const seen = new Set<string>();
        for (const page of pages) {
          const m = mapPage(page, c.props, nextSchema);
          if (!m || seen.has(m.task.id)) continue;
          seen.add(m.task.id);
          tasks.push(m.task);
          locked.set(m.task.id, m.locked);
        }
        notionTasks = tasks;
        lockedText = locked;
      } else {
        // The person changed something while this read was in flight: keep those edits and read again shortly.
        if (followUp) clearTimeout(followUp);
        followUp = setTimeout(() => void tasks.refresh(), FOLLOW_UP_MS);
        followUp.unref?.();
      }
      const cap = MAX_QUERY_PAGES * 100;
      setState({ state: 'ok', integrationName, sourceTitle: c.title, checkedAt, ...(more ? { detail: `${c.title} has more than ${cap} rows. Dashed shows only the first ${cap}.` } : {}) });
      if (more && !truncatedWarned) deps.log.warn(`Notion tasks: ${c.title} has more than ${cap} rows, so Dashed shows only the first ${cap}.`);
      truncatedWarned = more;
    } catch (err) {
      const p = readProblem(err, c.title, integrationName);
      if (p.clear) dropNotion();
      setState({ state: p.state, detail: p.detail, integrationName, sourceTitle: c.title, checkedAt });
    }
    publishList();
  }

  async function ensureChecked(): Promise<void> {
    if (token() && cfg() && state.state === 'checking') await tasks.refresh();
  }

  async function patchStatus(task: Task, to: TaskStatusDef): Promise<Task> {
    const sp = writableProp('status');
    if (!sp) throw new HttpError(409, 'The status is not mapped to a property Dashed can write.');
    const page = await client.request('PATCH', `/v1/pages/${task.id}`, { properties: { [sp.id]: optionValue(sp, to.id) } });
    return replaceNotionTask(page, { ...task, status: to.label, lastEdited: iso() });
  }

  // ---- the local copy of a task (a Dashed task, or the fields Notion does not carry)

  function applyFieldsToLocal(task: Task, f: Fields, ids: ReturnType<typeof resolveRefs>): { next: Task; changed: boolean } {
    const next: Task = { ...task };
    const before = JSON.stringify(next);
    if (f.title !== undefined) next.title = cleanLine(f.title, LIMITS.title);
    if (ids.statusId !== undefined) {
      const def = lists().statuses.find((s) => s.id === ids.statusId) as TaskStatusDef;
      next.statusId = def.id;
      next.status = def.label;
    }
    for (const [key, idKey, labelKey] of [
      ['priority', 'priorityId', 'priority'],
      ['category', 'categoryId', 'category'],
    ] as const) {
      if (ids[idKey] === undefined) continue;
      const L = lists();
      const def = ids[idKey] === null ? undefined : (key === 'priority' ? L.priorities : L.categories).find((o) => o.id === ids[idKey]);
      if (def) {
        next[idKey] = def.id;
        next[labelKey] = def.label;
      } else {
        delete next[idKey];
        delete next[labelKey];
      }
    }
    const text = (k: 'description' | 'notes' | 'outstanding', max: number) => {
      if (f[k] === undefined) return;
      const v = f[k] ? cleanBlock(f[k] as string, max) : undefined;
      if (v) next[k] = v;
      else delete next[k];
    };
    text('description', LIMITS.description);
    text('notes', LIMITS.notes);
    text('outstanding', LIMITS.outstanding);
    if (f.progress !== undefined) {
      if (f.progress === null) delete next.progress;
      else next.progress = f.progress;
    }
    if (f.due !== undefined) {
      if (f.due === null) delete next.due;
      else next.due = f.due;
    }
    if (f.assignees !== undefined) {
      if (f.assignees.length) next.assignees = f.assignees.map((n) => cleanLine(n, LIMITS.assigneeName));
      else delete next.assignees;
    }
    return { next, changed: JSON.stringify(next) !== before };
  }

  /** The fields of a request that differ from the task as it shows now. */
  function changedFields(cur: Task, f: Fields, ids: ReturnType<typeof resolveRefs>): Fields {
    const out: Fields = {};
    if (f.title !== undefined && f.title !== cur.title) out.title = f.title;
    if (ids.statusId !== undefined && ids.statusId !== cur.statusId) out.status = f.status;
    if (ids.priorityId !== undefined && (ids.priorityId ?? null) !== (cur.priorityId ?? null)) out.priority = f.priority;
    if (ids.categoryId !== undefined && (ids.categoryId ?? null) !== (cur.categoryId ?? null)) out.category = f.category;
    for (const k of ['description', 'notes', 'outstanding'] as const) {
      if (f[k] !== undefined && (f[k] ?? '') !== (cur[k] ?? '')) out[k] = f[k];
    }
    if (f.progress !== undefined && (f.progress ?? null) !== (cur.progress ?? null)) out.progress = f.progress;
    if (f.due !== undefined && (f.due ?? '') !== (cur.due ?? '')) out.due = f.due;
    if (f.assignees !== undefined && f.assignees.join('\n') !== (cur.assignees ?? []).join('\n')) out.assignees = f.assignees;
    return out;
  }

  /** The Notion fields a change touches, split into what Notion takes and what stays in Dashed. */
  function splitChange(change: Fields): { toNotion: { field: NotionField; prop: SchemaProp; value: Json }[]; local: Fields } {
    const toNotion: { field: NotionField; prop: SchemaProp; value: Json }[] = [];
    const local: Fields = {};
    for (const field of NOTION_FIELDS) {
      if ((change as Record<string, unknown>)[field] === undefined) continue;
      const nv = notionValue(field, change);
      if (nv) toNotion.push({ field, ...nv });
      else (local as Record<string, unknown>)[field] = (change as Record<string, unknown>)[field];
    }
    return { toNotion, local };
  }

  function localValuesFrom(local: Fields, ids: ReturnType<typeof resolveRefs>): Partial<Record<keyof LocalValues, unknown>> {
    return {
      ...(local.status !== undefined ? { statusId: ids.statusId } : {}),
      ...(local.priority !== undefined ? { priorityId: ids.priorityId } : {}),
      ...(local.category !== undefined ? { categoryId: ids.categoryId } : {}),
      ...(local.description !== undefined ? { description: local.description } : {}),
      ...(local.notes !== undefined ? { notes: local.notes } : {}),
      ...(local.outstanding !== undefined ? { outstanding: local.outstanding } : {}),
      ...(local.progress !== undefined ? { progress: local.progress } : {}),
      ...(local.due !== undefined ? { due: local.due } : {}),
      ...(local.assignees !== undefined ? { assignees: local.assignees.map((n) => cleanLine(n, LIMITS.assigneeName)) } : {}),
    };
  }

  /** Moves local tasks (and the local values kept for Notion tasks) from removed list values to the chosen ones. */
  function migrateValues(moves: { statuses: Record<string, string>; priorities: Record<string, string | null>; categories: Record<string, string | null> }): number {
    const touched = new Set<string>();
    const swap = (map: Record<string, string | null>, id: string | undefined): { hit: boolean; to: string | null } =>
      id !== undefined && id in map ? { hit: true, to: map[id] } : { hit: false, to: null };
    data.tasks = data.tasks.map((t) => {
      const next: Task = { ...t };
      const s = swap(moves.statuses, t.statusId);
      if (s.hit && s.to) next.statusId = s.to;
      const p = swap(moves.priorities, t.priorityId);
      if (p.hit) {
        if (p.to) next.priorityId = p.to;
        else delete next.priorityId;
      }
      const c = swap(moves.categories, t.categoryId);
      if (c.hit) {
        if (c.to) next.categoryId = c.to;
        else delete next.categoryId;
      }
      if (s.hit || p.hit || c.hit) touched.add(t.id);
      return next;
    });
    for (const [id, f] of Object.entries(data.fields)) {
      const v = f.values;
      if (!v) continue;
      const s = swap(moves.statuses, v.statusId);
      if (s.hit) {
        if (s.to) v.statusId = s.to;
        else delete v.statusId;
        touched.add(id);
      }
      const p = swap(moves.priorities, v.priorityId);
      if (p.hit) {
        if (p.to) v.priorityId = p.to;
        else delete v.priorityId;
        touched.add(id);
      }
      const c = swap(moves.categories, v.categoryId);
      if (c.hit) {
        if (c.to) v.categoryId = c.to;
        else delete v.categoryId;
        touched.add(id);
      }
      tidyFields(id);
    }
    return touched.size;
  }

  /** Counts the local tasks that use each list value, for the "move those tasks" check. */
  function usage(): { statuses: Map<string, number>; priorities: Map<string, number>; categories: Map<string, number> } {
    const u = { statuses: new Map<string, number>(), priorities: new Map<string, number>(), categories: new Map<string, number>() };
    const bump = (m: Map<string, number>, id: string | undefined) => {
      if (id) m.set(id, (m.get(id) ?? 0) + 1);
    };
    for (const t of data.tasks) {
      bump(u.statuses, t.statusId);
      bump(u.priorities, t.priorityId);
      bump(u.categories, t.categoryId);
    }
    for (const f of Object.values(data.fields)) {
      bump(u.statuses, f.values?.statusId);
      bump(u.priorities, f.values?.priorityId);
      bump(u.categories, f.values?.categoryId);
    }
    return u;
  }

  const saveSettings = (patch: Partial<Settings>): Promise<Settings> => {
    if (!opts.updateSettings) throw new HttpError(500, 'Dashed cannot save settings from here.');
    return opts.updateSettings(patch);
  };

  const tasks: TasksFull & { changeListsNow(req: TaskListsRequest): Promise<TaskListsResponse> } = {
    list,

    get(id) {
      const task = find(id);
      return task ? merged(task) : undefined;
    },

    refresh(): Promise<void> {
      inflight ??= doRefresh()
        .catch((err) => deps.log.error('Notion refresh failed', redact(String((err as Error)?.message ?? err))))
        .finally(() => {
          inflight = undefined;
        });
      return inflight;
    },

    status(): NotionState {
      if (!token()) return { state: 'no_token', detail: NO_TOKEN_DETAIL, checkedAt: state.checkedAt };
      const c = cfg();
      if (!c) return { state: 'not_configured', detail: NOT_CONFIGURED_DETAIL, checkedAt: state.checkedAt };
      return { ...state, sourceTitle: c.title };
    },

    async create(req: CreateTaskRequest): Promise<Task> {
      const r = obj(req);
      const f = parseFields(r, true);
      const agentId = inputAgent(r.agentId);
      const folder = inputFolder(r.folder);
      const attachments = inputAttachments(r.attachments);
      const projectId = inputProject(r.projectId);
      const L = lists();
      const before = snapshotData();
      const fallbackStatus = firstWithRole(L.statuses, 'todo') ?? L.statuses[0];
      const ids = resolveRefs(f);
      const statusId = ids.statusId ?? fallbackStatus.id;
      const full: Fields = { ...f, status: statusId };
      const idsFull = { ...ids, statusId };

      await ensureChecked();
      let task: Task;
      if (connected()) {
        const { toNotion, local } = splitChange(forNotion(full, idsFull));
        const properties: Json = {};
        for (const w of toNotion) properties[w.prop.id] = w.value;
        let page: Json;
        try {
          page = await client.request('POST', '/v1/pages', {
            parent: { type: 'data_source_id', data_source_id: (cfg() as NotionConnection).dataSourceId },
            properties,
          });
        } catch (err) {
          throw writeProblem(err, true);
        }
        const id = str(page.id);
        if (!NOTION_ID.test(id)) {
          throw new HttpError(502, 'Notion did not say which page it created. Check Notion before trying again, so it is not added twice.');
        }
        task = replaceNotionTask(page, compact({
          id,
          source: 'notion' as const,
          title: cleanLine(f.title as string, LIMITS.title),
          status: L.statuses.find((s) => s.id === statusId)?.label ?? '',
          priority: f.priority ? L.priorities.find((o) => o.id === idsFull.priorityId)?.label : undefined,
          category: f.category ? L.categories.find((o) => o.id === idsFull.categoryId)?.label : undefined,
          description: f.description ? cleanBlock(f.description, LIMITS.description) : undefined,
          due: f.due ?? undefined,
          url: notionUrl(page.url),
          lastEdited: iso(),
        }), true);
        setValue(task.id, localValuesFrom(local, idsFull));
      } else {
        const id = `local-${data.nextLocal}`;
        data.nextLocal += 1;
        const blank: Task = { id, source: 'local', title: '', status: '', lastEdited: iso() };
        task = applyFieldsToLocal(blank, full, idsFull).next;
        data.tasks.push(task);
      }
      applyLocalFields(task.id, agentId, folder, attachments, projectId);
      await persist(before);
      return publishTask(task);
    },

    async update(id: string, req: UpdateTaskRequest): Promise<Task> {
      const task = mustFind(id);
      const r = obj(req);
      const f = parseFields(r, false);
      const agentId = inputAgent(r.agentId);
      const folder = inputFolder(r.folder);
      const attachments = inputAttachments(r.attachments);
      const projectId = inputProject(r.projectId);
      const ids = resolveRefs(f);
      const cur = merged(task);
      const change = changedFields(cur, f, ids);
      const before = snapshotData();

      if (task.source === 'local') {
        const i = data.tasks.findIndex((t) => t.id === task.id);
        const { next, changed } = applyFieldsToLocal(task, change, resolveRefs(change));
        if (changed) next.lastEdited = iso();
        data.tasks[i] = next;
        applyLocalFields(task.id, agentId, folder, attachments, projectId);
        await persist(before);
        return publishTask(next);
      }

      // A Notion task: only properties that really change are sent; the rest of the change stays in Dashed.
      const { toNotion, local } = splitChange(forNotion(change, resolveRefs(change)));
      const wantsNotion = toNotion.length > 0;
      if (wantsNotion && !connected()) throw notConnected(state.detail);
      const lockedNow = lockedText.get(task.id) ?? [];
      const blocked = toNotion.find((w) => lockedNow.includes(w.field));
      if (blocked) throw new HttpError(409, LOCKED_TEXT[blocked.field as keyof typeof LOCKED_TEXT]);

      const properties: Json = {};
      for (const w of toNotion) properties[w.prop.id] = w.value;
      // Notion first. If it refuses, nothing changes here either.
      let current = task;
      let page: Json | undefined;
      if (wantsNotion) {
        try {
          page = await client.request('PATCH', `/v1/pages/${task.id}`, { properties });
        } catch (err) {
          throw writeProblem(err);
        }
      }
      const localChanged = applyLocalFields(task.id, agentId, folder, attachments, projectId);
      const lv = localValuesFrom(local, resolveRefs(change));
      const valuesChanged = Object.keys(lv).length > 0;
      if (valuesChanged) setValue(task.id, lv);
      if (localChanged || valuesChanged) await persist(before);
      if (page) {
        const fallback: Task = { ...task, lastEdited: iso() };
        if (change.title !== undefined) fallback.title = cleanLine(change.title, LIMITS.title);
        if (change.status !== undefined) fallback.status = statusOf(change.status).label;
        if (change.progress !== undefined) fallback.progress = change.progress ?? undefined;
        if (change.due !== undefined) fallback.due = change.due ?? undefined;
        for (const k of ['description', 'notes', 'outstanding'] as const) {
          if (change[k] !== undefined) fallback[k] = change[k] ? cleanBlock(change[k] as string, k === 'notes' ? MAX_NOTES : LIMITS.description) : undefined;
        }
        current = replaceNotionTask(page, compact(fallback));
        // The task left the source while this was on its way: answer, but do not put it back on the board.
        if (!notionTasks.some((t) => t.id === current.id)) return merged(current);
      }
      return publishTask(current);
    },

    async remove(id: string): Promise<{ id: string; where: 'local' | 'notion' }> {
      const task = mustFind(id);
      const before = snapshotData();
      if (task.source === 'local') {
        data.tasks = data.tasks.filter((t) => t.id !== task.id);
        delete data.fields[task.id];
        await persist(before);
        publishList();
        deps.log.info(`Task deleted (Dashed only): ${truncate(task.title, 80)}`);
        return { id: task.id, where: 'local' };
      }
      if (!connected()) throw notConnected(state.detail);
      try {
        // In Notion's trash, not gone: the person can restore it there for 30 days.
        await client.request('PATCH', `/v1/pages/${task.id}`, { in_trash: true });
      } catch (err) {
        throw writeProblem(err);
      }
      notionTasks = notionTasks.filter((t) => t.id !== task.id);
      lockedText.delete(task.id);
      editSeq += 1; // a refresh already under way must not bring it back
      delete data.fields[task.id];
      await persist(before);
      publishList();
      deps.log.info(`Task moved to the Notion trash: ${truncate(task.title, 80)}`);
      return { id: task.id, where: 'notion' };
    },

    async setUpdate(id: string, update: TaskUpdate): Promise<Task> {
      const task = mustFind(id);
      const before = snapshotData();
      fieldsFor(task.id).update = inputUpdate(update, iso(), lists().statuses);
      await persist(before);
      return publishTask(task);
    },

    async postUpdate(id: string): Promise<Task> {
      const task = mustFind(id);
      if (task.source === 'local') throw bad('This task lives only in Dashed, so there is no Notion page to post the update to.');
      const update = data.fields[task.id]?.update;
      if (!update) throw bad('There is no update for this task yet. Run triage first.');
      if (!connected()) throw notConnected(state.detail);
      const message = updateMessage(update, new Date(now()));
      try {
        await client.request('POST', '/v1/comments', { parent: { page_id: task.id }, rich_text: richText(message) });
      } catch (err) {
        throw writeProblem(err);
      }
      const before = snapshotData();
      fieldsFor(task.id).update = { ...update, postedToNotion: iso() };
      await persist(before);
      return publishTask(task);
    },

    async addComment(id: string, text: string): Promise<Task> {
      const task = mustFind(id);
      if (task.source === 'local') throw bad('This task lives only in Dashed, so there is no Notion page to comment on.');
      const body = typeof text === 'string' ? redact(text.replace(/\r\n/g, '\n').trim()) : '';
      if (!body) throw bad('The comment is empty.');
      if (body.length > 8000) throw bad('The comment is too long. Keep it under 8,000 characters.');
      if (!connected()) throw notConnected(state.detail);
      try {
        await client.request('POST', '/v1/comments', { parent: { page_id: task.id }, rich_text: richText(body) });
      } catch (err) {
        throw writeProblem(err);
      }
      return merged(task);
    },

    async applyStatuses(items): Promise<{ ok: number; failed: string[] }> {
      let ok = 0;
      const failed: string[] = [];
      let localChanged = false;
      let changed = false;
      for (const item of arr(items).slice(0, 500)) {
        const taskId = str(obj(item).taskId);
        const to = typeof obj(item).to === 'string' ? findStatusByRef(lists().statuses, obj(item).to as string) : undefined;
        const task = find(taskId);
        if (!task || !to) {
          failed.push(taskId || 'unknown task');
          continue;
        }
        if (merged(task).statusId === to.id) {
          ok += 1;
          continue;
        }
        if (task.source === 'local') {
          const i = data.tasks.findIndex((t) => t.id === task.id);
          data.tasks[i] = { ...task, statusId: to.id, status: to.label, lastEdited: iso() };
          localChanged = true;
          changed = true;
          ok += 1;
          continue;
        }
        if (!writableProp('status')) {
          setValue(task.id, { statusId: to.id });
          localChanged = true;
          changed = true;
          ok += 1;
          continue;
        }
        if (!connected()) {
          failed.push(task.id);
          continue;
        }
        try {
          await patchStatus(task, to);
          changed = true;
          ok += 1;
        } catch (err) {
          failed.push(task.id);
          deps.log.warn(`Notion did not take a status change: ${writeProblem(err).message}`);
        }
      }
      if (localChanged) await persist();
      if (changed) publishList();
      return { ok, failed };
    },

    async setResult(id: string, result: TaskResult | undefined): Promise<Task> {
      const task = mustFind(id);
      const before = snapshotData();
      if (result) fieldsFor(task.id).result = { ...result, files: [...result.files] };
      else delete data.fields[task.id]?.result;
      tidyFields(task.id);
      await persist(before);
      return publishTask(task);
    },

    async linkRun(taskId: string, runId: string): Promise<void> {
      const task = find(taskId);
      if (!task || typeof runId !== 'string' || !runId || runId.length > 100) return;
      const f = fieldsFor(task.id);
      const runs = (f.runIds ?? []).filter((r) => r !== runId);
      runs.push(runId);
      f.runIds = runs.slice(-MAX_RUN_IDS);
      await persist();
      publishTask(task);
    },

    // ---- the lists

    // One list edit at a time, so the version check and the save of two quick requests cannot interleave.
    changeLists(req: TaskListsRequest): Promise<TaskListsResponse> {
      const run = listsQueue.then(() => tasks.changeListsNow(req));
      listsQueue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },

    async changeListsNow(req: TaskListsRequest): Promise<TaskListsResponse> {
      const body = obj(req);
      if (body.rev !== (deps.settings().taskListsRev ?? 0)) throw new HttpError(409, STALE_LISTS);
      const cur = lists();
      const patch: Partial<Settings> = { taskListsRev: (deps.settings().taskListsRev ?? 0) + 1 };
      const next: Lists = { ...cur };
      const linked = Boolean(cfg());
      const sameFromNotion = <T extends { id: string; label: string }>(a: readonly T[], b: readonly T[]) =>
        a.length === b.length && a.every((x) => b.some((y) => y.id === x.id && y.label === x.label));
      const FROM_NOTION = 'These lists come from Notion. Change them in Notion, then choose Update from Notion in Settings. You can still change what each status means.';

      if (body.statuses !== undefined) {
        // A list that already lacks a role (read from Notion, or kept after it was disconnected) must be fixable one step
        // at a time: an edit is accepted when it does not make the missing roles worse.
        const c = checkStatuses(body.statuses, false);
        if (!c.ok) throw bad(c.error);
        const before = missingRoles(cur.statuses);
        const grew = missingRoles(c.value).filter((r) => !before.includes(r));
        if (grew.length) throw bad(`Keep at least one status that means ${ROLE_LABEL[grew[0]].toLowerCase()}.`);
        if (linked && !sameFromNotion(c.value, cur.statuses)) throw new HttpError(409, FROM_NOTION);
        next.statuses = c.value;
        patch.taskStatuses = c.value;
      }
      if (body.priorities !== undefined) {
        const c = checkOptions(body.priorities, 'priority');
        if (!c.ok) throw bad(c.error);
        if (linked && cfg()?.props.priority && !sameFromNotion(c.value, cur.priorities)) throw new HttpError(409, FROM_NOTION);
        next.priorities = c.value;
        patch.taskPriorities = c.value;
      }
      if (body.categories !== undefined) {
        const c = checkOptions(body.categories, 'category');
        if (!c.ok) throw bad(c.error);
        if (linked && cfg()?.props.category && !sameFromNotion(c.value, cur.categories)) throw new HttpError(409, FROM_NOTION);
        next.categories = c.value;
        patch.taskCategories = c.value;
      }

      // Every removed value that tasks still use needs a place to move them.
      const used = usage();
      const moveTo = obj(body.moveTo);
      const moves = { statuses: {} as Record<string, string>, priorities: {} as Record<string, string | null>, categories: {} as Record<string, string | null> };
      const plan = <T extends { id: string; label: string }>(
        kind: 'statuses' | 'priorities' | 'categories',
        before: readonly T[],
        after: readonly T[],
        noun: string,
        mayClear: boolean,
      ) => {
        const asked = obj(moveTo[kind]);
        for (const gone of before.filter((b) => !after.some((a) => a.id === b.id))) {
          const n = used[kind].get(gone.id) ?? 0;
          if (!n) continue;
          const target = asked[gone.id];
          const ok = typeof target === 'string' ? after.some((a) => a.id === target) : mayClear && target === null;
          if (!ok) {
            throw new HttpError(409, `${n} ${n === 1 ? 'task uses' : 'tasks use'} the ${noun} "${gone.label}". Choose where to move ${n === 1 ? 'it' : 'them'} first.`);
          }
          (moves[kind] as Record<string, string | null>)[gone.id] = target as string | null;
        }
      };
      plan('statuses', cur.statuses, next.statuses, 'status', false);
      plan('priorities', cur.priorities, next.priorities, 'priority', true);
      plan('categories', cur.categories, next.categories, 'category', true);

      // Check, bump and save the new version before any await; the tasks are written out afterwards.
      const moved = migrateValues(moves);
      // Both writes are awaited together, so a failure in one cannot leave the other as an unhandled rejection.
      const saving = saveSettings(patch);
      const results = await Promise.allSettled([moved ? persist() : Promise.resolve(), saving]);
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) throw failed.reason;
      const settings = (results[1] as PromiseFulfilledResult<Settings>).value;
      publishList();
      return { settings, moved };
    },

    // ---- the Notion connection

    async notionSources(): Promise<NotionSource[]> {
      if (!token()) throw new HttpError(503, `Notion is not connected. ${NO_TOKEN_DETAIL}`);
      const out: NotionSource[] = [];
      try {
        let cursor: string | undefined;
        for (let i = 0; i < MAX_SEARCH_PAGES; i++) {
          const body: Json = { filter: { property: 'object', value: 'data_source' }, page_size: 100 };
          if (cursor) body.start_cursor = cursor;
          const res = await client.request('POST', '/v1/search', body);
          for (const raw of arr(res.results)) {
            const o = obj(raw);
            const id = str(o.id);
            if (!NOTION_ID.test(id) || str(o.object) !== 'data_source' || o.in_trash === true || o.archived === true) continue;
            const title = cleanLine(plain(o.title) || str(o.name), 120) || 'Untitled';
            const parent = obj(o.parent);
            const databaseId = str(parent.database_id) || str(obj(o.database_parent).database_id);
            out.push({ id, title, ...(NOTION_ID.test(databaseId) ? { databaseId } : {}) });
          }
          cursor = res.has_more === true ? str(res.next_cursor) || undefined : undefined;
          if (!cursor) break;
        }
      } catch (err) {
        throw writeProblem(err);
      }
      return out.sort((a, b) => a.title.localeCompare(b.title));
    },

    async notionInspect(dataSourceId: string): Promise<NotionInspectResponse> {
      if (!token()) throw new HttpError(503, `Notion is not connected. ${NO_TOKEN_DETAIL}`);
      if (typeof dataSourceId !== 'string' || !NOTION_ID.test(dataSourceId)) throw bad('That is not a Notion data source id.');
      let raw: Json;
      try {
        raw = await client.request('GET', `/v1/data_sources/${dataSourceId}`);
      } catch (err) {
        if (err instanceof NotionError && (err.status === 404 || err.code === 'object_not_found')) {
          throw new HttpError(404, 'Notion cannot see that data source. In Notion, open it, choose ••• > Connections, and add your integration.');
        }
        throw writeProblem(err);
      }
      const sch = parseSchema(raw);
      if (!titleProp(sch)) throw new HttpError(409, 'That data source has no title property, so Dashed cannot read tasks from it.');
      const saved = cfg();
      const same = saved && saved.dataSourceId.replace(/-/g, '').toLowerCase() === dataSourceId.replace(/-/g, '').toLowerCase();
      const roles: Record<string, StatusRole> = {};
      if (same && saved.props.status) {
        const sp = sch.get(saved.props.status);
        for (const o of sp?.options ?? []) {
          const hit = lists().statuses.find((s) => s.id === o.id);
          if (hit) roles[o.id] = hit.role;
        }
      }
      return {
        dataSourceId,
        databaseId: str(obj(raw.parent).database_id),
        title: cleanLine(plain(raw.title) || str(raw.name), 120) || 'Untitled',
        properties: [...sch.values()].map((p) => ({ name: p.name, type: p.type, ...(p.options.length ? { options: p.options } : {}) })),
        props: same ? saved.props : autoMap(sch),
        ...(Object.keys(roles).length ? { roles } : {}),
      };
    },

    async notionConnect(req: NotionConnectRequest): Promise<Settings> {
      const r = obj(req);
      const info = await tasks.notionInspect(str(r.dataSourceId));
      const sch = parseSchema(await client.request('GET', `/v1/data_sources/${info.dataSourceId}`));
      const mapping = checkMapping(sch, r.props);
      if (!mapping.ok) throw bad(mapping.error);
      const roles: Record<string, StatusRole> = {};
      for (const [k, v] of Object.entries(obj(r.roles))) if (['todo', 'active', 'waiting', 'done', 'parked'].includes(String(v))) roles[k] = v as StatusRole;
      const derived = listsFromSchema(sch, mapping.value, roles);
      if (!derived.ok) throw bad(`${derived.error} ${CAPS_NOTE}`);

      // Local tasks keep their place: matched to the new lists by name, anything unmatched goes to the first to-do status.
      const old = lists();
      const nextLists: Lists = {
        statuses: derived.value.statuses ? repairRoles(derived.value.statuses, unsetRoles(derived.value.statuses, roles)) : old.statuses,
        priorities: derived.value.priorities ?? old.priorities,
        categories: derived.value.categories ?? old.categories,
      };
      const todo = firstWithRole(nextLists.statuses, 'todo') ?? nextLists.statuses[0];
      data.tasks = data.tasks.map((t) => {
        const next: Task = { ...t };
        const s = findStatus(nextLists.statuses, { label: old.statuses.find((x) => x.id === t.statusId)?.label ?? t.status });
        next.statusId = (s ?? todo).id;
        next.status = (s ?? todo).label;
        const p = findOption(nextLists.priorities, { label: old.priorities.find((x) => x.id === t.priorityId)?.label });
        if (p) next.priorityId = p.id;
        else delete next.priorityId;
        const c = findOption(nextLists.categories, { label: old.categories.find((x) => x.id === t.categoryId)?.label });
        if (c) next.categoryId = c.id;
        else delete next.categoryId;
        return next;
      });
      for (const [id, f] of Object.entries(data.fields)) {
        const v = f.values;
        if (!v) continue;
        const s = findStatus(nextLists.statuses, { label: old.statuses.find((x) => x.id === v.statusId)?.label });
        if (s) v.statusId = s.id;
        else delete v.statusId;
        const p = findOption(nextLists.priorities, { label: old.priorities.find((x) => x.id === v.priorityId)?.label });
        if (p) v.priorityId = p.id;
        else delete v.priorityId;
        const c = findOption(nextLists.categories, { label: old.categories.find((x) => x.id === v.categoryId)?.label });
        if (c) v.categoryId = c.id;
        else delete v.categoryId;
        tidyFields(id);
      }
      await persist();

      dropNotion();
      state = { state: 'checking' };
      const settings = await saveSettings({
        notion: { dataSourceId: info.dataSourceId, databaseId: info.databaseId, title: info.title, props: mapping.value },
        taskStatuses: nextLists.statuses,
        taskPriorities: nextLists.priorities,
        taskCategories: nextLists.categories,
        taskListsRev: (deps.settings().taskListsRev ?? 0) + 1,
      });
      await tasks.refresh();
      return settings;
    },

    async notionDisconnect(): Promise<Settings> {
      dropNotion();
      state = { state: 'checking' };
      const settings = await saveSettings({ notion: undefined });
      await tasks.refresh();
      return settings;
    },

    start(): void {
      if (timer) return;
      void tasks.refresh();
      timer = setInterval(() => void tasks.refresh(), opts.refreshMs ?? REFRESH_MS);
      timer.unref?.();
    },

    stop(): void {
      if (timer) clearInterval(timer);
      if (followUp) clearTimeout(followUp);
      timer = undefined;
      followUp = undefined;
    },
  };
  return tasks;
}

function inputUpdate(v: unknown, nowIso: string, statuses: readonly TaskStatusDef[]): TaskUpdate {
  const o = obj(v);
  if (!TASK_STATES.includes(o.state as TaskState)) throw bad('The update needs a known state.');
  if (!WAITING_ON.includes(o.waitingOn as WaitingOn)) throw bad('The update needs to say who it is waiting on.');
  const text = (x: unknown, max: number) => (typeof x === 'string' ? redact(truncate(x.trim(), max)) : '');
  const date = (x: unknown) => (typeof x === 'string' && Number.isFinite(Date.parse(x)) ? x : undefined);
  const suggested = typeof o.suggestedStatus === 'string' ? findStatusByRef(statuses, o.suggestedStatus) : undefined;
  const update: TaskUpdate = {
    at: date(o.at) ?? nowIso,
    state: o.state as TaskState,
    whereItIs: text(o.whereItIs, 2000),
    nextStep: text(o.nextStep, 2000),
    waitingOn: o.waitingOn as WaitingOn,
    waitingSince: date(o.waitingSince),
    suggestedAgent: typeof o.suggestedAgent === 'string' ? truncate(o.suggestedAgent, 100) : undefined,
    suggestedPrompt: typeof o.suggestedPrompt === 'string' ? redact(truncate(o.suggestedPrompt, 4000)) : undefined,
    suggestedStatus: suggested?.label,
    evidence: Array.isArray(o.evidence)
      ? o.evidence
          .filter((e): e is string => typeof e === 'string')
          .slice(0, 12)
          .map((e) => redact(truncate(e, 500)))
      : undefined,
    postedToNotion: date(o.postedToNotion),
  };
  return compact(redactDeep(update));
}

export const createTasks: CreateTasks = (deps) => createTasksWith(deps);
