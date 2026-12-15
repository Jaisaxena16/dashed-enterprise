// Uninstall --delete-data removes a custom data folder entry by name (scripts/dashed-lib.mjs DATA_ENTRIES). This test reads
// the server's own source for every file name it writes in the data folder and fails when one is missing from that list, so
// a new store can never be left behind (the alerts store holds webhook addresses, the projects folder holds the owner's notes).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
// @ts-expect-error plain .mjs without types
import { DATA_ENTRIES, deletionPlan } from '../scripts/dashed-lib.mjs';
import { SKIP_NAMES } from '../server/backup.ts';

const ROOT = path.resolve(import.meta.dirname, '..', 'server');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));
}

/** Every top-level name in the data folder the server source mentions. */
function storeNames(): Map<string, string> {
  const found = new Map<string, string>();
  const add = (name: string, file: string) => found.set(name, path.relative(ROOT, file));
  for (const file of sources(ROOT)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bstore\.(?:read|write)(?:<[^()]*>)?\(\s*'([a-zA-Z0-9-]+)'/g)) add(`${m[1]}.json`, file);
    for (const m of text.matchAll(/\b(?:[A-Z_]*STORE|LEDGER|[A-Z_]*_FILE)\s*=\s*'([a-zA-Z0-9.-]+)'/g)) add(m[1].endsWith('.json') ? m[1] : `${m[1]}.json`, file);
    for (const m of text.matchAll(/\bdataPath\(\s*'([a-zA-Z0-9.-]+)'\s*\)/g)) add(m[1], file);
  }
  return found;
}

test('every store the server writes is on the uninstall list', () => {
  const names = storeNames();
  assert.ok(names.size > 20, `the scan found only ${names.size} names, so the patterns need updating`);
  for (const must of ['alerts.json', 'held-runs.json', 'spend-ledger.json', 'reports.json', 'results.json', 'scheduler.lock', 'projects']) assert.ok(names.has(must), `the scan missed ${must}`);
  const missing = [...names].filter(([n]) => !DATA_ENTRIES.includes(n)).map(([n, f]) => `${n} (${f})`);
  assert.deepEqual(missing, [], `Add these to DATA_ENTRIES in scripts/dashed-lib.mjs: ${missing.join(', ')}`);
});

test('a custom data folder loses the new stores and the projects folder', () => {
  const have = ['alerts.json', 'alerts.json.bak', 'held-runs.json', 'spend-ledger.json', 'reports.json', 'results.json', 'scheduler.lock', 'projects', 'notes.txt'];
  const plan = deletionPlan(path.join(path.parse(process.cwd()).root, 'custom-data'), { home: path.join(path.parse(process.cwd()).root, 'home'), repo: process.cwd(), list: () => have });
  assert.equal(plan.ok, true);
  assert.deepEqual([...plan.names].sort(), have.filter((n) => n !== 'notes.txt').sort());
});

test('the scheduler lock is never put in a backup', () => {
  assert.ok(SKIP_NAMES.has('scheduler.lock'));
});
