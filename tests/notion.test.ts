// Tasks: local tasks, the editable lists, and the optional Notion connection. fetch is mocked; nothing reaches
// api.notion.com.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerEvent } from '../shared/api.ts';
import type { Settings, Task, TaskUpdate } from '../shared/types.ts';
import { DEFAULT_SETTINGS, migrateSettings } from '../shared/types.ts';
import { AUTOPILOT_PAUSED, hasDoneRole, missingRoles, repairRoles } from '../shared/tasks.ts';
import { autoStartBlock, scheduleDecision } from '../server/orchestrator.ts';
import type { AgentDef } from '../shared/types.ts';
import type { BaseDeps } from '../server/contracts.ts';
import { Bus } from '../server/events.ts';
import { HttpError } from '../server/http.ts';
import { JsonStore } from '../server/store.ts';
import {
  LOCAL_STORE,
  NOT_CONFIGURED_DETAIL,
  NO_TOKEN_DETAIL,
  NOTION_VERSION,
  autoMap,
  createTasksWith,
  listsFromSchema,
  notionRoute,
  parseSchema,
  richText,
  updateMessage,
} from '../server/integrations/notion.ts';
import type { TasksOptions } from '../server/integrations/notion.ts';

const TOKEN = 'ntn_test_token_that_is_not_real_000000000000';
const EM_DASH = String.fromCharCode(0x2014);
const ENV = { NOTION_TOKEN: TOKEN };
const DB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const P3 = '33333333-3333-4333-8333-333333333333';
const P4 = '44444444-4444-4444-8444-444444444444';
const NEW_PAGE = '55555555-5555-4555-8555-555555555555';

type Json = Record<string, unknown>;
type Call = { method: string; path: string; headers: Record<string, string>; body?: Json; at: number };

const rt = (...parts: string[]) => parts.filter(Boolean).map((s) => ({ type: 'text', text: { content: s }, plain_text: s }));
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const notFound = () => json({ object: 'error', status: 404, code: 'object_not_found', message: 'Could not find it.' }, 404);

const opts = (names: string[], prefix: string) => names.map((n, i) => ({ id: `${prefix}-${i}`, name: n }));

const SCHEMA = {
  object: 'data_source',
  id: DS,
  title: rt('Team Tasks'),
  parent: { type: 'database_id', database_id: DB },
  properties: {
    'Task name': { id: 'title', name: 'Task name', type: 'title', title: {} },
    Status: { id: 'st%3A1', name: 'Status', type: 'select', select: { options: opts(['Not Started', 'In Progress', 'Testing', 'Completed', 'On Hold'], 'status') } },
    Priority: { id: 'pr%3A1', name: 'Priority', type: 'select', select: { options: opts(['P1 - Critical', 'P2 - High', 'P3 - Medium', 'P4 - Low'], 'prio') } },
    Category: { id: 'ca%3A1', name: 'Category', type: 'select', select: { options: opts(['Operations', 'Marketing', 'Support', 'Admin'], 'cat') } },
    Description: { id: 'de%3A1', name: 'Description', type: 'rich_text', rich_text: {} },
    Notes: { id: 'no%3A1', name: 'Notes', type: 'rich_text', rich_text: {} },
    Outstanding: { id: 'or%3A1', name: 'Outstanding', type: 'rich_text', rich_text: {} },
    Progress: { id: 'pg%3A1', name: 'Progress', type: 'number', number: { format: 'percent' } },
    'Due Date': { id: 'dd%3A1', name: 'Due Date', type: 'date', date: {} },
    Assignee: { id: 'as%3A1', name: 'Assignee', type: 'people', people: {} },
    'Last Updated': { id: 'lu%3A1', name: 'Last Updated', type: 'last_edited_time', last_edited_time: {} },
  },
};

interface PageOpts {
  title?: string[];
  status?: string;
  priority?: string;
  category?: string;
  notes?: string;
  description?: string;
  progress?: number | null;
  due?: string;
  people?: string[];
  edited?: string;
}

function page(id: string, o: PageOpts = {}): Json {
  const sel = (name?: string) => (name ? { id: `opt-${name}`, name } : null);
  return {
    object: 'page',
    id,
    url: `https://www.notion.so/Task-${id.replace(/-/g, '')}`,
    last_edited_time: o.edited ?? '2026-11-10T00:00:00.000Z',
    in_trash: false,
    properties: {
      'Task name': { id: 'title', type: 'title', title: rt(...(o.title ?? ['Untitled'])) },
      Status: { id: 'st%3A1', type: 'select', select: sel(o.status) },
      Priority: { id: 'pr%3A1', type: 'select', select: sel(o.priority) },
      Category: { id: 'ca%3A1', type: 'select', select: sel(o.category) },
      Description: { id: 'de%3A1', type: 'rich_text', rich_text: rt(o.description ?? '') },
      Notes: { id: 'no%3A1', type: 'rich_text', rich_text: rt(o.notes ?? '') },
      Outstanding: { id: 'or%3A1', type: 'rich_text', rich_text: [] },
      Progress: { id: 'pg%3A1', type: 'number', number: o.progress ?? null },
      'Due Date': { id: 'dd%3A1', type: 'date', date: o.due ? { start: o.due, end: null } : null },
      Assignee: { id: 'as%3A1', type: 'people', people: (o.people ?? []).map((name, i) => ({ object: 'user', id: `user-${i}`, name })) },
      'Last Updated': { id: 'lu%3A1', type: 'last_edited_time', last_edited_time: o.edited ?? '2026-11-10T00:00:00.000Z' },
    },
  };
}

const PAGES_A = [
  page(P1, { title: ['Website ', 'refresh'], status: 'In Progress', priority: 'P2 - High', category: 'Marketing', progress: 0.4, due: '2026-11-30', people: ['Alex'], notes: 'Waiting on copy.', edited: '2026-11-15T00:00:00.000Z' }),
  page(P2, { title: ['Phone system move'], status: 'Testing', notes: 'Call the client on 0412 345 678 or email client@example.com', edited: '2026-11-14T00:00:00.000Z' }),
];
const PAGES_B = [page(P3, { title: [''], status: 'Not Started' }), page(P4, { title: ['Contacts clean-up'], status: '', edited: '2026-11-01T00:00:00.000Z' })];

interface Server {
  shared?: boolean;
  pages?: Json[][];
  sources?: Json[];
  /** Override one route; return undefined to fall through. */
  override?: (method: string, p: string, body: Json | undefined) => Response | undefined;
}

let clock = Date.parse('2026-11-16T09:00:00.000Z');
let calls: Call[] = [];
let restoreFetch: () => void = () => undefined;

function serve(s: Server = {}): void {
  const original = globalThis.fetch;
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    assert.equal(url.origin, 'https://api.notion.com');
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Json) : undefined;
    calls.push({ method, path: url.pathname, headers: Object.fromEntries(new Headers(init.headers).entries()), body, at: clock });
    const hit = s.override?.(method, url.pathname, body);
    if (hit) return hit;
    if (method === 'GET' && url.pathname === '/v1/users/me') return json({ object: 'user', id: 'bot-1', name: 'api', type: 'bot', bot: {} });
    if (method === 'POST' && url.pathname === '/v1/search') {
      return json({ object: 'list', results: s.sources ?? [{ object: 'data_source', id: DS, title: rt('Team Tasks'), parent: { type: 'database_id', database_id: DB } }], has_more: false, next_cursor: null });
    }
    if (method === 'GET' && url.pathname === `/v1/data_sources/${DS}`) return s.shared === false ? notFound() : json(SCHEMA);
    if (method === 'POST' && url.pathname === `/v1/data_sources/${DS}/query`) {
      const pages = s.pages ?? [PAGES_A, PAGES_B];
      const i = body?.start_cursor ? Number(String(body.start_cursor).slice(7)) : 0;
      const more = i + 1 < pages.length;
      return json({ object: 'list', results: pages[i] ?? [], has_more: more, next_cursor: more ? `cursor-${i + 1}` : null });
    }
    return json({ object: 'error', status: 400, code: 'validation_error', message: `unexpected ${method} ${url.pathname}` }, 400);
  }) as typeof fetch;
  restoreFetch = () => void (globalThis.fetch = original);
}

