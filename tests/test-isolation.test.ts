// Proves tests/helpers/isolation.mjs is loaded into every test process by the "test" script: the live key names are gone,
// and a request to any host other than 127.0.0.1, ::1 or localhost is refused before anything leaves the machine.
// Assertions compare names and error codes only, so a failure never prints a key value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import type { AddressInfo } from 'node:net';

const NAMES = ['NOTION_TOKEN', 'DASHED_REMOTE_HOST', 'ANTHROPIC_API_KEY'];
const BLOCKED = 'ERR_TEST_NETWORK_BLOCKED';
// TEST-NET-1 (RFC 5737) and a reserved .invalid name: never a real service, so even a missing guard reaches nothing real.
const FAR_IP = '192.0.2.1';
const FAR_NAME = 'isolation-check.invalid';

const isBlocked = (err: unknown): boolean => (err as NodeJS.ErrnoException | undefined)?.code === BLOCKED;

/** Runs a request or connect and settles with its error (thrown or emitted), or null when it connected. */
function outcome(start: () => http.ClientRequest | net.Socket): Promise<unknown> {
  return new Promise((resolve) => {
    let handle: http.ClientRequest | net.Socket;
    try {
      handle = start();
    } catch (err) {
      resolve(err);
      return;
    }
    const timer = setTimeout(() => {
      handle.destroy();
      resolve(new Error('timed out: the request was not refused'));
    }, 3000);
    handle.on('error', (err) => {
      clearTimeout(timer);
      resolve(err);
    });
    handle.on('connect', () => {
      clearTimeout(timer);
      handle.destroy();
      resolve(null);
    });
    if (handle instanceof http.ClientRequest) handle.end();
  });
}

function pinTo(address: string) {
  return (_host: string, opts: unknown, cb: (...a: unknown[]) => void) => {
    const done = (typeof opts === 'function' ? opts : cb) as (...a: unknown[]) => void;
    const family = net.isIPv6(address) ? 6 : 4;
    if (typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all) done(null, [{ address, family }]);
    else done(null, address, family);
  };
}

// The rule server/agents/sdk-env.ts strips with, plus every ANTHROPIC_ name (an admin key is one of them).
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|_KEY$|_PAT(?:$|_)|CREDENTIAL)/i;
const ANTHROPIC_NAME = /^ANTHROPIC_/i;
const isSecretName = (k: string): boolean => SECRET_NAME.test(k) || ANTHROPIC_NAME.test(k);

test('the live key names, and any secret-shaped or ANTHROPIC_ name, are absent from the test environment', () => {
  for (const name of NAMES) assert.ok(!(name in process.env), `${name} must not be in the environment of a test`);
  assert.deepEqual(Object.keys(process.env).filter(isSecretName), [], 'no secret-shaped names');
  assert.equal(process.env.DASHED_TEST_ISOLATION, '1', 'server/user-env.ts sees it is under test');
});

test('a DASHED_DATA_DIR set in the shell never reaches a test, and one a test sets for its own server does', () => {
  const seen = (isolated: string | undefined): string => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '', DASHED_DATA_DIR: 'owner-data', DASHED_PORT: '4999' };
    if (isolated) env.DASHED_TEST_ISOLATION = isolated;
    else delete env.DASHED_TEST_ISOLATION; // as in the shell that runs npm test
    const code = 'console.log(JSON.stringify([process.env.DASHED_DATA_DIR ?? null, process.env.DASHED_PORT ?? null]))';
    return spawnSync(process.execPath, ['--import', new URL('./helpers/isolation.mjs', import.meta.url).href, '-e', code], { env, encoding: 'utf8' }).stdout.trim();
  };
  assert.equal(seen(undefined), '[null,null]');
  assert.equal(seen('1'), '["owner-data","4999"]');
});

test('fetch to a non-loopback host is refused before it goes out', async () => {
  const guarded = (globalThis.fetch as unknown as Record<symbol, unknown>)[Symbol.for('dashed.testIsolation')];
  assert.equal(guarded, true, 'globalThis.fetch is the isolation guard');
  for (const target of [`http://${FAR_IP}:9/x`, `https://${FAR_NAME}/v1/pages`, new URL(`https://${FAR_NAME}/hook`), new Request(`https://${FAR_NAME}/r`)]) {
    await assert.rejects(
      fetch(target, { method: 'POST', body: '{}', signal: AbortSignal.timeout(3000) }),
      (err: Error) => isBlocked(err) && err.message.includes('127.0.0.1, ::1 or localhost') && !err.message.includes('/'),
    );
  }
});

