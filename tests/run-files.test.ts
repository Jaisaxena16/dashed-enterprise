// The run file guard (server/run-files.ts): the drawer reads and reveals only plain files that sit directly
// inside the run's own output folder. Run: npx tsx --test tests/run-files.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { isPlainFileName, readRunFile, resolveRunFile, revealRunFile, RUN_FILE_MAX_BYTES } from '../server/run-files.ts';
import { HttpError } from '../server/http.ts';

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-runfiles-')));
const OUT = path.join(TMP, 'outputs', 'run-1');
const OTHER = path.join(TMP, 'outputs', 'run-2');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(OTHER, { recursive: true });
fs.writeFileSync(path.join(OUT, 'report.md'), '# Report\n\nAll good.\n');
fs.writeFileSync(path.join(OUT, 'notes v2..final.txt'), 'two dots in the middle are fine');
fs.writeFileSync(path.join(OTHER, 'secret.md'), 'from another run');
fs.writeFileSync(path.join(TMP, 'outside.txt'), 'outside every output folder');
fs.mkdirSync(path.join(OUT, 'sub'));
fs.writeFileSync(path.join(OUT, 'sub', 'inner.md'), 'nested');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function refused(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => err instanceof HttpError && err.status === status);
}

test('a plain file in the output folder is read', () => {
  const res = readRunFile(OUT, 'report.md');
  assert.equal(res.name, 'report.md');
  assert.match(res.content, /All good/);
  assert.equal(readRunFile(OUT, 'notes v2..final.txt').content, 'two dots in the middle are fine');
});

test('names with folders, dots, drive letters or device names are refused before touching the disk', () => {
  for (const bad of ['../outside.txt', '..\\outside.txt', '..', '.', '...', 'sub/inner.md', 'sub\\inner.md', `${TMP}\\outside.txt`, 'C:outside.txt', 'NUL', 'con.md', 'a\u0000b.md', '', ' report.md', 'a?.md']) {
    assert.equal(isPlainFileName(bad), false, `${JSON.stringify(bad)} is not a plain name`);
    refused(() => resolveRunFile(OUT, bad), 400);
  }
  refused(() => resolveRunFile(OUT, 42), 400);
  refused(() => resolveRunFile(OUT, undefined), 400);
});

test('another run, a missing file and a folder are refused', () => {
  refused(() => resolveRunFile(OUT, 'secret.md'), 404);
  refused(() => resolveRunFile(OUT, 'sub'), 400);
  refused(() => resolveRunFile(path.join(TMP, 'outputs', 'run-missing'), 'report.md'), 404);
});

test('a symlink inside the output folder that points outside is refused', (t) => {
  const link = path.join(OUT, 'link.txt');
  try {
    fs.symlinkSync(path.join(TMP, 'outside.txt'), link, 'file');
  } catch (err) {
    // Windows without Developer Mode cannot create symlinks; the hard link and junction cases still run.
    t.skip(`symlinks are not allowed here (${(err as NodeJS.ErrnoException).code})`);
    return;
  }
  refused(() => resolveRunFile(OUT, 'link.txt'), 403);
  refused(() => revealRunFile(OUT, 'link.txt', () => assert.fail('explorer must not start')), 403);
});

test('a hard link to a file outside the output folder is refused', () => {
  const link = path.join(OUT, 'hard.txt');
  fs.linkSync(path.join(TMP, 'outside.txt'), link);
  refused(() => resolveRunFile(OUT, 'hard.txt'), 403);
});

test('a junction folder inside the output folder does not open a way out', () => {
  const junction = path.join(OUT, 'jn');
  fs.symlinkSync(TMP, junction, 'junction');
  refused(() => resolveRunFile(OUT, 'jn'), 403);
  refused(() => resolveRunFile(OUT, 'jn\\outside.txt'), 400);
});

test('a file over the size limit is not read', () => {
  fs.writeFileSync(path.join(OUT, 'big.txt'), Buffer.alloc(RUN_FILE_MAX_BYTES + 1, 65));
  refused(() => readRunFile(OUT, 'big.txt'), 413);
});

test('reveal starts only explorer.exe with /select and the guarded path, never the file itself', () => {
  const calls: { cmd: string; args: readonly string[]; verbatim?: boolean }[] = [];
  const fake = ((cmd: string, args: readonly string[], opts: { windowsVerbatimArguments?: boolean }) => {
    calls.push({ cmd, args, verbatim: opts.windowsVerbatimArguments });
    return { on() {}, unref() {} };
  }) as unknown as Parameters<typeof revealRunFile>[2];
  const file = revealRunFile(OUT, 'report.md', fake, 'win32');
  assert.equal(calls.length, 1);
  assert.match(calls[0].cmd, /explorer\.exe$/i);
  assert.deepEqual(calls[0].args, [`/select,"${file}"`]);
  assert.equal(calls[0].verbatim, true);
  refused(() => revealRunFile(OUT, '../outside.txt', fake, 'win32'), 400);
  assert.equal(calls.length, 1, 'a refused name never starts Explorer');
});

test('reveal on Mac uses open -R and on Linux opens the folder, both with the guarded path', () => {
  const calls: { cmd: string; args: readonly string[] }[] = [];
  const fake = ((cmd: string, args: readonly string[]) => {
    calls.push({ cmd, args });
    return { on() {}, unref() {} };
  }) as unknown as Parameters<typeof revealRunFile>[2];
  const mac = revealRunFile(OUT, 'report.md', fake, 'darwin');
  assert.deepEqual(calls[0], { cmd: 'open', args: ['-R', mac] });
  revealRunFile(OUT, 'report.md', fake, 'linux');
  assert.equal(calls[1].cmd, 'xdg-open');
  assert.deepEqual(calls[1].args, [path.posix.dirname(mac)]); // the file name is cut at the last / (a Windows temp path has none, so this host gives a dot)
  refused(() => revealRunFile(OUT, '../outside.txt', fake, 'darwin'), 400);
  assert.equal(calls.length, 2);
});
