// The mission control wall's cards: one card per agent with the Chief
// of Staff as the inbox, the order of the wall (needs you, working, stopped, queued, then idle and compact), the live line,
// the files touched, step progress, the queue behind the work, what just finished (the settled tick), the elapsed clock,
// and arrow keys across the grid. Pure logic: no browser.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentDef, DispatchJob, NeedItem, Run, RunStep } from '../shared/types.ts';
import { buildBoard, type Board, type BoardInput } from '../web/src/mission/model.ts';
import { buildWall, doneEvents, elapsedText, filesFromSteps, firstSentence, liveLine, chipText, nextCard, splitWall, stopCaption } from '../web/src/mission/wall.ts';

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
const step = (seq: number, label: string, kind: RunStep['kind'] = 'tool'): RunStep => ({ seq, at: iso(10 - seq), kind, label });
const board = (over: Partial<BoardInput> = {}): Board => buildBoard({ agents: AGENTS, runs: [], jobs: [], needs: [], steps: {}, now: NOW, ...over });

describe('the wall', () => {
  test('the Chief of Staff is the inbox, never a card; every other agent has exactly one card', () => {
    const w = buildWall(board(), [], {});
    assert.equal(w.inbox?.lane.agentId, 'chief-of-staff');
    assert.deepEqual(w.cards.map((c) => c.agentId).sort(), ['fixer', 'researcher', 'reviewer', 'tester']);
    assert.equal(w.inbox?.line, 'Ready for the next request.');
  });

  test('order: needs you, then working, stopped and queued as large cards, then idle agents as compact cards in roster order', () => {
    const runs = [run('w', 'tester', 'working', { currentStep: 'Running npm test' }), run('q', 'fixer', 'working'), run('f', 'reviewer', 'failed', { endedAt: iso(1) })];
    const needs = [need('n1', { runId: 'q' })];
    const b = board({ runs, needs });
    const w = buildWall(b, runs, {});
    assert.deepEqual(
      w.cards.map((c) => [c.agentId, c.state, c.size]),
      [
        ['fixer', 'needs', 'large'],
        ['tester', 'working', 'large'],
        ['reviewer', 'stopped', 'large'],
        ['researcher', 'idle', 'compact'],
      ],
    );
  });

  test('a card shows the question for the owner first, then running work, and counts the other running work', () => {
    const runs = [run('a', 'fixer', 'working', { createdAt: iso(20) }), run('b', 'fixer', 'working', { createdAt: iso(10) })];
    const needs = [need('n', { runId: 'b' })];
    const w = buildWall(board({ runs, needs }), runs, {});
    const fixer = w.cards.find((c) => c.agentId === 'fixer')!;
    assert.equal(fixer.primary?.runId, 'b');
    assert.equal(fixer.more, 1);
    assert.equal(fixer.state, 'needs');
  });

  test('the queue behind the work keeps the dispatcher order, and a card with only queued work shows its front job', () => {
    const jobs = [job(3, 'reviewer', 'queued'), job(1, 'reviewer', 'queued'), job(2, 'reviewer', 'waiting')];
    const w = buildWall(board({ jobs }), [], {});
    const rev = w.cards.find((c) => c.agentId === 'reviewer')!;
    assert.equal(rev.state, 'queued');
    assert.equal(rev.primary?.jobId, 'job-1');
    assert.deepEqual(rev.queue.map((c) => c.jobId), ['job-2', 'job-3']);
    assert.equal(w.waiting, 3);
  });

  test('the live line, files and progress come from the run steps; elapsed counts from when the run started', () => {
    const r = run('w', 'tester', 'working', { startedAt: iso(3), currentStep: 'Old step' });
    const steps = { w: [step(1, 'Reading web/src/App.tsx'), step(2, 'Searching for "past date"'), step(3, 'Editing calculator.ts')] };
    const w = buildWall(board({ runs: [r], steps }), [r], steps);
    const t = w.cards.find((c) => c.agentId === 'tester')!;
    assert.equal(t.line, 'Editing calculator.ts');
    assert.deepEqual(t.files, ['App.tsx', 'calculator.ts']);
    assert.equal(t.stop, 'writing');
    assert.equal(t.litCount, 3);
    assert.equal(t.startedAt, NOW - 3 * 60_000);
    assert.equal(w.working, 1);
  });

  test('working, waiting and done-today counts agree with the lane model', () => {
    const runs = [run('w', 'tester', 'working'), run('d', 'fixer', 'done', { endedAt: iso(2) }), run('n', 'researcher', 'waiting')];
    const b = board({ runs, jobs: [job(1, 'reviewer', 'queued')], needs: [need('x', { runId: 'n' })] });
    const w = buildWall(b, runs, {});
    assert.equal(w.working, 1, 'work waiting for the owner is counted under needs, not working');
    assert.equal(w.needs, 1);
    assert.equal(w.waiting, 1);
    assert.equal(w.doneToday, b.doneToday);
  });
});

