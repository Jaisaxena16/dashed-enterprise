// The one command behind npm run setup, start, stop, status and uninstall. Plain Node, no dependencies, the same on Windows,
// Mac and Linux. Everything that can be tested without starting anything lives in scripts/dashed-lib.mjs.
// This file never prints the launch link or any token: errors go through redactText first.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  HELP,
  LEFTOVER_FILES,
  absoluteDataDirEnv,
  dataFolderProblem,
  treeIsDirty,
  uptimeText,
  LAUNCH_AGENT_LABEL,
  NODE_MIN,
  carriedEnv,
  createAsk,
  deletionPlan,
  rotateLog,
  windowsArgs,
  desktopEntryText,
  findNpmCli,
  healthIdFor,
  isLaunchUrl,
  isOurLnk,
  isOurText,
  launchAgentPlist,
  macCommandText,
  nodeIsSupported,
  openCommand,
  parseArgs,
  redactText,
  resolveDataDir,
  resolvePort,
  claudeDir,
  shortcutPaths,
  shortcutScript,
  validateWorkFolders,
} from './dashed-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'dashed.mjs');
const PLATFORM = process.platform;
const HOME = os.homedir();
// --port and --data-dir are how a Windows shortcut carries DASHED_PORT and DASHED_DATA_DIR. They apply before anything is worked out,
// and the server that start launches inherits them as environment variables.
{
  const early = parseArgs(process.argv.slice(2)).flags;
  if (early.port) process.env.DASHED_PORT = early.port;
  if (early.dataDir) process.env.DASHED_DATA_DIR = early.dataDir;
  // A relative folder means a folder under where the command was run, the same as the server reads it.
  const own = absoluteDataDirEnv(process.env.DASHED_DATA_DIR);
  if (own) process.env.DASHED_DATA_DIR = own;
}
const PORT = resolvePort(process.env);
const DATA_DIR = resolveDataDir(process.env, PLATFORM, HOME, PORT);
const LOGS_DIR = path.join(DATA_DIR, 'logs');
const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
})();
const START_WAIT_MS = 30_000;
// Longer than the server's own 20 second shutdown, so a slow but orderly stop is never cut off.
const STOP_WAIT_MS = 25_000;
const HELPER_TIMEOUT_MS = 30_000;

const say = (text = '') => console.log(text);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dataFile = (name) => path.join(DATA_DIR, name);

class Stop extends Error {}
/** Ends the command with a plain sentence (and a non-zero exit). */
const stopWith = (text) => {
  throw new Stop(text);
};

// ---------------------------------------------------------------- small helpers

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return undefined;
  }
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readPid() {
  const n = Number(readText(dataFile('pid')));
  return Number.isSafeInteger(n) && n > 1 ? n : undefined;
}

/** The port the running copy wrote, otherwise the one this environment would use. */
function runningPort() {
  const n = Number(readText(dataFile('port')));
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : PORT;
}

async function healthy(port) {
  return (await healthInfo(port)) !== undefined;
}

/** What /api/health answers (ok, id, version, uptimeSec, writable), or undefined when nothing that answers like Dashed is there. */
async function healthInfo(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return undefined;
    const body = await res.json();
    return body?.ok === true ? body : undefined;
  } catch {
    return undefined;
  }
}

function openLink(url) {
  const [command, args] = openCommand(url, PLATFORM);
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => undefined);
  child.unref();
}

/** True only when the program on this port answers with the id made from this data folder's stop token: it is this Dashed. */
async function isThisDashed(port) {
  const token = readText(dataFile('stop.token'));
  if (!token) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    return (await res.json())?.id === healthIdFor(token);
  } catch {
    return false;
  }
}

/**
 * Opens the launch link from launch.url in the browser. The link is read, checked and opened; it is never printed. It is
 * opened only after the program on the port proves it is this Dashed, so another program on the port never gets the key.
 */
async function openDashed(port) {
  const link = readText(dataFile('launch.url'));
  if (!link || !isLaunchUrl(link, port)) stopWith('Dashed is running, but its launch link could not be read. Run npm stop, then npm start.');
  if (!(await isThisDashed(port))) {
    stopWith(`Another program is answering on port ${port}, so Dashed did not open its launch link there. Stop that program, or set DASHED_PORT to a free port.`);
  }
  openLink(link);
}

