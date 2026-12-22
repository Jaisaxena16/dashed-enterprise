// Pure helpers for scripts/dashed.mjs, kept apart so tests can import them without starting anything: argument parsing,
// the text of every file setup writes (PowerShell shortcut script, Mac .command, LaunchAgent plist, Linux .desktop),
// the data-folder rule, the work-folder check and the single ask() every prompt goes through.
// Plain Node, no dependencies. Nothing here touches the disk unless a function says so and takes the file system as a parameter.
import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * The id /api/health answers with, from the text of stop.token (server/http.ts healthId computes the same). A program that
 * merely squats on Dashed's port cannot answer it, so the launch link is never opened there.
 */
export function healthIdFor(stopToken) {
  return createHash('sha256').update(`dashed-health|${String(stopToken ?? '').trim()}`).digest('hex').slice(0, 32);
}

export const PORT_DEFAULT = 4650;
export const LAUNCH_AGENT_LABEL = 'com.dashed.app';
/** Written into every file setup creates, so uninstall only removes what it made. */
export const MARKER = 'Created by Dashed (npm run setup)';

/** The marker line for one copy of Dashed: it names that copy's scripts/dashed.mjs, so another copy's files are never ours. */
export function markerFor(scriptPath) {
  return `${MARKER} for ${String(scriptPath).replace(/--/g, '-%2D')}`;
}

/** What this environment passes on to a shortcut or login item: DASHED_PORT and DASHED_DATA_DIR, only when set and valid. */
export function carriedEnv(env = process.env, platform = process.platform) {
  const out = {};
  const port = Number(env.DASHED_PORT);
  if (env.DASHED_PORT && Number.isInteger(port) && port >= 1024 && port <= 65535) out.DASHED_PORT = String(port);
  const dir = env.DASHED_DATA_DIR?.trim();
  if (dir && (platform === 'win32' ? path.win32 : path.posix).isAbsolute(dir)) out.DASHED_DATA_DIR = dir;
  return out;
}

/** Windows shortcuts cannot carry environment variables, so they carry them as command-line options the CLI reads first. */
export function windowsArgs(base, carried) {
  let out = base;
  if (carried.DASHED_PORT) out += ` --port ${carried.DASHED_PORT}`;
  if (carried.DASHED_DATA_DIR) {
    if (/["\0\r\n]/.test(carried.DASHED_DATA_DIR)) throw new Error('That data folder path cannot be used in a shortcut.');
    // A backslash before the closing quote would escape it, so trailing ones are doubled.
    out += ` --data-dir "${carried.DASHED_DATA_DIR.replace(/\\+$/, '$&$&')}"`;
  }
  return out;
}

/** A PowerShell script as -EncodedCommand wants it: UTF-16LE, base64. Immune to quoting and to non-ASCII characters in paths. */
export function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}
/** The oldest Node Dashed supports: 24, the current LTS and the version CI tests on Windows, Mac and Linux. Matches "engines" in package.json. */
export const NODE_MIN = '24.0';

// ---------------------------------------------------------------- arguments

export const COMMANDS = ['setup', 'start', 'stop', 'uninstall', 'status', 'help', 'version', 'backup', 'restore', 'update'];

/** Flags that take no value, and the name each one sets. */
const SWITCHES = {
  '--yes': 'yes',
  '-y': 'yes',
  '--skip-signin': 'skipSignin',
  '--no-open': 'noOpen',
  '--delete-data': 'deleteData',
  '--hook': ['hook', true],
  '--no-hook': ['hook', false],
  '--shortcut': ['shortcut', true],
  '--no-shortcut': ['shortcut', false],
  '--startup': ['startup', true],
  '--no-startup': ['startup', false],
};

/**
 * Reads the command line after `node scripts/dashed.mjs`. Returns { command, flags, errors }. An unknown command or flag is an
 * error, never ignored, so a typo cannot silently run a different action.
 */
export function parseArgs(argv) {
  const flags = { yes: false, skipSignin: false, noOpen: false, deleteData: false };
  const errors = [];
  let command;
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i]);
    if (arg === '--help' || arg === '-h') {
      command ??= 'help';
      continue;
    }
    if (arg === '--version' || arg === '-v') {
      command ??= 'version';
      continue;
    }
    if (arg === '--out' || arg.startsWith('--out=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (value === undefined || value === '') errors.push('--out needs a folder, for example --out "D:\\dashed-backups".');
      else flags.out = String(value);
      continue;
    }
    if (arg === '--folders' || arg.startsWith('--folders=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (value === undefined) errors.push('--folders needs a list of folders, for example --folders "C:\\work,C:\\notes".');
      else flags.folders = String(value);
      continue;
    }
    if (arg === '--port' || arg.startsWith('--port=') || arg === '--data-dir' || arg.startsWith('--data-dir=')) {
      const name = arg.startsWith('--port') ? 'port' : 'dataDir';
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (value === undefined || value === '') errors.push(`--${name === 'port' ? 'port' : 'data-dir'} needs a value.`);
      else flags[name] = String(value);
      continue;
    }
    if (arg.startsWith('-')) {
      const hit = SWITCHES[arg];
      if (hit === undefined) errors.push(`Unknown option ${arg}.`);
      else if (typeof hit === 'string') flags[hit] = true;
      else flags[hit[0]] = hit[1];
      continue;
    }
    if (command === undefined) command = arg;
    else if (command === 'restore' && flags.folder === undefined) flags.folder = arg;
    else errors.push(`Unexpected extra word "${arg}".`);
  }
  command ??= 'help';
  if (!COMMANDS.includes(command)) errors.push(`Unknown command "${command}". Use one of: ${COMMANDS.filter((c) => c !== 'help').join(', ')}.`);
  return { command, flags, errors };
}

