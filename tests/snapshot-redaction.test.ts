// GET /api/snapshot is redacted like the snapshot on the event stream: the web app paints from it first, so keys and
// client contact details in an agent's text or a task's title must never reach the screen through it. The real server on
// spare ports, a throwaway data folder and the fake runner.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { appDataDir } from '../server/paths.ts';

let child: ChildProcess | undefined;
let tmp = '';
let port = 0;
let cookie = '';
let project = '';

const free = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
async function run3(): Promise<number> {
  for (let i = 0; i < 30; i++) {
    const p = await free();
    const ok = await Promise.all(
      [p + 1, p + 2].map(
        (q) =>
          new Promise<boolean>((r) => {
            const s = net.createServer();
            s.once('error', () => r(false));
            s.listen(q, '127.0.0.1', () => s.close(() => r(true)));
          }),
      ),
    );
    if (ok.every(Boolean)) return p;
  }
  throw new Error('no free ports');
}

const origin = () => `http://127.0.0.1:${port}`;
async function api(method: string, url: string, body?: unknown): Promise<{ status: number; text: string; json: any }> {
  const res = await fetch(`${origin()}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-dashed': '1', Origin: origin(), Cookie: cookie },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, text, json };
}
const until = async <T>(fn: () => Promise<T | undefined | false>, what: string, ms = 15_000): Promise<T> => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

before(async () => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-snapredact-')));
  project = path.join(tmp, 'projects', 'widgets');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# Project\n');
  port = await run3();
  const env: NodeJS.ProcessEnv = { ...process.env, DASHED_PORT: String(port), DASHED_FAKE_RUNNER: '1', DASHED_NO_OPEN: '1', LOCALAPPDATA: tmp, APPDATA: path.join(tmp, 'appdata'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), HOME: tmp, USERPROFILE: tmp, XDG_DATA_HOME: tmp };
  // Never the owner's Notion: this server is a throwaway.
  delete env.NOTION_TOKEN;
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: path.resolve(import.meta.dirname, '..'), env, stdio: 'ignore' });
  const launch = path.join(appDataDir(port, process.platform, env, tmp), 'launch.url');
  for (let i = 0; i < 120 && !fs.existsSync(launch); i++) await new Promise((r) => setTimeout(r, 250));
  const url = fs.readFileSync(launch, 'utf8').trim();
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      const set = res.headers.get('set-cookie');
      if (set) {
        cookie = set.split(';')[0];
        break;
      }
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(cookie, 'the server did not start');
  const roots = await api('PUT', '/api/settings', { roots: [path.join(tmp, 'projects')] });
  assert.equal(roots.status, 200);
});

after(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise((r) => child!.once('exit', r));
    child.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    /* Windows may still hold the server's folder for a moment; the temp folder is cleared by the system */
  }
});

test('GET /api/snapshot hides keys and client contact details, and still lists the task, the agent and the run', async () => {
  const token = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
  const title = `Call jane.client@example.com on 0412 345 678 about ${token}`;
  const t = await api('POST', '/api/tasks', { title });
  assert.equal(t.status, 200, t.text);
  // An agent's own text is saved as written, so only the redaction on the way out keeps it off the screen.
  const ag = await api('POST', '/api/agents', { name: 'Client caller', role: title, instructions: `## Your job\nPhone jane.client@example.com on 0412 345 678 with ${token}.` });
  assert.equal(ag.status, 200, ag.text);
  const r = await api('POST', '/api/runs', { agentId: 'researcher', prompt: title, folder: project, keepWorking: false });
  assert.equal(r.status, 200, r.text);
  await until(async () => (await api('GET', `/api/runs/${r.json.id}`)).json?.status === 'done', 'the run to finish');
  const snap = await api('GET', '/api/snapshot');
  assert.equal(snap.status, 200);
  for (const secret of [token, 'jane.client@', '0412 345 678']) assert.ok(!snap.text.includes(secret), `the snapshot must not show ${secret}`);
  // Everything else is still there: the task, the agent, the run and its status.
  const task = (snap.json.tasks as { id: string; title: string }[]).find((x) => x.id === t.json.task.id);
  assert.ok(task, 'the task is still listed');
  assert.match(task.title, /\[email\]@example\.com/);
  assert.match(task.title, /\[github-token\]/);
  const run = (snap.json.runs as { id: string; status: string }[]).find((x) => x.id === r.json.id);
  assert.ok(run, 'the run is still listed');
  assert.equal(run.status, 'done');
  const agent = (snap.json.agents as { id: string; name: string; role: string }[]).find((x) => x.id === ag.json.id);
  assert.ok(agent, 'the agent is still listed');
  assert.equal(agent.name, 'Client caller');
  assert.match(agent.role, /\[email\]@example\.com/);
});
