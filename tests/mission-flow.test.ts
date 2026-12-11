// The flow strip and the Chief of Staff's narration: which stage each
// piece of work is in and the real counts, today's goal (saved, else yesterday's count, else 10), and the sentences built
// from what changed between two boards, in full sentences with no em dashes. Pure logic: no browser.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentDef, DispatchJob, NeedItem, Run, RunStep } from '../shared/types.ts';
import { buildBoard, type Board, type BoardInput, type Capsule } from '../web/src/mission/model.ts';
import { DEFAULT_GOAL, clean, doneYesterday, flowFor, goalFor, narrate, stageOf, stepSentence, summaryLine } from '../web/src/mission/flow.ts';

const NOW = Date.parse('2026-11-23T03:00:00.000Z');
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
const agent = (id: string, name: string): AgentDef => ({ id, name, color: '#2B94BB', icon: 'bot' }) as AgentDef;
const AGENTS = [agent('chief-of-staff', 'Chief of Staff'), agent('ops', 'Operator'), agent('robust', 'Robustness'), agent('tester', 'Tester')];
const run = (id: string, agentId: string, status: Run['status'], over: Partial<Run> = {}): Run =>
  ({ id, agentId, title: `Work ${id}`, prompt: 'Do it.', origin: 'chief', status, createdAt: iso(30), pick: {}, skillsUsed: [], stepCount: 0, files: [], ...over }) as Run;
const job = (seq: number, agentId: string, state: DispatchJob['state'], over: Partial<DispatchJob> = {}): DispatchJob =>
  ({ id: `job-${seq}`, key: `k${seq}`, batchId: 'b', seq, agentId, title: `Job ${seq}`, prompt: 'P', after: [], afterKeys: [], state, ownerAsked: true, createdAt: iso(40), ...over }) as DispatchJob;
const need = (id: string, over: Partial<NeedItem> = {}): NeedItem =>
  ({ id, kind: 'tool', status: 'pending', createdAt: iso(5), title: 'Tester wants to run a script', risk: 'low', reason: 'r', ...over }) as NeedItem;
const board = (over: Partial<BoardInput> = {}): Board => buildBoard({ agents: AGENTS, runs: [], jobs: [], needs: [], steps: {}, now: NOW, ...over });
const mapOf = (b: Board) => new Map<string, Capsule>([...b.capsules, ...b.today].map((c) => [c.key, c]));
const say = (prev: Board, next: Board, jobs: DispatchJob[] = [], steps: Record<string, RunStep[]> = {}) =>
  narrate({ prev: mapOf(prev), board: next, jobs, agents: AGENTS, steps, live: true, max: 10 }).map((l) => l.text);

describe('flow stages', () => {
  test('each state maps to one stage; the Chief’s own queue counts as waiting; a failure is not in the flow', () => {
    assert.equal(stageOf({ state: 'queued', zone: 'queue' }, false), 'assigned');
    assert.equal(stageOf({ state: 'queued', zone: 'queue' }, true), 'waiting');
    assert.equal(stageOf({ state: 'waiting', zone: 'queue' }, false), 'waiting');
    assert.equal(stageOf({ state: 'running', zone: 'track' }, false), 'working');
    assert.equal(stageOf({ state: 'needs', zone: 'track' }, false), 'needs');
    assert.equal(stageOf({ state: 'hold', zone: 'queue' }, false), 'needs');
    assert.equal(stageOf({ state: 'done', zone: 'today' }, false), 'done');
    assert.equal(stageOf({ state: 'failed', zone: 'track' }, false), undefined);
  });

  test('counts are real: one token per piece of work still moving, and Done is everything finished today', () => {
    const b = board({
      runs: [run('w', 'ops', 'working'), run('d1', 'tester', 'done', { endedAt: iso(3) }), run('d2', 'tester', 'done', { endedAt: iso(9) }), run('n', 'robust', 'waiting')],
      jobs: [job(1, 'tester', 'queued'), job(2, 'tester', 'waiting', { after: ['job-1'] })],
      needs: [need('x', { runId: 'n' })],
    });
    const f = flowFor(b, 'chief-of-staff');
    assert.deepEqual(f.counts, { waiting: 1, assigned: 1, working: 1, needs: 1, done: 2 });
    assert.equal(f.tokens.length, 4, 'finished work has dropped into the ring, so it is not a token');
    assert.deepEqual(new Set(f.tokens.map((t) => t.stage)), new Set(['waiting', 'assigned', 'working', 'needs']));
  });
});

