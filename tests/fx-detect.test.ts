/// <reference lib="dom" />
// The animation trigger logic (web/src/fx/detect.ts): pure diffs of two store states.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BULK_TASK_EVENTS, EMPTY_FX_STATE, STALE_RUN_MS, detect, runToasts, type FxState } from '../web/src/fx/detect.ts';
import type { AgentDef, NeedItem, Run, Task } from '../shared/types.ts';

const NOW = Date.parse('2026-11-17T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const state = (over: Partial<FxState> = {}): FxState => ({
  ...EMPTY_FX_STATE,
  ready: true,
  connected: true,
  bootId: 'boot-1',
  snapshotSeq: 1,
  ...over,
});

const run = (id: string, over: Partial<Run> = {}): Run =>
  ({
    id,
    agentId: 'researcher',
    title: 'Check the tracker.',
    prompt: '',
    origin: 'manual',
    status: 'working',
    folder: '',
    outputDir: '',
    createdAt: iso(NOW - 60_000),
    skillsUsed: [],
    stepCount: 0,
    ...over,
  }) as unknown as Run;

const need = (id: string, over: Partial<NeedItem> = {}): NeedItem =>
  ({ id, kind: 'tool', status: 'pending', createdAt: iso(NOW), title: 'Wants to run a command', risk: 'low', reason: 'x', agentId: 'researcher', ...over }) as NeedItem;

const task = (id: string, over: Partial<Task> = {}): Task => ({ id, source: 'local', title: `Task ${id}`, status: 'Not Started', ...over }) as Task;

const agent = (id: string, name = id): AgentDef => ({ id, name }) as unknown as AgentDef;

const types = (events: { type: string }[]) => events.map((e) => e.type);

// ---------------------------------------------------------------- baselines

test('no events without a baseline: not ready, new snapshot, new boot, or inside the quiet window', () => {
  const prev = state();
  const next = state({ runs: [run('r1', { status: 'starting' })], tasks: [task('t1')], triageRunning: true });
  assert.deepEqual(types(detect(prev, next, NOW)), ['task.created', 'run.started', 'triage.started']);

  assert.deepEqual(detect(state({ ready: false }), next, NOW), []);
  assert.deepEqual(detect(prev, { ...next, ready: false }, NOW), []);
  assert.deepEqual(detect(prev, { ...next, snapshotSeq: 2 }, NOW), [], 'a snapshot is a new baseline');
  assert.deepEqual(detect(prev, { ...next, bootId: 'boot-2' }, NOW), [], 'a restarted server is a new baseline');
  assert.deepEqual(detect(prev, next, NOW, NOW + 1), [], 'inside the quiet window after a reconnect');
  assert.equal(detect(prev, next, NOW, NOW).length, 3, 'the quiet window ends exactly at quietUntil');
});

test('the first state after a snapshot is a baseline, then later changes are live', () => {
  const empty = state();
  const afterSnapshot = state({ snapshotSeq: 2, runs: [run('old', { status: 'working' })], tasks: [task('t1')] });
  assert.deepEqual(detect(empty, afterSnapshot, NOW), []);
  const later = { ...afterSnapshot, tasks: [task('t1'), task('t2')] };
  assert.deepEqual(detect(afterSnapshot, later, NOW), [{ type: 'task.created', taskId: 't2' }]);
});

test('identical states give no events', () => {
  const s = state({ runs: [run('r1')], needs: [need('n1')], tasks: [task('t1')], agents: [agent('a')] });
  assert.deepEqual(detect(s, { ...s }, NOW), []);
});

// ---------------------------------------------------------------- runs

test('a new run starts once, with its agent, task and origin', () => {
  const prev = state();
  const next = state({ runs: [run('r1', { status: 'starting', taskId: 't9', origin: 'chief' })] });
  assert.deepEqual(detect(prev, next, NOW), [{ type: 'run.started', runId: 'r1', agentId: 'researcher', taskId: 't9', origin: 'chief' }]);
});