let tmp: string;
let events: ServerEvent[];
let logs: string[];
let deps: BaseDeps;
let settings: Settings;

const schema = () => parseSchema(SCHEMA);

/** Settings as they are after the person connected the source with the guessed mapping. */
function linked(): Settings {
  const sch = schema();
  const props = autoMap(sch);
  const lists = listsFromSchema(sch, props);
  assert.ok(lists.ok);
  return {
    ...DEFAULT_SETTINGS,
    taskStatuses: lists.value.statuses ?? [],
    taskPriorities: lists.value.priorities ?? [],
    taskCategories: lists.value.categories ?? [],
    notion: { dataSourceId: DS, databaseId: DB, title: 'Team Tasks', props },
  };
}

function make(o: TasksOptions = {}) {
  return createTasksWith(deps, {
    env: ENV,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    minIntervalMs: 0,
    updateSettings: async (patch) => {
      settings = { ...settings, ...patch };
      if ('notion' in patch && patch.notion === undefined) delete settings.notion;
      return settings;
    },
    ...o,
  });
}

/** A module reading the Notion source the person connected. */
function makeLinked(o: TasksOptions = {}) {
  settings = linked();
  return make(o);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-tasks-'));
  events = [];
  logs = [];
  settings = { ...DEFAULT_SETTINGS };
  const bus = new Bus();
  bus.on((e) => events.push(e));
  const log = (level: string) => (msg: string, extra?: unknown) => logs.push(`${level} ${msg} ${extra === undefined ? '' : JSON.stringify(extra)}`);
  deps = { store: new JsonStore(tmp), bus, log: { info: log('info'), warn: log('warn'), error: log('error') }, settings: () => settings };
  clock = Date.parse('2026-11-16T09:00:00.000Z');
});

afterEach(() => {
  restoreFetch();
  fs.rmSync(tmp, { recursive: true, force: true });
  // The token must never reach a log line or an event.
  assert.ok(!logs.join('\n').includes(TOKEN), 'token leaked into a log line');
  assert.ok(!JSON.stringify(events).includes(TOKEN), 'token leaked into an event');
});

const taskEvents = () => events.filter((e) => e.t === 'tasks');
const byId = (list: Task[], id: string) => list.find((t) => t.id === id);
const bad = (err: unknown) => err instanceof HttpError && err.status === 400;
const conflict = (err: unknown) => err instanceof HttpError && err.status === 409;

describe('without Notion', () => {
  test('without a token nothing is requested and the status never mentions a source', async () => {
    serve();
    const tasks = make({ env: {} });
    assert.equal(tasks.status().state, 'no_token');
    await tasks.refresh();
    assert.equal(calls.length, 0);
    assert.equal(tasks.status().detail, NO_TOKEN_DETAIL);
    assert.ok(!/windows/i.test(NO_TOKEN_DETAIL), 'the wording suits every system');
    assert.deepEqual(tasks.list(), []);
    const t = await tasks.create({ title: 'Plan the week' });
    assert.equal(t.source, 'local');
    assert.equal(calls.length, 0);
  });

  test('a token with no source chosen requests nothing and asks for a choice in Settings', async () => {
    serve();
    const tasks = make();
    await tasks.refresh();
    assert.equal(calls.length, 0);
    assert.equal(tasks.status().state, 'not_configured');
    assert.equal(tasks.status().detail, NOT_CONFIGURED_DETAIL);
  });

  test('a new task gets the first to-do status and every field is kept and read back', async () => {
    serve();
    const tasks = make({ env: {} });
    const t = await tasks.create({
      title: 'Ring the client back on 0412 345 678',
      status: 'In Progress',
      priority: 'P2 - High',
      category: 'Sales',
      description: 'Confirm the new date',
      notes: 'Halfway',
      outstanding: 'The signed form',
      progress: 0.25,
      due: '2026-12-01',
      assignees: ['Alex', 'Sam', 'alex'],
      agentId: 'fixer',
    });
    assert.equal(t.id, 'local-1');
    assert.ok(!t.title.includes('0412'), 'local text is stored redacted');
    assert.equal(t.status, 'In Progress');
    assert.equal(t.statusRole, 'active');
    assert.equal(t.priority, 'P2 - High');
    assert.equal(t.priorityId, 'p2');
    assert.equal(t.category, 'Sales');
    assert.equal(t.progress, 0.25);
    assert.equal(t.due, '2026-12-01');
    assert.deepEqual(t.assignees, ['Alex', 'Sam'], 'names are de-duplicated');
    assert.equal(t.outstanding, 'The signed form');

    const plain = await tasks.create({ title: 'Second' });
    assert.equal(plain.status, 'Not Started');
    assert.equal(plain.statusRole, 'todo');
    assert.equal(plain.id, 'local-2');

    const again = createTasksWith({ ...deps, store: new JsonStore(tmp) }, { env: {} });
    const reread = again.get('local-1');
    assert.equal(reread?.description, 'Confirm the new date');
    assert.deepEqual(reread?.assignees, ['Alex', 'Sam']);
    const third = await again.create({ title: 'Third' });
    assert.equal(third.id, 'local-3');
  });

  test('every field can be edited and cleared, the agent and folder follow, and nothing is sent anywhere', async () => {
    serve();
    const tasks = make({ env: {} });
    const t = await tasks.create({ title: 'Edit me', priority: 'p1', category: 'Finance', description: 'x', due: '2026-12-01', assignees: ['Alex'], progress: 0.5 });
    const u = await tasks.update(t.id, {
      title: 'Edited title',
      status: 'testing',
      priority: 'P4 - Low',
      category: null,
      description: 'New description',
      notes: 'Some notes',
      outstanding: 'Waiting on a reply',
      progress: 1,
      due: null,
      assignees: ['Sam', 'Robin'],
      folder: tmp,
      agentId: 'fixer',
    });
    assert.equal(u.title, 'Edited title');
    assert.equal(u.status, 'Testing');
    assert.equal(u.priority, 'P4 - Low');
    assert.equal(u.category, undefined);
    assert.equal(u.description, 'New description');
    assert.equal(u.notes, 'Some notes');
    assert.equal(u.outstanding, 'Waiting on a reply');
    assert.equal(u.progress, 1);
    assert.equal(u.due, undefined);
    assert.deepEqual(u.assignees, ['Sam', 'Robin']);
    assert.equal(u.agentId, 'fixer');
    assert.equal(u.folder, fs.realpathSync.native(tmp));
    const cleared = await tasks.update(t.id, { description: null, notes: null, outstanding: null, progress: null, assignees: [], priority: null, agentId: null });
    assert.equal(cleared.description, undefined);
    assert.equal(cleared.progress, undefined);
    assert.equal(cleared.assignees, undefined);
    assert.equal(cleared.priority, undefined);
    assert.equal(cleared.agentId, undefined);
    assert.equal(calls.length, 0);
  });

  test('the editor refuses bad input before anything changes', async () => {
    serve();
    const tasks = make({ env: {} });
    const t = await tasks.create({ title: 'Keep me' });
    await assert.rejects(tasks.create({ title: '   ' }), bad);
    await assert.rejects(tasks.create({ title: 'x', status: 'Done' }), bad);
    await assert.rejects(tasks.create({ title: 'x', priority: 'P0' }), bad);
    await assert.rejects(tasks.create({ title: 'x'.repeat(501) }), bad);
    await assert.rejects(tasks.update(t.id, { title: '' }), bad);
    await assert.rejects(tasks.update(t.id, { status: 'Nope' }), bad);
    await assert.rejects(tasks.update(t.id, { status: null as never }), bad);
    await assert.rejects(tasks.update(t.id, { progress: 40 }), bad);
    await assert.rejects(tasks.update(t.id, { due: 'tomorrow' }), bad);
    await assert.rejects(tasks.update(t.id, { assignees: Array.from({ length: 11 }, (_, i) => `Person ${i}`) }), bad);
    await assert.rejects(tasks.update(t.id, { assignees: ['x'.repeat(61)] }), bad);
    await assert.rejects(tasks.update(t.id, { notes: 'n'.repeat(20_001) }), bad);
    await assert.rejects(tasks.update(t.id, { folder: 'relative\\folder' }), bad);
    await assert.rejects(tasks.update('no-such-task', { status: 'Testing' }), (err) => err instanceof HttpError && err.status === 404);
    assert.equal(tasks.get(t.id)?.title, 'Keep me');
  });

  test('agent, folder, updates and run links work, and a Dashed-only task cannot post to Notion', async () => {
    serve();
    const tasks = make({ env: {} });
    const t = await tasks.create({ title: 'Local work', agentId: 'fixer' });
    await tasks.setUpdate(t.id, { at: '', state: 'on_track', whereItIs: 'Fine', nextStep: 'Finish', waitingOn: 'nobody', suggestedStatus: 'testing' });
    assert.equal(tasks.get(t.id)?.update?.suggestedStatus, 'Testing', 'a suggestion resolves against the list');
    await tasks.linkRun(t.id, 'run-1');
    await tasks.linkRun(t.id, 'run-2');
    await tasks.linkRun(t.id, 'run-1');
    assert.deepEqual(tasks.get(t.id)?.runIds, ['run-2', 'run-1']);
    await assert.rejects(tasks.postUpdate(t.id), bad);
    await assert.rejects(tasks.addComment(t.id, 'hello'), bad);
    const gone = await tasks.create({ title: 'Delete me' });
    assert.deepEqual(await tasks.remove(gone.id), { id: gone.id, where: 'local' });
    assert.equal(tasks.get(gone.id), undefined);
    assert.equal(calls.length, 0);
  });

  test('attachments are kept, validated, and cleared by an empty list', async () => {
    serve();
    const tasks = make({ env: {} });
    const A = 'up_00000000000000a1';
    const B = 'up_00000000000000b2';
    const t = await tasks.create({ title: 'With files', attachments: [A] });
    assert.deepEqual(t.attachments, [A]);
    assert.deepEqual((await tasks.update(t.id, { attachments: [A, B] })).attachments, [A, B]);
    const again = createTasksWith({ ...deps, store: new JsonStore(tmp) }, { env: {} });
    assert.deepEqual(again.get(t.id)?.attachments, [A, B]);
    assert.equal((await tasks.update(t.id, { attachments: [] })).attachments, undefined);
    await assert.rejects(tasks.update(t.id, { attachments: ['not-an-upload'] }), bad);
  });

  test('a task keeps its project, survives a restart, and is cleared by null; a bad id is refused', async () => {
    serve();
    const tasks = make({ env: {} });
    const t = await tasks.create({ title: 'In a project', projectId: 'website' });
    assert.equal(t.projectId, 'website');
    assert.equal((await tasks.update(t.id, { title: 'Renamed' })).projectId, 'website', 'an update that does not mention it leaves it alone');
    const again = createTasksWith({ ...deps, store: new JsonStore(tmp) }, { env: {} });
    assert.equal(again.get(t.id)?.projectId, 'website');
    assert.equal((await tasks.update(t.id, { projectId: null })).projectId, undefined);
    await assert.rejects(tasks.update(t.id, { projectId: '../escape' }), bad);
    await assert.rejects(tasks.create({ title: 'x', projectId: 'Not An Id' }), bad);
  });

  test('tasks saved before the lists existed are migrated by status name', async () => {
    fs.writeFileSync(
      path.join(tmp, `${LOCAL_STORE}.json`),
      JSON.stringify({
        version: 1,
        nextLocal: 4,
        fields: {},
        tasks: [
          { id: 'local-1', source: 'local', title: 'Old done', status: 'Completed', department: 'Sales' },
          { id: 'local-2', source: 'local', title: 'Old odd', status: 'Waiting for approval' },
          { id: 'local-3', source: 'local', title: 'Old hold', status: 'on hold' },
        ],
      }),
    );
    const tasks = make({ env: {} });
    assert.equal(tasks.get('local-1')?.statusRole, 'done');
    assert.equal(tasks.get('local-1')?.category, 'Sales', 'department became category');
    assert.equal(tasks.get('local-2')?.status, 'Not Started', 'an unmatched status becomes the first to-do status');
    assert.equal(tasks.get('local-3')?.statusRole, 'parked');
  });
});