export const HELP = `Dashed

  npm run setup       Check your computer, build Dashed, add shortcuts and start it
  npm start           Start Dashed (hidden) and open it
  npm stop            Stop Dashed
  npm run status      Say whether Dashed is running, its version, port, data folder, uptime and process id
  npm run backup      Copy your data into a timestamped folder (add: -- --out "D:\\backups" to choose where)
  npm run restore -- "<backup folder>"   Put a backup back (Dashed must be stopped; the current data is kept aside)
  npm run update      Update Dashed from git, rebuild it and restart it if it was running
  npm run uninstall   Remove the shortcuts, the login item and the session hook
  node scripts/dashed.mjs --version   Print the version

Options (add them after --, for example: npm run setup -- --yes)
  --yes               Take every default and ask nothing
  --skip-signin       setup: do not check that Claude Code is signed in
  --no-open           start, setup: do not open the browser
  --hook | --no-hook  setup: answer the session hook question
  --shortcut | --no-shortcut   setup: answer the desktop shortcut question
  --startup | --no-startup     setup: answer the start-when-I-sign-in question
  --folders "a,b"     setup: the folders your agents may work in (full paths, comma-separated)
  --delete-data       uninstall: also delete Dashed's data folder (you must type delete)
  --out "folder"      backup: the folder the timestamped backup is made in (default: the backups folder in your data folder)
`;

// ---------------------------------------------------------------- versions

/** True when the Node version text (process.versions.node) is new enough. */
export function nodeIsSupported(version, min = NODE_MIN) {
  const [major, minor = 0] = String(version).split('.').map(Number);
  const [wantMajor, wantMinor = 0] = String(min).split('.').map(Number);
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return false;
  return major > wantMajor || (major === wantMajor && minor >= wantMinor);
}

// ---------------------------------------------------------------- where things live

/** DASHED_PORT when it is a whole number from 1024 to 65535, otherwise 4650 (the same rule as shared/api.ts). */
export function resolvePort(env = process.env) {
  const raw = env.DASHED_PORT;
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : PORT_DEFAULT;
}

/**
 * Dashed's data folder, the same answer as appDataDir in server/paths.ts (tests/dashed-cli.test.ts checks they agree).
 * DASHED_DATA_DIR (a full path) wins. Windows: %LOCALAPPDATA%\dashed-app. Mac: ~/Library/Application Support/dashed-app.
 * Linux: $XDG_DATA_HOME or ~/.local/share. A port other than 4650 adds -<port>.
 */
