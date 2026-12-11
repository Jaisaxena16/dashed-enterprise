// The one list of pages (shared/views.ts) and the places that read it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAIN_VIEW_IDS, VIEWS, VIEW_GO_KEYS, VIEW_IDS, VIEW_LABELS, isViewId } from '../shared/views.ts';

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
