// OPS-06: the audit hooks that sit around the task list, the agent list, the event bus and the backup service.
// Run: npx tsx --test tests/audit-wire.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAudit, runAs } from '../server/audit.ts';
import { auditAgents, auditBus, auditTasks, createBackupService } from '../server/audit-wire.ts';
import type { ServerEvent } from '../shared/api.ts';
import { buildReport } from '../shared/reports.ts';
import { DEFAULT_TASK_STATUSES } from '../shared/tasks.ts';

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-aw-'));
  return { dir, audit: createAudit({ dir: path.join(dir, 'audit') }), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('tasks: create, update and remove are recorded with the actor, only after they worked', async () => {
  const s = scratch();
  try {
    const list = new Map<string, { id: string; title: string }>();
    const raw = {
      list: () => [...list.values()],
      get: (id: string) => list.get(id),
      async create(req: { title: string }) {
        const t = { id: 't1', title: req.title };
        list.set(t.id, t);
        return t;
      },
      async update(id: string, req: Record<string, unknown>) {
        if (!list.has(id)) throw new Error('nope');
        return { ...list.get(id)!, ...req };
      },
      async remove(id: string) {
        list.delete(id);
        return { id, where: 'local' as const };
      },
      other: () => 'untouched',
    };
    const tasks = auditTasks(raw as never, s.audit) as unknown as typeof raw;
    assert.equal(tasks.other(), 'untouched');
    await runAs('you', () => tasks.create({ title: 'Ship it' }));
    await runAs('fixer', () => tasks.update('t1', { status: 'Done', title: 'Ship it now' }));
    await assert.rejects(() => tasks.update('missing', { status: 'x' }));
    await runAs('you', () => tasks.remove('t1'));
    const events = await s.audit.read();
    assert.deepEqual(events.map((e) => e.kind), ['task.deleted', 'task.updated', 'task.created']);
    assert.deepEqual(events.map((e) => e.actor), ['you', 'fixer', 'you']);
    assert.match(events[1].summary, /status, title|title, status/);
    assert.equal(events[2].ids?.task, 't1');
    assert.match(events[0].summary, /Ship it now|Ship it/);
  } finally {
    s.done();
  }
});

test('tasks: a status batch (the Chief of Staff Apply) is recorded per task that moved, and the weekly report counts it', async () => {
  const s = scratch();
  try {
    const list = new Map<string, { id: string; title: string; status: string }>([
      ['t1', { id: 't1', title: 'Website refresh', status: 'In Progress' }],
      ['t2', { id: 't2', title: 'Data sources', status: 'Testing' }],
      ['t3', { id: 't3', title: 'Already there', status: 'Completed' }],
      ['t4', { id: 't4', title: 'Refused', status: 'In Progress' }],
    ]);
    const raw = {
      get: (id: string) => list.get(id),
      async applyStatuses(items: { taskId: string; to: string }[]) {
        let ok = 0;
        const failed: string[] = [];
        for (const i of items) {
          if (i.taskId === 't4') failed.push(i.taskId);
          else (list.get(i.taskId)!.status = i.to), ok++;
        }
        return { ok, failed };
      },
    };
    const tasks = auditTasks(raw as never, s.audit) as unknown as typeof raw;
    const res = await runAs('you', () =>
      tasks.applyStatuses([
        { taskId: 't1', to: 'Completed' },
        { taskId: 't2', to: 'On Hold' },
        { taskId: 't3', to: 'Completed' },
        { taskId: 't4', to: 'Completed' },
      ]),
    );
    assert.deepEqual(res, { ok: 3, failed: ['t4'] });
    const events = await s.audit.read();
    assert.deepEqual(events.map((e) => [e.kind, e.actor, e.ids?.task, e.data?.status]).sort(), [
      ['task.updated', 'you', 't1', 'Completed'],
      ['task.updated', 'you', 't2', 'On Hold'],
    ]);
    const report = buildReport({ events, runs: [], agents: [], statuses: DEFAULT_TASK_STATUSES, from: new Date(0), to: new Date(Date.now() + 60_000), kind: 'manual' });
    assert.equal(report.tasksFinished, 1);
  } finally {
    s.done();
  }
});

test('agents: create, update and remove are recorded', async () => {
  const s = scratch();
  try {
    const raw = {
      get: (id: string) => ({ id, name: `Agent ${id}` }),
      async create(i: { name: string }) {
        return { id: 'a1', name: i.name };
      },
      async update(id: string, _patch?: unknown) {
        return { id, name: 'Renamed' };
      },
      async remove(_id?: string) {},
    };
    const agents = auditAgents(raw as never, s.audit) as unknown as typeof raw;
    await runAs('you', async () => {
      await agents.create({ name: 'Fixer' });
      await agents.update('a1', { name: 'Renamed' });
      await agents.remove('a1');
    });
    const events = await s.audit.read();
    assert.deepEqual(events.map((e) => e.kind), ['agent.deleted', 'agent.updated', 'agent.created']);
    assert.ok(events.every((e) => e.actor === 'you' && e.ids?.agent === 'a1'));
  } finally {
    s.done();
  }
});

test('bus: runs, approvals and arriving requests are recorded once each', async () => {
  const s = scratch();
  try {
    let handler: (e: ServerEvent) => void = () => undefined;
    const bus = { on: (fn: (e: ServerEvent) => void) => ((handler = fn), () => undefined) };
    const run = (status: string, extra: object = {}) => ({ t: 'run', run: { id: 'r1', agentId: 'fixer', title: 'Fix the thing', origin: 'manual', status, ...extra } }) as unknown as ServerEvent;
    const need = (status: string) => ({ t: 'need', need: { id: 'n1', kind: 'tool', status, title: 'Fixer wants to edit a.ts', agentId: 'fixer', runId: 'r1' } }) as unknown as ServerEvent;
    auditBus(bus as never, s.audit, { runs: [{ id: 'old', status: 'working' } as never, { id: 'older', status: 'done' } as never], needs: [] });
    handler(run('queued'));
    handler(run('starting'));
    handler(run('working'));
    handler(run('done', { costUsd: 0.12, durationMs: 4000 }));
    handler(run('done'));
    handler(run('interrupted', { id: 'old' }));
    handler(run('done', { id: 'older' })); // already finished before this start: not recorded again
    handler(need('pending'));
    runAs('you', () => handler(need('allowed')));
    handler(need('allowed'));
    handler({ t: 'request', arrived: true, request: { ref: 'REQ-0007', title: 'Reset my password', name: 'Pat', email: 'pat@example.com' } } as unknown as ServerEvent);
    handler({ t: 'request', request: { ref: 'REQ-0007', title: 'again' } } as unknown as ServerEvent);
    const events = await s.audit.read({ limit: 50 });
    const kinds = events.map((e) => e.kind).reverse();
    assert.deepEqual(kinds, ['run.started', 'run.finished', 'run.finished', 'approval.decided', 'request.received']);
    const finished = events.filter((e) => e.kind === 'run.finished');
    assert.ok(finished.some((e) => e.ids?.run === 'r1' && e.actor === 'fixer'));
    assert.ok(finished.some((e) => e.ids?.run === 'old'));
    const started = events.find((e) => e.kind === 'run.started')!;
    assert.equal(started.actor, 'you');
    const approval = events.find((e) => e.kind === 'approval.decided')!;
    assert.equal(approval.actor, 'you');
    const req = events.find((e) => e.kind === 'request.received')!;
    assert.equal(req.actor, 'request desk');
    assert.ok(!JSON.stringify(req).includes('pat@example.com'), 'no email in the trail');
  } finally {
    s.done();
  }
});

test('backup service: make one now, keep the last 10, and do the daily one only when the newest is over 24 hours old', async () => {
  const s = scratch();
  try {
    const data = path.join(s.dir, 'data');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'tasks-local.json'), '{"tasks":[]}');
    let clock = new Date('2026-12-01T00:00:00Z');
    const svc = createBackupService({ dataDir: data, version: '1.1.0', audit: s.audit, now: () => clock });
    assert.equal(svc.list().length, 0);
    const first = await svc.makeNow('you');
    assert.equal(first.files, 1);
    assert.equal(svc.list().length, 1);
    clock = new Date('2026-12-01T10:00:00Z');
    assert.equal(await svc.autoIfDue(), false, 'only 10 hours old');
    clock = new Date('2026-12-02T01:00:00Z');
    assert.equal(await svc.autoIfDue(), true, 'over 24 hours old');
    assert.equal(svc.list().length, 2);
    for (let i = 0; i < 12; i++) {
      clock = new Date(clock.getTime() + 3600_000);
      await svc.makeNow('you');
    }
    assert.equal(svc.list().length, 10);
    assert.ok(fs.existsSync(path.join(data, 'backups')));
    const events = await s.audit.read({ kind: 'backup.created', limit: 100 });
    assert.equal(events.length, 14);
    assert.ok(events.some((e) => e.actor === 'autopilot' || e.actor === 'system'));
  } finally {
    s.done();
  }
});
