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

/** One day's log file stops growing here (20 MB), so a noisy day cannot fill the disk. */
export const LOG_DAY_MAX_BYTES = 20 * 1024 * 1024;

export interface LoggerOptions {
  /** Where the daily files go. */
  dir?: string;
  /**
   * Also print to the console. A detached Dashed (npm start) has its console sent to logs/server.log, so printing there as well
   * wrote every line twice; by default it prints only when a person is watching a terminal.
   */
  console?: boolean;
  maxDayBytes?: number;
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  const dir = opts.dir ?? LOGS_DIR;
  const toConsole = opts.console ?? (Boolean(process.stdout.isTTY) || process.env.DASHED_LOG_CONSOLE === '1');
  const maxDayBytes = opts.maxDayBytes ?? LOG_DAY_MAX_BYTES;
  ensureDir(dir);
  sweepLogs(dir);
  setInterval(() => sweepLogs(dir), 86_400_000).unref();
  const sizes = new Map<string, number>();
  const line = (level: string, msg: string, extra?: unknown) => {
    const time = new Date().toISOString();
    let text = `${time} ${level.padEnd(5)} ${msg}`;
    if (extra !== undefined) {
      const e = extra instanceof Error ? `${extra.message}\n${extra.stack ?? ''}` : typeof extra === 'string' ? extra : safeJson(extra);
      text += ` | ${e}`;
    }
    text = redact(text);
    if (toConsole) {
      const out = level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log;
      out(text);
    }
    try {
      const file = path.join(dir, `dashed-${time.slice(0, 10)}.log`);
      const used = sizes.get(file) ?? (fs.existsSync(file) ? fs.statSync(file).size : 0);
      if (used > maxDayBytes) return;
      const out = used + text.length > maxDayBytes ? `${time} WARN  This day's log reached its size limit, so later lines are not kept.` : text;
      fs.appendFileSync(file, `${out}\n`);
      sizes.set(file, used + out.length + 1);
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
