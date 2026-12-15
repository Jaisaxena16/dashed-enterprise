import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blankForm, comingLines, formToInput, formFrom, whenWords } from '../web/src/panels/scheduleForm.ts';
import type { ScheduleView } from '../shared/types.ts';

test('an empty form is refused with plain sentences', () => {
  const r = formToInput(blankForm(), 'new');
  assert.ok('errors' in r);
  assert.match(r.errors.name ?? '', /name/);
  assert.match(r.errors.agentId ?? '', /agent/);
  assert.match(r.errors.prompt ?? '', /what the agent should do/);
});

test('a good prompt schedule becomes a request', () => {
  const f = { ...blankForm('fixer'), name: 'Morning check', prompt: 'Look at the overnight failures.', budget: '1.5' };
  const r = formToInput(f, 'new');
  assert.ok('input' in r);
  assert.deepEqual(r.input.cadence, { kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5] });
  assert.equal(r.input.budgetUsd, 1.5);
  assert.equal(r.input.prompt, 'Look at the overnight failures.');
  assert.equal(r.input.holdTask, undefined);
});

test('editing clears a budget and a held task with null', () => {
  const f = { ...blankForm('fixer'), name: 'x', prompt: 'y' };
  const r = formToInput(f, 'edit');
  assert.ok('input' in r);
  assert.equal(r.input.budgetUsd, null);
  assert.equal(r.input.holdTask, null);
});

test('a bad budget, no days and a missing task are each caught', () => {
  const a = formToInput({ ...blankForm('a'), name: 'n', prompt: 'p', budget: 'abc' }, 'new');
  assert.ok('errors' in a && /dollar/.test(a.errors.budget ?? ''));
  const b = formToInput({ ...blankForm('a'), name: 'n', prompt: 'p', days: [] }, 'new');
  assert.ok('errors' in b && /day/.test(b.errors.cadence ?? ''));
  const c = formToInput({ ...blankForm('a'), name: 'n', targetKind: 'task' }, 'new');
  assert.ok('errors' in c && /task/.test(c.errors.taskId ?? ''));
});

test('monthly last day and hours cadences convert', () => {
  const m = formToInput({ ...blankForm('a'), name: 'n', prompt: 'p', kind: 'monthly', monthDay: 'last', time: '17:00' }, 'new');
  assert.ok('input' in m);
  assert.deepEqual(m.input.cadence, { kind: 'monthly', time: '17:00', day: 'last' });
  const h = formToInput({ ...blankForm('a'), name: 'n', prompt: 'p', kind: 'hours', every: '3' }, 'new');
  assert.ok('input' in h && h.input.cadence?.kind === 'hours' && h.input.cadence.every === 3);
});

test('a saved schedule loads back into the form and round-trips', () => {
  const s = {
    id: 's1',
    name: 'Weekly',
    agentId: 'fixer',
    target: { kind: 'task', taskId: 't9' },
    cadence: { kind: 'weekly', time: '09:00', day: 2 },
    enabled: false,
    budgetUsd: 2,
    holdTask: { category: 'Ops' },
    createdAt: '',
    since: '',
  } as ScheduleView;
  const f = formFrom(s);
  assert.equal(f.targetKind, 'task');
  assert.equal(f.weekday, 2);
  assert.equal(f.holdTask, true);
  const r = formToInput(f, 'edit');
  assert.ok('input' in r);
  assert.deepEqual(r.input.cadence, s.cadence);
  assert.equal(r.input.enabled, false);
});

test('whenWords says today, tomorrow or the weekday', () => {
  const now = new Date(2026, 11, 15, 10, 0);
  assert.match(whenWords(new Date(2026, 11, 15, 17, 0).toISOString(), now), /^Today at/);
  assert.match(whenWords(new Date(2026, 11, 16, 8, 30).toISOString(), now), /^Tomorrow at/);
  assert.match(whenWords(new Date(2026, 11, 18, 8, 30).toISOString(), now), /at \d/);
  assert.equal(whenWords(undefined, now), 'Not scheduled');
});

test('Coming up: a busy hourly schedule does not push the others off the card (N5)', () => {
  const base = { agentId: 'a', target: { kind: 'prompt', prompt: 'x' }, enabled: true, createdAt: '2026-11-01T00:00:00.000Z', since: '2026-11-01T00:00:00.000Z' };
  const items = [
    { ...base, id: 'h', name: 'Hourly', cadence: { kind: 'hours', every: 1, from: '00:00', to: '23:00', days: [1, 2, 3, 4, 5, 6, 7] } },
    { ...base, id: 'd', name: 'Daily', cadence: { kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5, 6, 7] } },
    { ...base, id: 'w', name: 'Weekly', cadence: { kind: 'weekly', time: '17:00', day: 5 } },
  ] as unknown as ScheduleView[];
  const lines = comingLines(items, new Date('2026-11-16T22:00:00.000Z'), 'Australia/Melbourne');
  assert.deepEqual(lines.map((l) => l.name).sort(), ['Daily', 'Hourly', 'Weekly']);
  const hourly = lines.find((l) => l.id === 'h')!;
  assert.match(hourly.words ?? '', /^Every hour.*Next: /);
  assert.equal(lines.find((l) => l.id === 'd')!.words, undefined);
});
