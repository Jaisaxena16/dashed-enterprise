// Crash-safe JSON storage for a single-user local app.
// Writes go to a temp file, are fsynced, then renamed into place. Windows antivirus and indexers
// briefly lock files, so renames retry; the previous version is kept as .bak and read if the
// main file is ever unreadable. Writes to one file are serialised.
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './paths.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class JsonStore {
  private cache = new Map<string, unknown>();
  private queues = new Map<string, Promise<void>>();

  constructor(readonly dir: string) {
    ensureDir(dir);
  }

  private file(name: string): string {
    if (!/^[a-z0-9._-]+$/i.test(name)) throw new Error(`bad store name: ${name}`);
    return path.join(this.dir, name.endsWith('.json') ? name : `${name}.json`);
  }

  read<T>(name: string, fallback: T): T {
    if (this.cache.has(name)) return this.cache.get(name) as T;
    const file = this.file(name);
    for (const candidate of [file, `${file}.bak`]) {
      try {
        const value = JSON.parse(fs.readFileSync(candidate, 'utf8')) as T;
        this.cache.set(name, value);
        return value;
      } catch {
        /* try the next candidate */
      }
    }
    this.cache.set(name, fallback);
    return fallback;
  }

  write<T>(name: string, value: T): Promise<void> {
    this.cache.set(name, value);
    const file = this.file(name);
    const text = JSON.stringify(value, null, 1);
    return this.enqueue(file, () => atomicWrite(file, text));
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
  try {
    await fs.promises.copyFile(file, `${file}.bak`);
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