export function resolveDataDir(env = process.env, platform = process.platform, home = '', port = resolvePort(env)) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const own = env.DASHED_DATA_DIR?.trim();
  if (own && p.isAbsolute(own)) return own;
  let base;
  if (platform === 'win32') base = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');
  else if (platform === 'darwin') base = p.join(home, 'Library', 'Application Support');
  else base = env.XDG_DATA_HOME && path.posix.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : p.join(home, '.local', 'share');
  return p.join(base, port === PORT_DEFAULT ? 'dashed-app' : `dashed-app-${port}`);
}

/** Where Claude Code keeps its settings: CLAUDE_CONFIG_DIR, otherwise ~/.claude (the same rule as claudeConfigPaths). */
export function claudeDir(env = process.env, home = '') {
  const own = env.CLAUDE_CONFIG_DIR?.trim();
  return own ? path.resolve(own) : path.join(home, '.claude');
}

/** The program name the Windows folders and shortcut files use for this OS. */
export function shortcutFileName(platform = process.platform) {
  if (platform === 'win32') return 'Dashed.lnk';
  return platform === 'darwin' ? 'Dashed.command' : 'dashed.desktop';
}

/**
 * Every file setup can create, per OS, for one set of folders. `desktopDir` is where the shortcut goes (the Desktop, or
 * ~/.local/share/applications on Linux), `startupDir` is the Windows Startup folder, the Mac LaunchAgents folder or ~/.config/autostart.
 */
export function shortcutPaths(platform, { desktopDir, startupDir }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return {
    shortcut: p.join(desktopDir, shortcutFileName(platform)),
    loginItem: p.join(startupDir, platform === 'win32' ? 'Dashed.lnk' : platform === 'darwin' ? `${LAUNCH_AGENT_LABEL}.plist` : 'dashed.desktop'),
  };
}

// ---------------------------------------------------------------- work folders

/** An absolute local path: a drive letter on Windows (network paths are refused), a leading slash elsewhere. */
export function isAbsoluteLocal(value, platform = process.platform) {
  if (typeof value !== 'string' || !value || value.includes('\0')) return false;
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(value) && path.win32.isAbsolute(value);
  return path.posix.isAbsolute(value);
}

/**
 * Checks a comma-separated (or semicolon or new-line separated on Mac and Linux too) list of work folders. Each must be a full
 * path and an existing folder. Returns { ok, folders, problems }; problems are plain sentences for the person.
 * `isDir` is injected so tests do not need real folders.
 */
export function validateWorkFolders(text, { platform = process.platform, isDir } = {}) {
  const folders = [];
  const problems = [];
  const unquote = (s) => s.trim().replace(/^"(.*)"$/, '$1');
  // A single folder may have a comma or semicolon in its name, so try the whole text first.
  const whole = unquote(String(text ?? ''));
  const parts = isAbsoluteLocal(whole, platform) && isDir(whole) ? [whole] : String(text ?? '').split(/[,\n;]/).map(unquote).filter(Boolean);
  for (const part of parts) {
    if (!isAbsoluteLocal(part, platform)) {
      problems.push(`"${part}" is not a full folder path. Start it from the drive or the root, for example ${platform === 'win32' ? 'C:\\Users\\you\\projects' : platform === 'darwin' ? '/Users/you/projects' : '/home/you/projects'}.`);
      continue;
    }
    if (!isDir(part)) {
      problems.push(`"${part}" is not an existing folder.`);
      continue;
    }
    if (!folders.includes(part)) folders.push(part);
  }
  return { ok: problems.length === 0, folders, problems };
}

// ---------------------------------------------------------------- escaping

/** A value inside a PowerShell single-quoted string. PowerShell also treats the curly single quotes as quotes, so those double too. */
export function psQuote(value) {
  const s = String(value);
  if (/[\0\r\n]/.test(s)) throw new Error('A path with a line break cannot be used in a shortcut.');
  return `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, (m) => m + m)}'`;
}

