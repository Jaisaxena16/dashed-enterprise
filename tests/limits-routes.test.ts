// F4 at the routes: the real server on spare ports, a throwaway data folder and the fake runner. Every way a run can start
// is checked against a limit that has already been reached: the person's starts ask first (409 "over-limit") and go ahead
// with startAnyway (audited); Dashed's own starts are held as a Needs you item, not dropped, and start with "Start anyway".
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
async function api(method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> {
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
  return { status: res.status, json };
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
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-limits-')));
  project = path.join(tmp, 'projects', 'widgets');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# Project\n');
  port = await run3();
  const env = { ...process.env, DASHED_PORT: String(port), DASHED_FAKE_RUNNER: '1', DASHED_NO_OPEN: '1', LOCALAPPDATA: tmp, HOME: tmp, USERPROFILE: tmp, XDG_DATA_HOME: tmp };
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

const snap = async () => (await api('GET', '/api/snapshot')).json as { runs: { id: string; status: string }[]; needs: { id: string; kind: string; status: string; title: string; reason?: string; hold?: { runId?: string } }[] };
const start = (extra: Record<string, unknown> = {}) => api('POST', '/api/runs', { agentId: 'researcher', prompt: 'Look at the pipeline', folder: project, keepWorking: false, ...extra });
const audits = async (kind: string) => (await api('GET', `/api/audit?kind=${encodeURIComponent(kind)}`)).json as { items?: { kind: string; summary: string }[]; events?: { kind: string; summary: string }[] };
const eventsOf = (j: Awaited<ReturnType<typeof audits>>) => j.items ?? j.events ?? [];

test('the settings refuse a limit that makes no sense, and accept one that does', async () => {
  assert.equal((await api('PUT', '/api/settings', { limits: { dailyUsd: -1 } })).status, 400);
  assert.equal((await api('PUT', '/api/settings', { limits: { dailyUsd: 50, monthlyUsd: 10 } })).status, 400);
  const bad = await api('PUT', '/api/settings', { limits: { planGuard: { pct: 5 } } });
  assert.match(bad.json.error ?? bad.json.message ?? JSON.stringify(bad.json), /50 to 100/);
});

test('a task whose agent cannot start is still reported as added, so a retry does not add it twice', async () => {
  // The folder exists but is outside the project roots: the task is made, then the start is refused.
  const outside = path.join(tmp, 'elsewhere');
  fs.mkdirSync(outside, { recursive: true });
  const r = await api('POST', '/api/tasks', { title: 'Start me outside the roots', agentId: 'researcher', folder: outside, start: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.task?.id, 'the task that was made comes back');
  assert.equal(r.json.task.source, 'local', 'a test server never reaches Notion');
  assert.equal(r.json.run, undefined);
  assert.match(String(r.json.startError ?? ''), /outside the folders/, 'the reason the agent did not start comes back');
  const list = (await api('GET', '/api/tasks')).json.items as { title: string }[];
  assert.equal(list.filter((t) => t.title === 'Start me outside the roots').length, 1);
});

test('nothing is held or asked while no limit is set', async () => {
  const r = await start();
  assert.equal(r.status, 200, JSON.stringify(r.json));
  await until(async () => (await api('GET', `/api/runs/${r.json.id}`)).json?.status === 'done', 'the first run to finish');
});

test('every start path asks once the daily limit is reached, and Start anyway goes ahead and is audited', async () => {
  // The first run cost a little (the fake runner reports a cost), so a limit of one cent is reached.
  const set = await api('PUT', '/api/settings', { limits: { dailyUsd: 0.01 } });
  assert.equal(set.status, 200, JSON.stringify(set.json));
  const spend = (await api('GET', '/api/spend')).json;
  assert.ok(spend.today > 0.01, `spent ${spend.today}`);

  // 1. The run composer.
  const manual = await start();
  assert.equal(manual.status, 409);
  assert.equal(manual.json.detail, 'over-limit');
  assert.match(manual.json.error ?? manual.json.message, /^This goes over your daily limit of \$0\.01\. Start anyway\?$/);
  // 2. A task's Run button (a task made with an agent and start).
  const task = await api('POST', '/api/tasks', { title: 'Check it', agentId: 'researcher', folder: project, start: true });
  assert.equal(task.status, 409);
  assert.equal(task.json.detail, 'over-limit');
  // 3. The command bar.
  const command = await api('POST', '/api/command', { text: 'Look at the pipeline' });
  assert.equal(command.status, 409);
  assert.equal(command.json.detail, 'over-limit');
  // 4. A session continue (the 404 for a missing session comes after the limit is asked, so use a real call shape).
  const session = await api('POST', '/api/sessions/none/continue', { agentId: 'researcher', prompt: 'carry on' });
  assert.ok([404, 409].includes(session.status));
  // 5. A follow-up on a finished run, and a message into it.
  const done = (await snap()).runs.find((x) => x.status === 'done');
  assert.ok(done, 'a finished run to follow up');
  const follow = await api('POST', `/api/runs/${done.id}/follow-up`, { text: 'And the second pipeline?' });
  assert.equal(follow.status, 409);
  assert.equal(follow.json.detail, 'over-limit');
  const message = await api('POST', `/api/runs/${done.id}/message`, { text: 'And the second pipeline?' });
  assert.equal(message.status, 409);
  // 6. A schedule's Run now.
  const sched = await api('POST', '/api/schedules', { name: 'Pipeline check', agentId: 'researcher', prompt: 'Summarise.', cadence: { kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5, 6, 7] } });
  assert.equal(sched.status, 200, JSON.stringify(sched.json));
  const runNow = await api('POST', `/api/schedules/${sched.json.id}/run`, {});
  assert.equal(runNow.status, 409);
  assert.equal(runNow.json.detail, 'over-limit');

  // 7. Triage pressed on a request: the person's own start, so it asks too (the request itself need not exist for the question).
  const triage = await api('POST', '/api/requests/1/triage', {});
  assert.equal(triage.status, 409);
  assert.equal(triage.json.detail, 'over-limit');
  const triageAnyway = await api('POST', '/api/requests/1/triage', { startAnyway: true });
  assert.notEqual(triageAnyway.status, 409, 'with Start anyway the question is not asked again');

  // Nothing started on any of those: the "Start anyway" is the only way through.
  const anyway = await start({ startAnyway: true });
  assert.equal(anyway.status, 200, JSON.stringify(anyway.json));
  const again = await api('POST', `/api/schedules/${sched.json.id}/run`, { startAnyway: true });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  const overridden = eventsOf(await audits('limit.overridden'));
  assert.ok(overridden.length >= 2, 'the starts anyway are in the audit trail');
  assert.ok(overridden.every((e) => /anyway/i.test(e.summary)));
});

test('Dashed\'s own starts are held as a Needs you item, not dropped, and Start anyway lets one go', async () => {
  for (const origin of ['autopilot', 'chain', 'chief']) {
    const r = await start({ origin, prompt: `Held ${origin}` });
    assert.equal(r.status, 200, `${origin}: ${JSON.stringify(r.json)}`);
  }
  const held = await until(async () => {
    const list = (await snap()).needs.filter((n) => n.kind === 'held' && n.status === 'pending');
    return list.length >= 3 ? list : undefined;
  }, 'three held items');
  assert.equal(held[0].title, 'Held: the daily limit of $0.01 is reached.');
  assert.equal(held[0].reason, 'Start anyway or wait until tomorrow.');
  const run = (await api('GET', `/api/runs/${held[0].hold!.runId}`)).json;
  assert.equal(run.status, 'queued');
  assert.equal(run.currentStep, 'Held: the daily limit of $0.01 is reached');
  assert.ok(eventsOf(await audits('limit.held')).length >= 3);

  const decided = await api('POST', `/api/needs/${held[0].id}`, { decision: 'allow' });
  assert.equal(decided.status, 200, JSON.stringify(decided.json));
  await until(async () => (await api('GET', `/api/runs/${held[0].hold!.runId}`)).json?.status !== 'queued', 'the released run to start');
  // The other two are still waiting, and raising the limit lets them go by themselves.
  const raised = await api('PUT', '/api/settings', { limits: { dailyUsd: 100 } });
  assert.equal(raised.status, 200);
  for (const n of held.slice(1)) await until(async () => (await api('GET', `/api/runs/${n.hold!.runId}`)).json?.status !== 'queued', 'a held run to start when the limit rose');
  await until(async () => {
    return (await snap()).needs.filter((n) => n.kind === 'held' && n.status === 'pending').length === 0;
  }, 'the held items to clear');
});

test('Run now with Start anyway really starts a run: it is not held again and asks no second question', async () => {
  const set = await api('PUT', '/api/settings', { limits: { dailyUsd: 0.01 } });
  assert.equal(set.status, 200, JSON.stringify(set.json));
  const heldBefore = (await snap()).needs.filter((n) => n.kind === 'held').length;
  const heldAuditsBefore = eventsOf(await audits('limit.held')).length;
  const sched = await api('POST', '/api/schedules', { name: 'Start anyway check', agentId: 'researcher', prompt: 'Summarise again.', cadence: { kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5, 6, 7] } });
  assert.equal(sched.status, 200, JSON.stringify(sched.json));
  const asked = await api('POST', `/api/schedules/${sched.json.id}/run`, {});
  assert.equal(asked.status, 409);
  const ok = await api('POST', `/api/schedules/${sched.json.id}/run`, { startAnyway: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const runId = ok.json.lastRunId as string;
  assert.ok(runId, 'the schedule names the run it started');
  // The run itself leaves the queue and finishes: a 200 alone proved nothing.
  const finished = await until(async () => {
    const r = (await api('GET', `/api/runs/${runId}`)).json;
    return r?.status === 'done' ? r : undefined;
  }, 'the run to finish');
  assert.ok(!String(finished.currentStep ?? '').startsWith('Held'));
  assert.equal((await snap()).needs.filter((n) => n.kind === 'held').length, heldBefore, 'no second Held item');
  assert.equal(eventsOf(await audits('limit.held')).length, heldAuditsBefore, 'no second limit.held in the trail');
});

test('the command bar asks once the agent is known, and Start anyway starts it', async () => {
  const asked = await api('POST', '/api/command', { text: 'researcher: look at the pipeline' });
  assert.equal(asked.status, 409);
  assert.equal(asked.json.detail, 'over-limit');
  const task = await api('POST', '/api/command', { text: 'task: renew the domain' });
  assert.equal(task.status, 200, 'a command that does not start a run is never asked about a limit');
  const ok = await api('POST', '/api/command', { text: 'researcher: look at the pipeline', startAnyway: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.kind, 'run');
  // A command run is a session, so it rests (idle) rather than ending: what matters is that it left the queue.
  await until(async () => (await api('GET', `/api/runs/${ok.json.runId}`)).json?.status !== 'queued', 'the command run to start');
});
