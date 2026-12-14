// OPS-03: when the disk refuses a save, the task change is taken back, the app is not told it worked, and the route says 503.
// Run: npx tsx --test tests/tasks-save-failure.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerEvent } from '../shared/api.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import { Bus } from '../server/events.ts';
import { createTasksWith } from '../server/integrations/notion.ts';
import { JsonStore, StoreWriteError, atomicWrite } from '../server/store.ts';

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-tsf-'));
  let fail = false;
  const store = new JsonStore(dir, {
    writeFile: async (file, text) => {
      if (fail) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      await atomicWrite(file, text);
    },
  });
  const bus = new Bus();
  const events: ServerEvent[] = [];
  bus.on((e) => events.push(e));
  const noop = () => undefined;
  const tasks = createTasksWith(
    { store, bus, log: { info: noop, warn: noop, error: noop, debug: noop } as never, settings: () => ({ ...DEFAULT_SETTINGS }) },
    { env: {}, updateSettings: async () => ({ ...DEFAULT_SETTINGS }) },
  );
  return { dir, tasks, store, events, setFail: (v: boolean) => void (fail = v) };
}

test('create: a failed save leaves no task in memory, sends no event and the id is not used up', async () => {
  const r = rig();
  try {
    const first = await r.tasks.create({ title: 'Kept' });
    r.setFail(true);
    const before = r.events.length;
    await assert.rejects(() => r.tasks.create({ title: 'Lost' }), (e) => e instanceof StoreWriteError);
    assert.deepEqual(r.tasks.list().map((t) => t.title), ['Kept']);
    assert.equal(r.events.length, before, 'the app was told nothing');
    assert.equal(r.store.health().writable, false);
    r.setFail(false);
    const next = await r.tasks.create({ title: 'After' });
    assert.notEqual(next.id, first.id);
    assert.equal(next.id, 'local-2', 'the failed task did not use up a number');
    assert.deepEqual(r.tasks.list().map((t) => t.title).sort(), ['After', 'Kept']);
    assert.equal(r.store.health().writable, true);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('update and delete: a failed save takes the change back', async () => {
  const r = rig();
  try {
    const t = await r.tasks.create({ title: 'Original' });
    r.setFail(true);
    await assert.rejects(() => r.tasks.update(t.id, { title: 'Changed' }), (e) => e instanceof StoreWriteError);
    assert.equal(r.tasks.get(t.id)?.title, 'Original');
    await assert.rejects(() => r.tasks.remove(t.id), (e) => e instanceof StoreWriteError);
    assert.equal(r.tasks.get(t.id)?.title, 'Original', 'the task is still there');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});