describe('lines, files and captions', () => {
  test('files: base names only, newest last, unique, at most three, and web addresses are not files', () => {
    const steps = [step(1, 'Reading server/index.ts'), step(2, 'Reading rba.gov.au'), step(3, 'Editing web\\src\\App.tsx'), step(4, 'Reading server/index.ts'), step(5, 'Writing notes.md'), step(6, 'Say hello.md', 'say')];
    assert.deepEqual(filesFromSteps(steps), ['App.tsx', 'index.ts', 'notes.md']);
    assert.deepEqual(filesFromSteps(steps, 2), ['index.ts', 'notes.md']);
    assert.deepEqual(filesFromSteps(undefined), []);
    assert.deepEqual(filesFromSteps([step(1, 'Running version 1.2.3')]), []);
  });

  test('the live line: a question or a wait shows its sentence; running work shows the newest step, else its current step', () => {
    const b = board({ runs: [run('w', 'tester', 'working', { currentStep: 'Running npm test' })] });
    const cap = b.capsules.find((c) => c.runId === 'w')!;
    assert.equal(liveLine(cap, { currentStep: 'Running npm test' }, undefined), 'Running npm test');
    assert.equal(liveLine(cap, { currentStep: 'Running npm test' }, [step(1, 'Reading a.ts'), step(2, 'You: go on', 'user')]), 'Reading a.ts');
    assert.equal(liveLine({ ...cap, state: 'needs', blurb: 'Fixer wants to edit app.ts' }, undefined, undefined), 'Fixer wants to edit app.ts');
    assert.equal(liveLine(undefined, undefined, undefined), '');
  });

  test('step caption and the result line', () => {
    assert.equal(stopCaption('testing'), 'Testing, stop 4 of 5');
    assert.equal(stopCaption(undefined), '');
    assert.equal(firstSentence('Done. Then more.'), 'Done.');
    assert.equal(firstSentence('x'.repeat(200)).length, 140);
  });

  test('elapsed reads mm:ss under an hour and h:mm:ss after', () => {
    assert.equal(elapsedText(NOW - 65_000, NOW), '01:05');
    assert.equal(elapsedText(NOW - 3_725_000, NOW), '1:02:05');
    assert.equal(elapsedText(undefined, NOW), '');
  });
});

describe('what just finished', () => {
  test('work that was on a card and is now in Today gets a settled tick; the first board and old work never do', () => {
    const before = board({ runs: [run('w', 'tester', 'working')] });
    const after = board({ runs: [run('w', 'tester', 'done', { endedAt: iso(0), summary: 'All 12 tests pass. Nothing else changed.' })] });
    const prev = new Map([...before.capsules, ...before.today].map((c) => [c.key, c]));
    const ev = doneEvents(prev, after, true);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].agentId, 'tester');
    assert.equal(ev[0].result, 'All 12 tests pass.');
    assert.deepEqual(doneEvents(prev, after, false), [], 'a baseline never celebrates');
    assert.deepEqual(doneEvents(undefined, after, true), []);
    const again = new Map([...after.capsules, ...after.today].map((c) => [c.key, c]));
    assert.deepEqual(doneEvents(again, after, true), [], 'already in Today: no second tick');
  });
});

