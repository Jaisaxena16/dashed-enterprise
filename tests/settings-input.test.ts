// SEC-03: PUT /api/settings with a work-folder list that is not a list of text is a 400, not a 500.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rootsFromInput } from '../server/settings-input.ts';

test('roots must be a list of strings', () => {
  assert.deepEqual(rootsFromInput(['a', 'b']), { ok: true, value: ['a', 'b'] });
  assert.deepEqual(rootsFromInput([]), { ok: true, value: [] });
  for (const bad of ['x', null, undefined, 7, {}, [1], ['a', null]]) {
    const r = rootsFromInput(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.match((r as { error: string }).error, /list of folder paths/);
  }
});

test('SEC-05: a form title or area name with hidden direction characters is refused', async () => {
  const { checkTitle } = await import('../shared/request-desk.ts');
  assert.equal(checkTitle('Help desk').ok, true);
  for (const bad of ['Help\u202Edesk', 'Help\u200Bdesk', 'Help\u2066desk\u2069'])assert.equal(checkTitle(bad).ok, false, JSON.stringify(bad));
});
