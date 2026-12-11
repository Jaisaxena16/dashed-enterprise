import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { JsonStore } from '../server/store.ts';

test('readLines sees every line already handed to appendLine, without awaiting the writes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-store-'));
  try {
    const store = new JsonStore(dir);
    for (let i = 1; i <= 25; i++) void store.appendLine('runs/a.jsonl', { seq: i });
    const lines = await store.readLines<{ seq: number }>('runs/a.jsonl');
    assert.deepEqual(lines.map((l) => l.seq), Array.from({ length: 25 }, (_, i) => i + 1));
    assert.deepEqual(await store.readLines('runs/missing.jsonl'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
