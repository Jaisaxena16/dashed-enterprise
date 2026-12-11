/// <reference lib="dom" />
// The request helpers in web/src/hooks.ts: a failed request drops its relay marks, and a triage records whether
// it ended with a new briefing (read by the animation trigger). fetch is replaced, so no server is needed.
import { test, beforeEach, afterEach } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { fx } from '../web/src/fx/bus.ts';
import { useDashed } from '../web/src/store.ts';
import type { AgentDef, Task } from '../shared/types.ts';

// hooks.ts pulls in the UI kit, which imports stylesheets; the tests only need those imports to resolve.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
// The specifier is a variable on purpose: the server type-check includes this file and must not follow hooks.ts into JSX.
const hooksPath = '../web/src/hooks.ts';
const hooks = (await import(hooksPath)) as {
  startRun: (req: unknown, opts?: { quiet?: boolean }) => Promise<unknown>;
  startTaskOnAgent: (taskId: string, agentId: string) => Promise<void>;
  startChain: (chainId: string, input: object) => Promise<unknown>;
  dropTaskOnAgent: (taskId: string, agentId: string) => void;
  useTriage: {
    getState: () => { running: boolean; lastOk: boolean; run: (full?: boolean) => Promise<{ headline?: string } | undefined> };
    setState: (s: { running: boolean; lastOk: boolean }) => void;
  };
};
const { startRun, startTaskOnAgent, startChain, dropTaskOnAgent, useTriage } = hooks;

const rect = { left: 1, top: 2, width: 30, height: 20 };
const realFetch = globalThis.fetch;
let respond: (url: string) => { status: number; body: unknown } = () => ({ status: 200, body: {} });

beforeEach(() => {
  fx._reset();
  respond = () => ({ status: 200, body: {} });
  globalThis.fetch = (async (input: unknown) => {
    const r = respond(String(input));
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  useDashed.setState({
    agents: [{ id: 'researcher', name: 'Researcher' } as unknown as AgentDef],
    tasks: [{ id: 't1', source: 'local', title: 'Task one', status: 'Not Started' } as unknown as Task],
    toasts: [],
  });
  useTriage.setState({ running: false, lastOk: true });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  fx._reset();
});

test('startRun: a failed request drops the relay marks made for it', async () => {
  respond = () => ({ status: 500, body: { error: 'boom' } });
  fx.markSource('agent:researcher', rect);
  fx.markSource('task:t1', rect);
  const run = await startRun({ agentId: 'researcher', prompt: 'x', taskId: 't1' });
  assert.equal(run, undefined);
  assert.equal(fx.takeSource('agent:researcher'), null);
  assert.equal(fx.takeSource('task:t1'), null);
});

test('startRun: a request that works leaves the marks for run.started to take', async () => {
  respond = () => ({ status: 200, body: { id: 'r1', agentId: 'researcher', title: 'T', status: 'starting' } });
  fx.markSource('agent:researcher', rect);
  await startRun({ agentId: 'researcher', prompt: 'x' }, { quiet: true });
  assert.deepEqual(fx.takeSource('agent:researcher'), rect);
});

test('startTaskOnAgent: a failed request, and a task that is gone, both drop the marks', async () => {
  respond = () => ({ status: 500, body: { error: 'boom' } });
  fx.markSource('agent:researcher', rect);
  fx.markSource('task:t1', rect);
  await startTaskOnAgent('t1', 'researcher');
  assert.equal(fx.takeSource('agent:researcher'), null);
  assert.equal(fx.takeSource('task:t1'), null);

  fx.markSource('agent:researcher', rect);
  fx.markSource('task:gone', rect);
  await startTaskOnAgent('gone', 'researcher');
  assert.equal(fx.takeSource('agent:researcher'), null);
  assert.equal(fx.takeSource('task:gone'), null);
});

test('dropTaskOnAgent clears the marks through the same path', async () => {
  respond = () => ({ status: 500, body: { error: 'boom' } });
  fx.markSource('agent:researcher', rect);
  dropTaskOnAgent('t1', 'researcher');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fx.takeSource('agent:researcher'), null);
});

test('startChain: a failed request drops the command bar mark', async () => {
  respond = () => ({ status: 500, body: { error: 'boom' } });
  fx.markSource('cmd', rect);
  const out = await startChain('c1', {});
  assert.equal(out, undefined);
  assert.equal(fx.takeSource('cmd'), null);
});

test('triage: lastOk is true only when a new briefing was applied', async () => {
  respond = () => ({ status: 200, body: { headline: 'Today', at: 'x', items: [] } });
  const brief = await useTriage.getState().run();
  assert.equal(brief?.headline, 'Today');
  assert.equal(useTriage.getState().running, false);
  assert.equal(useTriage.getState().lastOk, true);

  respond = () => ({ status: 500, body: { error: 'boom' } });
  const failed = await useTriage.getState().run();
  assert.equal(failed, undefined);
  assert.equal(useTriage.getState().running, false);
  assert.equal(useTriage.getState().lastOk, false, 'a failed triage is recorded as failed');

  respond = () => ({ status: 200, body: {} });
  await useTriage.getState().run();
  assert.equal(useTriage.getState().lastOk, false, 'an answer with no briefing is not a new briefing');

  respond = () => ({ status: 200, body: { headline: 'Again', at: 'y', items: [] } });
  await useTriage.getState().run();
  assert.equal(useTriage.getState().lastOk, true, 'the next good run clears the failure');
});
