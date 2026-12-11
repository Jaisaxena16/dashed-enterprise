// POST /api/internal/stop, over the real HTTP server (server/http.ts createApp) on a free port: the graceful stop that
// npm stop uses, because process.kill is a hard kill on Windows. No token or a wrong token is an empty 404, the right token
// is a 202 and then the same shutdown as SIGTERM. The route needs no cookie and no x-dashed header, and nothing else changes.
// Also: /api/health answers without a sign-in, and the rest of /api still needs one.
// Run: npx tsx --test tests/stop-route.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Router, STOP_HEADER, createApp } from '../server/http.ts';
import { createSessionKeys } from '../server/session-keys.ts';

const quiet = { warn: () => undefined, error: () => undefined };
const TOKEN = 'c'.repeat(64);

async function serve(withStop = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-stop-'));
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const session = createSessionKeys(dir, port);
  let stops = 0;
  const server = createApp({
    port,
    router: new Router().add('GET /api/ping', () => ({ pong: true })),
    session,
    hookToken: 'h'.repeat(64),
    ...(withStop ? { stop: { token: TOKEN, onStop: () => void stops++ } } : {}),
    onEvents: (_q, res) => res.end(),
    log: quiet,
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const request = (method: string, url: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      req.end();
    });
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { request, stops: () => stops, close };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

test('no token: an empty 404 and shutdown is not called', async () => {
  const s = await serve();
  try {
    const r = await s.request('POST', '/api/internal/stop');
    assert.equal(r.status, 404);
    assert.equal(r.text, '');
    await settle();
    assert.equal(s.stops(), 0);
  } finally {
    await s.close();
  }
});

test('wrong token (same length, shorter, longer, empty): an empty 404 and shutdown is not called', async () => {
  const s = await serve();
  try {
    for (const bad of ['d'.repeat(64), 'c'.repeat(63), 'c'.repeat(65), '']) {
      const r = await s.request('POST', '/api/internal/stop', { [STOP_HEADER]: bad });
      assert.equal(r.status, 404, `token of length ${bad.length}`);
      assert.equal(r.text, '');
    }
    await settle();
    assert.equal(s.stops(), 0);
  } finally {
    await s.close();
  }
});

test('the right token over GET is still a 404; over POST it is a 202 and shutdown runs once', async () => {
  const s = await serve();
  try {
    assert.equal((await s.request('GET', '/api/internal/stop', { [STOP_HEADER]: TOKEN })).status, 404);
    await settle();
    assert.equal(s.stops(), 0);
    // No cookie, no x-dashed header and no Origin: the stop token is the whole check.
    const ok = await s.request('POST', '/api/internal/stop', { [STOP_HEADER]: TOKEN });
    assert.equal(ok.status, 202);
    await settle();
    assert.equal(s.stops(), 1);
  } finally {
    await s.close();
  }
});

test('a server started without a stop channel has no such route at all', async () => {
  const s = await serve(false);
  try {
    assert.equal((await s.request('POST', '/api/internal/stop', { [STOP_HEADER]: TOKEN })).status, 404);
    await settle();
    assert.equal(s.stops(), 0);
  } finally {
    await s.close();
  }
});

test('a wrong host header is still refused before the stop route', async () => {
  const s = await serve();
  try {
    const r = await s.request('POST', '/api/internal/stop', { host: 'evil.example', [STOP_HEADER]: TOKEN });
    assert.equal(r.status, 421);
    await settle();
    assert.equal(s.stops(), 0);
  } finally {
    await s.close();
  }
});

test('/api/health answers {"ok":true} with no sign-in, and everything else under /api still needs one', async () => {
  const s = await serve();
  try {
    const health = await s.request('GET', '/api/health');
    assert.equal(health.status, 200);
    const { healthId } = await import('../server/http.ts');
    // @ts-expect-error plain .mjs script without types
    const { healthIdFor } = await import('../scripts/dashed-lib.mjs');
    const body = JSON.parse(health.text) as { ok: boolean; id: string };
    assert.deepEqual(body, { ok: true, id: healthId(TOKEN) }, 'a hash of the stop token, never the token');
    assert.equal(body.id, healthIdFor(`${TOKEN}
`), 'the command line computes the same id from the stop.token file');
    assert.ok(!health.text.includes(TOKEN));
    assert.equal((await s.request('GET', '/api/ping')).status, 401);
    assert.equal((await s.request('POST', '/api/health')).status, 401);
  } finally {
    await s.close();
  }
});
