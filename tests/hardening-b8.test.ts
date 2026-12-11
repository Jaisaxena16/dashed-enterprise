// B8 fix round 1, the server side: agents never see Dashed's own settings, and the settings.json backup is private.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeEnv, sdkEnv } from '../server/agents/sdk-env.ts';
import { createSessionsWith } from '../server/integrations/sessions.ts';

test('sdkEnv and claudeEnv strip DASHED_DATA_DIR, DASHED_PORT and DASHED_FAKE_RUNNER, in any letter case, and keep other names', () => {
  const source = { PATH: '/bin', DASHED_DATA_DIR: '/x', DASHED_PORT: '4750', DASHED_FAKE_RUNNER: '1', dashed_port: '1', DASHED_NO_OPEN: '1', MY_OWN: 'kept' };
  for (const env of [sdkEnv(source), claudeEnv(source, { billing: 'subscription' })]) {
    for (const k of ['DASHED_DATA_DIR', 'DASHED_PORT', 'DASHED_FAKE_RUNNER', 'dashed_port']) assert.equal(env[k], undefined, k);
    assert.equal(env.MY_OWN, 'kept');
    assert.equal(env.PATH, '/bin');
  }
});

test('the settings.json backup is written private (0600 on Mac and Linux)', { skip: process.platform === 'win32' && 'Windows has no file modes' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-bk-'));
  try {
    const settingsFile = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ model: 'x' }), { mode: 0o644 });
    const noop = () => undefined;
    const sessions = createSessionsWith(
      { store: undefined as never, bus: { on: noop } as never, log: { info: noop, warn: noop, error: noop, debug: noop } as never, settings: (() => ({})) as never, raiseNeed: noop as never, hookToken: '' },
      { settingsFile, hookTokenFile: path.join(dir, 'hook.token') },
    );
    await sessions.installHook();
    const backups = fs.readdirSync(dir).filter((n) => n.includes('.dashed-backup-'));
    assert.equal(backups.length, 1);
    assert.equal(fs.statSync(path.join(dir, backups[0])).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
