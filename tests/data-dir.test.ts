// The data folder per port and per OS (server/paths.ts): the default port uses dashed-app, a second copy never shares it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { appDataDir, dataDirFor } from '../server/paths.ts';
import { PORT_DEFAULT } from '../shared/api.ts';

test('the default port is 4650', () => {
  assert.equal(PORT_DEFAULT, 4650);
});

test('the default port uses the dashed-app folder and any other port gets its own', () => {
  const base = path.join('C:', 'Local');
  assert.equal(dataDirFor(base, 4650), path.join(base, 'dashed-app'));
  assert.equal(dataDirFor(base, 4747), path.join(base, 'dashed-app-4747'));
  assert.notEqual(dataDirFor(base, 4747), dataDirFor(base, 4650));
});

test('appDataDir picks the right base folder for each OS', () => {
  const w = path.win32.join;
  assert.equal(appDataDir(4650, 'win32', { LOCALAPPDATA: w('C:', 'Users', 'a', 'AppData', 'Local') }, w('C:', 'Users', 'a')), w('C:', 'Users', 'a', 'AppData', 'Local', 'dashed-app'));
  assert.equal(appDataDir(4650, 'win32', {}, w('C:', 'Users', 'a')), w('C:', 'Users', 'a', 'AppData', 'Local', 'dashed-app'));
  assert.equal(appDataDir(4650, 'darwin', {}, '/Users/a'), '/Users/a/Library/Application Support/dashed-app');
  assert.equal(appDataDir(4650, 'linux', {}, '/home/a'), '/home/a/.local/share/dashed-app');
  assert.equal(appDataDir(4650, 'linux', { XDG_DATA_HOME: '/data' }, '/home/a'), '/data/dashed-app');
  assert.equal(appDataDir(4700, 'linux', {}, '/home/a'), '/home/a/.local/share/dashed-app-4700');
});

test('a relative XDG_DATA_HOME is ignored', () => {
  assert.equal(appDataDir(4650, 'linux', { XDG_DATA_HOME: 'relative/dir' }, '/home/a'), '/home/a/.local/share/dashed-app');
});

test('DASHED_DATA_DIR (a full path) replaces the whole folder; a relative one is ignored', () => {
  assert.equal(appDataDir(4650, 'linux', { DASHED_DATA_DIR: '/scratch/d' }, '/home/a'), '/scratch/d');
  assert.equal(appDataDir(4750, 'linux', { DASHED_DATA_DIR: '/scratch/d' }, '/home/a'), '/scratch/d');
  assert.equal(appDataDir(4650, 'win32', { DASHED_DATA_DIR: 'D:\\scratch\\d' }, 'C:\\Users\\a'), 'D:\\scratch\\d');
  assert.equal(appDataDir(4650, 'linux', { DASHED_DATA_DIR: 'relative/d' }, '/home/a'), '/home/a/.local/share/dashed-app');
});
