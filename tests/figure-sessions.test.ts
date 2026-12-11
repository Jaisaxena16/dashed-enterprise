/// <reference lib="dom" />
// figureFor with several open sessions per agent (shared/figure.ts), and the session helpers in web/src/hooks.ts.
import { test, beforeEach, afterEach } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { DONE_HOLD_MS, figureFor } from '../shared/figure.ts';
import type { AgentDef, NeedItem, Run } from '../shared/types.ts';

const NOW = Date.parse('2026-11-17T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const agent = { id: 'researcher', name: 'Researcher' } as unknown as AgentDef;

const run = (id: string, over: Partial<Run> = {}): Run =>
  ({
    id,
    agentId: 'researcher',
    title: `Run ${id}`,
    prompt: '',
    origin: 'manual',
    status: 'working',
    folder: '',
    outputDir: '',
    createdAt: iso(NOW - 600_000),
    skillsUsed: [],
    stepCount: 0,
    files: [],
    keepWorking: true,
    ...over,
  }) as unknown as Run;

const need = (id: string, runId: string, over: Partial<NeedItem> = {}): NeedItem =>
  ({ id, kind: 'tool', status: 'pending', createdAt: iso(NOW), title: 'Wants to run a command', risk: 'low', reason: 'x', agentId: 'researcher', runId, ...over }) as NeedItem;

test('three Researcher sessions (working, waiting with a need, idle): needs_you, loudest first', () => {
  const runs = [
    run('idle', { status: 'idle', createdAt: iso(NOW - 300_000), waitingForOwner: 'Which folder should I use?' }),
    run('working', { currentStep: 'Reading the tracker', createdAt: iso(NOW - 500_000) }),
    run('asking', { currentStep: 'Waiting on approval', createdAt: iso(NOW - 400_000) }),
  ];
  const fig = figureFor(agent, runs, [need('n1', 'asking')], NOW);
  assert.equal(fig.state, 'needs_you');
  assert.equal(fig.runId, 'asking');
  assert.deepEqual(
    fig.sessions.map((s) => [s.runId, s.state]),
    [
      ['asking', 'needs_you'],
      ['working', 'working'],
      ['idle', 'resting'],
    ],
  );
  assert.equal(fig.sessions[1].label, 'Reading the tracker');
  assert.equal(fig.sessions[2].label, 'Which folder should I use?', 'the agent question wins over the step');
  assert.ok(fig.sessions.every((s) => s.keepWorking));
});

test('a reply need marks its session needs_you', () => {
  const fig = figureFor(agent, [run('a', { status: 'idle' })], [need('n1', 'a', { kind: 'reply' })], NOW);
  assert.equal(fig.state, 'needs_you');
  assert.equal(fig.sessions[0].state, 'needs_you');
});

test('two sessions of equal loudness keep their start order', () => {
  const runs = [run('new', { createdAt: iso(NOW - 10_000) }), run('old', { createdAt: iso(NOW - 90_000) })];
  const fig = figureFor(agent, runs, [], NOW);
  assert.equal(fig.state, 'working');
  assert.deepEqual(fig.sessions.map((s) => s.runId), ['old', 'new']);
});

test('queued sits between working and resting', () => {
  const runs = [run('rest', { status: 'idle' }), run('q', { status: 'queued', keepWorking: false }), run('w')];
  const fig = figureFor(agent, runs, [], NOW);
  assert.deepEqual(fig.sessions.map((s) => s.state), ['working', 'queued', 'resting']);
  assert.equal(fig.sessions[1].keepWorking, false);
});

test('parked shows parked, and a parked or idle session alone leaves the figure calm', () => {
  const parked = figureFor(agent, [run('p', { status: 'parked', parkedUntil: iso(NOW + 3_600_000), parkReason: 'usage_limit' })], [], NOW);
  assert.deepEqual(parked.sessions.map((s) => s.state), ['parked']);
  assert.equal(parked.state, 'idle');
  const both = figureFor(agent, [run('p', { status: 'parked' }), run('i', { status: 'idle' })], [], NOW);
  assert.deepEqual(both.sessions.map((s) => s.state), ['resting', 'parked']);
  assert.equal(both.state, 'idle');
});

test('closed runs are not sessions', () => {
  const runs = [run('d', { status: 'done', endedAt: iso(NOW - 3_600_000) }), run('f', { status: 'failed' }), run('s', { status: 'stopped' }), run('i', { status: 'interrupted' })];
  const fig = figureFor(agent, runs, [], NOW);
  assert.deepEqual(fig.sessions, []);
  assert.equal(fig.state, 'idle');
});

test('the done hold still shows beside an idle session', () => {
  const runs = [run('i', { status: 'idle' }), run('d', { status: 'done', keepWorking: false, endedAt: iso(NOW - 1_000) })];
  const fig = figureFor(agent, runs, [], NOW);
  assert.equal(fig.state, 'done');
  assert.equal(fig.sessions.length, 1);
  assert.equal(figureFor(agent, runs, [], NOW + DONE_HOLD_MS + 1).state, 'idle', 'the hold runs out');
});

test('another agent runs and needs are ignored', () => {
  const other = run('o', { agentId: 'fixer' });
  const fig = figureFor(agent, [other], [need('n', 'o', { agentId: 'fixer' })], NOW);
  assert.equal(fig.state, 'idle');
  assert.deepEqual(fig.sessions, []);
});

// ---------------------------------------------------------------- web/src/hooks.ts session helpers

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
// The specifier is a variable on purpose: the server type-check includes this file and must not follow hooks.ts into JSX.
const hooksPath = '../web/src/hooks.ts';
const hooks = (await import(hooksPath)) as {
  runStatusLabel: (run: Partial<Run>, now?: number) => string;
  runStatusTone: (run: Partial<Run>) => string;
  isLive: (run: Partial<Run>) => boolean;
  isBusy: (run: Partial<Run>) => boolean;
  startRun: (req: unknown, opts?: { quiet?: boolean }) => Promise<unknown>;
  sendMessage: (runId: string, text: string) => Promise<boolean>;
  pauseRun: (run: { id: string; title: string }) => Promise<boolean>;
  stopRun: (run: { id: string; title: string; keepWorking?: boolean }) => Promise<boolean>;
  mergeAllSteps: (a: { seq: number }[], b: { seq: number }[]) => { seq: number }[];
  sessionStartedText: (runId: string, fallback: string, waitMs?: number) => Promise<string>;
};
const { useDashed } = await import('../web/src/store.ts');

test('status words: idle with a question, idle, parked with a time, parked with none', () => {
  assert.equal(hooks.runStatusLabel({ status: 'idle', waitingForOwner: 'Which one?' }), 'Waiting for you');
  assert.equal(hooks.runStatusLabel({ status: 'idle' }), 'Open, waiting for you');
  const t = Date.now();
  assert.match(hooks.runStatusLabel({ status: 'parked', parkedUntil: iso(t + 3_600_000) }, t), /^Resumes at /);
  assert.equal(hooks.runStatusLabel({ status: 'parked' }), 'Resuming');
  assert.equal(hooks.runStatusLabel({ status: 'parked', parkedUntil: iso(t - 5_000) }, t), 'Resuming', 'a time in the past is not a promise');
  assert.equal(hooks.runStatusLabel({ status: 'working' }), 'Working');
  assert.equal(hooks.runStatusTone({ status: 'idle', waitingForOwner: 'Which one?' }), 'amber');
  assert.equal(hooks.runStatusTone({ status: 'idle' }), 'neutral');
});

test('idle and parked are live (open) but not busy', () => {
  for (const status of ['idle', 'parked']) {
    assert.equal(hooks.isLive({ status } as Partial<Run>), true);
    assert.equal(hooks.isBusy({ status } as Partial<Run>), false);
  }
  assert.equal(hooks.isBusy({ status: 'working' } as Partial<Run>), true);
  assert.equal(hooks.isLive({ status: 'done' } as Partial<Run>), false);
});

test('mergeAllSteps keeps every step, in order, with no cap', () => {
  const a = Array.from({ length: 500 }, (_, i) => ({ seq: i }));
  const b = [{ seq: 499 }, { seq: 500 }];
  const out = hooks.mergeAllSteps(a, b);
  assert.equal(out.length, 501);
  assert.equal(out[0].seq, 0);
  assert.equal(out.at(-1)?.seq, 500);
});

const realFetch = globalThis.fetch;
const calls: { url: string; method: string; body: unknown }[] = [];
let respond: (url: string) => { status: number; body: unknown } = () => ({ status: 200, body: {} });
beforeEach(() => {
  calls.length = 0;
  respond = () => ({ status: 200, body: {} });
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const r = respond(String(input));
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  useDashed.setState({ agents: [agent], runs: [], toasts: [] });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('sendMessage posts the text to the message route; pauseRun and stopRun use their own routes', async () => {
  assert.equal(await hooks.sendMessage('r 1', '  carry on  '), true);
  assert.deepEqual(calls[0], { url: '/api/runs/r%201/message', method: 'POST', body: { text: 'carry on' } });
  assert.equal(await hooks.sendMessage('r1', '   '), false, 'an empty message is not sent');
  assert.equal(calls.length, 1);
  assert.equal(await hooks.pauseRun({ id: 'r1', title: 'T' }), true);
  assert.equal(calls[1].url, '/api/runs/r1/pause');
  assert.equal(await hooks.stopRun({ id: 'r1', title: 'T', keepWorking: true }), true);
  assert.equal(calls[2].url, '/api/runs/r1/stop');
  assert.match(useDashed.getState().toasts.at(-1)?.text ?? '', /^Ending the session T/);
});

test('a failed message toasts and returns false', async () => {
  respond = () => ({ status: 500, body: { error: 'boom' } });
  assert.equal(await hooks.sendMessage('r1', 'hello'), false);
  assert.match(useDashed.getState().toasts.at(-1)?.text ?? '', /^The message was not sent/);
});

test('startRun toasts "Queued. It starts when a slot is free." for a queued run, and passes keepWorking and goal through', async () => {
  respond = () => ({ status: 200, body: { id: 'r1', agentId: 'researcher', title: 'T', status: 'queued' } });
  await hooks.startRun({ agentId: 'researcher', prompt: 'x', keepWorking: true, goal: 'g' });
  assert.deepEqual(calls[0].body, { agentId: 'researcher', prompt: 'x', keepWorking: true, goal: 'g' });
  assert.equal(useDashed.getState().toasts.at(-1)?.text, 'Queued. It starts when a slot is free.');
  respond = () => ({ status: 200, body: { id: 'r2', agentId: 'researcher', title: 'T', status: 'starting' } });
  await hooks.startRun({ agentId: 'researcher', prompt: 'x' });
  assert.match(useDashed.getState().toasts.at(-1)?.text ?? '', /has started/);
});

test('sessionStartedText: started, queued, late arrival, and the fallback when the run never shows', async () => {
  const named = { id: 'researcher', name: 'Researcher' } as unknown as AgentDef;
  useDashed.setState({ agents: [named], runs: [run('a', { status: 'working' }), run('q', { status: 'queued' })] });
  assert.equal(await hooks.sessionStartedText('a', 'x'), 'Started a session with Researcher');
  assert.equal(await hooks.sessionStartedText('q', 'x'), 'Queued. Researcher starts when a slot is free.');
  const late = hooks.sessionStartedText('late', 'x', 500);
  useDashed.setState({ runs: [run('late', { status: 'starting' })] });
  assert.equal(await late, 'Started a session with Researcher');
  assert.equal(await hooks.sessionStartedText('never', 'The server said this', 30), 'The server said this');
});
