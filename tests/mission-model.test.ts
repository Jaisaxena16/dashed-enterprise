// The lane model behind the mission control wall: how runs, dispatch
// jobs and Needs you items become lanes and capsules, queue order, `after` connectors, who may be moved, stops from step
// labels, the Today stack, which work travels (assign and handoff) and the once-a-day end-of-day rule. Pure logic: no
// browser. The wall's own cards are tested in tests/mission-wall.test.ts.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentDef, DispatchJob, NeedItem, Run, RunStep } from '../shared/types.ts';
import {
  buildBoard,
  handTargets,
  isAllClear,
  nextFocus,
  progressFor,
  reassignTargets,
  routesFor,
  shouldShowEndOfDay,
  stopForStep,
  tabStop,
  type Board,
  type BoardInput,
} from '../web/src/mission/model.ts';

const NOW = Date.parse('2026-11-23T03:00:00.000Z');
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

const agent = (id: string, name: string): AgentDef => ({ id, name, color: '#2B94BB', icon: 'bot' }) as AgentDef;
const AGENTS = [agent('researcher', 'Researcher'), agent('chief-of-staff', 'Chief of Staff'), agent('reviewer', 'Reviewer'), agent('fixer', 'Fixer'), agent('tester', 'Tester')];

const run = (id: string, agentId: string, status: Run['status'], over: Partial<Run> = {}): Run =>
  ({ id, agentId, title: `Work ${id}`, prompt: 'Do it.', origin: 'manual', status, createdAt: iso(30), pick: {}, skillsUsed: [], stepCount: 0, files: [], ...over }) as Run;

const job = (seq: number, agentId: string, state: DispatchJob['state'], over: Partial<DispatchJob> = {}): DispatchJob =>
  ({ id: `job-${seq}`, key: `k${seq}`, batchId: 'b', seq, agentId, title: `Job ${seq}`, prompt: 'P', after: [], afterKeys: [], state, ownerAsked: true, createdAt: iso(40), ...over }) as DispatchJob;

const need = (id: string, over: Partial<NeedItem> = {}): NeedItem =>
  ({ id, kind: 'tool', status: 'pending', createdAt: iso(5), title: 'Fixer wants to edit app.ts', risk: 'low', reason: 'r', ...over }) as NeedItem;

const board = (over: Partial<BoardInput> = {}): Board => buildBoard({ agents: AGENTS, runs: [], jobs: [], needs: [], steps: {}, now: NOW, ...over });
const lane = (b: Board, id: string) => b.lanes.find((l) => l.agentId === id)!;

describe('stops from steps', () => {
  test('labels map to the five stops, and the signal text moves nothing', () => {
    assert.equal(stopForStep({ label: 'Reading server/index.ts' }), 'reading');
    assert.equal(stopForStep({ label: 'Searching for "dispatch"' }), 'searching');
    assert.equal(stopForStep({ label: 'Looking for files matching **/*.ts' }), 'searching');
    assert.equal(stopForStep({ label: 'Editing app.ts' }), 'writing');
    assert.equal(stopForStep({ label: 'Writing notes.md' }), 'writing');
    assert.equal(stopForStep({ label: 'Running npm test' }), 'testing');
    assert.equal(stopForStep({ label: 'Validate workflow' }), 'testing');
    assert.equal(stopForStep({ label: 'Here is what I found', kind: 'say' }), 'replying');
    assert.equal(stopForStep({ label: 'Reporting the goal is done' }), 'replying');
    assert.equal(stopForStep({ label: 'Waiting for you: Allow edit' }), undefined);
    assert.equal(stopForStep({ label: 'Using Frobnicate' }), undefined);
  });

  test('progress lights every stop visited; with no steps loaded it lights the stops up to the current one', () => {
    const steps = [
      { seq: 1, label: 'Reading a.ts', kind: 'tool' },
      { seq: 2, label: 'Editing a.ts', kind: 'tool' },
      { seq: 3, label: 'Reading b.ts', kind: 'tool' },
    ] as RunStep[];
    assert.deepEqual(progressFor({ currentStep: 'Reading b.ts' }, steps), { current: 'reading', lit: ['reading', 'writing'] });
    assert.deepEqual(progressFor({ currentStep: 'Running npm test' }, undefined), { current: 'testing', lit: ['reading', 'searching', 'writing', 'testing'] });
    assert.deepEqual(progressFor({ currentStep: undefined }, []), { current: undefined, lit: [] });
  });
});