/** Runs npm (npm-cli.js through this Node, never a .cmd) and returns true when it succeeded. Output goes to the terminal. */
function runNpm(args) {
  const cli = findNpmCli({ exists: (p) => fs.existsSync(p), realpath: (p) => fs.realpathSync(p) });
  const [command, argv, shell] = cli ? [process.execPath, [cli, ...args], false] : [PLATFORM === 'win32' ? 'npm.cmd' : 'npm', args, PLATFORM === 'win32'];
  const r = spawnSync(command, argv, { cwd: ROOT, stdio: 'inherit', shell, windowsHide: true });
  return r.status === 0;
}

/** Loads the TypeScript server modules through tsx (installed with npm ci). */
let tsReady = false;
async function ts(rel) {
  if (!tsReady) {
    let api;
    try {
      api = await import('tsx/esm/api');
    } catch {
      stopWith('Dashed is not installed yet. Run npm run setup first.');
    }
    api.register();
    tsReady = true;
  }
  return import(pathToFileURL(path.join(ROOT, rel)).href);
}

function ensureDataDirs() {
  const problem = dataFolderProblem(DATA_DIR, fs);
  if (problem) stopWith(problem);
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (PLATFORM !== 'win32') fs.chmodSync(DATA_DIR, 0o700);
  fs.mkdirSync(LOGS_DIR, { recursive: true });
}

function haveDependencies() {
  return fs.existsSync(path.join(ROOT, 'node_modules', '@anthropic-ai', 'claude-agent-sdk')) && fs.existsSync(path.join(ROOT, 'node_modules', 'tsx'));
}

/** True when dist is missing or older than package.json. */
/** The newest modification time under a folder (0 when it is not there). */
function newestMtime(dir) {
  let newest = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      newest = Math.max(newest, e.isDirectory() ? newestMtime(p) : fs.statSync(p).mtimeMs);
    }
  } catch {
    /* a folder that is not there adds nothing */
  }
  return newest;
}

/** The web build is out of date when package.json, the web sources or the shared code are newer than it (a plain git pull changes the sources, not package.json). */
function needsBuild() {
  try {
    const built = fs.statSync(path.join(ROOT, 'dist', 'index.html')).mtimeMs;
    return built < Math.max(fs.statSync(path.join(ROOT, 'package.json')).mtimeMs, newestMtime(path.join(ROOT, 'web', 'src')), newestMtime(path.join(ROOT, 'shared')));
  } catch {
    return true;
  }
}

// ---------------------------------------------------------------- where the shortcut files go

