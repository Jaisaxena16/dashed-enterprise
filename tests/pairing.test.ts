// "Add a device" and "Sign out every other device" (server/session-keys.ts): the
// pairing rules on their own, then the real HTTP server (server/http.ts createApp) on a free port with a temp data
// folder, so the cookie, origin and header checks are exercised exactly as a browser meets them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { CSRF_HEADER, SESSION_COOKIE } from '../shared/api.ts';
import { Router, createApp } from '../server/http.ts';
import {
  PAIR_CREATE_PER_ADDR_PER_MIN,
  PAIR_CREATE_PER_MIN,
  PAIR_MAX_PENDING,
  PAIR_TTL_MS,
  PAIR_WRONG_GLOBAL,
  PAIR_WRONG_PER_REQUEST,
  createPairing,
  deviceLabel,
  type Pairing,
} from '../server/pairing.ts';
import { createSessionKeys } from '../server/session-keys.ts';

const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const UA_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

function quietLog() {
  const lines: string[] = [];
  return { lines, info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: (m: string) => void lines.push(m) };
}

function clock(start = 1_800_000_000_000) {
  let t = start;
  return { now: () => t, add: (ms: number) => void (t += ms) };
}

function make(c = clock()) {
  const log = quietLog();
  const changes: number[] = [];
  const p = createPairing({ log, now: c.now, timer: false, onChange: (l) => changes.push(l.length) });
  return { p, log, c, changes };
}

const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

function throwsStatus(fn: () => unknown, status: number, re?: RegExp) {
  assert.throws(fn, (err: any) => {
    assert.equal(err.status, status, `status ${err.status}: ${err.message}`);
    if (re) assert.match(err.message, re);
    return true;
  });
}

// ---------------------------------------------------------------- the rules

test('create: a 6-digit code, a 32-byte secret, a 5-minute life, and the waiting list shows the label only', () => {
  const { p, changes } = make();
  const r = p.start('a', UA_IPHONE);
  assert.match(r.code, /^\d{6}$/);
  assert.equal(Buffer.from(r.secret, 'base64url').length, 32);
  assert.equal(r.expiresIn, PAIR_TTL_MS);
  const list = p.list();
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]).sort(), ['createdAt', 'expiresAt', 'id', 'label']);
  assert.equal(list[0].label, 'iPhone, Safari');
  assert.ok(!JSON.stringify(list).includes(r.code) && !JSON.stringify(list).includes(r.secret), 'never the code or the secret');
  assert.deepEqual(changes, [1]);
});

test('status: pending with time left, then approved; an unknown id looks exactly like an expired one', () => {
  const { p } = make();
  const r = p.start('a', UA_EDGE);
  assert.deepEqual(p.status(r.id, 'a'), { state: 'pending', expiresIn: PAIR_TTL_MS });
  p.approve(r.id, r.code);
  assert.equal(p.status(r.id, 'a').state, 'approved');
  assert.deepEqual(p.status('0123456789abcdef01234567', 'a'), { state: 'expired' });
  assert.deepEqual(p.status(undefined, 'a'), { state: 'expired' });
  assert.deepEqual(p.status({ id: r.id }, 'a'), { state: 'expired' }, 'a non-string id is unknown');
});

test('approve with the right code (spaces allowed); the request leaves the waiting list', () => {
  const { p, log } = make();
  const r = p.start('a', UA_IPHONE);
  const spaced = `${r.code.slice(0, 3)} ${r.code.slice(3)}`;
  assert.deepEqual(p.approve(r.id, spaced), { label: 'iPhone, Safari' });
  assert.equal(p.list().length, 0);
  assert.ok(log.lines.some((l) => l.includes('approved') && l.includes(r.id) && l.includes('iPhone, Safari')));
  throwsStatus(() => p.approve(r.id, r.code), 410);
});

test('wrong code: counts down, and the fifth wrong code denies the request', () => {
  const { p } = make();
  const r = p.start('a', UA_IPHONE);
  for (let i = 1; i < PAIR_WRONG_PER_REQUEST; i++) throwsStatus(() => p.approve(r.id, wrongCode(r.code)), 400, new RegExp(`${PAIR_WRONG_PER_REQUEST - i} tr`));
  throwsStatus(() => p.approve(r.id, wrongCode(r.code)), 400, /Five wrong codes/);
  assert.equal(p.status(r.id, 'a').state, 'denied');
  throwsStatus(() => p.approve(r.id, r.code), 410, /expired or was already answered/);
  throwsStatus(() => p.claim(r.id, r.secret), 403);
});

