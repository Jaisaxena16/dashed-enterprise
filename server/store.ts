// Crash-safe JSON storage for a single-user local app.
// Writes go to a temp file, are fsynced, then renamed into place. Windows antivirus and indexers
// briefly lock files, so renames retry; the previous version is kept as .bak and read if the
// main file is ever unreadable. Writes to one file are serialised.
//
// Data safety rules:
// - A main file that cannot be parsed is renamed to <name>.corrupt-<time> and kept, never overwritten.
// - .bak is only rotated from a main file that still parses, so a damaged file never replaces the last good copy.
// - Using the .bak copy, or starting a file empty, raises a notice the app shows to the owner.
// - A write that fails rolls the cached copy back to the last copy that reached the disk, rejects with StoreWriteError,
//   and so does every write that was already waiting behind it (it was built on a change that never reached the disk).
//   health() lists the files that cannot be saved until a later write to each works.
// - A read that fails only because the file is locked for a moment (EBUSY, EPERM, EACCES) is retried, never treated as damage.
//   A file that stays locked for the whole wait is left exactly as it is: Dashed shows the .bak copy (or nothing) read-only,
//   refuses every save to that store until it is restarted, and raises a notice. Nothing is ever written over it.
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './paths.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A write that did not reach the disk. Routes answer it with a 503 and a plain sentence; the change is rolled back. */
export class StoreWriteError extends Error {
  constructor(
    readonly storeName: string,
    readonly cause?: unknown,
  ) {
    super(`Dashed could not save ${storeName}`);
  }
}

/** What the owner is told when a data file was unreadable at start. */
export interface StoreNotice {
  /**
   * `recovered`: the last good copy was used. `empty`: nothing usable was left, so Dashed started that file empty.
   * `locked`: another program held the file for the whole wait, so it was left alone and saves to it are refused until a restart.
   */
  kind: 'recovered' | 'empty' | 'locked';
  /** The store name, for example tasks-local. */
  name: string;
  /** A plain sentence for the owner. */
  text: string;
  /** Where the damaged file was kept, when there was one. */
  keptAs?: string;
}

/** How each store is named to the owner. */
const LABELS: Record<string, string> = {
  'tasks-local': 'tasks',
  results: 'task results',
  settings: 'settings',
  agents: 'agents',
  requests: 'requests',
  runs: 'run history',
  'held-runs': 'runs waiting to start',
  needs: 'approvals',
  grants: 'folder grants',
  'dispatch-jobs': 'queued jobs',
  'dispatch-chains': 'chains',
  chainRuns: 'chain history',
  orchestrator: 'Autopilot progress',
  brief: 'daily brief',
  schedules: 'schedules',
  alerts: 'alert settings',
  'spend-ledger': 'spending record',
  reports: 'reports',
  notices: 'notices',
  'keep-sessions': 'kept sessions',
  'worktree-meta': 'agent work folders',
  pids: 'list of running agents',
  'pid-starts': 'list of running agents',
  'claude-usage': 'Claude usage figures',
  'claude-limits': 'Claude limit figures',
};

export const labelFor = (name: string): string => LABELS[name] ?? name;
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-');

export interface JsonStoreOptions {
  /** Replaces the disk write (tests use it to make a write fail). */
  writeFile?: (file: string, text: string) => Promise<void>;
  log?: { warn: (msg: string, extra?: unknown) => void };
  /** Replace the file reads and the quarantine rename (tests use them to simulate a locked file). */
  readFileSync?: (file: string) => string;
  renameSync?: (from: string, to: string) => void;
  /** How long a locked file is waited for at start before it is held read-only. Default 3000 ms. */
  lockWaitMs?: number;
}

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

export class JsonStore {
  private cache = new Map<string, unknown>();
  private queues = new Map<string, Promise<void>>();
  private noticeList: StoreNotice[] = [];
  private noticeHandler?: (n: StoreNotice) => void;
  /** The text last known to be on disk for each store (what a failed write rolls back to). */
  private durableText = new Map<string, string>();
  /** Counts failed writes per store: a write queued before a failure is refused, because it was built on the lost change. */
  private epochs = new Map<string, number>();
  /** Stores whose last write failed, with the reason. */
  private failing = new Map<string, string>();
  private lastWriteAt: string | undefined;
  /** Stores whose file another program kept locked at start: shown read-only, never saved, until Dashed restarts. */
  private held = new Set<string>();

  constructor(
    readonly dir: string,
    private readonly opts: JsonStoreOptions = {},
  ) {
    ensureDir(dir);
  }

