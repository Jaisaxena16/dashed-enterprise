// Daily log files are kept for 30 days; older ones are removed, and nothing else in the folder is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOG_KEEP_DAYS, sweepLogs } from '../server/log.ts';

test('daily log files older than 30 days are removed, newer ones and other files stay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-logs-'));
  try {
    for (const name of ['dashed-2026-10-01.log', 'dashed-2026-11-10.log', 'dashed-2026-11-11.log', 'dashed-2026-12-10.log', 'server.log', 'notes.txt', 'dashed-old.log']) {
      fs.writeFileSync(path.join(dir, name), 'x');
    }
    assert.equal(LOG_KEEP_DAYS, 30);
    const removed = sweepLogs(dir, new Date('2026-12-11T09:00:00Z'));
    assert.deepEqual(removed.sort(), ['dashed-2026-10-01.log', 'dashed-2026-11-10.log']);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['dashed-2026-11-11.log', 'dashed-2026-12-10.log', 'dashed-old.log', 'notes.txt', 'server.log']);
    assert.deepEqual(sweepLogs(path.join(dir, 'missing')), [], 'a missing folder is not an error');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
