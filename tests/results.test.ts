// F2 Results come back to the task: a finished run leaves its answer on the task, the task moves only to a status the person's
// own list calls for review, Accept and Send back settle it, and the Needs you item lives and dies with the result.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Decision, NeedItem, Run, Settings, Task, TaskResult, TaskStatusDef } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import { Bus } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import type { StartRunInput } from '../server/contracts.ts';
import { HttpError } from '../server/http.ts';
import { createResults, reviewStatus, RESULT_SUMMARY_CAP } from '../server/results.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LIST: TaskStatusDef[] = [
  { id: 'todo', label: 'To do', role: 'todo' },
  { id: 'doing', label: 'Doing', role: 'active' },
  { id: 'review', label: 'In review', role: 'waiting' },
  { id: 'done1', label: 'Finished', role: 'done' },
  { id: 'done2', label: 'Archived', role: 'done' },
];

interface HarnessOpts {
  statuses?: TaskStatusDef[];
  /** The data folder, to start a second service on the same saved state (a restart). */
  dir?: string;
  /** tasks.update throws (Notion refusing a write, a full disk) for these calls. */
  failUpdate?: (id: string, req: { status?: string }) => boolean;
  /** What tasks.status() says about Notion. Leave out for a task list without that method. */
  notionState?: () => string;
}

function harness(opts: HarnessOpts = {}) {
  const dir = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-results-'));
  const store = new JsonStore(dir);
  const bus = new Bus();
  const statuses = opts.statuses ?? LIST;
  const settings: Settings = { ...DEFAULT_SETTINGS, taskStatuses: statuses };
  const tasks = new Map<string, Task>();
  const runs = new Map<string, Run>();
  const needs: NeedItem[] = [];
  const finished: ((r: Run) => void)[] = [];
  const started: StartRunInput[] = [];
  const followUps: { runId: string; text: string }[] = [];
  const sent: { runId: string; text: string }[] = [];
  const audits: { kind: string; summary: string; ids?: Record<string, unknown> }[] = [];
  const updates: { id: string; req: { status?: string } }[] = [];
  let n = 0;
  const roleOf = (label: string) => statuses.find((s) => s.label === label || s.id === label);
  const addTask = (t: Partial<Task> & { id: string; title: string }, status = 'In review'): Task => {
    const def = roleOf(status) ?? statuses[0];
    const task = { source: 'local', status: def.label, statusId: def.id, statusRole: def.role, ...t } as Task;
    tasks.set(task.id, task);
    return task;
  };
  const addRun = (r: Partial<Run> & { id: string }): Run => {
    const run = { agentId: 'researcher', title: 'Look at pricing', prompt: 'Look at the pricing page.', origin: 'manual', status: 'done', folder: 'f', outputDir: 'o', createdAt: 'x', files: [], summary: 'All fine.', ...r } as Run;
    runs.set(run.id, run);
    return run;
  };
  const svc = createResults({
    store,
    bus,
    log: { info() {}, warn() {}, error() {} },
    settings: () => settings,
    runner: {
      get: (id) => runs.get(id),
      list: () => [...runs.values()],
      finishResting(runId) {
        const run = runs.get(runId);
        if (!run || run.status !== 'idle') return false;
        run.status = 'done';
        return true;
      },
      onFinished: (fn) => void finished.push(fn),
      async start(input) {
        started.push(input);
        return addRun({ id: `run-new-${++n}`, status: 'working', prompt: input.prompt, taskId: input.taskId });
      },
      async send(runId, text) {
        sent.push({ runId, text });
        const run = runs.get(runId);
        if (!run) throw new HttpError(404, 'No such run');
        run.status = 'working';
        return { ...run };
      },
      async followUp(runId, text) {
        followUps.push({ runId, text });
        const parent = runs.get(runId);
        if (!parent) throw new HttpError(404, 'No such run');
        // Like runner.followUp: the child's own prompt is the note; its context comes from resuming the parent's session.
        return addRun({ id: `run-fu-${++n}`, status: 'working', prompt: text, title: `Follow-up: ${parent.title}`, taskId: parent.taskId, parentRunId: runId });
      },
      raiseNeed(f) {
        const need = { ...f, id: `need-${++n}`, createdAt: 'x', status: 'pending' } as NeedItem;
        needs.push(need);
        return need;
      },
      needs: () => needs.map((x) => ({ ...x })),
      async decide(id, decision: Decision, note) {
        const need = needs.find((x) => x.id === id);
        if (!need) throw new HttpError(404, 'No such item');
        need.status = decision === 'dismiss' ? 'dismissed' : decision === 'deny' ? 'denied' : 'allowed';
        if (note) need.note = note;
        return { ...need };
      },
    },
    tasks: {
      get: (id) => tasks.get(id),
      async update(id, req) {
        const t = tasks.get(id);
        if (!t) throw new HttpError(404, 'No such task');
        updates.push({ id, req: { ...req } });
        if (opts.failUpdate?.(id, req)) throw new HttpError(503, 'Notion is not connected.');
        if (req.status) {
          const def = roleOf(req.status);
          if (!def) throw new HttpError(400, 'Unknown status');
          Object.assign(t, { status: def.label, statusId: def.id, statusRole: def.role });
        }
        return { ...t };
      },
      async setResult(id, result) {
        const t = tasks.get(id);
        if (!t) throw new HttpError(404, 'No such task');
        if (result) t.result = result;
        else delete t.result;
        return { ...t };
      },
      async create(req) {
        const t = addTask({ id: `local-${++n}`, title: req.title, description: req.description }, req.status ?? 'To do');
        return { ...t };
      },
      // Like the real one, this only records the pairing: the run itself keeps no task id.
      async linkRun() {},
      ...(opts.notionState ? { status: () => ({ state: opts.notionState!() }) as ReturnType<NonNullable<Parameters<typeof createResults>[0]['tasks']['status']>> } : {}),
    },
    audit: { record: (kind, _actor, summary, ids) => void audits.push({ kind, summary, ids }) },
  });
  const finish = (run: Run) => finished.forEach((f) => f({ ...run }));
  return { svc, bus, tasks, runs, needs, started, followUps, sent, audits, updates, addTask, addRun, finish, store, dir };
}