test('wrong codes across requests: the global limit pauses every approval', () => {
  const { p, c } = make();
  let made = 0;
  let wrong = 0;
  while (wrong < PAIR_WRONG_GLOBAL) {
    const r = p.start(`addr${made++}`, UA_EDGE);
    for (let i = 0; i < PAIR_WRONG_PER_REQUEST - 1 && wrong < PAIR_WRONG_GLOBAL; i++, wrong++) throwsStatus(() => p.approve(r.id, wrongCode(r.code)), 400);
    p.deny(r.id);
    c.add(61_000); // past the create rate limit
  }
  const r = p.start('last', UA_EDGE);
  throwsStatus(() => p.approve(r.id, r.code), 429, /paused/);
  c.add(15 * 60_000);
  const r2 = p.start('later', UA_EDGE);
  assert.deepEqual(p.approve(r2.id, r2.code), { label: 'Windows, Edge' }, 'the window passes');
});

test('expiry: after 5 minutes the request is gone, cannot be approved or claimed, and the expiry is audited', () => {
  const { p, c, log } = make();
  const r = p.start('a', UA_IPHONE);
  c.add(PAIR_TTL_MS - 1);
  assert.equal(p.status(r.id, 'a').state, 'pending');
  c.add(1);
  assert.deepEqual(p.status(r.id, 'a'), { state: 'expired' });
  assert.equal(p.list().length, 0);
  throwsStatus(() => p.approve(r.id, r.code), 410);
  throwsStatus(() => p.claim(r.id, r.secret), 403);
  assert.ok(log.lines.some((l) => /expired/.test(l) && l.includes(r.id)));
});

test('claim: only after approval, only with the secret, and only once', () => {
  const { p } = make();
  const r = p.start('a', UA_IPHONE);
  throwsStatus(() => p.claim(r.id, r.secret), 403, /^Not approved$/);
  p.approve(r.id, r.code);
  assert.equal(p.claim(r.id, r.secret), true);
  throwsStatus(() => p.claim(r.id, r.secret), 403, /^Not approved$/);
  assert.deepEqual(p.status(r.id, 'a'), { state: 'expired' }, 'a used request reads as expired');
});

test('claim with the wrong secret is refused, and three wrong secrets deny the request', () => {
  const { p } = make();
  const r = p.start('a', UA_IPHONE);
  p.approve(r.id, r.code);
  throwsStatus(() => p.claim(r.id, 'x'.repeat(43)), 403, /^Not approved$/);
  throwsStatus(() => p.claim(r.id, undefined), 403);
  throwsStatus(() => p.claim(r.id, 'y'.repeat(43)), 403);
  assert.equal(p.status(r.id, 'a').state, 'denied');
  throwsStatus(() => p.claim(r.id, r.secret), 403, /^Not approved$/);
});

test('rate limits: 3 a minute from one address, 5 a minute overall, and at most 3 waiting', () => {
  const { p, c } = make();
  for (let i = 0; i < PAIR_CREATE_PER_ADDR_PER_MIN; i++) p.deny(p.start('same', UA_EDGE).id);
  throwsStatus(() => p.start('same', UA_EDGE), 429, /last minute/);
  for (let i = PAIR_CREATE_PER_ADDR_PER_MIN; i < PAIR_CREATE_PER_MIN; i++) p.deny(p.start(`other${i}`, UA_EDGE).id);
  throwsStatus(() => p.start('fresh', UA_EDGE), 429, /last minute/);
  c.add(60_000);
  for (let i = 0; i < PAIR_MAX_PENDING; i++) p.start(`dev${i}`, UA_EDGE);
  throwsStatus(() => p.start('dev9', UA_EDGE), 429, /already waiting/);
  const codes = new Set(p.list().map((x) => x.id));
  assert.equal(codes.size, PAIR_MAX_PENDING);
});

test('the audit lines carry the id and the label, never the code or the secret', () => {
  const { p, log } = make();
  const r = p.start('a', UA_IPHONE);
  p.approve(r.id, r.code);
  p.claim(r.id, r.secret);
  const all = log.lines.join('\n');
  for (const word of ['created', 'approved', 'claimed']) assert.ok(all.includes(`${word} ${r.id} (iPhone, Safari)`), word);
  assert.ok(!all.includes(r.code) && !all.includes(r.secret));
});

