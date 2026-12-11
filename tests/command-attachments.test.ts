// POST /api/command with attachments, over the real HTTP server (server/http.ts createApp) on a free port. The route is
// wired exactly as in server/index.ts: the ids go through cleanAttachmentIds against the upload store, then to the
// orchestrator. An unknown id is a 400 with the server's sentence and nothing starts.
// Run: npx tsx --test tests/command-attachments.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { CSRF_HEADER, ROUTES, SESSION_COOKIE } from '../shared/api.ts';
import { Router, createApp } from '../server/http.ts';
import { UNKNOWN_ATTACHMENT, cleanAttachmentIds } from '../server/attachments.ts';
import { createSessionKeys } from '../server/session-keys.ts';

const KNOWN = 'up_00000000000000a1';
const quiet = { warn: () => undefined, error: () => undefined };

async function serve() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-cmd-att-'));
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const session = createSessionKeys(dir, port);
  const commands: { text: string; attachments?: string[] }[] = [];
  const attachmentIds = (raw: unknown) => cleanAttachmentIds(raw, (id) => id === KNOWN);
  const router = new Router().add(ROUTES.command, ({ body }) => {
    const attachments = attachmentIds(body.attachments);
    commands.push({ text: body.text, attachments });
    return { kind: 'answer', message: 'ok' };
  });
  const server = createApp({ port, router, session, hookToken: 'h'.repeat(64), onEvents: (_q, res) => res.end(), log: quiet });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const post = (body: unknown): Promise<{ status: number; body: any }> =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/command',
          agent: false,
          headers: {
            host: `127.0.0.1:${port}`,
            origin: `http://127.0.0.1:${port}`,
            [CSRF_HEADER]: '1',
            cookie: `${SESSION_COOKIE}=${session.current()}`,
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(data)),
          },
        },
        (res) => {
          let text = '';
          res.on('data', (d) => (text += d));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : undefined }));
        },
      );
      req.on('error', reject);
      req.end(data);
    });
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { post, commands, close };
}

test('a known upload id reaches the orchestrator; no field stays undefined', async () => {
  const s = await serve();
  try {
    assert.equal((await s.post({ text: 'fixer: look at it', attachments: [KNOWN] })).status, 200);
    assert.equal((await s.post({ text: 'fixer: no files' })).status, 200);
    assert.deepEqual(s.commands, [
      { text: 'fixer: look at it', attachments: [KNOWN] },
      { text: 'fixer: no files', attachments: undefined },
    ]);
  } finally {
    await s.close();
  }
});

test('an unknown upload id is a 400 with the plain sentence, and nothing is started', async () => {
  const s = await serve();
  try {
    const res = await s.post({ text: 'fixer: look at it', attachments: ['up_ffffffffffffffff'] });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, UNKNOWN_ATTACHMENT);
    assert.equal(s.commands.length, 0);
    const notList = await s.post({ text: 'fixer: look at it', attachments: 'up_00000000000000a1' });
    assert.equal(notList.status, 400);
  } finally {
    await s.close();
  }
});
