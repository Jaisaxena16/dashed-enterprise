// The operations room Home: its figures, Next up, snooze, the title and favicon badge,
// the run alerts and the keymap. Pure functions only; the server's snooze route is tested in runner.test.ts.
import { test } from 'node:test';
process.env.TZ = 'Australia/Melbourne'; // same daylight-saving rules as the dates in these tests assume
import assert from 'node:assert/strict';
import type { AgentDef, DispatchJob, EmployeeRequest, NeedItem, Run } from '../shared/types.ts';
import { HOUR_MS, MAX_SNOOZE_MS, checkSnooze, isSnoozed, snoozeUntil, zoneParts, zonedInstant } from '../shared/snooze.ts';
import {
  activeNeeds,
  byAgent,
  dayStartMs,
  endOfDay,
  faviconSvg,
  feed,
  finishedAt,
  fmtHours,
  goalScale,
  headline,
  hourly,
  isEndOfDay,
  nextUp,
  runAlerts,
  snoozedNeeds,
  tabTitle,
  waited,
} from '../web/src/home/ops.ts';
import { FOOTER_KEYS, KEYMAP } from '../web/src/home/keymap.ts';

// A fixed "now": 2 pm local time on a Wednesday.
const NOW = (() => {
  const d = new Date(2026, 11, 2, 14, 0, 0, 0);
  return d.getTime();
})();
const at = (h: number, m = 0, dayOffset = 0) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

let seq = 0;
function run(over: Partial<Run>): Run {
  seq += 1;
  return {
    id: `r${seq}`,
    agentId: 'a1',
    title: `Run ${seq}`,
    prompt: '',
    origin: 'manual',
    status: 'done',
    folder: '',
    outputDir: '',
    createdAt: at(9),
    pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' },
    skillsUsed: [],
    stepCount: 0,
    files: [],
    ...over,
  } as Run;
}

function need(over: Partial<NeedItem>): NeedItem {
  seq += 1;
  return { id: `n${seq}`, kind: 'tool', status: 'pending', createdAt: at(10), title: `Need ${seq}`, risk: 'low', reason: '', ...over } as NeedItem;
}

// ---------------------------------------------------------------- the hero

test('headline: finished today against yesterday by this time, failures, agent time, spend and the clean share', () => {
  const runs = [
    run({ agentId: 'a1', createdAt: at(9), startedAt: at(9), endedAt: at(9, 30), durationMs: 30 * 60_000, costUsd: 0.5 }),
    run({ agentId: 'a2', createdAt: at(11), startedAt: at(11), endedAt: at(11, 15), durationMs: 15 * 60_000, costUsd: 0.25 }),
    run({ agentId: 'a2', status: 'failed', createdAt: at(12), startedAt: at(12), endedAt: at(12, 10), durationMs: 10 * 60_000 }),
    // still working since 1:30 pm: 30 minutes so far
    run({ agentId: 'a3', status: 'working', createdAt: at(13, 30), startedAt: at(13, 30) }),
    run({ agentId: 'a4', status: 'queued', createdAt: at(13, 50) }),
    // yesterday: one before 2 pm, one after
    run({ agentId: 'a1', createdAt: at(10, 0, -1), endedAt: at(10, 20, -1) }),
    run({ agentId: 'a1', createdAt: at(16, 0, -1), endedAt: at(16, 20, -1) }),
  ];
  const h = headline(runs, NOW);
  assert.equal(h.doneToday, 2);
  assert.equal(h.failedToday, 1);
  assert.equal(h.doneYesterdaySoFar, 1, 'only what had finished by 2 pm yesterday');
  assert.equal(h.doneYesterday, 2);
  assert.equal(h.workingNow, 1, 'a queued run is not working');
  assert.equal(h.agentMsToday, (30 + 15 + 10 + 30) * 60_000);
  assert.equal(h.costToday, 0.75);
  assert.equal(h.successToday, 2 / 3);
  assert.equal(headline([], NOW).costToday, null);
  assert.equal(headline([], NOW).successToday, null);
});

test('finishedAt uses the end time, else the start plus the duration, else nothing', () => {
  assert.equal(finishedAt({ endedAt: at(9), createdAt: at(8) }), Date.parse(at(9)));
  assert.equal(finishedAt({ createdAt: at(8), startedAt: at(8), durationMs: 60_000 }), Date.parse(at(8)) + 60_000);
  assert.ok(Number.isNaN(finishedAt({ createdAt: at(8) })));
});

