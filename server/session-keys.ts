// The session key behind the launch link and the sign-in cookie. It lives in session.token in the
// Dashed data folder, and launch.url holds the link the desktop shortcut opens (npm start reads it each time).
// "Sign out every other device" rotates it: a new key is written to both files the same way startup does, so the
// shortcut keeps working, and every cookie made with the old key stops working at once.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export interface SessionKeys {
  /** The key every signed-in browser's cookie must match. */
  current(): string;
  /** The link the desktop shortcut opens: http://127.0.0.1:<port>/?k=<key>. Never print it. */
  launchUrl(): string;
  /** Makes a new key, writes session.token and launch.url, and returns the new key. */
  rotate(): string;
}

const newKey = () => randomBytes(32).toString('hex');

/** Writes through a temporary file and a rename, so a reader never sees half a key. */
function writeSecret(file: string, value: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, value, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function createSessionKeys(dataDir: string, port: number): SessionKeys {
  const tokenFile = path.join(dataDir, 'session.token');
  const launchFile = path.join(dataDir, 'launch.url');
  let key = '';
  try {
    const t = fs.readFileSync(tokenFile, 'utf8').trim();
    if (t.length >= 32) key = t;
  } catch {
    /* made below */
  }
  if (!key) {
    key = newKey();
    writeSecret(tokenFile, key);
  }
  const link = () => `http://127.0.0.1:${port}/?k=${key}`;
  writeSecret(launchFile, link());
  return {
    current: () => key,
    launchUrl: link,
    rotate: () => {
      const next = newKey();
      writeSecret(tokenFile, next);
      key = next;
      writeSecret(launchFile, link());
      return next;
    },
  };
}