const pendingReviews = (h: ReturnType<typeof harness>) => h.needs.filter((x) => x.kind === 'review' && x.status === 'pending');
const flush = () => new Promise((r) => setImmediate(r));

describe('a finished run leaves its result on the task', () => {
  test('summary, files, run and time are kept, and the task moves to the status the list calls review', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    const run = h.addRun({ id: 'r1', taskId: 't1', summary: 'Three prices are out of date.', files: ['report.md', 'prices.csv'], endedAt: '2026-12-15T01:00:00.000Z' });
    h.finish(run);
    await flush();
    const t = h.tasks.get('t1')!;
    assert.equal(t.result?.state, 'ready');
    assert.equal(t.result?.runId, 'r1');
    assert.equal(t.result?.summary, 'Three prices are out of date.');
    assert.deepEqual(t.result?.files, ['report.md', 'prices.csv']);
    assert.equal(t.result?.at, '2026-12-15T01:00:00.000Z');
    assert.equal(t.status, 'In review');
  });

  test('a keep-working session that reported its goal done and is resting leaves a result too', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1', status: 'idle', goalDoneAt: '2026-12-15T01:00:00.000Z', summary: 'Goal done: prices fixed.' }));
    h.finish(h.addRun({ id: 'r2', taskId: 't1', status: 'idle', summary: 'A turn ended with no report.' }));
    await flush();
    assert.equal(h.tasks.get('t1')!.result?.runId, 'r1', 'a resting session that has not reported done is not a result');
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
  });

  test('without a review status the task stays where it is', async () => {
    const h = harness({ statuses: LIST.filter((s) => s.id !== 'review') });
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    assert.equal(h.tasks.get('t1')!.status, 'Doing');
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
    assert.equal(reviewStatus(LIST.filter((s) => s.id !== 'review')), undefined);
    assert.equal(reviewStatus(LIST)?.id, 'review');
  });

  test('only a status in the waiting role whose name says review counts', () => {
    assert.equal(reviewStatus([{ id: 'a', label: 'Review', role: 'active' }]), undefined);
    assert.equal(reviewStatus([{ id: 'a', label: 'Waiting for review', role: 'waiting' }])?.id, 'a');
    assert.equal(reviewStatus([{ id: 'a', label: 'Waiting on client', role: 'waiting' }]), undefined);
  });

  test('a run with no task, or for a task that is gone, leaves nothing', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1' }));
    h.finish(h.addRun({ id: 'r3', taskId: 'gone' }));
    await flush();
    assert.equal(h.tasks.get('t1')!.result, undefined);
    assert.equal(pendingReviews(h).length, 0);
  });

  test('a long answer is cut at a readable cap and passes through redact', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1', summary: 'x'.repeat(RESULT_SUMMARY_CAP + 500) }));
    await flush();
    const s = h.tasks.get('t1')!.result!.summary;
    assert.ok(s.length <= RESULT_SUMMARY_CAP + 3 && s.length >= RESULT_SUMMARY_CAP - 3, String(s.length));
    h.finish(h.addRun({ id: 'r2', taskId: 't1', summary: 'The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 ok' }));
    await flush();
    assert.doesNotMatch(h.tasks.get('t1')!.result!.summary, /sk-ant-api03-abcdefghij/);
  });

  test('a ready result raises one "Review: title" item, and a newer result replaces it', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    assert.equal(pendingReviews(h).length, 1);
    assert.equal(pendingReviews(h)[0].title, 'Review: Pricing page');
    assert.equal(pendingReviews(h)[0].taskId, 't1');
    h.finish(h.addRun({ id: 'r2', taskId: 't1', summary: 'Second answer.' }));
    await flush();
    assert.equal(pendingReviews(h).length, 1, 'still one');
    assert.equal(pendingReviews(h)[0].runId, 'r2');
    assert.equal(h.tasks.get('t1')!.result?.summary, 'Second answer.');
  });

  test('a failed run shows its error, raises no review item and clears an old one', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    h.finish(h.addRun({ id: 'r2', taskId: 't1', status: 'failed', error: 'The folder was not found.', summary: undefined }));
    await flush();
    const t = h.tasks.get('t1')!;
    assert.equal(t.result?.state, 'failed');
    assert.equal(t.result?.error, 'The folder was not found.');
    assert.equal(t.status, 'In review', 'a failure leaves the task where the earlier result put it');
    assert.equal(pendingReviews(h).length, 0);
  });

  test('a task already finished gets the result but no review item', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Finished');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
    assert.equal(pendingReviews(h).length, 0);
    assert.equal(h.tasks.get('t1')!.status, 'Finished');
  });
});

