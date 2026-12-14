// OPS-05: when something that is not Dashed already holds the port, Dashed says so in plain words and exits with code 3
// (npm start reports it at once); it never says "already running". Real server process, scratch folders, a port nobody uses.
// Run: npx tsx --test tests/port-in-use.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const ROOT = path.resolve(import.meta.dirname, '..');

test('a port held by another program: plain message, exit code 3', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-piu-'));
  const other = http.createServer((_q, r) => r.end('not dashed'));
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  const port = (other.address() as AddressInfo).port;
  try {
    const env = {
      ...process.env,
      DASHED_PORT: String(port),
      DASHED_DATA_DIR: path.join(scratch, 'data'),
      DASHED_DESKTOP_DIR: path.join(scratch, 'd'),
      DASHED_STARTUP_DIR: path.join(scratch, 's'),
      CLAUDE_CONFIG_DIR: path.join(scratch, 'claude'),
      DASHED_FAKE_RUNNER: '1',
      DASHED_NO_OPEN: '1',
    };
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'server', 'index.ts'), '--no-open'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const code = await new Promise<number | null>((resolve) => {
      const t = setTimeout(() => {
        child.kill();
        resolve(-1);
      }, 60_000);
      child.on('exit', (c) => {
        clearTimeout(t);
        resolve(c);
      });
    });
    assert.equal(code, 3, out);
    assert.match(out, new RegExp(`Port ${port} is used by another program\. Set DASHED_PORT to another port\.`));
    assert.ok(!/already running/.test(out), out);
  } finally {
    other.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
