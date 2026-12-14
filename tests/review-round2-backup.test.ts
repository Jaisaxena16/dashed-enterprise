// Review round 2 (I2, M2 to M7): restore keeps the live audit trail, rejects token names, names where the old data went,
// cleans half-finished backups, does not copy uploads ten times, and the audit download is complete.
// Run: npx tsx --test tests/review-round2-backup.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAudit } from '../server/audit.ts';
import { createBackup, pruneBackups, restoreBackup, verifyBackup } from '../server/backup.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-r2b-'));
const write = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function seed() {
  const root = tmp();
  const data = path.join(root, 'data');
  write(data, 'tasks-local.json', '{"tasks":[]}');
  write(data, 'audit/2026-12.jsonl', '{"ts":"2026-12-01T00:00:00.000Z","kind":"task.created","actor":"you","summary":"one"}\n');
  return { root, data, backups: path.join(root, 'backups') };
}

test('I2: restore keeps the audit trail written since the backup and adds a data.restored line', async () => {
  const s = seed();
  try {
    const made = await createBackup(s.data, s.backups, { version: '1.1.0' });
    fs.appendFileSync(path.join(s.data, 'audit', '2026-12.jsonl'), '{"ts":"2026-12-02T00:00:00.000Z","kind":"task.created","actor":"you","summary":"two"}\n');
    write(s.data, 'tasks-local.json', '{"tasks":["later"]}');
    const out = await restoreBackup(s.data, made.dir, { now: new Date('2026-12-03T00:00:00Z') });
    assert.equal(fs.readFileSync(path.join(s.data, 'tasks-local.json'), 'utf8'), '{"tasks":[]}');
    const lines = fs.readFileSync(path.join(s.data, 'audit', '2026-12.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.slice(0, 2).map((l) => l.summary), ['one', 'two'], 'nothing written after the backup is lost');
    const last = lines[lines.length - 1];
    assert.equal(last.kind, 'data.restored');
    assert.equal(last.actor, 'you');
    assert.equal(last.ids.backup, made.name);
    assert.ok(String(last.ids.beforeRestore).includes('before-restore'));
    assert.match(last.summary, /activity log was kept in place/i, 'says the live log is not in the before-restore folder');
    assert.equal(fs.existsSync(path.join(out.movedTo as string, 'audit')), false, 'it moved, it was not copied');
    assert.ok(out.movedTo);
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test('M2: a manifest that lists a token or a pid file is refused', async () => {
  const s = seed();
  try {
    const made = await createBackup(s.data, s.backups, { version: '1.1.0' });
    for (const bad of ['session.token', 'hook.token', 'pid', 'launch.url', 'request-desk.slug', 'audit/x.token']) {
      write(made.dir, bad, 'planted');
      const m = JSON.parse(fs.readFileSync(path.join(made.dir, 'manifest.json'), 'utf8'));
      m.files.push({ path: bad, bytes: 7, sha256: sha('planted') });
      fs.writeFileSync(path.join(made.dir, 'manifest.json'), JSON.stringify(m));
      const checked = await verifyBackup(made.dir);
      assert.equal(checked.ok, false, bad);
      assert.match(checked.problems.join(' '), /not allowed/i);
      m.files.pop();
      fs.writeFileSync(path.join(made.dir, 'manifest.json'), JSON.stringify(m));
    }
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test('M3: when the copy fails part way, the old data is put back and the error says where it is', async () => {
  const s = seed();
  try {
    const made = await createBackup(s.data, s.backups, { version: '1.1.0' });
    await assert.rejects(
      () =>
        restoreBackup(s.data, made.dir, {
          copyFileSync: () => {
            throw new Error('disk full');
          },
        }),
      /disk full/,
    );
    assert.equal(fs.readFileSync(path.join(s.data, 'tasks-local.json'), 'utf8'), '{"tasks":[]}');
    // And when even the clean-up fails, the message names the folder that holds the old data.
    write(s.data, 'tasks-local.json', '{"tasks":["keep me"]}');
    await assert.rejects(
      () =>
        restoreBackup(s.data, made.dir, {
          copyFileSync: () => {
            throw new Error('disk full');
          },
          rmSync: () => {
            throw new Error('file locked');
          },
        }),
      (err: Error) => /before-restore/.test(err.message) && /disk full/.test(err.message),
    );
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test('M4: a backup that fails part way leaves no half folder, and old manifest-less folders are pruned', async () => {
  const s = seed();
  try {
    write(s.data, 'needs.json', '[]');
    let n = 0;
    await assert.rejects(() =>
      createBackup(s.data, s.backups, {
        version: '1.1.0',
        copyFile: async (from, to) => {
          if (++n === 2) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          await fs.promises.copyFile(from, to);
        },
      }),
    );
    assert.deepEqual(fs.readdirSync(s.backups).filter((x) => x.startsWith('dashed-backup-')), []);
    // A leftover from a crash: no manifest, older than an hour.
    const stale = path.join(s.backups, 'dashed-backup-2026-01-01T00-00-00-000Z');
    const fresh = path.join(s.backups, 'dashed-backup-2026-01-02T00-00-00-000Z');
    for (const d of [stale, fresh]) write(d, 'tasks-local.json', 'x');
    const old = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(stale, old, old);
    pruneBackups(s.backups, 10);
    assert.equal(fs.existsSync(stale), false, 'the old unfinished folder is removed');
    assert.equal(fs.existsSync(fresh), true, 'a folder that may still be being written is left alone');
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test('M5: an upload that has not changed is linked to the earlier backup, not copied again', async () => {
  const s = seed();
  try {
    write(s.data, 'uploads/big.bin', 'x'.repeat(5000));
    const a = await createBackup(s.data, s.backups, { version: '1.1.0', now: new Date('2026-12-01T00:00:00Z') });
    const b = await createBackup(s.data, s.backups, { version: '1.1.0', now: new Date('2026-12-02T00:00:00Z') });
    const fa = path.join(a.dir, 'uploads', 'big.bin');
    const fb = path.join(b.dir, 'uploads', 'big.bin');
    assert.equal(fs.statSync(fa).ino, fs.statSync(fb).ino, 'the same stored file');
    assert.equal(b.manifest.files.find((f) => f.path === 'uploads/big.bin')?.bytes, 5000);
    // Removing the older backup keeps the newer one whole.
    fs.rmSync(a.dir, { recursive: true });
    assert.equal(fs.readFileSync(fb, 'utf8').length, 5000);
    assert.equal((await verifyBackup(b.dir)).ok, true);
    // Files that change in place (the audit trail) are always real copies.
    assert.notEqual(fs.statSync(path.join(b.dir, 'audit', '2026-12.jsonl')).ino, fs.statSync(path.join(s.data, 'audit', '2026-12.jsonl')).ino);
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test('M6: asking for everything returns every event, past the 10,000 default ceiling', async () => {
  const root = tmp();
  try {
    const dir = path.join(root, 'audit');
    fs.mkdirSync(dir);
    const lines: string[] = [];
    for (let i = 0; i < 10_050; i++) lines.push(JSON.stringify({ ts: new Date(Date.UTC(2026, 11, 1, 0, 0, 0, i)).toISOString(), kind: 'task.created', actor: 'you', summary: `n${i}` }));
    fs.writeFileSync(path.join(dir, '2026-12.jsonl'), `${lines.join('\n')}\n`);
    const audit = createAudit({ dir });
    assert.equal((await audit.read({ limit: 99_999 })).length, 10_000);
    assert.equal((await audit.read({ all: true })).length, 10_050);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
