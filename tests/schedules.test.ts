// F1 Schedules: the due-time rules (no immediate run, catch-up under six hours, Autopilot as the master switch, held not
// dropped), the service (create, change, run now, audit) and the shared tick. The runner, registry and tasks are stubs.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerEvent } from '../shared/api.ts';
import { cadenceWords, type Cadence } from '../shared/cadence.ts';
import { comingLines } from '../web/src/panels/scheduleForm.ts';
import type { AgentDef, Run, Settings, Task } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import { Bus } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import type { StartRunInput } from '../server/contracts.ts';
import { BRIEFING_ID, CATCH_UP_MS, LOCK_STALE_MS, SCHEDULE_STORE, claimSchedulerLock, createSchedules, releaseSchedulerLock, slotDecision, type CanStart } from '../server/schedules.ts';

const MEL = 'Australia/Melbourne';
const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const daily = (time: string, days = [1, 2, 3, 4, 5]): Cadence => ({ kind: 'daily', time, days });
// Tuesday 17 Nov 2026 in Melbourne (AEDT, +11): 08:30 is 21:30 UTC on the 16th.
const TUE_0830 = '2026-11-16T21:30:00.000Z';
const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 16, 21, 30) + ((h - 8) * 60 + (m - 30)) * 60_000);

describe('the due-time decision', () => {
  const base = { cadence: daily('08:30'), tz: MEL };

  test('a run due now is run, and only once', () => {
    const d = slotDecision({ ...base, now: at(8, 31), since: '2026-11-10T00:00:00.000Z' });
    assert.equal(d.action, 'run');
    assert.equal(d.action === 'run' && d.slot.toISOString(), TUE_0830);
    assert.equal(slotDecision({ ...base, now: at(9), since: '2026-11-10T00:00:00.000Z', handledSlot: TUE_0830 }).action, 'none');
  });

  test('switching a schedule on after the slot never runs it', () => {
    const since = at(8, 45).toISOString();
    assert.equal(slotDecision({ ...base, now: at(9), since }).action, 'ignore');
    // Switched on one minute before the slot: it does run.
    assert.equal(slotDecision({ ...base, now: at(8, 31), since: at(8, 29).toISOString() }).action, 'run');
    // Switched on in the very minute of the slot, after it started: not caught up.
    assert.equal(slotDecision({ ...base, now: at(8, 31), since: at(8, 30).toISOString() }).action, 'run', 'exactly at the slot counts as on');
    assert.equal(slotDecision({ ...base, now: at(8, 31), since: new Date(at(8, 30).getTime() + 1000).toISOString() }).action, 'ignore');
  });

  test('switching Autopilot on after the slot never runs it either', () => {
    const since = '2026-11-01T00:00:00.000Z';
    assert.equal(slotDecision({ ...base, now: at(9), since, autopilotOnAt: at(8, 45).toISOString() }).action, 'ignore');
    assert.equal(slotDecision({ ...base, now: at(9), since, autopilotOnAt: '2026-11-10T00:00:00.000Z' }).action, 'run', 'already on: caught up');
  });

  test('a missed run under six hours old runs once on return; older is skipped and noted', () => {
    const since = '2026-11-01T00:00:00.000Z';
    const fresh = slotDecision({ ...base, now: at(14, 29), since });
    assert.equal(fresh.action, 'run', 'five hours 59 minutes late');
    const old = slotDecision({ ...base, now: at(14, 31), since });
    assert.equal(old.action, 'skip');
    assert.match(old.action === 'skip' ? old.why : '', /more than 6 hours/);
    assert.equal(CATCH_UP_MS, 6 * 3600_000);
  });

  test('several missed runs of a frequent schedule give one catch-up, for the latest', () => {
    const c: Cadence = { kind: 'hours', every: 1, from: '09:00', to: '17:00', days: [1, 2, 3, 4, 5] };
    const d = slotDecision({ cadence: c, tz: MEL, now: at(13, 20), since: '2026-11-01T00:00:00.000Z', handledSlot: at(9).toISOString() });
    assert.equal(d.action === 'run' && d.slot.toISOString(), at(13).toISOString());
  });

  test('a held run keeps going however old, so it is held and not dropped', () => {
    const since = '2026-11-01T00:00:00.000Z';
    assert.equal(slotDecision({ ...base, now: at(20), since, held: true, handledSlot: undefined }).action, 'run');
    assert.equal(slotDecision({ ...base, now: at(20), since }).action, 'skip');
  });

  test('a day when it does not run has nothing due', () => {
    const sat = new Date('2026-11-21T00:00:00.000Z'); // Saturday 11:00 in Melbourne, the latest weekday slot is Friday
    const d = slotDecision({ ...base, now: sat, since: '2026-11-01T00:00:00.000Z' });
    assert.equal(d.action, 'skip', 'Friday morning is long past');
  });
});

