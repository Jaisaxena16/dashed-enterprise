// Claude Code sessions: listing, app and state, hook events, the settings.json hook entries and the
// hook script itself. Everything runs against temporary folders: the real ~/.claude is never touched.
import { afterEach, beforeEach, describe, test } from 'node:test';
process.env.TZ = 'Australia/Melbourne'; // same daylight-saving rules as the dates in these tests assume
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ListSessionsOptions, SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type { ServerEvent } from '../shared/api.ts';
import type { NeedItem } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import { Bus } from '../server/events.ts';
import { HttpError } from '../server/http.ts';
import { PROJECT_DIR, shortFolder } from '../server/paths.ts';
import { JsonStore } from '../server/store.ts';
import { HEAD_BYTES, appFor, createSessionsWith, hookCommand, parseHead, sessionState, localDay } from '../server/integrations/sessions.ts';
import { fx } from './helpers/paths.ts';

const NOW = Date.parse('2026-11-16T09:00:00.000Z'); // 8 pm in local time
const TODAY_9AM = Date.parse('2026-11-15T22:00:00.000Z'); // 9 am in local time on the 16th
const YESTERDAY = Date.parse('2026-11-15T03:00:00.000Z'); // 2 pm in local time on the 15th
const MIN = 60_000;
const TOKEN = 'a'.repeat(64);
const SCRIPT = path.join(PROJECT_DIR, 'scripts', 'session-hook.mjs');

const S1 = '10000000-0000-4000-8000-000000000001';
const S2 = '20000000-0000-4000-8000-000000000002';
const S3 = '30000000-0000-4000-8000-000000000003';
const S4 = '40000000-0000-4000-8000-000000000004';
const S5 = '50000000-0000-4000-8000-000000000005';
const S6 = '60000000-0000-4000-8000-000000000006';
const S7 = '70000000-0000-4000-8000-000000000007';

type Raised = Omit<NeedItem, 'id' | 'createdAt' | 'status'>;

const line = (o: object) => `${JSON.stringify(o)}\n`;
const head = (id: string, entrypoint: string, ts: number) =>
  line({ type: 'queue-operation', operation: 'enqueue', sessionId: id, timestamp: new Date(ts).toISOString() }) +
  line({ type: 'attachment', cwd: fx('x'), entrypoint, sessionId: id, timestamp: new Date(ts).toISOString(), version: '2.1.325' });

let tmp: string;
let projects: string;
let rootA: string;
let rootB: string;
let events: ServerEvent[];
let bus: Bus;
let raised: Raised[];
let listCalls: ListSessionsOptions[];
let infos: SDKSessionInfo[];
let logs: string[];

function write(folder: string, id: string, text: string): string {
  const dir = path.join(projects, folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, text);
  return file;
}

function make(extra: { settingsFile?: string; hookTokenFile?: string } = {}) {
  let seq = 0;
  return createSessionsWith(
    {
      store: new JsonStore(path.join(tmp, 'data')),
      bus,
      log: { info: () => undefined, warn: (m) => void logs.push(m), error: (m) => void logs.push(m) },
      settings: () => DEFAULT_SETTINGS,
      hookToken: TOKEN,
      raiseNeed: (n) => {
        raised.push(n);
        const need: NeedItem = { ...n, id: `need-${++seq}`, createdAt: new Date(NOW).toISOString(), status: 'pending' };
        bus.emit({ t: 'need', need });
        return need;
      },
    },
    {
      projectsDir: projects,
      settingsFile: extra.settingsFile ?? path.join(tmp, 'claude', 'settings.json'),
      hookTokenFile: extra.hookTokenFile ?? path.join(tmp, 'data', 'hook.token'),
      hookScript: SCRIPT,
      listSessions: async (o) => {
        listCalls.push(o);
        return infos.map((s) => ({ ...s }));
      },
      now: () => NOW,
      refreshDelayMs: 60_000,
    },
  );
}

