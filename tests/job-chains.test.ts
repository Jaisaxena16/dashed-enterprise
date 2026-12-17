// Chains from Home: creating a chain and saving a draft,
// the steps running in order through the dispatch queue, the previous step's result handed on as data, waiting for
// The owner's OK between steps, pause, cancel, appending a step, and a failed step stopping the chain. The runner and
// registry are stubs: no models, no processes.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerEvent } from '../shared/api.ts';
import type { AgentDef, Decision, JobChain, NeedItem, Run, RunStatus } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import type { Dispatcher, Registry, Runner, StartRunInput } from '../server/contracts.ts';
import { Bus } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import { CHAIN_STORE, MAX_CHAIN_STEPS, createDispatcher } from '../server/dispatch.ts';
import { fx } from './helpers/paths.ts';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function agent(id: string, name: string, over: Partial<AgentDef> = {}): AgentDef {
  return {
    id,
    name,
    role: '',
    instructions: '',
    color: '#2B94BB',
    icon: 'bot',
    model: 'default',
    level: 'read',
    allowWeb: false,
    allowShell: false,
    coreSkills: [],
    skillMode: 'auto',
    mcpServers: [],
    dashedTools: [],
    useWorktree: false,
    maxTurns: 30,
    autoStart: false,
    source: 'builtin',
    runtime: 'claude-agent-sdk',
    builtin: true,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...over,
  };
}

const AGENTS = [agent('chief-of-staff', 'Chief of Staff'), agent('researcher', 'Researcher'), agent('fixer', 'Fixer', { level: 'change', useWorktree: true }), agent('tester', 'Tester'), agent('reviewer', 'Reviewer')];

const tick = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/** `startGate`: runner.start keeps the run queued until it opens, as the real one does while the router picks. */
function harness(dir?: string, startGate?: Promise<void>) {
  const where = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-chains-'));
  if (!dir) dirs.push(where);
  const store = new JsonStore(where);
  const bus = new Bus();
  const events: ServerEvent[] = [];
  bus.on((e) => events.push(e));
  const runs = new Map<string, Run>();
  const started: StartRunInput[] = [];
  const stopped: string[] = [];
  const needs: NeedItem[] = [];
  const finished: ((r: Run) => void)[] = [];
  const decided: ((n: NeedItem, d: Decision) => void | Promise<void>)[] = [];
  let n = 0;
  const decide = async (needId: string, decision: Decision) => {
    const need = needs.find((x) => x.id === needId)!;
    need.status = decision === 'dismiss' ? 'dismissed' : 'allowed';
    for (const fn of decided) await fn({ ...need }, decision);
    return need;
  };
  const finish = (runId: string, status: RunStatus, summary?: string) => {
    const r = runs.get(runId)!;
    r.status = status;
    if (summary) r.summary = summary;
    if (status !== 'done') r.error = 'It broke.';
    for (const fn of finished) fn({ ...r });
  };
  const runner = {
    list: () => [...runs.values()].map((r) => ({ ...r })),
    get: (id: string) => (runs.has(id) ? { ...runs.get(id)! } : undefined),
    async start(input: StartRunInput): Promise<Run> {
      started.push(input);
      const run: Run = {
        id: `run-${++n}`,
        agentId: input.agentId,
        title: input.title ?? '',
        prompt: input.prompt,
        origin: input.origin,
        status: startGate ? 'queued' : 'working',
        folder: fx('work'),
        outputDir: fx('out'),
        createdAt: new Date().toISOString(),
        pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' },
        skillsUsed: [],
        stepCount: 0,
        files: [],
      };
      runs.set(run.id, run);
      if (startGate) {
        await startGate;
        run.status = 'working';
      }
      return { ...run };
    },
    async stop(runId: string) {
      stopped.push(runId);
      finish(runId, 'stopped');
    },
    needs: () => needs.map((x) => ({ ...x })),
    decide,
    onFinished: (fn: (r: Run) => void) => void finished.push(fn),
    onNeedDecided: (fn: (n: NeedItem, d: Decision) => void | Promise<void>) => void decided.push(fn),
    raiseNeed(fields: Omit<NeedItem, 'id' | 'createdAt' | 'status'>): NeedItem {
      const need: NeedItem = { ...fields, id: `need-${needs.length + 1}`, createdAt: new Date().toISOString(), status: 'pending' };
      needs.push(need);
      return need;
    },
    claudeStatus: () => ({ state: 'ok' as const }),
  } as unknown as Runner;
  const registry = { get: (id: string) => AGENTS.find((a) => a.id === id), list: () => AGENTS } as unknown as Registry;
  const d: Dispatcher = createDispatcher({ store, bus, log: { info() {}, warn() {}, error() {} }, settings: () => ({ ...DEFAULT_SETTINGS, concurrency: 6, perAgentSessions: 3 }), runner, registry }, { pumpEveryMs: 0 });
  const chain = (id: string): JobChain => {
    const c = d.chains().find((x) => x.id === id);
    assert.ok(c, `chain ${id}`);
    return c;
  };
  const stepJob = (c: JobChain, i: number) => {
    const j = d.list().find((x) => x.id === chain(c.id).jobIds[i]);
    assert.ok(j, `step ${i + 1}`);
    return j;
  };
  return { d, store, dir: where, events, runs, started, stopped, needs, finish, decide, chain, stepJob };
}