describe('lanes and capsules', () => {
  test('the Chief of Staff lane is first whatever the roster order; idle agents make quiet lanes', () => {
    const b = board();
    assert.equal(b.lanes[0].agentId, 'chief-of-staff');
    assert.deepEqual(b.lanes.slice(1).map((l) => l.agentId), ['researcher', 'reviewer', 'fixer', 'tester']);
    assert.ok(b.lanes.slice(1).every((l) => !l.busy && l.rows === 1));
    assert.equal(b.capsules.length, 0);
    assert.ok(isAllClear(b));
  });

  test('busy lanes come right after the Chief, quiet ones collapse into a tail, and the roster order holds inside each group', () => {
    const b = board({ runs: [run('w', 'tester', 'working'), run('x', 'reviewer', 'working')] });
    assert.deepEqual(b.lanes.map((l) => l.agentId), ['chief-of-staff', 'reviewer', 'tester', 'researcher', 'fixer']);
    const none = board();
    assert.deepEqual(none.lanes.map((l) => l.agentId), ['chief-of-staff', 'researcher', 'reviewer', 'fixer', 'tester']);
  });

  test('run states map to zones: working runs ride the track at their stop, waiting runs stop at the signal', () => {
    const steps = { w: [{ seq: 1, label: 'Editing app.ts', kind: 'tool' }] as RunStep[] };
    const b = board({
      runs: [run('w', 'fixer', 'working', { currentStep: 'Editing app.ts' }), run('a', 'tester', 'waiting', { currentStep: 'Waiting for you: Allow' }), run('q', 'reviewer', 'queued')],
      steps,
      needs: [need('n1', { runId: 'a', agentId: 'tester' })],
    });
    const w = b.capsules.find((c) => c.key === 'w')!;
    assert.equal(w.state, 'running');
    assert.equal(w.zone, 'track');
    assert.equal(w.stop, 'writing');
    assert.deepEqual(w.lit, ['writing']);
    assert.equal(w.canHand, true);
    assert.equal(w.canReassign, false, 'a running capsule cannot be dragged');
    const a = b.capsules.find((c) => c.key === 'a')!;
    assert.equal(a.state, 'needs');
    assert.equal(a.needId, 'n1');
    const q = b.capsules.find((c) => c.key === 'q')!;
    assert.equal(q.zone, 'queue');
    assert.equal(q.canReassign, false, 'a run the runner already holds is not a job that can move');
    assert.ok(lane(b, 'fixer').busy && lane(b, 'tester').busy && lane(b, 'reviewer').busy);
    assert.ok(!lane(b, 'researcher').busy);
    assert.ok(!isAllClear(b));
  });

  test('a pending need on a run that is idle (a question) still stops its capsule at the signal', () => {
    const b = board({ runs: [run('s', 'researcher', 'idle', { keepWorking: true })], needs: [need('n2', { kind: 'reply', runId: 's', agentId: 'researcher' })] });
    assert.equal(b.capsules[0].state, 'needs');
  });

  test('resting sessions are a count on the label, not capsules, so a quiet lane stays quiet', () => {
    const b = board({ runs: [run('r1', 'researcher', 'idle', { keepWorking: true }), run('r2', 'researcher', 'parked', { keepWorking: true })] });
    assert.equal(b.capsules.length, 0);
    assert.equal(lane(b, 'researcher').resting, 2);
    assert.ok(!lane(b, 'researcher').busy);
  });

  test('a job follows one capsule from queue to track to Today: its run does not make a second one', () => {
    const j = job(1, 'reviewer', 'running', { runId: 'rj' });
    const live = board({ jobs: [j], runs: [run('rj', 'reviewer', 'working', { currentStep: 'Reading a.ts' })] });
    assert.equal(live.capsules.length, 1);
    assert.equal(live.capsules[0].key, j.id);
    assert.equal(live.capsules[0].title, 'Job 1');
    const done = board({ jobs: [{ ...j, state: 'done' }], runs: [run('rj', 'reviewer', 'done', { endedAt: iso(1) })] });
    assert.equal(done.capsules.length, 1);
    assert.equal(done.capsules[0].key, j.id);
    assert.equal(done.capsules[0].zone, 'today');
  });

  test('queue order is the dispatcher order: runs the runner holds first, then jobs by seq, front is index 0', () => {
    const b = board({
      jobs: [job(5, 'reviewer', 'queued'), job(3, 'reviewer', 'queued'), job(4, 'reviewer', 'queued')],
      runs: [run('rq', 'reviewer', 'queued')],
    });
    assert.deepEqual(lane(b, 'reviewer').queue.map((c) => c.key), ['rq', 'job-3', 'job-4', 'job-5']);
    assert.deepEqual(lane(b, 'reviewer').queue.map((c) => c.queueIndex), [0, 1, 2, 3]);
  });

  test('a promoted job (lowest seq) moves to the front of its queue', () => {
    const b = board({ jobs: [job(3, 'reviewer', 'queued'), job(4, 'reviewer', 'queued'), job(-1, 'reviewer', 'queued', { id: 'job-promoted' })] });
    assert.equal(lane(b, 'reviewer').queue[0].key, 'job-promoted');
  });

  test('who may be reassigned, promoted or started now', () => {
    const b = board({
      jobs: [
        job(1, 'reviewer', 'queued'),
        job(2, 'reviewer', 'queued'),
        job(3, 'fixer', 'waiting', { after: ['job-1'] }),
        job(4, 'tester', 'proposed', { needId: 'n9' }),
      ],
      needs: [need('n9', { kind: 'dispatch', jobId: 'job-4', agentId: 'chief-of-staff' })],
    });
    const c = (k: string) => b.capsules.find((x) => x.key === k)!;
    assert.deepEqual([c('job-1').canReassign, c('job-1').canPromote, c('job-1').canStartNow], [true, false, true], 'the front job cannot be promoted further');
    assert.deepEqual([c('job-2').canReassign, c('job-2').canPromote, c('job-2').canStartNow], [true, true, true]);
    assert.deepEqual([c('job-3').canReassign, c('job-3').canStartNow], [true, false], 'a waiting job can move lane but not jump its wait');
    assert.deepEqual([c('job-4').canReassign, c('job-4').canStartNow, c('job-4').state], [false, false, 'hold'], 'a proposal waits for the owner, in Needs you');
    assert.equal(c('job-4').needId, 'n9');
  });

  test('reassign targets exclude the Chief and the current lane; nothing for a capsule that cannot move', () => {
    const b = board({ jobs: [job(1, 'reviewer', 'queued')], runs: [run('w', 'fixer', 'working')] });
    const moved = b.capsules.find((c) => c.key === 'job-1')!;
    assert.deepEqual(reassignTargets(AGENTS, moved).map((a) => a.id).sort(), ['fixer', 'researcher', 'tester']);
    const running = b.capsules.find((c) => c.key === 'w')!;
    assert.deepEqual(reassignTargets(AGENTS, running), []);
    assert.deepEqual(handTargets(AGENTS, running).map((a) => a.id).sort(), ['researcher', 'reviewer', 'tester']);
    assert.deepEqual(handTargets(AGENTS, moved), []);
  });

  test('after: a waiting job gets a dotted connector to the capsule it waits for, in any lane', () => {
    const b = board({
      jobs: [job(1, 'fixer', 'running', { runId: 'rf' }), job(2, 'tester', 'waiting', { after: ['job-1'], afterKeys: ['k1'] })],
      runs: [run('rf', 'fixer', 'working', { currentStep: 'Editing a.ts' })],
    });
    assert.deepEqual(b.connectors, [{ from: 'job-1', to: 'job-2' }]);
    assert.deepEqual(b.capsules.find((c) => c.key === 'job-2')!.afterKeys, ['job-1']);
  });

  test('no connector once the job it waited for is done (it has settled into Today)', () => {
    const b = board({
      jobs: [job(1, 'fixer', 'done', { runId: 'rf' }), job(2, 'tester', 'queued', { after: ['job-1'] })],
      runs: [run('rf', 'fixer', 'done', { endedAt: iso(1) })],
    });
    assert.deepEqual(b.connectors, []);
  });

  test('Today holds what finished today, newest first; the counter counts all of it, and yesterday is not counted', () => {
    const runs = [run('d1', 'fixer', 'done', { endedAt: iso(50) }), run('d2', 'tester', 'done', { endedAt: iso(10) }), run('old', 'tester', 'done', { endedAt: iso(60 * 30), createdAt: iso(60 * 30 + 5) })];
    const b = board({ runs });
    assert.deepEqual(b.today.map((c) => c.key), ['d2', 'd1']);
    assert.equal(b.doneToday, 2);
  });

  test('a run that failed a few minutes ago rests at the end of its lane; an old failure is gone', () => {
    const b = board({ runs: [run('f1', 'fixer', 'failed', { endedAt: iso(3), error: 'Tests would not build.' }), run('f0', 'tester', 'failed', { endedAt: iso(120) })] });
    const f = b.capsules.find((c) => c.key === 'f1')!;
    assert.equal(f.state, 'failed');
    assert.equal(f.blurb, 'Tests would not build.');
    assert.ok(!b.capsules.some((c) => c.key === 'f0'));
    assert.ok(lane(b, 'fixer').busy);
  });

  test('two running capsules in one lane get their own rows', () => {
    const b = board({ runs: [run('a', 'fixer', 'working', { createdAt: iso(20) }), run('b', 'fixer', 'working', { createdAt: iso(10) })] });
    assert.deepEqual(lane(b, 'fixer').active.map((c) => [c.key, c.row]), [['a', 0], ['b', 1]]);
    assert.equal(lane(b, 'fixer').rows, 2);
  });
});

