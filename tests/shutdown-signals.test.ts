// Closing the terminal on Mac or Linux sends SIGHUP. Claude processes now lead their own process group, so they would
// outlive Dashed unless SIGHUP runs the same orderly shutdown as SIGINT and SIGTERM. The real server is started on spare
// ports with a throwaway data folder, sent each signal, and must exit 0 and remove its port file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { appDataDir } from '../server/paths.ts';

const free = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

const SKIP = process.platform === 'win32' && 'Windows has no SIGHUP: Node ends the process at once, so there is no shutdown to observe';

for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
  test(`${signal} shuts Dashed down in order: exit 0 and the port file removed`, { skip: SKIP, timeout: 60_000 }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-signal-'));
    const port = await free();
    const env = { ...process.env, DASHED_PORT: String(port), DASHED_FAKE_RUNNER: '1', DASHED_NO_OPEN: '1', LOCALAPPDATA: tmp, HOME: tmp, USERPROFILE: tmp, XDG_DATA_HOME: tmp };
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: path.resolve(import.meta.dirname, '..'), env, stdio: 'ignore' });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once('exit', (code, sig) => resolve({ code, signal: sig })));
    try {
      const portFile = path.join(appDataDir(port, process.platform, env, tmp), 'port');
      for (let i = 0; i < 120 && !fs.existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 250));
      assert.ok(fs.existsSync(portFile), 'the server started and wrote its port file');
      child.kill(signal);
      const result = await Promise.race([exited, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no exit after ${signal}`)), 30_000))]);
      assert.deepEqual(result, { code: 0, signal: null }, `${signal} ran the orderly shutdown`);
      assert.equal(fs.existsSync(portFile), false, 'the port file was removed on the way out');
    } finally {
      child.kill('SIGKILL');
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}
