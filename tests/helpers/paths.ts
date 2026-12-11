// Absolute paths for test fixtures that are never created on disk: a Run's folder, a project root, a source file.
// They sit under the temp folder, so they are absolute on every OS (a drive path on Windows, a root path on Mac and Linux).
import os from 'node:os';
import path from 'node:path';

const FIXTURE_ROOT = path.join(os.tmpdir(), 'dashed-fixture');

/** `fx('projects', 'a')` is an absolute path to a folder that does not exist. */
export function fx(...parts: string[]): string {
  return path.join(FIXTURE_ROOT, ...parts);
}

/** The root of the drive or file system the temp folder is on (C:\ on Windows, / elsewhere). */
export const FS_ROOT = path.parse(os.tmpdir()).root;

/** Sets the environment variables that decide Dashed's data folder, then returns that folder's parent (its "app data" base). */
export function isolateAppData(tmp: string): string {
  const base = process.platform === 'darwin' ? path.join(tmp, 'home', 'Library', 'Application Support') : path.join(tmp, 'localappdata');
  process.env.LOCALAPPDATA = path.join(tmp, 'localappdata');
  process.env.XDG_DATA_HOME = path.join(tmp, 'localappdata');
  if (process.platform === 'darwin') process.env.HOME = path.join(tmp, 'home');
  return base;
}
