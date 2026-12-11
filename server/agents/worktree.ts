// Private git worktrees for change agents.
// A change agent in a git project edits its own copy at <data>/worktrees/<runId> on branch
// dashed/<runId>. At the end the owner gets one diff: Apply commits it on that branch, Discard removes
// the copy and the branch. Nothing here ever pushes, and nothing outside WORKTREES_DIR is removed.
//
// Every git call goes through execFile('git', args) with no shell, a 60 second timeout and the
// cleaned agent environment (no tokens or keys).
import { execFile } from 'node:child_process';
import path from 'node:path';
import type { DiffStat } from '../../shared/types.ts';
import { DATA_DIR, WORKTREES_DIR, canonical, ensureDir, exists, sameOrInside } from '../paths.ts';
import { sdkEnv } from './sdk-env.ts';

export const GIT_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;
/** An empty folder used as core.hooksPath when Dashed commits, so no repository hook runs. */
const NO_HOOKS_DIR = path.join(DATA_DIR, 'no-git-hooks');

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly result: GitResult,
  ) {
    super(message);
  }
}

/** The cleaned agent environment plus settings that keep git from ever prompting. */
export function gitEnv(): Record<string, string | undefined> {
  return { ...sdkEnv(), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_PAGER: 'cat', PAGER: 'cat', LC_ALL: 'C' };
}

/**
 * Run git with an argument array in `cwd`. Resolves with the exit code instead of throwing when
 * `allowFail` is set; otherwise a non-zero exit throws GitError with git's own message.
 */
export function runGit(args: string[], cwd: string, opts: { allowFail?: boolean; timeoutMs?: number; env?: Record<string, string | undefined> } = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const done = (result: GitResult) => {
      if (result.code !== 0 && !opts.allowFail) {
        const why = (result.stderr || result.stdout).trim().split(/\r?\n/).slice(-3).join(' ');
        reject(new GitError(`git ${args.find((a) => !a.startsWith('-')) ?? ''} failed: ${why || `exit code ${result.code}`}`, result));
      } else resolve(result);
    };
    try {
      const child = execFile(
        'git',
        args,
        { cwd, timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true, env: opts.env ?? gitEnv(), encoding: 'utf8' },
        (err, stdout, stderr) => {
          if (!err) return done({ stdout, stderr, code: 0 });
          const e = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean };
          const code = typeof e.code === 'number' ? e.code : e.killed ? 124 : 1;
          const extra = typeof e.code === 'string' ? `${e.code} ${e.message}` : e.killed ? 'git took too long and was stopped' : '';
          done({ stdout: stdout ?? '', stderr: `${stderr ?? ''}${extra ? `\n${extra}` : ''}`, code });
        },
      );
      child.on('error', () => undefined); // reported through the callback
    } catch (err) {
      // EINVAL and friends are thrown synchronously on Windows.
      done({ stdout: '', stderr: String((err as Error)?.message ?? err), code: 127 });
    }
  });
}

/** True when `folder` is inside a git work tree. Never throws. */
export async function isGitRepo(folder: string): Promise<boolean> {
  if (!exists(folder)) return false;
  const r = await runGit(['rev-parse', '--is-inside-work-tree'], folder, { allowFail: true });
  return r.code === 0 && r.stdout.trim() === 'true';
}

/** The repository's top folder (canonical) for any folder inside it. */
export async function repoTopOf(folder: string): Promise<string> {
  const r = await runGit(['rev-parse', '--show-toplevel'], folder);
  return canonical(r.stdout.trim());
}

export interface CreatedWorktree {
  worktree: string; // canonical path of the private copy (repository top level)
  branch: string; // dashed/<runId>
  base: string; // commit the branch started from
  repoTop: string; // canonical top folder of the owner's own checkout
  subdir: string; // the run folder relative to the repository top ('' when it is the top)
}

/** Guard: only folders inside WORKTREES_DIR and branches named dashed/... are ever removed. */
function assertOwned(worktree: string, branch?: string): void {
  const wt = canonical(worktree);
  if (!sameOrInside(wt, WORKTREES_DIR) || canonical(WORKTREES_DIR).toLowerCase() === wt.toLowerCase()) {
    throw new Error(`Dashed only removes its own worktrees, not ${worktree}`);
  }
  if (branch !== undefined && !/^dashed\/[A-Za-z0-9._-]+$/.test(branch)) {
    throw new Error(`Dashed only deletes its own branches, not ${branch}`);
  }
}

/**
 * git worktree add -b dashed/<runId> <WORKTREES_DIR>/<runId> <startPoint|HEAD>, run from the
 * repository top level. `startPoint` lets a follow-up continue from an applied branch.
 */
export async function createWorktree(folder: string, runId: string, startPoint = 'HEAD'): Promise<CreatedWorktree> {
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error('Bad run id for a worktree');
  const repoTop = await repoTopOf(folder);
  const branch = `dashed/${runId}`;
  ensureDir(WORKTREES_DIR);
  const target = path.join(WORKTREES_DIR, runId);
  if (exists(target)) throw new Error(`A worktree for ${runId} already exists`);
  await runGit(['worktree', 'add', '-b', branch, target, startPoint], repoTop);
  const worktree = canonical(target);
  const base = (await runGit(['rev-parse', 'HEAD'], worktree)).stdout.trim();
  const rel = path.relative(repoTop, canonical(folder)); // case-insensitive on Windows
  const subdir = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : '';
  return { worktree, branch, base, repoTop, subdir };
}