/** A Windows special folder, asked of Windows itself so a Desktop moved into OneDrive is found. */
function windowsFolder(name) {
  const exe = powershellExe();
  // Output is forced to UTF-8 and decoded as UTF-8, so a folder with an accent in its name comes back intact.
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('${name}')`;
  const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: HELPER_TIMEOUT_MS });
  const out = (r.stdout ?? '').replace(/^﻿/, '').trim();
  return r.status === 0 && out ? out : undefined;
}

function powershellExe() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** The folders the shortcut and the login item go in, with the DASHED_*_DIR overrides applied. */
function targetDirs() {
  const desktopOverride = process.env.DASHED_DESKTOP_DIR?.trim();
  const startupOverride = process.env.DASHED_STARTUP_DIR?.trim();
  const agentsOverride = process.env.DASHED_LAUNCHAGENTS_DIR?.trim();
  let desktopDir;
  let startupDir;
  if (PLATFORM === 'win32') {
    desktopDir = desktopOverride || windowsFolder('Desktop') || path.join(HOME, 'Desktop');
    startupDir = startupOverride || windowsFolder('Startup') || path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  } else if (PLATFORM === 'darwin') {
    desktopDir = desktopOverride || path.join(HOME, 'Desktop');
    startupDir = agentsOverride || path.join(HOME, 'Library', 'LaunchAgents');
  } else {
    desktopDir = desktopOverride || path.join(process.env.XDG_DATA_HOME && path.isAbsolute(process.env.XDG_DATA_HOME) ? process.env.XDG_DATA_HOME : path.join(HOME, '.local', 'share'), 'applications');
    startupDir = startupOverride || path.join(process.env.XDG_CONFIG_HOME && path.isAbsolute(process.env.XDG_CONFIG_HOME) ? process.env.XDG_CONFIG_HOME : path.join(HOME, '.config'), 'autostart');
  }
  return { desktopDir, startupDir };
}

function iconFile() {
  const name = PLATFORM === 'win32' ? 'dashed.ico' : 'icon-512.png';
  const file = path.join(ROOT, 'web', 'public', name);
  return fs.existsSync(file) ? file : undefined;
}

function writeLnk(lnkPath, args) {
  fs.mkdirSync(path.dirname(lnkPath), { recursive: true });
  const script = shortcutScript({ lnkPath, nodePath: process.execPath, scriptPath: SCRIPT, args, workDir: ROOT, iconPath: iconFile() });
  // Plain -Command, not -EncodedCommand: antivirus tools stall an encoded script that makes a shortcut, a common malware pattern.
  // Node passes the script as one Unicode argument, so quotes and non-ASCII names survive.
  const r = spawnSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: HELPER_TIMEOUT_MS });
  if (r.status === 0 && fs.existsSync(lnkPath)) return true;
  say(`Windows could not make the shortcut, so it was skipped: ${redactText((r.error?.message || r.stderr || r.stdout || '').trim().slice(0, 300))}`);
  return false;
}

function writeShortcut(kind) {
  const dirs = targetDirs();
  const { shortcut, loginItem } = shortcutPaths(PLATFORM, dirs);
  const file = kind === 'shortcut' ? shortcut : loginItem;
  // Never overwrite a file that is not ours (another copy's shortcut, or one the person made).
  if (fs.existsSync(file) && !isOurs(file)) {
    say(`${file} already exists and Dashed did not make it, so it was left alone.`);
    return undefined;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const carried = carriedEnv(process.env, PLATFORM);
  if (PLATFORM === 'win32') {
    if (!writeLnk(file, windowsArgs(kind === 'shortcut' ? 'start' : 'start --no-open', carried))) return undefined;
  } else if (PLATFORM === 'darwin') {
    if (kind === 'shortcut') {
      fs.writeFileSync(file, macCommandText({ repo: ROOT, node: process.execPath, env: carried }), { mode: 0o755 });
      fs.chmodSync(file, 0o755);
    } else {
      fs.mkdirSync(LOGS_DIR, { recursive: true });
      fs.writeFileSync(file, launchAgentPlist({ node: process.execPath, repo: ROOT, logsDir: LOGS_DIR, env: carried }), { mode: 0o644 });
    }
  } else {
    fs.writeFileSync(file, desktopEntryText({ node: process.execPath, repo: ROOT, iconPath: iconFile(), autostart: kind !== 'shortcut', env: carried }), { mode: 0o755 });
  }
  return file;
}

/** True when a file at this path was made by this copy of Dashed (its marker names this copy's scripts/dashed.mjs in full). */
function isOurs(file) {
  try {
    return PLATFORM === 'win32' ? isOurLnk(fs.readFileSync(file), SCRIPT) : isOurText(fs.readFileSync(file, 'utf8'), path.posix.join(ROOT, 'scripts', 'dashed.mjs'), PLATFORM);
  } catch {
    return false;
  }
}

/** Removes one file we made. Anything that is not ours is left where it is. Returns a sentence, or undefined when nothing was there. */
function removeOurs(file, what) {
  if (!fs.existsSync(file)) return undefined;
  if (!isOurs(file)) return `Left ${what} alone, because this copy of Dashed did not make it: ${file}`;
  fs.rmSync(file, { force: true });
  return `Removed ${what}.`;
}

// ---------------------------------------------------------------- start, stop, status

async function start(flags) {
  const port = runningPort();
  if (await healthy(port)) {
    say('Dashed is already running.');
    if (!flags.noOpen) await openDashed(port);
    return;
  }
  if (!haveDependencies()) stopWith('Dashed is not installed yet. Run npm run setup first.');
  if (needsBuild()) {
    say('Building the Dashed interface, this takes a minute...');
    if (!runNpm(['run', 'build'])) stopWith('The build did not finish. Run npm run build to see why.');
  }
  ensureDataDirs();
  rotateLog(path.join(LOGS_DIR, 'server.log'), fs);
  const log = fs.openSync(path.join(LOGS_DIR, 'server.log'), 'a');
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts', '--no-open'], {
    cwd: ROOT,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: process.env,
  });
  let early;
  child.on('error', (err) => (early = `Dashed could not start: ${err.message}`));
  // Exit code 0 means the port was already taken by a running Dashed: carry on to the health check instead of failing.
  child.on('exit', (code) => {
    // Exit code 3 is the server saying another program, not Dashed, already holds the port.
    if (code === 3) early = `Port ${PORT} is used by another program. Set DASHED_PORT to another port.`;
    else if (code !== 0) early = `Dashed stopped while starting (exit code ${code}). The reason is in the newest dashed-*.log file in ${LOGS_DIR}.`;
  });
  child.unref();
  fs.closeSync(log);
  const deadline = Date.now() + START_WAIT_MS;
  while (Date.now() < deadline) {
    if (early) stopWith(early);
    if (await healthy(runningPort())) break;
    await sleep(300);
  }
  if (!(await healthy(runningPort()))) stopWith(`Dashed did not answer within ${START_WAIT_MS / 1000} seconds. The reason is in the newest dashed-*.log file in ${LOGS_DIR}.`);
  say('Dashed is running.');
  if (!flags.noOpen) await openDashed(runningPort());
}

async function waitStopped(pid, port, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!(await healthy(port)) && (!pid || !pidAlive(pid))) return true;
    await sleep(250);
  }
  return false;
}

/** True when the process looks like Node (so a stale pid file never makes us end something else). */
function looksLikeNode(pid) {
  if (PLATFORM === 'win32') {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const r = spawnSync(path.win32.join(root, 'System32', 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
    return /^"node(\.exe)?"/i.test((r.stdout ?? '').trim());
  }
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' });
  return /(^|\/)node/i.test((r.stdout ?? '').trim());
}

/** The hard way, used only when the graceful stop did not finish. Windows: taskkill /T /F. Mac and Linux: SIGTERM to the group, then SIGKILL. */
async function killTree(pid) {
  if (PLATFORM === 'win32') {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    spawnSync(path.win32.join(root, 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    return;
  }
  const send = (target, signal) => {
    try {
      process.kill(target, signal);
      return true;
    } catch {
      return false;
    }
  };
  let target = -pid;
  if (!send(target, 'SIGTERM')) {
    target = pid;
    if (!send(target, 'SIGTERM')) return;
  }
  for (let waited = 0; waited < 3000; waited += 100) {
    if (!send(target, 0)) return;
    await sleep(100);
  }
  send(target, 'SIGKILL');
}

function cleanStaleFiles() {
  for (const name of ['port', 'pid', 'stop.token']) fs.rmSync(dataFile(name), { force: true });
}

/** Stops Dashed. Returns true when it was running. */
async function stop() {
  const port = runningPort();
  const pid = readPid();
  if (!(await healthy(port))) {
    if (!pid || !pidAlive(pid)) cleanStaleFiles();
    say('Dashed is not running.');
    return false;
  }
  const token = readText(dataFile('stop.token'));
  let asked = false;
  if (token) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/internal/stop`, { method: 'POST', headers: { 'x-dashed-stop': token }, signal: AbortSignal.timeout(3000) });
      asked = res.status === 202;
    } catch {
      asked = false;
    }
  }
  if (asked && (await waitStopped(pid, port, STOP_WAIT_MS))) {
    say('Dashed stopped.');
    return true;
  }
  if (!pid || !looksLikeNode(pid)) stopWith('Dashed did not stop and its process could not be found. Close it from your task manager, then run npm stop again.');
  say(asked ? 'Dashed did not stop in time, ending it now.' : 'Dashed could not be asked to stop, ending it now.');
  await killTree(pid);
  if (!(await waitStopped(pid, port, 5000))) stopWith('Dashed is still running. Close it from your task manager.');
  cleanStaleFiles();
  say('Dashed stopped.');
  return true;
}

