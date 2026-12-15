// F4 weekly report: the numbers from a fixture audit log, the Markdown, the 52-report cap and the Monday 8:00 slot.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bus } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import { createReports, KEEP_MANUAL, KEEP_REPORTS } from '../server/reports.ts';
import { buildReport, hoursText, reportMarkdown, reportNumbers, tokensText, weekWords, type ReportEvent } from '../shared/reports.ts';
import { DEFAULT_SETTINGS, type Settings } from '../shared/types.ts';

const MEL = 'Australia/Melbourne';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

// The week of Monday 9 Nov to Monday 16 Nov 2026, 08:00 Melbourne (+11) = 21:00 UTC the day before.
const FROM = new Date('2026-11-08T21:00:00.000Z');
const TO = new Date('2026-11-15T21:00:00.000Z');
const ev = (ts: string, kind: string, ids: ReportEvent['ids'], data?: ReportEvent['data']): ReportEvent => ({ ts, kind, ids, data });
const doneStatus = DEFAULT_SETTINGS.taskStatuses.find((s) => s.role === 'done')!;
const fixture: ReportEvent[] = [
  ev('2026-11-09T01:00:00.000Z', 'run.finished', { run: 'r1', agent: 'researcher' }, { status: 'done', costUsd: 1.25, durationMs: 1_800_000 }),
  ev('2026-11-10T01:00:00.000Z', 'run.finished', { run: 'r2', agent: 'researcher' }, { status: 'failed', costUsd: 0.5, durationMs: 600_000 }),
  ev('2026-11-11T01:00:00.000Z', 'run.finished', { run: 'r3', agent: 'fixer' }, { status: 'done', costUsd: 2.0, durationMs: 3_600_000 }),
  ev('2026-11-11T02:00:00.000Z', 'run.finished', { run: 'r3', agent: 'fixer' }, { status: 'done', costUsd: 2.0, durationMs: 3_600_000 }), // a repeat of r3
  ev('2026-11-12T01:00:00.000Z', 'run.finished', { run: 'r4', agent: 'fixer' }, { status: 'stopped', durationMs: 60_000 }),
  ev('2026-11-08T20:59:00.000Z', 'run.finished', { run: 'r0', agent: 'fixer' }, { status: 'done', costUsd: 99, durationMs: 99_000 }), // just before the week
  ev('2026-11-15T21:00:00.000Z', 'run.finished', { run: 'r9', agent: 'fixer' }, { status: 'done', costUsd: 99, durationMs: 99_000 }), // exactly at the end: next week
  ev('2026-11-10T03:00:00.000Z', 'task.updated', { task: 't1' }, { status: doneStatus.id }),
  ev('2026-11-10T04:00:00.000Z', 'task.updated', { task: 't1' }, { status: doneStatus.label }), // the same task again
  ev('2026-11-10T05:00:00.000Z', 'task.updated', { task: 't2' }, { status: 'Something else' }),
  ev('2026-11-11T03:00:00.000Z', 'task.updated', { task: 't3' }, { status: doneStatus.label }),
  ev('2026-11-12T03:00:00.000Z', 'result.accepted', { task: 't1' }),
  ev('2026-11-12T04:00:00.000Z', 'result.accepted', { task: 't3' }),
  ev('2026-11-12T05:00:00.000Z', 'result.sent-back', { task: 't2' }),
  ev('2026-11-12T06:00:00.000Z', 'approval.decided', { need: 'n1' }, { decision: 'allowed', kind: 'tool' }),
  ev('2026-11-12T06:30:00.000Z', 'approval.decided', { need: 'n2' }, { decision: 'allowed', kind: 'diff' }),
  ev('2026-11-12T07:00:00.000Z', 'approval.decided', { need: 'n3' }, { decision: 'denied', kind: 'tool' }),
  ev('2026-11-12T07:30:00.000Z', 'approval.decided', { need: 'n4' }, { decision: 'allowed', kind: 'review' }), // accepting a result is not an approval
  ev('2026-11-13T01:00:00.000Z', 'limit.held', { run: 'r5' }, { kind: 'daily' }),
  ev('2026-11-13T02:00:00.000Z', 'limit.held', { schedule: 's1' }, { kind: 'plan' }),
];
const runs = [
  { id: 'r1', tokens: { input: 1000, output: 500, cacheRead: 2000 } },
  { id: 'r2', tokens: { input: 100, output: 50, cacheRead: 0 } },
  { id: 'r3', tokens: { input: 10_000, output: 4000, cacheRead: 6000, cacheWrite: 1000 } },
  { id: 'r0', tokens: { input: 5_000_000, output: 0, cacheRead: 0 } }, // not in the week
];
const agents = [
  { id: 'researcher', name: 'Researcher' },
  { id: 'fixer', name: 'Fixer' },
];
const make = () => buildReport({ events: fixture, runs, agents, statuses: DEFAULT_SETTINGS.taskStatuses, from: FROM, to: TO, kind: 'weekly', madeAt: TO });

