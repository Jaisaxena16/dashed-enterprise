/// <reference lib="dom" />
// The custom dropdowns' rules (web/src/ui/selectLogic.ts, used by web/src/ui/Select.tsx): which row each key moves to,
// typeahead, search, and where the menu goes. Pure functions; the clicks and key presses on the real page are checked
// in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEARCH_FROM, filterOptions, moveActive, placeMenu, typeahead } from '../web/src/ui/selectLogic.ts';
import { parkChain, parkedChainWaiting, resumeSteps, setParkedAgent, type StepDraft } from '../web/src/home/chainPark.ts';

const opts = (labels: string[], disabled: number[] = []) => labels.map((label, i) => ({ value: `v${i}`, label, disabled: disabled.includes(i) }));
const STATUSES = opts(['Not started', 'Planning', 'In progress', 'Waiting', 'Blocked', 'Completed']);

test('arrows move one row and stop at the ends; Home and End jump; disabled rows are skipped', () => {
  assert.equal(moveActive(STATUSES, -1, 'ArrowDown'), 0, 'nothing active yet: Down starts at the top');
  assert.equal(moveActive(STATUSES, -1, 'ArrowUp'), 5, 'nothing active yet: Up starts at the bottom');
  assert.equal(moveActive(STATUSES, 2, 'ArrowDown'), 3);
  assert.equal(moveActive(STATUSES, 5, 'ArrowDown'), 5, 'no wrap at the bottom');
  assert.equal(moveActive(STATUSES, 0, 'ArrowUp'), 0, 'no wrap at the top');
  assert.equal(moveActive(STATUSES, 3, 'Home'), 0);
  assert.equal(moveActive(STATUSES, 1, 'End'), 5);
  const some = opts(['A', 'B', 'C', 'D', 'E'], [0, 2, 4]);
  assert.equal(moveActive(some, -1, 'Home'), 1, 'Home lands on the first enabled row');
  assert.equal(moveActive(some, -1, 'End'), 3, 'End lands on the last enabled row');
  assert.equal(moveActive(some, 1, 'ArrowDown'), 3, 'a disabled row is skipped');
  assert.equal(moveActive(some, 3, 'ArrowDown'), 3, 'nothing enabled below: stays');
  assert.equal(moveActive([], -1, 'ArrowDown'), -1);
});

test('Page Down and Page Up move eight rows and stay inside the list', () => {
  const many = opts(Array.from({ length: 30 }, (_, i) => `Row ${i}`));
  assert.equal(moveActive(many, 0, 'PageDown'), 8);
  assert.equal(moveActive(many, 25, 'PageDown'), 29);
  assert.equal(moveActive(many, 20, 'PageUp'), 12);
  assert.equal(moveActive(many, 3, 'PageUp'), 0);
});

test('typeahead finds the next row by its first letters, cycles on a repeated letter, ignores case and accents', () => {
  assert.equal(typeahead(STATUSES, 'w', -1), 3);
  assert.equal(typeahead(STATUSES, 'b', 3), 4);
  assert.equal(typeahead(STATUSES, 'in', 0), 2);
  const p = opts(['Planning', 'Paused', 'Published', 'Research']);
  assert.equal(typeahead(p, 'p', 0), 1, 'the same letter again moves to the next match');
  assert.equal(typeahead(p, 'pp', 1), 2, 'a repeated letter keeps cycling');
  assert.equal(typeahead(p, 'p', 2), 0, 'and wraps round');
  assert.equal(typeahead(p, 'pu', 0), 2, 'two different letters match the start of the label');
  assert.equal(typeahead(opts(['Émilie', 'Zed']), 'em', -1), 0);
  assert.equal(typeahead(STATUSES, 'x', 0), -1);
  assert.equal(typeahead(opts(['Alpha', 'Apex'], [0]), 'a', -1), 1, 'disabled rows are not matched');
});

