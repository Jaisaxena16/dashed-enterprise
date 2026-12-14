// F-06: what the Settings page says about the next briefing follows the same rules as the scheduler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTriage, nextTriageText } from '../shared/schedule.ts';

const WEEK = [1, 2, 3, 4, 5];
const base = { autopilot: true, triageTime: '08:30', workDays: WEEK };
// Local-time dates, so the test does not depend on the machine's zone. 17 Nov 2026 is a Tuesday.
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m, 0, 0);

test('off or no work days: nothing is scheduled', () => {
  assert.equal(nextTriage(at(17, 7), { ...base, autopilot: false }), null);
  assert.equal(nextTriage(at(17, 7), { ...base, workDays: [] }), null);
  assert.match(nextTriageText(null, at(17, 7), { autopilot: false }), /Autopilot is off/);
});

test('before the slot it is today; after it, the next work day', () => {
  assert.deepEqual(nextTriage(at(17, 7), base), at(17, 8, 30));
  assert.deepEqual(nextTriage(at(17, 9), base, at(17, 8, 31).toISOString()), at(18, 8, 30), 'already ran today');
  assert.deepEqual(nextTriage(at(20, 9), base, at(20, 8, 31).toISOString()), at(23, 8, 30), 'Friday skips the weekend');
});

test('a slot missed while Autopilot was already on is caught up at once', () => {
  assert.deepEqual(nextTriage(at(17, 9), base), at(17, 9));
  assert.match(nextTriageText(at(17, 9), at(17, 9), base), /within a minute/);
});

test('switching Autopilot on after the slot waits for the next work day', () => {
  const late = { ...base, autopilotOnAt: at(17, 8, 45).toISOString() };
  assert.deepEqual(nextTriage(at(17, 9), late), at(18, 8, 30));
  assert.equal(nextTriageText(nextTriage(at(17, 9), late), at(17, 9), late), 'The next briefing runs tomorrow at 08:30.');
  const exact = { ...base, autopilotOnAt: at(17, 8, 30).toISOString() };
  assert.deepEqual(nextTriage(at(17, 8, 30), exact), at(18, 8, 30), 'switched on in the slot minute: not today');
  const justBefore = { ...base, autopilotOnAt: at(17, 8, 29).toISOString() };
  assert.deepEqual(nextTriage(at(17, 8, 30), justBefore), at(17, 8, 30), 'one minute before: still runs');
  const early = { ...base, autopilotOnAt: at(17, 7).toISOString() };
  assert.deepEqual(nextTriage(at(17, 7, 30), early), at(17, 8, 30));
  assert.equal(nextTriageText(at(17, 8, 30), at(17, 7, 30), early), 'The next briefing runs today at 08:30.');
});
