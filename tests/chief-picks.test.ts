// "Start selected" and "Dismiss the rest" for the Chief of Staff's suggestions (web/src/panels/chiefPicks.ts).
// Run: npx tsx --test tests/chief-picks.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Brief, NeedItem, Run, Task } from '../shared/types.ts';
import { hideKey, isReady, needPicks, planDismiss, planStart, startSummary, topPicks, updatePicks } from '../web/src/panels/chiefPicks.ts';
import { fx } from './helpers/paths.ts';

const AT = '2026-11-20T08:00:00.000Z';

function task(id: string, extra: Partial<Task> = {}): Task {
  return { id, source: 'notion', title: `Task ${id}`, status: 'In Progress', ...extra };
}

function dispatch(id: string, taskId: string, agentId: string, extra: Partial<NeedItem> = {}): NeedItem {
  return {
    id,
    kind: 'dispatch',
    status: 'pending',
    createdAt: AT,
    title: `Chief of Staff suggests ${agentId}`,
    risk: 'low',
    reason: 'It has stalled for a week.',
    agentId: 'chief-of-staff',
    taskId,
    proposal: { agentId, prompt: `Proposal prompt for ${taskId}`, title: `Task ${taskId}`, taskId },
    ...extra,
  };
}

function run(id: string, taskId: string, agentId: string, status: Run['status'] = 'working'): Run {
  return {
    id,
    agentId,
    title: 't',
    prompt: 'p',
    origin: 'chief',
    status,
    taskId,
    folder: fx('x'),
    outputDir: fx('o'),
    createdAt: AT,
    pick: { skills: [], mcpServers: [], method: 'keyword' } as unknown as Run['pick'],
    skillsUsed: [],
    stepCount: 0,
    files: [],
  };
}

const tasks = [task('a', { folder: fx('projects', 'a') }), task('b'), task('c'), task('d', { status: 'Completed' })];
const brief: Brief = {
  at: AT,
  headline: 'h',
  top: [
    { taskId: 'a', why: 'Due Friday.', agentId: 'researcher', prompt: 'Research a' },
    { taskId: 'b', why: 'Blocked.', agentId: 'fixer' },
    { taskId: 'c', why: 'No agent fits.' },
  ],
  waiting: [],
  stale: [],
};
const agents = new Set(['researcher', 'fixer', 'reviewer', 'approvals']);

test('the top three join their task, a pending dispatch Need and any live run', () => {
  const needs = [dispatch('n-b', 'b', 'fixer'), dispatch('n-x', 'x', 'reviewer', { status: 'dismissed' })];
  const picks = topPicks(brief, tasks, needs, [run('r1', 'c', 'reviewer')]);
  assert.deepEqual(
    picks.map((p) => [p.key, p.agentId, p.needId, p.liveAgentId]),
    [
      ['task:a', 'researcher', undefined, undefined],
      ['task:b', 'fixer', 'n-b', undefined],
      ['task:c', undefined, undefined, 'reviewer'],
    ],
  );
  assert.equal(picks[0].prompt, 'Research a');
  assert.equal(picks[1].prompt, 'Proposal prompt for b', 'the Need prompt is what the Need would start');
  assert.equal(picks[0].folder, fx('projects', 'a'));
});

test('start: the proposed agent decides the Need; no Need starts with origin chief; nothing is started twice', () => {
  const picks = topPicks(brief, tasks, [dispatch('n-b', 'b', 'fixer')], []);
  const plan = planStart(picks, new Set(['task:a', 'task:b']), {}, agents);
  assert.deepEqual(plan.skipped, []);
  assert.equal(plan.actions.length, 2);
  const [a, b] = plan.actions;
  assert.equal(a.kind, 'start');
  if (a.kind === 'start') {
    assert.deepEqual(a.req, { agentId: 'researcher', prompt: 'Research a', title: 'Task a', origin: 'chief', keepWorking: false, untrustedInput: true, taskId: 'a', folder: fx('projects', 'a') });
    assert.equal(a.replacesNeedId, undefined);
  }
  assert.deepEqual(b, { kind: 'decide', key: 'task:b', needId: 'n-b', agentId: 'fixer', taskId: 'b' });
});