/** A value inside bash single quotes. */
export function shQuote(value) {
  const s = String(value);
  if (/[\0\r\n]/.test(s)) throw new Error('A path with a line break cannot be used in a launcher.');
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Text inside an XML element. */
export function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** One word of an Exec= line in a .desktop file: double quotes, with the four characters the spec escapes. */
export function desktopExecQuote(value) {
  const s = String(value);
  if (/[\0\r\n]/.test(s)) throw new Error('A path with a line break cannot be used in a launcher.');
  // Two levels of escaping, as the spec says: the quoting rule puts a backslash before " ` $ and a backslash, then the string rule
  // doubles every backslash. So each of those four characters gets two backslashes in the file.
  return `"${s.replace(/\\/g, '\\\\\\\\').replace(/(["`$])/g, '\\\\$1').replace(/%/g, '%%')}"`;
}

// ---------------------------------------------------------------- the files setup writes

/**
 * The PowerShell that makes a Windows shortcut through WScript.Shell. The target is node.exe, the arguments run
 * scripts\dashed.mjs, the window starts minimised (7) and every path is a single-quoted literal. The script is fed to
 * `powershell -NoProfile -NonInteractive -Command -` on standard input, so no path is ever part of a command line.
 */
export function shortcutScript({ lnkPath, nodePath, scriptPath, args = 'start', workDir, iconPath, description = 'Dashed: your command centre for AI agents' }) {
  const lines = [
    `$ErrorActionPreference = 'Stop'`,
    `$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(lnkPath)})`,
    `$shortcut.TargetPath = ${psQuote(nodePath)}`,
    // The path sits in double quotes so a folder with spaces survives; the quotes are inside a PowerShell literal.
    `$shortcut.Arguments = ${psQuote(`"${scriptPath}" ${args}`)}`,
    `$shortcut.WorkingDirectory = ${psQuote(workDir)}`,
    `$shortcut.WindowStyle = 7`,
    `$shortcut.Description = ${psQuote(description)}`,
  ];
  if (iconPath) lines.push(`$shortcut.IconLocation = ${psQuote(iconPath)}`);
  lines.push('$shortcut.Save()');
  return lines.join('\n') + '\n';
}

/** ~/Desktop/Dashed.command: double-clicking it in Finder starts Dashed. Mode 0755 is set by the writer. */
export function macCommandText({ repo, node, env = {} }) {
  const exports = Object.entries(env).map(([k, v]) => `export ${k}=${shQuote(v)}`);
  return ['#!/bin/bash', `# ${markerFor(path.posix.join(repo, 'scripts', 'dashed.mjs'))}`, ...exports, `cd ${shQuote(repo)} && exec ${shQuote(node)} scripts/dashed.mjs start`, ''].join('\n');
}

/**
 * ~/Library/LaunchAgents/com.dashed.app.plist. launchd runs the server itself in the foreground (the detaching `start` would
 * make launchd think it had exited), once at the next sign-in. It is never loaded by setup.
 */
export function launchAgentPlist({ node, repo, logsDir, label = LAUNCH_AGENT_LABEL, env = {} }) {
  const vars = Object.entries(env);
  const envBlock = vars.length
    ? `  <key>EnvironmentVariables</key>\n  <dict>\n${vars.map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`).join('\n')}\n  </dict>\n`
    : '';
  const out = path.posix.join(logsDir, 'launchd.log');
  const args = [node, '--import', 'tsx', 'server/index.ts', '--no-open'].map((a) => `    <string>${xmlEscape(a)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${markerFor(path.posix.join(repo, 'scripts', 'dashed.mjs'))} -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(repo)}</string>
