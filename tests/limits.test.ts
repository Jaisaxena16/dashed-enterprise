// F4 limits: the rules for "may a run start now?". Reset at local midnight and at the start of the month (in two time zones,
// across a clock change), the plan guard, quiet hours, what the settings accept, and the words a held start uses.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LIMITS,
  checkLimits,
  dayStart,
  evaluateStart,
  heldAdvice,
  heldTitle,
  limitsForSave,
  monthStart,
  nextDayStart,
  nextMonthStart,
  planBlock,
  quietState,
  readLimits,
  spendSummary,
  startKind,
  usd,
  type LimitsSettings,
  type StartInput,
} from '../shared/limits.ts';

const MEL = 'Australia/Melbourne';
const NY = 'America/New_York';
const limits = (over: Partial<LimitsSettings> = {}): LimitsSettings => ({ ...readLimits(undefined), ...over });
const empty = { today: 0, month: 0, byAgentToday: {} };

describe('the clock: today and this month start from nothing', () => {
  test('a day starts at local midnight, not UTC midnight', () => {
    // 10:00 on Tuesday 17 Nov 2026 in Melbourne (+11) is 23:00 UTC on the 16th.
    const at = new Date('2026-11-16T23:00:00.000Z');
    assert.equal(dayStart(at, MEL).toISOString(), '2026-11-16T13:00:00.000Z');
    assert.equal(nextDayStart(at, MEL).toISOString(), '2026-11-17T13:00:00.000Z');
    assert.equal(dayStart(at, NY).toISOString(), '2026-11-16T05:00:00.000Z');
  });

  test('a day with a clock change is 23 or 25 hours long, and still starts at midnight', () => {
    // Melbourne springs forward on Sunday 4 Oct 2026 (02:00 to 03:00): that day has 23 hours.
    const at = new Date('2026-10-04T05:00:00.000Z');
    const start = dayStart(at, MEL);
    assert.equal(start.toISOString(), '2026-10-03T14:00:00.000Z');
    assert.equal((nextDayStart(at, MEL).getTime() - start.getTime()) / 3_600_000, 23);
    // New York falls back on Sunday 1 Nov 2026: 25 hours.
    const ny = new Date('2026-11-01T12:00:00.000Z');
    assert.equal((nextDayStart(ny, NY).getTime() - dayStart(ny, NY).getTime()) / 3_600_000, 25);
  });

  test('a month starts on the 1st at local midnight and ends on the next 1st', () => {
    const at = new Date('2026-11-30T20:00:00.000Z'); // 1 Dec 07:00 in Melbourne
    assert.equal(monthStart(at, MEL).toISOString(), '2026-11-30T13:00:00.000Z');
    assert.equal(nextMonthStart(at, MEL).toISOString(), '2026-12-31T13:00:00.000Z');
    // The same instant is still 30 Nov in New York.
    assert.equal(monthStart(at, NY).toISOString(), '2026-11-01T04:00:00.000Z');
    assert.equal(nextMonthStart(at, NY).toISOString(), '2026-12-01T05:00:00.000Z');
    // December into January.
    assert.equal(nextMonthStart(new Date('2026-12-15T00:00:00.000Z'), MEL).toISOString(), '2026-12-31T13:00:00.000Z');
  });

  test('spend counts today, this month and each agent, and resets at midnight and on the 1st', () => {
    const runs = [
      { agentId: 'a', createdAt: '2026-11-16T12:59:00.000Z', costUsd: 5 }, // 23:59 on the 16th in Melbourne
      { agentId: 'a', createdAt: '2026-11-16T13:01:00.000Z', costUsd: 2 }, // 00:01 on the 17th
      { agentId: 'b', createdAt: '2026-11-17T01:00:00.000Z', costUsd: 1.5 },
      { agentId: 'b', createdAt: '2026-10-31T10:00:00.000Z', costUsd: 100 }, // last month
      { agentId: 'b', createdAt: '2026-11-17T02:00:00.000Z' }, // no cost reported
    ];
    const noon = new Date('2026-11-17T02:00:00.000Z');
    const s = spendSummary(runs, noon, MEL);
    assert.deepEqual([s.today, s.month, s.byAgentToday], [3.5, 8.5, { a: 2, b: 1.5 }]);
    // The next morning the day is empty, the month is not.
    const next = spendSummary(runs, new Date('2026-11-17T14:00:00.000Z'), MEL);
    assert.deepEqual([next.today, next.month], [0, 8.5]);
    // The 1st of the month: both empty.
    const dec = spendSummary(runs, new Date('2026-11-30T14:00:00.000Z'), MEL);
    assert.deepEqual([dec.today, dec.month], [0, 0]);
  });
});

