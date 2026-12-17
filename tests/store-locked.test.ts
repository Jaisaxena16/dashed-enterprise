// A data file that another program keeps locked at start (Defender, a backup tool, the indexer) is never replaced:
// not by its .bak, not by an empty start, and no later save may write over it. Dashed waits longer first, then holds
// that store read-only and says so.
// Run: npx tsx --test tests/store-locked.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore, StoreWriteError, type StoreNotice } from '../server/store.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-locked-'));
const busy = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('a main file that stays locked is kept: saves to it are refused and you are told', async () => {
  const dir = tmp();
  try {
    const main = path.join(dir, 'tasks-local.json');
    fs.writeFileSync(main, JSON.stringify({ tasks: [{ id: 'keep-me' }] }));
    let locked = true;
    const store = new JsonStore(dir, {
      lockWaitMs: 50,
      readFileSync: (f) => {
        if (locked && f === main) throw busy();
        return fs.readFileSync(f, 'utf8');
      },
    });
    const notices: StoreNotice[] = [];
    store.onNotice((n) => notices.push(n));
    assert.deepEqual(store.read('tasks-local', { tasks: [] }), { tasks: [] });
    assert.deepEqual(notices.map((n) => n.kind), ['locked']);
    assert.match(notices[0].text, /another program/i);
    assert.doesNotMatch(notices[0].text, /tasks-local/);
    locked = false; // the lock clears, but what Dashed holds in memory is not the file's content
    await assert.rejects(() => store.write('tasks-local', { tasks: [{ id: 'new' }] }), (err) => err instanceof StoreWriteError);
    await assert.rejects(() => store.write('tasks-local', { tasks: [{ id: 'new2' }] }), (err) => err instanceof StoreWriteError);
    assert.deepEqual(readJson(main), { tasks: [{ id: 'keep-me' }] }, 'the real file is untouched');
    assert.equal(fs.existsSync(`${main}.bak`), false, 'and was not rotated away');
    assert.deepEqual(store.read('tasks-local', { tasks: ['x'] }), { tasks: [] }, 'memory stays at what was served');
    assert.equal(store.health().writable, false);
    assert.deepEqual(store.health().failing, ['tasks-local']);
    // A fresh start once the lock is gone reads the real file.
    assert.deepEqual(new JsonStore(dir).read('tasks-local', { tasks: [] }), { tasks: [{ id: 'keep-me' }] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with a .bak, a locked main file is neither overwritten by the .bak nor by the next save', async () => {
  const dir = tmp();
  try {
    const main = path.join(dir, 'agents.json');
    fs.writeFileSync(main, JSON.stringify({ v: 'newest' }));
    fs.writeFileSync(`${main}.bak`, JSON.stringify({ v: 'older' }));
    const store = new JsonStore(dir, {
      lockWaitMs: 50,
      readFileSync: (f) => {
        if (f === main) throw busy();
        return fs.readFileSync(f, 'utf8');
      },
    });
    const notices: StoreNotice[] = [];
    store.onNotice((n) => notices.push(n));
    assert.deepEqual(store.read('agents', null), { v: 'older' }, 'the older copy is shown, read-only');
    assert.deepEqual(notices.map((n) => n.kind), ['locked']);
    await assert.rejects(() => store.write('agents', { v: 'changed' }), (err) => err instanceof StoreWriteError);
    assert.deepEqual(readJson(main), { v: 'newest' });
    assert.deepEqual(readJson(`${main}.bak`), { v: 'older' });
    assert.equal(fs.readdirSync(dir).filter((x) => x.includes('.corrupt-')).length, 0);
    // Other stores still save normally.
    await store.write('settings', { a: 1 });
    assert.deepEqual(readJson(path.join(dir, 'settings.json')), { a: 1 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a lock that lasts about a second is waited out by default', () => {
  const dir = tmp();
  try {
    const main = path.join(dir, 'tasks-local.json');
    fs.writeFileSync(main, JSON.stringify({ tasks: ['newest'] }));
    const until = Date.now() + 1000;
    const store = new JsonStore(dir, {
      readFileSync: (f) => {
        if (f === main && Date.now() < until) throw busy();
        return fs.readFileSync(f, 'utf8');
      },
    });
    assert.deepEqual(store.read('tasks-local', null), { tasks: ['newest'] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