describe('the lists', () => {
  test('renaming keeps the id, so tasks follow the new name', async () => {
    serve();
    const tasks = make({ env: {} });
    const t = await tasks.create({ title: 'Follow the rename', status: 'in-progress', priority: 'p1', category: 'marketing' });
    const next = settings.taskStatuses.map((s) => (s.id === 'in-progress' ? { ...s, label: 'Doing now' } : s));
    const prios = settings.taskPriorities.map((s) => (s.id === 'p1' ? { ...s, label: 'Critical' } : s));
    const res = await tasks.changeLists({ rev: settings.taskListsRev, statuses: next, priorities: prios });
    assert.equal(res.moved, 0);
    const got = tasks.get(t.id);
    assert.equal(got?.status, 'Doing now');
    assert.equal(got?.priority, 'Critical');
    assert.equal(got?.statusRole, 'active');
    assert.ok(taskEvents().length > 0, 'the list is sent again');
  });

  test('adding a value works and the new id is made from its name', async () => {
    serve();
    const tasks = make({ env: {} });
    await tasks.changeLists({ rev: settings.taskListsRev, categories: [...settings.taskCategories, { id: '', label: 'Legal' }] });
    assert.ok(settings.taskCategories.some((c) => c.label === 'Legal' && c.id === 'legal'));
    const t = await tasks.create({ title: 'Contract', category: 'Legal' });
    assert.equal(t.category, 'Legal');
  });

  test('removing a value that tasks use needs a place to move them, then moves them in one step', async () => {
    serve();
    const tasks = make({ env: {} });
    const a = await tasks.create({ title: 'A', category: 'Sales', status: 'testing' });
    const b = await tasks.create({ title: 'B', category: 'Sales' });
    const c = await tasks.create({ title: 'C', category: 'Support' });
    const without = settings.taskCategories.filter((x) => x.id !== 'sales');
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, categories: without }), (err) => conflict(err) && /2 tasks use the category "Sales"/.test((err as HttpError).message));
    assert.ok(settings.taskCategories.some((x) => x.id === 'sales'), 'nothing was removed');
    const res = await tasks.changeLists({ rev: settings.taskListsRev, categories: without, moveTo: { categories: { sales: 'support' } } });
    assert.equal(res.moved, 2);
    assert.equal(tasks.get(a.id)?.category, 'Support');
    assert.equal(tasks.get(b.id)?.category, 'Support');
    assert.equal(tasks.get(c.id)?.category, 'Support');
    assert.ok(!settings.taskCategories.some((x) => x.id === 'sales'));
    // A priority can be cleared instead of moved.
    await tasks.update(a.id, { priority: 'P3 - Medium' });
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, priorities: settings.taskPriorities.filter((p) => p.id !== 'p3') }), conflict);
    await tasks.changeLists({ rev: settings.taskListsRev, priorities: settings.taskPriorities.filter((p) => p.id !== 'p3'), moveTo: { priorities: { p3: null } } });
    assert.equal(tasks.get(a.id)?.priority, undefined);
    // A status must move to another status.
    await assert.rejects(
      tasks.changeLists({ rev: settings.taskListsRev, statuses: settings.taskStatuses.filter((s) => s.id !== 'testing'), moveTo: { statuses: { testing: null as never } } }),
      conflict,
    );
    await tasks.changeLists({ rev: settings.taskListsRev, statuses: settings.taskStatuses.filter((s) => s.id !== 'testing'), moveTo: { statuses: { testing: 'in-progress' } } });
    assert.equal(tasks.get(a.id)?.status, 'In Progress');
  });

  test('the caps, unique names and role rules are enforced', async () => {
    serve();
    const tasks = make({ env: {} });
    const S = settings.taskStatuses;
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, statuses: [...S, { id: '', label: 'not started', role: 'todo' }] }), bad);
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, statuses: [...S, { id: '', label: 'x'.repeat(41), role: 'todo' }] }), bad);
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, statuses: [...S, { id: '', label: 'Odd', role: 'nonsense' as never }] }), bad);
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, statuses: S.filter((s) => s.role !== 'done') }), (err) => bad(err) && /done/.test((err as HttpError).message));
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, statuses: S.filter((s) => s.role !== 'active') }), bad);
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, statuses: S.filter((s) => s.role !== 'todo') }), bad);
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, statuses: Array.from({ length: 13 }, (_, i) => ({ id: '', label: `S${i}`, role: i === 0 ? 'todo' : i === 1 ? 'active' : 'done' })) as never }), bad);
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, priorities: Array.from({ length: 11 }, (_, i) => ({ id: '', label: `P${i}` })) }), bad);
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, categories: Array.from({ length: 31 }, (_, i) => ({ id: '', label: `C${i}` })) }), bad);
    await tasks.changeLists({ rev: settings.taskListsRev, statuses: [{ id: 'a', label: 'Open', role: 'todo' }, { id: 'b', label: 'Busy', role: 'active' }, { id: 'c', label: 'Closed', role: 'done' }] });
    assert.equal(settings.taskStatuses.length, 3);
  });

  test('a status role, not its name, decides done, so a renamed done status still counts', async () => {
    serve();
    const tasks = make({ env: {} });
    await tasks.changeLists({ rev: settings.taskListsRev, statuses: [{ id: 'a', label: 'Open', role: 'todo' }, { id: 'b', label: 'Busy', role: 'active' }, { id: 'c', label: 'Shipped', role: 'done' }] });
    const t = await tasks.create({ title: 'Ship it', status: 'Shipped' });
    assert.equal(t.statusRole, 'done');
    assert.equal(tasks.get(t.id)?.statusRole, 'done');
  });
});