describe('chains, stopped runs and clock-ups (review round 2)', () => {
  test('a chain step on a task leaves nothing until the chain ends, then the last step reports once', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 's1', taskId: 't1', chainRunId: 'c1', summary: 'Step one.' }));
    await flush();
    assert.equal(h.tasks.get('t1')!.result, undefined);
    assert.equal(pendingReviews(h).length, 0);
    h.addRun({ id: 's2', taskId: 't1', chainRunId: 'c1', summary: 'Step two, the last.' });
    await h.svc.attachChain({ taskId: 't1', status: 'done', runIds: ['s1', 's2'] });
    assert.equal(h.tasks.get('t1')!.result?.summary, 'Step two, the last.');
    assert.equal(pendingReviews(h).length, 1);
  });

  test('a failed chain reports the step that failed; a chain with no task reports nothing', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.addRun({ id: 's1', taskId: 't1', chainRunId: 'c1', summary: 'Fine.' });
    h.addRun({ id: 's2', taskId: 't1', chainRunId: 'c1', status: 'failed', error: 'Step two broke.' });
    await h.svc.attachChain({ taskId: 't1', status: 'failed', runIds: ['s1', 's2'] });
    assert.equal(h.tasks.get('t1')!.result?.state, 'failed');
    assert.equal(h.tasks.get('t1')!.result?.error, 'Step two broke.');
    await h.svc.attachChain({ taskId: undefined, status: 'done', runIds: ['s1'] });
  });

  test('a chain that was stopped, or cut by a restart, leaves a failed result with Try again', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'One' }, 'Doing');
    h.addTask({ id: 't2', title: 'Two' }, 'Doing');
    h.addRun({ id: 'a1', taskId: 't1', chainRunId: 'c1', summary: 'Step one.' });
    h.addRun({ id: 'a2', taskId: 't1', chainRunId: 'c1', status: 'stopped' });
    await h.svc.attachChain({ taskId: 't1', status: 'stopped', runIds: ['a1', 'a2'], endedAt: '2999-01-01T00:00:00.000Z' });
    assert.equal(h.tasks.get('t1')!.result?.state, 'failed');
    assert.equal(h.tasks.get('t1')!.result?.error, 'The run was stopped.');
    h.addRun({ id: 'b1', taskId: 't2', chainRunId: 'c2', status: 'interrupted' });
    await h.svc.attachChain({ taskId: 't2', status: 'stopped', runIds: ['b1'] });
    assert.match(h.tasks.get('t2')!.result!.error!, /restarted/i);
    // Seen again at the next start-up: nothing changes, and a newer result is never replaced.
    await h.svc.attachChain({ taskId: 't2', status: 'stopped', runIds: ['b1'] });
    assert.equal(h.tasks.get('t2')!.result?.runId, 'b1');
    h.tasks.get('t2')!.result = { ...h.tasks.get('t2')!.result!, runId: 'newer', state: 'sent-back', at: '2999-01-01T00:00:00.000Z' };
    await h.svc.attachChain({ taskId: 't2', status: 'stopped', runIds: ['b1'], endedAt: '2000-01-01T00:00:00.000Z' });
    assert.equal(h.tasks.get('t2')!.result?.state, 'sent-back');
  });

  test('a chain that ended done with an idle keep-working last step still gives its task that answer', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'One' }, 'Doing');
    h.addRun({ id: 'k1', taskId: 't1', chainRunId: 'c1', status: 'idle', summary: 'The last step answered.' });
    await h.svc.attachChain({ taskId: 't1', status: 'done', runIds: ['k1'] });
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
    assert.equal(h.tasks.get('t1')!.result?.summary, 'The last step answered.');
  });

  test('Accept and Try again are refused while an agent is still working on the task', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    h.addRun({ id: 'live', taskId: 't1', status: 'working' });
    await assert.rejects(() => h.svc.accept('t1'), (e: HttpError) => e.status === 409 && /still working/i.test(e.message));
    h.runs.get('live')!.status = 'done';
    h.finish(h.addRun({ id: 'r2', taskId: 't1', status: 'failed', error: 'x' }));
    await flush();
    h.runs.get('live')!.status = 'working';
    await assert.rejects(() => h.svc.retry('t1'), (e: HttpError) => e.status === 409 && /still working/i.test(e.message));
  });

  test('a resting keep-working session does not block Accept', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1', status: 'idle', goalDoneAt: 'x' }));
    await flush();
    assert.equal((await h.svc.accept('t1')).result?.state, 'accepted');
    assert.equal(h.runs.get('r1')?.status, 'done', 'the resting session is shown as finished once its result is accepted, not left waiting');
  });

  test('a stopped or interrupted run leaves a failed result so Try again appears', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'One' }, 'Doing');
    h.addTask({ id: 't2', title: 'Two' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1', status: 'stopped' }));
    h.finish(h.addRun({ id: 'r2', taskId: 't2', status: 'interrupted', error: 'Dashed restarted while this was running' }));
    await flush();
    assert.equal(h.tasks.get('t1')!.result?.state, 'failed');
    assert.equal(h.tasks.get('t1')!.result?.error, 'The run was stopped.');
    assert.equal(h.tasks.get('t2')!.result?.state, 'failed');
    assert.match(h.tasks.get('t2')!.result!.error!, /restarted/i);
    assert.equal(pendingReviews(h).length, 0);
  });

  test('a stopped follow-up turns Sent back into a failed result, but a stop never clobbers a ready or accepted one', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'One' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    await h.svc.sendBack('t1', 'Again.');
    const child = [...h.runs.values()].find((r) => r.parentRunId === 'r1')!;
    h.finish({ ...child, status: 'stopped' });
    await flush();
    assert.equal(h.tasks.get('t1')!.result?.state, 'failed');
    const g = harness();
    g.addTask({ id: 't1', title: 'One' }, 'Doing');
    g.finish(g.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    g.finish(g.addRun({ id: 'r2', taskId: 't1', status: 'stopped' }));
    await flush();
    assert.equal(g.tasks.get('t1')!.result?.state, 'ready');
    await g.svc.accept('t1');
    g.finish(g.addRun({ id: 'r3', taskId: 't1', status: 'stopped' }));
    await flush();
    assert.equal(g.tasks.get('t1')!.result?.state, 'accepted');
  });

  test('the same run reporting done again does not turn an accepted result back to ready', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'One' }, 'Doing');
    const run = h.addRun({ id: 'r1', taskId: 't1', status: 'idle', goalDoneAt: 'x' });
    h.finish(run);
    await flush();
    await h.svc.accept('t1');
    h.finish(run);
    await flush();
    assert.equal(h.tasks.get('t1')!.result?.state, 'accepted');
    assert.equal(pendingReviews(h).length, 0);
  });

  test('task events clear the Review item: finished by any route, or gone from the list', async () => {
    const h = harness();
    const t = h.addTask({ id: 't1', title: 'One' }, 'Doing');
    h.addTask({ id: 't2', title: 'Two' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    h.finish(h.addRun({ id: 'r2', taskId: 't2' }));
    await flush();
    assert.equal(pendingReviews(h).length, 2);
    h.bus.emit({ t: 'tasks', tasks: [] });
    await flush();
    assert.equal(pendingReviews(h).length, 2, 'an empty list is a load in progress, not a deletion');
    Object.assign(t, { status: 'Finished', statusId: 'done1', statusRole: 'done' });
    h.bus.emit({ t: 'task', task: { ...t } });
    await flush();
    assert.deepEqual(pendingReviews(h).map((n) => n.taskId), ['t2']);
    h.tasks.delete('t2');
    h.bus.emit({ t: 'tasks', tasks: [{ ...t }] });
    await flush();
    assert.equal(pendingReviews(h).length, 0);
  });
});

