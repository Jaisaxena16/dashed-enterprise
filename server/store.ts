// Crash-safe JSON storage for a single-user local app.
// Writes go to a temp file, are fsynced, then renamed into place. Windows antivirus and indexers
// briefly lock files, so renames retry; the previous version is kept as .bak and read if the
// main file is ever unreadable. Writes to one file are serialised.
//
// Data safety rules:
// - A main file that cannot be parsed is renamed to <name>.corrupt-<time> and kept, never overwritten.
// - .bak is only rotated from a main file that still parses, so a damaged file never replaces the last good copy.
// - Using the .bak copy, or starting a file empty, raises a notice the app shows to the owner.
// - A write that fails rolls the cached copy back, rejects with StoreWriteError, and health() says writable: false
//   until a later write works.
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
  /** `recovered`: the last good copy was used. `empty`: nothing usable was left, so Dashed started that file empty. */
  kind: 'recovered' | 'empty';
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
  settings: 'settings',
  agents: 'agents',
  requests: 'requests',
  runs: 'run history',
  needs: 'approvals',
  grants: 'folder grants',
  'dispatch-jobs': 'queued jobs',
  'dispatch-chains': 'chains',
};

export const labelFor = (name: string): string => LABELS[name] ?? name;
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-');

export interface JsonStoreOptions {
  /** Replaces the disk write (tests use it to make a write fail). */
  writeFile?: (file: string, text: string) => Promise<void>;
  log?: { warn: (msg: string, extra?: unknown) => void };
}

export class JsonStore {
  private cache = new Map<string, unknown>();
  private queues = new Map<string, Promise<void>>();
  private noticeList: StoreNotice[] = [];
  private noticeHandler?: (n: StoreNotice) => void;
  private lastWriteError: string | undefined;
  private lastWriteAt: string | undefined;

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

  /** Whether the last write worked. A failed write makes this false until a later write succeeds. */
  health(): { writable: boolean; error?: string; lastWriteAt?: string } {
    return {
      writable: this.lastWriteError === undefined,
      ...(this.lastWriteError ? { error: this.lastWriteError } : {}),
      ...(this.lastWriteAt ? { lastWriteAt: this.lastWriteAt } : {}),
    };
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
      return main.value;
    }
    // The main file exists but cannot be read: keep it under a new name for inspection, never overwrite it.
    const keptMain = main.missing ? undefined : this.quarantine(file);
    const backup = this.tryParse<T>(`${file}.bak`);
    if (backup.ok) {
      this.cache.set(name, backup.value);
      // Put the good copy back as the main file, so a restart before the next save reads it the normal way.
      try {
        fs.copyFileSync(`${file}.bak`, file);
      } catch {
        /* it is read from .bak again next time */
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
    return fallback;
  }

  private tryParse<T>(file: string): { ok: true; value: T } | { ok: false; missing: boolean } {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      return { ok: false, missing: (err as NodeJS.ErrnoException).code === 'ENOENT' };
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
      fs.renameSync(file, target);
      return path.basename(target);
    } catch {
      return undefined;
    }
  }

  write<T>(name: string, value: T): Promise<void> {
    const file = this.file(name);
    const had = this.cache.has(name);
    const previous = this.cache.get(name);
    this.cache.set(name, value);
    const text = JSON.stringify(value, null, 1);
    const writeFile = this.opts.writeFile ?? atomicWrite;
    return this.enqueue(file, async () => {
      try {
        await writeFile(file, text);
        this.lastWriteError = undefined;
        this.lastWriteAt = new Date().toISOString();
      } catch (err) {
        // The disk did not take it, so the cached copy goes back to what the disk holds.
        if (this.cache.get(name) === value) {
          if (had) this.cache.set(name, previous);
          else this.cache.delete(name);
        }
        this.lastWriteError = String((err as Error)?.message ?? err);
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
