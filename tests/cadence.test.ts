// F1 Schedules: when each cadence is next due, across month ends and daylight saving changes in two zones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cadenceWords, checkCadence, comingUp, latestSlot, localToUtc, nextSlot, slotsBetween, slotsOnDay, type Cadence } from '../shared/cadence.ts';

const MEL = 'Australia/Melbourne';
const NYC = 'America/New_York';
const z = (iso: string) => new Date(iso);
const iso = (d: Date | null) => (d ? d.toISOString() : null);

const daily = (time: string, days = [1, 2, 3, 4, 5, 6, 7]): Cadence => ({ kind: 'daily', time, days });

test('daily on chosen weekdays skips the weekend', () => {
  const c = daily('08:30', [1, 2, 3, 4, 5]);
  // Friday 13 Nov 2026, 17:00 in Melbourne (AEDT, +11) is 06:00 UTC: the next run is Monday 16 Nov 08:30 (Sunday 21:30 UTC).
  assert.equal(iso(nextSlot(c, z('2026-11-13T06:00:00Z'), MEL)), '2026-11-15T21:30:00.000Z');
  // Before the slot on a work day: that same day.
  assert.equal(iso(nextSlot(c, z('2026-11-16T20:00:00Z'), MEL)), '2026-11-16T21:30:00.000Z');
  // Exactly at the slot is not "after": the next one is the following day.
  assert.equal(iso(nextSlot(c, z('2026-11-16T21:30:00Z'), MEL)), '2026-11-17T21:30:00.000Z');
});

test('no days chosen never runs', () => {
  assert.equal(nextSlot({ kind: 'daily', time: '08:30', days: [] }, z('2026-11-13T06:00:00Z'), MEL), null);
  assert.equal(latestSlot({ kind: 'daily', time: '08:30', days: [] }, z('2026-11-13T06:00:00Z'), MEL), null);
});

test('weekly runs on the one chosen day', () => {
  const c: Cadence = { kind: 'weekly', time: '09:00', day: 3 }; // Wednesday
  assert.equal(iso(nextSlot(c, z('2026-11-17T12:00:00Z'), MEL)), '2026-11-17T22:00:00.000Z'); // Wed 18 Nov 09:00 AEDT
  assert.equal(iso(nextSlot(c, z('2026-11-18T12:00:00Z'), MEL)), '2026-11-24T22:00:00.000Z'); // a week later
});

test('monthly day 31 falls back to the last day of a short month', () => {
  const c: Cadence = { kind: 'monthly', time: '10:00', day: 31 };
  assert.deepEqual(slotsOnDay(c, 2026, 4, 30), [600]); // April has 30 days
  assert.deepEqual(slotsOnDay(c, 2026, 4, 29), []);
  assert.deepEqual(slotsOnDay(c, 2026, 2, 28), [600]);
  assert.deepEqual(slotsOnDay(c, 2028, 2, 29), [600], 'leap year');
  assert.deepEqual(slotsOnDay(c, 2028, 2, 28), []);
  assert.deepEqual(slotsOnDay(c, 2026, 12, 31), [600]);
  // After the 31 Jan run, the next is the last day of February.
  assert.equal(iso(nextSlot(c, z('2026-01-31T00:00:00Z'), 'UTC')), '2026-01-31T10:00:00.000Z');
  assert.equal(iso(nextSlot(c, z('2026-01-31T10:00:00Z'), 'UTC')), '2026-02-28T10:00:00.000Z');
  assert.equal(iso(nextSlot(c, z('2026-02-28T10:00:00Z'), 'UTC')), '2026-03-31T10:00:00.000Z');
});

test('monthly "last day" follows the real month length, including a leap February', () => {
  const c: Cadence = { kind: 'monthly', time: '17:00', day: 'last' };
  assert.equal(iso(nextSlot(c, z('2028-02-10T00:00:00Z'), 'UTC')), '2028-02-29T17:00:00.000Z');
  assert.equal(iso(nextSlot(c, z('2027-02-10T00:00:00Z'), 'UTC')), '2027-02-28T17:00:00.000Z');
  assert.equal(iso(nextSlot(c, z('2026-04-30T17:00:00Z'), 'UTC')), '2026-05-31T17:00:00.000Z');
  // Across the year end.
  assert.equal(iso(nextSlot(c, z('2026-12-31T17:00:00Z'), 'UTC')), '2027-01-31T17:00:00.000Z');
});

