// Review round 2 and 3 (M7, M9, N4): the audit route over real HTTP, restore refusing while Dashed is running, and
// `npm run update` refusing on a dirty tree and showing the real npm ci failure, also on the path where Dashed was running.
// Real server processes on ports the operating system picks (never a fixed one) with scratch folders and the fake runner.
// A server counts as ours only when its /api/health fingerprint matches the stop token in its own scratch data folder, so
// a foreign program that happens to hold a port is never mistaken for Dashed. The update tests run in throwaway git
// repositories, never in this one.
// Run: npx tsx --test tests/review-round2-live.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SESSION_COOKIE } from '../shared/api.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'dashed.mjs');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-r2live-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A port the operating system hands out. The Vite dev port (port + 2) and the request form port are kept clear of it. */
async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const s = net.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
    if (port < 60_000) return port;
  }
}

const envFor = (port: number, name: string) => ({
  ...process.env,
  DASHED_PORT: String(port),
  DASHED_DATA_DIR: path.join(scratch, name, 'data'),
  DASHED_DESKTOP_DIR: path.join(scratch, name, 'desktop'),
  DASHED_STARTUP_DIR: path.join(scratch, name, 'startup'),
  DASHED_LAUNCHAGENTS_DIR: path.join(scratch, name, 'la'),
  CLAUDE_CONFIG_DIR: path.join(scratch, name, 'claude'),
  DASHED_FAKE_RUNNER: '1',
  DASHED_NO_OPEN: '1',
});

/** True only when the server on `port` is the Dashed whose stop token is in `dataDir` (the same hash the CLI checks). */
async function isOurs(port: number, dataDir: string): Promise<boolean> {
  try {
    const token = fs.readFileSync(path.join(dataDir, 'stop.token'), 'utf8').trim();
    const want = createHash('sha256').update(`dashed-health|${token}`).digest('hex').slice(0, 32);
    const body = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { id?: string };
    return body.id === want;
  } catch {
    return false;
  }
}

async function startServer(name: string): Promise<{ child: ChildProcess; port: number; base: string; env: NodeJS.ProcessEnv; dataDir: string }> {
  const port = await freePort();
  const env = envFor(port, name);
  const dataDir = env.DASHED_DATA_DIR as string;
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'server', 'index.ts'), '--no-open'], { cwd: ROOT, env, stdio: 'ignore' });
  const until = Date.now() + 60_000;
  while (!(await isOurs(port, dataDir))) {
    assert.ok(Date.now() < until, 'the server did not start');
    await sleep(300);
  }
  return { child, port, base: `http://127.0.0.1:${port}`, env, dataDir };
}

let main: Awaited<ReturnType<typeof startServer>>;
let cookie = '';
const api = (p: string, init: RequestInit & { auth?: boolean } = {}) =>
  fetch(`${main.base}${p}`, {
    ...init,
    headers: { ...(init.auth === false ? {} : { cookie }), origin: main.base, 'x-dashed': '1', ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as object) },
  });

before(async () => {
  main = await startServer('main');
  const link = fs.readFileSync(path.join(main.dataDir, 'launch.url'), 'utf8').trim();
  const res = await fetch(link, { redirect: 'manual' });
  const m = new RegExp(`${SESSION_COOKIE}=[^;]+`).exec(res.headers.get('set-cookie') ?? '');
  assert.ok(m, 'the launch link gives a session cookie');
  cookie = m[0];
});