  /** Receives every notice, the ones already raised while reading at start included. */
  onNotice(fn: (n: StoreNotice) => void): void {
    this.noticeHandler = fn;
    for (const n of this.noticeList) fn(n);
  }

  /** True when this store's file was locked at start: what is shown is the .bak copy or nothing, not the file's content. */
  isHeld(name: string): boolean {
    return this.held.has(name);
  }

  /** Whether the last write worked. A failed write makes this false until a later write succeeds. */
  health(): { writable: boolean; error?: string; failing?: string[]; lastWriteAt?: string } {
    const names = [...this.failing.keys()];
    return {
      writable: names.length === 0,
      ...(names.length ? { error: this.failing.get(names[0]), failing: names } : {}),
      ...(this.lastWriteAt ? { lastWriteAt: this.lastWriteAt } : {}),
    };
  }

  /** A copy of what last reached the disk for this store (or what was read at start), or undefined when it was never read or written. */
  durable<T = unknown>(name: string): T | undefined {
    const text = this.durableText.get(name);
    return text === undefined ? undefined : (JSON.parse(text) as T);
  }

  private remember(name: string, value: unknown): void {
    try {
      this.durableText.set(name, JSON.stringify(value));
    } catch {
      /* not serialisable: nothing to roll back to */
    }
  }

  private raise(n: StoreNotice): void {
    this.noticeList.push(n);
    this.opts.log?.warn(`${n.text}${n.keptAs ? ` (kept as ${n.keptAs})` : ''}`);
    this.noticeHandler?.(n);
  }

  private file(name: string): string {
    if (!/^[a-z0-9._-]+$/i.test(name)) throw new Error(`bad store name: ${name}`);
    return path.join(this.dir, name.endsWith('.json') ? name : `${name}.json`);
  }

  read<T>(name: string, fallback: T): T {
    if (this.cache.has(name)) return this.cache.get(name) as T;
    const file = this.file(name);
    const label = labelFor(name);
    const main = this.tryParse<T>(file);
    if (main.ok) {
      this.cache.set(name, main.value);
      this.remember(name, main.value);
      return main.value;
    }
    // The main file exists but cannot be read: keep it under a new name for inspection, never overwrite it.
    // A file that is only locked is left exactly where it is.
    const backup = this.tryParse<T>(`${file}.bak`);
    if (main.locked || (!backup.ok && backup.locked)) return this.hold(name, label, backup.ok ? backup.value : fallback);
    const keptMain = main.missing ? undefined : this.quarantine(file);
    if (backup.ok) {
      this.cache.set(name, backup.value);
      this.remember(name, backup.value);
      // Put the good copy back as the main file, so a restart before the next save reads it the normal way. Only when the
      // damaged file was moved aside (or there was none): a damaged file that could not be moved is never overwritten.
      if (main.missing || keptMain) {
        try {
          fs.copyFileSync(`${file}.bak`, file);
        } catch {
          /* it is read from .bak again next time */
        }
      }
      if (!main.missing) {
        this.raise({ kind: 'recovered', name, text: `Dashed restored your ${label} from the last good copy. The most recent change may be missing.`, keptAs: keptMain });
      }
      return backup.value;
    }
    const keptBak = backup.missing ? undefined : this.quarantine(`${file}.bak`);
    if (!main.missing || !backup.missing) {
      this.raise({ kind: 'empty', name, text: `Dashed could not read your ${label}, so it started with none. The damaged file was kept so nothing is lost.`, keptAs: keptMain ?? keptBak });
    }
    this.cache.set(name, fallback);
    this.remember(name, fallback);
    return fallback;
  }

  /**
   * Another program kept this store's file locked for the whole wait. The file is left exactly as it is: what is shown is
   * the .bak copy or the fallback, read-only, and every save to this store is refused until Dashed restarts, because a save
   * would replace the real, newer file with the copy shown here.
   */
  private hold<T>(name: string, label: string, value: T): T {
    this.held.add(name);
    this.failing.set(name, 'Another program is holding the file, so it was left as it is.');
    this.cache.set(name, value);
    this.remember(name, value);
    this.raise({
      kind: 'locked',
      name,
      text: `Dashed could not open your ${label} because another program was using the file. Your file was left exactly as it is, and changes to your ${label} will not be saved until you restart Dashed.`,
    });
    return value;
  }