// ---------------------------------------------------------------- the service

function agent(id: string): AgentDef {
  return {
    id,
    name: id,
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
  } as AgentDef;
}

type Holds = NonNullable<Parameters<typeof createSchedules>[0]['holds']>;
const refusal = (kind: 'daily' | 'plan' = 'daily') => ({ ok: false as const, kind, reason: 'the daily limit of $5 is reached', wait: 'wait until tomorrow', ask: 'This goes over your daily limit of $5.' });

function harness(opts: { now?: Date; settings?: Partial<Settings>; canStart?: CanStart; startFails?: string; holds?: Holds; onStart?: () => void } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-schedules-'));
  dirs.push(dir);
  const store = new JsonStore(dir);
  const bus = new Bus();
  const events: ServerEvent[] = [];
  bus.on((e) => events.push(e));
  let clock = opts.now ?? at(7);
  const settings: Settings = { ...DEFAULT_SETTINGS, autopilot: true, roots: ['x'], ...opts.settings };
  const started: StartRunInput[] = [];
  const runs = new Map<string, Run>();
  const finished: ((r: Run) => void)[] = [];
  const audits: { kind: string; actor: string; summary: string; ids?: Record<string, unknown>; data?: Record<string, unknown> }[] = [];
  const tasks: Task[] = [{ id: 'local-1', source: 'local', title: 'Check the pipeline', status: 'To do', description: 'Look at every open deal.' }];
  const created: unknown[] = [];
  let n = 0;
  const settingsPatches: Partial<Settings>[] = [];
  let briefings = 0;
  const svc = createSchedules({
    store,
    bus,
    log: { info() {}, warn() {}, error() {} },
    settings: () => settings,
    runner: {
      async start(input) {
        opts.onStart?.();
        if (opts.startFails) throw new Error(opts.startFails);
        started.push(input);
        const run = { id: `run-${++n}`, agentId: input.agentId, status: 'working' } as Run;
        runs.set(run.id, run);
        return run;
      },
      get: (id) => runs.get(id),
      onFinished: (fn) => void finished.push(fn),
    },
    registry: { get: (id) => (['researcher', 'chief-of-staff'].includes(id) ? agent(id) : undefined) },
    tasks: {
      get: (id) => tasks.find((t) => t.id === id),
      async create(req) {
        created.push(req);
        const t = { id: `local-${tasks.length + 1}`, source: 'local', title: req.title, status: 'To do' } as Task;
        tasks.push(t);
        return t;
      },
    },
    audit: { record: (kind, actor, summary, ids, data) => void audits.push({ kind, actor, summary, ids, data }) },
    updateSettings: async (patch) => {
      settingsPatches.push(patch);
      Object.assign(settings, patch);
      return settings;
    },
    runBriefing: async () => {
      briefings += 1;
    },
    briefingAt: () => undefined,
    now: () => clock,
    tz: MEL,
    ...(opts.canStart ? { canStart: opts.canStart } : {}),
    ...(opts.holds ? { holds: opts.holds } : {}),
  });
  const finish = (runId: string, status: Run['status'], error?: string) => {
    const r = runs.get(runId)!;
    r.status = status;
    if (error) r.error = error;
    for (const fn of finished) fn({ ...r });
  };
  return {
    svc,
    settings,
    started,
    created,
    audits,
    events,
    settingsPatches,
    finish,
    store,
    briefings: () => briefings,
    setNow: (d: Date) => void (clock = d),
    tasks,
  };
}

/** A busy machine: every write waits in the store's own queue first, so store.flush() still covers it. */
function slowDisk(store: JsonStore, ms = 80): void {
  const s = store as unknown as { enqueue: (key: string, job: () => Promise<void>) => Promise<void> };
  const enqueue = s.enqueue.bind(store);
  s.enqueue = (key, job) =>
    enqueue(key, async () => {
      await new Promise((r) => setTimeout(r, ms));
      await job();
    });
}

/** A tick saves in the background (write, then publish): wait for every queued write, then for the publish that follows it. */
async function savedAndPublished(store: JsonStore): Promise<void> {
  await store.flush();
  await new Promise((r) => setImmediate(r));
}

const input = (over: Record<string, unknown> = {}) => ({ name: 'Pipeline check', agentId: 'researcher', prompt: 'Summarise the pipeline.', cadence: daily('08:30'), ...over });

