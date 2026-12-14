// The new CLI commands (version, backup, restore) run for real against a scratch data folder, plus the small helpers behind
// them (data folder checks, uptime text, the dirty-tree test, parseArgs for --out and the restore folder).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  dataFolderProblem,
  parseArgs,
  treeIsDirty,
  uptimeText,
  absoluteDataDirEnv,
  LEFTOVER_FILES,
  deletionPlan,
  // @ts-expect-error plain .mjs script without types
} from '../scripts/dashed-lib.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'dashed.mjs');

test('parseArgs reads --version, --out and the restore folder', () => {
  assert.equal(parseArgs(['--version']).command, 'version');
  assert.equal(parseArgs(['-v']).command, 'version');
  const b = parseArgs(['backup', '--out', 'D:\\x']);
  assert.equal(b.command, 'backup');
  assert.equal(b.flags.out, 'D:\\x');
  assert.equal(parseArgs(['backup', '--out=/tmp/y']).flags.out, '/tmp/y');
  assert.equal(parseArgs(['backup', '--out']).errors.length, 1);
  const r = parseArgs(['restore', '/b/one']);
  assert.equal(r.command, 'restore');
  assert.equal(r.flags.folder, '/b/one');
  assert.equal(r.errors.length, 0);
  assert.equal(parseArgs(['update']).command, 'update');
});

test('uptimeText and treeIsDirty', () => {
  assert.equal(uptimeText(1), '1 second');
  assert.equal(uptimeText(125), '2 minutes');
  assert.equal(uptimeText(3 * 3600 + 12 * 60), '3 hours 12 minutes');
  assert.equal(uptimeText(86400 + 7200), '1 day 2 hours');
  assert.equal(treeIsDirty(''), false);
  assert.equal(treeIsDirty('\n'), false);
  assert.equal(treeIsDirty(' M server/a.ts\n'), true);
  assert.equal(treeIsDirty('?? new.txt'), true);
});

test('OPS-07: a relative DASHED_DATA_DIR becomes a folder under the current folder', () => {
  assert.equal(absoluteDataDirEnv('mydata', '/work', 'linux'), '/work/mydata');
  assert.equal(absoluteDataDirEnv('/abs/d', '/work', 'linux'), '/abs/d');
  assert.equal(absoluteDataDirEnv('', '/work', 'linux'), undefined);
  assert.equal(absoluteDataDirEnv('d', 'C:\\w', 'win32'), 'C:\\w\\d');
});

test('OPS-08: a data folder that is a file, or cannot be written, gives a plain sentence', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-dfp-'));
  try {
    const file = path.join(scratch, 'afile');
    fs.writeFileSync(file, 'x');
    const msg = String(dataFolderProblem(file, fs));
    assert.match(msg, /cannot use .* as its data folder/);
    assert.match(msg, /file, not a folder/);
    assert.ok(!/ENOTDIR|EEXIST/.test(msg));
    assert.equal(dataFolderProblem(path.join(scratch, 'fine', 'deeper'), fs), undefined);
    const readOnly = {
      mkdirSync: () => undefined,
      writeFileSync: () => {
        throw Object.assign(new Error('EACCES: nope'), { code: 'EACCES' });
      },
      rmSync: () => undefined,
    };
    assert.match(String(dataFolderProblem('/x', readOnly)), /read-only/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('OPS-04 and OPS-11: the delete plan knows every store, and uninstall clears the secret files', () => {
  const names = [
    'tasks-local.json',
    'dispatch-jobs.json',
    'dispatch-chains.json',
    'orchestrator.json',
    'chainRuns.json',
    'notices.json',
    'audit',
    'backups',
    'tasks-local.json.corrupt-2026-12-14T00-00-00-000Z',
    'my-notes.txt',
  ];
  const plan = deletionPlan('/home/a/custom', { home: '/home/a', list: () => names, isDefault: false, repo: '/home/a/dashed' } as never) as { names: string[] };
  for (const n of names.filter((x) => x !== 'my-notes.txt')) assert.ok(plan.names.includes(n), n);
  assert.ok(!plan.names.includes('my-notes.txt'));
  for (const f of ['launch.url', 'session.token', 'hook.token']) assert.ok(LEFTOVER_FILES.includes(f), f);
});

test('the real CLI: --version, backup, restore, and a tampered backup is refused', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-bk-'));
  try {
    const data = path.join(scratch, 'data');
    fs.mkdirSync(path.join(data, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(data, 'tasks-local.json'), JSON.stringify({ tasks: [{ id: 'a' }] }));
    fs.writeFileSync(path.join(data, 'session.token'), 'secret-token-value');
    fs.writeFileSync(path.join(data, 'launch.url'), 'http://127.0.0.1:4799/?k=secret');
    fs.writeFileSync(path.join(data, 'logs', 'x.log'), 'log');
    const env = { ...process.env, DASHED_DATA_DIR: data, DASHED_PORT: '4799' };
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });

    const v = run('--version');
    assert.equal(v.status, 0, v.stderr);
    assert.equal(v.stdout.trim(), `Dashed ${JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version}`);

    const out = path.join(scratch, 'out');
    const b = run('backup', '--out', out);
    assert.equal(b.status, 0, b.stderr + b.stdout);
    assert.match(b.stdout, /Backup made: /);
    const [name] = fs.readdirSync(out);
    const folder = path.join(out, name);
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.files.map((f: { path: string }) => f.path), ['tasks-local.json']);
    assert.ok(!fs.existsSync(path.join(folder, 'session.token')));
    assert.ok(!fs.existsSync(path.join(folder, 'launch.url')));
    assert.ok(!fs.existsSync(path.join(folder, 'logs')));

    // Damage the data, then restore: the data comes back and the damaged copy is kept aside.
    fs.writeFileSync(path.join(data, 'tasks-local.json'), 'garbage');
    const r = run('restore', folder);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'tasks-local.json'), 'utf8')).tasks[0].id, 'a');
    const aside = fs.readdirSync(scratch).filter((n) => n.startsWith('data.before-restore-'));
    assert.equal(aside.length, 1);
    assert.equal(fs.readFileSync(path.join(scratch, aside[0], 'tasks-local.json'), 'utf8'), 'garbage');

    // A tampered backup is refused and nothing changes.
    fs.writeFileSync(path.join(folder, 'tasks-local.json'), 'tampered');
    const before = fs.readFileSync(path.join(data, 'tasks-local.json'), 'utf8');
    const bad = run('restore', folder);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr + bad.stdout, /Nothing was changed/);
    assert.equal(fs.readFileSync(path.join(data, 'tasks-local.json'), 'utf8'), before);

    const none = run('restore');
    assert.notEqual(none.status, 0);
    assert.match(none.stderr + none.stdout, /Say which backup/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
