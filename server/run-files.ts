// Reading and revealing the files a run wrote. Every path comes from a file NAME the browser sends, so the
// guard is strict: one plain name (no folders, no "..", no device names), a regular file (never a symlink,
// junction or hard link to something else) whose real path sits directly inside that run's own output folder.
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { HttpError } from './http.ts';
import { pathsAreCaseInsensitive, revealFile, type SpawnFn } from './platform.ts';

/** Largest file the drawer will show inline. */
export const RUN_FILE_MAX_BYTES = 1_000_000;

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** True for a single, ordinary file name: no separators, no "." or "..", no control characters or device names. */
export function isPlainFileName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  if (!name || name.length > 255 || name !== name.trim()) return false;
  if (name === '.' || name === '..' || /^\.+$/.test(name)) return false;
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) return false;
  if (WINDOWS_DEVICE.test(name)) return false;
  return path.basename(name) === name;
}

/**
 * The real path of `name` inside `outputDir`, or an HttpError. Refuses anything that is not a plain name, a
 * missing file, a folder, a symlink or junction, a hard link with other names, and any path whose real
 * location is not directly inside the real output folder.
 */
export function resolveRunFile(outputDir: string, name: unknown): string {
  if (!isPlainFileName(name)) throw new HttpError(400, 'That is not a file name Dashed can open.');
  let realDir: string;
  try {
    realDir = fs.realpathSync.native(outputDir);
  } catch {
    throw new HttpError(404, 'This run has no output folder.');
  }
  const candidate = path.join(realDir, name);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(candidate);
  } catch {
    throw new HttpError(404, 'No such file');
  }
  if (st.isSymbolicLink()) throw new HttpError(403, 'That file is a link to somewhere else, so Dashed will not open it.');
  if (!st.isFile()) throw new HttpError(400, 'That is not a file.');
  if (st.nlink > 1) throw new HttpError(403, 'That file is linked from somewhere else, so Dashed will not open it.');
  let real: string;
  try {
    real = fs.realpathSync.native(candidate);
  } catch {
    throw new HttpError(404, 'No such file');
  }
  const fold = (s: string) => (pathsAreCaseInsensitive() ? s.toLowerCase() : s);
  if (fold(path.dirname(real)) !== fold(realDir)) {
    throw new HttpError(403, "That file is outside this run's output folder.");
  }
  return real;
}

/** The text of one output file, after the guard. Redaction is the caller's job. */
export function readRunFile(outputDir: string, name: unknown): { name: string; file: string; content: string } {
  const file = resolveRunFile(outputDir, name);
  const size = fs.statSync(file).size;
  if (size > RUN_FILE_MAX_BYTES) throw new HttpError(413, 'File too large to show here');
  return { name: name as string, file, content: fs.readFileSync(file, 'utf8') };
}

export type RevealSpawn = SpawnFn;

/**
 * Shows the file in the file manager (Explorer, Finder, or the folder on Linux). Only ever the file manager with a
 * guarded path, so nothing in the output folder is run or opened by its own program.
 */
export function revealRunFile(outputDir: string, name: unknown, spawnFn: RevealSpawn = nodeSpawn, platform: NodeJS.Platform = process.platform): string {
  const file = resolveRunFile(outputDir, name);
  revealFile(file, { platform, spawn: spawnFn });
  return file;
}
