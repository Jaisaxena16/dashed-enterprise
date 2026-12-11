// Dispatch tests: owner versus Autopilot, per-agent FIFO queues and
// slot release, `after` dependencies and failures, the owner's decisions on held and proposed jobs, rejections,
// and persistence across a restart. The runner and registry are stubs: no models, no processes.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerEvent } from '../shared/api.ts';
import type { AgentDef, Decision, DispatchJob, NeedItem, Run, RunStatus, Settings } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import type { Dispatcher, Registry, Runner, StartRunInput } from '../server/contracts.ts';
import { Bus } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import { DISPATCH_STORE, createDispatcher } from '../server/dispatch.ts';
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

const AGENTS = [
  agent('chief-of-staff', 'Chief of Staff'),
  agent('researcher', 'Researcher', { autoStart: true }),
  agent('reviewer', 'Reviewer'),
  agent('operator', 'Operator'),
  agent('fixer', 'Fixer', { level: 'change', useWorktree: true }),
  agent('tester', 'Tester', { autoStart: true }),
];

interface Harness {
  d: Dispatcher;
  runs: Map<string, Run>;
  started: StartRunInput[];
  needs: NeedItem[];
  events: ServerEvent[];
  settings: Settings;
  store: JsonStore;
  dir: string;
  finish(runId: string, status: RunStatus, error?: string): void;
  decide(needId: string, decision: Decision): Promise<void>;
  jobs(): DispatchJob[];
  job(key: string): DispatchJob;
}

const tick = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

function harness(opts: { settings?: Partial<Settings>; dir?: string; runs?: Run[] } = {}): Harness {
  const dir = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-dispatch-'));
  if (!opts.dir) dirs.push(dir);
  const store = new JsonStore(dir);
  const bus = new Bus();
  const events: ServerEvent[] = [];
  bus.on((e) => events.push(e));
  const settings: Settings = { ...DEFAULT_SETTINGS, ...(opts.settings ?? {}) };
  const runs = new Map<string, Run>((opts.runs ?? []).map((r) => [r.id, r]));
  const started: StartRunInput[] = [];
  const needs: NeedItem[] = [];
  const finished: ((r: Run) => void)[] = [];
  const decided: ((n: NeedItem, d: Decision) => void | Promise<void>)[] = [];
  let n = 0;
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
        status: 'working',
        folder: fx('work'),
        outputDir: fx('out'),
        createdAt: new Date().toISOString(),
        pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' },
        skillsUsed: [],
        stepCount: 0,
        files: [],
      };
      runs.set(run.id, run);
      return { ...run };
    },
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
  const d = createDispatcher(
    { store, bus, log: { info() {}, warn() {}, error() {} }, settings: () => settings, runner, registry },
    { pumpEveryMs: 0 },
  );
  return {
    d,
    runs,
    started,
    needs,
    events,
    settings,
    store,
    dir,
    finish(runId, status, error) {
      const r = runs.get(runId)!;
      r.status = status;
      if (error) r.error = error;
      for (const fn of finished) fn({ ...r });
    },
    async decide(needId, decision) {
      const need = needs.find((x) => x.id === needId)!;
      need.status = decision === 'dismiss' ? 'dismissed' : 'allowed';
      for (const fn of decided) await fn({ ...need }, decision);
    },
    jobs: () => d.list(),
    job(key) {
      const j = d.list().find((x) => x.key === key);
      assert.ok(j, `job ${key}`);
      return j;
    },
  };
}

