// server/paths.ts: how a typed path is read and compared on each OS. The platform is injected, so a Windows machine
// covers Mac and Linux. canonical() itself uses the real file system of the machine running the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonical, ensurePrivateDir, normalizePathInput, pathInside, sameOrInside } from '../server/paths.ts';

test('normalizePathInput: posix paths are never rewritten, so /a/b stays /a/b', () => {
  for (const platform of ['darwin', 'linux'] as const) {
    assert.equal(normalizePathInput('/a/b', platform), '/a/b');
    assert.equal(normalizePathInput('/c/Users/x', platform), '/c/Users/x', 'no drive letter on a posix machine');
    assert.equal(normalizePathInput('"/Users/a/my folder"', platform), '/Users/a/my folder');
    assert.equal(normalizePathInput('~/work', platform, '/Users/a'), '/Users/a/work');
    assert.equal(normalizePathInput('  /x  ', platform), '/x');
  }
});

test('normalizePathInput: Windows turns the Git Bash form into a drive path', () => {
  assert.equal(normalizePathInput('/c/Users/x', 'win32'), 'c:/Users/x');
  assert.equal(normalizePathInput('/D/work', 'win32'), 'D:/work');
  assert.equal(normalizePathInput('"C:\\Users\\x"', 'win32'), 'C:\\Users\\x');
  assert.equal(normalizePathInput('~/work', 'win32', 'C:\\Users\\a'), 'C:\\Users\\a\\work');
  assert.equal(normalizePathInput('/ab/c', 'win32'), '/ab/c', 'two letters is not a drive');
});

test('pathInside: Windows and Mac ignore case, Linux does not', () => {
  assert.equal(pathInside('C:\\Work\\App\\src', 'c:\\work\\app', 'win32'), true);
  assert.equal(pathInside('C:\\Work\\App', 'C:\\Work\\App', 'win32'), true);
  assert.equal(pathInside('C:\\Work\\Apple', 'C:\\Work\\App', 'win32'), false, 'a longer name is not inside');
  assert.equal(pathInside('/Users/a/Work/App/src', '/users/a/work', 'darwin'), true);
  assert.equal(pathInside('/Users/a/Work/App/src', '/users/a/work', 'linux'), false, 'Linux file names are case-sensitive');
  assert.equal(pathInside('/home/a/work/app', '/home/a/work', 'linux'), true);
  assert.equal(pathInside('/home/a/workshop', '/home/a/work', 'linux'), false);
  assert.equal(pathInside('/a/b', '/a/b', 'linux'), true);
  assert.equal(pathInside('/a/b/c', '/', 'linux'), true);
  assert.equal(pathInside('/elsewhere', '/a/b', 'linux'), false);
});

test('pathInside: a child folder whose name starts with two dots is inside, a real parent step is not', () => {
  assert.equal(pathInside('/home/a/work/..x', '/home/a/work', 'linux'), true);
  assert.equal(pathInside('/home/a/work/..x/y', '/home/a/work', 'linux'), true);
  assert.equal(pathInside('C:\\Work\\..x', 'C:\\Work', 'win32'), true);
  assert.equal(pathInside('C:\\Work\\..\\x', 'C:\\Work', 'win32'), false);
  assert.equal(pathInside('/home/a', '/home/a/work', 'linux'), false);
  assert.equal(pathInside('/home/a/other', '/home/a/work', 'linux'), false);
});

test('ensurePrivateDir makes the data folder owner-only on Mac and Linux', { skip: process.platform === 'win32' && 'Windows has no posix modes' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-priv-'));
  try {
    const fresh = path.join(tmp, 'fresh', 'dashed-app');
    ensurePrivateDir(fresh);
    assert.equal(fs.statSync(fresh).mode & 0o777, 0o700);
    const old = path.join(tmp, 'old');
    fs.mkdirSync(old, { mode: 0o755 });
    fs.chmodSync(old, 0o755);
    ensurePrivateDir(old);
    assert.equal(fs.statSync(old).mode & 0o777, 0o700, 'an existing folder is tightened');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('canonical and sameOrInside on this computer', () => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-paths-')));
  try {
    const sub = path.join(tmp, 'a', 'b');
    fs.mkdirSync(sub, { recursive: true });
    assert.equal(canonical(sub), sub);
    assert.equal(canonical(path.join(tmp, 'a', '..', 'a', 'b')), sub);
    assert.equal(canonical(path.join(sub, 'not-made-yet.txt')), path.join(sub, 'not-made-yet.txt'), 'a planned file resolves through its parent');
    assert.equal(sameOrInside(sub, tmp), true);
    assert.equal(sameOrInside(tmp, sub), false);
    assert.equal(sameOrInside(path.join(tmp, 'a', '..', '..'), tmp), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a symlink that points outside the root is judged by where it leads', { skip: process.platform === 'win32' && 'creating symlinks needs rights on Windows; junctions are covered in the VS Code test' }, () => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-paths-')));
  try {
    const root = path.join(tmp, 'root');
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, 'link'));
    assert.equal(sameOrInside(path.join(root, 'link'), root), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
