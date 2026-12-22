// Backup and restore of Dashed's data folder. Plain Node, no imports from the rest of the server, so the command line
// (npm run backup, npm run restore) and the app (POST /api/backup) share one implementation.
//
// A backup is a folder: manifest.json plus a copy of the data files. What is NOT copied: sign-in and session tokens,
// the request form's secret link part, the env file, pid and port files, launch.url, logs, run output folders and worktrees,
// process id lists, caches, and damaged-file copies. Those are either secrets, or only mean something to the running process.
//
// Uploads never change once saved, so a backup links an upload that is unchanged since the last backup to that backup's copy
// (a hard link, falling back to a copy) instead of storing it again. Files that change in place are always real copies.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BACKUP_FORMAT = 1;
export const BACKUP_KEEP = 10;
export const BACKUPS_DIRNAME = 'backups';
const MANIFEST = 'manifest.json';
const AUDIT_DIRNAME = 'audit';
/** A backup folder with no manifest older than this is a leftover of a crash and is removed. */
const UNFINISHED_MS = 3600_000;

/** Top-level names never copied (exact). */
export const SKIP_NAMES = new Set([
  BACKUPS_DIRNAME,
  'logs',
  'outputs',
  'worktrees',
  'scratch',
  'no-git-hooks',
  'env',
  'pid',
  'port',
  'launch.url',
  'session.token',
  'hook.token',
  'stop.token',
  'request-desk.slug',
  'request-desk.issued',
  'scheduler.lock',
  'pids.json',
  'pid-starts.json',
  'worktree-meta.json',
  'catalogue-cache.json',
]);
/** Top-level name patterns never copied. */
const SKIP_PATTERNS = [/\.tmp$/, /\.bak$/, /\.corrupt-/, /\.dashed-backup-/, /\.token$/];

export interface ManifestFile {
  path: string;
  bytes: number;
  sha256: string;
}
export interface BackupManifest {
  app: 'dashed';
  format: number;
  /** package.json version of the Dashed that made it. */
  version: string;
  created: string;
  files: ManifestFile[];
}


function skipped(name: string): boolean {
  return SKIP_NAMES.has(name) || SKIP_PATTERNS.some((re) => re.test(name));
}

/** Every file to back up, as posix paths relative to the data folder. */
export function listBackupFiles(dataDir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(dataDir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && skipped(e.name)) continue;
      if (rel && SKIP_PATTERNS.some((re) => re.test(e.name))) continue;
      if (e.isSymbolicLink()) continue; // never follow a link out of the data folder
      if (e.isDirectory()) walk(next);
      else if (e.isFile()) out.push(next);
    }
  };
  walk('');
  return out.sort();
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/** The folder name for a backup made at `at`. */
export const backupName = (at: Date): string => `dashed-backup-${at.toISOString().replace(/[:.]/g, '-')}`;

export interface BackupResult {
  dir: string;
  name: string;
  manifest: BackupManifest;
  bytes: number;
}

/** The newest finished backup in `parent`, with its manifest, or undefined. */
function newestBackup(parent: string): { dir: string; manifest: BackupManifest } | undefined {
  const newest = listBackups(parent)[0];
  if (!newest) return undefined;
  try {
    const dir = path.join(parent, newest.name);
    return { dir, manifest: JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')) as BackupManifest };
  } catch {
    return undefined;
  }
}

/**
 * Copies the data into a new timestamped folder inside `parent` and writes its manifest last. A backup that fails part way
 * is removed, so no half copy is left behind.
 */
export async function createBackup(
  dataDir: string,
  parent: string,
  opts: { version: string; now?: Date; copyFile?: (from: string, to: string) => Promise<void> },
): Promise<BackupResult> {
  const at = opts.now ?? new Date();
  const name = backupName(at);
  const dir = path.join(parent, name);
  const previous = newestBackup(parent);
  const copyFile = opts.copyFile ?? ((from: string, to: string) => fs.promises.copyFile(from, to));
  fs.mkdirSync(dir, { recursive: true });
  try {
    const files: ManifestFile[] = [];
    for (const rel of listBackupFiles(dataDir)) {
      const from = path.join(dataDir, rel);
      const to = path.join(dir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      let linked: ManifestFile | undefined;
      if (previous && rel.startsWith('uploads/')) {
        const old = previous.manifest.files.find((f) => f.path === rel);
        try {
          if (old && (await sha256(from)) === old.sha256) {
            fs.linkSync(path.join(previous.dir, ...rel.split('/')), to);
            linked = { path: rel, bytes: old.bytes, sha256: old.sha256 };
          }
        } catch {
          linked = undefined; // cannot link (another drive, or the old copy is gone): copy it as usual
        }
      }
      if (linked) {
        files.push(linked);
        continue;
      }
      try {
        await copyFile(from, to);
      } catch (err) {
        // A file removed while copying (a finished run's temp file) is not part of the backup.
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw err;
      }
      const stat = fs.statSync(to);
      files.push({ path: rel, bytes: stat.size, sha256: await sha256(to) });
    }
    const manifest: BackupManifest = { app: 'dashed', format: BACKUP_FORMAT, version: opts.version, created: at.toISOString(), files };
    // The manifest is written last, so a folder without one is an unfinished backup that restore refuses.
    fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 1), 'utf8');
    return { dir, name, manifest, bytes: files.reduce((n, f) => n + f.bytes, 0) };
  } catch (err) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* left for the next prune */
    }
    throw err;
  }
}