describe('routes: which capsules travel', () => {
  const live = (prev: Board | undefined, b: Board, jobs: DispatchJob[] = [], seq = 2) =>
    routesFor(prev ? new Map(prev.capsules.map((c) => [c.key, c])) : undefined, b, jobs, true, seq);

  test('a new capsule comes down from the Chief; the first board and a reconnect baseline travel nowhere', () => {
    const before = board();
    const after = board({ runs: [run('w', 'fixer', 'working')] });
    assert.equal(live(before, after).get('w')?.kind, 'assign');
    assert.equal(live(undefined, after).size, 0);
    assert.equal(routesFor(new Map(before.capsules.map((c) => [c.key, c])), after, [], false, 3).size, 0);
  });

  test('a chained job that starts after another lane finished switches in from that lane', () => {
    const a = job(1, 'fixer', 'done', { runId: 'rf' });
    const bq = job(2, 'tester', 'waiting', { after: ['job-1'] });
    const before = board({ jobs: [{ ...a, state: 'running' }, bq], runs: [run('rf', 'fixer', 'working')] });
    const startedB = job(2, 'tester', 'running', { after: ['job-1'], runId: 'rt' });
    const after = board({ jobs: [a, startedB], runs: [run('rf', 'fixer', 'done', { endedAt: iso(0) }), run('rt', 'tester', 'working')] });
    const r = live(before, after, [a, startedB]).get('job-2');
    assert.equal(r?.kind, 'handoff');
    assert.equal(r?.fromAgentId, 'fixer');
  });

  test('a queued job that simply starts in its own lane makes no journey (it slides along the lane)', () => {
    const q = job(1, 'reviewer', 'queued');
    const before = board({ jobs: [q] });
    const after = board({ jobs: [{ ...q, state: 'running', runId: 'rr' }], runs: [run('rr', 'reviewer', 'working')] });
    assert.equal(live(before, after, [{ ...q, state: 'running', runId: 'rr' }]).size, 0);
  });
});

