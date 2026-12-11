// Settings validation at the route: the real server is started on spare ports with a throwaway data folder, and bad
// request desk settings are sent to PUT /api/settings the way the browser sends them.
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

const free = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

/** Three ports in a row are needed (the app, its spare and the desk); try until a free run is found. */
async function run3(): Promise<number> {
  for (let i = 0; i < 30; i++) {
    const p = await free();
    const ok = await Promise.all([p + 1, p + 2].map((q) => new Promise<boolean>((r) => {
      const s = net.createServer();
      s.once('error', () => r(false));
      s.listen(q, '127.0.0.1', () => s.close(() => r(true)));
    })));
    if (ok.every(Boolean)) return p;
  }
  throw new Error('no free ports');
}

const origin = () => `http://127.0.0.1:${port}`;
const put = (body: unknown) =>
  fetch(`${origin()}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'x-dashed': '1', Origin: origin(), Cookie: cookie },
    body: JSON.stringify(body),
  });

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-route-'));
  port = await run3();
  const env = { ...process.env, DASHED_PORT: String(port), DASHED_FAKE_RUNNER: '1', DASHED_NO_OPEN: '1', LOCALAPPDATA: tmp, HOME: tmp, USERPROFILE: tmp, XDG_DATA_HOME: tmp };
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: path.resolve(import.meta.dirname, '..'), env, stdio: 'ignore' });
  // The data folder per OS (Windows: LOCALAPPDATA, Mac: HOME/Library/Application Support, Linux: XDG_DATA_HOME), the same way the server finds it.
  const launch = path.join(appDataDir(port, process.platform, env, tmp), 'launch.url');
  for (let i = 0; i < 120 && !fs.existsSync(launch); i++) await new Promise((r) => setTimeout(r, 250));
  const url = fs.readFileSync(launch, 'utf8').trim();
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      const set = res.headers.get('set-cookie');
      if (set) {
        cookie = set.split(';')[0];
        return;
      }
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('the server did not start');
});

after(async () => {
  // Wait for the server to exit before removing its folder: on a Mac it is still writing while it shuts down.
  if (child && child.exitCode === null) {
    const exited = new Promise((r) => child!.once('exit', r));
    child.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('bad request desk settings are refused with 400 and a plain sentence, and nothing is saved', async () => {
  const bads: unknown[] = [
    { enabled: 'yes' },
    { bind: 'everywhere' },
    { port: port },
    { port: port + 2 },
    { port: 80 },
    { port: 70000 },
    { port: 'abc' },
    { publicUrl: 'http://example.com' },
    { publicUrl: 'https://example.com/path' },
    { domains: ['not a domain'] },
    { domains: Array.from({ length: 21 }, (_, i) => `d${i}.com`) },
    { areas: [] },
    { areas: Array.from({ length: 13 }, (_, i) => ({ id: `a${i}`, label: `Area ${i}` })) },
    { title: '' },
    { title: 'x'.repeat(200) },
  ];
  for (const bad of bads) {
    const res = await put({ requestDesk: bad });
    assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 80));
    const body = (await res.json()) as { error?: string; message?: string };
    const text = body.error ?? body.message ?? '';
    assert.ok(text.length > 5 && !/\bat \w+\.ts/.test(text), `a plain sentence for ${JSON.stringify(bad).slice(0, 50)}`);
  }
  const after = (await (await fetch(`${origin()}/api/settings`, { headers: { Cookie: cookie } })).json()) as { requestDesk: { title: string; areas: unknown[] } };
  assert.equal(after.requestDesk.title, 'Tell us what you need');
  assert.equal(after.requestDesk.areas.length, 5);
});

test('the whole draft the Settings panel sends saves on the default desk port: on, then off', async () => {
  const current = ((await (await fetch(`${origin()}/api/settings`, { headers: { Cookie: cookie } })).json()) as { requestDesk: Record<string, unknown> }).requestDesk;
  assert.equal(current.port, port + 1, 'the desk defaults to the port after the app');
  for (const enabled of [true, false]) {
    // RequestsSettings.tsx sends every field of its draft, port included.
    const res = await put({ requestDesk: { ...current, enabled } });
    assert.equal(res.status, 200, `saving with the form ${enabled ? 'on' : 'off'}`);
    const saved = ((await res.json()) as { requestDesk: { enabled: boolean; port: number } }).requestDesk;
    assert.equal(saved.enabled, enabled);
    assert.equal(saved.port, port + 1);
  }
});

test('switches take only true or false, and work days only whole days 0 to 6', async () => {
  const res = await put({ autopilot: 'false', notifications: 'no', notifyRuns: 1, workDays: [1, 9, 'x', 3, 3, -1, 2.5] });
  assert.equal(res.status, 200);
  const s = (await res.json()) as { autopilot: boolean; notifications: boolean; notifyRuns: boolean; workDays: number[] };
  assert.equal(s.autopilot, false, 'the text "false" never turns Autopilot on');
  assert.equal(s.notifications, true, 'a bad value keeps the saved choice');
  assert.equal(s.notifyRuns, false);
  assert.deepEqual(s.workDays, [1, 3]);
  const on = (await (await put({ autopilot: true, workDays: [0, 6] })).json()) as { autopilot: boolean; workDays: number[] };
  assert.equal(on.autopilot, true);
  assert.deepEqual(on.workDays, [0, 6]);
  await put({ autopilot: false, workDays: [1, 2, 3, 4, 5] });
});

test('a good change is accepted, and the same route needs the header and a same-origin Origin', async () => {
  const ok = await put({ requestDesk: { title: 'Ask the team' } });
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { requestDesk: { title: string } }).requestDesk.title, 'Ask the team');
  const noHeader = await fetch(`${origin()}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: origin(), Cookie: cookie }, body: '{}' });
  assert.equal(noHeader.status, 403);
  const noCookie = await fetch(`${origin()}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-dashed': '1', Origin: origin() }, body: '{}' });
  assert.equal(noCookie.status, 401);
});
