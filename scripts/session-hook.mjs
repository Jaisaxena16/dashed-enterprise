// Claude Code session hook for Dashed (Notification, Stop and UserPromptSubmit).
// Plain Node, no dependencies. Reads the hook JSON from stdin and forwards five fields to the
// local Dashed server, so Dashed knows the moment a session is waiting for the owner. The prompt text is
// never sent. It always exits 0 and prints nothing, so it can never disturb a session, even when
// Dashed is not running or the token file is missing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_PORT = 4650;
const POST_TIMEOUT_MS = 1500;
const STDIN_LIMIT_MS = 1000;
const MAX_STDIN = 1_000_000;

const quit = () => process.exit(0);
process.on('uncaughtException', quit);
process.on('unhandledRejection', quit);
process.emitWarning = () => undefined;
// A hard stop well inside the 5 second hook timeout.
setTimeout(quit, 3000).unref();

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    setTimeout(finish, STDIN_LIMIT_MS).unref();
    try {
      process.stdin.on('data', (chunk) => {
        size += chunk.length;
        if (size <= MAX_STDIN) chunks.push(chunk);
      });
      process.stdin.on('end', finish);
      process.stdin.on('error', finish);
    } catch {
      finish();
    }
  });
}

function text(value, max) {
  return typeof value === 'string' && value ? value.slice(0, max) : undefined;
}

/**
 * Dashed's data folder on this OS: Windows %LOCALAPPDATA%\dashed-app, Mac ~/Library/Application Support/dashed-app,
 * Linux $XDG_DATA_HOME or ~/.local/share/dashed-app (a relative XDG_DATA_HOME is ignored, as the XDG spec says).
 * A DASHED_PORT other than 4650 adds -<port>, as the server does. DASHED_DATA_DIR (absolute, spaces around it ignored)
 * replaces the whole folder, used by tests and unusual installs.
 * DASHED_HOOK_TEST_PLATFORM is for the tests only: it makes one machine behave as another OS.
 */
function dataDir() {
  // The installed hook command names the data folder when it is not the default one.
  const override = process.argv[2]?.trim() || process.env.DASHED_DATA_DIR?.trim();
  if (override && path.isAbsolute(override)) return override;
  const platform = process.env.DASHED_HOOK_TEST_PLATFORM || process.platform;
  const home = os.homedir();
  // A port other than the default gets its own folder, dashed-app-<port>, the same rule as the server and npm start.
  const raw = process.env.DASHED_PORT;
  const port = Number(raw);
  const name = raw && Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== 4650 ? `dashed-app-${port}` : 'dashed-app';
  if (platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), name);
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', name);
  const xdg = process.env.XDG_DATA_HOME;
  return path.posix.join(xdg && path.posix.isAbsolute(xdg) ? xdg : path.posix.join(home, '.local', 'share'), name);
}

/** The port Dashed wrote to its data folder at startup, or the default when the file is missing or not a port. */
function portIn(dir) {
  try {
    const n = Number.parseInt(fs.readFileSync(path.join(dir, 'port'), 'utf8').trim(), 10);
    if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  } catch {
    // no port file: Dashed is not running, or is an older version
  }
  return DEFAULT_PORT;
}

async function main() {
  const raw = await readStdin();
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  if (!input || typeof input !== 'object') return;

  const dir = dataDir();
  let token = '';
  try {
    token = fs.readFileSync(path.join(dir, 'hook.token'), 'utf8').trim();
  } catch {
    return;
  }
  if (!token) return;

  const body = JSON.stringify({
    hook_event_name: text(input.hook_event_name, 64),
    session_id: text(input.session_id, 128),
    cwd: text(input.cwd, 1024),
    transcript_path: text(input.transcript_path, 2048),
    message: text(input.message, 2000),
  });
  try {
    await fetch(`http://127.0.0.1:${portIn(dir)}/api/hooks/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dashed-hook': token },
      body,
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
  } catch {
    // Dashed is not running, or did not answer in time: nothing to do.
  }
}

main().then(quit, quit);