describe('the numbers', () => {
  test('agent hours, tokens and estimated cost are summed over the week only, each run once', () => {
    const r = make();
    assert.equal(r.runs, 4);
    assert.deepEqual([r.clean, r.failed, r.other], [2, 1, 1]);
    assert.equal(r.agentMs, 1_800_000 + 600_000 + 3_600_000 + 60_000);
    assert.equal(r.costUsd, 3.75);
    assert.equal(r.tokens, 1000 + 500 + 2000 + 150 + 10_000 + 4000 + 6000 + 1000);
  });
  test('runs by agent with clean and failed counts, busiest first', () => {
    const r = make();
    assert.deepEqual(
      r.byAgent.map((a) => [a.name, a.runs, a.clean, a.failed, a.costUsd]),
      [
        ['Fixer', 2, 1, 0, 2],
        ['Researcher', 2, 1, 1, 1.75],
      ],
    );
  });
  test('tasks finished (each task once), results accepted and sent back, approvals given, held runs', () => {
    const r = make();
    assert.equal(r.tasksFinished, 2, 't1 counted once, t2 is not a finished status, t3 is');
    assert.equal(r.accepted, 2);
    assert.equal(r.sentBack, 1);
    assert.equal(r.approvalsGiven, 2, 'allowed tool and diff only; a denial and a review acceptance do not count');
    assert.equal(r.held, 2);
  });
  test('an empty week is all zeros, not an error', () => {
    const r = buildReport({ events: [], runs: [], agents, statuses: DEFAULT_SETTINGS.taskStatuses, from: FROM, to: TO, kind: 'manual' });
    assert.deepEqual([r.runs, r.agentMs, r.tokens, r.costUsd, r.tasksFinished, r.held, r.byAgent.length], [0, 0, 0, 0, 0, 0, 0]);
    assert.match(reportMarkdown(r, MEL), /No agent finished a run this week\./);
  });
});

describe('the words', () => {
  test('hours, tokens and the week', () => {
    assert.equal(hoursText(0), '0 min');
    assert.equal(hoursText(30_000), 'under a minute');
    assert.equal(hoursText(2_700_000), '45 min');
    assert.equal(hoursText(6_000_000), '1.7 h');
    assert.equal(tokensText(900), '900');
    assert.equal(tokensText(24_700), '24.7k');
    assert.equal(tokensText(2_500_000), '2.50M');
    assert.equal(weekWords(make(), MEL), '9 Nov to 16 Nov 2026');
  });
  test('the alert carries numbers only and the Markdown holds every figure', () => {
    const r = make();
    assert.equal(reportNumbers(r), 'This week: 4 runs (1 failed), about $3.75, 2 tasks moved to done.');
    const md = reportMarkdown(r, MEL);
    for (const want of ['# Dashed weekly report', 'Week of 9 Nov to 16 Nov 2026.', '| Agent time | 1.7 h |', '| Estimated cost | $3.75 (an estimate, not a bill) |', '| Runs | 4 (2 clean, 1 failed, 1 stopped) |', '| Tasks moved to done in Dashed | 2 |', '| Results accepted | 2 |', '| Results sent back | 1 |', '| Approvals given | 2 |', '| Runs held by a limit | 2 |', '| Fixer | 2 | 1 | 0 |', '| Researcher | 2 | 1 | 1 |']) {
      assert.ok(md.includes(want), want);
    }
    assert.ok(!md.includes('—'), 'no em dashes');
  });
});