describe('quiet hours', () => {
  const q = { on: true, from: '18:00', to: '08:00', days: [1, 2, 3, 4, 5] };
  test('a period that crosses midnight belongs to the day it started on', () => {
    // Monday 17:59 to 18:00 in Melbourne (+11): 2026-11-16 is a Monday.
    const at = (iso: string) => new Date(iso);
    assert.equal(quietState(q, at('2026-11-16T06:59:00.000Z'), MEL).quiet, false, 'Monday 17:59');
    const mon = quietState(q, at('2026-11-16T07:00:00.000Z'), MEL);
    assert.equal(mon.quiet, true, 'Monday 18:00');
    assert.equal(mon.until?.toISOString(), '2026-11-16T21:00:00.000Z', 'until Tuesday 08:00');
    assert.equal(quietState(q, at('2026-11-16T21:00:00.000Z'), MEL).quiet, false, 'Tuesday 08:00 exactly');
    // Friday night runs into Saturday morning, Saturday night is not quiet (Saturday is not a start day).
    assert.equal(quietState(q, at('2026-11-20T20:00:00.000Z'), MEL).quiet, true, 'Saturday 07:00 after Friday');
    assert.equal(quietState(q, at('2026-11-21T08:00:00.000Z'), MEL).quiet, false, 'Saturday 19:00');
  });
  test('a window inside one day, switched off, and the same start and end', () => {
    const day = { on: true, from: '12:00', to: '13:00', days: [1, 2, 3, 4, 5, 6, 7] };
    assert.equal(quietState(day, new Date('2026-11-16T01:30:00.000Z'), MEL).quiet, true, 'Monday 12:30');
    assert.equal(quietState(day, new Date('2026-11-16T03:00:00.000Z'), MEL).quiet, false);
    assert.equal(quietState({ ...q, on: false }, new Date('2026-11-16T09:00:00.000Z'), MEL).quiet, false);
    assert.equal(quietState({ ...q, to: '18:00' }, new Date('2026-11-16T09:00:00.000Z'), MEL).quiet, false);
  });
  test('quiet hours follow the clock change', () => {
    // New York, the night the clocks go back (Sunday 1 Nov 2026): 18:00 Saturday to 08:00 Sunday is 14 hours.
    const all = { on: true, from: '18:00', to: '08:00', days: [6] };
    const start = quietState(all, new Date('2026-10-31T22:30:00.000Z'), NY);
    assert.equal(start.quiet, true);
    assert.equal(start.until?.toISOString(), '2026-11-01T13:00:00.000Z', '08:00 EST is 13:00 UTC');
  });
});