${envBlock}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(out)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(out)}</string>
</dict>
</plist>
`;
}

/** The Linux launcher (applications menu) or, with autostart, the file for ~/.config/autostart. */
export function desktopEntryText({ node, repo, iconPath, autostart = false, env = {} }) {
  if (/[\0\r\n]/.test(`${repo}${iconPath ?? ''}`)) throw new Error('A path with a line break cannot be used in a launcher.');
  const envWords = Object.entries(env).map(([k, v]) => desktopExecQuote(`${k}=${v}`));
  const exec = `${envWords.length ? `env ${envWords.join(' ')} ` : ''}${desktopExecQuote(node)} ${desktopExecQuote(path.posix.join(repo, 'scripts', 'dashed.mjs'))} start${autostart ? ' --no-open' : ''}`;
  const lines = [
    '[Desktop Entry]',
    `# ${markerFor(path.posix.join(repo, 'scripts', 'dashed.mjs'))}`,
    'Type=Application',
    'Name=Dashed',
    'Comment=Your command centre for AI agents',
    `Exec=${exec}`,
    `Path=${repo}`,
    'Terminal=false',
    'Categories=Utility;Development;',
    ...(iconPath ? [`Icon=${iconPath}`] : []),
    ...(autostart ? ['X-GNOME-Autostart-enabled=true'] : []),
    '',
  ];
  return lines.join('\n');
}

/**
 * True when a file is ours: its marker line names THIS copy's scripts/dashed.mjs in full (ignoring case on Windows). A .lnk is
 * binary, so it is ours when its stored arguments hold that full path (UTF-16 or plain bytes, ignoring case). A bare file
 * name such as dashed.mjs is not enough, so another copy's shortcut is never taken for ours.
 */
export function isOurText(text, scriptPath, platform = process.platform) {
  if (typeof text !== 'string') return false;
  const fold = (s) => (platform === 'win32' ? s.toLowerCase() : s);
  const mark = fold(markerFor(scriptPath));
  return text.split(/\r?\n/).some((l) => {
    const line = fold(l.trim());
    return line === `# ${mark}` || line === `<!-- ${mark} -->`;
  });
}
export function isOurLnk(buffer, scriptPath) {
  if (!Buffer.isBuffer(buffer)) return false;
  const want = scriptPath.toLowerCase();
  // The arguments are stored as UTF-16 (at either alignment) and the target as plain bytes.
  return [buffer.toString('utf16le'), buffer.subarray(1).toString('utf16le'), buffer.toString('latin1')].some((s) => s.toLowerCase().includes(want));
}

// ---------------------------------------------------------------- the log, and what --delete-data may delete

/** Keeps one old log: when the file is over maxBytes it becomes name.1 (replacing the previous .1). Returns true when it rotated. */
export function rotateLog(file, fsApi, maxBytes = 5 * 1024 * 1024) {
  try {
    if (fsApi.statSync(file).size <= maxBytes) return false;
    fsApi.rmSync(`${file}.1`, { force: true });
    fsApi.renameSync(file, `${file}.1`);
    return true;
  } catch {
    return false;
  }
}

const JSON_STORES = ['agents', 'alerts', 'brief', 'catalogue-cache', 'chainRuns', 'claude', 'claude-limits', 'claude-usage', 'dispatch-chains', 'dispatch-jobs', 'grants', 'held-runs', 'keep-sessions', 'limits', 'needs', 'notices', 'orchestrator', 'pid-starts', 'pids', 'reports', 'requests', 'results', 'runs', 'schedules', 'settings', 'skill-probe', 'spend-ledger', 'tasks-local', 'usage', 'worktree-meta'];
/** Every file and folder Dashed writes in its data folder, by name. */
export const DATA_ENTRIES = [
  ...JSON_STORES.flatMap((n) => [`${n}.json`, `${n}.json.bak`]),
  'env', 'hook.token', 'launch.url', 'session.token', 'stop.token', 'pid', 'port', 'request-desk.issued', 'request-desk.slug',
  'scheduler.lock',
  'audit', 'backups', 'logs', 'no-git-hooks', 'outputs', 'projects', 'runs', 'scratch', 'uploads', 'worktrees',
];
/** Files that hold a secret or only mean something to a running Dashed. Uninstall removes them even when the data is kept. */
export const LEFTOVER_FILES = ['launch.url', 'session.token', 'hook.token', 'stop.token', 'pid', 'port'];