test('search: every word must appear in the label, hint, keywords or value', () => {
  const agents = [
    { value: 'researcher', label: 'Researcher', keywords: 'Finds facts on the web' },
    { value: 'fixer', label: 'Fixer', hint: 'Changes wait for your Apply', keywords: 'Fixes code' },
    { value: 'operator', label: 'Operator', keywords: 'Reads workflows and failures' },
  ];
  assert.deepEqual(filterOptions(agents, '').map((a) => a.value), ['researcher', 'fixer', 'operator']);
  assert.deepEqual(filterOptions(agents, 'FIX').map((a) => a.value), ['fixer']);
  assert.deepEqual(filterOptions(agents, 'workflows failures').map((a) => a.value), ['operator']);
  assert.deepEqual(filterOptions(agents, 'apply').map((a) => a.value), ['fixer'], 'the hint counts');
  assert.deepEqual(filterOptions(agents, 'web code').map((a) => a.value), [], 'all words must match');
  assert.equal(SEARCH_FROM, 8, 'a search field from nine rows');
});

test('the menu opens below the field, flips above when there is no room, and never leaves the screen', () => {
  const vp = { width: 1600, height: 980 };
  const below = placeMenu({ top: 200, left: 100, width: 300, height: 44 }, 300, vp);
  assert.equal(below.above, false);
  assert.equal(below.top, 250, 'six pixels under the field');
  assert.equal(below.width, 300, 'as wide as the field');

  const low = placeMenu({ top: 880, left: 100, width: 300, height: 44 }, 300, vp);
  assert.equal(low.above, true, 'flips above near the bottom');
  assert.equal(low.top + Math.min(300, low.maxHeight), 874, 'its foot six pixels over the field');

  const right = placeMenu({ top: 200, left: 1500, width: 160, height: 44 }, 200, vp);
  assert.ok(right.left + right.width <= vp.width - 8, 'shifted left to stay on screen');
  assert.equal(right.width, 220, 'at least 220 px wide');

  const phone = placeMenu({ top: 300, left: 16, width: 361, height: 44 }, 600, { width: 393, height: 852 });
  assert.ok(phone.width <= 393 - 16);
  assert.ok(phone.maxHeight <= 852 - (300 + 44 + 6 + 8));
  assert.ok(phone.top >= 8 && phone.top + Math.min(600, phone.maxHeight) <= 852 - 8);

  const cramped = placeMenu({ top: 400, left: 0, width: 200, height: 44 }, 2000, { width: 800, height: 520 });
  assert.ok(cramped.maxHeight >= 120, 'always room for a few rows');
  assert.ok(cramped.top >= 8);
});

test('a chain parked for a missing agent comes back with the new agent on that step, and nothing else changed', () => {
  const step = (key: number, agentId: string, missing?: string): StepDraft => ({ key, agentId, mode: 'words', prompt: `step ${key}`, taskId: '', confirm: key > 1, ...(missing ? { missing } : {}) });
  const drafts = [step(1, 'researcher'), step(2, '', 'Writes internal notes.'), step(3, 'reviewer')];
  parkChain({ name: 'SMS decision', handoff: true, drafts, drafted: true, stepKey: 2 });
  assert.equal(parkedChainWaiting(), true);
  drafts[0].agentId = 'changed-after-parking';
  setParkedAgent('note-writer');
  const back = resumeSteps({ name: 'SMS decision', handoff: true, drafts: [step(1, 'researcher'), step(2, '', 'Writes internal notes.'), step(3, 'reviewer')], drafted: true, stepKey: 2, agentId: 'note-writer' });
  assert.deepEqual(back.map((d) => d.agentId), ['researcher', 'note-writer', 'reviewer']);
  assert.equal(back[1].missing, undefined, 'the note goes once the agent exists');
  const cancelled = resumeSteps({ name: 'x', handoff: true, drafts: [step(1, ''), step(2, '', 'Writes notes.')], drafted: true, stepKey: 2 });
  assert.equal(cancelled[1].missing, 'Writes notes.', 'no agent made: the step still says so');
});
