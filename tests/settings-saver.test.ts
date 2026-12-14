// Round 3 (N2, M9): the settings save and its rollback, as used by server/index.ts.
// Run: npx tsx --test tests/settings-saver.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSettingsSaver } from '../server/settings-saver.ts';
import { JsonStore, atomicWrite } from '../server/store.ts';

type S = { a: number; desk: { port: number } };

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-ss-'));
  let fail = false;
  const store = new JsonStore(dir, {
    writeFile: async (file, text) => {
      if (fail) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      await atomicWrite(file, text);
    },
  });
  let current: S = { a: 1, desk: { port: 4000 } };
  const warnings: string[] = [];
  const saver = createSettingsSaver<S>({ store, get: () => current, set: (v) => void (current = v), initial: current, log: { warn: (m) => void warnings.push(m) } });
  const disk = () => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as S;
  return { dir, saver, get: () => current, set: (v: S) => void (current = v), disk, setFail: (v: boolean) => void (fail = v), warnings };
}

test('a failed save puts the settings back to what the disk holds and the error goes on', async () => {
  const r = rig();
  try {
    await r.saver.save({ a: 2, desk: { port: 4000 } });
    r.setFail(true);
    await assert.rejects(() => r.saver.save({ a: 3, desk: { port: 4000 } }));
    assert.deepEqual(r.get(), { a: 2, desk: { port: 4000 } });
    assert.deepEqual(r.disk(), { a: 2, desk: { port: 4000 } });
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('N2: after the request desk rolls its port back, a later failed save returns to the rolled-back values, not the old ones', async () => {
  const r = rig();
  try {
    await r.saver.save({ a: 1, desk: { port: 5000 } }); // the owner asked for port 5000
    r.set({ a: 1, desk: { port: 4000 } }); // the listener could not move, so the desk puts the old port back
    await r.saver.saveCurrent();
    assert.deepEqual(r.disk().desk, { port: 4000 });
    r.setFail(true);
    await assert.rejects(() => r.saver.save({ a: 9, desk: { port: 4000 } }));
    assert.deepEqual(r.get().desk, { port: 4000 }, 'not the abandoned 5000');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('N2: a rollback save that the disk refuses is logged, never an unhandled rejection', async () => {
  const r = rig();
  const unhandled: unknown[] = [];
  const on = (e: unknown) => void unhandled.push(e);
  process.on('unhandledRejection', on);
  try {
    r.setFail(true);
    r.saver.saveCurrentInBackground();
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(unhandled.length, 0);
    assert.equal(r.warnings.length, 1);
  } finally {
    process.off('unhandledRejection', on);
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});
