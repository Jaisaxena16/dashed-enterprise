// OPS-06: backup and restore of the data folder.
// Run: npx tsx --test tests/backup.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBackup, listBackupFiles, listBackups, pruneBackups, restoreBackup, verifyBackup } from '../server/backup.ts';

function seed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-bkp-'));
  const data = path.join(root, 'dashed-app');
  const put = (rel: string, text: string) => {
    const f = path.join(data, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  put('tasks-local.json', '{"tasks":[1]}');
  put('tasks-local.json.bak', '{"tasks":[]}');
  put('settings.json', '{"roots":[]}');
  put('agents.json', '{}');
  put('requests.json', '{}');
  put('audit/2026-12.jsonl', '{"a":1}\n');
  put('runs/r1.jsonl', '{"seq":1}\n');
  put('uploads/u1/file.txt', 'hello');
  // never copied
  put('session.token', 's'.repeat(64));
  put('hook.token', 'h'.repeat(64));
  put('stop.token', 't'.repeat(64));
  put('launch.url', 'http://127.0.0.1:4650/?k=abc');
  put('pid', '123');
  put('port', '4650');
  put('env', 'NOTION_TOKEN=x');
  put('request-desk.slug', 'secret-slug');
  put('logs/dashed-2026-12-01.log', 'log');
  put('pids.json', '{}');
  put('tasks-local.json.corrupt-2026', 'x');
  put('outputs/a/out.txt', 'big');
  return { root, data, put };
}

test('a backup holds the data and leaves out tokens, pid and port files, launch.url, logs and the env file', async () => {
  const { root, data } = seed();
  try {
    const files = listBackupFiles(data);
    assert.deepEqual(files, ['agents.json', 'audit/2026-12.jsonl', 'requests.json', 'runs/r1.jsonl', 'settings.json', 'tasks-local.json', 'uploads/u1/file.txt']);
    const made = await createBackup(data, path.join(root, 'out'), { version: '1.1.0', now: new Date('2026-12-14T01:02:03Z') });
    assert.equal(made.name, 'dashed-backup-2026-12-14T01-02-03-000Z');
    assert.equal(made.manifest.version, '1.1.0');
    assert.deepEqual(made.manifest.files.map((f) => f.path), files);
    for (const f of made.manifest.files) assert.match(f.sha256, /^[a-f0-9]{64}$/);
    assert.ok(!fs.existsSync(path.join(made.dir, 'session.token')));
    assert.ok(!JSON.stringify(made.manifest).includes('token'));
    assert.deepEqual((await verifyBackup(made.dir)).problems, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify refuses a changed file, a missing file, a missing manifest and a path that climbs out', async () => {
  const { root, data } = seed();
  try {
    const made = await createBackup(data, path.join(root, 'out'), { version: '1.1.0' });
    fs.writeFileSync(path.join(made.dir, 'settings.json'), '{"roots":["x"]}');
    fs.rmSync(path.join(made.dir, 'agents.json'));
    const v = await verifyBackup(made.dir);
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => p.includes('settings.json') && p.includes('checksum')));
    assert.ok(v.problems.some((p) => p.includes('agents.json') && p.includes('missing')));
    assert.equal((await verifyBackup(path.join(root, 'nowhere'))).ok, false);
    const m = JSON.parse(fs.readFileSync(path.join(made.dir, 'manifest.json'), 'utf8'));
    m.files.push({ path: '../evil.txt', bytes: 1, sha256: 'x' });
    fs.writeFileSync(path.join(made.dir, 'manifest.json'), JSON.stringify(m));
    assert.ok((await verifyBackup(made.dir)).problems.some((p) => /not allowed/.test(p)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('restore moves the current data aside, copies the backup in, and keeps the backups folder with the live data', async () => {
  const { root, data, put } = seed();
  try {
    const made = await createBackup(data, path.join(data, 'backups'), { version: '1.1.0', now: new Date('2026-12-14T01:00:00Z') });
    put('tasks-local.json', '{"tasks":[1,2,3]}'); // changed after the backup
    put('extra.json', 'only in the new data');
    const r = await restoreBackup(data, made.dir, { now: new Date('2026-12-14T02:00:00Z') });
    assert.ok(r.movedTo && r.movedTo.includes('.before-restore-2026-12-14T02-00-00-000Z'));
    assert.equal(fs.readFileSync(path.join(data, 'tasks-local.json'), 'utf8'), '{"tasks":[1]}');
    assert.ok(!fs.existsSync(path.join(data, 'extra.json')));
    assert.equal(fs.readFileSync(path.join(r.movedTo!, 'extra.json'), 'utf8'), 'only in the new data', 'the old data is kept, not deleted');
    assert.equal(listBackups(path.join(data, 'backups')).length, 1, 'the backup history stays with the live data');
    assert.ok(fs.existsSync(path.join(data, 'uploads', 'u1', 'file.txt')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('restore refuses a bad backup and leaves the data exactly as it was', async () => {
  const { root, data } = seed();
  try {
    const made = await createBackup(data, path.join(root, 'out'), { version: '1.1.0' });
    fs.writeFileSync(path.join(made.dir, 'tasks-local.json'), 'tampered');
    await assert.rejects(() => restoreBackup(data, made.dir), /checksum/);
    assert.equal(fs.readFileSync(path.join(data, 'tasks-local.json'), 'utf8'), '{"tasks":[1]}');
    assert.deepEqual(fs.readdirSync(root).sort(), ['dashed-app', 'out']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prune keeps the newest 10 backups and ignores folders that are not finished backups', async () => {
  const { root, data } = seed();
  try {
    const parent = path.join(root, 'backups');
    for (let i = 0; i < 13; i++) await createBackup(data, parent, { version: '1', now: new Date(Date.UTC(2026, 11, 1, 0, i)) });
    fs.mkdirSync(path.join(parent, 'dashed-backup-unfinished'));
    fs.mkdirSync(path.join(parent, 'mine'));
    assert.equal(listBackups(parent).length, 13);
    const gone = pruneBackups(parent);
    assert.equal(gone.length, 3);
    const left = listBackups(parent);
    assert.equal(left.length, 10);
    assert.equal(left[0].created, new Date(Date.UTC(2026, 11, 1, 0, 12)).toISOString());
    assert.ok(fs.existsSync(path.join(parent, 'mine')));
    assert.ok(fs.existsSync(path.join(parent, 'dashed-backup-unfinished')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