describe('keyboard focus order', () => {
  const items = [
    { key: 'c1', lane: 0, x: 400 },
    { key: 'r-back', lane: 1, x: 200 },
    { key: 'r-front', lane: 1, x: 320 },
    { key: 'r-run', lane: 1, x: 600 },
    { key: 't1', lane: 3, x: 590 },
  ];

  test('left and right walk a lane in screen order and stop at its ends', () => {
    assert.equal(nextFocus(items, 'r-back', 'right'), 'r-front');
    assert.equal(nextFocus(items, 'r-front', 'right'), 'r-run');
    assert.equal(nextFocus(items, 'r-run', 'right'), 'r-run');
    assert.equal(nextFocus(items, 'r-front', 'left'), 'r-back');
    assert.equal(nextFocus(items, 'r-back', 'left'), 'r-back');
  });

  test('up and down go to the nearest capsule in the closest lane that has one, skipping empty lanes', () => {
    assert.equal(nextFocus(items, 'c1', 'down'), 'r-front');
    assert.equal(nextFocus(items, 'r-run', 'down'), 't1');
    assert.equal(nextFocus(items, 't1', 'up'), 'r-run');
    assert.equal(nextFocus(items, 'c1', 'up'), 'c1');
    assert.equal(nextFocus(items, 't1', 'down'), 't1');
  });

  test('with nothing focused the first capsule in reading order comes first; the tab stop is one capsule for the whole board', () => {
    assert.equal(nextFocus(items, undefined, 'right'), 'c1');
    assert.equal(nextFocus([], 'x', 'right'), undefined);
    assert.equal(tabStop(items, 'r-run'), 'r-run');
    assert.equal(tabStop(items, 'gone'), 'c1');
    assert.equal(tabStop([], undefined), undefined);
  });
});