/** Parse `git diff --numstat` output. Binary files count as a file with no line counts. */
export function parseNumstat(text: string): DiffStat {
  const stat: DiffStat = { files: 0, insertions: 0, deletions: 0 };
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!m) continue;
    stat.files++;
    if (m[1] !== '-') stat.insertions += Number(m[1]);
    if (m[2] !== '-') stat.deletions += Number(m[2]);
  }
  return stat;
}

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv'];

/**
 * Everything the agent changed in its worktree, untracked files included: git add -A, then
 * git diff --cached against `base` (the commit the branch started from) or HEAD.
 */
export async function diff(worktree: string, base?: string): Promise<{ text: string; stat: DiffStat }> {
  assertOwned(worktree);
  await runGit(['add', '-A'], worktree);
  const against = base ? ['--cached', base] : ['--cached'];
  const text = (await runGit(['-c', 'core.quotepath=off', 'diff', ...DIFF_FLAGS, ...against], worktree)).stdout;
  const numstat = (await runGit(['diff', '--numstat', ...DIFF_FLAGS, ...against], worktree)).stdout;
  return { text, stat: parseNumstat(numstat) };
}

/** The diff of an applied branch after its worktree folder was removed. */
export async function branchDiff(repoTop: string, base: string, branch: string): Promise<{ text: string; stat: DiffStat }> {
  if (!/^[0-9a-f]{7,64}$/i.test(base) || !/^dashed\/[A-Za-z0-9._-]+$/.test(branch)) return { text: '', stat: { files: 0, insertions: 0, deletions: 0 } };
  const text = (await runGit(['-c', 'core.quotepath=off', 'diff', ...DIFF_FLAGS, base, branch, '--'], repoTop)).stdout;
  const numstat = (await runGit(['diff', '--numstat', ...DIFF_FLAGS, base, branch, '--'], repoTop)).stdout;
  return { text, stat: parseNumstat(numstat) };
}

/**
 * Commit everything in the worktree on its dashed/<runId> branch. Never pushes. Repository hooks
 * are switched off for this one commit (an agent could have edited a tracked hook script).
 */
export async function applyWorktree(worktree: string, message: string): Promise<{ commit: string; committed: boolean }> {
  assertOwned(worktree);
  ensureDir(NO_HOOKS_DIR);
  await runGit(['add', '-A'], worktree);
  const staged = await runGit(['diff', '--cached', '--quiet'], worktree, { allowFail: true });
  let committed = false;
  if (staged.code === 1) {
    const msg = message.replace(/\r/g, '').trim() || 'Changes made by a Dashed agent';
    await runGit(['-c', `core.hooksPath=${NO_HOOKS_DIR}`, 'commit', '-m', msg], worktree);
    committed = true;
  }
  const commit = (await runGit(['rev-parse', 'HEAD'], worktree)).stdout.trim();
  return { commit, committed };
}

async function commonGitDir(worktree: string): Promise<string | undefined> {
  if (!exists(worktree)) return undefined;
  const r = await runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], worktree, { allowFail: true });
  return r.code === 0 && r.stdout.trim() ? canonical(r.stdout.trim()) : undefined;
}

/** Where to run worktree commands from: the main checkout (never the worktree being removed). */
async function mainCheckout(worktree: string, repoTop?: string): Promise<string> {
  if (repoTop && exists(repoTop)) return repoTop;
  const common = await commonGitDir(worktree);
  if (common) return path.dirname(common);
  throw new Error('Dashed could not find the project this worktree belongs to.');
}

/** Remove the worktree folder but keep its branch (used after Apply). */
export async function removeWorktreeFolder(worktree: string, repoTop?: string): Promise<void> {
  assertOwned(worktree);
  const main = await mainCheckout(worktree, repoTop);
  const r = await runGit(['worktree', 'remove', '--force', worktree], main, { allowFail: true });
  if (r.code !== 0) await runGit(['worktree', 'prune'], main, { allowFail: true });
}

/** Discard: git worktree remove --force, then git branch -D dashed/<runId>. */
export async function discardWorktree(worktree: string, branch: string, repoTop?: string): Promise<void> {
  assertOwned(worktree, branch);
  const main = await mainCheckout(worktree, repoTop);
  const r = await runGit(['worktree', 'remove', '--force', worktree], main, { allowFail: true });
  if (r.code !== 0) {
    if (exists(worktree)) throw new GitError(`Could not remove the private copy: ${(r.stderr || r.stdout).trim()}`, r);
    await runGit(['worktree', 'prune'], main, { allowFail: true });
  }
  const b = await runGit(['branch', '-D', branch], main, { allowFail: true });
  if (b.code !== 0 && !/not found/i.test(b.stderr)) throw new GitError(`Could not delete branch ${branch}: ${b.stderr.trim()}`, b);
}
