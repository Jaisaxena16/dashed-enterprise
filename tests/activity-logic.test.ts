// The Activity log panel's plain rules: kind names, the download address and sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_KINDS, actorLabel, auditPath, bytesText, kindLabel } from '../web/src/panels/activityLogic.ts';
import { AUDIT_KINDS } from '../server/audit.ts';

test('every audit kind has a plain label', () => {
  for (const k of AUDIT_KINDS) assert.ok(ACTIVITY_KINDS.some((o) => o.value === k), k);
  assert.equal(kindLabel('task.created'), 'Task added');
  assert.equal(kindLabel('something.new'), 'something.new');
});

test('the download address keeps the chosen filter', () => {
  assert.equal(auditPath({}), '/api/audit');
  assert.equal(auditPath({ kind: 'all', format: 'csv' }), '/api/audit?format=csv');
  assert.equal(auditPath({ kind: 'run.started', format: 'jsonl' }), '/api/audit?kind=run.started&format=jsonl');
  assert.equal(auditPath({ limit: 100 }), '/api/audit?limit=100');
});

test('actors and sizes read plainly', () => {
  assert.equal(actorLabel('you'), 'You');
  assert.equal(actorLabel('request desk'), 'Request form');
  assert.equal(bytesText(512), '512 bytes');
  assert.equal(bytesText(2048), '2.0 KB');
  assert.equal(bytesText(3 * 1024 * 1024), '3.0 MB');
});

import { readableTimes } from '../web/src/panels/activityLogic.ts';
test('a machine date in a summary is shown as a local readable time', () => {
  const out = readableTimes('Restored the project "Widgets" to its version from 2026-12-15T02:00:40.871Z.', 'UTC');
  assert.match(out, /15 Dec 2026/);
  assert.doesNotMatch(out, /T02:00|\.871Z/);
  assert.equal(readableTimes('nothing to change'), 'nothing to change');
});