test('node:http, node:https and raw sockets to a non-loopback host are refused', async () => {
  assert.ok(isBlocked(await outcome(() => http.request({ host: FAR_IP, port: 9, path: '/x', method: 'POST' }))), 'http.request');
  assert.ok(isBlocked(await outcome(() => https.request(`https://${FAR_NAME}/x`, { method: 'POST' }))), 'https.request');
  assert.ok(isBlocked(await outcome(() => net.connect({ host: FAR_IP, port: 9 }))), 'net.connect');
  assert.ok(isBlocked(await outcome(() => net.connect(9, FAR_NAME))), 'net.connect(port, host)');
  // A connect that pins its own addresses gets through only when they are loopback ones.
  assert.ok(isBlocked(await outcome(() => net.connect({ host: FAR_NAME, port: 9, lookup: pinTo(FAR_IP) as never }))), 'pinned to a far address');
  assert.ok(isBlocked(await outcome(() => net.connect({ host: 'localhost', port: 9, lookup: pinTo(FAR_IP) as never }))), 'localhost pinned to a far address');
  assert.ok(isBlocked(await outcome(() => net.connect({ host: FAR_IP, port: 9, lookup: pinTo('127.0.0.1') as never }))), 'a far address literal skips any lookup');
});

test('loopback still works: 127.0.0.1, localhost and a name pinned to 127.0.0.1', async (t) => {
  const server = http.createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(await res.text(), 'ok');
  assert.equal(await outcome(() => net.connect({ host: 'localhost', port, family: 4 })), null, 'localhost');
  assert.equal(await outcome(() => net.connect({ host: 'pinned-loop.invalid', port, lookup: pinTo('127.0.0.1') as never })), null, 'pinned to loopback');
});

test('a child Node process loads the guard too and drops keys it was handed', () => {
  const script = `const n = ${JSON.stringify(NAMES)}; console.log(JSON.stringify({ present: Object.keys(process.env).filter((k) => n.includes(k) || ${SECRET_NAME}.test(k) || ${ANTHROPIC_NAME}.test(k)), guarded: globalThis.fetch[Symbol.for('dashed.testIsolation')] === true }));`;
  // Obviously fake values: the child must drop them before any of its own code runs.
  const fake = 'fake-not-a-real-value';
  const env = {
    ...process.env,
    NOTION_TOKEN: fake,
    EXAMPLE_SERVICE_TOKEN: fake,
    EXAMPLE_ADMIN_KEY: fake,
    AIMLAPI_KEY: fake,
    EXAMPLE_PAT: fake,
    EXAMPLE_DB_PASSWORD: fake,
    ANTHROPIC_EXAMPLE_SETTING: fake,
  };
  const out = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(out.status, 0, 'the child ran');
  assert.deepEqual(JSON.parse(out.stdout.trim()), { present: [], guarded: true });
});

test('a Worker running eval code is refused (it would not load the guard); a file Worker is not', async () => {
  let worker: Worker | undefined;
  assert.throws(
    () => {
      worker = new Worker('1', { eval: true });
    },
    (err: NodeJS.ErrnoException) => err.code === 'ERR_TEST_EVAL_WORKER',
  );
  await worker?.terminate();
  const file = new Worker(new URL(`data:text/javascript,${encodeURIComponent("import { parentPort } from 'node:worker_threads'; parentPort.postMessage(globalThis.fetch[Symbol.for('dashed.testIsolation')] === true);")}`));
  const guarded = await new Promise((resolve, reject) => {
    file.once('message', resolve);
    file.once('error', reject);
  });
  await file.terminate();
  assert.equal(guarded, true, 'a file Worker loads the guard');
});

test('a named pipe on another machine is refused; a local one still works', { skip: process.platform !== 'win32' && 'Windows pipe paths' }, async (t) => {
  // A UNC pipe path would be opened over SMB. The .invalid name never resolves, so a missing guard reaches nothing real.
  for (const remote of [`\\\\${FAR_NAME}\\pipe\\dashed-check`, `//${FAR_NAME}/pipe/dashed-check`]) {
    assert.ok(isBlocked(await outcome(() => net.connect({ path: remote }))), `options path ${remote}`);
    assert.ok(isBlocked(await outcome(() => net.connect(remote))), `string path ${remote}`);
  }
  const local = `\\\\.\\pipe\\dashed-isolation-${process.pid}`;
  const server = net.createServer((s) => s.end());
  await new Promise<void>((resolve) => server.listen(local, resolve));
  t.after(() => server.close());
  assert.equal(await outcome(() => net.connect({ path: local })), null, 'a local pipe');
});