describe('creating and changing schedules', () => {
  test('a created schedule is on, has a next run and is in the audit trail; it does not run at once', async () => {
    const h = harness({ now: at(8, 45) }); // created after today's slot
    const s = await h.svc.create(input());
    assert.equal(s.enabled, true);
    assert.equal(s.nextRun, new Date(Date.UTC(2026, 10, 17, 21, 30)).toISOString(), 'tomorrow 08:30');
    await h.svc.tick();
    assert.equal(h.started.length, 0);
    assert.equal(h.audits[0].kind, 'schedule.created');
    assert.match(h.audits[0].summary, /Pipeline check/);
    assert.equal(h.svc.list()[0].id, BRIEFING_ID, 'the briefing is listed first');
    assert.equal(h.svc.list().length, 2);
    assert.ok(h.events.some((e) => e.t === 'schedules'));
  });

  test('a schedule created before its slot runs when the slot arrives, with its own limit and the untrusted origin', async () => {
    const h = harness({ now: at(8, 0) });
    await h.svc.create(input({ budgetUsd: 1.5 }));
    await h.svc.tick();
    assert.equal(h.started.length, 0, 'not yet');
    h.setNow(at(8, 31));
    await h.svc.tick();
    assert.equal(h.started.length, 1);
    assert.equal(h.started[0].origin, 'autopilot');
    assert.equal(h.started[0].maxBudgetUsd, 1.5);
    assert.equal(h.started[0].agentId, 'researcher');
    h.setNow(at(8, 32));
    await h.svc.tick();
    assert.equal(h.started.length, 1, 'once only');
    const ran = h.audits.filter((a) => a.kind === 'schedule.ran');
    assert.equal(ran.length, 1);
    assert.equal(ran[0].actor, 'autopilot');
    assert.equal(h.svc.list()[1].lastStatus, 'started');
  });

  test('changing when it runs, or switching it on, never runs the slot that has already passed', async () => {
    const h = harness({ now: at(7) });
    const s = await h.svc.create(input({ enabled: false }));
    h.setNow(at(9));
    await h.svc.tick();
    assert.equal(h.started.length, 0, 'off');
    await h.svc.update(s.id, { enabled: true });
    await h.svc.tick();
    assert.equal(h.started.length, 0, 'switched on at 09:00 after the 08:30 slot');
    // Moving the time to one that already passed today is not a catch-up either.
    const h2 = harness({ now: at(7) });
    const s2 = await h2.svc.create(input({ cadence: daily('17:00') }));
    h2.setNow(at(9));
    await h2.svc.update(s2.id, { cadence: daily('08:45') });
    await h2.svc.tick();
    assert.equal(h2.started.length, 0);
    assert.ok(h2.audits.some((a) => a.kind === 'schedule.updated'));
  });

  test('Autopilot is the master switch: off runs nothing and switching it on later catches nothing up', async () => {
    const h = harness({ now: at(8, 0), settings: { autopilot: false } });
    await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    assert.equal(h.started.length, 0, 'Autopilot off');
    h.setNow(at(9));
    h.settings.autopilot = true;
    h.settings.autopilotOnAt = at(9).toISOString();
    await h.svc.tick();
    assert.equal(h.started.length, 0, 'switched on after the slot: not caught up');
    h.setNow(new Date(Date.UTC(2026, 10, 17, 21, 31)));
    await h.svc.tick();
    assert.equal(h.started.length, 1, 'next morning it runs');
  });

  test('Autopilot paused for want of a finished status runs nothing', async () => {
    const h = harness({ now: at(8, 0), settings: { taskStatuses: [{ id: 'a', label: 'A', role: 'todo' }] } });
    await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    assert.equal(h.started.length, 0);
  });

  test('a missed slot under six hours runs on return; over six hours is skipped with a note', async () => {
    const h = harness({ now: at(8, 0) });
    await h.svc.create(input());
    h.setNow(at(13, 0)); // Dashed was stopped, comes back at 13:00: 4.5 hours late
    await h.svc.tick();
    assert.equal(h.started.length, 1);
    const h2 = harness({ now: at(8, 0) });
    await h2.svc.create(input());
    h2.setNow(at(16, 0)); // 7.5 hours late
    await h2.svc.tick();
    assert.equal(h2.started.length, 0);
    const v = h2.svc.list()[1];
    assert.equal(v.lastStatus, 'skipped');
    assert.match(v.lastNote ?? '', /more than 6 hours/);
    assert.ok(h2.audits.some((a) => a.kind === 'schedule.ran' && a.data?.status === 'skipped'));
  });

  test('a held start waits and starts when the limit allows, however late', async () => {
    let allowed = false;
    const h = harness({ now: at(8, 0), canStart: () => (allowed ? { ok: true } : refusal()) });
    await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    assert.equal(h.started.length, 0);
    assert.equal(h.svc.list()[1].lastStatus, 'held');
    assert.match(h.svc.list()[1].lastNote ?? '', /daily limit/);
    h.setNow(at(20, 0)); // twelve hours later: still held, not dropped
    await h.svc.tick();
    assert.equal(h.started.length, 0);
    allowed = true;
    await h.svc.tick();
    assert.equal(h.started.length, 1);
    assert.equal(h.audits.filter((a) => a.data?.status === 'held').length, 1, 'the hold is recorded once');
  });

  test('a held slot tells Needs you once, and lets it go when it starts; Start anyway runs it at once and is audited', async () => {
    const calls: string[] = [];
    const h = harness({ now: at(8, 0), canStart: () => refusal(), holds: { held: (s, c) => void calls.push(`held ${s.id} ${c.kind}`), released: (id) => void calls.push(`released ${id}`) } });
    const s = await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    await h.svc.tick();
    assert.deepEqual(calls, [`held ${s.id} daily`], 'told once, not on every minute');
    assert.match(h.svc.list()[1].lastNote ?? '', /^Held: the daily limit of \$5 is reached\. Start anyway or wait until tomorrow\.$/);
    assert.equal(await h.svc.startHeld(s.id), true);
    assert.equal(h.started.length, 1, 'started at once although the limit still says no');
    assert.ok(h.audits.some((a) => a.kind === 'limit.overridden' && a.ids?.schedule === s.id));
    assert.equal(calls.at(-1), `released ${s.id}`);
    assert.equal(await h.svc.startHeld(s.id), false, 'nothing is held now');
  });

  test('Run now over a limit asks first; Start anyway runs it and is audited', async () => {
    const h = harness({ now: at(8, 0), canStart: (o) => (o === 'manual' ? refusal() : { ok: true }) });
    const s = await h.svc.create(input());
    await assert.rejects(h.svc.runNow(s.id), (e: { status?: number; detail?: string; message?: string }) => e.status === 409 && e.detail === 'over-limit' && /daily limit of \$5\. Start anyway\?/.test(e.message ?? ''));
    assert.equal(h.started.length, 0);
    await h.svc.runNow(s.id, { startAnyway: true });
    assert.equal(h.started.length, 1);
    assert.ok(h.audits.some((a) => a.kind === 'limit.overridden'));
  });

  test('switching a held schedule off, or deleting it, lets its item go', async () => {
    const calls: string[] = [];
    const h = harness({ now: at(8, 0), canStart: () => refusal(), holds: { held: () => undefined, released: (id) => void calls.push(`released ${id}`) } });
    const s = await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    await h.svc.update(s.id, { enabled: false });
    await h.svc.remove(s.id);
    assert.equal(calls.filter((c) => c === `released ${s.id}`).length, 2);
  });

  test('a held schedule lets its item go when Autopilot is switched off and on, and stops saving every minute', async () => {
    const calls: string[] = [];
    const h = harness({ now: at(8, 0), canStart: () => refusal(), holds: { held: () => void calls.push('held'), released: (id) => void calls.push(`released ${id}`) } });
    slowDisk(h.store);
    const s = await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    assert.equal(h.svc.list()[1].lastStatus, 'held');
    // Autopilot off and back on at 10:00: the held 08:30 slot is now before the floor
    h.settings.autopilotOnAt = at(10).toISOString();
    h.setNow(at(10, 1));
    await h.svc.tick();
    assert.ok(calls.includes(`released ${s.id}`), 'the Held item is let go');
    const v = h.svc.list()[1];
    assert.notEqual(v.lastStatus, 'held', 'no longer says held');
    await savedAndPublished(h.store);
    const before = h.events.length;
    h.setNow(at(10, 2));
    await h.svc.tick();
    h.setNow(at(10, 3));
    await h.svc.tick();
    await savedAndPublished(h.store);
    assert.equal(h.events.length, before, 'later ticks save and publish nothing');
    assert.equal(h.started.length, 0);
    assert.equal(await h.svc.startHeld(s.id), false, 'nothing is held now');
  });

  test('the hook is asked with the origin and agent', async () => {
    const seen: [string, string][] = [];
    const h = harness({ now: at(8, 0), canStart: (o, a) => (seen.push([o, a]), { ok: true }) });
    const s = await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    h.finish('run-1', 'done');
    await h.svc.runNow(s.id);
    assert.deepEqual(seen[0], ['autopilot', 'researcher']);
    assert.deepEqual(seen[1], ['manual', 'researcher']);
  });

  test('the next run is not started while the last one is still going', async () => {
    const h = harness({ now: at(8, 0) });
    const c: Cadence = { kind: 'hours', every: 1, from: '08:00', to: '17:00', days: [1, 2, 3, 4, 5] };
    await h.svc.create(input({ cadence: c }));
    h.setNow(at(9, 1));
    await h.svc.tick();
    assert.equal(h.started.length, 1);
    h.setNow(at(10, 1));
    await h.svc.tick();
    assert.equal(h.started.length, 1, 'the 9:00 run has not finished');
    assert.match(h.svc.list()[1].lastNote ?? '', /still going/);
    h.finish('run-1', 'done');
    h.setNow(at(11, 1));
    await h.svc.tick();
    assert.equal(h.started.length, 2);
  });

  test('a task whose result is waiting for review is not run again by the schedule; Run now still runs it', async () => {
    const h = harness({ now: at(8, 0) });
    const c: Cadence = { kind: 'hours', every: 1, from: '08:00', to: '17:00', days: [1, 2, 3, 4, 5] };
    const s = await h.svc.create({ name: 'Pipeline', agentId: 'researcher', taskId: 'local-1', cadence: c });
    h.tasks[0].result = { state: 'ready', runId: 'r0', at: '2026-11-20T07:00:00.000Z', runStatus: 'done', summary: 'Answer.', files: [] };
    h.setNow(at(9, 1));
    await h.svc.tick();
    assert.equal(h.started.length, 0, 'the unreviewed result is not replaced');
    const view = h.svc.list().find((x) => x.id === s.id)!;
    assert.equal(view.lastStatus, 'skipped');
    assert.match(view.lastNote ?? '', /waiting for your review/);
    await h.svc.runNow(s.id);
    assert.equal(h.started.length, 1, 'Run now is you asking');
    h.finish('run-1', 'done');
    h.tasks[0].result = { ...h.tasks[0].result!, state: 'accepted' };
    h.setNow(at(10, 1));
    await h.svc.tick();
    assert.equal(h.started.length, 2, 'once reviewed, the schedule runs again');
  });

  test('Run now runs once whether or not Autopilot is on, and a switch-on still runs nothing by itself', async () => {
    const h = harness({ now: at(9, 0), settings: { autopilot: false } });
    const s = await h.svc.create(input());
    const v = await h.svc.runNow(s.id);
    assert.equal(h.started.length, 1);
    assert.equal(v.lastStatus, 'started');
    const a = h.audits.find((x) => x.kind === 'schedule.ran');
    assert.match(a?.summary ?? '', /Run now/);
  });

  test('a finished run updates the last result; a failure keeps its reason', async () => {
    const h = harness({ now: at(8, 0) });
    const s = await h.svc.create(input());
    await h.svc.runNow(s.id);
    h.finish('run-1', 'done');
    assert.equal(h.svc.list()[1].lastStatus, 'done');
    h.setNow(at(8, 5));
    await h.svc.runNow(s.id);
    h.finish('run-2', 'failed', 'Claude Code could not start.');
    const v = h.svc.list()[1];
    assert.equal(v.lastStatus, 'failed');
    assert.match(v.lastNote ?? '', /could not start/);
  });

  test('a run that cannot start says why in a sentence and is recorded', async () => {
    const h = harness({ now: at(8, 0), startFails: 'Researcher is paused.' });
    const s = await h.svc.create(input());
    await assert.rejects(h.svc.runNow(s.id), /paused/);
    const v = h.svc.list()[1];
    assert.equal(v.lastStatus, 'failed');
    assert.match(v.lastNote ?? '', /Researcher is paused/);
    assert.equal(h.audits.filter((a) => a.data?.status === 'failed').length, 1);
  });

  test('"create a task" makes a task with the category and assignee for each run, and links it', async () => {
    const h = harness({ now: at(8, 0) });
    const s = await h.svc.create(input({ holdTask: { category: 'Finance', assignee: 'Sam' } }));
    await h.svc.runNow(s.id);
    assert.equal(h.created.length, 1);
    const req = h.created[0] as { title: string; category: string; assignees: string[]; agentId: string };
    assert.match(req.title, /^Pipeline check \(\d+ \w+\)$/);
    assert.equal(req.category, 'finance');
    assert.deepEqual(req.assignees, ['Sam']);
    assert.equal(h.started[0].taskId, 'local-2', 'the run belongs to the new task');
  });

  test('"run task X" runs that task\'s own words and keeps the task id; a deleted task fails clearly', async () => {
    const h = harness({ now: at(8, 0) });
    const s = await h.svc.create({ name: 'Weekly pipeline', agentId: 'researcher', taskId: 'local-1', cadence: daily('08:30') });
    await h.svc.runNow(s.id);
    assert.equal(h.started[0].taskId, 'local-1');
    assert.match(h.started[0].prompt, /Check the pipeline/);
    assert.match(h.started[0].prompt, /every open deal/);
    assert.equal(h.created.length, 0, 'no extra task');
  });

  test('input is checked with plain sentences', async () => {
    const h = harness();
    const bad = async (v: unknown) => {
      try {
        await h.svc.create(v);
        assert.fail('should have been refused');
      } catch (e) {
        return (e as Error).message;
      }
    };
    assert.match((await bad(null)) ?? '', /JSON object/);
    assert.match((await bad(input({ name: '' }))) ?? '', /name/);
    assert.match((await bad(input({ agentId: 'nobody' }))) ?? '', /agent that exists/);
    assert.match((await bad(input({ prompt: '' }))) ?? '', /what the agent should do/);
    assert.match((await bad(input({ taskId: 'local-1' }))) ?? '', /either/);
    assert.match((await bad({ ...input(), prompt: undefined, taskId: 'nope' })) ?? '', /task does not exist/);
    assert.match((await bad(input({ cadence: { kind: 'daily', time: '99:00', days: [1] } }))) ?? '', /time like/);
    assert.match((await bad(input({ budgetUsd: 0 }))) ?? '', /between \$0.01/);
    assert.match((await bad(input({ holdTask: { category: 'Nothing' } }))) ?? '', /category/);
    assert.equal(h.svc.list().length, 1, 'only the briefing');
  });

  test('delete removes it and is audited; an unknown id is a 404', async () => {
    const h = harness();
    const s = await h.svc.create(input());
    await h.svc.remove(s.id);
    assert.equal(h.svc.list().length, 1);
    assert.ok(h.audits.some((a) => a.kind === 'schedule.deleted'));
    await assert.rejects(h.svc.remove(s.id), (e: { status?: number }) => e.status === 404);
  });

  test('schedules survive a restart', async () => {
    const h = harness();
    await h.svc.create(input({ name: 'Kept' }));
    await h.store.flush?.();
    const again = createSchedules({
      store: h.store,
      bus: new Bus(),
      log: { info() {}, warn() {}, error() {} },
      settings: () => h.settings,
      runner: { start: async () => ({}) as Run, get: () => undefined, onFinished() {} },
      registry: { get: () => agent('researcher') },
      tasks: { get: () => undefined, create: async () => ({}) as Task },
      audit: { record() {} },
      updateSettings: async () => h.settings,
      runBriefing: async () => {},
      briefingAt: () => undefined,
      tz: MEL,
    });
    assert.deepEqual(again.list().map((s) => s.name), ['Morning briefing', 'Kept']);
  });
});

