// Data recovery notices name each store in plain words, never by its file name ("your spend-ledger").
// Run: npx tsx --test tests/store-labels.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { labelFor } from '../server/store.ts';

/** Every store name the server reads or writes through JsonStore, found in the source so a new store cannot be missed. */
function storeNames(): string[] {
  const names = new Set<string>();
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts')) {
        const src = fs.readFileSync(p, 'utf8');
        const consts = new Map<string, string>();
        for (const m of src.matchAll(/const ([A-Z_]+) = '([A-Za-z0-9-]+)';/g)) consts.set(m[1], m[2]);
        for (const m of src.matchAll(/store\.(?:read|write)(?:<[^(]*>)?\(\s*(?:'([A-Za-z0-9-]+)'|([A-Z_]+)\b)/g)) {
          const name = m[1] ?? consts.get(m[2]);
          if (name) names.add(name);
        }
      }
    }
  };
  walk(path.resolve(import.meta.dirname, '../server'));
  return [...names].sort();
}

test('every store the server uses has a plain label', () => {
  const names = storeNames();
  assert.ok(names.includes('requests') && names.includes('spend-ledger') && names.includes('schedules'), names.join(', '));
  for (const name of names) {
    const label = labelFor(name);
    assert.ok(label === name ? /^[a-z]+$/.test(name) : true, `${name} has no label`);
    assert.doesNotMatch(label, /[A-Z]{2,}|_|-ledger|-state|-runs|-jobs|-meta|-copies|-starts|-sessions|chainRuns/, `${name} reads as a file name: ${label}`);
  }
});

test('the names from the review read as plain words', () => {
  assert.equal(labelFor('requests'), 'requests');
  assert.equal(labelFor('spend-ledger'), 'spending record');
  assert.equal(labelFor('schedules'), 'schedules');
  assert.equal(labelFor('results'), 'task results');
  assert.equal(labelFor('held-runs'), 'runs waiting to start');
  assert.equal(labelFor('chainRuns'), 'chain history');
});