test('a queued run starts when it leaves the queue, and moving on to working does not start it twice', () => {
  const q = state({ runs: [run('r1', { status: 'queued' })] });
  assert.deepEqual(detect(state(), q, NOW), [], 'a queued run has not started');
  const starting = state({ runs: [run('r1', { status: 'starting' })] });
  assert.deepEqual(types(detect(q, starting, NOW)), ['run.started']);
  const working = state({ runs: [run('r1', { status: 'working' })] });
  assert.deepEqual(detect(starting, working, NOW), [], 'starting to working is not a second start');
  const direct = detect(q, working, NOW);
  assert.deepEqual(types(direct), ['run.started']);
});

test('steps fire while live when the step text or count changes', () => {
  const a = state({ runs: [run('r1', { currentStep: 'Reading', stepCount: 1 })] });
  const b = state({ runs: [run('r1', { currentStep: 'Writing', stepCount: 2 })] });
  assert.deepEqual(detect(a, b, NOW), [{ type: 'run.step', runId: 'r1', agentId: 'researcher', label: 'Writing' }]);
  const same = state({ runs: [run('r1', { currentStep: 'Writing', stepCount: 2 })] });
  assert.deepEqual(detect(b, same, NOW), []);
  const noText = state({ runs: [run('r1', { currentStep: undefined, stepCount: 3 })] });
  assert.deepEqual(detect(b, noText, NOW), [], 'a step with no label has nothing to show');
});

test('endings: done, failed, interrupted and stopped', () => {
  const live = state({ runs: [run('r1'), run('r2'), run('r3'), run('r4')] });
  const ended = state({
    runs: [
      run('r1', { status: 'done', endedAt: iso(NOW - 500), taskId: 't1' }),
      run('r2', { status: 'failed', endedAt: iso(NOW - 500) }),
      run('r3', { status: 'interrupted', endedAt: iso(NOW - 500) }),
      run('r4', { status: 'stopped', endedAt: iso(NOW - 500) }),
    ],
  });
  assert.deepEqual(detect(live, ended, NOW), [
    { type: 'run.done', runId: 'r1', agentId: 'researcher', taskId: 't1' },
    { type: 'run.failed', runId: 'r2', agentId: 'researcher', stopped: false },
    { type: 'run.failed', runId: 'r3', agentId: 'researcher', stopped: false },
    { type: 'run.failed', runId: 'r4', agentId: 'researcher', stopped: true },
  ]);
});

test('a run that already ended before the diff does not end again', () => {
  const done = state({ runs: [run('r1', { status: 'done', endedAt: iso(NOW - 500) })] });
  const later = state({ runs: [run('r1', { status: 'done', endedAt: iso(NOW - 500), stepCount: 4 })] });
  assert.deepEqual(detect(done, later, NOW), []);
});

test('stale endedAt is history: ignored for known and new runs', () => {
  const old = iso(NOW - STALE_RUN_MS - 1000);
  const live = state({ runs: [run('r1')] });
  assert.deepEqual(detect(live, state({ runs: [run('r1', { status: 'done', endedAt: old })] }), NOW), []);
  assert.deepEqual(detect(state(), state({ runs: [run('r2', { status: 'failed', endedAt: old })] }), NOW), []);
  const justInside = iso(NOW - STALE_RUN_MS + 1000);
  assert.deepEqual(types(detect(live, state({ runs: [run('r1', { status: 'done', endedAt: justInside })] }), NOW)), ['run.done']);
});

test('a run that appears already finished (and fresh) shows its start and its end', () => {
  const next = state({ runs: [run('r1', { status: 'done', endedAt: iso(NOW - 300) })] });
  assert.deepEqual(types(detect(state(), next, NOW)), ['run.started', 'run.done']);
});

// ---------------------------------------------------------------- needs

test('a pending need is raised, once', () => {
  const next = state({ needs: [need('n1', { kind: 'diff', agentId: 'fixer' })] });
  assert.deepEqual(detect(state(), next, NOW), [{ type: 'need.raised', needId: 'n1', agentId: 'fixer', needKind: 'diff' }]);
  assert.deepEqual(detect(next, { ...next, needs: [...next.needs] }, NOW), []);
});

test('a need that arrives already decided makes no event', () => {
  assert.deepEqual(detect(state(), state({ needs: [need('n1', { status: 'denied' })] }), NOW), []);
});