const tick = () => new Promise((r) => setImmediate(r));
async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) return;
    await new Promise((r) => setTimeout(r, 5));
  }
}

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-sessions-')));
  projects = path.join(tmp, 'projects');
  rootA = path.join(tmp, 'work', 'a');
  rootB = path.join(tmp, 'work', 'b');
  fs.mkdirSync(path.join(rootA, 'widgets'), { recursive: true });
  fs.mkdirSync(rootB, { recursive: true });
  bus = new Bus();
  events = [];
  bus.on((e) => events.push(e));
  raised = [];
  listCalls = [];
  logs = [];

  write('C--work-a', S1, head(S1, 'claude-desktop', TODAY_9AM));
  write('c--work-b', S2, head(S2, 'claude-vscode', TODAY_9AM + 30 * MIN));
  write('C--work-a', S3, head(S3, 'cli', TODAY_9AM + 60 * MIN));
  write('C--work-a', S4, head(S4, 'sdk-ts', TODAY_9AM + 90 * MIN));
  // The entrypoint of S5 sits beyond the first 64 KB, so Dashed must not find it.
  write(
    'C--work-a',
    S5,
    line({ type: 'queue-operation', sessionId: S5, timestamp: new Date(YESTERDAY).toISOString() }) +
      line({ type: 'user', message: 'x'.repeat(HEAD_BYTES + 10) }) +
      line({ type: 'attachment', entrypoint: 'claude-vscode', sessionId: S5 }),
  );
  write('C--work-a', S6, head(S6, 'claude-desktop', TODAY_9AM));

  infos = [
    { sessionId: S1, summary: 'Fix the widgets for client@example.com', lastModified: NOW - 30_000, fileSize: 2048, cwd: path.join(rootA, 'widgets'), gitBranch: 'main', createdAt: TODAY_9AM },
    { sessionId: S2, summary: 'Whiteboard review', customTitle: 'Board polish', lastModified: NOW - 10 * MIN, fileSize: 10_240, cwd: rootB },
    { sessionId: S3, summary: 'Repo housekeeping', lastModified: NOW - 20 * MIN, fileSize: 512, cwd: rootA, createdAt: TODAY_9AM + 60 * MIN },
    { sessionId: S4, summary: 'Dashed run', lastModified: NOW - 40 * MIN, fileSize: 100, cwd: rootA, createdAt: TODAY_9AM + 90 * MIN },
    { sessionId: S5, summary: 'Huge old session', lastModified: NOW - 2 * 24 * 60 * MIN, fileSize: 300 * 1024 * 1024, cwd: rootB },
    { sessionId: S6, summary: 'Archived one', lastModified: NOW - 5_000, fileSize: 100, cwd: rootA, archived: true, createdAt: TODAY_9AM },
  ];
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('listing sessions', () => {
  test('maps each session to its app, state and dates', async () => {
    const sessions = make();
    await sessions.refresh();
    assert.deepEqual(listCalls, [{ limit: 200, includeProgrammatic: true }]);
    const list = sessions.list();
    assert.deepEqual(
      list.map((s) => [s.id, s.app, s.state]),
      [
        [S1, 'desktop', 'active'],
        [S2, 'vscode', 'idle'],
        [S3, 'terminal', 'idle'],
        [S4, 'dashed', 'idle'],
        [S5, 'other', 'idle'],
      ],
      'newest first, archived sessions left out, nothing read past 64 KB',
    );
    const s1 = list[0];
    assert.ok(!s1.title.includes('client@example.com'), 'titles are redacted');
    assert.equal(s1.folder, path.join(rootA, 'widgets'));
    assert.equal(s1.branch, 'main');
    assert.equal(s1.sizeKb, 2);
    assert.equal(s1.createdAt, new Date(TODAY_9AM).toISOString());
    assert.equal(list[1].title, 'Board polish');
    assert.equal(list[1].createdAt, new Date(TODAY_9AM + 30 * MIN).toISOString(), 'createdAt read from the transcript head');
    assert.equal(list[1].lastActivity, new Date(NOW - 10 * MIN).toISOString());

    assert.equal(events.filter((e) => e.t === 'sessions').length, 1);
    await sessions.refresh();
    assert.equal(events.filter((e) => e.t === 'sessions').length, 1, 'an unchanged refresh emits nothing');
  });

  test('counts sessions started today in local time outside Dashed, and recent work per folder', async () => {
    const sessions = make();
    await sessions.refresh();
    assert.equal(sessions.startedOutsideToday(), 3); // S1, S2, S3 (S4 is Dashed, S5 was yesterday)
    const a = sessions.folderActivity(rootA);
    assert.deepEqual(a.titles, sessions.list().filter((s) => [S1, S3, S4].includes(s.id)).map((s) => s.title));
    assert.equal(a.lastActivity, new Date(NOW - 30_000).toISOString());
    assert.deepEqual(sessions.folderActivity(path.join(rootA, 'widgets')).titles.length, 1);
    assert.deepEqual(sessions.folderActivity(rootB).titles, ['Board polish', 'Huge old session']);
    assert.deepEqual(sessions.folderActivity(path.join(tmp, 'work')).titles.length, 5);
    assert.deepEqual(sessions.folderActivity('relative\\folder'), { titles: [] });
    assert.deepEqual(sessions.folderActivity(path.join(tmp, 'elsewhere')), { titles: [] });
  });

  test('pure helpers', () => {
    assert.equal(appFor('claude-desktop'), 'desktop');
    assert.equal(appFor('claude-vscode'), 'vscode');
    assert.equal(appFor('cli'), 'terminal');
    assert.equal(appFor('sdk-ts'), 'dashed');
    assert.equal(appFor('sdk-cli'), 'dashed');
    assert.equal(appFor('sdk-py'), 'other');
    assert.equal(appFor(undefined), 'other');
    const cut = `${line({ type: 'q', timestamp: '2026-11-16T01:02:03.000Z' })}{"parentUuid":null,"cwd":"C:\\\\x","entrypoint":"cli","message":"tru`;
    assert.deepEqual(parseHead(cut), { entrypoint: 'cli', createdAt: '2026-11-16T01:02:03.000Z' });
    assert.deepEqual(parseHead('{"type":"user","message":{"content":"the \\"entrypoint\\" key"}}\n'), { entrypoint: undefined, createdAt: undefined });
    assert.equal(localDay(NOW), '2026-11-16');
    assert.equal(localDay(YESTERDAY), '2026-11-15');
    assert.deepEqual(sessionState(NOW - MIN, undefined, NOW), { state: 'active' });
    assert.deepEqual(sessionState(NOW - 3 * MIN, undefined, NOW), { state: 'idle' });
    assert.deepEqual(sessionState(NOW - MIN, { kind: 'waiting', at: NOW - 30_000, message: 'm' }, NOW), { state: 'waiting', waitingMessage: 'm' });
    assert.deepEqual(sessionState(NOW - 10_000, { kind: 'waiting', at: NOW - 60_000 }, NOW), { state: 'active' }, 'work after the wait wins');
    assert.deepEqual(sessionState(NOW - MIN, { kind: 'idle', at: NOW - 30_000 }, NOW), { state: 'idle' });
  });
});