describe('dispatch: who asked', () => {
  test("the owner's own message: read and change agents both start, with origin chief and a relay handover", async () => {
    const h = harness();
    const res = h.d.submit({
      chiefRunId: 'run-chief',
      ownerAsked: true,
      jobs: [
        { key: 'look', agentId: 'reviewer', prompt: 'Review the booking flow.' },
        { key: 'fix', agentId: 'fixer', prompt: 'Fix the booking bug.' },
      ],
    });
    assert.equal(res.rejected.length, 0);
    await tick();
    assert.deepEqual(h.started.map((s) => s.agentId).sort(), ['fixer', 'reviewer']);
    assert.ok(h.started.every((s) => s.origin === 'chief' && s.keepWorking === false));
    assert.equal(h.job('fix').state, 'running');
    assert.ok(h.job('fix').runId);
    assert.equal(h.needs.length, 0, 'nothing waits for the owner');
    const handovers = h.events.filter((e) => e.t === 'handover');
    assert.equal(handovers.length, 2);
    assert.ok(handovers.every((e) => e.t === 'handover' && e.from === 'chief-of-staff'));
  });

  test('Autopilot or the briefing: read agents start only as Autopilot would, change agents become proposals', async () => {
    const h = harness({ settings: { autopilot: true } });
    h.d.submit({
      ownerAsked: false,
      jobs: [
        { key: 'r', agentId: 'researcher', prompt: 'Look up the rate change.' },
        { key: 'f', agentId: 'fixer', prompt: 'Fix it.' },
        { key: 'v', agentId: 'reviewer', prompt: 'Review it.' }, // read, but autoStart is off
      ],
    });
    await tick();
    assert.deepEqual(h.started.map((s) => s.agentId), ['researcher']);
    assert.equal(h.job('f').state, 'proposed');
    assert.equal(h.job('v').state, 'proposed');
    const fixNeed = h.needs.find((n) => n.jobId === h.job('f').id);
    assert.ok(fixNeed);
    assert.equal(fixNeed.kind, 'dispatch');
    assert.equal(fixNeed.proposal?.agentId, 'fixer');
    assert.match(fixNeed.reason, /can change files/);
  });

  test('Autopilot off: even a read agent waits for the owner when he did not ask', async () => {
    const h = harness({ settings: { autopilot: false } });
    h.d.submit({ ownerAsked: false, jobs: [{ key: 'r', agentId: 'researcher', prompt: 'Look up X.' }] });
    await tick();
    assert.equal(h.started.length, 0);
    assert.equal(h.job('r').state, 'proposed');
  });

  test('a proposal the owner starts joins the queue and starts; one he dismisses is cancelled', async () => {
    const h = harness();
    h.d.submit({
      ownerAsked: false,
      jobs: [
        { key: 'a', agentId: 'fixer', prompt: 'Fix A.' },
        { key: 'b', agentId: 'fixer', prompt: 'Fix B.' },
      ],
    });
    await tick();
    const [na, nb] = [h.needs.find((n) => n.jobId === h.job('a').id)!, h.needs.find((n) => n.jobId === h.job('b').id)!];
    await h.decide(na.id, 'start');
    await h.decide(nb.id, 'dismiss');
    await tick();
    assert.equal(h.job('a').state, 'running');
    assert.equal(h.job('b').state, 'cancelled');
    assert.deepEqual(h.started.map((s) => s.prompt), ['Fix A.']);
  });
});