describe('may a run start?', () => {
  const at = new Date('2026-11-17T02:00:00.000Z'); // Tuesday 13:00 in Melbourne
  const base = (over: Partial<StartInput> = {}): StartInput => ({ limits: limits(), kind: 'automated', at, tz: MEL, spend: empty, ...over });

  test('no limit set: everything may start', () => {
    assert.deepEqual(evaluateStart(base()), { ok: true });
    assert.deepEqual(evaluateStart(base({ kind: 'manual' })), { ok: true });
  });

  test('the daily limit holds an automated start and asks a manual one, with the words from the brief', () => {
    const l = limits({ dailyUsd: 25 });
    const c = evaluateStart(base({ limits: l, spend: { ...empty, today: 25, month: 25 } }));
    assert.equal(c.ok, false);
    if (c.ok) return;
    assert.equal(c.kind, 'daily');
    assert.equal(heldTitle(c), 'Held: the daily limit of $25 is reached.');
    assert.equal(heldAdvice(c), 'Start anyway or wait until tomorrow.');
    assert.equal(c.ask, 'This goes over your daily limit of $25.');
    assert.equal(c.until, nextDayStart(at, MEL).toISOString(), 'it is reconsidered when the day resets');
    // Just under the limit starts.
    assert.deepEqual(evaluateStart(base({ limits: l, spend: { ...empty, today: 24.99 } })), { ok: true });
    // A manual start sees the same limit.
    const m = evaluateStart(base({ limits: l, kind: 'manual', spend: { ...empty, today: 30 } }));
    assert.equal(m.ok === false && m.ask, 'This goes over your daily limit of $25.');
  });

  test('the monthly limit resets on the 1st, the agent limit at midnight', () => {
    const l = limits({ monthlyUsd: 300 });
    const c = evaluateStart(base({ limits: l, spend: { ...empty, today: 1, month: 300 } }));
    assert.equal(c.ok === false && c.kind, 'monthly');
    assert.equal(c.ok === false && c.until, nextMonthStart(at, MEL).toISOString());
    assert.equal(c.ok === false && c.reason, 'the monthly limit of $300 is reached');
    const a = evaluateStart(base({ spend: { ...empty, byAgentToday: { fixer: 6 } }, agentId: 'fixer', agentName: 'Fixer', agentDailyUsd: 5 }));
    assert.equal(a.ok === false && a.kind, 'agent');
    assert.equal(a.ok === false && a.reason, "Fixer's daily limit of $5 is reached");
    // Another agent is not held by Fixer's limit.
    assert.deepEqual(evaluateStart(base({ spend: { ...empty, byAgentToday: { fixer: 6 } }, agentId: 'writer', agentDailyUsd: 5 })), { ok: true });
  });

  test('cents show, and large numbers are grouped', () => {
    assert.equal(usd(12.5), '$12.50');
    assert.equal(usd(25), '$25');
    assert.equal(usd(1234.5), '$1,234.50');
  });

  test('quiet hours hold what Dashed starts on its own and never stop the person', () => {
    const l = limits({ quiet: { on: true, from: '12:00', to: '14:00', days: [1, 2, 3, 4, 5, 6, 7] } });
    const auto = evaluateStart(base({ limits: l }));
    assert.equal(auto.ok === false && auto.kind, 'quiet');
    assert.equal(auto.ok === false && auto.reason, 'it is quiet hours until 14:00');
    assert.equal(auto.ok === false && auto.until, '2026-11-17T03:00:00.000Z');
    assert.deepEqual(evaluateStart(base({ limits: l, kind: 'manual' })), { ok: true });
  });

  test('the plan guard: above N percent of the 5-hour or weekly limit, and never for a sign-in without plan limits', () => {
    const plan = { limits: { five_hour: { status: 'allowed', utilization: 91, resetsAt: '2026-11-17T05:00:00.000Z' }, seven_day: { status: 'allowed', utilization: 40 } } };
    const c = evaluateStart(base({ plan }));
    assert.equal(c.ok === false && c.kind, 'plan');
    assert.equal(c.ok === false && c.reason, 'your Claude plan is at 91% of its 5-hour limit');
    assert.equal(c.ok === false && c.until, '2026-11-17T05:00:00.000Z');
    assert.equal(evaluateStart(base({ plan: { limits: { five_hour: { status: 'allowed', utilization: 89 } } } })).ok, true, 'under the threshold');
    assert.equal(evaluateStart(base({ plan: { ...plan, usage: { available: false } } })).ok, true, 'limits do not apply to this sign-in');
    assert.equal(evaluateStart(base({ limits: limits({ planGuard: { on: false, pct: 90 } }), plan })).ok, true, 'switched off');
    // A window that has reset starts again from nothing.
    assert.equal(planBlock({ limits: { five_hour: { status: 'allowed', utilization: 99, resetsAt: '2026-11-17T01:00:00.000Z' } } }, 90, at), undefined);
    // A refused window counts as 100 even with no percent.
    assert.equal(planBlock({ limits: { seven_day: { status: 'rejected' } } }, 90, at)?.pct, 100);
    assert.equal(planBlock({ limits: { seven_day: { status: 'allowed', utilization: 95 } } }, 90, at)?.window, 'seven_day');
  });

  test('which origins are automated', () => {
    for (const o of ['autopilot', 'chain', 'chief'] as const) assert.equal(startKind(o), 'automated');
    for (const o of ['manual', 'command', 'drag', 'session'] as const) assert.equal(startKind(o), 'manual');
  });
});

