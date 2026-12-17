import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENV_FILE_NAMES, fillUserEnv, isOwnerOnly, parseEnvFile, parseRegQuery, readEnvFile } from '../server/user-env.ts';
import type { EnvFileFs } from '../server/user-env.ts';

test('parseRegQuery reads a REG_SZ value and ignores other names', () => {
  const out = '\r\nHKEY_CURRENT_USER\\Environment\r\n    EXAMPLE_NAME    REG_SZ    abc123\r\n\r\n';
  assert.equal(parseRegQuery(out, 'EXAMPLE_NAME'), 'abc123');
  assert.equal(parseRegQuery(out, 'NOTION_TOKEN'), '');
});

test('fillUserEnv on Windows never overwrites a set value', () => {
  const env: NodeJS.ProcessEnv = { NOTION_TOKEN: 'kept' };
  assert.deepEqual(fillUserEnv(env, 'win32'), []);
  assert.equal(env.NOTION_TOKEN, 'kept');
});

test('a test server (fake runner) never takes keys from the registry or the env file', () => {
  // Test servers delete NOTION_TOKEN on purpose; filling it back would connect a throwaway server to a real Notion
  // workspace. Only names are compared, so a failure never prints a secret.
  // An owner-only env file that does hold a token, so the Mac and Linux path would fill it without the guard.
  const envFile: EnvFileFs = {
    lstatSync: () => ({ mode: 0o100600, uid: 501, isFile: () => true, isSymbolicLink: () => false }),
    readFileSync: () => 'NOTION_TOKEN=from-the-file\n',
  };
  for (const platform of ['win32', 'linux']) {
    const env: NodeJS.ProcessEnv = { DASHED_FAKE_RUNNER: '1' };
    const opts = { dataDir: path.join(os.tmpdir(), 'dashed-fake'), fs: envFile, uid: 501 };
    assert.deepEqual(fillUserEnv(env, platform, opts), [], platform);
    assert.deepEqual(Object.keys(env), ['DASHED_FAKE_RUNNER'], platform);
  }
});

test('no process under npm test (DASHED_TEST_ISOLATION) takes keys from the registry or the env file', () => {
  // tests/helpers/isolation.mjs sets the marker in every test process and its children. Names only, never values.
  const envFile: EnvFileFs = {
    lstatSync: () => ({ mode: 0o100600, uid: 501, isFile: () => true, isSymbolicLink: () => false }),
    readFileSync: () => 'NOTION_TOKEN=from-the-file\n',
  };
  for (const platform of ['win32', 'linux']) {
    const env: NodeJS.ProcessEnv = { DASHED_TEST_ISOLATION: '1' };
    const opts = { dataDir: path.join(os.tmpdir(), 'dashed-fake'), fs: envFile, uid: 501 };
    assert.deepEqual(fillUserEnv(env, platform, opts), [], platform);
    assert.deepEqual(Object.keys(env), ['DASHED_TEST_ISOLATION'], platform);
  }
});

test('parseEnvFile: KEY=VALUE lines, comments, export, quotes', () => {
  const text = '# a comment\n\nNOTION_TOKEN=abc\nexport ANTHROPIC_API_KEY="sk-1"\nOTHER=\'x y\'\nbad line\n  SPACED = value  \r\n';
  assert.deepEqual(parseEnvFile(text), { NOTION_TOKEN: 'abc', ANTHROPIC_API_KEY: 'sk-1', OTHER: 'x y', SPACED: 'value' });
});

test('isOwnerOnly: 0600 or stricter only', () => {
  for (const ok of [0o600, 0o400, 0o100600, 0o100400]) assert.equal(isOwnerOnly(ok), true, ok.toString(8));
  for (const bad of [0o644, 0o660, 0o604, 0o640, 0o700, 0o755, 0o666, 0o100644]) assert.equal(isOwnerOnly(bad), false, bad.toString(8));
});