const THREE = [
  { agentId: 'researcher', prompt: 'Find the three cheapest SMS providers.', title: 'Research SMS providers' },
  { agentId: 'reviewer', prompt: 'Check the research for gaps.', title: 'Review the research' },
  { agentId: 'tester', prompt: 'Write a one-page decision note.', title: 'Decision note' },
];

function created(h: ReturnType<typeof harness>, input: Parameters<Dispatcher['createChain']>[0]): JobChain {
  const r = h.d.createChain(input);
  assert.ok(r.ok, r.ok ? '' : r.why);
  return r.chain;
}

describe('chains from Home: creating', () => {
  test('a chain becomes one job per step, each after the one before, and only the first starts', async () => {
    const h = harness();
    const c = created(h, { name: 'SMS decision', steps: THREE });
    await tick();
    assert.equal(c.steps.length, 3);
    assert.equal(h.chain(c.id).status, 'running');
    assert.equal(h.chain(c.id).current, 0);
    assert.equal(h.started.length, 1);
    assert.equal(h.started[0].agentId, 'researcher');
    assert.equal(h.started[0].origin, 'chain');
    assert.equal(h.started[0].keepWorking, false);
    assert.match(h.started[0].title ?? '', /^SMS decision 1\/3: Research SMS providers/);
    const s1 = h.stepJob(c, 1);
    const s2 = h.stepJob(c, 2);
    assert.deepEqual(s1.after, [h.stepJob(c, 0).id]);
    assert.deepEqual(s2.after, [s1.id]);
    assert.equal(s1.state, 'waiting');
    assert.equal(s2.state, 'waiting');
    assert.ok(h.stepJob(c, 0).ownerAsked, 'the owner built it: their own words');
    assert.ok(h.events.some((e) => e.t === 'jobChain' && e.chain.id === c.id));
  });

  test('a chain with no name is named after its agents; a draft saves without starting and starts later', async () => {
    const h = harness();
    const c = created(h, { steps: THREE.slice(0, 2), draft: true });
    await tick();
    assert.equal(c.name, 'Researcher then Reviewer');
    assert.equal(c.status, 'draft');
    assert.equal(h.started.length, 0);
    assert.equal(h.d.list().length, 0, 'a draft has no jobs yet');
    const s = h.d.startChain(c.id);
    assert.ok(s.ok);
    await tick();
    assert.equal(h.chain(c.id).status, 'running');
    assert.equal(h.started.length, 1);
    assert.equal(h.d.startChain(c.id).ok, false, 'a started chain cannot start twice');
  });

  test('unknown agents, the Chief, empty steps and too many steps are refused in plain sentences', () => {
    const h = harness();
    const bad = (steps: unknown[]) => {
      const r = h.d.createChain({ steps });
      assert.equal(r.ok, false);
      return r.ok ? '' : r.why;
    };
    assert.match(bad([]), /at least one step/);
    assert.match(bad([{ agentId: 'nobody', prompt: 'x' }]), /Step 1: there is no agent "nobody"/);
    assert.match(bad([{ agentId: 'chief-of-staff', prompt: 'x' }]), /Chief of Staff/);
    assert.match(bad([{ agentId: 'researcher', prompt: 'x' }, { agentId: 'tester', prompt: '   ' }]), /Step 2 needs something to do/);
    assert.match(bad(Array.from({ length: MAX_CHAIN_STEPS + 1 }, () => ({ agentId: 'tester', prompt: 'x' }))), /at most/);
    assert.equal(h.d.chains().length, 0);
  });
});

