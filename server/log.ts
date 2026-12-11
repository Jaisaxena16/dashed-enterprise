// Logger: console plus a daily file in the logs folder of Dashed's data folder. Everything is redacted.
// Daily files older than 30 days are removed at start and once a day after that.
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from './contracts.ts';
import { LOGS_DIR, ensureDir } from './paths.ts';
import { redact } from './redact.ts';

/** How long a daily log file is kept. */
export const LOG_KEEP_DAYS = 30;
const DAILY = /^dashed-(\d{4}-\d{2}-\d{2})\.log$/;

/**
 * Removes daily log files (dashed-YYYY-MM-DD.log) dated more than `keepDays` days before `now`. Other files in the
 * folder are left alone. Returns the names removed.
 */
export function sweepLogs(dir: string = LOGS_DIR, now: Date = new Date(), keepDays: number = LOG_KEEP_DAYS): string[] {
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000).toISOString().slice(0, 10);
  const removed: string[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    const m = DAILY.exec(name);
    if (!m || m[1] >= cutoff) continue;
    try {
      fs.rmSync(path.join(dir, name), { force: true });
      removed.push(name);
    } catch {
      /* a file in use stays until the next sweep */
    }
  }
  return removed;
}

export function createLogger(): Logger {
  ensureDir(LOGS_DIR);
  sweepLogs();
  setInterval(() => sweepLogs(), 86_400_000).unref();
  const line = (level: string, msg: string, extra?: unknown) => {
    const time = new Date().toISOString();
    let text = `${time} ${level.padEnd(5)} ${msg}`;
    if (extra !== undefined) {
      const e = extra instanceof Error ? `${extra.message}\n${extra.stack ?? ''}` : typeof extra === 'string' ? extra : safeJson(extra);
      text += ` | ${e}`;
    }
    text = redact(text);
    const out = level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log;
    out(text);
    try {
      fs.appendFileSync(path.join(LOGS_DIR, `dashed-${time.slice(0, 10)}.log`), `${text}\n`);
    } catch {
      /* logging must never crash the server */
    }
  };
  return {
    info: (m, e) => line('INFO', m, e),
    warn: (m, e) => line('WARN', m, e),
    error: (m, e) => line('ERROR', m, e),
  };
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v).slice(0, 2000);
  } catch {
    return String(v);
  }
}
