// Where things live, and one canonical form for every path the policy compares.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORT, PORT_DEFAULT } from '../shared/api.ts';
import { pathsAreCaseInsensitive } from './platform.ts';

export const HOME = os.homedir();
/**
 * The data folder for a port under a base folder. The default port uses `dashed-app`; a second copy on DASHED_PORT gets
 * `dashed-app-<port>`, so it can never rewrite the first copy's launch.url or recover (and kill) its agents' runs.
 */
export function dataDirFor(base: string, port: number, platform: NodeJS.Platform = process.platform): string {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  return join(base, port === PORT_DEFAULT ? 'dashed-app' : `dashed-app-${port}`);
}
/**
 * The folder that holds Dashed's data folder, per OS. Windows: %LOCALAPPDATA%. Mac: ~/Library/Application Support.
 * Linux: $XDG_DATA_HOME or ~/.local/share. Platform, env and home are parameters so tests can cover every OS.
 */
export function appDataBase(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home: string = os.homedir(),
): string {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  if (platform === 'win32') return env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  // A relative XDG_DATA_HOME is invalid by the XDG spec, so it is ignored.
  const xdg = env.XDG_DATA_HOME;
  return xdg && path.posix.isAbsolute(xdg) ? xdg : join(home, '.local', 'share');
}
/** The full data folder (`.../dashed-app`, or `.../dashed-app-<port>`). The one helper every caller uses. */
export function appDataDir(
  port: number = PORT,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home: string = os.homedir(),
): string {
  // DASHED_DATA_DIR (a full path) replaces the whole folder, for tests and unusual installs. The session hook reads the same value.
  const own = env.DASHED_DATA_DIR?.trim();
  if (own && (platform === 'win32' ? path.win32 : path.posix).isAbsolute(own)) return own;
  return dataDirFor(appDataBase(platform, env, home), port, platform);
}
/** A relative DASHED_DATA_DIR means a folder under the current folder, never "ignore it and use the default". */
export function absoluteDataDirEnv(value: string | undefined, cwd: string = process.cwd(), platform: NodeJS.Platform = process.platform): string | undefined {
  const own = value?.trim();
  if (!own) return undefined;
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.isAbsolute(own) ? own : p.resolve(cwd, own);
}
{
  const resolved = absoluteDataDirEnv(process.env.DASHED_DATA_DIR);
  if (resolved) process.env.DASHED_DATA_DIR = resolved;
}
/** The folder that holds Dashed's data folder on this OS (and the sibling folders of other apps that keep data there). */
export const APP_DATA_BASE = appDataBase();
/** Runtime data: outside the repo, because run logs hold whatever agents read. */
export const DATA_DIR = appDataDir(PORT);
export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DIST_DIR = path.join(PROJECT_DIR, 'dist');
/**
 * Where your Claude Code keeps its settings and its project trust list. With CLAUDE_CONFIG_DIR set, Claude Code uses
 * $CLAUDE_CONFIG_DIR for its folder and $CLAUDE_CONFIG_DIR/.claude.json for its config file; otherwise ~/.claude and ~/.claude.json.
 */
export function claudeConfigPaths(env: NodeJS.ProcessEnv = process.env, home: string = HOME): { dir: string; json: string } {
  const own = env.CLAUDE_CONFIG_DIR?.trim();
  if (own) {
    const dir = path.resolve(own);
    return { dir, json: path.join(dir, '.claude.json') };
  }
  return { dir: path.join(home, '.claude'), json: path.join(home, '.claude.json') };
}
export const CLAUDE_DIR = claudeConfigPaths().dir;
export const CLAUDE_JSON = claudeConfigPaths().json;

export const OUTPUTS_DIR = path.join(DATA_DIR, 'outputs');
export const WORKTREES_DIR = path.join(DATA_DIR, 'worktrees');
export const RUNS_DIR = path.join(DATA_DIR, 'runs');
export const LOGS_DIR = path.join(DATA_DIR, 'logs');

export function dataPath(...parts: string[]): string {
  return path.join(DATA_DIR, ...parts);
}

/**
 * Creates the Dashed data folder so only its owner can open it (mode 0700 on Mac and Linux; an existing folder is tightened
 * too). Windows keeps the folder's normal per-user permissions.
 */
export function ensurePrivateDir(dir: string, platform: NodeJS.Platform = process.platform): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform !== 'win32') fs.chmodSync(dir, 0o700);
  return dir;
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function exists(p: string): boolean {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Default folders agents may work in: none until the person chooses them in Settings. */
export function defaultRoots(): string[] {
  return [];
}

/**
 * The text of a path before it is resolved: quotes removed, `~` expanded, and on Windows the Git Bash form (/c/Users)
 * turned into a drive path. On Mac and Linux a first folder with a one-letter name (/a/b) is a real folder, so it is left alone.
 */
export function normalizePathInput(input: string, platform: NodeJS.Platform = process.platform, home: string = HOME): string {
  let s = String(input ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (platform === 'win32' && /^\/[a-zA-Z]\//.test(s)) s = `${s[1]}:${s.slice(2)}`;
  if (s.startsWith('~')) s = (platform === 'win32' ? path.win32 : path.posix).join(home, s.slice(1));
  return s;
}

/**
 * Canonical absolute form. Resolves Git Bash forms (/c/Users, Windows only), 8.3 short names (JOHNSM~1, which the
 * Windows real-path call expands), symlinks and junctions. Paths that do not exist yet are resolved through their nearest
 * existing parent so a planned write is compared the same way as an existing file.
 */
export function canonical(input: string): string {
  const s = path.resolve(normalizePathInput(input));
  try {
    return fs.realpathSync.native(s);
  } catch {
    const tail: string[] = [];
    let cur = s;
    for (let i = 0; i < 64; i++) {
      const parent = path.dirname(cur);
      tail.unshift(path.basename(cur));
      if (parent === cur) break;
      try {
        return path.join(fs.realpathSync.native(parent), ...tail);
      } catch {
        cur = parent;
      }
    }
    return s;
  }
}

/**
 * True when the already-canonical path `child` is `parent` or inside it. Windows and the default Mac volume ignore case;
 * Linux does not, so /Work and /work are different folders there.
 */
export function pathInside(child: string, parent: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = platform === 'win32' ? path.win32 : path.posix;
  let c = child;
  let q = parent;
  if (pathsAreCaseInsensitive(platform)) {
    c = c.toLowerCase();
    q = q.toLowerCase();
  }
  if (c === q) return true;
  const rel = p.relative(q, c);
  // A folder that merely starts with two dots (..x) is inside; only a real parent step (.. or ../) is outside.
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + p.sep) && !p.isAbsolute(rel);
}

/** True when `child` is `parent` or inside it, after canonicalising both. */
export function sameOrInside(child: string, parent: string): boolean {
  return pathInside(canonical(child), canonical(parent));
}

export function insideAny(child: string, parents: string[]): boolean {
  return parents.some((p) => sameOrInside(child, p));
}

/** Folder names safe to show: last two segments. */
export function shortFolder(p?: string): string {
  if (!p) return '';
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.slice(-2).join('/');
}
