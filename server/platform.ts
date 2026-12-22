// Every difference between Windows, Mac and Linux lives in this one file, so the rest of Dashed never asks
// `process.platform` itself. Each function takes the platform (default: the one running) and, where it starts a
// program, an injectable spawn or runner, so tests cover every operating system without starting anything.
// Every program started here gets sdkEnv(): the sign-in token and the API key never reach it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { sdkEnv } from './agents/sdk-env.ts';

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
type Env = Record<string, string | undefined>;

const defaultSpawn: SpawnFn = (command, args, options) => nodeSpawn(command, args, options);

// ---------------------------------------------------------------- paths

/** True when this OS compares file names without regard to case (Windows and the default Mac volume). */
export function pathsAreCaseInsensitive(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || platform === 'darwin';
}

/**
 * A full local path. Windows: a drive letter then a separator (network paths such as \\server\share and \\?\C:\ are not
 * local folders, so they are refused). Mac and Linux: anything that starts at the root.
 */
export function isAbsolutePath(p: unknown, platform: NodeJS.Platform = process.platform): boolean {
  if (typeof p !== 'string' || !p || p.includes('\0')) return false;
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(p) && path.win32.isAbsolute(p);
  return path.posix.isAbsolute(p);
}

/** An example of a full folder path on this OS, for messages. */
export function pathExample(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'C:\\Users\\you\\projects';
  return platform === 'darwin' ? '/Users/you/projects' : '/home/you/projects';
}

/** The separator between folders in a list kept in one text value (Claude Code's plugin folder list). */
export function pluginDirDelimiter(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? ';' : ':';
}

/** Splits a plugin folder list on the OS delimiter (or a new line), trimming blanks. */
export function splitPluginDirs(value: string, platform: NodeJS.Platform = process.platform): string[] {
  const delimiter = pluginDirDelimiter(platform);
  return value
    .split(new RegExp(`[${delimiter}\\n]`))
    .map((x) => x.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------- opening things

/** Opens a web link in the person's default browser. Windows: rundll32 (explorer.exe opens Documents for a link with a query). Mac: open. Linux: xdg-open. */
export function openUrl(url: string, opts: { platform?: NodeJS.Platform; spawn?: SpawnFn; env?: NodeJS.ProcessEnv } = {}): void {
  if (!/^https?:\/\//i.test(url)) throw new Error('Dashed only opens web links.');
  const platform = opts.platform ?? process.platform;
  const [command, args] = platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = (opts.spawn ?? defaultSpawn)(command, args, { detached: true, stdio: 'ignore', windowsHide: false, env: sdkEnv(opts.env ?? process.env) });
  child.on?.('error', () => undefined);
  child.unref?.();
}

/**
 * Shows a file in the file manager. Windows: Explorer with the file selected. Mac: Finder with the file selected.
 * Linux has no common way to select a file, so the folder that holds it is opened. Only these programs, only a path
 * the caller has already guarded, so nothing in the folder is ever run.
 */
export function revealFile(file: string, opts: { platform?: NodeJS.Platform; spawn?: SpawnFn; env?: NodeJS.ProcessEnv } = {}): void {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  let command: string;
  let args: string[];
  const options: SpawnOptions = { detached: true, stdio: 'ignore', env: sdkEnv(env) };
  if (platform === 'win32') {
    const windir = env.SystemRoot || env.windir || 'C:\\Windows';
    command = path.win32.join(windir, 'explorer.exe');
    args = [`/select,"${file}"`];
    options.windowsVerbatimArguments = true;
  } else if (platform === 'darwin') {
    command = 'open';
    args = ['-R', file];
  } else {
    command = 'xdg-open';
    args = [path.posix.dirname(file)];
  }
  const child = (opts.spawn ?? defaultSpawn)(command, args, options);
  child.on?.('error', () => {
    /* the file manager reports odd exit codes; nothing to do */
  });
  child.unref?.();
}

// ---------------------------------------------------------------- VS Code

/** Where VS Code keeps the list of folders it has opened. */
export function vscodeStoragePath(platform: NodeJS.Platform = process.platform, env: Env = process.env, home: string = os.homedir()): string {
  if (platform === 'win32') return path.win32.join(env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), 'Code', 'User', 'workspaceStorage');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'Code', 'User', 'workspaceStorage');
  const config = env.XDG_CONFIG_HOME && path.posix.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.posix.join(home, '.config');
  return path.posix.join(config, 'Code', 'User', 'workspaceStorage');
}

/** Where the VS Code launcher is installed, most likely first. */
export function vscodeExeCandidates(platform: NodeJS.Platform = process.platform, env: Env = process.env, home: string = os.homedir()): string[] {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    const programs = env.ProgramFiles || 'C:\\Program Files';
    return [path.win32.join(local, 'Programs', 'Microsoft VS Code', 'Code.exe'), path.win32.join(programs, 'Microsoft VS Code', 'Code.exe')];
  }
  if (platform === 'darwin') {
    const inApp = 'Visual Studio Code.app/Contents/Resources/app/bin/code';
    return [path.posix.join('/Applications', inApp), path.posix.join(home, 'Applications', inApp)];
  }
  return ['/usr/bin/code', '/usr/local/bin/code', '/snap/bin/code', '/usr/share/code/bin/code', path.posix.join(home, '.local', 'bin', 'code')];
}

