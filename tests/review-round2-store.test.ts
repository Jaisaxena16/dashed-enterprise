// Review round 2 (I1, M1, M8): overlapping saves, transient read errors, and per-file health.
// Run: npx tsx --test tests/review-round2-store.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import { Bus } from '../server/events.ts';
import { createTasksWith } from '../server/integrations/notion.ts';
import { JsonStore, StoreWriteError, atomicWrite } from '../server/store.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-r2-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const busy = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });

test('I1: two overlapping saves where the first fails: both are refused and memory equals the disk', async () => {
  const dir = tmp();
  try {
    let calls = 0;
    const store = new JsonStore(dir, {
      writeFile: async (file, text) => {
        calls++;
        await sleep(20);
        if (calls === 2) throw busy(); // the first change after the seed
        await atomicWrite(file, text);
      },
    });
    store.read('doc', { list: [] as string[] });
    await store.write('doc', { list: ['Seed'] });
    const a = store.write('doc', { list: ['Seed', 'A'] });
    const b = store.write('doc', { list: ['Seed', 'A', 'B'] });
    const [ra, rb] = await Promise.allSettled([a, b]);
    assert.equal(ra.status, 'rejected');
    assert.equal(rb.status, 'rejected', 'B was built on A, which never reached the disk, so it is refused too');
    assert.ok((rb as PromiseRejectedResult).reason instanceof StoreWriteError);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'doc.json'), 'utf8')), { list: ['Seed'] });
    assert.deepEqual(store.durable('doc'), { list: ['Seed'] });
    assert.deepEqual(store.read('doc', null), { list: ['Seed'] });
    // The next change works and lands on the last durable state.
    await store.write('doc', { list: ['Seed', 'C'] });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'doc.json'), 'utf8')), { list: ['Seed', 'C'] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('I1: two tasks created together, the first save fails: neither is kept in memory or on disk, and a later one works', async () => {
  const dir = tmp();
  try {
    let calls = 0;
    const store = new JsonStore(dir, {
      writeFile: async (file, text) => {
        calls++;
        await sleep(20);
        if (calls === 2) throw busy();
        await atomicWrite(file, text);
      },
    });
    const noop = () => undefined;
    const tasks = createTasksWith(
      { store, bus: new Bus(), log: { info: noop, warn: noop, error: noop, debug: noop } as never, settings: () => ({ ...DEFAULT_SETTINGS }) },
      { env: {}, updateSettings: async () => ({ ...DEFAULT_SETTINGS }) },
    );
    await tasks.create({ title: 'Seed' });
    const results = await Promise.allSettled([tasks.create({ title: 'A' }), tasks.create({ title: 'B' })]);
    assert.deepEqual(results.map((r) => r.status), ['rejected', 'rejected']);
    const onDisk = () => (JSON.parse(fs.readFileSync(path.join(dir, 'tasks-local.json'), 'utf8')) as { tasks: { title: string }[] }).tasks.map((t) => t.title);
    assert.deepEqual(tasks.list().map((t) => t.title), ['Seed']);
    assert.deepEqual(onDisk(), ['Seed']);
    await tasks.create({ title: 'C' });
    assert.deepEqual(tasks.list().map((t) => t.title).sort(), ['C', 'Seed']);
    assert.deepEqual(onDisk().sort(), ['C', 'Seed']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M8: health names the file that cannot be saved, and a good save of another file does not hide it', async () => {
  const dir = tmp();
  try {
    const store = new JsonStore(dir, {
      writeFile: async (file, text) => {
        if (file.includes('tasks-local')) throw busy();
        await atomicWrite(file, text);
      },
    });
    await assert.rejects(() => store.write('tasks-local', { tasks: [] }));
    await store.write('notices', []);
    const h = store.health();
    assert.equal(h.writable, false);
    assert.deepEqual(h.failing, ['tasks-local']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M1: a read that is only locked for a moment is retried, never treated as damage', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'tasks-local.json'), JSON.stringify({ tasks: ['newest'] }));
    fs.writeFileSync(path.join(dir, 'tasks-local.json.bak'), JSON.stringify({ tasks: ['older'] }));
    let n = 0;
    const store = new JsonStore(dir, {
      readFileSync: (file) => {
        if (file.endsWith('tasks-local.json') && n++ < 2) throw busy();
        return fs.readFileSync(file, 'utf8');
      },
    });
    assert.deepEqual(store.read('tasks-local', null), { tasks: ['newest'] });
    assert.equal(fs.readdirSync(dir).filter((x) => x.includes('.corrupt-')).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M1: when the damaged file cannot be moved aside, it is not overwritten by the .bak copy', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'tasks-local.json'), '{"tasks": [broken');
    fs.writeFileSync(path.join(dir, 'tasks-local.json.bak'), JSON.stringify({ tasks: ['good'] }));
    const store = new JsonStore(dir, {
      renameSync: () => {
        throw busy();
      },
    });
    assert.deepEqual(store.read('tasks-local', null), { tasks: ['good'] });
    assert.equal(fs.readFileSync(path.join(dir, 'tasks-local.json'), 'utf8'), '{"tasks": [broken', 'the damaged file is still exactly as it was');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