describe('connecting Notion', () => {
  test('lists the data sources the integration can see, by search', async () => {
    serve();
    const tasks = make();
    const found = await tasks.notionSources();
    assert.deepEqual(found, [{ id: DS, title: 'Team Tasks', databaseId: DB }]);
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /v1/search']);
    assert.deepEqual(calls[0].body?.filter, { property: 'object', value: 'data_source' });
    await assert.rejects(make({ env: {} }).notionSources(), (err) => err instanceof HttpError && err.status === 503);
  });

  test('inspecting a source proposes a mapping without saving anything', async () => {
    serve();
    const tasks = make();
    const info = await tasks.notionInspect(DS);
    assert.equal(info.title, 'Team Tasks');
    assert.deepEqual(info.props, {
      title: 'Task name',
      status: 'Status',
      due: 'Due Date',
      priority: 'Priority',
      category: 'Category',
      assignees: 'Assignee',
      progress: 'Progress',
      notes: 'Notes',
      description: 'Description',
      outstanding: 'Outstanding',
    });
    assert.ok(info.properties.some((p) => p.name === 'Status' && p.options?.length === 5));
    assert.equal(settings.notion, undefined);
    await assert.rejects(tasks.notionInspect('nope'), bad);
  });

  test('connecting stores the mapping, turns the Notion options into the lists and keeps local tasks in place', async () => {
    serve();
    const tasks = make();
    const local = await tasks.create({ title: 'Local one', status: 'testing', priority: 'P2 - High', category: 'Marketing' });
    const odd = await tasks.create({ title: 'Local two', status: 'planning', priority: 'P1 - Urgent', category: 'Finance' });
    const info = await tasks.notionInspect(DS);
    await assert.rejects(tasks.notionConnect({ dataSourceId: DS, props: { ...info.props, status: 'Nope' } }), bad);
    await assert.rejects(tasks.notionConnect({ dataSourceId: DS, props: { ...info.props, notes: 'Progress' } }), bad);
    await assert.rejects(tasks.notionConnect({ dataSourceId: DS, props: { ...info.props, title: undefined } }), bad);
    await assert.rejects(tasks.notionConnect({ dataSourceId: DS, props: { ...info.props, assignees: 'Status' } }), bad);
    await tasks.notionConnect({ dataSourceId: DS, props: info.props, roles: { 'status-1': 'waiting' } });
    assert.equal(settings.notion?.dataSourceId, DS);
    assert.equal(settings.notion?.title, 'Team Tasks');
    assert.deepEqual(settings.taskStatuses.map((s) => [s.label, s.role]), [
      ['Not Started', 'todo'],
      ['In Progress', 'waiting'],
      ['Testing', 'active'],
      ['Completed', 'done'],
      ['On Hold', 'parked'],
    ]);
    assert.deepEqual(settings.taskPriorities.map((p) => p.label), ['P1 - Critical', 'P2 - High', 'P3 - Medium', 'P4 - Low']);
    assert.equal(tasks.status().state, 'ok');
    assert.equal(tasks.status().sourceTitle, 'Team Tasks');
    assert.equal(tasks.get(local.id)?.status, 'Testing', 'a local status found in the new list stays');
    assert.equal(tasks.get(local.id)?.priority, 'P2 - High');
    assert.equal(tasks.get(local.id)?.category, 'Marketing');
    assert.equal(tasks.get(odd.id)?.status, 'Not Started', 'an unmatched status goes to the first to-do status');
    assert.equal(tasks.get(odd.id)?.priority, undefined, 'an unmatched priority is cleared');
    assert.equal(tasks.get(odd.id)?.category, undefined);
    assert.ok(tasks.list().some((t) => t.id === P1));
  });

  test('disconnecting keeps the lists and the tasks already read stop showing', async () => {
    serve();
    const tasks = makeLinked();
    await tasks.refresh();
    assert.ok(tasks.get(P1));
    const before = settings.taskStatuses;
    await tasks.notionDisconnect();
    assert.equal(settings.notion, undefined);
    assert.deepEqual(settings.taskStatuses, before);
    assert.equal(tasks.get(P1), undefined);
    assert.equal(tasks.status().state, 'not_configured');
  });

  test('with Notion connected the list names come from Notion, only roles can change', async () => {
    serve();
    const tasks = makeLinked();
    await tasks.refresh();
    const renamed = settings.taskStatuses.map((s, i) => (i === 0 ? { ...s, label: 'Brand new' } : s));
    await assert.rejects(tasks.changeLists({ rev: settings.taskListsRev, statuses: renamed }), conflict);
    const reroled = settings.taskStatuses.map((s) => (s.label === 'On Hold' ? { ...s, role: 'waiting' as const } : s));
    await tasks.changeLists({ rev: settings.taskListsRev, statuses: reroled });
    assert.equal(settings.taskStatuses.find((s) => s.label === 'On Hold')?.role, 'waiting');
  });
});

describe('reading Notion', () => {
  test('a source larger than Dashed reads says so in the status instead of silently stopping', async () => {
    const pages = Array.from({ length: 51 }, (_, i) => [page(`${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`, { title: [`Task ${i}`], status: 'Testing' })]);
    serve({ pages });
    const tasks = makeLinked();
    await tasks.refresh();
    assert.equal(tasks.status().state, 'ok');
    assert.match(tasks.status().detail ?? '', /only the first 5000/i);
    serve({ pages: [PAGES_A] });
    await tasks.refresh();
    assert.equal(tasks.status().detail, undefined, 'the note goes once the source fits');
  });

  test('a source not shared with the integration reads as not_shared with the one-step fix', async () => {
    serve({ shared: false });
    const tasks = makeLinked();
    assert.equal(tasks.status().state, 'checking');
    await tasks.refresh();
    const st = tasks.status();
    assert.equal(st.state, 'not_shared');
    assert.equal(st.detail, 'In Notion, open Team Tasks, then ••• > Connections, and add api.');
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['GET /v1/users/me', `GET /v1/data_sources/${DS}`]);
    for (const c of calls) {
      assert.equal(c.headers['notion-version'], NOTION_VERSION);
      assert.equal(c.headers.authorization, `Bearer ${TOKEN}`);
    }
  });

  test('maps pages to tasks across query pages, skipping empty titles and redacting contact details', async () => {
    serve();
    const tasks = makeLinked();
    await tasks.refresh();
    assert.equal(tasks.status().state, 'ok');
    const list = tasks.list();
    assert.deepEqual(list.map((t) => t.id), [P1, P2, P4], 'empty title skipped, newest edit first');
    const a = byId(list, P1);
    assert.equal(a?.title, 'Website refresh');
    assert.equal(a?.source, 'notion');
    assert.equal(a?.status, 'In Progress');
    assert.equal(a?.statusRole, 'active');
    assert.equal(a?.priority, 'P2 - High');
    assert.equal(a?.category, 'Marketing');
    assert.equal(a?.progress, 0.4);
    assert.equal(a?.due, '2026-11-30');
    assert.deepEqual(a?.assignees, ['Alex']);
    assert.equal(a?.lastEdited, '2026-11-15T00:00:00.000Z');
    const b = byId(list, P2);
    assert.ok(!b?.notes?.includes('0412') && !b?.notes?.includes('client@example.com'));
    assert.equal(byId(list, P4)?.status, 'Not Started', 'an empty status reads as the first to-do status');
    assert.equal(calls.filter((c) => c.path.endsWith('/query')).length, 2);
    assert.equal(taskEvents().length, 1);
    await tasks.refresh();
    assert.equal(taskEvents().length, 1, 'an unchanged refresh emits nothing');
    assert.equal(calls.filter((c) => c.path === '/v1/users/me').length, 1, 'the integration name is read once');
  });
});