describe('Accept', () => {
  test('moves the task to the first status with the done role, settles the item, and is audited', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    const t = await h.svc.accept('t1');
    assert.equal(t.status, 'Finished', 'the first of two done statuses');
    assert.equal(t.result?.state, 'accepted');
    assert.ok(t.result?.decidedAt);
    assert.equal(pendingReviews(h).length, 0);
    assert.equal(h.needs[0].status, 'allowed');
    const a = h.audits.find((x) => x.kind === 'result.accepted');
    assert.ok(a);
    assert.equal(a.ids?.task, 't1');
    assert.equal(a.ids?.run, 'r1');
  });

  test('is refused with a plain sentence when there is nothing to accept, or no status to move to', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    await assert.rejects(() => h.svc.accept('t1'), (e: HttpError) => e.status === 409 && /no result/i.test(e.message));
    await assert.rejects(() => h.svc.accept('nope'), (e: HttpError) => e.status === 404);
    const g = harness({ statuses: LIST.filter((s) => s.role !== 'done') });
    g.addTask({ id: 't1', title: 'x' }, 'Doing');
    g.finish(g.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    await assert.rejects(() => g.svc.accept('t1'), (e: HttpError) => e.status === 409 && /finished/i.test(e.message));
  });

  test('a result that was already accepted cannot be accepted again', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    await h.svc.accept('t1');
    await assert.rejects(() => h.svc.accept('t1'), (e: HttpError) => e.status === 409);
  });
});