describe('dispatch: queues', () => {
  test('per-agent FIFO: a full agent queues its jobs and starts them in order as each run ends', async () => {
    const h = harness({ settings: { perAgentSessions: 1, concurrency: 6 } });
    h.d.submit({
      chiefRunId: 'run-chief',
      ownerAsked: true,
      jobs: [
        { key: 'one', agentId: 'operator', prompt: 'Workflow one.' },
        { key: 'two', agentId: 'operator', prompt: 'Workflow two.' },
        { key: 'three', agentId: 'operator', prompt: 'Workflow three.' },
        { key: 'other', agentId: 'reviewer', prompt: 'Review.' },
      ],
    });
    await tick();
    assert.deepEqual(h.started.map((s) => s.prompt), ['Workflow one.', 'Review.'], 'one operator job, and the other agent is not held up');
    assert.equal(h.job('two').state, 'queued');
    assert.match(h.job('two').why ?? '', /Operator already has 1 open run/);
    assert.match(h.job('three').why ?? '', /queue, 1 job ahead/);

    h.finish(h.job('one').runId!, 'done');
    await tick();
    assert.equal(h.job('one').state, 'done');
    assert.equal(h.job('two').state, 'running');
    assert.equal(h.job('three').state, 'queued');
    assert.deepEqual(h.started.map((s) => s.prompt).slice(2), ['Workflow two.']);

    h.finish(h.job('two').runId!, 'failed', 'the service was down');
    await tick();
    assert.equal(h.job('two').state, 'failed');
    assert.match(h.job('two').why ?? '', /the service was down/);
    assert.equal(h.job('three').state, 'running', 'a failure still frees the place for the next job');
  });

  test('a run waiting for approval still counts as open; the next job starts when it ends', async () => {
    const h = harness({ settings: { perAgentSessions: 1, concurrency: 6 } });
    h.d.submit({ ownerAsked: true, jobs: [{ key: 'a', agentId: 'fixer', prompt: 'A' }, { key: 'b', agentId: 'fixer', prompt: 'B' }] });
    await tick();
    const run = h.runs.get(h.job('a').runId!)!;
    run.status = 'waiting'; // waiting for the owner's approval: still an open run of this agent
    h.d.pump();
    await tick();
    assert.equal(h.job('b').state, 'queued');
    h.finish(run.id, 'stopped');
    await tick();
    assert.equal(h.job('a').state, 'failed');
    assert.equal(h.job('b').state, 'running');
  });

  test('global concurrency: with every place taken, jobs wait and start when a place frees', async () => {
    const busy: Run = {
      id: 'run-busy',
      agentId: 'researcher',
      title: 'busy',
      prompt: 'busy',
      origin: 'manual',
      status: 'working',
      folder: fx('work'),
      outputDir: fx('out'),
      createdAt: new Date().toISOString(),
      pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' },
      skillsUsed: [],
      stepCount: 0,
      files: [],
    };
    const h = harness({ settings: { concurrency: 1, perAgentSessions: 3 }, runs: [busy] });
    h.d.submit({ ownerAsked: true, jobs: [{ key: 'x', agentId: 'reviewer', prompt: 'X' }, { key: 'y', agentId: 'tester', prompt: 'Y' }] });
    await tick();
    assert.equal(h.started.length, 0);
    assert.match(h.job('x').why ?? '', /all 1 are in use/);
    h.finish('run-busy', 'done');
    await tick();
    assert.deepEqual(h.started.map((s) => s.prompt), ['X'], 'oldest first, one place');
    h.finish(h.job('x').runId!, 'done');
    await tick();
    assert.deepEqual(h.started.map((s) => s.prompt), ['X', 'Y']);
  });

  test('raising the limits in Settings starts waiting jobs', async () => {
    const h = harness({ settings: { perAgentSessions: 1 } });
    h.d.submit({ ownerAsked: true, jobs: [{ key: 'a', agentId: 'fixer', prompt: 'A' }, { key: 'b', agentId: 'fixer', prompt: 'B' }] });
    await tick();
    assert.equal(h.job('b').state, 'queued');
    h.settings.perAgentSessions = 2;
    h.d.pump();
    await tick();
    assert.equal(h.job('b').state, 'running');
  });
});

describe('dispatch: after', () => {
  test('a job waits for the jobs before it and starts when they are done', async () => {
    const h = harness();
    h.d.submit({
      chiefRunId: 'run-chief',
      ownerAsked: true,
      jobs: [
        { key: 'fix', agentId: 'fixer', prompt: 'Fix.' },
        { key: 'test', agentId: 'tester', prompt: 'Test the fix.', after: ['fix'] },
      ],
    });
    await tick();
    assert.equal(h.job('test').state, 'waiting');
    assert.match(h.job('test').why ?? '', /Waiting on/);
    assert.deepEqual(h.job('test').afterKeys, ['fix']);
    h.finish(h.job('fix').runId!, 'done');
    await tick();
    assert.equal(h.job('test').state, 'running');
  });

  test('after can name a job from an earlier call in the same Chief session', async () => {
    const h = harness();
    h.d.submit({ chiefRunId: 'run-c', ownerAsked: true, jobs: [{ key: 'fix', agentId: 'fixer', prompt: 'Fix.' }] });
    const res = h.d.submit({ chiefRunId: 'run-c', ownerAsked: true, jobs: [{ key: 'test', agentId: 'tester', prompt: 'Test.', after: ['fix'] }] });
    assert.equal(res.rejected.length, 0);
    await tick();
    assert.equal(h.job('test').state, 'waiting');
  });

  test('when a job it waits on fails, it waits for the owner with a Needs you item; Start runs it anyway', async () => {
    const h = harness();
    h.d.submit({
      ownerAsked: true,
      jobs: [
        { key: 'fix', agentId: 'fixer', title: 'Fix the booking', prompt: 'Fix.' },
        { key: 'test', agentId: 'tester', prompt: 'Test.', after: ['fix'] },
        { key: 'ship', agentId: 'reviewer', prompt: 'Review.', after: ['test'] },
      ],
    });
    await tick();
    h.finish(h.job('fix').runId!, 'failed', 'tests would not build');
    await tick();
    assert.equal(h.job('test').state, 'held');
    assert.equal(h.job('ship').state, 'waiting', 'only the job right after the failure is held');
    const need = h.needs.find((n) => n.jobId === h.job('test').id);
    assert.ok(need);
    assert.equal(need.kind, 'dispatch');
    assert.match(need.reason, /"Fix the booking", which failed \(tests would not build\)/);
    await h.decide(need.id, 'start');
    await tick();
    assert.equal(h.job('test').state, 'running');
  });

  test('dismissing a held job cancels it, and the jobs after it wait for the owner in turn', async () => {
    const h = harness();
    h.d.submit({
      ownerAsked: true,
      jobs: [
        { key: 'a', agentId: 'fixer', prompt: 'A' },
        { key: 'b', agentId: 'tester', prompt: 'B', after: ['a'] },
        { key: 'c', agentId: 'reviewer', prompt: 'C', after: ['b'] },
      ],
    });
    await tick();
    h.finish(h.job('a').runId!, 'failed');
    await tick();
    await h.decide(h.needs.find((n) => n.jobId === h.job('b').id)!.id, 'dismiss');
    await tick();
    assert.equal(h.job('b').state, 'cancelled');
    assert.equal(h.job('c').state, 'held');
    assert.match(h.needs.find((n) => n.jobId === h.job('c').id)!.reason, /was dismissed/);
  });
});

