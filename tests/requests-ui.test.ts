/// <reference lib="dom" />
// The employee request portal in the browser: the pure helpers, the store's handling of the
// 'requests' and 'request' events (an arrival is only ever set by a live request event), the arrival rules the FX driver
// uses, and the Home block. Stylesheets are stubbed so the .tsx modules load.
import { test, beforeEach } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import type { EmployeeRequest } from '../shared/types.ts';
import {
  arrivalToast,
  attentionCount,
  answerRows,
  countByStatus,
  filterRequests,
  firstName,
  linkedRunIds,
  openCount,
  shouldCelebrate,
  sortRequests,
  toolLabel,
  upsertRequest,
} from '../web/src/requests.ts';
import { useDashed } from '../web/src/store.ts';
import type { Snapshot } from '../shared/api.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
// Variables on purpose: the server type-check includes this file and must not follow these into JSX.
const homePath = '../web/src/panels/RequestsHome.tsx';
const hooksPath = '../web/src/hooks.ts';
const { HOME_REQUEST_ROWS } = (await import(homePath)) as { HOME_REQUEST_ROWS: number };
const { VIEWS, VIEW_KEYS, VIEW_LABEL } = (await import(hooksPath)) as { VIEWS: string[]; VIEW_KEYS: Record<string, string>; VIEW_LABEL: Record<string, string> };

const req = (over: Partial<EmployeeRequest>): EmployeeRequest => ({
  id: 2,
  ref: 'REQ-0002',
  kind: 'broke',
  tool: 'automations',
  urgency: 'blocking',
  title: 'Booking emails stopped',
  answers: { doing: 'Sending a booking', happened: 'No email arrived', when: 'This morning' },
  name: 'Alex Chen',
  email: 'alex@example.com',
  status: 'New',
  runIds: [],
  timeline: [],
  createdAt: '2026-11-19T01:00:00.000Z',
  updatedAt: '2026-11-19T01:00:00.000Z',
  ...over,
});

beforeEach(() => {
  useDashed.setState({ requests: [], requestArrival: undefined, selectedRequestId: undefined, view: 'home', toasts: [] });
});

// ---------------------------------------------------------------- helpers

test('first names only, long or empty names are handled, and markup characters never survive', () => {
  assert.equal(firstName('Alex Chen'), 'Alex');
  assert.equal(firstName('  Sam  '), 'Sam');
  assert.equal(firstName(''), 'a colleague');
  assert.equal(firstName(undefined), 'a colleague');
  assert.ok(!firstName('<script>alert(1)</script>').includes('<'));
  assert.ok(firstName('A'.repeat(80)).length <= 24);
});

test('the arrival toast reads as the owner asked and never names an email', () => {
  assert.equal(arrivalToast({ ref: 'REQ-0002', name: 'Alex Chen' }), 'New request REQ-0002 from Alex.');
  assert.ok(!/@/.test(arrivalToast({ ref: 'REQ-0003', name: 'Alex Chen' })));
});

test('tool labels come from the shared list and free text is kept as typed', () => {
  assert.equal(toolLabel('reports'), 'Reports');
  assert.equal(toolLabel('customer-tools'), 'Customer tools');
  assert.equal(toolLabel('Fax machine'), 'Fax machine');
  assert.equal(toolLabel(''), 'Something else');
});

test('open means New, Triaged, In progress or Waiting on you; the rail badge counts New and Waiting on you', () => {
  const list = [
    req({ id: 1, status: 'New' }),
    req({ id: 2, status: 'Triaged' }),
    req({ id: 3, status: 'In progress' }),
    req({ id: 4, status: 'Waiting on you' }),
    req({ id: 5, status: 'Done' }),
    req({ id: 6, status: "Won't do" }),
  ];
  assert.equal(openCount(list), 4);
  assert.equal(attentionCount(list), 2);
  assert.deepEqual(countByStatus(list), { all: 6, New: 1, Triaged: 1, 'In progress': 1, 'Waiting on you': 1, Done: 1, "Won't do": 1 });
  assert.deepEqual(filterRequests(list, 'Done').map((r) => r.id), [5]);
  assert.equal(filterRequests(list, 'all').length, 6);
});

test('requests sort newest first, ties by id, and an upsert replaces in place', () => {
  const a = req({ id: 1, createdAt: '2026-11-19T01:00:00.000Z' });
  const b = req({ id: 2, createdAt: '2026-11-19T02:00:00.000Z' });
  const c = req({ id: 3, createdAt: '2026-11-19T02:00:00.000Z' });
  assert.deepEqual(sortRequests([a, b, c]).map((r) => r.id), [3, 2, 1]);
  const next = upsertRequest([a, b], { ...a, status: 'Done' });
  assert.equal(next.length, 2);
  assert.equal(next.find((r) => r.id === 1)?.status, 'Done');
  assert.equal(upsertRequest(next, c)[0].id, 3);
});

test('answers follow the kind, skip blanks and stay plain text', () => {
  const broke = answerRows(req({ answers: { doing: 'A', happened: 'B', when: '  ', change: 'ignored' } }));
  assert.deepEqual(broke.map((x) => x.label), ['What they were trying to do', 'What happened instead']);
  const idea = answerRows(req({ kind: 'idea', answers: { change: '<img src=x onerror=alert(1)>', why: 'Saves time' } }));
  assert.equal(idea.length, 2);
  assert.equal(idea[0].text, '<img src=x onerror=alert(1)>', 'kept as text, escaped by React when rendered');
});

test('linked run ids drop blanks and repeats', () => {
  assert.deepEqual(linkedRunIds({ runIds: ['a', ' ', 'b', 'a', ''] }), ['a', 'b']);
  assert.deepEqual(linkedRunIds({ runIds: [] }), []);
});

