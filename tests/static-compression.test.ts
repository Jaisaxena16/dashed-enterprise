// PERF-03: built text assets are served pre-compressed (brotli, then gzip) with Content-Encoding and Vary, else plain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { pickEncoding, serveStatic } from '../server/http.ts';
// @ts-expect-error a plain .mjs build script
import { precompress } from '../scripts/precompress.mjs';

test('pickEncoding prefers brotli, then gzip, and honours q=0', () => {
  const both = { br: true, gzip: true };
  assert.equal(pickEncoding('gzip, deflate, br, zstd', both), 'br');
  assert.equal(pickEncoding('gzip, deflate', both), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip', both), 'gzip');
  assert.equal(pickEncoding('identity', both), null);
  assert.equal(pickEncoding(undefined, both), null);
  assert.equal(pickEncoding('br, gzip', { br: false, gzip: true }), 'gzip');
  assert.equal(pickEncoding('br, gzip', { br: false, gzip: false }), null);
});

function fetchRaw(port: number, p: string, enc?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, headers: enc ? { 'accept-encoding': enc } : {} }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
  });
}

test('the build copies are served with the right headers and decode to the original', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-pc-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  const js = `console.log(${JSON.stringify('x'.repeat(5000))});`;
  fs.writeFileSync(path.join(dir, 'assets', 'app-abc.js'), js);
  fs.writeFileSync(path.join(dir, 'assets', 'font.woff2'), Buffer.alloc(4000, 7));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>x</title>' + '<p>hello</p>'.repeat(200));
  fs.writeFileSync(path.join(dir, 'tiny.json'), '{}');
  const written = precompress(dir) as { file: string }[];
  const names = written.map((w) => w.file.split(path.sep).join('/')).sort();
  assert.deepEqual(names, ['assets/app-abc.js.br', 'assets/app-abc.js.gz', 'index.html.br', 'index.html.gz'], 'fonts and tiny files are left alone');

  const server = http.createServer((req, res) => serveStatic(dir, new URL(req.url ?? '/', 'http://x').pathname, req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const br = await fetchRaw(port, '/assets/app-abc.js', 'gzip, br');
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(br.headers.vary, 'Accept-Encoding');
    assert.match(String(br.headers['content-type']), /javascript/);
    assert.equal(brotliDecompressSync(br.body).toString(), js);
    assert.equal(Number(br.headers['content-length']), br.body.length);

    const gz = await fetchRaw(port, '/assets/app-abc.js', 'gzip');
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(gz.body).toString(), js);

    const plain = await fetchRaw(port, '/assets/app-abc.js');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.headers.vary, 'Accept-Encoding');
    assert.equal(plain.body.toString(), js);

    const font = await fetchRaw(port, '/assets/font.woff2', 'br, gzip');
    assert.equal(font.headers['content-encoding'], undefined, 'fonts are never wrapped');

    // A missing built file is a plain 404, never the app shell (an old chunk after an update must fail loudly).
    const gone = await fetchRaw(port, '/assets/old-chunk-123.js');
    assert.equal(gone.status, 404);
    assert.doesNotMatch(gone.body.toString(), /<!doctype/i);

    // A compressed copy older than its original is not served.
    const old = new Date(Date.now() - 3_600_000);
    fs.utimesSync(path.join(dir, 'assets', 'app-abc.js.br'), old, old);
    const stale = await fetchRaw(port, '/assets/app-abc.js', 'br, gzip');
    assert.equal(stale.headers['content-encoding'], 'gzip', 'the stale brotli copy is skipped');

    const shell = await fetchRaw(port, '/some/deep/link', 'br');
    assert.equal(shell.headers['content-encoding'], 'br');
    assert.equal(shell.headers['cache-control'], 'no-store');
    assert.match(brotliDecompressSync(shell.body).toString(), /hello/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