describe('dispatch: refusals', () => {
  test('unknown agents, the Chief itself, duplicate keys, missing and circular after lists are refused', () => {
    const h = harness();
    const res = h.d.submit({
      ownerAsked: true,
      jobs: [
        { key: 'ghost', agentId: 'nobody', prompt: 'x' },
        { key: 'self', agentId: 'chief-of-staff', prompt: 'x' },
        { key: 'dup', agentId: 'reviewer', prompt: 'x' },
        { key: 'dup', agentId: 'reviewer', prompt: 'y' },
        { key: 'lost', agentId: 'reviewer', prompt: 'x', after: ['never'] },
        { key: 'p', agentId: 'reviewer', prompt: 'x', after: ['q'] },
        { key: 'q', agentId: 'reviewer', prompt: 'x', after: ['p'] },
        { key: 'bad key!', agentId: 'reviewer', prompt: 'x' },
      ],
    });
    const why = Object.fromEntries(res.rejected.map((r) => [r.key, r.why]));
    assert.match(why.ghost, /no agent/);
    assert.match(why.self, /itself/);
    assert.match(why.dup, /same key/);
    assert.match(why.lost, /not a job in this call/);
    assert.match(why.p, /circle/);
    assert.match(why.q, /circle/);
    assert.match(why['bad key!'], /key must be/);
    assert.deepEqual(res.jobs.map((j) => j.key), ['dup']);
  });
});

describe('dispatch: restart', () => {
  test('jobs and queues survive a restart; queued jobs start, jobs whose run vanished fail', async () => {
    const h = harness({ settings: { perAgentSessions: 1 } });
    h.d.submit({
      chiefRunId: 'run-chief',
      ownerAsked: true,
      jobs: [
        { key: 'a', agentId: 'operator', prompt: 'A' },
        { key: 'b', agentId: 'operator', prompt: 'B' },
        { key: 'c', agentId: 'tester', prompt: 'C', after: ['b'] },
      ],
    });
    await tick();
    h.d.stop();
    await h.store.flush();
    const saved = JSON.parse(fs.readFileSync(path.join(h.dir, `${DISPATCH_STORE}.json`), 'utf8')) as DispatchJob[];
    assert.deepEqual(saved.map((j) => j.state), ['running', 'queued', 'waiting']);

    // A new Dashed: the runner no longer knows job a's run (it was lost), so a fails and b, then c, go on.
    const again = harness({ dir: h.dir, settings: { perAgentSessions: 1 } });
    assert.deepEqual(again.jobs().map((j) => j.key).sort(), ['a', 'b', 'c']);
    assert.equal(again.job('a').chiefRunId, 'run-chief', 'each job still links back to the Chief run');
    again.d.start();
    await tick();
    assert.equal(again.job('a').state, 'failed');
    assert.match(again.job('a').why ?? '', /no longer in Dashed/);
    assert.equal(again.job('b').state, 'running');
    assert.equal(again.job('c').state, 'waiting');
    again.finish(again.job('b').runId!, 'done');
    await tick();
    assert.equal(again.job('c').state, 'running');
    again.d.stop();
  });

  test('a job whose run was interrupted by the restart fails with a plain reason', async () => {
    const h = harness();
    h.d.submit({ ownerAsked: true, jobs: [{ key: 'a', agentId: 'reviewer', prompt: 'A' }] });
    await tick();
    const runId = h.job('a').runId!;
    await h.store.flush();
    const run = { ...h.runs.get(runId)!, status: 'interrupted' as RunStatus };
    const again = harness({ dir: h.dir, runs: [run] });
    again.d.start();
    await tick();
    assert.equal(again.job('a').state, 'failed');
    assert.match(again.job('a').why ?? '', /restarted/);
    again.d.stop();
  });
});