test('a need leaving pending is decided with its outcome', () => {
  for (const outcome of ['allowed', 'denied', 'expired', 'dismissed'] as const) {
    const prev = state({ needs: [need('n1'), need('n2')] });
    const next = state({ needs: [need('n1', { status: outcome }), need('n2')] });
    assert.deepEqual(detect(prev, next, NOW), [{ type: 'need.decided', needId: 'n1', agentId: 'researcher', outcome }]);
  }
});

test('needs.cleared comes after the decisions, only when the last pending need was decided', () => {
  const prev = state({ needs: [need('n1'), need('n2')] });
  const one = state({ needs: [need('n1', { status: 'allowed' }), need('n2')] });
  assert.deepEqual(types(detect(prev, one, NOW)), ['need.decided'], 'one still pending: nothing cleared');
  const both = state({ needs: [need('n1', { status: 'allowed' }), need('n2', { status: 'denied' })] });
  assert.deepEqual(types(detect(prev, both, NOW)), ['need.decided', 'need.decided', 'needs.cleared']);
  assert.deepEqual(types(detect(one, state({ needs: [need('n1', { status: 'allowed' }), need('n2', { status: 'allowed' })] }), NOW)), ['need.decided', 'needs.cleared']);
});

test('needs.cleared never fires without a decision in the same diff', () => {
  const none = state({ needs: [need('n1', { status: 'allowed' })] });
  assert.deepEqual(detect(none, { ...none, needs: [need('n1', { status: 'allowed' }), need('n2', { status: 'denied' })] }, NOW), []);
  assert.deepEqual(detect(state(), state({ needs: [need('n1', { status: 'allowed' })] }), NOW), []);
});

test('a need raised and another decided in one diff is not cleared', () => {
  const prev = state({ needs: [need('n1')] });
  const next = state({ needs: [need('n1', { status: 'allowed' }), need('n2')] });
  assert.deepEqual(types(detect(prev, next, NOW)), ['need.raised', 'need.decided']);
});

// ---------------------------------------------------------------- tasks, agents, triage

test('tasks: created, moved and assigned', () => {
  const prev = state({ tasks: [task('t1'), task('t2', { agentId: 'fixer' })] });
  const next = state({
    tasks: [
      task('t1', { status: 'In Progress' }),
      task('t2', { agentId: 'tester' }),
      task('t3'),
    ],
  });
  assert.deepEqual(detect(prev, next, NOW), [
    { type: 'task.moved', taskId: 't1', from: 'Not Started', to: 'In Progress' },
    { type: 'task.assigned', taskId: 't2', agentId: 'tester' },
    { type: 'task.created', taskId: 't3' },
  ]);
});

test('a new task that already has an agent is created and assigned; completed tasks still move', () => {
  const next = state({ tasks: [task('t1', { agentId: 'fixer' })] });
  assert.deepEqual(detect(state(), next, NOW), [
    { type: 'task.created', taskId: 't1' },
    { type: 'task.assigned', taskId: 't1', agentId: 'fixer' },
  ]);
  const done = state({ tasks: [task('t1', { agentId: 'fixer', status: 'Completed' })] });
  assert.deepEqual(detect(next, done, NOW), [{ type: 'task.moved', taskId: 't1', from: 'Not Started', to: 'Completed' }]);
});

test('clearing an agent is not an assignment', () => {
  const prev = state({ tasks: [task('t1', { agentId: 'fixer' })] });
  assert.deepEqual(detect(prev, state({ tasks: [task('t1')] }), NOW), []);
});

test('a tracker sync that changes many tasks at once is not animated', () => {
  const many = Array.from({ length: BULK_TASK_EVENTS + 1 }, (_, i) => task(`t${i}`));
  assert.deepEqual(detect(state(), state({ tasks: many }), NOW), []);
  const few = many.slice(0, BULK_TASK_EVENTS);
  assert.equal(detect(state(), state({ tasks: few }), NOW).length, BULK_TASK_EVENTS);
});

test('new agents are announced', () => {
  const prev = state({ agents: [agent('a')] });
  const next = state({ agents: [agent('a'), agent('b')] });
  assert.deepEqual(detect(prev, next, NOW), [{ type: 'agent.added', agentId: 'b' }]);
});