test('hourly: clean finishes per hour today and yesterday; the hours after now stay empty', () => {
  const runs = [
    run({ endedAt: at(9, 5) }),
    run({ endedAt: at(9, 55) }),
    run({ endedAt: at(13, 1) }),
    run({ status: 'failed', endedAt: at(13, 2) }),
    run({ endedAt: at(9, 30, -1) }),
    run({ endedAt: at(20, 0, -1) }),
  ];
  const h = hourly(runs, NOW);
  assert.equal(h.hourNow, 14);
  assert.equal(h.today[9], 2);
  assert.equal(h.today[13], 1, 'a failure is not a finish');
  assert.equal(h.today[14], 0);
  assert.equal(h.today[15], null);
  assert.equal(h.yesterday[9], 1);
  assert.equal(h.yesterday[20], 1);
  assert.equal(h.today.length, 24);
});

test('goalScale fits the goal, the day and yesterday on one bar', () => {
  assert.deepEqual(goalScale(5, 10, 8), { max: 10, donePct: 50, goalPct: 100, yesterdayPct: 80 });
  assert.deepEqual(goalScale(15, 10, 0), { max: 15, donePct: 100, goalPct: (10 / 15) * 100, yesterdayPct: null });
});

test('fmtHours: minutes under an hour, else hours with the rest', () => {
  assert.deepEqual(fmtHours(45 * 60_000), { value: '45', unit: 'min' });
  assert.deepEqual(fmtHours(192 * 60_000), { value: '3', unit: 'h', rest: '12 min' });
  assert.deepEqual(fmtHours(120 * 60_000), { value: '2', unit: 'h', rest: undefined });
});

// ---------------------------------------------------------------- by agent

test('byAgent: the last seven days per agent, busiest first, with the clean share, average time and cost', () => {
  const agents = [
    { id: 'a1', name: 'Builder', color: '#f00' },
    { id: 'a2', name: 'Auditor', color: '#0f0' },
    { id: 'a3', name: 'Zed', color: '#00f' },
  ] as Pick<AgentDef, 'id' | 'name' | 'color' | 'icon'>[];
  const runs = [
    run({ agentId: 'a2', createdAt: at(9), endedAt: at(9, 10), durationMs: 10 * 60_000, costUsd: 0.1 }),
    run({ agentId: 'a2', createdAt: at(9, 0, -3), status: 'failed', endedAt: at(9, 20, -3), durationMs: 20 * 60_000 }),
    run({ agentId: 'a1', createdAt: at(9, 0, -6) }),
    run({ agentId: 'a1', createdAt: at(9, 0, -7), costUsd: 9 }), // eight days back: outside the week
    run({ agentId: 'ghost', createdAt: at(9) }), // not a known agent
  ];
  const rows = byAgent(runs, agents, NOW);
  assert.deepEqual(rows.map((r) => r.agentId), ['a2', 'a1', 'a3']);
  assert.equal(rows[0].runs, 2);
  assert.equal(rows[0].success, 0.5);
  assert.equal(rows[0].avgMs, 15 * 60_000);
  assert.equal(rows[0].costUsd, 0.1);
  assert.equal(rows[1].runs, 1);
  assert.equal(rows[1].costUsd, null);
  assert.equal(rows[2].runs, 0);
  assert.equal(rows[2].success, null);
});

// ---------------------------------------------------------------- the feed

test('feed: starts, finishes, failures, items raised and decided, requests and assignments, newest first', () => {
  const runs = [run({ id: 'x', title: 'Fix it', createdAt: at(9), startedAt: at(9), endedAt: at(9, 30), status: 'failed', error: 'Tests would not build.\nMore.' })];
  const needs = [need({ id: 'nd', title: 'Allow?', createdAt: at(10), status: 'allowed', decidedAt: at(10, 5) })];
  const requests = [{ id: 7, ref: 'REQ-0007', title: 'New report', name: 'Sam Lee', createdAt: at(11) } as EmployeeRequest];
  const jobs = [{ id: 'j1', agentId: 'a1', title: 'Job', createdAt: at(12) } as DispatchJob];
  const old = run({ createdAt: at(9, 0, -5), endedAt: at(9, 10, -5) });
  const items = feed({ runs: [...runs, old], needs, requests, jobs, now: NOW });
  assert.deepEqual(items.map((i) => i.kind), ['assigned', 'request', 'decided', 'need', 'failed', 'started']);
  assert.equal(items.find((i) => i.kind === 'failed')?.sub, 'Tests would not build.', 'the first line of the error');
  assert.equal(items.find((i) => i.kind === 'decided')?.sub, 'Allowed');
  assert.equal(items.find((i) => i.kind === 'request')?.text, 'REQ-0007: New report');
  assert.equal(items.find((i) => i.kind === 'request')?.sub, 'From Sam', 'first name only');
  assert.equal(feed({ runs, needs, requests, jobs, now: NOW, limit: 2 }).length, 2);
});