after(async () => {
  if (main && main.child.exitCode === null) {
    const exited = new Promise((r) => main.child.once('exit', r));
    main.child.kill();
    await Promise.race([exited, sleep(10_000)]);
  }
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** spawn and collect output without blocking the event loop, so child processes this test started can be reaped. */
function runAsync(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }, timeoutMs: number): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

test('a foreign program on a port is not taken for Dashed', async () => {
  const fake = net.createServer((sock) => sock.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}'));
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  try {
    assert.equal(await isOurs((fake.address() as net.AddressInfo).port, main.dataDir), false);
    assert.equal(await isOurs(main.port, main.dataDir), true);
  } finally {
    fake.close();
  }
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

test('restore refuses while Dashed is running', () => {
  const r = spawnSync(process.execPath, [CLI, 'restore', path.join(scratch, 'no-such-backup')], { cwd: ROOT, env: main.env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(`${r.stdout}${r.stderr}`, /Dashed is running\. Run npm stop first/);
  assert.ok(!fs.readdirSync(path.dirname(main.dataDir)).some((n) => n.includes('before-restore')));
});

// The real server answers /api/health before its start-up recovery has saved runs.json and the rest, so its own data folder
// can change at any moment for reasons that have nothing to do with restore. Here a stand-in answers the health check and
// nothing else writes to the folder, so every name and every byte must be the same afterwards.
test('a refused restore changes nothing in the data folder', async () => {
  const env = envFor(await freePort(), 'quiet');
  const dataDir = env.DASHED_DATA_DIR as string;
  const token = 'q'.repeat(64);
  const id = createHash('sha256').update(`dashed-health|${token}`).digest('hex').slice(0, 32);
  const standIn = http.createServer((_req, res) => res.setHeader('content-type', 'application/json').end(JSON.stringify({ ok: true, id })));
  await new Promise<void>((r) => standIn.listen(Number(env.DASHED_PORT), '127.0.0.1', r));
  try {
    fs.mkdirSync(path.join(dataDir, 'runs'), { recursive: true });
    for (const [name, text] of [['port', env.DASHED_PORT], ['stop.token', token], ['runs.json', '[]'], ['settings.json', '{}'], [path.join('runs', 'a.jsonl'), '{"seq":1}\n']]) {
      fs.writeFileSync(path.join(dataDir, name), text);
    }
    const snapshot = () =>
      fs
        .readdirSync(path.dirname(dataDir), { recursive: true, withFileTypes: true })
        .map((d) => path.join(d.parentPath, d.name))
        .sort()
        .map((p) => [path.relative(scratch, p), fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : 'folder']);
    const before = snapshot();
    const r = await runAsync(process.execPath, [CLI, 'restore', path.join(scratch, 'no-such-backup')], { cwd: ROOT, env }, 60_000);
    assert.equal(r.status, 1);
    assert.match(`${r.stdout}${r.stderr}`, /Dashed is running\. Run npm stop first/);
    assert.deepEqual(snapshot(), before);
  } finally {
    standIn.closeAllConnections();
    await new Promise((r) => standIn.close(r));
  }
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
  return { dir, work, cli: path.join(work, 'scripts', 'dashed.mjs') };
}

test('update refuses to run over changes that are not committed, and changes nothing', async () => {
  const c = checkout();
  try {
    fs.writeFileSync(path.join(c.work, 'my-notes.txt'), 'mine');
    const r = spawnSync(process.execPath, [c.cli, 'update'], { cwd: c.work, env: envFor(await freePort(), 'upd1'), encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(`${r.stdout}${r.stderr}`, /not committed, so it will not update over them/);
    assert.equal(fs.readFileSync(path.join(c.work, 'my-notes.txt'), 'utf8'), 'mine');
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

test('update shows the real reason when npm ci does not finish', async () => {
  const c = checkout();
  try {
    const r = spawnSync(process.execPath, [c.cli, 'update'], { cwd: c.work, env: envFor(await freePort(), 'upd2'), encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 1);
    assert.match(`${r.stdout}${r.stderr}`, /npm ci did not finish/);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

test('M7: with Dashed running, the failure is printed before the restart is tried, and a failed restart does not hide it', async () => {
  const running = await startServer('upd3');
  const c = checkout();
  try {
    // Run the update asynchronously: a spawnSync here blocks this process, so the server child it started could not be
    // reaped once the update stops it, and on Mac and Linux the unreaped (zombie) process would still answer kill(pid, 0).
    const r = await runAsync(process.execPath, [c.cli, 'update'], { cwd: c.work, env: running.env }, 180_000);
    const out = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 1, out);
    const failureAt = out.indexOf('npm ci did not finish');
    const restartAt = out.indexOf('Starting Dashed again');
    assert.ok(failureAt >= 0, out);
    assert.ok(restartAt > failureAt, 'the cause comes before the restart');
    assert.ok((out.match(/npm ci did not finish/g) ?? []).length === 1, 'said once');
  } finally {
    running.child.kill();
    // The update started a server of its own from the throwaway folder only if it could; make sure nothing is left on the port.
    spawnSync(process.execPath, [CLI, 'stop'], { cwd: ROOT, env: running.env, encoding: 'utf8' });
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});
