// Secrets that live outside the environment Dashed was started with.
// Windows: a user environment variable set after sign-in (for example NOTION_TOKEN) is not in the environment Explorer hands
// to new programs until the next sign-in, so a Dashed started from the shortcut would not see it. Any name that is missing
// from process.env is filled from HKCU\Environment.
// Mac and Linux: there is no registry, and a program started from the Dock or a launcher does not see what a shell profile
// exports. Dashed reads an optional file, `<data folder>/env`, with one KEY=VALUE per line. It is read only when it is mode
// 0600 or stricter and belongs to you, so a file other people can read is never trusted: Dashed logs a warning and skips it.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { sdkEnv } from './agents/sdk-env.ts';
import { DATA_DIR } from './paths.ts';

/** Names Dashed fills from the Windows registry. */
export const USER_ENV_NAMES = ['NOTION_TOKEN'] as const;
/** Names Dashed accepts from the env file on Mac and Linux. Nothing else in that file is ever used. */
export const ENV_FILE_NAMES = ['NOTION_TOKEN', 'ANTHROPIC_API_KEY'] as const;

/** Parses one `reg query HKCU\Environment /v NAME` output; returns the value or ''. */
export function parseRegQuery(out: string, name: string): string {
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/.exec(line);
    if (m && m[1].toLowerCase() === name.toLowerCase()) return m[2].trim();
  }
  return '';
}

/** Parses a KEY=VALUE file: blank lines and # comments skipped, an optional `export `, matching quotes removed. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2];
    out[m[1]] = value;
  }
  return out;
}

export interface EnvFileFs {
  lstatSync: (file: string) => { mode: number; uid?: number; isFile(): boolean; isSymbolicLink(): boolean };
  readFileSync: (file: string, encoding: 'utf8') => string;
}

export interface FillOptions {
  /** The Dashed data folder; the env file is `<dataDir>/env`. */
  dataDir?: string;
  /** Called with the reason when an env file is skipped. */
  warn?: (message: string) => void;
  /** Injectable file access, so the mode check is tested without a real posix file system. */
  fs?: EnvFileFs;
  /** The owner's user id (posix). Default: process.getuid(). */
  uid?: number;
}

/** True when a file mode allows only its owner: 0600 or stricter (no group or other access, nothing executable). */
export function isOwnerOnly(mode: number): boolean {
  return (mode & 0o177) === 0;
}

/** Reads the posix env file: the allowed names from it, or {} (with a warning) when it is missing, loose or unreadable. */
export function readEnvFile(opts: FillOptions = {}): Record<string, string> {
  const file = path.join(opts.dataDir ?? DATA_DIR, 'env');
  const fsx: EnvFileFs = opts.fs ?? fs;
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  let st: ReturnType<EnvFileFs['lstatSync']>;
  try {
    st = fsx.lstatSync(file); // lstat, so a symlink is seen as a symlink and never followed
  } catch {
    return {}; // no env file: nothing to read
  }
  if (st.isSymbolicLink()) {
    warn(`Dashed skipped ${file} because it is a link. Put the file itself in the data folder.`);
    return {};
  }
  if (!st.isFile()) return {};
  const uid = opts.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  if (!isOwnerOnly(st.mode)) {
    warn(`Dashed skipped ${file} because other people can read it. Run: chmod 600 "${file}"`);
    return {};
  }
  if (uid !== undefined && st.uid !== undefined && st.uid !== uid) {
    warn(`Dashed skipped ${file} because it belongs to a different user.`);
    return {};
  }
  let parsed: Record<string, string>;
  try {
    parsed = parseEnvFile(fsx.readFileSync(file, 'utf8'));
  } catch {
    warn(`Dashed could not read ${file}.`);
    return {};
  }
  const out: Record<string, string> = {};
  for (const name of ENV_FILE_NAMES) if (parsed[name]) out[name] = parsed[name];
  return out;
}

/** Fills the names that process.env is missing. Returns the names it filled. */
export function fillUserEnv(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, opts: FillOptions = {}): string[] {
  const filled: string[] = [];
  // A fake-runner Dashed is a test server: it must never connect to a real Notion workspace.
  if (env.DASHED_FAKE_RUNNER === '1') return filled;
  // Any process under npm test (tests/helpers/isolation.mjs sets this) never fills them either.
  if (env.DASHED_TEST_ISOLATION === '1') return filled;
  if (platform !== 'win32') {
    const missing = ENV_FILE_NAMES.filter((name) => !(env[name] ?? '').trim());
    if (!missing.length) return filled;
    const values = readEnvFile(opts);
    for (const name of missing) {
      if (values[name]) {
        env[name] = values[name];
        filled.push(name);
      }
    }
    return filled;
  }
  for (const name of USER_ENV_NAMES) {
    if ((env[name] ?? '').trim()) continue;
    try {
      const out = execFileSync('reg', ['query', String.raw`HKCU\Environment`, '/v', name], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env: sdkEnv() });
      const value = parseRegQuery(out, name);
      if (value) {
        env[name] = value;
        filled.push(name);
      }
    } catch {
      // not set for this user: leave it missing
    }
  }
  return filled;
}
