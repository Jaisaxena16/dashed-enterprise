// The one list of pages (shared/views.ts) and the places that read it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_HINT_TEXT } from '../web/src/home/keymap.ts';
import { GO_KEYS_TEXT, MAIN_VIEW_IDS, VIEWS, VIEW_GO_KEYS, VIEW_IDS, VIEW_LABELS, isViewId } from '../shared/views.ts';

test('main pages come first in rail order and Settings is last with no number key', () => {
  assert.deepEqual(MAIN_VIEW_IDS, ['home', 'tasks', 'agents', 'runs', 'requests', 'sessions']);
  assert.equal(VIEWS[VIEWS.length - 1].id, 'settings');
  assert.equal(VIEWS[VIEWS.length - 1].key, null);
  assert.deepEqual(VIEWS.filter((v) => v.key !== null).map((v) => v.key), MAIN_VIEW_IDS.map((_, i) => String(i + 1)), 'number keys follow the list');
});

test('only the listed pages are views', () => {
  assert.equal(isViewId('not-a-page'), false);
  assert.equal(isViewId(''), false);
  assert.equal(isViewId('requests'), true);
});

test('ids, labels and shortcuts are each unique', () => {
  assert.equal(new Set(VIEW_IDS).size, VIEWS.length);
  assert.equal(new Set(Object.values(VIEW_LABELS)).size, VIEWS.length);
  const keys = VIEWS.flatMap((v) => (v.goKey ? [v.goKey] : []));
  assert.equal(new Set(keys).size, keys.length, 'no letter opens two pages');
  assert.equal(VIEW_GO_KEYS.q, 'requests');
});

test('F-04: the go-to hint names exactly the letters that work after G', () => {
  assert.equal(GO_KEYS_TEXT, 'H, T, A, R, Q or S');
  for (const letter of GO_KEYS_TEXT.split(/, | or /)) assert.ok(VIEW_GO_KEYS[letter.toLowerCase()], `${letter} opens a page`);
});

test('A11Y-08: the spoken shortcut hint counts the pages that have a number key', () => {
  assert.match(KEY_HINT_TEXT, /1 to 6 for the pages/);
  assert.doesNotMatch(KEY_HINT_TEXT, /7/);
});

test('F-03: the address bar names the page, and only a real page', async () => {
  const { hashForView, viewFromHash } = await import('../web/src/route.ts');
  for (const id of VIEW_IDS) assert.equal(viewFromHash(hashForView(id)), id, `${id} round-trips`);
  assert.equal(hashForView('tasks'), '#/tasks');
  assert.equal(viewFromHash('#/tasks/'), 'tasks');
  assert.equal(viewFromHash(''), null);
  assert.equal(viewFromHash('#'), null);
  assert.equal(viewFromHash('#/nope'), null);
  assert.equal(viewFromHash('#/tasks/extra'), null);
  assert.equal(viewFromHash('#section-2'), null);
});