test('triage starts and finishes', () => {
  const off = state();
  const on = state({ triageRunning: true });
  assert.deepEqual(detect(off, on, NOW), [{ type: 'triage.started' }]);
  assert.deepEqual(detect(on, off, NOW), [{ type: 'triage.done' }]);
  assert.deepEqual(detect(on, { ...on }, NOW), []);
});

// ---------------------------------------------------------------- ordering and duplicates

test('events come in the documented order inside one diff', () => {
  const prev = state({
    runs: [run('end', { currentStep: 'a', stepCount: 1 }), run('step', { currentStep: 'a', stepCount: 1 }), run('queued', { status: 'queued' })],
    needs: [need('n1')],
    tasks: [task('t1')],
  });
  const next = state({
    agents: [agent('new-agent')],
    tasks: [task('t1', { status: 'Testing' }), task('t2')],
    runs: [
      run('end', { status: 'done', endedAt: iso(NOW - 100) }),
      run('step', { currentStep: 'b', stepCount: 2 }),
      run('queued', { status: 'starting' }),
      run('fresh', { status: 'starting' }),
    ],
    needs: [need('n1', { status: 'allowed' }), need('n2', { status: 'pending' })],
    triageRunning: true,
  });
  assert.deepEqual(types(detect(prev, next, NOW)), [
    'agent.added',
    'task.moved',
    'task.created',
    'run.started',
    'run.started',
    'run.step',
    'need.raised',
    'need.decided',
    'run.done',
    'triage.started',
  ]);
});

test('needs.cleared sits between need.decided and run.done', () => {
  const prev = state({ runs: [run('r1')], needs: [need('n1')] });
  const next = state({ runs: [run('r1', { status: 'done', endedAt: iso(NOW) })], needs: [need('n1', { status: 'allowed' })] });
  assert.deepEqual(types(detect(prev, next, NOW)), ['need.decided', 'needs.cleared', 'run.done']);
});

test('never two events of the same type for the same id, even if the store holds a duplicate', () => {
  const prev = state({ runs: [run('r1')], needs: [need('n1')], tasks: [task('t1')], agents: [agent('a')] });
  const next = state({
    runs: [run('r1', { status: 'done', endedAt: iso(NOW) }), run('r1', { status: 'done', endedAt: iso(NOW) }), run('r2', { status: 'starting' }), run('r2', { status: 'starting' })],
    needs: [need('n1', { status: 'allowed' }), need('n1', { status: 'allowed' }), need('n2'), need('n2')],
    tasks: [task('t1', { status: 'Testing' }), task('t1', { status: 'Testing' }), task('t2'), task('t2')],
    agents: [agent('a'), agent('b'), agent('b')],
  });
  const events = detect(prev, next, NOW);
  const keys = events.map((e) => JSON.stringify(e));
  assert.equal(new Set(keys).size, keys.length);
  const perType = events.map((e) => `${e.type}:${(e as { runId?: string; taskId?: string; needId?: string; agentId?: string }).runId ?? (e as { taskId?: string }).taskId ?? (e as { needId?: string }).needId ?? (e as { agentId?: string }).agentId ?? ''}`);
  assert.equal(new Set(perType).size, perType.length);
});

// ---------------------------------------------------------------- toasts

test('toasts: finished and error text, none for a run the owner stopped, and a missing title is handled', () => {
  const s = {
    agents: [agent('researcher', 'Researcher')],
    runs: [run('r1', { title: 'Check the tracker.' }), run('r2', { title: '' })],
  };
  const events = [
    { type: 'run.done', runId: 'r1', agentId: 'researcher' },
    { type: 'run.failed', runId: 'r1', agentId: 'researcher', stopped: false },
    { type: 'run.failed', runId: 'r1', agentId: 'researcher', stopped: true },
    { type: 'run.done', runId: 'r2', agentId: 'gone' },
    { type: 'task.created', taskId: 't' },
  ] as const;
  assert.deepEqual(runToasts(events, s), [
    { level: 'success', text: 'Researcher finished: Check the tracker.' },
    { level: 'error', text: 'Researcher stopped with an error: Check the tracker.' },
    { level: 'success', text: 'gone finished.' },
  ]);
});

