// QA findings SEC-01, SEC-02, SEC-03 and SEC-07: odd cookies, odd addresses and odd bodies get a plain answer, never a 500.
// Run: npx tsx --test tests/http-hardening.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Router, createApp } from '../server/http.ts';
import { createSessionKeys } from '../server/session-keys.ts';

const quiet = { warn: () => undefined, error: () => undefined };

async function serve(extra?: { health?: () => Record<string, unknown> }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-http-'));
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const session = createSessionKeys(dir, port);
  const router = new Router()
    .add('GET /api/thing/:id', ({ params }) => ({ id: params.id }))
    .add('POST /api/echo', ({ body }) => ({ got: Object.keys(body) }));
  const server = createApp({
    port,
    router,
    session,
    hookToken: 'h'.repeat(64),
    stop: { token: 't'.repeat(64), onStop: () => undefined },
    onEvents: (_q, res) => res.end(),
    log: quiet,
    ...(extra ?? {}),
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const request = (method: string, url: string, opts: { headers?: Record<string, string>; body?: string; signedIn?: boolean } = {}): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = { host: `127.0.0.1:${port}`, ...(opts.headers ?? {}) };
      if (opts.signedIn !== false) {
        headers.cookie = [headers.cookie, `dashed_session=${session.current()}`].filter(Boolean).join('; ');
      }
      if (method !== 'GET') {
        headers['x-dashed'] = '1';
        headers.origin = `http://127.0.0.1:${port}`;
        headers['content-type'] = 'application/json';
      }
      const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      req.end(opts.body);
    });
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { request, close };
}

test('SEC-01: a cookie with a bad percent escape is skipped, it does not lock the owner out', async () => {
  const s = await serve();
  try {
    const r = await s.request('GET', '/api/thing/a', { headers: { cookie: 'x=%zz' } });
    assert.equal(r.status, 200, r.text);
    const anon = await s.request('GET', '/api/thing/a', { headers: { cookie: 'x=%zz' }, signedIn: false });
    assert.equal(anon.status, 401, 'signed out is still a plain 401, not a 500');
  } finally {
    await s.close();
  }
});

test('SEC-02: a malformed address escape is a 400 with a plain sentence', async () => {
  const s = await serve();
  try {
    const r = await s.request('GET', '/api/thing/%E0%A4%A');
    assert.equal(r.status, 400);
    assert.match(JSON.parse(r.text).error, /not valid/i);
    const good = await s.request('GET', '/api/thing/a%20b');
    assert.deepEqual(JSON.parse(good.text), { id: 'a b' });
  } finally {
    await s.close();
  }
});

test('SEC-03: a body that is not a JSON object is a 400', async () => {
  const s = await serve();
  try {
    for (const body of ['null', '[1,2]', '7', '"text"', 'true']) {
      const r = await s.request('POST', '/api/echo', { body });
      assert.equal(r.status, 400, body);
      assert.equal(JSON.parse(r.text).error, 'Send a JSON object.');
    }
    const ok = await s.request('POST', '/api/echo', { body: '{"a":1}' });
    assert.deepEqual(JSON.parse(ok.text), { got: ['a'] });
    const empty = await s.request('POST', '/api/echo', { body: '' });
    assert.equal(empty.status, 200);
  } finally {
    await s.close();
  }
});

test('OPS-10: /api/health adds what the owner supplies, and keeps ok and id', async () => {
  const s = await serve({ health: () => ({ version: '9.9.9', uptimeSec: 5, writable: true }) });
  try {
    const r = JSON.parse((await s.request('GET', '/api/health', { signedIn: false })).text);
    assert.equal(r.ok, true);
    assert.equal(typeof r.id, 'string');
    assert.equal(r.version, '9.9.9');
    assert.equal(r.writable, true);
  } finally {
    await s.close();
  }
});

test('SEC-07: many uploads on one keep-alive connection add no listeners and no warning', async () => {
  const warnings: string[] = [];
  const onWarning = (w: Error) => warnings.push(w.name);
  process.on('warning', onWarning);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-http-up-'));
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const session = createSessionKeys(dir, port);
  const server = createApp({
    port,
    router: new Router(),
    session,
    hookToken: 'h'.repeat(64),
    onEvents: (_q, res) => res.end(),
    onUpload: async (req) => {
      for await (const _ of req) void _;
      return { ok: true };
    },
    log: quiet,
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const upload = () =>
    new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/uploads',
          agent,
          headers: {
            host: `127.0.0.1:${port}`,
            cookie: `dashed_session=${session.current()}`,
            'x-dashed': '1',
            origin: `http://127.0.0.1:${port}`,
            'content-type': 'application/octet-stream',
            'x-file-name': 'a.txt',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end('hello');
    });
  try {
    for (let i = 0; i < 14; i++) assert.equal(await upload(), 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!warnings.includes('MaxListenersExceededWarning'), warnings.join(','));
  } finally {
    process.off('warning', onWarning);
    agent.destroy();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