function service(opts: { now: Date; settings?: Partial<Settings>; notify?: (...a: unknown[]) => void; spendBetween?: (from: Date, to: Date) => { total: number; byAgent: Record<string, number> } }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-reports-'));
  dirs.push(dir);
  const store = new JsonStore(dir);
  let clock = opts.now;
  const settings: Settings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const audits: { kind: string; summary: string }[] = [];
  const mk = () =>
    createReports({
      store,
      bus: new Bus(),
      log: { info() {}, warn() {}, error() {} },
      settings: () => settings,
      audit: { read: async () => fixture as never, record: (kind, _a, summary) => void audits.push({ kind, summary }) },
      runner: { list: () => runs as never },
      registry: { list: () => agents as never },
      alerts: { notify: async (...a: unknown[]) => void opts.notify?.(...a) },
      ...(opts.spendBetween ? { spendBetween: opts.spendBetween } : {}),
      now: () => clock,
      tz: MEL,
    });
  return { svc: mk(), mk, store, audits, setNow: (d: Date) => void (clock = d) };
}

describe('the report and the Spending card agree', () => {
  test('the cost is the ledger over the same days, per agent too, and the page says so', async () => {
    const h = service({ now: new Date('2026-11-15T21:01:00.000Z'), spendBetween: () => ({ total: 7.126, byAgent: { researcher: 5, fixer: 2.126 } }) });
    const r = await h.svc.make();
    assert.equal(r.costUsd, 7.13, 'the ledger total, not the sum of the finished runs in the audit trail');
    assert.equal(r.costBasis, 'ledger');
    assert.deepEqual(Object.fromEntries(r.byAgent.map((a) => [a.agentId, a.costUsd])), { researcher: 5, fixer: 2.13 });
    assert.match(reportMarkdown(r, MEL), /counted by whole days like the Spending card/);
  });
});

