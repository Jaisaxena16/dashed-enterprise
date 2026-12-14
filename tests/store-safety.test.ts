// QA findings OPS-01, OPS-02 and OPS-03: a damaged data file is kept and reported, the last good copy is never
// overwritten by a damaged one, and a write that fails is reported instead of pretending it worked.
// Run: npx tsx --test tests/store-safety.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore, StoreWriteError, atomicWrite, type StoreNotice } from '../server/store.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-safety-'));
const names = (dir: string) => fs.readdirSync(dir).sort();
const corrupt = (dir: string, base: string) => names(dir).filter((n) => n.startsWith(`${base}.corrupt-`));

test('OPS-01: a truncated main file with a good .bak is recovered, logged, and the .bak survives the next writes', async () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'tasks-local.json'), JSON.stringify({ tasks: ['one'] }));
    fs.copyFileSync(path.join(dir, 'tasks-local.json'), path.join(dir, 'tasks-local.json.bak'));
    fs.writeFileSync(path.join(dir, 'tasks-local.json'), '{"tasks":["one","tw'); // a crash mid-write
    const store = new JsonStore(dir);
    const notices: StoreNotice[] = [];
    store.onNotice((n) => notices.push(n));
    const value = store.read<{ tasks: string[] }>('tasks-local', { tasks: [] });
    assert.deepEqual(value, { tasks: ['one'] });
    assert.equal(notices.length, 1);
    assert.equal(notices[0].kind, 'recovered');
    assert.match(notices[0].text, /restored your tasks from the last good copy/i);
    assert.equal(corrupt(dir, 'tasks-local.json').length, 1, 'the damaged file is kept');
    // Next two writes: .bak must never be empty or unreadable.
    await store.write('tasks-local', { tasks: ['one', 'two'] });
    assert.ok(fs.statSync(path.join(dir, 'tasks-local.json.bak')).size > 0);
    JSON.parse(fs.readFileSync(path.join(dir, 'tasks-local.json.bak'), 'utf8'));
    await store.write('tasks-local', { tasks: ['one', 'two', 'three'] });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tasks-local.json.bak'), 'utf8')), { tasks: ['one', 'two'] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPS-01: atomicWrite never copies a damaged main file over the last good .bak', async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'x.json');
    fs.writeFileSync(`${file}.bak`, '{"good":true}');
    fs.writeFileSync(file, ''); // zero bytes
    await atomicWrite(file, '{"next":1}');
    assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), '{"good":true}');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"next":1}');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPS-02: garbage in the main file and in .bak starts empty, keeps both files and says so', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'settings.json'), '{not json');
    fs.writeFileSync(path.join(dir, 'settings.json.bak'), 'garbage');
    const store = new JsonStore(dir);
    const notices: StoreNotice[] = [];
    store.onNotice((n) => notices.push(n));
    assert.deepEqual(store.read('settings', { roots: [] }), { roots: [] });
    assert.equal(notices.length, 1);
    assert.equal(notices[0].kind, 'empty');
    assert.equal(corrupt(dir, 'settings.json').length, 1);
    assert.equal(corrupt(dir, 'settings.json.bak').length, 1);
    assert.ok(!names(dir).includes('settings.json'), 'the damaged file is moved, not left to be overwritten');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing file is a normal first start: no notice, no corrupt copy', () => {
  const dir = tmp();
  try {
    const store = new JsonStore(dir);
    const notices: StoreNotice[] = [];
    store.onNotice((n) => notices.push(n));
    assert.deepEqual(store.read('agents', { a: 1 }), { a: 1 });
    assert.deepEqual(notices, []);
    assert.deepEqual(names(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPS-03: a failed write rejects with StoreWriteError, rolls the cache back and reports writable:false until one works', async () => {
  const dir = tmp();
  try {
    let fail = true;
    const store = new JsonStore(dir, {
      writeFile: async (file, text) => {
        if (fail) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
        await atomicWrite(file, text);
      },
    });
    assert.deepEqual(store.read('tasks-local', { v: 0 }), { v: 0 });
    assert.equal(store.health().writable, true);
    await assert.rejects(() => store.write('tasks-local', { v: 1 }), (err) => err instanceof StoreWriteError);
    assert.deepEqual(store.read('tasks-local', { v: 99 }), { v: 0 }, 'the cache is back to what the disk holds');
    assert.equal(store.health().writable, false);
    assert.match(store.health().error ?? '', /EPERM/);
    fail = false;
    await store.write('tasks-local', { v: 2 });
    assert.equal(store.health().writable, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tasks-local.json'), 'utf8')), { v: 2 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