describe('the settings accept only sensible limits', () => {
  const prev = DEFAULT_LIMITS;
  const ok = (input: unknown) => {
    const r = checkLimits(input, prev);
    assert.ok(r.ok, r.ok ? '' : r.error);
    return r.ok ? r.value : prev;
  };
  const bad = (input: unknown): string => {
    const r = checkLimits(input, prev);
    assert.equal(r.ok, false);
    return r.ok ? '' : r.error;
  };

  test('defaults: plan guard on at 90 percent, no money limit, quiet hours off, report on Monday at 8:00', () => {
    assert.deepEqual(readLimits(undefined), { planGuard: { on: true, pct: 90 }, quiet: { on: false, from: '18:00', to: '08:00', days: [1, 2, 3, 4, 5, 6, 7] }, report: { on: true, day: 1, time: '08:00' } });
  });
  test('amounts: above zero, daily no bigger than monthly, empty clears', () => {
    assert.equal(ok({ dailyUsd: 25, monthlyUsd: 400 }).dailyUsd, 25);
    assert.equal(ok({ dailyUsd: '12.345' }).dailyUsd, 12.35);
    assert.match(bad({ dailyUsd: 0 }), /above zero/);
    assert.match(bad({ dailyUsd: -3 }), /above zero/);
    assert.match(bad({ monthlyUsd: 'lots' }), /monthly limit/);
    assert.match(bad({ dailyUsd: 50, monthlyUsd: 40 }), /monthly limit cannot be smaller/);
    const cleared = checkLimits({ dailyUsd: null }, { ...prev, dailyUsd: 10 });
    assert.ok(cleared.ok && cleared.value.dailyUsd === undefined);
  });
  test('a limit cleared on the Settings page is removed when it is saved', () => {
    const saved = { ...prev, dailyUsd: 0.01, monthlyUsd: 40 };
    const page = checkLimits({ dailyUsd: null, monthlyUsd: '40' }, saved);
    assert.ok(page.ok);
    const server = checkLimits(JSON.parse(JSON.stringify(limitsForSave(page.value))), saved);
    assert.ok(server.ok);
    assert.equal(server.value.dailyUsd, undefined);
    assert.equal(server.value.monthlyUsd, 40);
  });
  test('plan guard, quiet hours and report times', () => {
    assert.equal(ok({ planGuard: { pct: 75 } }).planGuard.pct, 75);
    assert.match(bad({ planGuard: { pct: 20 } }), /50 to 100/);
    assert.match(bad({ planGuard: { pct: 90.5 } }), /whole percent/);
    assert.match(bad({ quiet: { on: true, from: '09:00', to: '09:00' } }), /same time/);
    assert.match(bad({ quiet: { days: [] } }), /at least one day/);
    assert.match(bad({ quiet: { from: '25:00' } }), /times such as/);
    assert.deepEqual(ok({ quiet: { on: true, from: '7:30', to: '19:05', days: [6, 0] } }).quiet, { on: true, from: '07:30', to: '19:05', days: [6, 7] });
    assert.equal(ok({ report: { day: 5, time: '16:00' } }).report.day, 5);
    assert.match(bad({ report: { day: 9 } }), /day of the week/);
    assert.match(bad('nope'), /JSON object/);
  });
  test('a damaged saved copy falls back to defaults and never throws', () => {
    assert.deepEqual(readLimits({ dailyUsd: 'x', planGuard: 7, quiet: { from: 'zz', to: 'zz', days: 'all' }, report: null }), readLimits(undefined));
    assert.equal(readLimits({ quiet: { on: true, from: '10:00', to: '10:00' } }).quiet.to, '08:00');
  });
});
