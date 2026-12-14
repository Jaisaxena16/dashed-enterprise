// OPS-06: the audit trail. Append-only monthly JSONL files, secrets scrubbed, readable by date and kind, never pruned.
// Run: npx tsx --test tests/audit.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUDIT_KINDS, auditToCsv, auditToJsonl, createAudit, currentActor, runAs } from '../server/audit.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-audit-'));

test('events are appended to the month file, newest first on read, one line each', async () => {
  const dir = tmp();
  try {
    let t = Date.parse('2026-12-01T10:00:00Z');
    const audit = createAudit({ dir, now: () => new Date((t += 1000)) });
    audit.record('task.created', 'you', 'Task created: Ring the bank', { task: 'local-1' });
    audit.record('run.started', 'fixer', 'Run started', { run: 'r1', agent: 'fixer' }, { origin: 'manual' });
    await audit.flush();
    assert.deepEqual(audit.files(), ['2026-12.jsonl']);
    assert.equal(fs.readFileSync(path.join(dir, '2026-12.jsonl'), 'utf8').trim().split('\n').length, 2);
    const all = await audit.read();
    assert.deepEqual(all.map((e) => e.kind), ['run.started', 'task.created']);
    assert.equal(all[0].actor, 'fixer');
    assert.deepEqual(all[0].ids, { run: 'r1', agent: 'fixer' });
    assert.equal((await audit.read({ kind: 'task.created' })).length, 1);
    assert.equal((await audit.read({ limit: 1 })).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('secrets are scrubbed from the summary and the data, and names and emails are kept', async () => {
  const dir = tmp();
  try {
    const audit = createAudit({ dir });
    audit.record('settings.changed', 'you', 'Changed: token sk-ant-abcdefghijklmnopqrstuvwxyz and sam@example.com', undefined, { note: 'password: hunter2hunter2' });
    const [e] = await audit.read();
    assert.ok(!e.summary.includes('sk-ant-abcdefghijklmnopqrstuvwxyz'));
    assert.ok(e.summary.includes('sam@example.com'));
    assert.ok(!JSON.stringify(e.data).includes('hunter2hunter2'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('read filters by from and to, across month files, and a bare end date covers the whole day', async () => {
  const dir = tmp();
  try {
    const stamps = ['2026-10-31T23:00:00Z', '2026-11-15T12:00:00Z', '2026-12-02T08:00:00Z'];
    let i = 0;
    const audit = createAudit({ dir, now: () => new Date(stamps[i++]) });
    for (const s of stamps) audit.record('task.updated', 'you', `at ${s}`);
    assert.deepEqual(audit.files().length, 0, 'nothing on disk is assumed before flush');
    await audit.flush();
    assert.deepEqual(audit.files(), ['2026-10.jsonl', '2026-11.jsonl', '2026-12.jsonl']);
    assert.equal((await audit.read({ from: '2026-11-01' })).length, 2);
    assert.equal((await audit.read({ to: '2026-11-15' })).length, 2, 'the whole of 15 November counts');
    assert.equal((await audit.read({ from: '2026-11-01', to: '2026-11-30' })).length, 1);
    assert.equal((await audit.read({ from: 'nonsense' })).length, 3, 'a bad bound is ignored');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a half line from a crash is skipped and the trail is never rewritten', async () => {
  const dir = tmp();
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, '2026-12.jsonl');
    fs.writeFileSync(file, `${JSON.stringify({ ts: '2026-12-01T00:00:00.000Z', kind: 'task.created', actor: 'you', summary: 'a' })}\n{"ts":"2026-12-01T00:0`);
    const audit = createAudit({ dir });
    assert.equal((await audit.read()).length, 1);
    const before = fs.readFileSync(file, 'utf8');
    audit.record('task.deleted', 'you', 'b');
    await audit.flush();
    assert.ok(fs.readFileSync(file, 'utf8').startsWith(before), 'existing bytes are untouched');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CSV quotes cells and defuses spreadsheet formulas; JSONL is oldest first', () => {
  const events = [
    { ts: '2026-12-02T00:00:00.000Z', kind: 'task.created' as const, actor: 'you', summary: '=HYPERLINK("x")', ids: { task: 'a,b' } },
    { ts: '2026-12-01T00:00:00.000Z', kind: 'run.started' as const, actor: 'fixer', summary: 'say "hi"' },
  ];
  const csv = auditToCsv(events);
  assert.ok(csv.startsWith('ts,kind,actor,summary,ids,data\r\n'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv.includes('"say ""hi"""'));
  assert.equal(auditToJsonl(events).split('\n')[0].includes('run.started'), true);
});

test('runAs names the actor for everything inside it, and autopilot is the default outside', async () => {
  assert.equal(currentActor(), 'autopilot');
  await runAs('you', async () => {
    await new Promise((r) => setTimeout(r, 1));
    assert.equal(currentActor(), 'you');
  });
  assert.ok(AUDIT_KINDS.includes('data.recovered'));
});

test('settingsDiff names the keys that changed, shows short plain values and hides secret-like ones', async () => {
  const { settingsDiff } = await import('../server/audit.ts');
  const d = settingsDiff(
    { concurrency: 2, notifications: true, roots: ['a'], houseRulesFile: '', requestDesk: { port: 4651, slug: 'old' }, apiKeyHint: 'x' },
    { concurrency: 4, notifications: true, roots: ['a', 'b'], houseRulesFile: '', requestDesk: { port: 4651, slug: 'new' }, apiKeyHint: 'sk-ant-secretsecretsecretsecret' },
  );
  assert.deepEqual(d.keys, ['apiKeyHint', 'concurrency', 'requestDesk', 'roots']);
  assert.equal(d.changes.concurrency, 4);
  assert.equal(d.changes.apiKeyHint, '[hidden]');
  assert.equal(d.changes.roots, '2 items');
  assert.equal(d.changes.requestDesk, 'changed');
  assert.ok(!JSON.stringify(d).includes('sk-ant'));
  assert.deepEqual(settingsDiff({ a: 1 }, { a: 1 }).keys, []);
});