export interface VerifyResult {
  ok: boolean;
  problems: string[];
  manifest?: BackupManifest;
}

/** Checks a backup folder: the manifest reads, every listed file is there, and every checksum matches. */
export async function verifyBackup(folder: string): Promise<VerifyResult> {
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(folder, MANIFEST), 'utf8')) as BackupManifest;
  } catch {
    return { ok: false, problems: [`${folder} has no readable manifest.json, so it is not a finished Dashed backup.`] };
  }
  if (manifest?.app !== 'dashed' || manifest.format !== BACKUP_FORMAT || !Array.isArray(manifest.files)) {
    return { ok: false, problems: ['The manifest is not from this version of Dashed, so the backup was not restored.'] };
  }
  const problems: string[] = [];
  for (const f of manifest.files) {
    const parts = typeof f?.path === 'string' ? f.path.split('/') : [];
    // Anything a backup never contains (sign-in keys, the request form link, pid and port files, logs) is refused too:
    // a hand-made or foreign backup must not plant one.
    const clean = parts.map((p) => p.replace(/[. ]+$/, '').toLowerCase());
    const forbidden = clean.length > 0 && (skipped(clean[0]) || SKIP_PATTERNS.some((re) => re.test(clean[clean.length - 1])));
    if (!parts.length || forbidden || parts.some((p) => !p || p === '.' || p === '..' || /[\\:]/.test(p))) {
      problems.push(`The manifest lists a path that is not allowed: ${String(f?.path).slice(0, 80)}`);
      continue;
    }
    const file = path.join(folder, ...parts);
    try {
      const sum = await sha256(file);
      if (sum !== f.sha256) problems.push(`${f.path} does not match its checksum.`);
    } catch {
      problems.push(`${f.path} is missing from the backup.`);
    }
  }
  return { ok: problems.length === 0, problems, manifest };
}

/**
 * Puts a verified backup in place. The data folder that is there now is moved to `<data folder>.before-restore-<time>`
 * (nothing is deleted), the backup is copied into a fresh data folder, and the backups folder stays with the live data.
 * The caller has already made sure Dashed is not running.
 */