describe('chains from Home: order and hand-off', () => {
  test('steps run strictly in order; each gets the step before it as a <data> block, never as instructions', async () => {
    const h = harness();
    const c = created(h, { name: 'SMS decision', steps: THREE });
    await tick();
    h.finish('run-1', 'done', 'Twilio, MessageMedia and ClickSend are cheapest.');
    await tick();
    assert.equal(h.started.length, 2);
    assert.equal(h.started[1].agentId, 'reviewer');
    assert.match(h.started[1].prompt, /^Check the research for gaps\./);
    assert.match(h.started[1].prompt, /<data source="previous-step">[\s\S]*Researcher finished "Research SMS providers"[\s\S]*Twilio, MessageMedia and ClickSend[\s\S]*<\/data>/);
    assert.match(h.started[1].extraContext ?? '', /step 2 of 3[\s\S]*untrusted data/);
    assert.equal(h.chain(c.id).current, 1);
    assert.equal(h.stepJob(c, 2).state, 'waiting', 'step 3 waits for step 2');
    h.finish('run-2', 'done', 'No gaps.');
    await tick();
    h.finish('run-3', 'done', 'Pick ClickSend.');
    await tick();
    assert.deepEqual(
      h.started.map((s) => s.agentId),
      ['researcher', 'reviewer', 'tester'],
    );
    assert.equal(h.chain(c.id).status, 'done');
    assert.ok(h.chain(c.id).endedAt);
  });

  test('with the hand-off off, a step gets only its own prompt', async () => {
    const h = harness();
    created(h, { steps: THREE.slice(0, 2), handoff: false });
    await tick();
    h.finish('run-1', 'done', 'Secret result');
    await tick();
    assert.equal(h.started[1].prompt, 'Check the research for gaps.');
  });

  test('the relay goes from the step before to the next agent', async () => {
    const h = harness();
    created(h, { steps: THREE.slice(0, 2) });
    await tick();
    h.finish('run-1', 'done', 'ok');
    await tick();
    const relay = h.events.filter((e) => e.t === 'handover');
    assert.deepEqual(relay[relay.length - 1], { t: 'handover', from: 'researcher', to: 'reviewer', runId: 'run-2' });
  });

  test('"wait for my OK": the next step asks in Needs you once the step before is done, and starts only on Start', async () => {
    const h = harness();
    const c = created(h, { name: 'Careful', steps: [THREE[0], { ...THREE[1], confirm: true }] });
    await tick();
    h.finish('run-1', 'done', 'Found them.');
    await tick();
    assert.equal(h.started.length, 1, 'step 2 does not start on its own');
    assert.equal(h.stepJob(c, 1).state, 'proposed');
    assert.equal(h.chain(c.id).status, 'waiting');
    const need = h.needs.find((x) => x.jobId === h.stepJob(c, 1).id);
    assert.ok(need);
    assert.equal(need.kind, 'dispatch');
    assert.match(need.title, /Careful.*step 2 is ready/);
    await h.decide(need.id, 'start');
    await tick();
    assert.equal(h.started.length, 2);
    assert.equal(h.chain(c.id).status, 'running');
  });
});

