import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_MS,
  RUN_WINDOW,
  addDays,
  agentWeek,
  bucketPoints,
  countsOf,
  coverageFloor,
  dayStart,
  deltaInfo,
  fmtSpan,
  listStep,
  makeTrend,
  median,
  nearestIndex,
  nextRow,
  pruneSelected,
  requestChangeUndo,
  requestFacts,
  ringArcs,
  runFloor,
  spanParts,
  shortcutAllowed,
  sparkGeometry,
  taskAssignUndo,
  taskMoveUndo,
  tasksNeedingYou,
  toggleSelected,
  viewIndexForKey,
  viewSlide,
  vsYesterday,
} from '../web/src/ui/insight.ts';
import { type Run } from '../shared/types.ts';
import { DEFAULT_TASK_STATUSES } from '../shared/tasks.ts';

// A fixed "now": Friday 20 November 2026, 15:30 local time.
const NOW = new Date(2026, 10, 20, 15, 30, 0).getTime();
const at = (daysAgo: number, h = 10, m = 0) => new Date(2026, 10, 20 - daysAgo, h, m, 0).getTime();

// ---------------------------------------------------------------- deltas

test('deltaInfo reports the direction, a signed text and a percent', () => {
  assert.deepEqual(deltaInfo(8, 5), { dir: 'up', diff: 3, pct: 60, text: '+3' });
  assert.deepEqual(deltaInfo(2, 4), { dir: 'down', diff: -2, pct: -50, text: '−2' });
  assert.deepEqual(deltaInfo(4, 4), { dir: 'flat', diff: 0, pct: 0, text: '0' });
});

test('deltaInfo gives no percent against zero and nothing when there is nothing to compare with', () => {
  assert.equal(deltaInfo(3, 0)?.pct, null);
  assert.equal(deltaInfo(3, 0)?.text, '+3');
  assert.equal(deltaInfo(3, null), null);
  assert.equal(deltaInfo(3, undefined), null);
  assert.equal(deltaInfo(Number.NaN, 2), null);
});

test('deltaInfo keeps money to cents without trailing zeros', () => {
  assert.equal(deltaInfo(1.5, 1)?.text, '+0.5');
  assert.equal(deltaInfo(1.25, 1)?.text, '+0.25');
});

test('vsYesterday compares the same time of day, not the whole of yesterday', () => {
  const times = [at(0, 9), at(0, 11), at(1, 8), at(1, 14), at(1, 15, 29), at(1, 16), at(1, 22)];
  const r = vsYesterday(times, NOW);
  // Today so far: 9:00 and 11:00. Yesterday up to 15:30: 8:00, 14:00 and 15:29 (not 16:00 or 22:00).
  assert.deepEqual(r, { today: 2, yesterday: 3 });
});

test('vsYesterday refuses to compare when the history does not reach yesterday', () => {
  const floor = dayStart(NOW); // history starts today
  assert.equal(vsYesterday([at(0, 9)], NOW, floor), null);
  assert.deepEqual(vsYesterday([at(0, 9)], NOW, addDays(dayStart(NOW), -1)), { today: 1, yesterday: 0 });
});

// ---------------------------------------------------------------- trend bucketing

test('bucketPoints returns one bucket per day, oldest first, ending today', () => {
  const b = bucketPoints([{ t: at(0, 9), costUsd: 0.5 }, { t: at(0, 10), costUsd: 0.25 }, { t: at(2, 9), ms: 60_000 }], 5, NOW);
  assert.equal(b.length, 5);
  assert.equal(b[4].start, dayStart(NOW));
  assert.equal(b[0].start, addDays(dayStart(NOW), -4));
  assert.equal(b[4].count, 2);
  assert.equal(b[4].costUsd, 0.75);
  assert.equal(b[2].count, 1);
  assert.equal(b[2].ms, 60_000);
  assert.equal(b[3].count, 0);
  assert.ok(b.every((x) => x.known));
});