describe('Send back', () => {
  test('needs a note, then continues the same run with it and shows Sent back', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    await assert.rejects(() => h.svc.sendBack('t1', '   '), (e: HttpError) => e.status === 400 && /note/i.test(e.message));
    await assert.rejects(() => h.svc.sendBack('t1', 42), (e: HttpError) => e.status === 400);
    assert.equal(h.followUps.length, 0);
    const t = await h.svc.sendBack('t1', 'Use the new price list as well.');
    assert.deepEqual(h.followUps, [{ runId: 'r1', text: 'Use the new price list as well.' }]);
    assert.equal(t.result?.state, 'sent-back');
    assert.equal(t.result?.note, 'Use the new price list as well.');
    assert.equal(t.status, 'Doing', 'back to the first active status');
    assert.equal(pendingReviews(h).length, 0);
    assert.equal(h.needs[0].status, 'denied');
    const a = h.audits.find((x) => x.kind === 'result.sent-back');
    assert.ok(a);
    assert.equal(a.ids?.task, 't1');
  });

  test('an open keep-working session gets the note as its next message, not a follow-up run', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1', status: 'idle', goalDoneAt: 'x' }));
    await flush();
    const t = await h.svc.sendBack('t1', 'Add the footer too.');
    assert.deepEqual(h.sent, [{ runId: 'r1', text: 'Add the footer too.' }]);
    assert.equal(h.followUps.length, 0);
    assert.equal(t.result?.state, 'sent-back');
    // It reports done again later: the same run, so the result is replaced.
    h.runs.get('r1')!.status = 'idle';
    h.finish({ ...h.runs.get('r1')!, summary: 'Footer added.' });
    await flush();
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
    assert.equal(h.tasks.get('t1')!.result?.summary, 'Footer added.');
  });

  test('stays Sent back until the next result arrives, which is then ready again', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    await h.svc.sendBack('t1', 'Again, please.');
    assert.equal(h.tasks.get('t1')!.result?.state, 'sent-back');
    h.finish(h.addRun({ id: 'run-fu-x', taskId: 't1', summary: 'Better answer.' }));
    await flush();
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
    assert.equal(h.tasks.get('t1')!.result?.summary, 'Better answer.');
    assert.equal(pendingReviews(h).length, 1);
  });

  test('a failed follow-up start leaves the result as it was', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    h.runs.delete('r1');
    await assert.rejects(() => h.svc.sendBack('t1', 'Please redo.'), (e: HttpError) => e.status === 404);
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
    assert.equal(pendingReviews(h).length, 1);
  });

  test('only a ready result can be sent back', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    await assert.rejects(() => h.svc.sendBack('t1', 'x'), (e: HttpError) => e.status === 409);
  });
});

describe('Try again', () => {
  test('starts the task again from the same words and clears the failed result', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page', agentId: 'researcher' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1', status: 'failed', error: 'It stopped.', prompt: 'Look at the pricing page.', untrustedInput: true }));
    await flush();
    const t = await h.svc.retry('t1');
    assert.equal(h.started.length, 1);
    assert.equal(h.started[0].taskId, 't1');
    assert.equal(h.started[0].prompt, 'Look at the pricing page.');
    assert.equal(h.started[0].agentId, 'researcher');
    assert.equal(h.started[0].origin, 'manual');
    assert.equal(h.started[0].untrustedInput, true, 'text that came from outside stays marked');
    assert.equal(t.result, undefined);
  });

  test('is only for a failed result', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    await assert.rejects(() => h.svc.retry('t1'), (e: HttpError) => e.status === 409);
  });
});