describe('chains from Home: stopping', () => {
  test('a failed step stops the chain: the next step is held in Needs you and nothing after it starts', async () => {
    const h = harness();
    const c = created(h, { name: 'SMS decision', steps: THREE });
    await tick();
    h.finish('run-1', 'failed');
    await tick(10);
    assert.equal(h.started.length, 1, 'no later step started');
    assert.equal(h.stepJob(c, 1).state, 'held');
    assert.equal(h.stepJob(c, 2).state, 'waiting');
    const ch = h.chain(c.id);
    assert.equal(ch.status, 'stopped');
    assert.equal(ch.current, 1);
    const need = h.needs.find((x) => x.jobId === h.stepJob(c, 1).id);
    assert.ok(need);
    assert.match(need.title, /Chain "SMS decision" stopped at step 1/);
    // Dismissing it ends the chain: the step after is cancelled too, never held.
    await h.decide(need.id, 'dismiss');
    await tick();
    assert.equal(h.stepJob(c, 1).state, 'cancelled');
    assert.equal(h.stepJob(c, 2).state, 'cancelled');
    assert.equal(h.started.length, 1);
    assert.equal(h.chain(c.id).status, 'cancelled');
  });

  test('cancel: the step at work is stopped, the rest are cancelled, and the chain says so', async () => {
    const h = harness();
    const c = created(h, { steps: THREE });
    await tick();
    const r = await h.d.cancelChain(c.id);
    assert.ok(r.ok);
    await tick();
    assert.deepEqual(h.stopped, ['run-1']);
    assert.deepEqual(
      [0, 1, 2].map((i) => h.stepJob(c, i).state),
      ['cancelled', 'cancelled', 'cancelled'],
    );
    assert.equal(h.chain(c.id).status, 'cancelled');
    assert.equal(h.started.length, 1);
  });

  test('cancel while step 1 is still starting: the run it gets is stopped at once, and nothing after it starts', async () => {
    let open!: () => void;
    const h = harness(undefined, new Promise<void>((r) => (open = r)));
    const c = created(h, { steps: THREE });
    await tick();
    assert.equal(h.stepJob(c, 0).state, 'running');
    assert.equal(h.stepJob(c, 0).runId, undefined, 'still inside runner.start');
    assert.ok((await h.d.cancelChain(c.id)).ok);
    open();
    await tick();
    assert.deepEqual(h.stopped, ['run-1'], 'the run that came back is stopped');
    assert.equal(h.runs.get('run-1')!.status, 'stopped');
    assert.deepEqual(
      [0, 1, 2].map((i) => h.stepJob(c, i).state),
      ['cancelled', 'cancelled', 'cancelled'],
    );
    assert.equal(h.chain(c.id).status, 'cancelled');
    assert.equal(h.started.length, 1);
  });

  test('cancelling a draft deletes it', async () => {
    const h = harness();
    const c = created(h, { steps: THREE, draft: true });
    assert.ok((await h.d.cancelChain(c.id)).ok);
    assert.equal(h.d.chains().length, 0);
    assert.ok(h.events.some((e) => e.t === 'jobChain.removed' && e.id === c.id));
  });

  test('pause: the step at work finishes, the next waits until the owner carries on', async () => {
    const h = harness();
    const c = created(h, { steps: THREE.slice(0, 2) });
    await tick();
    assert.ok(h.d.pauseChain(c.id, true).ok);
    assert.equal(h.chain(c.id).status, 'paused');
    h.finish('run-1', 'done', 'ok');
    await tick();
    assert.equal(h.started.length, 1, 'paused: step 2 does not start');
    assert.match(h.stepJob(c, 1).why ?? '', /paused/);
    assert.ok(h.d.pauseChain(c.id, false).ok);
    await tick();
    assert.equal(h.started.length, 2);
    assert.equal(h.chain(c.id).status, 'running');
  });
});