export async function restoreBackup(
  dataDir: string,
  folder: string,
  opts: { now?: Date; copyFileSync?: (from: string, to: string) => void; rmSync?: (p: string, o: fs.RmOptions) => void } = {},
): Promise<{ movedTo?: string; files: number }> {
  const copy = opts.copyFileSync ?? fs.copyFileSync;
  const remove = opts.rmSync ?? fs.rmSync;
  const checked = await verifyBackup(folder);
  if (!checked.ok || !checked.manifest) throw new Error(checked.problems[0] ?? 'The backup could not be verified.');
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const movedTo = `${dataDir}.before-restore-${stamp}`;
  let source = path.resolve(folder);
  const hadData = fs.existsSync(dataDir);
  if (hadData) {
    fs.renameSync(dataDir, movedTo);
    // A backup kept inside the data folder moved with it.
    const rel = path.relative(path.resolve(dataDir), source);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) source = path.join(movedTo, rel);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  // Folders carried over from the data being replaced, moved back first if anything goes wrong.
  const carried: [from: string, to: string][] = [];
  // The live activity log is kept whole: what happened since the backup was made must not be lost.
  const keepAudit = hadData && fs.existsSync(path.join(movedTo, AUDIT_DIRNAME));
  try {
    for (const f of checked.manifest.files) {
      if (keepAudit && f.path.startsWith(`${AUDIT_DIRNAME}/`)) continue;
      const to = path.join(dataDir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      copy(path.join(source, ...f.path.split('/')), to);
    }
    // Keep the backup history and the activity log with the live data.
    for (const dir of keepAudit ? [BACKUPS_DIRNAME, AUDIT_DIRNAME] : [BACKUPS_DIRNAME]) {
      const from = path.join(movedTo, dir);
      if (hadData && fs.existsSync(from)) {
        const to = path.join(dataDir, dir);
        fs.renameSync(from, to);
        carried.push([from, to]);
      }
    }
    recordRestore(dataDir, opts.now ?? new Date(), path.basename(path.resolve(folder)), hadData ? movedTo : undefined);
  } catch (err) {
    // Put everything back the way it was. If even that fails, say where the old data is.
    try {
      for (const [from, to] of carried.reverse()) fs.renameSync(to, from);
      remove(dataDir, { recursive: true, force: true });
      if (hadData) fs.renameSync(movedTo, dataDir);
    } catch {
      throw new Error(`${(err as Error).message} Putting your old data back also failed. Your old data is safe in ${movedTo}.`);
    }
    throw err;
  }
  return { ...(hadData ? { movedTo } : {}), files: checked.manifest.files.length };
}

/** Appends the data.restored line to the live activity log (plain Node: this file has no imports from the server). */
function recordRestore(dataDir: string, at: Date, backup: string, movedTo: string | undefined): void {
  const dir = path.join(dataDir, AUDIT_DIRNAME);
  fs.mkdirSync(dir, { recursive: true });
  const event = {
    ts: at.toISOString(),
    kind: 'data.restored',
    actor: 'you',
    summary: movedTo ? `Data restored from ${backup}. The data before it was kept in ${path.basename(movedTo)}. The activity log was kept in place and is not in that folder.` : `Data restored from ${backup}.`,
    ids: { backup, ...(movedTo ? { beforeRestore: path.basename(movedTo) } : {}) },
  };
  fs.appendFileSync(path.join(dir, `${at.toISOString().slice(0, 7)}.jsonl`), `${JSON.stringify(event)}\n`, 'utf8');
}

export interface BackupInfo {
  name: string;
  created: string;
  version: string;
  files: number;
  bytes: number;
}

/** The finished backups in a folder, newest first. */
export function listBackups(parent: string): BackupInfo[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(parent);
  } catch {
    return [];
  }
  const out: BackupInfo[] = [];
  for (const name of names) {
    if (!name.startsWith('dashed-backup-')) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(parent, name, MANIFEST), 'utf8')) as BackupManifest;
      if (m?.app !== 'dashed' || !Array.isArray(m.files)) continue;
      out.push({ name, created: m.created, version: m.version, files: m.files.length, bytes: m.files.reduce((n, f) => n + (f.bytes || 0), 0) });
    } catch {
      /* unfinished or not ours */
    }
  }
  return out.sort((a, b) => b.created.localeCompare(a.created));
}

/**
 * Removes the oldest backups beyond `keep`, and any dashed-backup-* folder without a manifest that is older than an hour
 * (a backup that crashed part way). Returns the names removed. Nothing else is touched.
 */
export function pruneBackups(parent: string, keep = BACKUP_KEEP): string[] {
  const removed: string[] = [];
  try {
    for (const name of fs.readdirSync(parent)) {
      if (!name.startsWith('dashed-backup-')) continue;
      const dir = path.join(parent, name);
      if (fs.existsSync(path.join(dir, MANIFEST))) continue;
      if (Date.now() - fs.statSync(dir).mtimeMs < UNFINISHED_MS) continue;
      fs.rmSync(dir, { recursive: true, force: true });
      removed.push(name);
    }
  } catch {
    /* nothing to clean, or in use */
  }
  for (const b of listBackups(parent).slice(keep)) {
    try {
      fs.rmSync(path.join(parent, b.name), { recursive: true, force: true });
      removed.push(b.name);
    } catch {
      /* in use: stays until next time */
    }
  }
  return removed;
}