test('start: a different agent picked for a Need row starts that agent and replaces the Need', () => {
  const picks = topPicks(brief, tasks, [dispatch('n-b', 'b', 'fixer')], []);
  const plan = planStart(picks, new Set(['task:b']), { 'task:b': 'reviewer' }, agents);
  assert.equal(plan.actions.length, 1);
  const act = plan.actions[0];
  assert.equal(act.kind, 'start');
  if (act.kind === 'start') {
    assert.equal(act.req.agentId, 'reviewer');
    assert.equal(act.req.origin, 'chief');
    assert.equal(act.req.keepWorking, false);
    assert.equal(act.replacesNeedId, 'n-b');
  }
});

test('start: rows with no agent, an unknown agent or a live run are skipped and said so', () => {
  const picks = topPicks(brief, tasks, [], [run('r1', 'b', 'fixer')]);
  const plan = planStart(picks, new Set(['task:a', 'task:b', 'task:c']), { 'task:a': 'gone-agent' }, agents);
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(
    plan.skipped.map((s) => [s.key, s.reason]),
    [
      ['task:a', 'unknown_agent'],
      ['task:b', 'working'],
      ['task:c', 'no_agent'],
    ],
  );
  assert.equal(isReady(picks[0], {}, agents), true);
  assert.equal(isReady(picks[1], {}, agents), false);
  assert.equal(isReady(picks[2], { 'task:c': 'reviewer' }, agents), true);
  assert.match(startSummary(0, 0, plan.skipped), /Choose an agent for Task a, Task c first\. 1 task is already being worked on\./);
});

test('start: unticked rows never start, and the same row ticked from two lists starts once', () => {
  const top = topPicks(brief, tasks, [dispatch('n-a', 'a', 'researcher')], []);
  const fromNeeds = needPicks([dispatch('n-a', 'a', 'researcher')], tasks, []);
  const plan = planStart([...top, ...fromNeeds], new Set(['task:a']), {}, agents);
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].kind, 'decide');
  assert.equal(planStart(top, new Set(), {}, agents).actions.length, 0);
});

test('dismiss the rest: unticked Need rows are dismissed, every unticked row is hidden, ticked and live rows stay', () => {
  const picks = topPicks(brief, tasks, [dispatch('n-b', 'b', 'fixer')], [run('r1', 'c', 'reviewer')]);
  const res = planDismiss(picks, new Set(['task:a']));
  assert.deepEqual(res.needIds, ['n-b']);
  assert.deepEqual(res.hide, [hideKey(picks[1])]);
  assert.equal(hideKey(picks[1]), 'task:b@n-b');
});

test('task updates with a suggested agent become rows; finished tasks do not', () => {
  const withUpdates = [
    task('a', { update: { at: AT, state: 'stale', whereItIs: 'w', nextStep: 'Check the webhook.', waitingOn: 'nobody', suggestedAgent: 'operator', suggestedPrompt: 'Look at it' } }),
    task('d', { status: 'Completed', update: { at: AT, state: 'done_check', whereItIs: 'w', nextStep: 'n', waitingOn: 'nobody', suggestedAgent: 'tester' } }),
    task('e', { update: { at: AT, state: 'on_track', whereItIs: 'w', nextStep: 'n', waitingOn: 'nobody' } }),
  ];
  const picks = updatePicks(withUpdates, [], []);
  assert.deepEqual(
    picks.map((p) => [p.key, p.agentId, p.prompt, p.why, p.source]),
    [['task:a', 'operator', 'Look at it', 'Check the webhook.', 'update']],
  );
});

test('needs with no task still make a row of their own', () => {
  const n = dispatch('n-1', 'z', 'researcher');
  n.proposal = { agentId: 'researcher', prompt: 'p', title: 'Loose suggestion' };
  n.taskId = undefined;
  const picks = needPicks([n], tasks, []);
  assert.equal(picks[0].key, 'need:n-1');
  assert.equal(picks[0].title, 'Loose suggestion');
  const plan = planStart(picks, new Set(['need:n-1']), {}, agents);
  assert.deepEqual(plan.actions, [{ kind: 'decide', key: 'need:n-1', needId: 'n-1', agentId: 'researcher' }]);
});