// ---------------------------------------------------------------- Needs you, Next up and snooze

test('activeNeeds lists pending items oldest first and leaves snoozed ones out; snoozedNeeds has them, soonest back first', () => {
  const a = need({ createdAt: at(11) });
  const b = need({ createdAt: at(9) });
  const c = need({ createdAt: at(8), snoozedUntil: at(16) });
  const d = need({ createdAt: at(8), snoozedUntil: at(15) });
  const e = need({ createdAt: at(7), snoozedUntil: at(13) }); // the snooze has ended
  const f = need({ createdAt: at(7), status: 'allowed' });
  assert.deepEqual(activeNeeds([a, b, c, d, e, f], NOW).map((n) => n.id), [e.id, b.id, a.id]);
  assert.deepEqual(snoozedNeeds([a, b, c, d, e, f], NOW).map((n) => n.id), [d.id, c.id]);
});

test('nextUp: an item about to expire first, then high risk, then the one that has waited longest', () => {
  const oldLow = need({ createdAt: at(8), risk: 'low' });
  const newHigh = need({ createdAt: at(12), risk: 'high' });
  const expiring = need({ createdAt: at(13), risk: 'low', expiresAt: at(14, 40) });
  const expiringLater = need({ createdAt: at(13), risk: 'low', expiresAt: at(18) });
  assert.equal(nextUp([oldLow, newHigh], NOW)?.id, newHigh.id, 'risk beats age');
  assert.equal(nextUp([oldLow, newHigh, expiring], NOW)?.id, expiring.id, 'about to expire beats risk');
  assert.equal(nextUp([oldLow, expiringLater], NOW)?.id, oldLow.id, 'an expiry hours away does not jump the queue');
  assert.equal(nextUp([oldLow, need({ createdAt: at(9) })], NOW)?.id, oldLow.id, 'the same risk: the oldest');
  assert.equal(nextUp([need({ snoozedUntil: at(15) })], NOW), undefined, 'a snoozed item is never next');
  assert.equal(nextUp([], NOW), undefined);
});

test('waited reads in plain short words', () => {
  assert.equal(waited(new Date(NOW - 20_000).toISOString(), NOW), 'just now');
  assert.equal(waited(new Date(NOW - 4 * 60_000).toISOString(), NOW), '4 min');
  assert.equal(waited(new Date(NOW - 130 * 60_000).toISOString(), NOW), '2 h 10 min');
  assert.equal(waited(new Date(NOW - 3 * HOUR_MS).toISOString(), NOW), '3 h');
  assert.equal(waited(new Date(NOW - 26 * HOUR_MS).toISOString(), NOW), '1 day');
  assert.equal(waited(new Date(NOW - 75 * HOUR_MS).toISOString(), NOW), '3 days');
});

test('snoozeUntil: an hour, or 8:30 tomorrow in local time, across daylight saving', () => {
  const t = Date.parse('2026-12-02T03:00:00Z'); // 2 pm in local time (AEDT, UTC+11)
  assert.equal(snoozeUntil('1h', t), t + HOUR_MS);
  const tomorrow = snoozeUntil('tomorrow', t);
  assert.equal(new Date(tomorrow).toISOString(), '2026-12-02T21:30:00.000Z', '8:30 on 3 December in local time');
  const p = zoneParts(tomorrow);
  assert.deepEqual([p.d, p.h, p.mi], [3, 8, 30]);
  // Just after midnight in local time is already the next day there: tomorrow is the day after.
  const lateNight = Date.parse('2026-12-02T13:30:00Z'); // 00:30 on 3 December in local time
  assert.equal(new Date(snoozeUntil('tomorrow', lateNight)).toISOString(), '2026-12-03T21:30:00.000Z');
  // Winter (AEST, UTC+10): 8:30 is 22:30 UTC the day before.
  assert.equal(new Date(snoozeUntil('tomorrow', Date.parse('2026-07-01T02:00:00Z'))).toISOString(), '2026-07-01T22:30:00.000Z');
  // The night daylight saving starts (4 October 2026): 8:30 on the 4th is already AEDT.
  assert.equal(new Date(snoozeUntil('tomorrow', Date.parse('2026-10-03T02:00:00Z'))).toISOString(), '2026-10-03T21:30:00.000Z');
  assert.equal(new Date(zonedInstant(2026, 4, 5, 8, 30)).toISOString(), '2026-04-04T22:30:00.000Z', 'the morning daylight saving ends');
});