describe('hook events', () => {
  test('a Notification raises one "Needs you" item per session and marks it waiting', async () => {
    const sessions = make();
    await sessions.refresh();
    const message = 'Claude needs your permission to use Bash';
    sessions.onHook({ hook_event_name: 'Notification', session_id: S2, cwd: rootB, message });
    await tick();
    assert.equal(raised.length, 1);
    const n = raised[0];
    assert.equal(n.kind, 'session');
    assert.equal(n.title, `Claude Code session in ${shortFolder(rootB)} is waiting for you`);
    assert.equal(n.reason, 'Your Claude Code session asked for you.');
    assert.equal(n.risk, 'low');
    assert.equal(n.detail, message);
    assert.equal(n.sessionId, S2);
    assert.deepEqual(n.session, { title: 'Board polish', app: 'vscode', folder: rootB, message });
    const s2 = sessions.list().find((s) => s.id === S2);
    assert.equal(s2?.state, 'waiting');
    assert.equal(s2?.waitingMessage, message);
    assert.equal(sessions.hookStatus().lastEventAt, new Date(NOW).toISOString());
    assert.ok(events.some((e) => e.t === 'sessions' && e.sessions.some((s) => s.id === S2 && s.state === 'waiting')));

    sessions.onHook({ hook_event_name: 'Notification', session_id: S2, message: 'Claude is waiting for your input' });
    await tick();
    assert.equal(raised.length, 1, 'still one pending need for the session');

    bus.emit({ t: 'need', need: { ...n, id: 'need-1', createdAt: new Date(NOW).toISOString(), status: 'dismissed' } as NeedItem });
    sessions.onHook({ hook_event_name: 'Notification', session_id: S2, message: 'Claude is waiting for your input' });
    await tick();
    assert.equal(raised.length, 2, 'once the owner dismisses it, the next wait raises a new one');

    sessions.onHook({ hook_event_name: 'UserPromptSubmit', session_id: S2 });
    assert.equal(sessions.list().find((s) => s.id === S2)?.state, 'idle');
    sessions.onHook({ hook_event_name: 'Stop', session_id: S1 });
    assert.equal(sessions.list().find((s) => s.id === S1)?.state, 'idle', 'a Stop after the last write means idle');
    sessions.stop();
  });

  test('ignores unknown events and malformed ids', async () => {
    const sessions = make();
    await sessions.refresh();
    for (const evt of [
      { hook_event_name: 'PreToolUse', session_id: S2 },
      { hook_event_name: 'Notification', session_id: '..\\..\\x' },
      { hook_event_name: 'Notification' },
      null,
      'Notification',
    ]) {
      sessions.onHook(evt as never);
    }
    await tick();
    assert.equal(raised.length, 0);
    assert.equal(sessions.hookStatus().lastEventAt, undefined);
  });

  test('a session not listed yet still gets its app from the transcript the hook names', async () => {
    const file = write('C--work-b', S7, head(S7, 'cli', NOW - MIN));
    const sessions = make();
    await sessions.refresh();
    sessions.onHook({ hook_event_name: 'Notification', session_id: S7, cwd: rootB, transcript_path: file, message: 'Waiting' });
    await waitFor(() => raised.length > 0);
    assert.equal(raised.length, 1);
    assert.equal(raised[0].session?.app, 'terminal');
    assert.equal(raised[0].session?.folder, rootB);
    sessions.stop();
  });
});

