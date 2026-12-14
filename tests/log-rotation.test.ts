// OPS-09: a detached Dashed no longer writes every line twice, a day's log file has a size cap, and Dashed keeps only the
// newest few settings.json.dashed-backup-* copies beside Claude Code's settings.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '../server/log.ts';
import { pruneSettingsBackups } from '../server/integrations/sessions.ts';

test('the logger writes to the daily file, and to the console only when asked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-log-'));
  const seen: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void seen.push(a.join(' '));
  try {
    createLogger({ dir, console: false }).info('quiet line');
    assert.equal(seen.length, 0, 'no console copy when not on a terminal');
    createLogger({ dir, console: true }).info('loud line');
    assert.equal(seen.length, 1);
    const day = fs.readdirSync(dir).find((n) => /^dashed-.*\.log$/.test(n)) as string;
    const text = fs.readFileSync(path.join(dir, day), 'utf8');
    assert.match(text, /quiet line/);
    assert.match(text, /loud line/);
  } finally {
    console.log = orig;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("one day's log stops growing at the cap and says so once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-logcap-'));
  try {
    const log = createLogger({ dir, console: false, maxDayBytes: 400 });
    for (let i = 0; i < 100; i++) log.info(`line number ${i} with some padding to take space`);
    const day = fs.readdirSync(dir).find((n) => /^dashed-.*\.log$/.test(n)) as string;
    const text = fs.readFileSync(path.join(dir, day), 'utf8');
    assert.ok(text.length < 700, `size ${text.length}`);
    assert.equal(text.split('size limit').length - 1, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pruneSettingsBackups keeps the newest few and only touches its own files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-sb-'));
  try {
    const settings = path.join(dir, 'settings.json');
    fs.writeFileSync(settings, '{}');
    fs.writeFileSync(path.join(dir, 'settings.json.keep-me'), 'mine');
    for (let i = 1; i <= 8; i++) fs.writeFileSync(`${settings}.dashed-backup-2026-12-0${i}T00-00-00-000Z`, '{}');
    const removed = await pruneSettingsBackups(settings, 5);
    assert.equal(removed.length, 3);
    const left = fs.readdirSync(dir).filter((n) => n.includes('dashed-backup-')).sort();
    assert.equal(left.length, 5);
    assert.ok(left[0].includes('12-04'), left[0]);
    assert.ok(fs.existsSync(path.join(dir, 'settings.json.keep-me')));
    assert.ok(fs.existsSync(settings));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