test('monthly on day 15 keeps its day in a zone ahead of UTC', () => {
  const c: Cadence = { kind: 'monthly', time: '08:30', day: 15 };
  // 15 Dec 08:30 in Melbourne (+11) is 14 Dec 21:30 UTC.
  assert.equal(iso(nextSlot(c, z('2026-12-01T00:00:00Z'), MEL)), '2026-12-14T21:30:00.000Z');
});

test('every N hours between two times: the slots, the day edge and the days', () => {
  const c: Cadence = { kind: 'hours', every: 2, from: '09:00', to: '17:00', days: [1, 2, 3, 4, 5] };
  assert.deepEqual(slotsOnDay(c, 2026, 11, 16), [540, 660, 780, 900, 1020]); // Monday: 9, 11, 13, 15, 17
  assert.deepEqual(slotsOnDay(c, 2026, 11, 15), []); // Sunday
  assert.equal(iso(nextSlot(c, z('2026-11-16T06:00:00Z'), MEL)), '2026-11-16T22:00:00.000Z'); // 17:00 Mon AEDT is 06:00 UTC, so next is Tue 09:00
  // After the last slot of Friday, the next is Monday 09:00.
  assert.equal(iso(nextSlot(c, z('2026-11-20T06:00:00Z'), MEL)), '2026-11-22T22:00:00.000Z');
  // A step that does not land on the end time stops before it.
  const odd: Cadence = { kind: 'hours', every: 5, from: '08:00', to: '20:00', days: [1] };
  assert.deepEqual(slotsOnDay(odd, 2026, 11, 16), [480, 780, 1080]);
  // Every hour includes both ends.
  assert.equal(slotsOnDay({ kind: 'hours', every: 1, from: '09:00', to: '12:00', days: [1] }, 2026, 11, 16).length, 4);
});

test('Melbourne: a time inside the spring forward gap runs shifted by the jump, once', () => {
  // 4 Oct 2026: 02:00 AEST becomes 03:00 AEDT. 02:30 does not exist.
  const c = daily('02:30');
  assert.equal(iso(nextSlot(c, z('2026-10-03T00:00:00Z'), MEL)), '2026-10-03T16:30:00.000Z'); // 03:30 AEDT on the 4th
  assert.equal(iso(nextSlot(c, z('2026-10-03T16:30:00Z'), MEL)), '2026-10-04T15:30:00.000Z'); // the 5th, 02:30 AEDT
  const between = slotsBetween(c, z('2026-10-02T00:00:00Z'), z('2026-10-06T00:00:00Z'), MEL);
  assert.equal(between.length, new Set(between.map((d) => d.getTime())).size, 'no slot twice');
  assert.equal(between.length, 4);
});

test('Melbourne: a time that happens twice when the clocks go back runs the first time', () => {
  // 5 Apr 2026: 03:00 AEDT becomes 02:00 AEST. 02:30 happens at 15:30 UTC (AEDT) and again at 16:30 UTC (AEST).
  const c = daily('02:30');
  assert.equal(iso(nextSlot(c, z('2026-04-04T00:00:00Z'), MEL)), '2026-04-04T15:30:00.000Z');
  assert.equal(iso(nextSlot(c, z('2026-04-04T15:30:00Z'), MEL)), '2026-04-05T16:30:00.000Z', 'the next day, not the repeat');
});