describe("today's goal", () => {
  test('saved goal first, then yesterday’s finished count, then 10', () => {
    const y = new Date(NOW);
    y.setDate(y.getDate() - 1);
    const runs = [run('a', 'ops', 'done', { endedAt: y.toISOString() }), run('b', 'ops', 'done', { endedAt: y.toISOString() }), run('c', 'ops', 'done', { endedAt: iso(1) })];
    assert.equal(doneYesterday(runs, NOW), 2);
    assert.deepEqual(goalFor(7, runs, NOW), { goal: 7, source: 'saved' });
    assert.deepEqual(goalFor(undefined, runs, NOW), { goal: 2, source: 'yesterday' });
    assert.deepEqual(goalFor(undefined, [], NOW), { goal: DEFAULT_GOAL, source: 'default' });
    assert.deepEqual(goalFor(0, [], NOW), { goal: 10, source: 'default' }, 'a zero or empty goal is ignored');
  });
});

describe('narration', () => {
  test('a dispatched job names who takes it next in the chain', () => {
    const jobs = [job(1, 'ops', 'queued', { title: 'Booking fix' }), job(2, 'robust', 'waiting', { title: 'Check the booking fix', after: ['job-1'] })];
    const lines = say(board(), board({ jobs }), jobs);
    assert.ok(lines.includes('Handing Booking fix to Operator. Robustness takes it next.'), lines.join(' | '));
  });

  test('start, step, needs you, answer, handoff, done and stop each get one plain sentence', () => {
    const r = (status: Run['status'], over: Partial<Run> = {}) => run('w', 'ops', status, { title: 'Booking fix', ...over });
    assert.deepEqual(say(board(), board({ runs: [r('working')] })), ['Operator started Booking fix.']);
    const reading = board({ runs: [r('working', { currentStep: 'Reading the workflow' })] });
    const editing = board({ runs: [r('working', { currentStep: 'Editing Parse Date' })] });
    assert.deepEqual(say(reading, editing), ['Operator is editing Parse Date.']);
    const asking = board({ runs: [r('waiting')], needs: [need('q', { runId: 'w' })] });
    assert.deepEqual(say(editing, asking), ['Operator is waiting for you on Booking fix.']);
    assert.deepEqual(say(asking, editing), ['Operator has your answer and is back on Booking fix.']);
    assert.deepEqual(say(editing, board({ runs: [r('done', { endedAt: iso(0) })] })), ['Operator finished Booking fix.']);
    assert.deepEqual(say(editing, board({ runs: [r('failed', { endedAt: iso(0) })] })), ['Operator stopped on Booking fix. Open it to see why.']);
    const jobs = [job(1, 'ops', 'done', { runId: 'r1' }), job(2, 'robust', 'waiting', { title: 'Check it', after: ['job-1'] })];
    const started = [job(1, 'ops', 'done', { runId: 'r1' }), job(2, 'robust', 'running', { title: 'Check it', after: ['job-1'], runId: 'r2' })];
    const before = board({ jobs });
    const after = board({ jobs: started, runs: [run('r2', 'robust', 'working', { title: 'Check it' })] });
    assert.deepEqual(say(before, after, started), ['Handing Check it from Operator to Robustness.']);
  });

  test('a moved job, and nothing on the first board or a reconnect', () => {
    const a = board({ jobs: [job(1, 'tester', 'queued', { title: 'Upload link' })] });
    const b = board({ jobs: [job(1, 'robust', 'queued', { title: 'Upload link' })] });
    assert.deepEqual(say(a, b), ['Upload link moved from Tester to Robustness.']);
    assert.deepEqual(narrate({ prev: undefined, board: b, jobs: [], agents: AGENTS, steps: {}, live: true }), []);
    assert.deepEqual(narrate({ prev: mapOf(a), board: b, jobs: [], agents: AGENTS, steps: {}, live: false }), []);
  });

  test('no em or en dashes reach a sentence, and a busy moment is capped', () => {
    assert.equal(clean('Booking fix — retry when busy.'), 'Booking fix, retry when busy');
    const runs = Array.from({ length: 6 }, (_, i) => run(`r${i}`, 'ops', 'working', { title: `Fix ${i} – now` }));
    const lines = narrate({ prev: mapOf(board()), board: board({ runs }), jobs: [], agents: AGENTS, steps: {}, live: true });
    assert.equal(lines.length, 3);
    for (const l of lines) assert.ok(!/[—–]/.test(l.text), l.text);
  });

  test('step sentences use the -ing label, else the stop', () => {
    assert.equal(stepSentence('Tester', 'Running npm test', 'testing'), 'Tester is running npm test.');
    assert.equal(stepSentence('Tester', 'Notion: query', 'reading'), 'Tester moved on to reading.');
    assert.equal(stepSentence('Tester', undefined, undefined), undefined);
  });

  test('the quiet line and the summary use real counts in full sentences', () => {
    assert.equal(summaryLine({ working: 0, needs: 0, waiting: 0 }), 'All quiet. Work will show here when agents start.');
    assert.equal(summaryLine({ working: 1, needs: 0, waiting: 0 }), 'Right now 1 piece of work is running.');
    assert.equal(summaryLine({ working: 2, needs: 1, waiting: 5 }), 'Right now 2 pieces of work are running, 1 is waiting for you and 5 are queued.');
  });
});