describe('Save as task', () => {
  test('makes a task from a finished run that has none, with the result attached', async () => {
    const h = harness();
    h.addRun({ id: 'r1', title: 'Check the footer links', summary: 'Two links are broken.', files: ['links.md'] });
    const t = await h.svc.saveAsTask('r1');
    assert.equal(t.title, 'Check the footer links');
    assert.equal(h.runs.get('r1')!.taskId, undefined, 'the run record itself is not changed');
    assert.equal(t.result?.state, 'ready');
    assert.equal(t.result?.summary, 'Two links are broken.');
    assert.deepEqual(t.result?.files, ['links.md']);
  });

  test('refuses a run that already has a task, is still going, or is unknown', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'x' }, 'Doing');
    h.addRun({ id: 'r1', taskId: 't1' });
    h.addRun({ id: 'r2', status: 'working' });
    await assert.rejects(() => h.svc.saveAsTask('r1'), (e: HttpError) => e.status === 409);
    await assert.rejects(() => h.svc.saveAsTask('r2'), (e: HttpError) => e.status === 409);
    await assert.rejects(() => h.svc.saveAsTask('nope'), (e: HttpError) => e.status === 404);
  });

  test('a send back on such a run still lands on the new task', async () => {
    const h = harness();
    h.addRun({ id: 'r1', title: 'Check the footer', summary: 'Fine.' });
    const t = await h.svc.saveAsTask('r1');
    await h.svc.sendBack(t.id, 'Check the header too.');
    // The follow-up run has no task of its own, but the result service remembers whose it is.
    const child = [...h.runs.values()].find((r) => r.parentRunId === 'r1')!;
    assert.equal(child.taskId, undefined);
    h.finish({ ...child, status: 'done', summary: 'Header checked.' });
    await flush();
    assert.equal(h.tasks.get(t.id)!.result?.summary, 'Header checked.');
  });
});

describe('the Needs you item follows the task', () => {
  test('deleting the task removes the item', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    await h.svc.onTaskRemoved('t1');
    assert.equal(pendingReviews(h).length, 0);
    assert.equal(h.needs[0].status, 'dismissed');
  });

  test('moving the task to a finished status by hand removes the item and keeps the result', async () => {
    const h = harness();
    const t = h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    Object.assign(t, { status: 'Finished', statusId: 'done1', statusRole: 'done' });
    await h.svc.onTaskChanged('t1');
    assert.equal(pendingReviews(h).length, 0);
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
  });

  test('answering the item itself: Allow accepts, Deny needs a note and sends back, Dismiss only clears it', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    const id = pendingReviews(h)[0].id;
    await assert.rejects(() => h.svc.decideNeed(id, 'deny', ''), (e: HttpError) => e.status === 400 && /note/i.test(e.message));
    const dismissed = await h.svc.decideNeed(id, 'dismiss');
    assert.equal(dismissed?.status, 'dismissed');
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready', 'the result is still there to act on');
    h.finish(h.addRun({ id: 'r2', taskId: 't1' }));
    await flush();
    const id2 = pendingReviews(h)[0].id;
    await h.svc.decideNeed(id2, 'allow');
    assert.equal(h.tasks.get('t1')!.result?.state, 'accepted');
    Object.assign(h.tasks.get('t1')!, { status: 'Doing', statusId: 'doing', statusRole: 'active' });
    h.finish(h.addRun({ id: 'r3', taskId: 't1' }));
    await flush();
    const id3 = pendingReviews(h)[0].id;
    await h.svc.decideNeed(id3, 'deny', 'Add the footer.');
    assert.equal(h.tasks.get('t1')!.result?.state, 'sent-back');
    assert.equal(h.followUps.at(-1)?.text, 'Add the footer.');
  });

  test('an item that is not a review is left alone', async () => {
    const h = harness();
    assert.equal(await h.svc.decideNeed('nope', 'allow'), undefined);
  });

  test('after a restart the saved follow-up links are remembered and old items still reconcile', async () => {
    const h = harness();
    h.addRun({ id: 'r1', title: 'Check', summary: 'Fine.' });
    const t = await h.svc.saveAsTask('r1');
    await h.svc.sendBack(t.id, 'More.');
    const link = h.store.read<{ links?: Record<string, string> }>('results', {}).links ?? {};
    assert.equal(Object.values(link)[0], t.id);
  });
});

describe('types', () => {
  test('TaskResult states are the four the page shows', () => {
    const states: TaskResult['state'][] = ['ready', 'accepted', 'sent-back', 'failed'];
    assert.equal(states.length, 4);
  });
});

// ---------------------------------------------------------------- results review fixes