describe('installing the hook', () => {
  const ORIGINAL = {
    env: { SOME_FLAG: '1' },
    permissions: { allow: ['Read'], deny: [] },
    model: 'opus',
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['C:/guard-bash.js'], timeout: 10 }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['C:/notify-done.js'], timeout: 15 }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: 'node', args: ['C:/session-check.js', '--quiet'], timeout: 25 }] }],
    },
    statusLine: { type: 'command', command: 'node C:/status.js' },
    theme: 'dark',
  };
  const ORIGINAL_TEXT = `${JSON.stringify(ORIGINAL, null, 2)}\n`;
  const OURS = { matcher: '', hooks: [{ type: 'command', command: hookCommand(SCRIPT), timeout: 5 }] };

  function setup() {
    const dir = path.join(tmp, 'claude');
    fs.mkdirSync(dir, { recursive: true });
    const settingsFile = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsFile, ORIGINAL_TEXT);
    const hookTokenFile = path.join(tmp, 'data', 'hook.token');
    return { dir, settingsFile, hookTokenFile, sessions: make({ settingsFile, hookTokenFile }) };
  }
  const backups = (dir: string) => fs.readdirSync(dir).filter((f) => f.startsWith('settings.json.dashed-backup-'));

  test('backs up first, adds three entries, keeps everything else, and is idempotent', async () => {
    const { dir, settingsFile, hookTokenFile, sessions } = setup();
    assert.equal(sessions.hookStatus().installed, false);
    await sessions.installHook();

    const b = backups(dir);
    assert.equal(b.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, b[0]), 'utf8'), ORIGINAL_TEXT, 'the backup holds the exact original');
    const next = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.deepEqual(Object.keys(next), Object.keys(ORIGINAL));
    for (const key of ['env', 'permissions', 'model', 'statusLine', 'theme'] as const) assert.deepEqual(next[key], ORIGINAL[key]);
    assert.deepEqual(next.hooks.PreToolUse, ORIGINAL.hooks.PreToolUse);
    assert.deepEqual(next.hooks.SessionStart, ORIGINAL.hooks.SessionStart);
    assert.deepEqual(next.hooks.Stop, [...ORIGINAL.hooks.Stop, OURS]);
    assert.deepEqual(next.hooks.Notification, [OURS]);
    assert.deepEqual(next.hooks.UserPromptSubmit, [OURS]);
    assert.equal(OURS.hooks[0].command, process.platform === 'win32' ? `node "${SCRIPT}"` : `'${process.execPath}' '${SCRIPT}'`);
    assert.equal(sessions.hookStatus().installed, true);
    assert.equal(fs.readFileSync(hookTokenFile, 'utf8'), TOKEN, 'the hook script can find the token');

    const installedText = fs.readFileSync(settingsFile, 'utf8');
    await sessions.installHook();
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), installedText, 'a second install changes nothing');
    assert.equal(backups(dir).length, 1);

    await sessions.uninstallHook();
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), ORIGINAL_TEXT, 'uninstall restores the file exactly');
    assert.equal(sessions.hookStatus().installed, false);
    assert.equal(backups(dir).length, 2);
  });

  test('uninstall removes only the Dashed hook from a shared group', async () => {
    const { settingsFile, sessions } = setup();
    const shared = { ...ORIGINAL, hooks: { ...ORIGINAL.hooks, Stop: [{ hooks: [ORIGINAL.hooks.Stop[0].hooks[0], OURS.hooks[0]] }] } };
    fs.writeFileSync(settingsFile, JSON.stringify(shared, null, 2));
    await sessions.uninstallHook();
    const next = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.deepEqual(next.hooks.Stop, ORIGINAL.hooks.Stop);
    assert.ok(!fs.readFileSync(settingsFile, 'utf8').endsWith('\n'), 'no trailing newline added where there was none');
  });

  test('creates the settings file when there is none, and refuses to touch a broken one', async () => {
    const dir = path.join(tmp, 'claude');
    fs.mkdirSync(dir, { recursive: true });
    const settingsFile = path.join(dir, 'settings.json');
    const sessions = make({ settingsFile });
    await sessions.installHook();
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), { hooks: { Notification: [OURS], Stop: [OURS], UserPromptSubmit: [OURS] } });
    assert.equal(backups(dir).length, 0);

    fs.writeFileSync(settingsFile, '{ "hooks": { broken');
    await assert.rejects(sessions.installHook(), (err) => err instanceof HttpError && err.status === 409);
    await assert.rejects(sessions.uninstallHook(), (err) => err instanceof HttpError && err.status === 409);
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), '{ "hooks": { broken');
    fs.writeFileSync(settingsFile, JSON.stringify({ hooks: { Stop: 'node x' } }));
    await assert.rejects(sessions.installHook(), (err) => err instanceof HttpError && err.status === 409);
    assert.equal(backups(dir).length, 0);
  });
});