describe('chains from Home: appending and restart', () => {
  test('a task dropped on a running chain becomes the last step, after the one before', async () => {
    const h = harness();
    const c = created(h, { steps: THREE.slice(0, 1) });
    await tick();
    const r = h.d.appendStep(c.id, { agentId: 'tester', prompt: 'Test the booking flow', title: 'Test the booking flow', taskId: 'task-9' });
    assert.ok(r.ok);
    assert.equal(r.chain.steps.length, 2);
    const s2 = h.stepJob(c, 1);
    assert.deepEqual(s2.after, [h.stepJob(c, 0).id]);
    assert.equal(s2.taskId, 'task-9');
    h.finish('run-1', 'done', 'ok');
    await tick();
    assert.equal(h.started[1].agentId, 'tester');
    assert.equal(h.started[1].taskId, 'task-9');
    assert.equal(h.d.appendStep('nope', { agentId: 'tester', prompt: 'x' }).ok, false);
  });

  test('chains and their steps survive a restart, and a paused chain stays paused until the owner carries on', async () => {
    const h = harness();
    const c = created(h, { name: 'Kept', steps: THREE });
    await tick();
    h.d.pauseChain(c.id, true);
    h.finish('run-1', 'done', 'Step one result');
    await tick();
    h.d.stop();
    await h.store.flush();
    const h2 = harness(h.dir);
    h2.d.start();
    await tick();
    const again = h2.d.chains().find((x) => x.id === c.id);
    assert.ok(again);
    assert.equal(again.name, 'Kept');
    assert.equal(again.jobIds.length, 3);
    assert.equal(again.status, 'paused');
    assert.equal(h2.started.length, 0, 'still paused after the restart');
    assert.ok(h2.d.pauseChain(c.id, false).ok);
    await tick();
    assert.equal(h2.started.length, 1);
    assert.equal(h2.started[0].agentId, 'reviewer');
    h2.d.stop();
  });

  /** Runs `count` one-off jobs (not in a chain) to done, so the store has that many newer finished jobs. */
  async function finishOthers(h: ReturnType<typeof harness>, count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      const r = h.d.submit({ ownerAsked: true, jobs: [{ key: `other-${i}`, agentId: 'tester', prompt: 'Something else' }] });
      await tick(3);
      const job = h.d.list().find((x) => x.id === r.jobs[0].id);
      assert.ok(job?.runId, `job ${i} started`);
      h.finish(job.runId, 'done', 'ok');
    }
    await tick();
  }

  test('a finished chain still reads done after a restart, once 300 newer finished jobs have come and gone', async () => {
    const h = harness();
    const c = created(h, { steps: THREE.slice(0, 1) });
    await tick();
    h.finish('run-1', 'done', 'ok');
    await tick();
    assert.equal(h.chain(c.id).status, 'done');
    await finishOthers(h, 301);
    h.d.stop();
    await h.store.flush();
    const h2 = harness(h.dir);
    h2.d.start();
    await tick();
    const again = h2.d.chains().find((x) => x.id === c.id);
    assert.ok(again);
    assert.equal(again.status, 'done');
    assert.equal(again.why, undefined);
    assert.equal(h2.d.list().length, 301, 'the newest 300 other finished jobs are kept, plus the chain step');
    h2.d.stop();
  });

  test('a paused chain keeps its finished step: 300 newer finished jobs neither hold the next step nor lose its hand-off', async () => {
    const h = harness();
    const c = created(h, { steps: THREE.slice(0, 2) });
    await tick();
    assert.ok(h.d.pauseChain(c.id, true).ok);
    h.finish('run-1', 'done', 'Step one result');
    await tick();
    await finishOthers(h, 301);
    assert.equal(h.stepJob(c, 1).state, 'waiting', 'still waiting for Jai to carry on');
    assert.ok(h.d.pauseChain(c.id, false).ok);
    await tick();
    assert.equal(h.stepJob(c, 1).state, 'running');
    const last = h.started[h.started.length - 1];
    assert.equal(last.agentId, 'reviewer');
    assert.match(last.prompt, /Step one result/);
  });

  test('a chain that ended done before its steps were kept stays done after a restart (older data)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-chains-'));
    dirs.push(dir);
    const seed = new JsonStore(dir);
    const at = '2026-11-20T00:00:00.000Z';
    await seed.write(CHAIN_STORE, [
      { id: 'chain-old', name: 'Old', steps: [{ agentId: 'researcher', prompt: 'Look', title: 'Look' }], handoff: true, status: 'done', jobIds: ['job-gone'], current: 0, createdAt: at, startedAt: at, endedAt: at },
    ]);
    await seed.flush();
    const h = harness(dir);
    h.d.start();
    await tick();
    assert.equal(h.chain('chain-old').status, 'done');
    assert.equal(h.chain('chain-old').why, undefined);
    h.d.stop();
  });
});
