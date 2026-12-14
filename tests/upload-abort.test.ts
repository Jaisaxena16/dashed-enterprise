// SEC-06: a browser that closes the connection in the middle of an upload is normal, not an error. It is logged as one
// information line, no error, and the half file is removed.
// Run: npx tsx --test tests/upload-abort.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Router, createApp } from '../server/http.ts';
import { createSessionKeys } from '../server/session-keys.ts';
import { createUploads } from '../server/uploads.ts';

test('an upload cut off by the browser is not logged as an error and leaves no half file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-abort-'));
  const lines: string[] = [];
  const log = {
    info: (m: string) => void lines.push(`info ${m}`),
    warn: (m: string) => void lines.push(`warn ${m}`),
    error: (m: string) => void lines.push(`error ${m}`),
  };
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const session = createSessionKeys(dir, port);
  const updir = path.join(dir, 'uploads');
  const uploads = createUploads({ dir: updir, maxBytes: () => 10_000_000, log });
  const server = createApp({
    port,
    router: new Router(),
    session,
    hookToken: 'h'.repeat(64),
    onEvents: (_q, res) => res.end(),
    onUpload: (req, name) => uploads.save(req, name),
    log,
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  try {
    await new Promise<void>((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(
          [
            'POST /api/uploads HTTP/1.1',
            `Host: 127.0.0.1:${port}`,
            `Cookie: dashed_session=${session.current()}`,
            'X-Dashed: 1',
            `Origin: http://127.0.0.1:${port}`,
            'Content-Type: application/octet-stream',
            'X-File-Name: big.bin',
            'Content-Length: 100000',
            '',
            'only a little of the file',
          ].join('\r\n'),
        );
        setTimeout(() => {
          sock.destroy();
          resolve();
        }, 150);
      });
    });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!lines.some((l) => l.startsWith('error')), lines.join('\n'));
    assert.ok(lines.some((l) => l.startsWith('info') && /upload/i.test(l)), `expected an info line, got: ${lines.join(' | ')}`);
    const left = fs.existsSync(updir) ? fs.readdirSync(updir).filter((n) => n.endsWith('.part')) : [];
    assert.deepEqual(left, []);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