test('bucketPoints ignores the future and points outside the window', () => {
  const b = bucketPoints([{ t: NOW + 1000 }, { t: at(20) }, { t: Number.NaN }], 7, NOW);
  assert.equal(b.reduce((n, x) => n + x.count, 0), 0);
});

test('days before the coverage floor are unknown, never zero', () => {
  const floor = dayStart(at(3));
  const b = bucketPoints([{ t: at(1) }], 7, NOW, floor);
  assert.deepEqual(b.map((x) => x.known), [false, false, false, true, true, true, true].slice(0, 7).map((_, i) => i >= 3));
});

test('makeTrend needs two active days, trims unknown and leading empty days', () => {
  const one = makeTrend([{ t: at(0, 9) }], 14, NOW);
  assert.equal(one.active, 1);
  assert.equal(one.ready, false);
  const none = makeTrend([], 14, NOW);
  assert.equal(none.ready, false);
  assert.equal(none.buckets.length, 0);
  const two = makeTrend([{ t: at(3, 9) }, { t: at(0, 9) }], 14, NOW);
  assert.equal(two.ready, true);
  // Nothing happened before three days ago, so the series starts there: 4 days, not 14.
  assert.equal(two.buckets.length, 4);
  assert.equal(two.buckets[0].count, 1);
});

test('coverageFloor trusts a short list and distrusts the oldest day of a full one', () => {
  assert.equal(coverageFloor([at(5), at(1)], 150), Number.NEGATIVE_INFINITY);
  const full = Array.from({ length: 150 }, (_, i) => at(i % 10));
  assert.equal(coverageFloor(full, 150), addDays(dayStart(at(9)), 1));
});

function run(over: Partial<Run>): Run {
  return {
    id: 'r',
    agentId: 'a',
    title: 't',
    prompt: 'p',
    origin: 'manual',
    status: 'done',
    folder: 'f',
    outputDir: 'o',
    createdAt: new Date(at(0, 9)).toISOString(),
    pick: { skills: [], mcp: [], reason: '', source: 'router' } as unknown as Run['pick'],
    skillsUsed: [],
    stepCount: 0,
    files: [],
    ...over,
  } as Run;
}

test('runFloor is open for a short list and uses closed runs for a full one', () => {
  const few = [run({ createdAt: new Date(at(30)).toISOString() })];
  assert.equal(runFloor(few), Number.NEGATIVE_INFINITY);
  const full: Run[] = Array.from({ length: RUN_WINDOW }, (_, i) => run({ id: String(i), createdAt: new Date(at(i % 8)).toISOString() }));
  // An open session from long ago must not drag the floor back.
  full.push(run({ id: 'old', status: 'idle', createdAt: new Date(at(40)).toISOString() }));
  assert.equal(runFloor(full), addDays(dayStart(at(7)), 1));
});

test('agentWeek counts the last seven days of one agent', () => {
  const runs = [
    run({ id: '1', createdAt: new Date(at(0, 9)).toISOString(), endedAt: new Date(at(0, 10)).toISOString(), durationMs: 60_000, costUsd: 0.5 }),
    run({ id: '2', createdAt: new Date(at(6, 9)).toISOString(), endedAt: new Date(at(6, 10)).toISOString(), durationMs: 180_000, costUsd: 0.25 }),
    run({ id: '3', createdAt: new Date(at(7, 9)).toISOString(), durationMs: 1, costUsd: 9 }), // eight days back: out
    run({ id: '4', agentId: 'b', createdAt: new Date(at(0, 9)).toISOString(), costUsd: 7 }), // another agent
    run({ id: '5', createdAt: new Date(at(1, 9)).toISOString(), status: 'working' }), // no time, no cost yet
  ];
  const w = agentWeek(runs, 'a', NOW);
  assert.equal(w.runs, 3);
  assert.equal(w.avgMs, 120_000);
  assert.equal(w.costUsd, 0.75);
  assert.equal(w.partialSince, null);
});