describe('scripts/session-hook.mjs', () => {
  function runHook(env: NodeJS.ProcessEnv, stdin: string): Promise<{ code: number | null; out: string; err: string; ms: number }> {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const child = spawn(process.execPath, [SCRIPT], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', reject);
      child.on('exit', (code) => resolve({ code, out, err, ms: Date.now() - t0 }));
      child.stdin.end(stdin);
    });
  }

  test('exits 0 silently without a token file or with junk input', async () => {
    const empty = path.join(tmp, 'empty-appdata');
    fs.mkdirSync(empty);
    for (const input of [JSON.stringify({ hook_event_name: 'Stop', session_id: S1 }), 'not json', '']) {
      const r = await runHook({ ...process.env, DASHED_DATA_DIR: path.join(empty, 'dashed-app') }, input);
      assert.deepEqual([r.code, r.out, r.err], [0, '', ''], `input ${JSON.stringify(input)}`);
    }
  });

  type Captured = { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string };

  /** A throwaway Dashed: answers the hook POST on a free port and keeps what it received. */
  async function capture(port = 0): Promise<{ port: number; got: Captured[]; close: () => Promise<void> } | undefined> {
    const got: Captured[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        got.push({ method: req.method, url: req.url, headers: req.headers, body });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    const listening = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (!listening) return undefined;
    return { port: (server.address() as { port: number }).port, got, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  const EVENT = JSON.stringify({ hook_event_name: 'Stop', session_id: S1 });

  /** A data folder with a token (and a port file when one is given). */
  function dataFolder(dir: string, port?: number | string): string {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'hook.token'), `${TOKEN}\n`);
    if (port !== undefined) fs.writeFileSync(path.join(dir, 'port'), String(port));
    return dir;
  }

  test('posts the five fields with the token, never the prompt, and stays silent', async () => {
    const appdata = path.join(tmp, 'appdata');
    const dir = dataFolder(path.join(appdata, 'dashed-app'));
    const cap = (await capture())!;
    fs.writeFileSync(path.join(dir, 'port'), String(cap.port));
    try {
      const prompt = 'my private prompt about a client';
      const r1 = await runHook({ ...process.env, DASHED_DATA_DIR: dir }, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: S1, cwd: rootA, transcript_path: fx('t.jsonl'), prompt }));
      const r2 = await runHook({ ...process.env, DASHED_DATA_DIR: dir }, JSON.stringify({ hook_event_name: 'Notification', session_id: S2, message: 'Claude needs you', extra: 'dropped' }));
      for (const r of [r1, r2]) assert.deepEqual([r.code, r.out, r.err], [0, '', '']);
      assert.equal(cap.got.length, 2);
      for (const g of cap.got) {
        assert.equal(g.method, 'POST');
        assert.equal(g.url, '/api/hooks/session');
        assert.equal(g.headers['x-dashed-hook'], TOKEN);
        assert.match(String(g.headers['content-type']), /application\/json/);
        assert.equal(g.headers.host, `127.0.0.1:${cap.port}`, 'the port comes from the port file');
      }
      const b1 = JSON.parse(cap.got[0].body);
      assert.deepEqual(b1, { hook_event_name: 'UserPromptSubmit', session_id: S1, cwd: rootA, transcript_path: fx('t.jsonl') });
      assert.ok(!cap.got[0].body.includes(prompt));
      assert.deepEqual(JSON.parse(cap.got[1].body), { hook_event_name: 'Notification', session_id: S2, message: 'Claude needs you' });
    } finally {
      await cap.close();
    }
  });

  test('falls back to port 4650 when the port file is missing or not a port', async (t) => {
    const cap = await capture(4650);
    if (!cap) {
      t.skip('port 4650 is in use (Dashed may be running)');
      return;
    }
    try {
      const dir = dataFolder(path.join(tmp, 'fallback', 'dashed-app'));
      await runHook({ ...process.env, DASHED_DATA_DIR: dir }, EVENT);
      for (const bad of ['abc', '0', '70000', '']) {
        fs.writeFileSync(path.join(dir, 'port'), bad);
        await runHook({ ...process.env, DASHED_DATA_DIR: dir }, EVENT);
      }
      assert.equal(cap.got.length, 5);
      for (const g of cap.got) assert.equal(g.headers.host, '127.0.0.1:4650');
    } finally {
      await cap.close();
    }
  });

  // The data folder per OS, found the same way the server finds it (server/paths.ts appDataDir). A platform that is not the
  // one running is injected with DASHED_HOOK_TEST_PLATFORM, which only this test uses.
  const clean = (): NodeJS.ProcessEnv => {
    const env = { ...process.env };
    for (const k of ['DASHED_DATA_DIR', 'DASHED_HOOK_TEST_PLATFORM', 'XDG_DATA_HOME', 'LOCALAPPDATA']) delete env[k];
    return env;
  };
  const perOs: { name: string; platform?: NodeJS.Platform; folder: (home: string) => string; env?: (home: string) => NodeJS.ProcessEnv; skip?: string }[] = [
    { name: 'this computer, as it is', folder: (home) => (process.platform === 'win32' ? path.join(home, 'local', 'dashed-app') : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'dashed-app') : path.join(home, '.local', 'share', 'dashed-app')), env: (home) => ({ LOCALAPPDATA: path.join(home, 'local') }) },
    { name: 'Mac', platform: 'darwin', folder: (home) => path.join(home, 'Library', 'Application Support', 'dashed-app') },
    { name: 'Linux with no XDG_DATA_HOME', platform: 'linux', folder: (home) => path.join(home, '.local', 'share', 'dashed-app') },
    { name: 'Linux with a relative XDG_DATA_HOME, which is ignored', platform: 'linux', folder: (home) => path.join(home, '.local', 'share', 'dashed-app'), env: () => ({ XDG_DATA_HOME: path.join('relative', 'data') }) },
    {
      name: 'Linux with an absolute XDG_DATA_HOME',
      platform: 'linux',
      folder: (home) => path.join(home, 'xdg', 'dashed-app'),
      env: (home) => ({ XDG_DATA_HOME: path.join(home, 'xdg') }),
      skip: process.platform === 'win32' ? 'a Windows path is not an absolute path to a posix hook, so this branch cannot be reached from a Windows machine' : undefined,
    },
  ];
  for (const c of perOs) {
    test(`finds the token and the port in the data folder: ${c.name}`, { skip: c.skip }, async () => {
      const home = path.join(tmp, `home-${c.name.replace(/\W+/g, '-')}`);
      const cap = (await capture())!;
      try {
        dataFolder(c.folder(home), cap.port);
        const env: NodeJS.ProcessEnv = { ...clean(), HOME: home, USERPROFILE: home, ...(c.env?.(home) ?? {}) };
        if (c.platform) env.DASHED_HOOK_TEST_PLATFORM = c.platform;
        const r = await runHook(env, EVENT);
        assert.deepEqual([r.code, r.out, r.err], [0, '', '']);
        assert.equal(cap.got.length, 1, 'the hook reached the server from the right folder');
        assert.equal(cap.got[0].headers['x-dashed-hook'], TOKEN);
        assert.equal(cap.got[0].headers.host, `127.0.0.1:${cap.port}`);
      } finally {
        await cap.close();
      }
    });
  }
});

describe('the hook command written into settings.json', () => {
  test('Windows keeps `node "script"`', () => {
    assert.equal(hookCommand('C:/x/session-hook.mjs', 'win32', '/ignored/node'), 'node "C:/x/session-hook.mjs"');
  });

  test('Mac and Linux use the absolute node that runs Dashed, both paths quoted for the shell', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      assert.equal(hookCommand('/opt/dashed/scripts/session-hook.mjs', platform, '/usr/local/bin/node'), "'/usr/local/bin/node' '/opt/dashed/scripts/session-hook.mjs'");
    }
    assert.equal(hookCommand("/Users/o'neil/dashed/scripts/session-hook.mjs", 'darwin', '/opt/homebrew/bin/node'), "'/opt/homebrew/bin/node' '/Users/o'\\''neil/dashed/scripts/session-hook.mjs'");
  });
});