describe('writing to Notion', () => {
  test('update sends only the properties that change, by property and option id', async () => {
    let patched: Json | undefined;
    serve({
      override: (method, p, body) => {
        if (method === 'PATCH' && p === `/v1/pages/${P1}`) {
          patched = body;
          return json(page(P1, { title: ['Website refresh'], status: 'Testing', priority: 'P2 - High', category: 'Marketing', progress: 0.4, notes: 'Waiting on copy.', edited: '2026-11-16T09:00:00.000Z' }));
        }
        return undefined;
      },
    });
    const tasks = makeLinked();
    await tasks.refresh();
    const before = events.length;
    const t = await tasks.update(P1, { status: 'Testing', progress: 0.4, notes: 'Waiting on copy.' });
    assert.deepEqual(patched, { properties: { 'st%3A1': { select: { id: 'status-2' } } } }, 'unchanged progress and notes are not sent');
    assert.equal(t.status, 'Testing');
    assert.ok(events.slice(before).some((e) => e.t === 'task' && e.task.status === 'Testing'));
    await tasks.update(P1, { notes: 'a'.repeat(4500), progress: 0.9, priority: 'P1 - Critical', category: null, due: '2026-12-02', description: 'Longer text' });
    const props = patched?.properties as Json;
    assert.deepEqual(props['pg%3A1'], { number: 0.9 });
    assert.deepEqual(props['pr%3A1'], { select: { id: 'prio-0' } });
    assert.deepEqual(props['ca%3A1'], { select: null });
    assert.deepEqual(props['dd%3A1'], { date: { start: '2026-12-02' } });
    assert.deepEqual((props['no%3A1'] as { rich_text: { text: { content: string } }[] }).rich_text.map((c) => c.text.content.length), [2000, 2000, 500]);
    const patches = calls.filter((c) => c.method === 'PATCH').length;
    await tasks.update(P1, {});
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, patches, 'nothing changed, nothing sent');
  });

  test('a field with no writable Notion property stays in Dashed and never goes to Notion', async () => {
    serve();
    const tasks = makeLinked();
    await tasks.refresh();
    const patches = () => calls.filter((c) => c.method === 'PATCH').length;
    const u = await tasks.update(P1, { assignees: ['Sam', 'Robin'] });
    assert.deepEqual(u.assignees, ['Sam', 'Robin'], 'a people property is read-only, so the names stay local');
    assert.equal(patches(), 0);
    const saved = new JsonStore(tmp).read<{ fields: Record<string, { values?: { assignees?: string[] } }> }>(LOCAL_STORE, { fields: {} });
    assert.deepEqual(saved.fields[P1]?.values?.assignees, ['Sam', 'Robin']);
    // Unmap progress: it is then a local value.
    const conn = settings.notion as NonNullable<Settings['notion']>;
    const { progress: _gone, ...rest } = conn.props;
    settings = { ...settings, notion: { ...conn, props: rest } };
    await tasks.refresh();
    const p = await tasks.update(P1, { progress: 0.75 });
    assert.equal(p.progress, 0.75);
    assert.equal(patches(), 0);
  });

  test('remove moves a Notion task to the Notion trash (never a hard delete)', async () => {
    let patched: Json | undefined;
    serve({
      override: (method, p, body) => {
        if (method === 'PATCH' && p === `/v1/pages/${P1}`) {
          patched = body;
          return json({ object: 'page', id: P1, in_trash: true });
        }
        return undefined;
      },
    });
    const tasks = makeLinked();
    await tasks.refresh();
    await tasks.update(P1, { agentId: 'fixer' });
    const res = await tasks.remove(P1);
    assert.deepEqual(res, { id: P1, where: 'notion' });
    assert.deepEqual(patched, { in_trash: true });
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);
    assert.equal(tasks.get(P1), undefined);
    await assert.rejects(tasks.remove('no-such-task'), (err) => err instanceof HttpError && err.status === 404);
  });

  test('a task that left the source while an update was queued does not come back', async () => {
    let reads = 0;
    let release: (() => void) | undefined;
    serve({
      pages: [PAGES_A],
      override: (method, p) => {
        if (method === 'PATCH' && p === `/v1/pages/${P1}`) return json({ ...page(P1, { title: ['Website refresh'], status: 'Testing' }), in_trash: true });
        return undefined;
      },
    });
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (init.method === 'POST' && url.pathname.endsWith('/query') && ++reads === 2) {
        // The second read finds P1 gone (someone trashed it in Notion); it answers only once the update is queued.
        await new Promise<void>((r) => (release = r));
        return json({ object: 'list', results: [PAGES_A[1]], has_more: false, next_cursor: null });
      }
      return original(input, init);
    }) as typeof fetch;
    const tasks = makeLinked();
    await tasks.refresh();
    const reading = tasks.refresh();
    while (!release) await new Promise((r) => setTimeout(r, 1));
    const updating = tasks.update(P1, { status: 'Testing' }); // queued behind the read
    const before = events.length;
    release();
    await reading;
    await updating;
    assert.equal(tasks.get(P1), undefined, 'the task stays gone');
    assert.ok(!events.slice(before).some((e) => e.t === 'task' && e.task.id === P1), 'no task event brings it back on the board');
  });

  test('a progress number with no format reads back as the value Dashed wrote, 1% included', async () => {
    const noFormat = structuredClone(SCHEMA) as typeof SCHEMA;
    (noFormat.properties as Record<string, Json>).Progress = { id: 'pg%3A1', name: 'Progress', type: 'number', number: {} };
    let stored: unknown = null;
    serve({
      pages: [[page(P1, { title: ['Website refresh'], status: 'Testing' })]],
      override: (method, p, body) => {
        if (method === 'GET' && p === `/v1/data_sources/${DS}`) return json(noFormat);
        if (method === 'PATCH' && p === `/v1/pages/${P1}`) {
          stored = ((body?.properties as Record<string, Json> | undefined)?.['pg%3A1'] as Json | undefined)?.number;
          return json(page(P1, { title: ['Website refresh'], status: 'Testing', progress: stored as number }));
        }
        return undefined;
      },
    });
    const tasks = makeLinked();
    await tasks.refresh();
    for (const want of [0.01, 0.5, 1]) {
      const back = await tasks.update(P1, { progress: want });
      assert.equal(back.progress, want, `wrote ${String(stored)} for ${want * 100}% and read back ${String(back.progress)}`);
    }
  });

  test('update refuses bad input before anything is sent', async () => {
    serve();
    const tasks = makeLinked();
    await tasks.refresh();
    const n = calls.length;
    await assert.rejects(tasks.update(P1, { status: 'Done' }), bad);
    await assert.rejects(tasks.update(P1, { progress: 40 }), bad);
    await assert.rejects(tasks.update(P1, { folder: 'relative\\folder' }), bad);
    await assert.rejects(tasks.update(P2, { notes: 'New notes' }), conflict, 'redacted notes must not overwrite the real ones');
    assert.equal(calls.length, n);
  });

  test('a text field Dashed shows changed is never written back over the original in Notion', async () => {
    const P3 = '33333333-3333-4333-8333-333333333333';
    const P4 = '44444444-4444-4444-8444-444444444444';
    const p3 = page(P3, { title: ['Call back'], status: 'Testing', description: 'Ring the client on 0412 345 678 or email jo.client@example.com about the loan file.' });
    // A long outstanding list, a linked title and bold notes: plain text would shorten or strip them.
    (p3.properties as Json).Outstanding = { id: 'or%3A1', type: 'rich_text', rich_text: rt('x'.repeat(4100)) };
    const p4 = page(P4, { title: ['Plain task'], status: 'Testing', description: 'Nothing private here.' });
    const props4 = p4.properties as Record<string, Json>;
    props4['Task name'] = { id: 'title', type: 'title', title: [{ type: 'text', text: { content: 'Linked task', link: { url: 'https://example.com' } }, plain_text: 'Linked task', href: 'https://example.com' }] };
    props4.Notes = { id: 'no%3A1', type: 'rich_text', rich_text: [{ type: 'text', text: { content: 'Bold notes' }, plain_text: 'Bold notes', annotations: { bold: true, italic: false, strikethrough: false, underline: false, code: false, color: 'default' } }] };
    serve({ pages: [[p3, p4]], override: (method, p) => (method === 'PATCH' ? json(p.endsWith(P3) ? p3 : p4) : undefined) });
    const tasks = makeLinked();
    await tasks.refresh();
    const shown = tasks.get(P3)!;
    assert.notEqual(shown.description, undefined);
    const n = calls.length;
    await assert.rejects(tasks.update(P3, { description: `${shown.description} Urgent.` }), conflict, 'a redacted description must not overwrite the real one');
    await assert.rejects(tasks.update(P3, { outstanding: 'Shorter now' }), conflict, 'a shortened field must not overwrite the full text');
    await assert.rejects(tasks.update(P4, { title: 'Renamed' }), conflict, 'a linked title loses its link');
    await assert.rejects(tasks.update(P4, { notes: 'Bold notes, edited' }), conflict, 'formatted notes lose their formatting');
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0);
    assert.equal(calls.length, n);
    // A field that is shown as it is in Notion can still be changed, and a status change on the same task still goes.
    await tasks.update(P4, { description: 'Nothing private here, still.' });
    await tasks.update(P3, { status: 'Completed' });
    const sent = calls.filter((c) => c.method === 'PATCH').map((c) => Object.keys(c.body?.properties as Json));
    assert.deepEqual(sent, [['de%3A1'], ['st%3A1']]);
  });

  for (const type of ['rich_text', 'multi_select'] as const) {
    test(`E1: assignees in a ${type} column that Dashed shows changed are never written back; other fields still save`, async () => {
      const P6 = '66666666-6666-4666-8666-666666666666';
      const P7 = '77777777-7777-4777-8777-777777777777';
      const P8 = '88888888-8888-4888-8888-888888888888';
      const names = (list: string[]) =>
        type === 'rich_text' ? { id: 'as%3A1', type, rich_text: rt(list.join(', ')) } : { id: 'as%3A1', type, multi_select: list.map((name, i) => ({ id: `as-${i}`, name })) };
      const withNames = (id: string, title: string, list: string[]) => {
        const p = page(id, { title: [title], status: 'Testing' });
        (p.properties as Json).Assignee = names(list);
        return p;
      };
      const pages = [
        withNames(P3, 'Hidden contact', ['Jo Smith jo.smith@example.com', 'Sam']), // shown with the email hidden
        withNames(P4, 'Long list', Array.from({ length: 11 }, (_, i) => `Person ${i}`)), // shown cut to 10
        withNames(P6, 'Long name', ['Sam', 'x'.repeat(61)]), // a name shown shortened
        withNames(P7, 'Plain', ['Alex', 'Sam']),
      ];
      if (type === 'rich_text') {
        // Linked or formatted text would lose its links or formatting.
        const p = withNames(P8, 'Linked', ['Alex']);
        (p.properties as Json).Assignee = { id: 'as%3A1', type, rich_text: [{ type: 'text', text: { content: 'Alex', link: { url: 'https://example.com' } }, plain_text: 'Alex', href: 'https://example.com' }] };
        pages.push(p);
      }
      const options = opts(['Alex', 'Sam', 'Robin'], 'as');
      const textSchema = { ...SCHEMA, properties: { ...SCHEMA.properties, Assignee: { id: 'as%3A1', name: 'Assignee', type, [type]: type === 'rich_text' ? {} : { options } } } };
      serve({
        pages: [pages],
        override: (method, p) =>
          method === 'GET' && p === `/v1/data_sources/${DS}` ? json(textSchema) : method === 'PATCH' ? json(pages.find((x) => p.endsWith(String(x.id)))) : undefined,
      });
      const tasks = makeLinked();
      settings = { ...settings, notion: { ...settings.notion!, props: { ...settings.notion!.props, assignees: 'Assignee' } } };
      await tasks.refresh();
      for (const id of [P3, P4, P6, ...(type === 'rich_text' ? [P8] : [])]) {
        const shown = tasks.get(id)!.assignees ?? [];
        await assert.rejects(tasks.update(id, { assignees: [...shown.slice(0, 9), 'Robin'] }), conflict, `${id}: changed names must not overwrite the originals`);
      }
      assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0, 'nothing was written');
      // Other fields on a locked task still save, and plain names can still be changed.
      await tasks.update(P3, { status: 'Completed' });
      await tasks.update(P7, { assignees: ['Alex', 'Sam', 'Robin'] });
      const patches = calls.filter((c) => c.method === 'PATCH');
      assert.deepEqual(
        patches.map((c) => Object.keys(c.body?.properties as Json)),
        [['st%3A1'], ['as%3A1']],
      );
      assert.ok(!JSON.stringify(patches).includes('[email]'), 'no placeholder reaches Notion');
    });
  }

  test('create posts a page to the data source with selects by option id and keeps agent and folder locally', async () => {
    let created: Json | undefined;
    serve({
      override: (method, p, body) => {
        if (method === 'POST' && p === '/v1/pages') {
          created = body;
          return json(page(NEW_PAGE, { title: ['New intake form'], status: 'Not Started', priority: 'P1 - Critical', category: 'Operations', edited: '2026-11-16T09:00:00.000Z' }));
        }
        return undefined;
      },
    });
    const tasks = makeLinked();
    await tasks.refresh();
    const n = calls.length;
    await assert.rejects(tasks.create({ title: 'X', priority: 'P0 - Urgent' }), bad);
    assert.equal(calls.length, n, 'a priority that is not in the list is refused before sending');
    const t = await tasks.create({ title: 'New intake form', description: 'Build it', priority: 'P1 - Critical', category: 'Operations', due: '2026-12-01', assignees: ['Alex'], agentId: 'builder', folder: tmp });
    assert.deepEqual(created?.parent, { type: 'data_source_id', data_source_id: DS });
    const props = created?.properties as Json;
    assert.deepEqual(props.title, { title: [{ type: 'text', text: { content: 'New intake form' } }] });
    assert.deepEqual(props['pr%3A1'], { select: { id: 'prio-0' } });
    assert.deepEqual(props['ca%3A1'], { select: { id: 'cat-0' } });
    assert.deepEqual(props['st%3A1'], { select: { id: 'status-0' } });
    assert.deepEqual(props['dd%3A1'], { date: { start: '2026-12-01' } });
    assert.deepEqual(props['de%3A1'], { rich_text: [{ type: 'text', text: { content: 'Build it' } }] });
    assert.equal(props['as%3A1'], undefined, 'a people property is never written');
    assert.equal(t.id, NEW_PAGE);
    assert.equal(t.source, 'notion');
    assert.equal(t.agentId, 'builder');
    assert.deepEqual(t.assignees, ['Alex']);
    assert.equal(t.folder, fs.realpathSync.native(tmp));
  });

  test('postUpdate posts a redacted plain comment and records when it went', async () => {
    let comment: Json | undefined;
    serve({
      override: (method, p, body) => {
        if (method === 'POST' && p === '/v1/comments') {
          comment = body;
          return json({ object: 'comment', id: 'c1' });
        }
        return undefined;
      },
    });
    const tasks = makeLinked();
    await tasks.refresh();
    await assert.rejects(tasks.postUpdate(P1), bad);
    const update: TaskUpdate = {
      at: '2026-11-16T08:00:00.000Z',
      state: 'waiting_manager',
      whereItIs: 'Draft sent to client@example.com for review',
      nextStep: `Chase the manager ${EM_DASH} then publish`,
      waitingOn: 'manager',
      waitingSince: '2026-11-10T00:00:00.000Z',
      suggestedStatus: 'Testing',
    };
    await tasks.setUpdate(P1, update);
    const t = await tasks.postUpdate(P1);
    assert.deepEqual(comment?.parent, { page_id: P1 });
    const text = (comment?.rich_text as { text: { content: string } }[]).map((r) => r.text.content).join('');
    assert.match(text, /^Update from Dashed, 16 November 2026\./);
    assert.match(text, /Waiting on the manager since 10 November 2026\./);
    assert.match(text, /Suggested status: Testing\./);
    assert.ok(!text.includes('client@example.com'));
    assert.ok(!text.includes(EM_DASH));
    assert.equal(t.update?.postedToNotion, new Date(clock).toISOString());
  });

  test('addComment posts a plain redacted comment and leaves the Chief of Staff update alone', async () => {
    let comment: Json | undefined;
    serve({
      override: (method, p, body) => {
        if (method === 'POST' && p === '/v1/comments') {
          comment = body;
          return json({ object: 'comment', id: 'c2' });
        }
        return undefined;
      },
    });
    const tasks = makeLinked();
    await tasks.refresh();
    await tasks.setUpdate(P1, { at: '', state: 'on_track', whereItIs: 'Copy is in review', nextStep: 'Publish', waitingOn: 'nobody' });
    await tasks.addComment(P1, 'Checked the form with client@example.com');
    assert.deepEqual(comment, { parent: { page_id: P1 }, rich_text: [{ type: 'text', text: { content: 'Checked the form with [email]@example.com' } }] });
    assert.equal(tasks.get(P1)?.update?.whereItIs, 'Copy is in review');
    await assert.rejects(tasks.addComment(P1, '   '), bad);
    await assert.rejects(tasks.addComment('missing', 'x'), (err) => err instanceof HttpError && err.status === 404);
  });

  test('applyStatuses resolves each status in the list and reports the ones that failed', async () => {
    serve({
      override: (method, p) => {
        if (method === 'PATCH' && p === `/v1/pages/${P1}`) return json(page(P1, { title: ['Website refresh'], status: 'Completed' }));
        if (method === 'PATCH' && p === `/v1/pages/${P2}`) return notFound();
        return undefined;
      },
    });
    const tasks = makeLinked();
    await tasks.refresh();
    const result = await tasks.applyStatuses([
      { taskId: P1, to: 'Completed' },
      { taskId: P2, to: 'On Hold' },
      { taskId: P4, to: 'Not Started' },
      { taskId: 'missing', to: 'Testing' },
      { taskId: P1, to: 'Bogus' },
    ]);
    assert.equal(result.ok, 2);
    assert.deepEqual(result.failed, [P2, 'missing', P1]);
    assert.equal(tasks.get(P1)?.statusRole, 'done');
    assert.deepEqual(calls.filter((c) => c.method === 'PATCH')[0].body, { properties: { 'st%3A1': { select: { id: 'status-3' } } } });
  });

  test('when Notion drops out, a mixed save is refused whole and nothing changes here', async () => {
    let down = false;
    serve({
      override: (method, p) => {
        if (down && p === `/v1/data_sources/${DS}`) return json({ object: 'error', status: 503, code: 'service_unavailable', message: 'down' }, 503);
        if (method === 'PATCH') return json({}, 500);
        return undefined;
      },
    });
    const tasks = makeLinked();
    await tasks.refresh();
    down = true;
    await tasks.refresh();
    assert.equal(tasks.status().state, 'error');
    assert.ok(tasks.get(P1), 'a passing outage keeps the last good list');
    await assert.rejects(tasks.update(P1, { status: 'Testing', agentId: 'researcher' }), (err) => err instanceof HttpError && err.status === 503);
    assert.equal(tasks.get(P1)?.agentId, undefined, 'nothing changes locally when Notion cannot be written');
    assert.equal(tasks.get(P1)?.status, 'In Progress');
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0);
  });
});