test('device labels come from fixed words only', () => {
  assert.equal(deviceLabel(UA_IPHONE), 'iPhone, Safari');
  assert.equal(deviceLabel(UA_EDGE), 'Windows, Edge');
  assert.equal(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'), 'Mac, Chrome');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1'), 'iPhone, Chrome');
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'), 'Android, Chrome');
  assert.equal(deviceLabel('<script>alert(1)</script>'), 'Unknown device, a browser');
  assert.equal(deviceLabel(''), 'Unknown device, a browser');
});

// ---------------------------------------------------------------- the real server

interface Reply {
  status: number;
  body: any;
  cookie?: string;
}

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function serve(pick: () => Promise<number> = freePort) {
  const log = quietLog();
  let rotated = 0;
  const router = new Router().add('GET /api/ping', () => ({ pong: true })).add('POST /api/ping', () => ({ pong: true }));
  const build = (port: number) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-pair-'));
    const session = createSessionKeys(dir, port);
    const pairing = createPairing({ log, timer: false });
    const server = createApp({
      port,
      router,
      session,
      hookToken: 'h'.repeat(64),
      pairing,
      onSessionRotated: () => void rotated++,
      onEvents: (_req, res) => res.end(),
      log,
    });
    return { dir, port, session, pairing, server };
  };
  // The port is free when picked, but on a busy machine something else can take it before the bind: then pick again.
  // The session keys and the app are built for one port, so a failed try is thrown away whole.
  let made: ReturnType<typeof build>;
  for (let tries = 1; ; tries++) {
    made = build(await pick());
    const { server, port } = made;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      break;
    } catch (err) {
      made.pairing.stop();
      fs.rmSync(made.dir, { recursive: true, force: true });
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || tries >= 5) throw err;
    }
  }
  const { dir, port, session, pairing, server } = made;
  const origin = `http://127.0.0.1:${port}`;
  const call = (method: string, p: string, opts: { body?: unknown; cookie?: string; origin?: string | null; header?: boolean; host?: string } = {}): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const data = opts.body === undefined ? '' : JSON.stringify(opts.body);
      const headers: Record<string, string> = { host: opts.host ?? `127.0.0.1:${port}`, 'user-agent': UA_IPHONE };
      if (opts.header !== false) headers[CSRF_HEADER] = '1';
      const o = opts.origin === undefined ? (opts.host ? `https://${opts.host}` : origin) : opts.origin;
      if (o) headers.origin = o;
      if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${opts.cookie}`;
      if (data) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(data));
      }
      const req = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d));
        res.on('end', () => {
          const set = res.headers['set-cookie']?.[0];
          let body: any = text;
          try {
            body = text ? JSON.parse(text) : undefined;
          } catch {
            /* plain text, such as the host refusal */
          }
          resolve({ status: res.statusCode ?? 0, body, cookie: set });
        });
      });
      req.on('error', reject);
      req.end(data);
    });
  const cookieValue = (setCookie?: string) => decodeURIComponent(String(setCookie ?? '').split(';')[0].split('=')[1] ?? '');
  const close = async () => {
    pairing.stop();
    server.closeAllConnections(); // the test client keeps connections alive
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { call, close, session, dir, port, log, cookieValue, rotated: () => rotated };
}

test('the test server still starts when the port it picked as free is taken before it binds', async () => {
  // A busy machine: another test (or program) takes the picked port between the pick and the bind.
  const blocker = http.createServer();
  await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
  const taken = (blocker.address() as AddressInfo).port;
  const picks: number[] = [];
  const pick = async () => {
    const port = picks.length === 0 ? taken : await freePort();
    picks.push(port);
    return port;
  };
  try {
    const s = await serve(pick);
    try {
      assert.equal(picks.length, 2, 'the taken port was picked again');
      assert.notEqual(s.port, taken);
      assert.equal((await s.call('GET', '/api/ping', { cookie: s.session.current() })).status, 200, 'it answers on the port it bound');
    } finally {
      await s.close();
    }
  } finally {
    await new Promise<void>((r) => blocker.close(() => r()));
  }
});

test('over HTTP: ask, see it listed, approve with the typed code, claim once, and the cookie opens the API', async () => {
  const s = await serve();
  try {
    const owner = s.session.current();
    const start = await s.call('POST', '/api/pair/start');
    assert.equal(start.status, 200);
    const { id, code, secret } = start.body;
    assert.equal(start.cookie, undefined, 'asking sets no cookie');

    const early = await s.call('POST', '/api/pair/claim', { body: { id, secret } });
    assert.equal(early.status, 403, 'cannot claim before approval');
    assert.equal(early.cookie, undefined);

    const listed = await s.call('GET', '/api/pair/requests', { cookie: owner });
    assert.equal(listed.body.items[0].label, 'iPhone, Safari');
    assert.ok(!JSON.stringify(listed.body).includes(code));

    const wrong = await s.call('POST', '/api/pair/approve', { cookie: owner, body: { id, code: wrongCode(code) } });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.error, /4 tries left/);
    assert.ok(!JSON.stringify(wrong.body).includes(code), 'the error never holds the code');

    const ok = await s.call('POST', '/api/pair/approve', { cookie: owner, body: { id, code } });
    assert.equal(ok.status, 200);
    assert.equal((await s.call('POST', '/api/pair/status', { body: { id } })).body.state, 'approved');

    const badSecret = await s.call('POST', '/api/pair/claim', { body: { id, secret: 'nope' } });
    assert.equal(badSecret.status, 403);
    const claim = await s.call('POST', '/api/pair/claim', { body: { id, secret } });
    assert.equal(claim.status, 200);
    assert.match(String(claim.cookie), new RegExp(`^${SESSION_COOKIE}=`));
    assert.match(String(claim.cookie), /HttpOnly/);
    assert.match(String(claim.cookie), /SameSite=Strict/);
    assert.doesNotMatch(String(claim.cookie), /Secure/, 'plain http on 127.0.0.1 is not Secure');
    assert.equal(s.cookieValue(claim.cookie), owner);
    assert.equal((await s.call('GET', '/api/ping', { cookie: s.cookieValue(claim.cookie) })).status, 200);

    const again = await s.call('POST', '/api/pair/claim', { body: { id, secret } });
    assert.equal(again.status, 403, 'claimed once only');
    assert.equal(again.cookie, undefined);

    const unknown = await s.call('POST', '/api/pair/status', { body: { id: 'f'.repeat(24) } });
    const used = await s.call('POST', '/api/pair/status', { body: { id } });
    assert.deepEqual(unknown.body, { state: 'expired' });
    assert.deepEqual(used.body, unknown.body, 'unknown and used look the same');
  } finally {
    await s.close();
  }
});

test('over HTTP: approve, deny and list need the cookie; the public endpoints need the header and the same origin', async () => {
  const s = await serve();
  try {
    const { id, code } = (await s.call('POST', '/api/pair/start')).body;
    assert.equal((await s.call('POST', '/api/pair/approve', { body: { id, code } })).status, 401, 'unauthenticated approve refused');
    assert.equal((await s.call('POST', '/api/pair/approve', { body: { id, code }, cookie: 'f'.repeat(64) })).status, 401, 'a wrong cookie too');
    assert.equal((await s.call('POST', '/api/pair/deny', { body: { id } })).status, 401);
    assert.equal((await s.call('GET', '/api/pair/requests')).status, 401);
    assert.equal((await s.call('POST', '/api/pair/status', { body: { id } })).body.state, 'pending', 'nothing was approved');

    // Cross-site: another website's page cannot ask, check or claim, nor approve with the owner's cookie.
    const evil = 'https://evil.example';
    assert.equal((await s.call('POST', '/api/pair/start', { origin: evil })).status, 403);
    assert.equal((await s.call('POST', '/api/pair/start', { origin: null })).status, 403, 'no Origin is refused too');
    assert.equal((await s.call('POST', '/api/pair/status', { origin: evil, body: { id } })).status, 403);
    assert.equal((await s.call('POST', '/api/pair/claim', { origin: evil, body: { id, secret: 'x' } })).status, 403);
    assert.equal((await s.call('POST', '/api/pair/approve', { origin: evil, cookie: s.session.current(), body: { id, code } })).status, 403);
    assert.equal((await s.call('POST', '/api/session/rotate', { origin: evil, cookie: s.session.current(), body: { confirm: true } })).status, 403);
    // A simple cross-site form post has no x-dashed header.
    assert.equal((await s.call('POST', '/api/pair/start', { header: false })).status, 403);
    assert.equal((await s.call('POST', '/api/pair/approve', { header: false, cookie: s.session.current(), body: { id, code } })).status, 403);
    assert.equal((await s.call('GET', '/api/pair/start')).status, 405, 'POST only');
    // DNS rebinding: an unknown Host never reaches any of it.
    assert.equal((await s.call('POST', '/api/pair/start', { host: 'evil.example' })).status, 421);
    assert.equal((await s.call('POST', '/api/pair/status', { body: { id } })).body.state, 'pending', 'still nothing approved');
  } finally {
    await s.close();
  }
});

test('over HTTP: creation is rate-limited', async () => {
  const s = await serve();
  try {
    const owner = s.session.current();
    const seen: number[] = [];
    for (let i = 0; i < PAIR_CREATE_PER_ADDR_PER_MIN + 1; i++) {
      const r = await s.call('POST', '/api/pair/start');
      seen.push(r.status);
      if (r.status === 200) await s.call('POST', '/api/pair/deny', { cookie: owner, body: { id: r.body.id } });
    }
    assert.deepEqual(seen, [...Array(PAIR_CREATE_PER_ADDR_PER_MIN).fill(200), 429]);
  } finally {
    await s.close();
  }
});

test('sign out every other device: a new key, the caller keeps working, every other cookie is locked out, the shortcut link follows', async () => {
  const s = await serve();
  try {
    const old = s.session.current();
    const launch = path.join(s.dir, 'launch.url');
    assert.ok(fs.readFileSync(launch, 'utf8').endsWith(`/?k=${old}`));
    assert.equal((await s.call('POST', '/api/session/rotate', { cookie: old, body: {} })).status, 400, 'confirm first');
    assert.equal((await s.call('POST', '/api/session/rotate', { body: { confirm: true } })).status, 401, 'never without the cookie');
    assert.equal(s.session.current(), old, 'nothing changed yet');

    const r = await s.call('POST', '/api/session/rotate', { cookie: old, body: { confirm: true } });
    assert.equal(r.status, 200);
    const fresh = s.cookieValue(r.cookie);
    assert.notEqual(fresh, old);
    assert.equal(fresh, s.session.current());
    assert.match(String(r.cookie), /HttpOnly; SameSite=Strict/);
    assert.equal(fs.readFileSync(path.join(s.dir, 'session.token'), 'utf8'), fresh, 'session.token rewritten');
    const link = fs.readFileSync(launch, 'utf8');
    assert.equal(link, `http://127.0.0.1:${s.port}/?k=${fresh}`, 'launch.url rewritten, same shape the shortcut checks');

    assert.equal((await s.call('GET', '/api/ping', { cookie: fresh })).status, 200, 'the caller stays signed in');
    assert.equal((await s.call('GET', '/api/ping', { cookie: old })).status, 401, 'every other browser is signed out');
    assert.equal((await s.call('POST', '/api/ping', { cookie: old, body: {} })).status, 401);
    await new Promise((res) => setTimeout(res, 450));
    assert.equal(s.rotated(), 1, 'open event streams were dropped');

    // A restart reads the new key: the shortcut and the caller still work.
    const again = createSessionKeys(s.dir, s.port);
    assert.equal(again.current(), fresh);
    assert.equal(again.launchUrl(), link);
    assert.ok(!s.log.lines.join('\n').includes(fresh) && !s.log.lines.join('\n').includes(old), 'the key is never logged');
  } finally {
    await s.close();
  }
});

// ---------------------------------------------------------------- security review fixes (2026-12-03)

test('one address can hold at most two of the three waiting slots', () => {
  const { p } = make();
  p.start('peer', UA_EDGE);
  p.start('peer', UA_EDGE);
  throwsStatus(() => p.start('peer', UA_EDGE), 429, /already has sign-in requests waiting/);
  p.start('owner-phone', UA_IPHONE);
  assert.equal(p.list().length, PAIR_MAX_PENDING);
});

test('clear() drops waiting and approved requests, so an approved device can no longer claim', () => {
  const { p, log } = make();
  const a = p.start('a', UA_EDGE);
  const b = p.start('b', UA_IPHONE);
  p.approve(a.id, a.code);
  p.clear();
  assert.equal(p.list().length, 0);
  throwsStatus(() => p.claim(a.id, a.secret), 403);
  throwsStatus(() => p.approve(b.id, b.code), 410);
  assert.ok(log.lines.some((l) => /cancelled/.test(l) && !l.includes(a.secret) && !l.includes(a.code)));
});
