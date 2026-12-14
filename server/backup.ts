// Backup and restore of Dashed's data folder. Plain Node, no imports from the rest of the server, so the command line
// (npm run backup, npm run restore) and the app (POST /api/backup) share one implementation.
//
// A backup is a folder: manifest.json plus a copy of the data files. What is NOT copied: sign-in and session tokens,
// the request form's secret link part, the env file, pid and port files, launch.url, logs, run output folders and worktrees,
// process id lists, caches, and damaged-file copies. Those are either secrets, or only mean something to the running process.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BACKUP_FORMAT = 1;
export const BACKUP_KEEP = 10;
export const BACKUPS_DIRNAME = 'backups';
const MANIFEST = 'manifest.json';

/** Top-level names never copied (exact). */
const SKIP_NAMES = new Set([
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

/** Copies the data into a new timestamped folder inside `parent` and writes its manifest last. */
export async function createBackup(dataDir: string, parent: string, opts: { version: string; now?: Date }): Promise<BackupResult> {
  const at = opts.now ?? new Date();
  const name = backupName(at);
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  const files: ManifestFile[] = [];
  for (const rel of listBackupFiles(dataDir)) {
    const from = path.join(dataDir, rel);
    const to = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      await fs.promises.copyFile(from, to);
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
    if (!parts.length || parts.some((p) => !p || p === '.' || p === '..' || /[\\:]/.test(p))) {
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
export async function restoreBackup(dataDir: string, folder: string, opts: { now?: Date } = {}): Promise<{ movedTo?: string; files: number }> {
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
  try {
    for (const f of checked.manifest.files) {
      const to = path.join(dataDir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(source, ...f.path.split('/')), to);
    }
    // Keep the backup history with the live data.
    const kept = path.join(movedTo, BACKUPS_DIRNAME);
    if (hadData && fs.existsSync(kept)) fs.renameSync(kept, path.join(dataDir, BACKUPS_DIRNAME));
  } catch (err) {
    // Put everything back the way it was.
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (hadData) fs.renameSync(movedTo, dataDir);
    throw err;
  }
  return { ...(hadData ? { movedTo } : {}), files: checked.manifest.files.length };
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

/** Removes the oldest backups beyond `keep`. Returns the names removed. Only folders named dashed-backup-* with a manifest are touched. */
export function pruneBackups(parent: string, keep = BACKUP_KEEP): string[] {
  const removed: string[] = [];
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