describe('request queue', () => {
  test('keeps to 2 requests a second and honours Retry-After on reads', async () => {
    let limited = false;
    serve({
      override: (method, p) => {
        if (!limited && method === 'GET' && p === `/v1/data_sources/${DS}`) {
          limited = true;
          return json({ object: 'error', status: 429, code: 'rate_limited', message: 'slow down' }, 429, { 'retry-after': '2' });
        }
        return undefined;
      },
    });
    const tasks = makeLinked({ minIntervalMs: 500 });
    await tasks.refresh();
    assert.equal(tasks.status().state, 'ok');
    const at = calls.map((c) => c.at);
    for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 500);
    const dsCalls = calls.filter((c) => c.path === `/v1/data_sources/${DS}`);
    assert.equal(dsCalls.length, 2);
    assert.ok(dsCalls[1].at - dsCalls[0].at >= 2000, 'waited for Retry-After');
  });

  test('never retries creating a page', async () => {
    serve({ override: (method, p) => (method === 'POST' && p === '/v1/pages' ? json({ object: 'error', status: 429, code: 'rate_limited', message: 'slow down' }, 429, { 'retry-after': '1' }) : undefined) });
    const tasks = makeLinked();
    await tasks.refresh();
    await assert.rejects(tasks.create({ title: 'Once only' }), (err) => err instanceof HttpError && err.status === 503);
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path === '/v1/pages').length, 1);
  });

  test('refuses any request outside the routes Dashed uses', () => {
    for (const [m, p] of [
      ['DELETE', `/v1/pages/${P1}`],
      ['GET', '/v1/search'],
      ['GET', `/v1/databases/${DB}`],
      ['PATCH', `/v1/databases/${DB}`],
      ['PATCH', `/v1/data_sources/${DS}`],
      ['POST', `/v1/pages/${P1}`],
      ['GET', `/v1/pages/../users`],
      ['PATCH', '/v1/pages/not-an-id'],
      ['GET', `/v1/blocks/${P1}/children`],
    ]) {
      assert.throws(() => notionRoute(m, p), /does not send/, `${m} ${p}`);
    }
    assert.equal(notionRoute('POST', '/v1/search').retry, true);
    assert.equal(notionRoute('POST', '/v1/pages').retry, false);
    assert.equal(notionRoute('POST', '/v1/comments').retry, false);
    assert.equal(notionRoute('PATCH', `/v1/pages/${P1}`).retry, true);
  });
});