/** A path in one comparable form: resolved, no trailing separator, lower case where the OS ignores case. */
export function normalizePath(p, platform = process.platform) {
  const mod = platform === 'win32' ? path.win32 : path.posix;
  let s = mod.resolve(String(p));
  const root = mod.parse(s).root;
  while (s.length > root.length && /[\\/]$/.test(s)) s = s.slice(0, -1);
  return platform === 'win32' || platform === 'darwin' ? s.toLowerCase() : s;
}

function insideOrSame(child, parent, platform) {
  const mod = platform === 'win32' ? path.win32 : path.posix;
  const rel = mod.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !mod.isAbsolute(rel));
}

/** True when a folder must never be deleted: a drive or filesystem root, or any folder that is, or holds, the home folder or Dashed's own folder. */
export function protectedFolder(dir, { home, repo, platform = process.platform }) {
  const mod = platform === 'win32' ? path.win32 : path.posix;
  const d = normalizePath(dir, platform);
  if (d === normalizePath(mod.parse(mod.resolve(dir)).root, platform)) return true;
  return [home, repo].filter(Boolean).some((p) => insideOrSame(normalizePath(p, platform), d, platform));
}

/**
 * What --delete-data may remove. A folder named dashed-app or dashed-app-<port> (what dataDirFor makes) goes whole.
 * Any other folder (a custom DASHED_DATA_DIR) loses only the entries Dashed writes, by name, and is removed only if that
 * leaves it empty. `list()` names what is in the folder. Returns { ok: false, why } for a protected folder.
 */
export function deletionPlan(dir, { home, repo, platform = process.platform, list }) {
  if (!dir || protectedFolder(dir, { home, repo, platform })) return { ok: false, why: `${dir} is a folder Dashed will never delete.` };
  const mod = platform === 'win32' ? path.win32 : path.posix;
  if (/^dashed-app(-\d+)?$/.test(mod.basename(mod.resolve(dir)))) return { ok: true, whole: true, names: [] };
  const have = new Set(list());
  // A damaged data file that Dashed set aside (tasks-local.json.corrupt-<time>) is Dashed's too.
  const kept = [...have].filter((n) => /^[a-z0-9-]+\.json(\.bak)?\.corrupt-/i.test(n) && JSON_STORES.includes(n.split('.json')[0]));
  return { ok: true, whole: false, names: [...DATA_ENTRIES.filter((n) => have.has(n)), ...kept] };
}

/** DASHED_DATA_DIR given as a relative path means a folder under the folder the command was run from, never "ignore it". */
export function absoluteDataDirEnv(value, cwd = process.cwd(), platform = process.platform) {
  const own = String(value ?? '').trim();
  if (!own) return undefined;
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.isAbsolute(own) ? own : p.resolve(cwd, own);
}

/**
 * A plain sentence when Dashed cannot use this folder as its data folder (it is a file, is read-only, or cannot be made),
 * otherwise undefined. Makes the folder and writes then removes a small probe file; `fsApi` is injected for tests.
 */
export function dataFolderProblem(dir, fsApi) {
  const why = (err) => {
    const code = err?.code;
    if (code === 'ENOTDIR' || code === 'EEXIST') return 'a file, not a folder, is in the way';
    if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return 'it is read-only or Dashed is not allowed to write there';
    if (code === 'ENOENT') return 'its parent folder does not exist or cannot be made';
    return String(err?.message ?? err).replace(/^[A-Z]+: /, '').slice(0, 120);
  };
  try {
    fsApi.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fsApi.writeFileSync(probe, 'ok');
    fsApi.rmSync(probe, { force: true });
    return undefined;
  } catch (err) {
    return `Dashed cannot use ${dir} as its data folder: ${why(err)}. Set DASHED_DATA_DIR to a folder you can write to, or fix that folder, then try again.`;
  }
}