test('agentWeek says nothing it does not know: no cost, no time, partial history', () => {
  const w = agentWeek([run({ id: '1', status: 'working' })], 'a', NOW, dayStart(NOW));
  assert.equal(w.avgMs, null);
  assert.equal(w.costUsd, null);
  assert.equal(w.partialSince, dayStart(NOW));
  assert.deepEqual(agentWeek([], 'a', NOW), { runs: 0, avgMs: null, costUsd: null, partialSince: null });
});

// ---------------------------------------------------------------- requests

test('median handles odd, even and empty lists', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median([Number.NaN]), null);
});

test('requestFacts: open count, median time to triage and the won\'t do share of closed requests', () => {
  const sent = new Date(at(1, 9)).toISOString();
  const tri = (min: number) => ({ at: new Date(at(1, 9, min)).toISOString() }) as never;
  const list = [
    { status: 'New', createdAt: sent },
    { status: 'In progress', createdAt: sent, triage: tri(2) },
    { status: 'Done', createdAt: sent, triage: tri(4) },
    { status: "Won't do", createdAt: sent, triage: tri(10) },
  ] as never[];
  const f = requestFacts(list);
  assert.equal(f.open, 2);
  assert.equal(f.triaged, 3);
  assert.equal(f.medianTriageMs, 4 * 60_000);
  assert.equal(f.closed, 2);
  assert.equal(f.wontDoShare, 0.5);
});

test('requestFacts is honest when there is nothing to measure', () => {
  const f = requestFacts([{ status: 'New', createdAt: new Date(NOW).toISOString() }] as never[]);
  assert.equal(f.medianTriageMs, null);
  assert.equal(f.wontDoShare, null);
  assert.equal(f.triaged, 0);
});

test('fmtSpan uses plain words', () => {
  assert.equal(fmtSpan(42_000), '42 s');
  assert.equal(fmtSpan(5 * 60_000), '5 min');
  assert.equal(fmtSpan(3 * 3_600_000 + 10 * 60_000), '3 h 10 min');
  assert.equal(fmtSpan(2 * 3_600_000), '2 h');
  assert.equal(fmtSpan(3 * DAY_MS), '3 days');
});

test('spanParts gives a figure and a unit for a big number', () => {
  assert.deepEqual(spanParts(42_000), { value: 42, unit: 's' });
  assert.deepEqual(spanParts(5 * 60_000), { value: 5, unit: 'min' });
  assert.deepEqual(spanParts(3 * 3_600_000), { value: 3, unit: 'h' });
  assert.deepEqual(spanParts(3 * DAY_MS), { value: 3, unit: 'days' });
  assert.deepEqual(spanParts(0), { value: 0, unit: 's' });
});

// ---------------------------------------------------------------- one count everywhere

test('countsOf gives every headline number from one place', () => {
  const c = countsOf({
    needs: [{ status: 'pending' }, { status: 'allowed' }, { status: 'pending' }],
    runs: [{ status: 'working' }, { status: 'starting' }, { status: 'idle' }, { status: 'done' }, { status: 'waiting' }],
    requests: [{ status: 'New' }, { status: 'Waiting on you' }, { status: 'Triaged' }, { status: 'Done' }, { status: "Won't do" }],
    tasks: [{ status: 'Completed' }, { status: 'In Progress' }, { status: 'Not Started' }],
  });
  assert.deepEqual(c, { needs: 2, working: 2, sessions: 4, requestsAttention: 2, requestsOpen: 3, tasksOpen: 2 });
});

// ---------------------------------------------------------------- sparkline and ring geometry