describe('arrow keys across the grid', () => {
  const items = [
    { id: 'a', x: 100, y: 0 },
    { id: 'b', x: 300, y: 0 },
    { id: 'c', x: 500, y: 0 },
    { id: 'd', x: 120, y: 200 },
    { id: 'e', x: 320, y: 200 },
    { id: 'f', x: 80, y: 400 },
  ];
  test('left and right walk a row, then continue in reading order', () => {
    assert.equal(nextCard(items, 'a', 'right'), 'b');
    assert.equal(nextCard(items, 'c', 'right'), 'd');
    assert.equal(nextCard(items, 'd', 'left'), 'c');
    assert.equal(nextCard(items, 'a', 'left'), 'a');
  });
  test('up and down go to the nearest card in the next row', () => {
    assert.equal(nextCard(items, 'b', 'down'), 'e');
    assert.equal(nextCard(items, 'c', 'down'), 'e');
    assert.equal(nextCard(items, 'e', 'down'), 'f');
    assert.equal(nextCard(items, 'd', 'up'), 'a');
    assert.equal(nextCard(items, 'a', 'up'), 'a');
    assert.equal(nextCard(items, 'zzz', 'up'), 'a');
  });
});

describe('the idle wall', () => {
  test('nobody working: every agent is a chip in the one compact row and the wall is idle', () => {
    const w = buildWall(board(), [], {});
    const s = splitWall(w.cards);
    assert.equal(s.idle, true);
    assert.equal(s.large.length, 0);
    assert.deepEqual(s.compact.map((c) => c.agentId), ['researcher', 'reviewer', 'fixer', 'tester']);
  });

  test('finished work alone keeps the wall idle', () => {
    const runs = [run('d', 'tester', 'done', { endedAt: iso(5), summary: 'Done.' })];
    const s = splitWall(buildWall(board({ runs }), runs, {}).cards);
    assert.equal(s.idle, true);
  });

  test('running, queued or needs-you work makes the wall busy, and only those agents grow into full cards', () => {
    for (const input of [
      { runs: [run('w', 'tester', 'working')] },
      { jobs: [job(1, 'reviewer', 'queued')] },
      { runs: [run('q', 'fixer', 'working')], needs: [need('n', { runId: 'q' })] },
    ]) {
      const b = board(input);
      const s = splitWall(buildWall(b, input.runs ?? [], {}).cards);
      assert.equal(s.idle, false);
      assert.equal(s.large.length, 1);
      assert.equal(s.compact.length, 3);
      assert.ok(!s.compact.some((c) => s.large.includes(c)), 'no agent is both a card and a chip');
    }
  });

  test('a held card (a tick or a brief still showing) stays large until its moment is over, then the wall goes idle', () => {
    const w = buildWall(board(), [], {});
    const held = splitWall(w.cards, new Set(['tester']));
    assert.equal(held.idle, false);
    assert.deepEqual(held.large.map((c) => c.agentId), ['tester']);
    assert.equal(splitWall(w.cards, new Set()).idle, true);
  });
});

describe('a free agent chip', () => {
  test('the label says who, the status, and what it finished today; the done line only when something finished', () => {
    assert.deepEqual(chipText({ name: 'Tester', resting: 0 }), { sub: 'Idle', label: 'Open Tester. Idle.', done: undefined });
    assert.equal(chipText({ name: 'Fixer', resting: 1 }).sub, '1 session resting');
    assert.equal(chipText({ name: 'Fixer', resting: 3 }).sub, '3 sessions resting');
    const w = chipText({ name: 'Reviewer', resting: 0, last: { title: 'Check the upload fix', result: 'Looks right.', at: NOW } });
    assert.equal(w.done, 'Finished today: Check the upload fix');
    assert.equal(w.label, 'Open Reviewer. Idle. Finished today: Check the upload fix.');
  });

  test('every agent on an idle wall gets a chip with its own label, in wall order', () => {
    const w = buildWall(board(), [], {});
    const s = splitWall(w.cards);
    assert.equal(s.idle, true);
    assert.deepEqual(
      s.compact.map((c) => chipText(c).label),
      s.compact.map((c) => `Open ${c.name}. Idle.`),
    );
  });
});