test('checkSnooze: null clears it; a past time, a far time or not a date is refused', () => {
  const now = Date.parse('2026-12-02T03:00:00Z');
  assert.deepEqual(checkSnooze(null, now), { ok: true, until: null });
  assert.deepEqual(checkSnooze('2026-12-02T04:00:00Z', now), { ok: true, until: '2026-12-02T04:00:00.000Z' });
  assert.equal(checkSnooze('2026-12-02T02:00:00Z', now).ok, false);
  assert.equal(checkSnooze(new Date(now + MAX_SNOOZE_MS + 1000).toISOString(), now).ok, false);
  assert.equal(checkSnooze('soon', now).ok, false);
  assert.equal(checkSnooze(42, now).ok, false);
  assert.equal(isSnoozed({ snoozedUntil: '2026-12-02T04:00:00Z' }, now), true);
  assert.equal(isSnoozed({ snoozedUntil: '2026-12-02T02:00:00Z' }, now), false);
  assert.equal(isSnoozed({}, now), false);
});

// ---------------------------------------------------------------- the end of the day

test('the end-of-day summary starts at four in the afternoon, local time', () => {
  assert.equal(isEndOfDay(Date.parse('2026-12-02T04:59:00Z')), false, '3:59 pm in local time');
  assert.equal(isEndOfDay(Date.parse('2026-12-02T05:00:00Z')), true, '4 pm in local time');
  const sum = endOfDay([run({ endedAt: at(9) }), run({ status: 'failed', endedAt: at(10) })], [need({}), need({ status: 'denied' })], NOW);
  assert.deepEqual(sum, { finished: 1, failed: 1, waiting: 1 });
});

// ---------------------------------------------------------------- tab title, favicon, alerts

test('tab title and favicon badge carry the count', () => {
  assert.equal(tabTitle(0), 'Dashed');
  assert.equal(tabTitle(2), '(2) Dashed');
  assert.equal(tabTitle(150), '(99+) Dashed');
  assert.doesNotMatch(faviconSvg(0), /<text/);
  assert.match(faviconSvg(3), />3<\/text>/);
  assert.match(faviconSvg(12), />9\+<\/text>/);
  assert.match(faviconSvg(3), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
});

test('runAlerts: a run that just finished or failed, never on the first look and never twice', () => {
  const r1 = { id: 'a', status: 'done' as const, title: 'A' };
  const r2 = { id: 'b', status: 'failed' as const, title: 'B' };
  const r3 = { id: 'c', status: 'working' as const, title: 'C' };
  assert.deepEqual(runAlerts(null, [r1, r2]), [], 'the first look is a baseline');
  const prev = new Map([['a', 'working'], ['b', 'working'], ['c', 'queued']] as [string, Run['status']][]);
  assert.deepEqual(runAlerts(prev, [r1, r2, r3]), [
    { id: 'a', kind: 'finished', title: 'A' },
    { id: 'b', kind: 'failed', title: 'B' },
  ]);
  const after = new Map([['a', 'done'], ['b', 'failed']] as [string, Run['status']][]);
  assert.deepEqual(runAlerts(after, [r1, r2]), [], 'no repeat');
  assert.deepEqual(runAlerts(after, [{ id: 'new', status: 'done', title: 'N' }]), [], 'a run first seen already done is not news');
});

// ---------------------------------------------------------------- keys

test('the keymap lists every key the app answers to, and the footer is a subset of it', () => {
  const all = KEYMAP.flatMap((s) => s.entries.flatMap((e) => e.keys.flat()));
  for (const k of ['Ctrl', 'K', '/', '1', '6', '?', 'J', 'Enter', 'N', 'A', 'D', 'S', 'Esc']) assert.ok(all.includes(k), k);
  for (const f of FOOTER_KEYS) for (const k of f.keys) assert.ok(all.includes(k), `footer key ${k}`);
  assert.ok(dayStartMs(NOW) <= NOW);
});