async function status() {
  const port = runningPort();
  const info = await healthInfo(port);
  say(info ? `Dashed is running on port ${port}.` : 'Dashed is stopped.');
  say(`Version: ${info?.version ?? VERSION}`);
  say(`Port: ${port}`);
  say(`Data folder: ${DATA_DIR}`);
  if (info) {
    if (Number.isFinite(info.uptimeSec)) say(`Uptime: ${uptimeText(info.uptimeSec)}`);
    const pid = readPid();
    if (pid) say(`Process id: ${pid}`);
    if (info.writable === false) {
      const names = Array.isArray(info.failing) && info.failing.length ? ` (${info.failing.join(', ')})` : '';
      say(`Warning: Dashed could not save its last change${names} to the data folder. Check free space and permissions.`);
    }
  }
}

// ---------------------------------------------------------------- version, backup, restore, update

async function backup(flags) {
  if (!fs.existsSync(DATA_DIR)) stopWith(`There is no data folder yet (${DATA_DIR}), so there is nothing to back up.`);
  const { createBackup, pruneBackups, BACKUPS_DIRNAME } = await ts('server/backup.ts');
  const parent = flags.out ? path.resolve(flags.out) : path.join(DATA_DIR, BACKUPS_DIRNAME);
  const made = await createBackup(DATA_DIR, parent, { version: VERSION });
  if (!flags.out) pruneBackups(parent);
  say(`Backup made: ${made.dir}`);
  say(`${made.manifest.files.length} files, ${(made.bytes / 1024 / 1024).toFixed(1)} MB. Sign-in tokens, logs and the request form's secret link are not in it.`);
  if (await healthy(runningPort())) say('Dashed is running, so changes from the last few seconds may not be in this copy.');
}