/** process.env for VS Code, minus what would change how it runs, plus ELECTRON_NO_ATTACH_CONSOLE. */
export function vscodeEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (/^ELECTRON_RUN_AS_NODE$/i.test(key) || /^(VSCODE_|ANTHROPIC_|CLAUDE_|ENABLE_CLAUDEAI_)/i.test(key)) continue;
    out[key] = value;
  }
  out.ELECTRON_NO_ATTACH_CONSOLE = '1';
  return out;
}

/** Why a folder could not be opened in the editor. */
export class EditorError extends Error {
  constructor(
    public readonly kind: 'not-found' | 'start-failed',
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'EditorError';
  }
}

const EDITOR_SPAWN_WAIT_MS = 5_000;

/**
 * Starts VS Code on a folder: the launcher is spawned directly with an argument list (no shell, no .cmd file) and a clean
 * environment. Resolves once the process has started; rejects with an EditorError when VS Code is not installed or did not start.
 */
export function openFolderInEditor(
  folder: string,
  opts: { platform?: NodeJS.Platform; spawn?: SpawnFn; env?: NodeJS.ProcessEnv; candidates?: string[]; home?: string; waitMs?: number } = {},
): Promise<void> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const candidates = opts.candidates ?? vscodeExeCandidates(platform, env, opts.home);
  let exe: string | undefined;
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) {
        exe = file;
        break;
      }
    } catch {
      /* try the next one */
    }
  }
  if (!exe) return Promise.reject(new EditorError('not-found', 'VS Code is not installed.'));
  const launcher = exe;
  const spawnFn = opts.spawn ?? defaultSpawn;
  return new Promise<void>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnFn(launcher, ['--new-window', '--', folder], {
        cwd: path.dirname(launcher),
        env: vscodeEnv(sdkEnv(env)),
        detached: true,
        stdio: 'ignore',
      });
    } catch (err) {
      reject(new EditorError('start-failed', String(err), (err as NodeJS.ErrnoException)?.code));
      return;
    }
    let settled = false;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const finish = (err?: EditorError) => {
      if (settled) return;
      settled = true;
      if (wait) clearTimeout(wait);
      if (err) reject(err);
      else resolve();
    };
    child.on('error', (err: NodeJS.ErrnoException) => finish(new EditorError('start-failed', String(err), err?.code)));
    child.once('spawn', () => finish());
    wait = setTimeout(() => finish(), opts.waitMs ?? EDITOR_SPAWN_WAIT_MS);
    wait.unref?.();
    child.unref();
  });
}

// ---------------------------------------------------------------- processes

/**
 * Whether a process Dashed starts leads its own process group, so killTree can stop it and everything it started.
 * True on Mac and Linux. Windows has no process groups in this sense and uses taskkill /T instead.
 */
export function ownProcessGroup(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32';
}

/** Runs a program and gives its output, or undefined when it failed. Injectable so tests never start a process. */
export type RunFn = (file: string, args: string[], timeoutMs: number) => Promise<string | undefined>;

export const runProgram: RunFn = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    try {
      // LC_ALL=C keeps `ps` output in one fixed English format whatever the person's language is.
      const child = execFile(file, args, { windowsHide: true, timeout: timeoutMs, env: { ...sdkEnv(), LC_ALL: 'C' } }, (err, stdout) => resolve(err ? undefined : String(stdout)));
      child.on('error', () => resolve(undefined));
    } catch {
      resolve(undefined);
    }
  });

function system32(env: Env = process.env): string {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32');
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface KillOptions {
  platform?: NodeJS.Platform;
  env?: Env;
  run?: RunFn;
  /** process.kill, injectable. */
  kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  /** How long SIGTERM gets before SIGKILL. Default 3000. */
  graceMs?: number;
  pollMs?: number;
}

export const KILL_GRACE_MS = 3_000;

/**
 * Stops a process and everything it started. Never throws; resolves when the process is gone or the attempt is over.
 * Windows: taskkill /T /F. Mac and Linux: Dashed starts each Claude process as its own process group leader, so SIGTERM
 * goes to the whole group (-pid), and anything still alive after the grace period gets SIGKILL.
 */
export async function killTree(pid: number | undefined, opts: KillOptions = {}): Promise<void> {
  if (!pid || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
  const platform = opts.platform ?? process.platform;
  if (platform === 'win32') {
    const run = opts.run ?? runProgram;
    await run(path.win32.join(system32(opts.env), 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], 15_000);
    return;
  }
  const kill = opts.kill ?? ((p: number, s: NodeJS.Signals | 0) => process.kill(p, s));
  // The group first (a process Dashed started leads its own group); the single process when it has no group.
  const send = (target: number, signal: NodeJS.Signals | 0): boolean => {
    try {
      kill(target, signal);
      return true;
    } catch {
      return false;
    }
  };
  let target = -pid;
  if (!send(target, 'SIGTERM')) {
    target = pid;
    if (!send(target, 'SIGTERM')) return; // already gone, or not ours to signal
  }
  const grace = opts.graceMs ?? KILL_GRACE_MS;
  const poll = opts.pollMs ?? 100;
  for (let waited = 0; waited < grace; waited += poll) {
    if (!send(target, 0)) return;
    await sleep(poll);
  }
  send(target, 'SIGKILL');
}

/** The program name tasklist reports for a PID (Windows), from `tasklist /FO CSV /NH` output, or undefined. */
export function parseTasklistImage(stdout: string, pid: number): string | undefined {
  const row = /^"([^"]+)","(\d+)"/m.exec(stdout);
  return row && Number(row[2]) === pid ? row[1] : undefined;
}