describe('dispatch: moving queued jobs (the Switchboard)', () => {
  /** Reviewer has one place, so its second and third jobs queue. */
  function queued(extra: Parameters<typeof harness>[0] = {}) {
    const h = harness({ ...extra, settings: { perAgentSessions: 1, ...(extra.settings ?? {}) } });
    h.d.submit({
      chiefRunId: 'run-chief',
      ownerAsked: true,
      jobs: [
        { key: 'first', agentId: 'reviewer', prompt: 'First.' },
        { key: 'second', agentId: 'reviewer', prompt: 'Second.' },
        { key: 'third', agentId: 'reviewer', prompt: 'Third.' },
      ],
    });
    return h;
  }

  test('reassign: a queued job joins the new agent and starts there; the old queue closes up', async () => {
    const h = queued();
    await tick();
    assert.equal(h.job('first').state, 'running');
    const res = h.d.reassign(h.job('second').id, 'operator');
    assert.ok(res.ok);
    await tick();
    assert.equal(h.job('second').agentId, 'operator');
    assert.equal(h.job('second').state, 'running', 'Operator had room, so it starts at once');
    assert.equal(h.started.at(-1)?.agentId, 'operator');
    assert.equal(h.job('third').agentId, 'reviewer');
    assert.equal(h.job('third').state, 'queued');
  });

  test('reassign refuses running, finished and unknown jobs, unknown agents and the Chief, in plain sentences', async () => {
    const h = queued();
    await tick();
    const running = h.d.reassign(h.job('first').id, 'tester');
    assert.ok(!running.ok && /already started/.test(running.why));
    assert.ok(!h.d.reassign('nope', 'tester').ok);
    const unknown = h.d.reassign(h.job('second').id, 'ghost');
    assert.ok(!unknown.ok && /no agent/.test(unknown.why));
    const chief = h.d.reassign(h.job('second').id, 'chief-of-staff');
    assert.ok(!chief.ok && /Chief of Staff/.test(chief.why));
    assert.equal(h.job('second').agentId, 'reviewer', 'nothing moved');
    h.finish(h.job('first').runId!, 'done');
    await tick();
    h.finish(h.job('second').runId!, 'done');
    await tick();
    assert.ok(!h.d.reassign(h.job('second').id, 'tester').ok, 'a finished job cannot move');
  });

  test('reassign keeps the start rules: a job the owner did not ask for, moved to an agent that may not auto start, waits in Needs you', async () => {
    const h = harness({ settings: { autopilot: true, perAgentSessions: 1 } });
    h.d.submit({
      ownerAsked: false,
      jobs: [
        { key: 'a', agentId: 'researcher', prompt: 'A.' },
        { key: 'b', agentId: 'researcher', prompt: 'B.' },
      ],
    });
    await tick();
    assert.equal(h.job('a').state, 'running');
    assert.equal(h.job('b').state, 'queued');
    assert.ok(h.d.reassign(h.job('b').id, 'fixer').ok); // a change agent
    await tick();
    assert.equal(h.job('b').state, 'proposed');
    assert.equal(h.started.filter((s) => s.agentId === 'fixer').length, 0, 'the Fixer did not start');
    const need = h.needs.find((n) => n.jobId === h.job('b').id);
    assert.ok(need && need.proposal?.agentId === 'fixer');
    // A read agent that Autopilot may start keeps it moving.
    const h2 = harness({ settings: { autopilot: true, perAgentSessions: 1 } });
    h2.d.submit({
      ownerAsked: false,
      jobs: [
        { key: 'a', agentId: 'researcher', prompt: 'A.' },
        { key: 'b', agentId: 'researcher', prompt: 'B.' },
      ],
    });
    await tick();
    assert.ok(h2.d.reassign(h2.job('b').id, 'tester').ok);
    await tick();
    assert.equal(h2.job('b').state, 'running', 'Tester is a read agent with autoStart, so the Autopilot rules allow it');
  });

  test('a job that waits on another can move lane and keeps waiting for the job before it', async () => {
    const h = harness();
    h.d.submit({
      chiefRunId: 'c',
      ownerAsked: true,
      jobs: [
        { key: 'build', agentId: 'fixer', prompt: 'Fix.' },
        { key: 'check', agentId: 'reviewer', prompt: 'Check.', after: ['build'] },
      ],
    });
    await tick();
    assert.equal(h.job('check').state, 'waiting');
    assert.ok(h.d.reassign(h.job('check').id, 'tester').ok);
    assert.equal(h.job('check').agentId, 'tester');
    assert.equal(h.job('check').state, 'waiting');
    assert.deepEqual(h.job('check').after, [h.job('build').id]);
    h.finish(h.job('build').runId!, 'done');
    await tick();
    assert.equal(h.job('check').state, 'running');
    assert.equal(h.started.at(-1)?.agentId, 'tester');
  });

  test('promote: a queued job goes to the front of its agent queue', async () => {
    const h = queued();
    await tick();
    assert.ok(h.d.promote(h.job('third').id).ok);
    h.finish(h.job('first').runId!, 'done');
    await tick();
    assert.equal(h.job('third').state, 'running', 'third jumped the queue');
    assert.equal(h.job('second').state, 'queued');
    assert.ok(!h.d.promote(h.job('first').id).ok, 'a finished job cannot be moved');
  });

  test('start now: starts at once when a place is free, refuses with the reason when it is not', async () => {
    const h = queued();
    await tick();
    // Reviewer already has its one open run: not started, but now at the front.
    const refused = h.d.startNow(h.job('third').id);
    assert.ok(!refused.ok && /front of the queue/.test(refused.why), refused.ok ? '' : refused.why);
    assert.equal(h.job('third').state, 'queued');
    h.finish(h.job('first').runId!, 'done');
    await tick();
    assert.equal(h.job('third').state, 'running', 'the refused start now kept its place at the front');
    // Every global place taken: refused, then it starts when one frees.
    const h2 = harness({ settings: { concurrency: 1 } });
    h2.d.submit({
      ownerAsked: true,
      jobs: [
        { key: 'x', agentId: 'reviewer', prompt: 'X.' },
        { key: 'y', agentId: 'tester', prompt: 'Y.' },
      ],
    });
    await tick();
    assert.equal(h2.job('y').state, 'queued');
    assert.ok(!h2.d.startNow(h2.job('y').id).ok);
    h2.finish(h2.job('x').runId!, 'done');
    await tick();
    assert.equal(h2.job('y').state, 'running');
    // A job that waits on another cannot jump the wait.
    const h3 = harness({ settings: { perAgentSessions: 1 } });
    h3.d.submit({
      ownerAsked: true,
      jobs: [
        { key: 'p', agentId: 'reviewer', prompt: 'P.' },
        { key: 'q', agentId: 'reviewer', prompt: 'Q.', after: ['p'] },
      ],
    });
    await tick();
    const waiting = h3.d.startNow(h3.job('q').id);
    assert.ok(!waiting.ok && /waits for the job before it/.test(waiting.why));
  });

  test('a moved job is saved: a restart finds it in the new lane', async () => {
    const h = queued();
    await tick();
    h.d.reassign(h.job('second').id, 'tester');
    await h.store.flush();
    const again = harness({ dir: h.dir });
    assert.equal(again.job('second').agentId, 'tester');
    again.d.stop();
  });
});