test('Melbourne: an ordinary morning time keeps its wall clock across both changes', () => {
  const c = daily('08:30');
  assert.equal(iso(nextSlot(c, z('2026-10-03T00:00:00Z'), MEL)), '2026-10-03T21:30:00.000Z'); // Sun 4 Oct 08:30 AEDT
  assert.equal(iso(nextSlot(c, z('2026-10-02T00:00:00Z'), MEL)), '2026-10-02T22:30:00.000Z'); // Sat 3 Oct 08:30 AEST
  assert.equal(iso(nextSlot(c, z('2026-04-03T00:00:00Z'), MEL)), '2026-04-03T21:30:00.000Z'); // Sat 4 Apr 08:30 AEDT
  assert.equal(iso(nextSlot(c, z('2026-04-03T21:30:00Z'), MEL)), '2026-04-04T22:30:00.000Z'); // Sun 5 Apr 08:30 AEST
});

test('New York: spring forward and fall back', () => {
  // 8 Mar 2026: 02:00 EST becomes 03:00 EDT. 02:30 runs at 03:30 EDT (07:30 UTC).
  assert.equal(iso(nextSlot(daily('02:30'), z('2026-03-08T00:00:00Z'), NYC)), '2026-03-08T07:30:00.000Z');
  // 1 Nov 2026: 02:00 EDT becomes 01:00 EST. 01:30 happens at 05:30 UTC (EDT) and 06:30 UTC (EST): the first.
  assert.equal(iso(nextSlot(daily('01:30'), z('2026-11-01T00:00:00Z'), NYC)), '2026-11-01T05:30:00.000Z');
  assert.equal(iso(nextSlot(daily('01:30'), z('2026-11-01T05:30:00Z'), NYC)), '2026-11-02T06:30:00.000Z', 'the next day, in EST');
  // 09:00 after the change is EST (14:00 UTC); before it, EDT (13:00 UTC).
  assert.equal(iso(nextSlot(daily('09:00'), z('2026-11-01T10:00:00Z'), NYC)), '2026-11-01T14:00:00.000Z');
  assert.equal(iso(nextSlot(daily('09:00'), z('2026-10-31T10:00:00Z'), NYC)), '2026-10-31T13:00:00.000Z');
});

test('New York: every 2 hours on the spring forward day never repeats or runs backwards', () => {
  const c: Cadence = { kind: 'hours', every: 2, from: '00:00', to: '06:00', days: [7] }; // Sunday 8 Mar
  const slots = slotsBetween(c, z('2026-03-08T00:00:00Z'), z('2026-03-09T00:00:00Z'), NYC).map((d) => d.getTime());
  assert.equal(slots.length, 4);
  assert.deepEqual(slots, [...slots].sort((a, b) => a - b));
  assert.equal(new Set(slots).size, 4);
});

test('latestSlot finds the most recent run, across a weekend and a month end', () => {
  const c = daily('08:30', [1, 2, 3, 4, 5]);
  // Sunday afternoon in Melbourne: the latest is Friday 08:30 AEDT.
  assert.equal(iso(latestSlot(c, z('2026-11-15T06:00:00Z'), MEL)), '2026-11-19T21:30:00.000Z'.replace('19', '12').replace('11-12', '11-12'));
  const m: Cadence = { kind: 'monthly', time: '10:00', day: 'last' };
  assert.equal(iso(latestSlot(m, z('2026-03-02T00:00:00Z'), 'UTC')), '2026-02-28T10:00:00.000Z');
  assert.equal(iso(latestSlot(m, z('2026-02-28T10:00:00Z'), 'UTC')), '2026-02-28T10:00:00.000Z', 'at the slot counts');
});

test('localToUtc agrees with the zone rules', () => {
  assert.equal(new Date(localToUtc(2026, 7, 1, 9 * 60, MEL)).toISOString(), '2026-06-30T23:00:00.000Z'); // AEST +10
  assert.equal(new Date(localToUtc(2026, 1, 1, 9 * 60, MEL)).toISOString(), '2025-12-31T22:00:00.000Z'); // AEDT +11
  assert.equal(new Date(localToUtc(2026, 7, 1, 9 * 60, NYC)).toISOString(), '2026-07-01T13:00:00.000Z'); // EDT -4
});