test('an area label comes from your Settings, and the starting list when none is given', () => {
  assert.equal(toolLabel('pricing', [{ id: 'pricing', label: 'Pricing questions' }]), 'Pricing questions');
  assert.equal(toolLabel('website', [{ id: 'pricing', label: 'Pricing questions' }]), 'website', 'an area that was removed shows as typed');
  assert.equal(toolLabel('website'), 'Website');
});

// ---------------------------------------------------------------- views

test('Requests is a view with the G then Q shortcut', () => {
  assert.ok(VIEWS.includes('requests'));
  assert.equal(VIEW_LABEL.requests, 'Requests');
  assert.equal(VIEW_KEYS.q, 'requests');
  assert.equal(new Set(Object.values(VIEW_KEYS)).size, Object.keys(VIEW_KEYS).length, 'no shortcut points at two views');
});

// ---------------------------------------------------------------- the store

const snapshot = (requests: EmployeeRequest[]): Snapshot => ({ requests, agents: [], runs: [], needs: [], tasks: [], sessions: [], chains: [], chainRuns: [] }) as unknown as Snapshot;

test('a snapshot and a requests event load the list newest first and never raise an arrival', () => {
  const a = req({ id: 1, createdAt: '2026-11-19T01:00:00.000Z' });
  const b = req({ id: 2, ref: 'REQ-0003', createdAt: '2026-11-19T02:00:00.000Z' });
  useDashed.getState().apply({ t: 'snapshot', snapshot: snapshot([a, b]) });
  assert.deepEqual(useDashed.getState().requests.map((r) => r.id), [2, 1]);
  useDashed.getState().apply({ t: 'requests', requests: [b] });
  assert.deepEqual(useDashed.getState().requests.map((r) => r.id), [2]);
  assert.equal(useDashed.getState().requestArrival, undefined);
});

test('a snapshot from an older server with no requests field still loads', () => {
  const s = snapshot([]) as unknown as Record<string, unknown>;
  delete s.requests;
  useDashed.getState().apply({ t: 'snapshot', snapshot: s as unknown as Snapshot });
  assert.deepEqual(useDashed.getState().requests, []);
});

test('a request event upserts by id; only arrived:true raises an arrival, once per event', () => {
  const st = () => useDashed.getState();
  st().apply({ t: 'request', request: req({ id: 5, ref: 'REQ-0005' }) });
  assert.equal(st().requests.length, 1);
  assert.equal(st().requestArrival, undefined, 'a plain update is not an arrival');
  st().apply({ t: 'request', request: req({ id: 5, ref: 'REQ-0005', status: 'Triaged' }) });
  assert.equal(st().requests.length, 1);
  assert.equal(st().requests[0].status, 'Triaged');
  st().apply({ t: 'request', request: req({ id: 6, ref: 'REQ-0006', name: 'Jordan Lee', createdAt: '2026-11-19T03:00:00.000Z' }), arrived: true });
  const a1 = st().requestArrival!;
  assert.equal(a1.ref, 'REQ-0006');
  assert.equal(a1.agentId, 'service-desk');
  assert.equal(a1.seq, 1);
  assert.equal(st().requests[0].id, 6, 'newest first');
  st().apply({ t: 'request', request: req({ id: 7, ref: 'REQ-0007', createdAt: '2026-11-19T04:00:00.000Z' }), arrived: true });
  assert.equal(st().requestArrival!.seq, 2);
});

// ---------------------------------------------------------------- arrival rules

test('an arrival is celebrated once, never inside the quiet window and never twice', () => {
  const seen = new Set<number>();
  assert.equal(shouldCelebrate(1000, 5000, seen, 1), false, 'quiet window after a reconnect');
  assert.equal(shouldCelebrate(6000, 5000, seen, 1), true);
  seen.add(1);
  assert.equal(shouldCelebrate(6000, 5000, seen, 1), false, 'the same request again');
  assert.equal(shouldCelebrate(6000, 5000, seen, 2), true);
});

// ---------------------------------------------------------------- Home

test('Home shows at most three requests', () => {
  assert.equal(HOME_REQUEST_ROWS, 3);
});

test('a deleted task is not brought back by a late task event, until a full list says it is there again', async () => {
  const { forgetTask } = (await import('../web/src/store.ts')) as unknown as { forgetTask: (id: string) => void };
  const st = useDashed.getState();
  const task = (id: string, status = 'Not Started') => ({ id, source: 'local', title: id, status }) as never;
  st.apply({ t: 'tasks', tasks: [task('gone-1'), task('kept-1')] });
  forgetTask('gone-1');
  useDashed.getState().apply({ t: 'tasks', tasks: useDashed.getState().tasks.filter((t) => t.id !== 'gone-1') });
  useDashed.getState().apply({ t: 'task', task: task('gone-1', 'Testing') }); // a late echo or event
  assert.deepEqual(useDashed.getState().tasks.map((t) => t.id), ['kept-1']);
  useDashed.getState().apply({ t: 'task', task: task('kept-1', 'Testing') });
  assert.equal(useDashed.getState().tasks.find((t) => t.id === 'kept-1')?.status, 'Testing', 'other tasks still update');
  // Restored in Notion: the next full list has it, and it shows again and takes events again.
  useDashed.getState().apply({ t: 'tasks', tasks: [task('gone-1'), task('kept-1')] });
  useDashed.getState().apply({ t: 'task', task: task('gone-1', 'Done') });
  assert.equal(useDashed.getState().tasks.find((t) => t.id === 'gone-1')?.status, 'Done');
});
