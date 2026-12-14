// Review round 2 (M9): the audit route over real HTTP, restore refusing while Dashed is running, and `npm run update`
// refusing on a dirty tree and showing the real npm ci failure. A real server process on port 4795 with scratch folders
// and the fake runner; the update tests run in throwaway git repositories, never in this one.
// Run: npx tsx --test tests/review-round2-live.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SESSION_COOKIE } from '../shared/api.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'dashed.mjs');
const PORT = 4795;
const BASE = `http://127.0.0.1:${PORT}`;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-r2live-'));
const env = {
  ...process.env,
  DASHED_PORT: String(PORT),
  DASHED_DATA_DIR: path.join(scratch, 'data'),
  DASHED_DESKTOP_DIR: path.join(scratch, 'desktop'),
  DASHED_STARTUP_DIR: path.join(scratch, 'startup'),
  DASHED_LAUNCHAGENTS_DIR: path.join(scratch, 'la'),
  CLAUDE_CONFIG_DIR: path.join(scratch, 'claude'),
  DASHED_FAKE_RUNNER: '1',
  DASHED_NO_OPEN: '1',
};
let server: ChildProcess;
let cookie = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api = (p: string, init: RequestInit & { auth?: boolean } = {}) =>
  fetch(`${BASE}${p}`, { ...init, headers: { ...(init.auth === false ? {} : { cookie }), origin: BASE, 'x-dashed': '1', ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as object) } });

before(async () => {
  server = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'server', 'index.ts'), '--no-open'], { cwd: ROOT, env, stdio: 'ignore' });
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    assert.ok(Date.now() < until, 'the server did not start');
    await sleep(300);
  }
  const link = fs.readFileSync(path.join(scratch, 'data', 'launch.url'), 'utf8').trim();
  const res = await fetch(link, { redirect: 'manual' });
  const set = res.headers.get('set-cookie') ?? '';
  const m = new RegExp(`${SESSION_COOKIE}=[^;]+`).exec(set);
  assert.ok(m, 'the launch link gives a session cookie');
  cookie = m[0];
});

after(() => {
  server?.kill();
  fs.rmSync(scratch, { recursive: true, force: true });
});

test('GET /api/audit needs the session, and answers JSON, CSV and JSON lines with the right headers', async () => {
  assert.equal((await api('/api/audit', { auth: false })).status, 401);
  const put = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ notifyRuns: true }) });
  assert.equal(put.status, 200, await put.clone().text());
  const list = (await (await api('/api/audit?kind=settings.changed')).json()) as { items: { kind: string; actor: string; summary: string }[] };
  assert.ok(list.items.length >= 1);
  assert.equal(list.items[0].actor, 'you', 'a route runs as you');
  assert.match(list.items[0].summary, /notifyRuns/);

  const csv = await api('/api/audit?format=csv&kind=settings.changed');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
  assert.match(csv.headers.get('content-disposition') ?? '', /attachment; filename="dashed-activity-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.match((await csv.text()).split('\r\n')[0], /^ts,kind,actor,summary,ids,data$/);

  const jsonl = await api('/api/audit?format=jsonl');
  assert.match(jsonl.headers.get('content-type') ?? '', /ndjson/);
  const lines = (await jsonl.text()).trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.kind === 'settings.changed'));
});

test('restore refuses while Dashed is running, and changes nothing', () => {
  const dataBefore = fs.readdirSync(path.join(scratch, 'data')).sort();
  const r = spawnSync(process.execPath, [CLI, 'restore', path.join(scratch, 'no-such-backup')], { cwd: ROOT, env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(`${r.stdout}${r.stderr}`, /Dashed is running\. Run npm stop first/);
  assert.deepEqual(fs.readdirSync(path.join(scratch, 'data')).sort(), dataBefore);
  assert.ok(!fs.readdirSync(scratch).some((n) => n.includes('before-restore')));
});

/** A throwaway git checkout of the scripts, with a bare remote, so `update` can run for real without touching this repo. */
function checkout() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-r2upd-'));
  const git = (cwd: string, ...a: string[]) => spawnSync('git', a, { cwd, encoding: 'utf8' });
  const remote = path.join(dir, 'remote.git');
  const work = path.join(dir, 'work');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  fs.mkdirSync(work);
  fs.cpSync(path.join(ROOT, 'scripts'), path.join(work, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'dashed', version: '9.9.9', private: true }));
  git(work, 'init', '-b', 'main');
  git(work, 'config', 'user.email', 't@example.com');
  git(work, 'config', 'user.name', 't');
  git(work, 'add', '-A');
  git(work, 'commit', '-m', 'one');
  git(work, 'remote', 'add', 'origin', remote);
  git(work, 'push', '-u', 'origin', 'main');
  return { dir, work };
}
const updateEnv = () => ({ ...env, DASHED_PORT: '4797', DASHED_DATA_DIR: path.join(scratch, 'update-data') });

test('update refuses to run over changes that are not committed, and changes nothing', () => {
  const c = checkout();
  try {
    fs.writeFileSync(path.join(c.work, 'my-notes.txt'), 'mine');
    const r = spawnSync(process.execPath, [path.join(c.work, 'scripts', 'dashed.mjs'), 'update'], { cwd: c.work, env: updateEnv(), encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(`${r.stdout}${r.stderr}`, /not committed, so it will not update over them/);
    assert.equal(fs.readFileSync(path.join(c.work, 'my-notes.txt'), 'utf8'), 'mine');
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

test('update shows the real reason when npm ci does not finish', () => {
  const c = checkout();
  try {
    const r = spawnSync(process.execPath, [path.join(c.work, 'scripts', 'dashed.mjs'), 'update'], { cwd: c.work, env: updateEnv(), encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 1);
    assert.match(`${r.stdout}${r.stderr}`, /npm ci did not finish/);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});