describe('end of the day', () => {
  const base = { wasClear: false, isClear: true, live: true, doneToday: 3, today: '2026-11-23' };
  test('shows once, when work has just run out live and something was finished', () => {
    assert.equal(shouldShowEndOfDay(base), true);
    assert.equal(shouldShowEndOfDay({ ...base, lastShownDay: '2026-11-23' }), false, 'once per day');
    assert.equal(shouldShowEndOfDay({ ...base, lastShownDay: '2026-11-22' }), true);
    assert.equal(shouldShowEndOfDay({ ...base, live: false }), false, 'never on load or reconnect');
    assert.equal(shouldShowEndOfDay({ ...base, wasClear: true }), false, 'only when work ran out');
    assert.equal(shouldShowEndOfDay({ ...base, isClear: false }), false);
    assert.equal(shouldShowEndOfDay({ ...base, doneToday: 0 }), false, 'nothing finished, nothing to celebrate');
  });

  test('all clear means nothing queued, running, waiting for the owner or failed; finished work does not count', () => {
    assert.ok(isAllClear(board({ runs: [run('d', 'fixer', 'done', { endedAt: iso(1) })] })));
    assert.ok(!isAllClear(board({ jobs: [job(1, 'reviewer', 'queued')] })));
    assert.ok(!isAllClear(board({ runs: [run('f', 'fixer', 'failed', { endedAt: iso(1) })] })));
  });
});