async function restore(flags) {
  if (!flags.folder) stopWith('Say which backup to restore, for example: npm run restore -- "D:\\backups\\dashed-backup-2026-12-14T01-02-03-000Z"');
  const folder = path.resolve(flags.folder);
  if (await healthy(runningPort())) stopWith('Dashed is running. Run npm stop first, then restore, so nothing is written while the data is swapped.');
  const pid = readPid();
  if (pid && pidAlive(pid) && looksLikeNode(pid)) stopWith(`Dashed seems to be running (process ${pid}). Run npm stop first, then restore.`);
  const { restoreBackup, verifyBackup } = await ts('server/backup.ts');
  const checked = await verifyBackup(folder);
  if (!checked.ok) stopWith(`${checked.problems.join('\n')}\nNothing was changed.`);
  const done = await restoreBackup(DATA_DIR, folder);
  say(`Restored ${done.files} files from ${folder}.`);
  if (done.movedTo) {
    say(`Your previous data was kept in ${done.movedTo}. Delete that folder yourself when you no longer need it.`);
    say('Your activity log and your list of backups were kept in place, so they are in the live data folder and are not in that folder. The restore is recorded in the activity log.');
  }
  say('Start Dashed with npm start. Your browser opens it with a new sign-in link.');
}

async function update(flags) {
  const git = (args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  const inside = git(['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') stopWith('This copy of Dashed is not a git checkout, so it cannot update itself. Download the newest version instead.');
  const dirty = git(['status', '--porcelain']);
  if (dirty.status !== 0) stopWith('git could not read the state of Dashed\'s own folder. Nothing was changed.');
  if (treeIsDirty(dirty.stdout)) stopWith('There are changes in Dashed\'s own folder that are not committed, so it will not update over them. Commit or discard them, then run npm run update again. Nothing was changed.');
  const wasRunning = await healthy(runningPort());
  const before = VERSION;
  if (wasRunning) {
    say('Stopping Dashed for the update...');
    await stop();
  }
  let failure;
  const pull = spawnSync('git', ['pull', '--ff-only'], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
  if (pull.status !== 0) failure = 'git could not bring in the new version without a merge, so nothing was updated. Check your connection and that you have not changed the main branch, then try again.';
  else if (!runNpm(['ci'])) failure = 'npm ci did not finish. Fix the message above, then run npm run update again.';
  else if (!runNpm(['run', 'build'])) failure = 'The build did not finish. Fix the message above, then run npm run update again.';
  // Say what went wrong before trying to start again: a restart that also fails must not hide the real cause.
  if (failure && wasRunning) say(failure);
  if (wasRunning) {
    say('Starting Dashed again...');
    try {
      await start({ ...flags, noOpen: true });
    } catch (err) {
      if (!failure) throw err;
      say(`Dashed could not start again either: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failure && wasRunning) {
    process.exitCode = 1; // already said above
    return;
  }
  if (failure) throw new Stop(failure);
  let after = before;
  try {
    after = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version ?? before;
  } catch {
    /* keep the old text */
  }
  say(after === before ? `Dashed is up to date (version ${after}).` : `Updated Dashed from ${before} to ${after}.`);
}

// ---------------------------------------------------------------- the hook, through the server's own installer

/** The installer behind the session hook. `create` is true only when installing: uninstalling never makes the data folder or hook.token. */
async function sessionsApi({ create }) {
  const { createSessionsWith } = await ts('server/integrations/sessions.ts');
  const noop = () => undefined;
  const log = { info: noop, warn: noop, error: noop, debug: noop };
  // The installer only edits settings.json and writes hook.token; it never starts watching sessions here.
  if (create) ensureDataDirs();
  const tokenFile = dataFile('hook.token');
  let hookToken = readText(tokenFile) ?? '';
  if (create && hookToken.length < 32) {
    const { randomBytes } = await import('node:crypto');
    hookToken = randomBytes(32).toString('hex');
    fs.writeFileSync(tokenFile, hookToken, { encoding: 'utf8', mode: 0o600 });
  }
  return createSessionsWith({ store: undefined, bus: { on: noop }, log, settings: () => ({}), raiseNeed: noop, hookToken }, { settingsFile: path.join(claudeDir(process.env, HOME), 'settings.json'), hookTokenFile: tokenFile });
}

// ---------------------------------------------------------------- setup

function makeAsk(flags) {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  let rl;
  const prompt = async (text) => {
    rl ??= readline.createInterface({ input: process.stdin, output: process.stdout });
    return rl.question(text);
  };
  const ask = createAsk({ yes: flags.yes, interactive, prompt, say });
  ask.close = () => rl?.close();
  ask.interactive = interactive;
  return ask;
}

async function setup(flags) {
  const ask = makeAsk(flags);
  try {
    say('Setting up Dashed.');
    // 1. Node
    if (!nodeIsSupported(process.versions.node)) {
      stopWith(`Dashed needs Node ${NODE_MIN} or newer and this is Node ${process.versions.node}. Install the current LTS from https://nodejs.org, open a new terminal, then run npm run setup again.`);
    }
    say(`Node ${process.versions.node}: ok.`);

    // 2. Claude Code
    // On Windows Claude Code may be claude.exe or an npm claude.cmd, which only a shell can start. The command is fixed text with nothing typed in.
    const claude = PLATFORM === 'win32' ? spawnSync('claude --version', { encoding: 'utf8', windowsHide: true, shell: true, timeout: HELPER_TIMEOUT_MS }) : spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: HELPER_TIMEOUT_MS });
    if (claude.error || claude.status !== 0) {
      stopWith('Claude Code is not installed, or it is not on your PATH. Install it with: npm install -g @anthropic-ai/claude-code\nThen open a new terminal and run npm run setup again.');
    }
    say(`Claude Code ${(claude.stdout ?? '').trim()}: found.`);

    // 3. Dependencies, then the sign-in check. The check runs through tsx, so the packages come first.
    if (!haveDependencies()) {
      say('Installing Dashed\'s packages (npm ci)...');
      if (!runNpm(['ci'])) stopWith('npm ci did not finish. Fix the message above, then run npm run setup again.');
    }
    ensureDataDirs();
    if (flags.skipSignin) {
      say('Skipping the Claude Code sign-in check.');
    } else {
      say('Checking that Claude Code is signed in...');
      const { createConnection } = await ts('server/connection.ts');
      const { migrateSettings } = await ts('shared/types.ts');
      const { JsonStore } = await ts('server/store.ts');
      const store = new JsonStore(DATA_DIR);
      const settings = migrateSettings(store.read('settings', {}));
      const noop = () => undefined;
      const info = await createConnection({ log: { info: noop, warn: noop, error: noop, debug: noop }, settings: () => settings, hookInstalled: () => false }).get();
      if (!info.signedIn) stopWith('Claude Code is not signed in. Open a terminal and run claude once to sign in, then run npm run setup again.');
      if (info.state === 'error') stopWith(`${redactText(info.detail ?? 'Claude Code reported a problem.')}`);
      say(`Signed in${info.authSource ? ` (${info.authSource})` : ''}.`);
    }

    // 4. Build
    say('Building the Dashed interface...');
    if (!runNpm(['run', 'build'])) stopWith('The build did not finish. Fix the message above, then run npm run setup again.');

    // 5. The session hook
    const wantHook = flags.hook ?? (await ask('Show Claude Code sessions that are waiting for you? This adds three entries to Claude Code\'s settings.json, and a backup is made first.', false));
    if (wantHook) {
      const sessions = await sessionsApi({ create: true });
      const existed = fs.existsSync(path.join(claudeDir(process.env, HOME), 'settings.json'));
      await sessions.installHook();
      say(sessions.hookStatus().installed ? `Session hook installed.${existed ? ' A backup of settings.json was made next to it.' : ' There was no settings.json yet, so it was created.'}` : 'The session hook could not be confirmed in settings.json.');
    } else {
      say('Session hook: skipped.');
    }

    // 6. Work folders
    await setWorkFolders(flags, ask);

    // 7. Shortcut
    const wantShortcut = flags.shortcut ?? (await ask(PLATFORM === 'win32' ? 'Put a Dashed shortcut on your Desktop?' : PLATFORM === 'darwin' ? 'Put Dashed.command on your Desktop?' : 'Add Dashed to your applications menu?', true));
    if (wantShortcut) {
      const made = writeShortcut('shortcut');
      if (made) say(`Shortcut made: ${made}`);
    }

    // 8. Login item
    const wantLogin = flags.startup ?? (await ask('Start Dashed when you sign in to your computer?', false));
    if (wantLogin) {
      const file = writeShortcut('loginItem');
      if (file) say(`Start at sign-in set up: ${file}`);
      if (file && PLATFORM === 'darwin') say(`It takes effect at your next sign-in. To use it now: launchctl load "${file}"`);
    }

    // 9. Start
    await start(flags);
    say('');
    say(`Done. Start Dashed any time with npm start${wantShortcut ? ' or the shortcut' : ''}, and stop it with npm stop.`);
  } finally {
    ask.close();
  }
}

async function setWorkFolders(flags, ask) {
  const { JsonStore } = await ts('server/store.ts');
  const { migrateSettings } = await ts('shared/types.ts');
  const { canonical } = await ts('server/paths.ts');
  const store = new JsonStore(DATA_DIR);
  const settings = migrateSettings(store.read('settings', {}));
  const have = settings.roots ?? [];
  const isDir = (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  if (await healthy(runningPort())) {
    say('Work folders: Dashed is running, so add them in Dashed under Settings.');
    return;
  }
  let text = flags.folders;
  let result;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (text === undefined) text = await ask(`Folders your agents may work in, as full paths separated by commas${have.length ? ` (now: ${have.length}; press Enter to keep them)` : ' (press Enter to add them later in Settings)'}.`, '', { kind: 'text' });
    if (!text) {
      say('Work folders: unchanged.');
      return;
    }
    result = validateWorkFolders(text, { platform: PLATFORM, isDir });
    if (result.ok) break;
    for (const problem of result.problems) say(problem);
    if (flags.folders !== undefined || !ask.interactive) stopWith('Work folders were not saved. Fix the folders above and run npm run setup again.');
    text = undefined;
  }
  if (!result?.ok) stopWith('Work folders were not saved. Run npm run setup again with full folder paths.');
  const roots = result.folders.map((f) => canonical(f));
  const network = result.folders.filter((_, i) => PLATFORM === 'win32' && roots[i].startsWith('\\\\'));
  if (network.length) stopWith(`Work folders were not saved: ${network.join(', ')} is on a network drive, which Dashed cannot use.`);
  settings.roots = roots;
  await store.write('settings', settings);
  await store.flush();
  say(`Work folders saved (${settings.roots.length}).`);
}

// ---------------------------------------------------------------- uninstall

async function uninstall(flags) {
  const ask = makeAsk(flags);
  try {
    // Stop first: a running Dashed would put its files back.
    await stop();
    // The launch link, the sign-in key and the hook token are secrets that mean nothing once Dashed is removed. The data stays.
    if (fs.existsSync(DATA_DIR)) for (const name of LEFTOVER_FILES) fs.rmSync(dataFile(name), { force: true });
    const dirs = targetDirs();
    const { shortcut, loginItem } = shortcutPaths(PLATFORM, dirs);
    for (const [file, what] of [
      [shortcut, 'the shortcut'],
      [loginItem, 'the start-at-sign-in item'],
    ]) {
      const line = removeOurs(file, what);
      say(line ?? `No ${what.replace('the ', '')} found.`);
    }
    if (PLATFORM === 'darwin') say(`If you loaded the LaunchAgent with launchctl, also run: launchctl unload "${path.join(dirs.startupDir, `${LAUNCH_AGENT_LABEL}.plist`)}"`);
    // The hook: settings.json is backed up first by the installer, only when there is something to remove.
    if (haveDependencies()) {
      const sessions = await sessionsApi({ create: false });
      if (sessions.hookStatus().installed) {
        await sessions.uninstallHook();
        say('Removed the session hook. A backup of settings.json was made next to it.');
      } else {
        say('No session hook found.');
      }
    } else {
      say('Dashed\'s packages are not installed, so the session hook was not checked. Run npm ci, then npm run uninstall again if you added it.');
    }
    if (flags.deleteData) {
      const plan = deletionPlan(DATA_DIR, { home: HOME, repo: ROOT, platform: PLATFORM, list: () => (fs.existsSync(DATA_DIR) ? fs.readdirSync(DATA_DIR) : []) });
      if (!plan.ok) stopWith(plan.why);
      if (!fs.existsSync(DATA_DIR)) {
        say('There is no data folder to delete.');
      } else {
        const what = plan.whole ? `the whole folder ${DATA_DIR}` : `these files and folders in ${DATA_DIR}: ${plan.names.join(', ') || '(none)'}`;
        const typed = await ask(`This deletes everything Dashed saved on this computer (agents, runs, settings, notes): ${what}. It cannot be undone. Type delete to confirm, or press Enter to keep your data.`, '', { kind: 'text', always: true });
        if (typed.toLowerCase() === 'delete') {
          if (plan.whole) {
            fs.rmSync(DATA_DIR, { recursive: true, force: true });
          } else {
            for (const name of plan.names) fs.rmSync(path.join(DATA_DIR, name), { recursive: true, force: true });
            // Only an empty folder is removed; anything else in it is not ours and stays.
            if (fs.readdirSync(DATA_DIR).length === 0) fs.rmdirSync(DATA_DIR);
            else say(`Left ${DATA_DIR} in place, because it holds files Dashed did not make.`);
          }
          say("Deleted Dashed's data.");
        } else {
          say('Your data was kept.');
        }
      }
    } else {
      say(`Your data is kept in ${DATA_DIR}. Add --delete-data to remove it as well.`);
    }
    say('Dashed\'s own folder is not touched. Delete it yourself to remove the program.');
  } finally {
    ask.close();
  }
}

// ---------------------------------------------------------------- main

async function main() {
  const { command, flags, errors } = parseArgs(process.argv.slice(2));
  if (errors.length) {
    for (const e of errors) console.error(e);
    console.error('Run npm run status, or node scripts/dashed.mjs help, to see what is available.');
    process.exitCode = 2;
    return;
  }
  if (command === 'help') return say(HELP);
  if (command === 'version') return say(`Dashed ${VERSION}`);
  if (command === 'backup') return backup(flags);
  if (command === 'restore') return restore(flags);
  if (command === 'update') return update(flags);
  if (command === 'setup') return setup(flags);
  if (command === 'start') return start(flags);
  if (command === 'stop') {
    await stop();
    return;
  }
  if (command === 'status') return status();
  if (command === 'uninstall') return uninstall(flags);
}

main().catch((err) => {
  console.error(redactText(err instanceof Stop ? err.message : `Something went wrong: ${err?.message ?? err}`));
  process.exitCode = 1;
});