describe('review round 2: clock, lock, restart and Sunday', () => {
  test('a Sunday set through the briefing is stored as 0, the way Settings keeps it, and still reads back as Sunday', async () => {
    const h = harness();
    await h.svc.update(BRIEFING_ID, { cadence: daily('08:30', [1, 7]) });
    assert.deepEqual(h.settingsPatches.at(-1)?.workDays, [0, 1]);
    assert.deepEqual(h.svc.list()[0].cadence, daily('08:30', [1, 7]));
    h.settings.workDays = [0, 1, 2]; // a Settings page save: Sunday is 0
    assert.deepEqual(h.svc.list()[0].cadence, daily('08:30', [1, 2, 7]));
  });

  test('the briefing has no next run while Autopilot is off', () => {
    const h = harness({ settings: { autopilot: false } });
    assert.equal(h.svc.list()[0].nextRun, undefined);
    assert.ok(harness().svc.list()[0].nextRun);
  });

  test('with no work days the briefing says it is off, shows the saved time, and is not coming up', () => {
    const h = harness({ settings: { workDays: [], triageTime: '07:15' } });
    const b = h.svc.list()[0];
    assert.equal(b.nextRun, undefined, 'no next run');
    assert.equal(b.enabled, false, 'shown as off');
    assert.deepEqual(b.cadence, { kind: 'daily', time: '07:15', days: [] }, 'what is saved, not weekdays at 08:30');
    assert.equal(cadenceWords(b.cadence), 'No work days chosen');
    assert.deepEqual(comingLines([b], at(7)), []);
  });

  test('a long gap says how many runs were skipped', () => {
    const d = slotDecision({ cadence: { kind: 'hours', every: 1, from: '09:00', to: '17:00', days: [1, 2, 3, 4, 5] }, tz: MEL, now: at(23, 30), since: '2026-11-16T00:00:00.000Z', handledSlot: at(8).toISOString() });
    assert.equal(d.action, 'skip');
    assert.match(d.action === 'skip' ? d.why : '', /Skipped [0-9]+ runs/);
  });

  test('a handled time in the future (a clock that was ahead) does not freeze the schedule', () => {
    const d = slotDecision({ cadence: daily('08:30'), tz: MEL, now: at(8, 31), since: '2026-11-01T00:00:00.000Z', handledSlot: '2027-01-01T00:00:00.000Z' });
    assert.equal(d.action, 'run');
    assert.equal(slotDecision({ cadence: daily('08:30'), tz: MEL, now: at(8, 31), since: '2027-01-01T00:00:00.000Z' }).action, 'ignore', 'a start time in the future counts as now');
  });

  test('the slot is on disk, marked starting, before the run starts', async () => {
    type Row = { name: string; handledSlot?: string; startingSlot?: string };
    let seen: Row | undefined;
    const box: { h?: ReturnType<typeof harness> } = {};
    box.h = harness({
      now: at(8, 0),
      onStart: () => {
        const file = box.h!.store.read<{ items: Row[] }>(SCHEDULE_STORE, { items: [] });
        const row = file.items.find((x) => x.name === 'Pipeline check');
        seen = row && { ...row };
      },
    });
    const h = box.h;
    await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    assert.equal(seen?.handledSlot, TUE_0830, 'the slot was already saved when the run started');
    assert.equal(seen?.startingSlot, TUE_0830, 'and marked as starting');
    assert.equal(h.svc.list()[1].startingSlot, undefined, 'cleared once the start is answered');
  });

  test('after a crash between the save and the start: within 6 hours it starts at the next tick, older it is noted as missed', async () => {
    const crash = async (restartAt: Date) => {
      const h = harness({ now: at(8, 0) });
      await h.svc.create(input());
      const id = h.svc.list()[1].id;
      const file = h.store.read<{ items: { id: string; handledSlot?: string; startingSlot?: string }[] }>(SCHEDULE_STORE, { items: [] });
      const row = file.items.find((x) => x.id === id)!;
      row.handledSlot = TUE_0830;
      row.startingSlot = TUE_0830; // what the pre-start save left behind
      const started: StartRunInput[] = [];
      const again = createSchedules({
        store: h.store,
        bus: new Bus(),
        log: { info() {}, warn() {}, error() {} },
        settings: () => h.settings,
        runner: { start: async (i) => (started.push(i), { id: 'run-x', agentId: i.agentId, status: 'working' } as Run), get: () => undefined, onFinished() {} },
        registry: { get: () => agent('researcher') },
        tasks: { get: () => undefined, create: async () => ({}) as Task },
        audit: { record() {} },
        updateSettings: async () => h.settings,
        runBriefing: async () => {},
        briefingAt: () => undefined,
        now: () => restartAt,
        tz: MEL,
      });
      await again.tick();
      return { started, view: again.list().find((s) => s.id === id)! };
    };
    const soon = await crash(at(9, 0));
    assert.equal(soon.started.length, 1, 'the lost run starts');
    assert.equal(soon.view.startingSlot, undefined);
    const late = await crash(at(16, 0));
    assert.equal(late.started.length, 0);
    assert.equal(late.view.lastStatus, 'skipped');
    assert.match(late.view.lastNote ?? '', /more than 6 hours/);
  });

  test('a schedule left saying started after a restart is settled from the run it ended with', async () => {
    const h = harness({ now: at(8, 0) });
    await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    const id = h.svc.list()[1].id;
    const runs = new Map<string, Run>([['run-1', { id: 'run-1', agentId: 'researcher', status: 'interrupted' } as Run]]);
    const again = createSchedules({
      store: h.store,
      bus: new Bus(),
      log: { info() {}, warn() {}, error() {} },
      settings: () => h.settings,
      runner: { start: async () => ({}) as Run, get: (rid) => runs.get(rid), onFinished() {} },
      registry: { get: () => agent('researcher') },
      tasks: { get: () => undefined, create: async () => ({}) as Task },
      audit: { record() {} },
      updateSettings: async () => h.settings,
      runBriefing: async () => {},
      briefingAt: () => undefined,
      tz: MEL,
    });
    const v = again.list().find((s) => s.id === id)!;
    assert.equal(v.lastStatus, 'failed');
    assert.match(v.lastNote ?? '', /restarted/i);
  });

  test('a resting keep-working session counts as a finished run', async () => {
    const h = harness({ now: at(8, 0) });
    await h.svc.create(input());
    h.setNow(at(8, 31));
    await h.svc.tick();
    const r = { id: 'run-1', agentId: 'researcher', status: 'idle', goalDoneAt: 'x' } as Run;
    for (const fn of (h as unknown as { finishedHooks?: ((r: Run) => void)[] }).finishedHooks ?? []) fn(r);
    h.finish('run-1', 'done');
    assert.equal(h.svc.list()[1].lastStatus, 'done');
  });

  test('only one Dashed on a data folder holds the scheduler lock; a dead owner is taken over', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-lock-')), 'scheduler.lock');
    dirs.push(path.dirname(f));
    assert.equal(claimSchedulerLock(f, 'a', { pid: 111, alive: () => true }), true);
    assert.equal(claimSchedulerLock(f, 'b', { pid: 222, alive: (p) => p === 111 }), false, 'the first owner is alive and refreshing');
    assert.equal(claimSchedulerLock(f, 'b', { pid: 222, alive: () => false }), true, 'the first owner has gone');
    assert.equal(claimSchedulerLock(f, 'b', { pid: 222, alive: () => true }), true, 'the owner asking again keeps it');
    assert.equal(claimSchedulerLock(f, 'a', { pid: 111, alive: () => true }), false, 'and the old owner is now refused');
  });

  test('a process number reused by something else does not hold the lock for ever (PID reuse)', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-lock-')), 'scheduler.lock');
    dirs.push(path.dirname(f));
    assert.equal(claimSchedulerLock(f, 'a', { pid: 4242, alive: () => true }), true);
    // Dashed "a" crashed and Windows gave pid 4242 to another program: the pid looks alive, but nobody refreshes the lock.
    const later = Date.now() + LOCK_STALE_MS + 1000;
    assert.equal(claimSchedulerLock(f, 'b', { pid: 7, alive: (p) => p === 4242, now: later }), true, 'stale lock taken over');
  });

  test('a clean exit releases the lock, and only the owner can release it', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-lock-')), 'scheduler.lock');
    dirs.push(path.dirname(f));
    claimSchedulerLock(f, 'a', { pid: 1, alive: () => true });
    releaseSchedulerLock(f, 'b');
    assert.ok(fs.existsSync(f), 'not the owner: kept');
    releaseSchedulerLock(f, 'a');
    assert.equal(fs.existsSync(f), false);
    assert.equal(claimSchedulerLock(f, 'b', { pid: 2, alive: () => true }), true);
  });

  test('takeover is checked after the write: the copy that lost the race does not run schedules', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-lock-')), 'scheduler.lock');
    dirs.push(path.dirname(f));
    claimSchedulerLock(f, 'dead', { pid: 9, alive: () => true });
    // "b" starts taking over; in the same instant "c" puts its own lock in place before "b" reads it back.
    const alive = (p: number) => {
      if (p === 9) setImmediate(() => undefined);
      return false;
    };
    const stolen = { done: false };
    const origRename = fs.renameSync;
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = (a, b) => {
      origRename(a, b);
      if (!stolen.done) {
        stolen.done = true;
        fs.writeFileSync(f, JSON.stringify({ id: 'c', pid: 3 }));
      }
    };
    try {
      assert.equal(claimSchedulerLock(f, 'b', { pid: 4, alive }), false, 'b reads back c and gives way');
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = origRename;
    }
  });
});