test('sparkGeometry draws a line and an area, and breaks the line at unknown days', () => {
  const g = sparkGeometry([1, 2, null, 4], 100, 20);
  assert.equal(g.points.length, 3);
  assert.ok(g.line.startsWith('M'));
  assert.equal((g.line.match(/M/g) ?? []).length, 2, 'two separate pieces around the gap');
  assert.equal((g.area.match(/Z/g) ?? []).length, 1, 'only the piece with two or more points gets an area');
  // The highest value sits at the top padding, the lowest above the bottom.
  const top = Math.min(...g.points.map((p) => p.y));
  assert.equal(top, g.points.find((p) => p.v === 4)?.y);
});

test('sparkGeometry keeps zero on the baseline so one run a day is flat', () => {
  const g = sparkGeometry([1, 1, 1], 60, 20, 2);
  assert.equal(new Set(g.points.map((p) => p.y)).size, 1);
  const zero = sparkGeometry([0, 0], 60, 20, 2);
  assert.equal(zero.points[0].y, 18);
});

test('nearestIndex maps a pointer share to a day and stays in range', () => {
  assert.equal(nearestIndex(0, 14), 0);
  assert.equal(nearestIndex(1, 14), 13);
  assert.equal(nearestIndex(0.5, 5), 2);
  assert.equal(nearestIndex(-3, 5), 0);
  assert.equal(nearestIndex(9, 5), 4);
  assert.equal(nearestIndex(0.4, 1), 0);
});

test('ringArcs splits the circle into equal arcs with gaps, one arc being the whole ring', () => {
  assert.deepEqual(ringArcs(1), [{ from: 0, to: 1 }]);
  const a = ringArcs(3, 0.03);
  assert.equal(a.length, 3);
  assert.ok(Math.abs(a[0].to - a[0].from - (1 / 3 - 0.03)) < 1e-9);
  assert.ok(a[1].from > a[0].to);
  assert.ok(a[2].to < 1);
});

// ---------------------------------------------------------------- undo eligibility

test('a task move can be undone only while the task still has the status the move gave it', () => {
  const known = DEFAULT_TASK_STATUSES.map((s) => s.label);
  assert.deepEqual(taskMoveUndo({ from: 'Not Started', to: 'In Progress', current: 'In Progress', known }), { ok: true });
  assert.equal(taskMoveUndo({ from: 'Not Started', to: 'In Progress', current: 'Testing', known }).ok, false);
  assert.equal(taskMoveUndo({ from: 'Not Started', to: 'Not Started', current: 'Not Started', known }).ok, false);
  assert.equal(taskMoveUndo({ from: 'Odd custom status', to: 'In Progress', current: 'In Progress', known }).ok, false);
  assert.equal(taskMoveUndo({ from: 'Not Started', to: 'In Progress', current: undefined, known }).ok, false);
});

test('a task assignment can be undone only while it is still the current one', () => {
  assert.deepEqual(taskAssignUndo({ from: undefined, to: 'fixer', current: 'fixer' }), { ok: true });
  assert.deepEqual(taskAssignUndo({ from: 'fixer', to: undefined, current: undefined }), { ok: true });
  assert.equal(taskAssignUndo({ from: 'fixer', to: 'tester', current: 'reviewer' }).ok, false);
  assert.equal(taskAssignUndo({ from: 'fixer', to: 'fixer', current: 'fixer' }).ok, false);
});

test('a request change that posts to Teams can never be undone', () => {
  assert.equal(requestChangeUndo('In progress', 'Done').ok, false);
  assert.equal(requestChangeUndo('In progress', "Won't do").ok, false);
  assert.equal(requestChangeUndo('Done', 'Triaged').ok, false, 'reopening posts a Teams update too');
  assert.equal(requestChangeUndo('New', 'New').ok, false);
  assert.equal(requestChangeUndo('Triaged', 'In progress').ok, true, 'between open states nothing is posted');
});

// ---------------------------------------------------------------- selection

test('toggleSelected adds and removes without touching the original', () => {
  const a = new Set(['x']);
  const b = toggleSelected(a, 'y');
  assert.deepEqual([...b].sort(), ['x', 'y']);
  assert.deepEqual([...a], ['x']);
  assert.deepEqual([...toggleSelected(b, 'x')], ['y']);
});