test('comingUp lists the next five runs inside seven days, soonest first', () => {
  const now = z('2026-11-16T00:00:00Z'); // Mon 16 Nov, 11:00 in Melbourne
  const items = [
    { id: 'a', name: 'Morning', cadence: daily('08:30', [1, 2, 3, 4, 5]) },
    { id: 'b', name: 'Friday report', cadence: { kind: 'weekly', time: '16:00', day: 5 } as Cadence },
    { id: 'c', name: 'Next month', cadence: { kind: 'monthly', time: '09:00', day: 'last' } as Cadence },
  ];
  const up = comingUp(items, now, 7, 5, MEL);
  assert.equal(up.length, 5);
  assert.deepEqual(up.map((u) => u.id), ['a', 'a', 'a', 'a', 'b']);
  assert.ok(up.every((u, i) => i === 0 || u.at >= up[i - 1].at));
  assert.ok(up.every((u) => u.at.getTime() - now.getTime() <= 7 * 86_400_000));
  // A schedule that is a month away shows nothing inside the week.
  assert.deepEqual(comingUp([items[2]], now, 7, 5, MEL), []);
  assert.deepEqual(comingUp([], now, 7, 5, MEL), []);
});

test('the words for each cadence', () => {
  assert.equal(cadenceWords(daily('08:30', [1, 2, 3, 4, 5])), 'Weekdays at 8:30');
  assert.equal(cadenceWords(daily('17:00')), 'Every day at 17:00');
  assert.equal(cadenceWords(daily('09:00', [6, 7])), 'Weekends at 9:00');
  assert.equal(cadenceWords(daily('09:00', [1, 3, 5])), 'Monday, Wednesday and Friday at 9:00');
  assert.equal(cadenceWords({ kind: 'weekly', time: '09:00', day: 1 }), 'Every Monday at 9:00');
  assert.equal(cadenceWords({ kind: 'monthly', time: '17:00', day: 'last' }), 'The last day of each month at 17:00');
  assert.equal(cadenceWords({ kind: 'monthly', time: '08:00', day: 1 }), 'The 1st of each month at 8:00');
  assert.equal(cadenceWords({ kind: 'monthly', time: '08:00', day: 22 }), 'The 22nd of each month at 8:00');
  assert.equal(cadenceWords({ kind: 'monthly', time: '08:00', day: 13 }), 'The 13th of each month at 8:00');
  assert.equal(cadenceWords({ kind: 'hours', every: 2, from: '09:00', to: '17:00', days: [1, 2, 3, 4, 5] }), 'Every 2 hours from 9:00 to 17:00 on weekdays');
  assert.equal(cadenceWords({ kind: 'hours', every: 1, from: '09:00', to: '17:00', days: [1, 2, 3, 4, 5, 6, 7] }), 'Every hour from 9:00 to 17:00 every day');
});

test('checking a cadence from a client gives plain sentences', () => {
  const ok = checkCadence({ kind: 'daily', time: '8:30', days: [0, 1, 2] });
  assert.ok(ok.ok && ok.value.kind === 'daily' && ok.value.time === '08:30' && ok.value.days.join() === '1,2,7', 'Sunday as 0 becomes 7');
  const bad = (v: unknown) => {
    const r = checkCadence(v);
    assert.ok(!r.ok);
    return r.error;
  };
  assert.match(bad(null), /Say when/);
  assert.match(bad({ kind: 'sometimes' }), /Choose how often/);
  assert.match(bad({ kind: 'daily', time: '25:00', days: [1] }), /time like 08:30/);
  assert.match(bad({ kind: 'daily', time: '08:30', days: [] }), /at least one day/);
  assert.match(bad({ kind: 'weekly', time: '08:30', day: 9 }), /day of the week/);
  assert.match(bad({ kind: 'monthly', time: '08:30', day: 32 }), /1 to 31/);
  assert.match(bad({ kind: 'hours', every: 0, from: '09:00', to: '17:00' }), /hours apart/);
  assert.match(bad({ kind: 'hours', every: 2, from: '17:00', to: '09:00' }), /end time must not be before/);
  const last = checkCadence({ kind: 'monthly', time: '17:00', day: 'last' });
  assert.ok(last.ok && last.value.kind === 'monthly' && last.value.day === 'last');
});