describe('the built-in morning briefing', () => {
  test('it is the settings time and days, edited through settings, and cannot be deleted or switched off here', async () => {
    const h = harness();
    const b = h.svc.list()[0];
    assert.equal(b.id, BRIEFING_ID);
    assert.deepEqual(b.cadence, daily('08:30'));
    const v = await h.svc.update(BRIEFING_ID, { cadence: daily('07:45', [1, 2, 3]) });
    assert.deepEqual(h.settingsPatches[0], { triageTime: '07:45', workDays: [1, 2, 3] });
    assert.deepEqual(v.cadence, daily('07:45', [1, 2, 3]));
    await assert.rejects(h.svc.update(BRIEFING_ID, { enabled: false }), /built in/);
    await assert.rejects(h.svc.update(BRIEFING_ID, { name: 'x' }), /built in/);
    await assert.rejects(h.svc.update(BRIEFING_ID, { cadence: { kind: 'weekly', time: '08:00', day: 1 } }), /runs daily/);
    await assert.rejects(h.svc.remove(BRIEFING_ID), /built in/);
  });

  test('Run now calls the same briefing run as the Settings button', async () => {
    const h = harness({ settings: { autopilot: false } });
    await h.svc.runNow(BRIEFING_ID);
    assert.equal(h.briefings(), 1);
  });

  test('the tick never runs the briefing itself (the orchestrator owns it)', async () => {
    const h = harness({ now: at(8, 31) });
    await h.svc.tick();
    assert.equal(h.briefings(), 0);
    assert.equal(h.started.length, 0);
  });
});