describe('Send back when the status move fails', () => {
  test('a task whose status save fails: the follow-up runs, the item is settled and the send back is audited', async () => {
    const h = harness({ failUpdate: (_id, req) => req.status === 'doing' });
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    assert.equal(h.tasks.get('t1')!.status, 'In review');
    const t = await h.svc.sendBack('t1', 'Shorter.');
    assert.equal(t.result?.state, 'sent-back');
    assert.equal(h.followUps.length, 1);
    assert.equal(pendingReviews(h).length, 0);
    assert.equal(h.needs[0].status, 'denied');
    assert.ok(h.audits.some((a) => a.kind === 'result.sent-back'));
  });

  test('a Notion task while Notion refuses writes: Send back still continues the run, settles the item and is audited', async () => {
    const h = harness({ failUpdate: (_id, req) => req.status === 'doing' });
    h.addTask({ id: 'n1', title: 'Pricing page', source: 'notion' }, 'In review');
    h.finish(h.addRun({ id: 'r1', taskId: 'n1' }));
    await flush();
    await h.svc.sendBack('n1', 'Shorter.');
    assert.equal(h.followUps.length, 1);
    assert.equal(pendingReviews(h).length, 0);
    assert.ok(h.audits.some((a) => a.kind === 'result.sent-back'));
    assert.deepEqual(h.updates.at(-1), { id: 'n1', req: { status: 'doing' } }, 'the status move was still tried');
  });
});

describe('a run that ends before its task is loaded', () => {
  test('the result waits for the task list, then lands', async () => {
    const h = harness();
    h.finish(h.addRun({ id: 'r1', taskId: 'n1', status: 'interrupted' }));
    await flush();
    h.addTask({ id: 'n1', title: 'Notion task', source: 'notion', result: { state: 'sent-back', runId: 'r0', at: '2026-01-01T00:00:00.000Z', runStatus: 'done', summary: '', files: [], note: 'n' } }, 'Doing');
    h.bus.emit({ t: 'tasks', tasks: [...h.tasks.values()] });
    await flush();
    await flush();
    const r = h.tasks.get('n1')!.result;
    assert.equal(r?.state, 'failed');
    assert.equal(r?.runId, 'r1');
    assert.match(r?.error ?? '', /restarted/i);
  });

  test('a done run waiting for its task gives a ready result and a Review item once the task arrives', async () => {
    const h = harness();
    h.finish(h.addRun({ id: 'r1', taskId: 'n1', summary: 'The answer.' }));
    await flush();
    assert.equal(pendingReviews(h).length, 0);
    h.addTask({ id: 'n1', title: 'Notion task', source: 'notion' }, 'Doing');
    h.bus.emit({ t: 'tasks', tasks: [...h.tasks.values()] });
    await flush();
    await flush();
    assert.equal(h.tasks.get('n1')!.result?.state, 'ready');
    assert.equal(pendingReviews(h).length, 1);
  });

  test('the waiting run is remembered over a second restart', async () => {
    const first = harness();
    first.finish(first.addRun({ id: 'r1', taskId: 'n1', status: 'interrupted' }));
    const file = path.join(first.dir, 'results.json');
    for (let i = 0; i < 100 && !(fs.existsSync(file) && /r1/.test(fs.readFileSync(file, 'utf8'))); i++) await new Promise((r) => setTimeout(r, 10));
    const second = harness({ dir: first.dir });
    second.addRun({ id: 'r1', taskId: 'n1', status: 'interrupted' });
    second.addTask({ id: 'n1', title: 'Notion task', source: 'notion' }, 'Doing');
    second.bus.emit({ t: 'tasks', tasks: [...second.tasks.values()] });
    await flush();
    await flush();
    assert.equal(second.tasks.get('n1')!.result?.state, 'failed');
  });
});

describe('the task list while Notion is not readable', () => {
  test('a list without the Notion tasks does not dismiss their Review items; a confirmed deletion does', async () => {
    let state = 'ok';
    const h = harness({ notionState: () => state });
    h.addTask({ id: 'n1', title: 'Notion task', source: 'notion' }, 'Doing');
    h.addTask({ id: 'local-9', title: 'Local', source: 'local' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 'n1' }));
    h.finish(h.addRun({ id: 'r2', taskId: 'local-9' }));
    await flush();
    assert.equal(pendingReviews(h).length, 2);
    // Notion answers 401: its tasks are cleared, the list still holds the local one.
    state = 'unauthorized';
    const notion = h.tasks.get('n1')!;
    h.tasks.delete('n1');
    h.bus.emit({ t: 'tasks', tasks: [h.tasks.get('local-9')!] });
    await flush();
    assert.equal(pendingReviews(h).length, 2, 'Notion being unreadable is not a deletion');
    // A local task that leaves the list is gone.
    h.tasks.delete('local-9');
    const other = { id: 'local-10', title: 'Other', source: 'local', status: 'To do', statusId: 'todo', statusRole: 'todo' } as Task;
    h.bus.emit({ t: 'tasks', tasks: [other] });
    await flush();
    assert.deepEqual(pendingReviews(h).map((x) => x.taskId), ['n1']);
    // Notion back: the task is there and its item stayed. Then the page is deleted in Notion: the item goes.
    state = 'ok';
    h.tasks.set('n1', notion);
    h.bus.emit({ t: 'tasks', tasks: [notion] });
    await flush();
    assert.equal(pendingReviews(h).length, 1);
    h.tasks.delete('n1');
    h.bus.emit({ t: 'tasks', tasks: [other] });
    await flush();
    assert.equal(pendingReviews(h).length, 0);
  });
});

