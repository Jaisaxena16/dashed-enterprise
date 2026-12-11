// Uploads (server/uploads.ts): the store, and the real HTTP server (server/http.ts createApp) on a free port with a temp
// data folder, so the header, origin and content-type checks are exercised exactly as a browser meets them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { CSRF_HEADER, ROUTES, SESSION_COOKIE } from '../shared/api.ts';
import { Router, createApp } from '../server/http.ts';
import { cleanName, createUploads, kindOf, serveUploadRaw, typeOf } from '../server/uploads.ts';
import { createSessionKeys } from '../server/session-keys.ts';

function quietLog() {
  return { info() {}, warn() {}, error() {} };
}

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  buf: Buffer;
  json: any;
}

async function serve(maxBytes = 500 * 1024 * 1024) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-uploads-'));
  const dir = path.join(root, 'uploads');
  const port = await freePort();
  const session = createSessionKeys(root, port);
  const log = quietLog();
  let max = maxBytes;
  const uploads = createUploads({ dir, maxBytes: () => max, log });
  const router = new Router()
    .add(ROUTES.uploadsList, () => ({ items: uploads.list() }))
    .add(ROUTES.uploadsRemove, async ({ params }) => {
      await uploads.remove(params.id);
      return { ok: true };
    })
    .add(ROUTES.uploadsRaw, ({ params, res }) => serveUploadRaw(uploads, params.id, res));
  const server = createApp({
    port,
    router,
    session,
    hookToken: 'h'.repeat(64),
    onUpload: (req, name) => uploads.save(req, name),
    onEvents: (_req, res) => res.end(),
    log,
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${port}`;
  const call = (
    method: string,
    p: string,
    opts: { body?: Buffer | string; type?: string | null; name?: string | null; header?: boolean; signedIn?: boolean } = {},
  ): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const data = opts.body === undefined ? Buffer.alloc(0) : Buffer.from(opts.body);
      const headers: Record<string, string> = { host: `127.0.0.1:${port}`, origin };
      if (opts.header !== false) headers[CSRF_HEADER] = '1';
      if (opts.signedIn !== false) headers.cookie = `${SESSION_COOKIE}=${session.current()}`;
      if (opts.type !== null && opts.body !== undefined) headers['content-type'] = opts.type ?? 'application/octet-stream';
      if (opts.name) headers['x-file-name'] = encodeURIComponent(opts.name);
      if (opts.body !== undefined) headers['content-length'] = String(data.length);
      const req = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d) => parts.push(d));
        res.on('end', () => {
          const buf = Buffer.concat(parts);
          let json: any;
          try {
            json = JSON.parse(buf.toString('utf8'));
          } catch {
            /* binary */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, buf, json });
        });
      });
      req.on('error', reject);
      req.end(data);
    });
  const upload = (name: string, body: Buffer | string) => call('POST', '/api/uploads', { body, name });
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(root, { recursive: true, force: true });
  };
  const rawOptions = (p: string): http.RequestOptions => ({
    host: '127.0.0.1',
    port,
    method: 'GET',
    path: p,
    agent: false,
    headers: { host: `127.0.0.1:${port}`, origin, cookie: `${SESSION_COOKIE}=${session.current()}` },
  });
  return { call, upload, close, dir, uploads, server, rawOptions, setMax: (n: number) => void (max = n) };
}

// ---------------------------------------------------------------- cleanName, kind and type

test('cleanName: path tricks, forbidden characters, device names, long names and empty names', () => {
  assert.equal(cleanName('..\\..\\evil.exe'), 'evil.exe');
  assert.equal(cleanName('../../etc/passwd'), 'passwd');
  assert.equal(cleanName('C:\\Users\\x\\plan.docx'), 'plan.docx');
  assert.equal(cleanName('CON.txt'), '_CON.txt');
  assert.equal(cleanName('nul'), '_nul');
  assert.equal(cleanName('Com1.tar.gz'), '_Com1.tar.gz');
  assert.equal(cleanName('console.txt'), 'console.txt');
  assert.equal(cleanName('a<b>.pdf'), 'ab.pdf');
  assert.equal(cleanName('what?: "is" |this*.txt'), 'what is this.txt');
  assert.equal(cleanName('tab\there\u0001.txt'), 'tabhere.txt');
  assert.equal(cleanName('report.pdf. . '), 'report.pdf');
  assert.equal(cleanName(''), 'file');
  assert.equal(cleanName('...'), 'file');
  assert.equal(cleanName('folder/'), 'file');
  const long = cleanName(`${'a'.repeat(300)}.pdf`);
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.pdf'));
});

test('kind and type come from the lowercase extension', () => {
  assert.equal(kindOf('A.PNG'), 'image');
  assert.equal(kindOf('x.svg'), 'image');
  assert.equal(kindOf('x.pdf'), 'pdf');
  assert.equal(kindOf('x.docx'), 'office');
  assert.equal(kindOf('x.csv'), 'text');
  assert.equal(kindOf('x.tgz'), 'archive');
  assert.equal(kindOf('x.flac'), 'audio');
  assert.equal(kindOf('x.mkv'), 'video');
  assert.equal(kindOf('x.exe'), 'other');
  assert.equal(kindOf('noextension'), 'other');
  assert.equal(typeOf('x.PNG'), 'image/png');
  assert.equal(typeOf('x.exe'), 'application/octet-stream');
});

// ---------------------------------------------------------------- over HTTP

test('a small text file round-trips byte for byte and is listed', async () => {
  const s = await serve();
  try {
    const bytes = Buffer.from('Line one\r\nLine two with caf\u00e9\n', 'utf8');
    const r = await s.upload('notes.txt', bytes);
    assert.equal(r.status, 200);
    assert.match(r.json.id, /^up_[0-9a-f]{16}$/);
    assert.equal(r.json.name, 'notes.txt');
    assert.equal(r.json.size, bytes.length);
    assert.equal(r.json.kind, 'text');
    assert.equal(r.json.type, 'text/plain');
    assert.ok(!Number.isNaN(Date.parse(r.json.createdAt)));
    const onDisk = fs.readFileSync(path.join(s.dir, r.json.id, 'notes.txt'));
    assert.ok(onDisk.equals(bytes));
    assert.ok(fs.existsSync(path.join(s.dir, `${r.json.id}.json`)));
    const list = await s.call('GET', '/api/uploads');
    assert.deepEqual(list.json.items.map((u: any) => u.id), [r.json.id]);
    const raw = await s.call('GET', `/api/uploads/${r.json.id}/raw`);
    assert.equal(raw.status, 200);
    assert.ok(raw.buf.equals(bytes));
  } finally {
    await s.close();
  }
});

test('a 3 MB binary file round-trips byte for byte, and the metadata survives a restart', async () => {
  const s = await serve();
  try {
    const bytes = randomBytes(3 * 1024 * 1024);
    const r = await s.upload('blob.bin', bytes);
    assert.equal(r.status, 200);
    assert.equal(r.json.size, bytes.length);
    assert.equal(r.json.kind, 'other');
    assert.equal(r.json.type, 'application/octet-stream');
    const raw = await s.call('GET', `/api/uploads/${r.json.id}/raw`);
    assert.ok(raw.buf.equals(bytes));
    const again = createUploads({ dir: s.dir, maxBytes: () => 1e9, log: quietLog() });
    assert.equal(again.get(r.json.id)?.name, 'blob.bin');
    assert.equal(again.list().length, 1);
  } finally {
    await s.close();
  }
});

test('over the size cap answers 413 and leaves no .part file or folder behind', async () => {
  const s = await serve(1024 * 1024);
  try {
    const r = await s.upload('big.bin', randomBytes(3 * 1024 * 1024));
    assert.equal(r.status, 413);
    assert.match(r.json.error, /larger than the 1 MB limit/);
    assert.deepEqual(fs.readdirSync(s.dir), []);
    assert.deepEqual(s.uploads.list(), []);
    // The cap is read at upload time, so raising it lets the same file in.
    s.setMax(4 * 1024 * 1024);
    const ok = await s.upload('big.bin', randomBytes(3 * 1024 * 1024));
    assert.equal(ok.status, 200);
  } finally {
    await s.close();
  }
});

test('the upload route refuses a JSON content type (415), a missing x-dashed header (403) and a missing file name (400)', async () => {
  const s = await serve();
  try {
    const json = await s.call('POST', '/api/uploads', { body: '{"a":1}', type: 'application/json', name: 'a.json' });
    assert.equal(json.status, 415);
    const noHeader = await s.call('POST', '/api/uploads', { body: 'hi', name: 'a.txt', header: false });
    assert.equal(noHeader.status, 403);
    const noName = await s.call('POST', '/api/uploads', { body: 'hi' });
    assert.equal(noName.status, 400);
    const locked = await s.call('POST', '/api/uploads', { body: 'hi', name: 'a.txt', signedIn: false });
    assert.equal(locked.status, 401);
    assert.deepEqual(fs.readdirSync(s.dir), []);
  } finally {
    await s.close();
  }
});

test('the raw route: x.html is an opaque download, x.png is an inline image, and both are locked down', async () => {
  const s = await serve();
  try {
    const html = await s.upload('x.html', '<script>alert(1)</script>');
    const r1 = await s.call('GET', `/api/uploads/${html.json.id}/raw`);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers['content-type'], 'application/octet-stream');
    assert.match(String(r1.headers['content-disposition']), /^attachment; filename\*=UTF-8''x\.html$/);
    assert.equal(r1.headers['x-content-type-options'], 'nosniff');
    assert.equal(r1.headers['content-security-policy'], "default-src 'none'; sandbox");
    assert.equal(r1.headers['cache-control'], 'private, max-age=0');

    const png = await s.upload('x.png', randomBytes(64));
    const r2 = await s.call('GET', `/api/uploads/${png.json.id}/raw`);
    assert.equal(r2.headers['content-type'], 'image/png');
    assert.equal(r2.headers['content-disposition'], 'inline');
    assert.equal(r2.headers['x-content-type-options'], 'nosniff');
    assert.equal(r2.headers['content-security-policy'], "default-src 'none'; sandbox");

    const svg = await s.upload('logo (1).svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const r3 = await s.call('GET', `/api/uploads/${svg.json.id}/raw`);
    assert.equal(r3.headers['content-type'], 'application/octet-stream');
    assert.match(String(r3.headers['content-disposition']), /^attachment; filename\*=UTF-8''logo%20%281%29\.svg$/);
  } finally {
    await s.close();
  }
});

test('remove deletes the folder and the record; a bad or unknown id answers 404 without touching the disk', async () => {
  const s = await serve();
  try {
    const a = await s.upload('a.txt', 'aaa');
    const b = await s.upload('b.txt', 'bbb');
    const before = fs.readdirSync(s.dir).sort();
    const del = await s.call('DELETE', `/api/uploads/${a.json.id}`);
    assert.equal(del.status, 200);
    assert.ok(!fs.existsSync(path.join(s.dir, a.json.id)));
    assert.ok(!fs.existsSync(path.join(s.dir, `${a.json.id}.json`)));
    assert.ok(fs.existsSync(path.join(s.dir, b.json.id, 'b.txt')));
    assert.deepEqual((await s.call('GET', '/api/uploads')).json.items.map((u: any) => u.id), [b.json.id]);

    const afterOne = fs.readdirSync(s.dir).sort();
    assert.equal(afterOne.length, before.length - 2);
    for (const bad of ['a%5C..%5Cb', 'up_nothex0000000000', 'up_0123456789abcdef', 'x']) {
      const r = await s.call('DELETE', `/api/uploads/${bad}`);
      assert.equal(r.status, 404, bad);
      assert.equal(r.json.error, 'No such file.');
      const raw = await s.call('GET', `/api/uploads/${bad}/raw`);
      assert.equal(raw.status, 404, bad);
    }
    assert.deepEqual(fs.readdirSync(s.dir).sort(), afterOne);
    assert.throws(() => s.uploads.filePath('../../x'), (e: any) => e.status === 404);
  } finally {
    await s.close();
  }
});

test('newest first, and a hostile file name is stored under its cleaned name', async () => {
  const s = await serve();
  try {
    const first = await s.upload('..\\..\\evil.exe', 'x');
    assert.equal(first.json.name, 'evil.exe');
    assert.ok(fs.existsSync(path.join(s.dir, first.json.id, 'evil.exe')));
    await new Promise((r) => setTimeout(r, 5));
    const second = await s.upload('CON.txt', 'y');
    assert.equal(second.json.name, '_CON.txt');
    assert.deepEqual(s.uploads.list().map((u) => u.id), [second.json.id, first.json.id]);
    assert.equal(s.uploads.readablePath(first.json.id), undefined);
  } finally {
    await s.close();
  }
});

// ---------------------------------------------------------------- fixes after review

test('an aborted download releases the file, so the upload can still be removed', async () => {
  const s = await serve();
  try {
    const big = randomBytes(40 * 1024 * 1024);
    const up = await s.upload('big.mp4', big);
    assert.equal(up.status, 200);
    await new Promise<void>((resolve) => {
      const req = http.request(s.rawOptions(`/api/uploads/${up.json.id}/raw`), (res) => {
        res.once('data', () => {
          req.destroy(); // the browser goes away after the first chunk
          resolve();
        });
      });
      req.on('error', () => resolve());
      req.end();
    });
    await new Promise((r) => setTimeout(r, 100));
    const del = await s.call('DELETE', `/api/uploads/${up.json.id}`);
    assert.equal(del.status, 200);
    assert.ok(!fs.existsSync(path.join(s.dir, up.json.id)));
  } finally {
    await s.close();
  }
});

test('the server has no whole-request timeout (large uploads on slow links) but keeps its headers timeout', async () => {
  const s = await serve();
  try {
    assert.equal(s.server.requestTimeout, 0);
    assert.ok(s.server.headersTimeout > 0);
  } finally {
    await s.close();
  }
});