test('pruneSelected drops ids that vanished and keeps the same set when none did', () => {
  const sel = new Set(['a', 'b']);
  assert.equal(pruneSelected(sel, new Set(['a', 'b', 'c'])), sel);
  assert.deepEqual([...pruneSelected(sel, new Set(['b']))], ['b']);
});

// ---------------------------------------------------------------- the shortcut guard

const free = { typing: false, overlay: false, modal: false };

test('a plain key fires when nothing is in the way', () => {
  assert.equal(shortcutAllowed({ key: '3' }, free), true);
  assert.equal(shortcutAllowed({ key: 'j' }, free), true);
});

test('shortcuts never fire while typing, with a dialog or the command bar open, or with a modifier', () => {
  assert.equal(shortcutAllowed({ key: '3' }, { ...free, typing: true }), false);
  assert.equal(shortcutAllowed({ key: '3' }, { ...free, overlay: true }), false);
  assert.equal(shortcutAllowed({ key: '3' }, { ...free, modal: true }), false);
  assert.equal(shortcutAllowed({ key: '3', ctrlKey: true }, free), false);
  assert.equal(shortcutAllowed({ key: '3', metaKey: true }, free), false);
  assert.equal(shortcutAllowed({ key: '3', altKey: true }, free), false);
  assert.equal(shortcutAllowed({ key: 'J', shiftKey: true }, free), false);
  assert.equal(shortcutAllowed({ key: 'j', isComposing: true }, free), false);
  assert.equal(shortcutAllowed({ key: 'j', repeat: true }, free), false);
});

test('number keys pick the rail views in order and nothing past the last one', () => {
  assert.equal(viewIndexForKey('1', 7), 0);
  assert.equal(viewIndexForKey('7', 7), 6);
  assert.equal(viewIndexForKey('8', 7), null);
  assert.equal(viewIndexForKey('0', 7), null);
  assert.equal(viewIndexForKey('a', 7), null);
  assert.equal(viewIndexForKey('12', 7), null);
});

test('J and K step down and up and stop at the ends', () => {
  assert.equal(listStep('j'), 1);
  assert.equal(listStep('K'), -1);
  assert.equal(listStep('g'), null);
  assert.equal(nextRow(5, -1, 1), 0);
  assert.equal(nextRow(5, -1, -1), 4);
  assert.equal(nextRow(5, 4, 1), 4);
  assert.equal(nextRow(5, 0, -1), 0);
  assert.equal(nextRow(5, 2, 1), 3);
  assert.equal(nextRow(0, -1, 1), -1);
});

// ---------------------------------------------------------------- view changes

test('a view comes out of the rail: in from the left, and from below or above by the icon order', () => {
  assert.deepEqual(viewSlide(0, 3, false), { x: -24, y: 12 });
  assert.deepEqual(viewSlide(4, 1, false), { x: -24, y: -12 });
  assert.deepEqual(viewSlide(2, 2, false), { x: -24, y: 0 });
  assert.deepEqual(viewSlide(0, 3, true), { x: 0, y: 0 });
});

// ---------------------------------------------------------------- tasks that need you

test('tasksNeedingYou counts what Needs you lists: a pending Review item, not a ready result on the card', () => {
  const ready = { state: 'ready' } as const;
  const tasks = [
    { id: 'a', status: 'Waiting for approval', result: ready },
    // The Review item was dismissed: the result is still on the card, but Needs you no longer lists it.
    { id: 'b', status: 'In Progress', result: ready },
    // A result on a task already finished raises no item.
    { id: 'c', status: 'Completed', result: ready },
    { id: 'd', status: 'In Progress', update: { state: 'needs_you' } },
    { id: 'e', status: 'Completed', update: { state: 'needs_you' } },
    // A finished task under a status of your own (its role says done) is not counted either.
    { id: 'f', status: 'Shipped', statusRole: 'done', update: { state: 'needs_you' } },
  ] as never[];
  const needs = [
    { kind: 'review', status: 'pending', taskId: 'a' },
    { kind: 'review', status: 'dismissed', taskId: 'b' },
    { kind: 'tool', status: 'pending', taskId: 'c' },
  ] as never[];
  assert.equal(tasksNeedingYou(tasks, needs), 2);
  assert.equal(tasksNeedingYou(tasks, []), 1);
});