  private tryParse<T>(file: string): { ok: true; value: T } | { ok: false; missing: boolean; locked?: boolean } {
    const read = this.opts.readFileSync ?? ((f: string) => fs.readFileSync(f, 'utf8'));
    const waitFor = this.opts.lockWaitMs ?? 3000;
    let waited = 0;
    let text = '';
    for (let attempt = 0; ; attempt++) {
      try {
        text = read(file);
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return { ok: false, missing: true };
        const locked = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
        // A lock that lasts a moment is not damage: keep trying for a few seconds before giving up on the file.
        if (locked && waited < waitFor) {
          const ms = Math.min(20 * 2 ** attempt, 500, waitFor - waited);
          sleepSync(ms);
          waited += ms;
          continue;
        }
        return { ok: false, missing: false, locked };
      }
    }
    try {
      return { ok: true, value: JSON.parse(text) as T };
    } catch {
      return { ok: false, missing: false };
    }
  }

  /** Renames an unreadable file to <name>.corrupt-<time>. Returns the new name, or undefined when the rename failed. */
  private quarantine(file: string): string | undefined {
    const target = `${file}.corrupt-${stamp()}`;
    try {
      (this.opts.renameSync ?? fs.renameSync)(file, target);
      return path.basename(target);
    } catch {
      return undefined;
    }
  }

  write<T>(name: string, value: T): Promise<void> {
    const file = this.file(name);
    this.cache.set(name, value);
    const text = JSON.stringify(value, null, 1);
    const writeFile = this.opts.writeFile ?? atomicWrite;
    const epoch = this.epochs.get(name) ?? 0;
    if (this.held.has(name)) {
      // Its file was locked at start: what is in memory is not the file's content, so it must never be written over it.
      const back = this.durableText.get(name);
      if (back !== undefined) this.cache.set(name, JSON.parse(back));
      return Promise.reject(new StoreWriteError(labelFor(name), new Error('Another program was holding this file when Dashed started.')));
    }
    return this.enqueue(file, async () => {
      // An earlier write to this file failed after this one was handed in: this one was built on a change that never
      // reached the disk, so it is refused too instead of being saved on top of the last good copy.
      if ((this.epochs.get(name) ?? 0) !== epoch) {
        throw new StoreWriteError(labelFor(name), new Error('An earlier save of this file failed.'));
      }
      try {
        await writeFile(file, text);
        this.failing.delete(name);
        this.remember(name, JSON.parse(text));
        this.lastWriteAt = new Date().toISOString();
      } catch (err) {
        // The disk did not take it, so the cached copy goes back to the last copy that reached the disk.
        this.epochs.set(name, epoch + 1);
        const back = this.durableText.get(name);
        if (back !== undefined) this.cache.set(name, JSON.parse(back));
        else this.cache.delete(name);
        this.failing.set(name, String((err as Error)?.message ?? err));
        throw new StoreWriteError(labelFor(name), err);
      }
    });
  }

  /** Append one JSON line (run logs). */
  appendLine(relPath: string, obj: unknown): Promise<void> {
    const file = path.join(this.dir, relPath);
    return this.enqueue(file, async () => {
      ensureDir(path.dirname(file));
      await fs.promises.appendFile(file, `${JSON.stringify(obj)}\n`, 'utf8');
    });
  }

  async readLines<T>(relPath: string, limit = 5000): Promise<T[]> {
    const file = path.join(this.dir, relPath);
    // A read sees every line already handed to appendLine: wait for the writes queued on this file first.
    await this.queues.get(file)?.catch(() => undefined);
    let text = '';
    try {
      text = await fs.promises.readFile(file, 'utf8');
    } catch {
      return [];
    }
    const out: T[] = [];
    const lines = text.split('\n');
    for (const line of lines.slice(-limit)) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as T);
      } catch {
        /* partial line from a crash: skip */
      }
    }
    return out;
  }

  /** Wait for every queued write (used on shutdown). */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.queues.values()]);
  }

  private enqueue(key: string, job: () => Promise<void>): Promise<void> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    this.queues.set(key, next);
    const cleanup = () => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    };
    next.then(cleanup, cleanup);
    return next;
  }
}

function parses(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export async function atomicWrite(file: string, text: string): Promise<void> {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const fh = await fs.promises.open(tmp, 'w');
  try {
    await fh.writeFile(text, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
  // .bak is only rotated from a main file that still parses, so a damaged main file never replaces the last good copy.
  // A file that is not JSON is copied as it is.
  try {
    const previous = await fs.promises.readFile(file, 'utf8');
    if (!file.endsWith('.json') || parses(previous)) await fs.promises.copyFile(file, `${file}.bak`);
  } catch {
    /* first write: no previous version */
  }
  let lastErr: unknown;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await fs.promises.rename(tmp, file);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
      await sleep(25 * 2 ** attempt);
    }
  }
  try {
    await fs.promises.unlink(tmp);
  } catch {
    /* ignore */
  }
  throw lastErr;
}