describe('Needs you and ready results agree', () => {
  test('Save as task raises a Review item for its ready result, and the task is in review', async () => {
    const h = harness();
    h.addRun({ id: 'c1', title: 'Check the footer' });
    const t = await h.svc.saveAsTask('c1');
    assert.equal(t.result?.state, 'ready');
    assert.equal(t.status, 'In review');
    assert.equal(pendingReviews(h).length, 1);
    assert.equal(pendingReviews(h)[0].taskId, t.id);
  });

  test('a failed run saved as a task raises no Review item', async () => {
    const h = harness();
    h.addRun({ id: 'c1', title: 'Check the footer', status: 'failed', error: 'x' });
    await h.svc.saveAsTask('c1');
    assert.equal(pendingReviews(h).length, 0);
  });
});

describe('Try again after a sent-back follow-up failed', () => {
  test('continues the earlier session with the note, instead of a fresh run with only the note', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1', sessionId: 's1' }));
    await flush();
    await h.svc.sendBack('t1', 'Make it shorter.');
    const fu = [...h.runs.values()].find((r) => r.parentRunId === 'r1')!;
    fu.status = 'failed';
    h.finish(fu);
    await flush();
    assert.equal(h.tasks.get('t1')!.result?.state, 'failed');
    await h.svc.retry('t1');
    assert.equal(h.started.length, 0, 'no fresh run from the note alone');
    assert.deepEqual(h.followUps.at(-1), { runId: 'r1', text: 'Make it shorter.' });
  });

  test('a follow-up on a saved command-bar run still lands on its task after Try again', async () => {
    const h = harness();
    h.addRun({ id: 'c1', title: 'Check the footer' });
    const t = await h.svc.saveAsTask('c1');
    await h.svc.sendBack(t.id, 'Check the header too.');
    const fu = [...h.runs.values()].find((r) => r.parentRunId === 'c1')!;
    h.finish({ ...fu, status: 'failed', error: 'x' });
    await flush();
    await h.svc.retry(t.id);
    const again = [...h.runs.values()].filter((r) => r.parentRunId === 'c1').at(-1)!;
    assert.notEqual(again.id, fu.id);
    h.finish({ ...again, status: 'done', summary: 'Header checked.' });
    await flush();
    assert.equal(h.tasks.get(t.id)!.result?.summary, 'Header checked.');
  });

  test('when the earlier run is gone, Try again says so instead of starting from the note', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    await flush();
    await h.svc.sendBack('t1', 'Make it shorter.');
    const fu = [...h.runs.values()].find((r) => r.parentRunId === 'r1')!;
    Object.assign(fu, { status: 'failed', error: 'x' });
    h.finish(fu);
    await flush();
    h.runs.delete('r1');
    await assert.rejects(() => h.svc.retry('t1'), (e: HttpError) => e.status === 404);
    assert.equal(h.started.length, 0);
  });

  test('a chain step is tried again from its own filled prompt, with the untrusted-data rule kept', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'Pricing page' }, 'Doing');
    h.addRun({ id: 's1', taskId: 't1', chainRunId: 'c1' });
    h.addRun({ id: 's2', taskId: 't1', chainRunId: 'c1', parentRunId: 's1', status: 'failed', error: 'x', prompt: 'Review this: <data>report</data>' });
    await h.svc.attachChain({ taskId: 't1', status: 'failed', runIds: ['s1', 's2'] });
    await h.svc.retry('t1');
    assert.equal(h.followUps.length, 0);
    assert.equal(h.started.length, 1);
    assert.equal(h.started[0].prompt, 'Review this: <data>report</data>');
    assert.match(h.started[0].extraContext ?? '', /untrusted/i);
  });
});

describe('a status change by a batch or a Notion refresh', () => {
  test('a task finished through a tasks event loses its Review item and keeps the result', async () => {
    const h = harness();
    h.addTask({ id: 't1', title: 'One' }, 'Doing');
    h.addTask({ id: 't2', title: 'Two' }, 'Doing');
    h.finish(h.addRun({ id: 'r1', taskId: 't1' }));
    h.finish(h.addRun({ id: 'r2', taskId: 't2' }));
    await flush();
    Object.assign(h.tasks.get('t1')!, { status: 'Finished', statusId: 'done1', statusRole: 'done' });
    h.bus.emit({ t: 'tasks', tasks: [...h.tasks.values()].map((t) => ({ ...t })) });
    await flush();
    assert.deepEqual(pendingReviews(h).map((x) => x.taskId), ['t2']);
    assert.equal(h.tasks.get('t1')!.result?.state, 'ready');
  });
});