describe('wording', () => {
  test('rich text is split at 2000 characters without breaking an emoji', () => {
    const text = `${'a'.repeat(1999)}\u{1F600}b`;
    const parts = richText(text).map((r) => (r.text as { content: string }).content);
    assert.equal(parts.join(''), text);
    assert.equal(parts[0].length, 1999);
    assert.ok(parts.every((p) => p.length <= 2000));
  });

  test('the update message is plain sentences with no em dashes', () => {
    const msg = updateMessage({ at: '', state: 'blocked', whereItIs: 'Stuck on access', nextStep: 'Ask IT for the key', waitingOn: 'external' }, new Date('2026-11-16T09:00:00.000Z'));
    assert.equal(msg, ['Update from Dashed, 16 November 2026.', 'State: Blocked.', 'Where it is: Stuck on access.', 'Next step: Ask IT for the key.', 'Waiting on someone outside the team.'].join('\n'));
  });
});

describe('fix round 1: lists', () => {
  test('a list edit made against an old version is refused with 409', async () => {
    serve();
    const tasks = make({ env: {} });
    await tasks.changeLists({ rev: 0, categories: [...settings.taskCategories, { id: '', label: 'Legal' }] });
    assert.equal(settings.taskListsRev, 1);
    await assert.rejects(
      tasks.changeLists({ rev: 0, categories: [...settings.taskCategories, { id: '', label: 'Other two' }] }),
      (err) => conflict(err) && /changed in another window\. Reload to see the latest\./.test((err as HttpError).message),
    );
    await assert.rejects(tasks.changeLists({ categories: settings.taskCategories }), conflict, 'no version at all is refused too');
  });

  test('a Notion status list without to do, in progress or done survives a restart', () => {
    const two = [{ id: 'a', label: 'Open', role: 'todo' as const }, { id: 'b', label: 'Closed', role: 'done' as const }];
    const out = migrateSettings({ taskStatuses: two, notion: { dataSourceId: DS, databaseId: DB, title: 'T', props: { title: 'Name', status: 'Status' } } });
    assert.deepEqual(out.taskStatuses.map((s) => s.id), ['a', 'b']);
    const hand = migrateSettings({ taskStatuses: two });
    assert.deepEqual(hand.taskStatuses.map((s) => s.id), ['a', 'b'], 'and so does one kept after Notion was disconnected');
    assert.notDeepEqual(migrateSettings({ taskStatuses: [{ id: 'x', label: '', role: 'nope' }] as never }).taskStatuses.map((s) => s.id), ['x'], 'a damaged list still falls back');
  });

  test('repairRoles gives a missing role to a spare status, and names what cannot be repaired', () => {
    const list = [
      { id: 'a', label: 'Backlog', role: 'waiting' as const },
      { id: 'b', label: 'Doing', role: 'active' as const },
      { id: 'c', label: 'Done', role: 'done' as const },
      { id: 'd', label: 'Later', role: 'parked' as const },
    ];
    const fixed = repairRoles(list);
    assert.equal(fixed[0].role, 'todo');
    assert.deepEqual(missingRoles(fixed), []);
    const short = [{ id: 'a', label: 'Open', role: 'todo' as const }, { id: 'b', label: 'Closed', role: 'done' as const }];
    assert.deepEqual(missingRoles(repairRoles(short)), ['active']);
  });
});