/** "3 hours 12 minutes" for a number of seconds. */
export function uptimeText(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const unit = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (d) return `${unit(d, 'day')} ${unit(h, 'hour')}`;
  if (h) return `${unit(h, 'hour')} ${unit(m, 'minute')}`;
  if (m) return unit(m, 'minute');
  return unit(s, 'second');
}

/** True when `git status --porcelain` output shows changes to tracked or new files. */
export function treeIsDirty(porcelain) {
  return String(porcelain ?? '').split(/\r?\n/).some((l) => l.trim() !== '');
}

// ---------------------------------------------------------------- opening a link and running npm

/** The program and arguments that open a web link in the default browser. Only http and https links are accepted. */
export function openCommand(url, platform = process.platform) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Dashed only opens web links.');
  // Not explorer.exe: it opens the Documents folder instead of a link that has a query, like the launch link's ?k=.
  if (platform === 'win32') return ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  return platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
}

/** A launch link is exactly http://127.0.0.1:<port>/?k=<64 hex>. Anything else is not opened. */
export function isLaunchUrl(text, port) {
  return new RegExp(`^http://127\\.0\\.0\\.1:${port}/\\?k=[a-f0-9]{32,}$`).test(String(text).trim());
}

/** Takes the launch link and token out of any text before it is printed. */
export function redactText(text) {
  return String(text)
    .replace(/https?:\/\/127\.0\.0\.1:\d+\/\?k=[A-Za-z0-9_-]+/g, 'http://127.0.0.1/?k=…')
    .replace(/\bk=[a-f0-9]{16,}/gi, 'k=…')
    .replace(/\b[a-f0-9]{48,}\b/gi, '…');
}

/**
 * npm's own script, run as `node npm-cli.js` so no .cmd file and no shell is involved. Looks at npm_execpath (set when this
 * ran under npm), beside node (Windows), the lib folder next to node's bin folder (Mac and Linux), then npm on PATH.
 */
export function findNpmCli({ env = process.env, execPath = process.execPath, platform = process.platform, exists, realpath } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const candidates = [];
  const own = (env.npm_execpath ?? '').trim();
  if (own && /^npm-cli\.c?js$/i.test(p.basename(own))) candidates.push(own);
  const nodeDir = p.dirname(execPath);
  candidates.push(p.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  candidates.push(p.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  const pathValue = platform === 'win32' ? (Object.entries(env).find(([k]) => k.toLowerCase() === 'path')?.[1] ?? '') : (env.PATH ?? '');
  for (const dir of pathValue.split(platform === 'win32' ? ';' : ':').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean)) {
    try {
      if (exists(p.join(dir, 'npm'))) candidates.push(p.join(p.dirname(realpath(p.join(dir, 'npm'))), 'npm-cli.js'));
    } catch {
      /* not a readable link: skip */
    }
    candidates.push(p.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }
  return candidates.find((c) => exists(c));
}

// ---------------------------------------------------------------- the one ask()

/**
 * Every question goes through the function this returns. With --yes it takes the default and asks nothing. Without a
 * terminal and without --yes it also takes the default, and says so, so a script or a pipe never hangs waiting for a person.
 * `prompt(questionText) => Promise<string>` is the only thing that reads the keyboard (injected so tests never do).
 * `always: true` asks even with --yes (the typed "delete"); with no terminal such a question is answered with the default, which must be a refusal.
 */
export function createAsk({ yes, interactive, prompt, say }) {
  return async function ask(question, def, { kind = 'yn', always = false } = {}) {
    const shown = kind === 'yn' ? `${question} (${def ? 'Y/n' : 'y/N'}) ` : `${question}${def ? ` [${def}]` : ''} `;
    if (!always && yes) return def;
    if (!interactive) {
      say(`${question} No terminal to ask in, using the default: ${kind === 'yn' ? (def ? 'yes' : 'no') : def || 'none'}.`);
      return def;
    }
    const raw = String((await prompt(shown)) ?? '').trim();
    if (kind === 'yn') {
      if (!raw) return def;
      return /^y(es)?$/i.test(raw);
    }
    return raw === '' ? def : raw;
  };
}