function fakeFs(mode: number, uid: number, text: string): EnvFileFs {
  return { lstatSync: () => ({ mode, uid, isFile: () => true, isSymbolicLink: () => false }), readFileSync: () => text };
}
const FILE = 'NOTION_TOKEN=ntn-test\nANTHROPIC_API_KEY=sk-test\nPATH=/evil\nHOME=/evil\n';

test('Mac and Linux read <dataDir>/env when it is 0600 and theirs, and only the accepted names', () => {
  for (const platform of ['darwin', 'linux']) {
    const env: NodeJS.ProcessEnv = {};
    const warnings: string[] = [];
    const filled = fillUserEnv(env, platform, { dataDir: '/data', fs: fakeFs(0o100600, 501, FILE), uid: 501, warn: (m) => warnings.push(m) });
    assert.deepEqual(filled.sort(), ['ANTHROPIC_API_KEY', 'NOTION_TOKEN']);
    assert.equal(env.NOTION_TOKEN, 'ntn-test');
    assert.equal(env.PATH, undefined, 'a name that is not on the list is never set');
    assert.equal(env.HOME, undefined);
    assert.deepEqual(warnings, []);
  }
});

test('a loose env file is skipped with a warning that says how to fix it', () => {
  for (const mode of [0o100644, 0o100660, 0o100604]) {
    const env: NodeJS.ProcessEnv = {};
    const warnings: string[] = [];
    assert.deepEqual(fillUserEnv(env, 'linux', { dataDir: '/data', fs: fakeFs(mode, 501, FILE), uid: 501, warn: (m) => warnings.push(m) }), []);
    assert.deepEqual(env, {});
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /chmod 600/);
  }
});

test('an env file that belongs to another user is skipped', () => {
  const env: NodeJS.ProcessEnv = {};
  const warnings: string[] = [];
  assert.deepEqual(fillUserEnv(env, 'darwin', { dataDir: '/data', fs: fakeFs(0o100600, 0, FILE), uid: 501, warn: (m) => warnings.push(m) }), []);
  assert.match(warnings[0], /different user/);
});

test('a symlinked env file is refused, never followed', () => {
  const link: EnvFileFs = { lstatSync: () => ({ mode: 0o120777, uid: 501, isFile: () => false, isSymbolicLink: () => true }), readFileSync: () => FILE };
  const env: NodeJS.ProcessEnv = {};
  const warnings: string[] = [];
  assert.deepEqual(fillUserEnv(env, 'linux', { dataDir: '/data', fs: link, uid: 501, warn: (m) => warnings.push(m) }), []);
  assert.deepEqual(env, {});
  assert.match(warnings[0], /link/);
});

test('a missing env file is silent, and a set value is never overwritten', () => {
  const noFile: EnvFileFs = {
    lstatSync: () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    readFileSync: () => '',
  };
  const warnings: string[] = [];
  assert.deepEqual(readEnvFile({ dataDir: '/data', fs: noFile, warn: (m) => warnings.push(m) }), {});
  assert.deepEqual(warnings, []);
  const env: NodeJS.ProcessEnv = { NOTION_TOKEN: 'kept' };
  fillUserEnv(env, 'linux', { dataDir: '/data', fs: fakeFs(0o100600, 1, FILE), uid: 1 });
  assert.equal(env.NOTION_TOKEN, 'kept');
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-test');
  assert.deepEqual([...ENV_FILE_NAMES], ['NOTION_TOKEN', 'ANTHROPIC_API_KEY']);
});

test('a real file on this computer: mode 0600 is read, 0644 is skipped', { skip: process.platform === 'win32' && 'Windows has no posix file modes; the mode check is covered above with a fake file system' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-env-'));
  try {
    const file = path.join(dir, 'env');
    fs.writeFileSync(file, FILE, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    assert.equal(readEnvFile({ dataDir: dir, warn: () => {} }).NOTION_TOKEN, 'ntn-test');
    fs.chmodSync(file, 0o644);
    const warnings: string[] = [];
    assert.deepEqual(readEnvFile({ dataDir: dir, warn: (m) => warnings.push(m) }), {});
    assert.equal(warnings.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
