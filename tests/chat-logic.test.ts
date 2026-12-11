// The run drawer as a conversation (web/src/panels/chatLogic.ts). Run: npx tsx --test tests/chat-logic.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Run, RunStep } from '../shared/types.ts';
import { chatEntries, isReadableFile, sameAnswer, workSummary } from '../web/src/panels/chatLogic.ts';

const AT = '2026-11-20T08:00:00.000Z';
let seq = 0;
const step = (kind: RunStep['kind'], label: string, extra: Partial<RunStep> = {}): RunStep => ({ seq: ++seq, at: AT, kind, label, ...extra });

const ANSWER = 'Three lead sources stand out for Western Australia. The first is the state grants list, which is updated weekly and free to use.';

function run(extra: Partial<Run> = {}): Pick<Run, 'id' | 'prompt' | 'origin' | 'createdAt' | 'startedAt' | 'summary' | 'status'> {
  return { id: 'r1', prompt: 'Find three lead sources', origin: 'manual', createdAt: AT, status: 'done', summary: ANSWER, ...extra };
}

test('the request opens the conversation, tool work folds into one row between messages', () => {
  seq = 0;
  const steps = [step('skill', 'Loaded deep-research'), step('tool', 'Searching the web'), step('result', 'Found 8 pages'), step('say', 'Looking deeper', { detail: 'Looking deeper at the grants list.' }), step('tool', 'Reading a page'), step('say', 'answer', { detail: ANSWER })];
  const e = chatEntries(run(), steps);
  assert.deepEqual(
    e.map((x) => x.t),
    ['opening', 'work', 'agent', 'work'],
    'the last say repeats the summary, so the answer card shows it once',
  );
  assert.equal(e[0].t === 'opening' && e[0].who, 'You');
  assert.equal(e[1].t === 'work' && e[1].steps.length, 3);
  assert.equal(e[2].t === 'agent' && e[2].text, 'Looking deeper at the grants list.');
});

test('while a run is working its latest message stays, and the Chief is named on the opening', () => {
  seq = 0;
  const e = chatEntries(run({ status: 'working', origin: 'chief' }), [step('say', 'x', { detail: ANSWER })]);
  assert.deepEqual(
    e.map((x) => x.t),
    ['opening', 'agent'],
  );
  assert.equal(e[0].t === 'opening' && e[0].mine, false);
  assert.equal(e[0].t === 'opening' && e[0].who, 'Chief of Staff');
});

test('later turns: your messages are bubbles, Dashed carrying on is a note, older steps hide the opening', () => {
  seq = 0;
  const steps = [step('user', 'You: also check QLD', { detail: 'You: also check QLD and NSW' }), step('user', 'Dashed: carry on toward the goal'), step('tool', 'Searching')];
  const e = chatEntries(run({ status: 'idle', summary: undefined }), steps, 12);
  assert.deepEqual(
    e.map((x) => x.t),
    ['owner', 'dashed', 'work'],
  );
  assert.equal(e[0].t === 'owner' && e[0].text, 'also check QLD and NSW');
});

test('an answer cut at 4,000 characters still matches its summary; different text does not', () => {
  const long = 'A'.repeat(50) + ' ' + 'word '.repeat(1200);
  assert.equal(sameAnswer(long.slice(0, 4000), long), true);
  assert.equal(sameAnswer('Short reply.', 'A different summary entirely.'), false);
  assert.equal(sameAnswer('', ANSWER), false);
});

test('work rows count steps and problems; only text files read inline', () => {
  seq = 0;
  assert.deepEqual(workSummary([step('tool', 'a'), step('result', 'b', { ok: false }), step('error', 'c')]), { text: '3 steps', problems: 2 });
  assert.deepEqual(workSummary([step('tool', 'a')]), { text: '1 step', problems: 0 });
  for (const f of ['report.md', 'NOTES.TXT', 'a.markdown']) assert.equal(isReadableFile(f), true, f);
  for (const f of ['leads.csv', 'fix.patch', 'md', 'report.md.exe']) assert.equal(isReadableFile(f), false, f);
});