describe('the weekly slot and the 52-report cap', () => {
  test('Monday 8:00: nothing at first start, then one report when the time comes, once', async () => {
    const sent: unknown[][] = [];
    const h = service({ now: new Date('2026-11-12T01:00:00.000Z'), notify: (...a) => void sent.push(a) }); // Thursday
    await h.svc.tick();
    assert.equal(h.svc.list().length, 0, 'switching it on never makes a report at once');
    h.setNow(new Date('2026-11-15T20:59:00.000Z')); // Sunday 07:59 Melbourne
    await h.svc.tick();
    assert.equal(h.svc.list().length, 0);
    h.setNow(new Date('2026-11-15T21:01:00.000Z')); // Monday 08:01
    await h.svc.tick();
    await h.svc.tick();
    assert.equal(h.svc.list().length, 1, 'made once');
    const r = h.svc.list()[0];
    assert.equal(r.kind, 'weekly');
    assert.equal(r.from, FROM.toISOString());
    assert.equal(r.to, TO.toISOString());
    assert.equal(r.runs, 4);
    assert.ok(h.audits.some((a) => a.kind === 'report.made'));
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], 'report');
    assert.match(String((sent[0][1] as { numbers: string }).numbers), /^This week: 4 runs/);
  });
  test('a missed week is caught up within seven days and never made when it is older', async () => {
    const a = service({ now: new Date('2026-11-12T01:00:00.000Z') });
    await a.svc.tick();
    a.setNow(new Date('2026-11-17T01:00:00.000Z')); // Tuesday after the Monday, Dashed was closed over it
    await a.svc.tick();
    assert.equal(a.svc.list().length, 1);
    const b = service({ now: new Date('2026-11-01T01:00:00.000Z') });
    await b.svc.tick();
    b.setNow(new Date('2026-11-25T01:00:00.000Z')); // weeks later: the old slots are not invented
    await b.svc.tick();
    assert.equal(b.svc.list().length, 1, 'only the most recent Monday, which ended within the last week');
    assert.equal(b.svc.list()[0].to, '2026-11-22T21:00:00.000Z');
  });
  test('the day and time are editable, and switching it off stops it', async () => {
    const h = service({ now: new Date('2026-11-12T01:00:00.000Z'), settings: { limits: { ...DEFAULT_SETTINGS.limits, report: { on: true, day: 5, time: '16:00' } } } });
    await h.svc.tick();
    h.setNow(new Date('2026-11-13T05:30:00.000Z')); // Friday 16:30 Melbourne
    await h.svc.tick();
    assert.equal(h.svc.list().length, 1);
    assert.equal(h.svc.list()[0].to, '2026-11-13T05:00:00.000Z');
    const off = service({ now: new Date('2026-11-12T01:00:00.000Z'), settings: { limits: { ...DEFAULT_SETTINGS.limits, report: { on: false, day: 1, time: '08:00' } } } });
    await off.svc.tick();
    off.setNow(new Date('2026-11-15T21:30:00.000Z'));
    await off.svc.tick();
    assert.equal(off.svc.list().length, 0);
  });
  test('Make the report now covers the last seven days; on-request copies are kept apart and never push weekly ones out', async () => {
    const h = service({ now: new Date('2026-11-12T01:00:00.000Z') });
    await h.svc.tick();
    h.setNow(new Date('2026-11-15T21:01:00.000Z')); // Monday 08:01 Melbourne
    await h.svc.tick();
    assert.equal(h.svc.list().filter((r) => r.kind === 'weekly').length, 1);
    h.setNow(new Date('2026-11-16T03:00:00.000Z'));
    const r = await h.svc.make();
    assert.equal(r.kind, 'manual');
    assert.equal(r.to, '2026-11-16T03:00:00.000Z');
    assert.equal(r.from, '2026-11-09T03:00:00.000Z');
    // Five more on the same day replace each other: still one on-request copy for that day.
    for (let i = 1; i <= 5; i++) {
      h.setNow(new Date(Date.parse('2026-11-16T03:00:00.000Z') + i * 60_000));
      await h.svc.make();
    }
    assert.equal(h.svc.list().filter((x) => x.kind === 'manual').length, 1, 'one per day');
    // Many days: only the newest KEEP_MANUAL are kept, and the weekly report is still there.
    for (let i = 1; i <= KEEP_MANUAL + 4; i++) {
      h.setNow(new Date(Date.UTC(2026, 11, 1) + i * 86_400_000));
      await h.svc.make();
    }
    const list = h.svc.list();
    assert.equal(list.filter((x) => x.kind === 'manual').length, KEEP_MANUAL);
    assert.equal(list.filter((x) => x.kind === 'weekly').length, 1, 'weekly history untouched');
    assert.ok(list[0].to > list[1].to, 'newest first');
    await h.store.flush();
    assert.equal(h.mk().list().length, KEEP_MANUAL + 1);
    assert.ok(KEEP_REPORTS >= 52);
  });
  test('a run held again and again counts as one hold; tokens come from the audit trail when the run list no longer has the run', () => {
    const ev = (kind: string, ts: string, ids: Record<string, string>, data: Record<string, unknown> = {}) => ({ id: 1, ts, kind, actor: 'system', summary: '', ids, data }) as unknown as ReportEvent;
    const r = buildReport({
      events: [
        ev('limit.held', '2026-11-10T01:00:00.000Z', { run: 'r1' }),
        ev('limit.held', '2026-11-10T02:00:00.000Z', { run: 'r1' }),
        ev('run.finished', '2026-11-10T03:00:00.000Z', { run: 'r1', agent: 'a' }, { status: 'done', tokens: 1234 }),
      ],
      runs: [],
      agents: [],
      statuses: DEFAULT_SETTINGS.taskStatuses,
      from: new Date('2026-11-09T00:00:00.000Z'),
      to: new Date('2026-11-16T00:00:00.000Z'),
      kind: 'weekly',
    });
    assert.equal(r.held, 1);
    assert.equal(r.tokens, 1234);
  });
});