/** The program name `ps -o comm=` reports (Mac: a full path, Linux: a short name), reduced to the file name. */
export function parsePsComm(stdout: string): string | undefined {
  const line = stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) return undefined;
  return line.split('/').pop() || undefined;
}

/** The program name of a live process, or undefined when it cannot be read. */
export async function processImageName(pid: number, opts: { platform?: NodeJS.Platform; env?: Env; run?: RunFn } = {}): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  const platform = opts.platform ?? process.platform;
  const run = opts.run ?? runProgram;
  if (platform === 'win32') {
    const out = await run(path.win32.join(system32(opts.env), 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], 10_000);
    return out === undefined ? undefined : parseTasklistImage(out, pid);
  }
  const out = await run('ps', ['-p', String(pid), '-o', 'comm='], 10_000);
  return out === undefined ? undefined : parsePsComm(out);
}

/**
 * True when a program name is Claude Code's own: `claude.exe` on Windows, `claude` on Mac and Linux. Dashed never sets
 * pathToClaudeCodeExecutable, so the Agent SDK starts its bundled native binary (claude-agent-sdk-<system>/claude): the
 * SDK only runs `node cli.js` when that option points at a .js file. Anything else, including `node`, is not ours.
 */
export function isClaudeImageName(name: string | undefined, platform: NodeJS.Platform = process.platform): boolean {
  if (!name) return false;
  return name.toLowerCase() === (platform === 'win32' ? 'claude.exe' : 'claude');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Parses `ps -o lstart=` ("Thu Dec 11 10:00:00 2026", local time) to ms since the epoch. Anything else gives undefined. */
export function parsePsLstart(stdout: string): number | undefined {
  const m = /^\s*[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s*$/.exec(stdout.trim());
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return undefined;
  const d = new Date(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  const ms = d.getTime();
  return Number.isNaN(ms) ? undefined : ms;
}

/** When a live process started, in ms since the epoch, or undefined when it cannot be read (which means "not ours"). */
export async function processStartMs(pid: number, opts: { platform?: NodeJS.Platform; env?: Env; run?: RunFn } = {}): Promise<number | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  const platform = opts.platform ?? process.platform;
  const run = opts.run ?? runProgram;
  if (platform === 'win32') {
    const exe = path.win32.join(system32(opts.env), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const command = `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`;
    const out = await run(exe, ['-NoProfile', '-NonInteractive', '-Command', command], 15_000);
    if (out === undefined) return undefined;
    const ms = Date.parse(out.trim());
    return Number.isNaN(ms) ? undefined : ms;
  }
  const out = await run('ps', ['-p', String(pid), '-o', 'lstart='], 10_000);
  return out === undefined ? undefined : parsePsLstart(out);
}

// ---------------------------------------------------------------- npm

/**
 * npm's own command-line script, run as `node npm-cli.js` (never npm.cmd or a shell shim). Looks, in order, at
 * npm_execpath (when Dashed itself was started by npm), the folder next to node (Windows layout), the lib folder
 * beside node's bin folder (Mac and Linux layout, Homebrew, nvm), and finally the `npm` link on PATH.
 */
export function npmCli(
  opts: { platform?: NodeJS.Platform; env?: Env; execPath?: string; exists?: (p: string) => boolean; realpath?: (p: string) => string } = {},
): string | undefined {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const execPath = opts.execPath ?? process.execPath;
  const exists = opts.exists ?? ((p: string) => fs.existsSync(p));
  const realpath = opts.realpath ?? ((p: string) => fs.realpathSync.native(p));
  const p = platform === 'win32' ? path.win32 : path.posix;
  const candidates: string[] = [];
  const own = (env.npm_execpath ?? '').trim();
  if (own && /^npm-cli\.c?js$/i.test(p.basename(own))) candidates.push(own);
  const nodeDir = p.dirname(execPath);
  candidates.push(p.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  candidates.push(p.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  const pathValue = platform === 'win32' ? (Object.entries(env).find(([k]) => k.toLowerCase() === 'path')?.[1] ?? '') : (env.PATH ?? '');
  for (const dir of pathValue.split(platform === 'win32' ? ';' : ':').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean)) {
    const shim = p.join(dir, 'npm');
    try {
      if (exists(shim)) candidates.push(p.join(p.dirname(realpath(shim)), 'npm-cli.js'));
    } catch {
      /* not a readable link: skip */
    }
    candidates.push(p.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }
  return candidates.find((c) => exists(c));
}