// ---------------------------------------------------------------- keep-working sessions

const keep = (id: string, over: Partial<Run> = {}): Run => run(id, { keepWorking: true, ...over });

test('a keep session turn ending in idle celebrates nothing and shows no toast', () => {
  const prev = state({ runs: [keep('k1', { status: 'working', currentStep: 'Reading', stepCount: 4 })] });
  const next = state({ runs: [keep('k1', { status: 'idle', currentStep: 'Summarised', stepCount: 6, segments: 1 })] });
  const events = detect(prev, next, NOW);
  assert.deepEqual(types(events), []);
  assert.deepEqual(runToasts(events, { agents: [agent('researcher', 'Researcher')], runs: next.runs }), []);
});

test('an idle session starting its next turn is not a new run.started', () => {
  const prev = state({ runs: [keep('k1', { status: 'idle' })] });
  const next = state({ runs: [keep('k1', { status: 'working', currentStep: 'Carrying on', stepCount: 1 })] });
  assert.deepEqual(types(detect(prev, next, NOW)), ['run.step']);
});

test('parking and resuming are calm: no step flicker, no end events', () => {
  const working = keep('k1', { status: 'working', currentStep: 'Reading', stepCount: 3 });
  const parked = keep('k1', { status: 'parked', currentStep: 'Paused for your usage limit', stepCount: 4, parkReason: 'usage_limit', parkedUntil: iso(NOW + 3_600_000) });
  assert.deepEqual(types(detect(state({ runs: [working] }), state({ runs: [parked] }), NOW)), []);
  assert.deepEqual(types(detect(state({ runs: [parked] }), state({ runs: [{ ...working, stepCount: 5 }] }), NOW)), ['run.step']);
});

test('goalDoneAt newly set celebrates once with the goal toast, and the session stays open', () => {
  const before = keep('k1', { status: 'working', title: 'Audit the widgets.' });
  const after = keep('k1', { status: 'idle', title: 'Audit the widgets.', goalDoneAt: iso(NOW - 1_000) });
  const events = detect(state({ runs: [before] }), state({ runs: [after] }), NOW);
  assert.deepEqual(types(events), ['run.done']);
  assert.deepEqual(runToasts(events, { agents: [agent('researcher', 'Researcher')], runs: [after] }), [
    { level: 'success', text: 'Researcher finished the goal: Audit the widgets.' },
  ]);
  // a later change on the same session with goalDoneAt already set does not celebrate again
  const later = keep('k1', { status: 'working', title: 'Audit the widgets.', goalDoneAt: iso(NOW - 1_000), stepCount: 9, currentStep: 'More' });
  assert.deepEqual(types(detect(state({ runs: [after] }), state({ runs: [later] }), NOW)), ['run.step']);
});

test('a goalDoneAt that was already set (reload, old session) or is stale is history', () => {
  const done = keep('k1', { status: 'idle', goalDoneAt: iso(NOW - 1_000) });
  assert.deepEqual(types(detect(state({ runs: [done] }), state({ runs: [{ ...done }] }), NOW)), []);
  const old = keep('k1', { status: 'idle', goalDoneAt: iso(NOW - STALE_RUN_MS - 5_000) });
  assert.deepEqual(types(detect(state({ runs: [keep('k1', { status: 'idle' })] }), state({ runs: [old] }), NOW)), []);
});

test('ending a keep session (Stop) still reports run.failed stopped, and a plain run still finishes normally', () => {
  const stopped = keep('k1', { status: 'stopped', endedAt: iso(NOW - 500) });
  assert.deepEqual(detect(state({ runs: [keep('k1', { status: 'idle' })] }), state({ runs: [stopped] }), NOW), [
    { type: 'run.failed', runId: 'k1', agentId: 'researcher', stopped: true },
  ]);
  const plain = run('p1', { status: 'done', endedAt: iso(NOW - 500) });
  assert.deepEqual(types(detect(state({ runs: [run('p1')] }), state({ runs: [plain] }), NOW)), ['run.done']);
});