describe('fix round 2', () => {
  const st = (id: string, label: string, role: 'todo' | 'active' | 'waiting' | 'done' | 'parked') => ({ id, label, role });

  test('repairRoles never invents a done status and leaves a short list alone', () => {
    const list = [st('a', 'Not started', 'todo'), st('b', 'In progress', 'active'), st('c', 'Blocked', 'waiting')];
    const fixed = repairRoles(list);
    assert.deepEqual(fixed.map((s) => s.role), ['todo', 'active', 'waiting']);
    assert.deepEqual(missingRoles(fixed), ['done'], 'Blocked is not made done');
  });

  test('repairRoles does not override a role the person picked', () => {
    const list = [st('a', 'Backlog', 'waiting'), st('b', 'Ideas', 'parked'), st('c', 'Done', 'done')];
    // The person chose waiting for Backlog and parked for Ideas, so only unset ones may change: none are unset.
    const kept = repairRoles(list, new Set<string>());
    assert.deepEqual(kept.map((s) => s.role), ['waiting', 'parked', 'done']);
    // Both guessed: to do takes the first, in progress the last, and done stays as it is.
    const guessed = repairRoles(list, new Set(['a', 'b']));
    assert.deepEqual(guessed.map((s) => s.role), ['todo', 'active', 'done']);
  });

  test('with no status that means finished, Autopilot, the briefing and auto-starts wait and say why', () => {
    const noDone = [st('a', 'Open', 'todo'), st('b', 'Doing', 'active')];
    assert.equal(hasDoneRole(noDone), false);
    assert.equal(hasDoneRole([...noDone, st('c', 'Done', 'done')]), true);
    const base = { autopilot: true, workDays: [1, 2, 3, 4, 5], triageTime: '08:00' };
    const monday = new Date(2026, 11, 14, 10, 0, 0);
    assert.deepEqual(scheduleDecision(monday, { ...base, taskStatuses: noDone }, {}), { run: false, why: AUTOPILOT_PAUSED });
    assert.equal(scheduleDecision(monday, { ...base, taskStatuses: [...noDone, st('c', 'Done', 'done')] }, {}).run, true);
    const agent = { id: 'x', name: 'Scout', level: 'read', autoStart: true, allowWeb: false } as unknown as AgentDef;
    assert.equal(autoStartBlock(agent, { autopilot: true, taskStatuses: noDone }), AUTOPILOT_PAUSED);
    assert.equal(autoStartBlock(agent, { autopilot: true, taskStatuses: [...noDone, st('c', 'Done', 'done')] }), undefined);
    assert.match(AUTOPILOT_PAUSED, /^Autopilot is paused because no status means finished\. Set one in Settings, Task lists\.$/);
  });

  test('a list that lacks roles can be fixed one edit at a time, but not made worse', async () => {
    serve();
    settings = { ...DEFAULT_SETTINGS, taskStatuses: [st('a', 'Open', 'todo')] };
    const tasks = make({ env: {} });
    const send = (statuses: ReturnType<typeof st>[]) => tasks.changeLists({ rev: settings.taskListsRev, statuses });
    await send([st('a', 'Open', 'todo'), st('b', 'Doing', 'active')]);
    assert.deepEqual(missingRoles(settings.taskStatuses), ['done']);
    await send([st('a', 'Open', 'todo'), st('b', 'Doing', 'active'), st('c', 'Done', 'done')]);
    assert.deepEqual(missingRoles(settings.taskStatuses), []);
    await assert.rejects(send([st('a', 'Open', 'todo'), st('b', 'Doing', 'active')]), (err) => (err as HttpError).status === 400, 'dropping done from a complete list is refused');
  });

  test('two quick list edits both land, one after the other', async () => {
    serve();
    const tasks = make({ env: {} });
    const rev = settings.taskListsRev;
    const first = tasks.changeLists({ rev, categories: [...settings.taskCategories, { id: '', label: 'One' }] });
    const second = tasks.changeLists({ rev: rev + 1, categories: [...settings.taskCategories, { id: '', label: 'One' }, { id: '', label: 'Two' }] });
    await Promise.all([first, second]);
    assert.equal(settings.taskListsRev, rev + 2);
    assert.ok(settings.taskCategories.some((c) => c.label === 'Two'));
  });
});

describe('fix round 1: edits', () => {
  test('a due date must be a real day', async () => {
    serve();
    const tasks = make({ env: {} });
    await assert.rejects(tasks.create({ title: 'Bad day', due: '2026-02-31' }), bad);
    const t = await tasks.create({ title: 'Good day', due: '2026-02-28' });
    await assert.rejects(tasks.update(t.id, { due: '2026-04-31' }), bad);
    await tasks.update(t.id, { due: '2028-02-29' });
  });

  test('when Notion refuses, nothing changes here and nothing is published', async () => {
    serve({ override: (method) => (method === 'PATCH' ? json({ object: 'error', status: 400, code: 'validation_error', message: 'no' }, 400) : undefined) });
    const tasks = makeLinked();
    await tasks.refresh();
    const before = events.length;
    await assert.rejects(tasks.update(P1, { status: 'Testing', agentId: 'researcher', assignees: ['Sam'] }));
    assert.equal(tasks.get(P1)?.status, 'In Progress');
    assert.equal(tasks.get(P1)?.agentId, undefined);
    assert.deepEqual(tasks.get(P1)?.assignees, ['Alex']);
    assert.equal(events.slice(before).filter((e) => e.t === 'task').length, 0);
  });

  test('clearing the names on a task with a read-only people column keeps them cleared', async () => {
    serve();
    const tasks = makeLinked();
    await tasks.refresh();
    const u = await tasks.update(P1, { assignees: [] });
    assert.equal(u.assignees, undefined);
    await tasks.refresh();
    assert.equal(tasks.get(P1)?.assignees, undefined, 'Notion names do not come back');
    const again = make({ env: ENV });
    await again.refresh();
    assert.equal(again.get(P1)?.assignees, undefined, 'and not after a restart either');
  });
});