type Card = Record<string, unknown>;
interface Changes {
  begin(id: string, before: Card): number;
  saved(id: string, values: Card): void;
  failed(id: string, n: number, cur: Card, shown: Card): Card;
}
const changeLog = async (): Promise<Changes> =>
  ((await import('../web/src/ui/insight.ts')) as unknown as { createTaskChanges: () => Changes }).createTaskChanges();

test('a failed task change puts back the saved value, whole, unless something newer moved the task on', async () => {
  // Nothing else touched it: the old value comes back.
  let c = await changeLog();
  let n = c.begin('t', { status: 'Not Started' });
  assert.deepEqual(c.failed('t', n, { id: 't', status: 'Testing' }, { status: 'Testing' }), { status: 'Not Started' });
  // A move to Testing failed after a later move to Done was saved: Done stays.
  c = await changeLog();
  const a = c.begin('t', { status: 'Not Started' });
  const b = c.begin('t', { status: 'Testing' });
  c.saved('t', { status: 'Done' });
  void b;
  assert.deepEqual(c.failed('t', a, { id: 't', status: 'Done' }, { status: 'Testing' }), {});
  // The task changed from elsewhere since (the server sent Done): nothing is put back.
  c = await changeLog();
  n = c.begin('t', { status: 'Not Started' });
  assert.deepEqual(c.failed('t', n, { id: 't', status: 'Done' }, { status: 'Testing' }), {});
  // A change shown as several fields (a status and its role) goes back whole or not at all, never split.
  c = await changeLog();
  n = c.begin('t', { status: 'Not Started', role: 'todo' });
  assert.deepEqual(c.failed('t', n, { id: 't', status: 'Done', role: 'active' }, { status: 'Testing', role: 'active' }), {});
  c = await changeLog();
  n = c.begin('t', { status: 'Not Started', role: 'todo' });
  assert.deepEqual(c.failed('t', n, { id: 't', status: 'Testing', role: 'active' }, { status: 'Testing', role: 'active' }), { status: 'Not Started', role: 'todo' });
});

test('O6: two quick moves that both fail leave the card on the saved status, whichever error comes back first', async () => {
  for (const order of ['a-first', 'b-first'] as const) {
    const c = await changeLog();
    let card: Card = { id: 't', status: 'Not Started' }; // the server keeps Not Started
    const a = c.begin('t', { status: card.status });
    card = { ...card, status: 'Testing' };
    const b = c.begin('t', { status: card.status });
    card = { ...card, status: 'Done' };
    const fail = (n: number, shown: Card) => (card = { ...card, ...c.failed('t', n, card, shown) });
    if (order === 'a-first') {
      fail(a, { status: 'Testing' });
      fail(b, { status: 'Done' });
    } else {
      fail(b, { status: 'Done' });
      fail(a, { status: 'Testing' });
    }
    assert.equal(card.status, 'Not Started', order);
  }
  // The first move saved, the second failed: the card shows the first.
  const c = await changeLog();
  let card: Card = { id: 't', status: 'Not Started' };
  c.begin('t', { status: card.status });
  card = { ...card, status: 'Testing' };
  const b = c.begin('t', { status: card.status });
  card = { ...card, status: 'Done' };
  c.saved('t', { status: 'Testing' });
  card = { ...card, ...c.failed('t', b, card, { status: 'Done' }) };
  assert.equal(card.status, 'Testing');
});
