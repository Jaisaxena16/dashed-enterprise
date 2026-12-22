// Claude Code sessions in one place: every session on this computer (Claude Desktop, VS Code, terminal and
// Dashed's own SDK runs), which app started it, and whether it is working, waiting for the owner or idle.
// - The list comes from the SDK's listSessions every 20 seconds and right after a hook event.
// - The app comes from "entrypoint" in the first 64 KB of the transcript. Transcripts can be over
//   250 MB, so a transcript is never read past that first 64 KB.
// - The optional session hook (scripts/session-hook.mjs) tells Dashed the moment a session needs the owner.
//   Installing it backs up ~/.claude/settings.json and adds three entries without touching anything else.
import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { ListSessionsOptions, SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type { SessionHookEvent } from '../../shared/api.ts';
import type { IntegrationStatus, SessionApp, SessionInfo } from '../../shared/types.ts';
import type { BaseDeps, CreateSessions, Runner, Sessions } from '../contracts.ts';
import { HttpError } from '../http.ts';
import { CLAUDE_DIR, DATA_DIR, PROJECT_DIR, canonical, dataPath, shortFolder } from '../paths.ts';
import { isAbsolutePath } from '../platform.ts';
import { redact, truncate } from '../redact.ts';
import { atomicWrite } from '../store.ts';

const POLL_MS = 20_000;
const ACTIVE_MS = 2 * 60_000;
export const HEAD_BYTES = 64 * 1024;
/** A hook counts as newer than the transcript when it arrived no more than this before the last write. */
const HOOK_TOLERANCE_MS = 5_000;
const RESCAN_MIN_MS = 15_000;
const LIST_LIMIT = 200;
const EMIT_LIMIT = 60;
const MARK_TTL_MS = 24 * 60 * 60_000;
const HEAD_CONCURRENCY = 8;

/** The three events the Dashed hook is installed for. */
export const HOOK_EVENTS = ['Notification', 'Stop', 'UserPromptSubmit'] as const;
const KNOWN_EVENTS = new Set<string>(['Notification', 'Stop', 'UserPromptSubmit', 'SessionStart', 'SessionEnd']);
const SESSION_ID = /^[A-Za-z0-9-]{8,64}$/;

export const DEFAULT_HOOK_SCRIPT = path.join(PROJECT_DIR, 'scripts', 'session-hook.mjs');

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const isPlainObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- pure helpers (tested directly)

export function appFor(entrypoint?: string): SessionApp {
  switch (entrypoint) {
    case 'claude-desktop':
      return 'desktop';
    case 'claude-vscode':
      return 'vscode';
    case 'cli':
      return 'terminal';
    case 'sdk-ts':
    case 'sdk-cli':
      return 'dashed';
    default:
      return 'other';
  }
}

/** Entrypoint and first timestamp from the start of a transcript (at most the first 64 KB). */
export function parseHead(text: string): { entrypoint?: string; createdAt?: string } {
  let entrypoint: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.includes('"entrypoint"')) continue;
    try {
      const value = (JSON.parse(line) as Json).entrypoint;
      if (typeof value === 'string' && value) {
        entrypoint = value;
        break;
      }
    } catch {
      // The 64 KB cut can end mid-line: fall back to the key itself.
      const m = /"entrypoint"\s*:\s*"([A-Za-z0-9._-]{1,64})"/.exec(line);
      if (m) {
        entrypoint = m[1];
        break;
      }
    }
  }
  const ts = /"timestamp"\s*:\s*"([0-9T:.+Z-]{10,40})"/.exec(text)?.[1];
  const t = ts ? Date.parse(ts) : NaN;
  return { entrypoint, createdAt: Number.isFinite(t) ? new Date(t).toISOString() : undefined };
}

export interface HookMark {
  kind: 'waiting' | 'idle';
  at: number;
  message?: string;
}

/** active: written in the last 2 minutes; waiting: a Notification arrived after the last write; else idle. */
export function sessionState(lastModified: number, mark: HookMark | undefined, now: number): Pick<SessionInfo, 'state' | 'waitingMessage'> {
  if (mark && mark.at >= lastModified - HOOK_TOLERANCE_MS) {
    if (mark.kind === 'waiting') return { state: 'waiting', waitingMessage: mark.message };
    return { state: 'idle' };
  }
  return { state: now - lastModified < ACTIVE_MS ? 'active' : 'idle' };
}

/** Calendar date in local time, for example "2026-11-16". */
export function localDay(t: number): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

function oneLine(s: string, max: number): string {
  return redact(truncate(s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(), max));
}

function titleOf(s: SDKSessionInfo): string {
  return oneLine(s.customTitle || s.summary || s.firstPrompt || '', 120) || 'Untitled session';
}

// ---------------------------------------------------------------- settings.json hook entries

/**
 * The command Claude Code runs. Windows: `node "script"`. Mac and Linux: the full path of the Node that runs Dashed, so the hook
 * does not depend on a PATH a Dock or launcher start does not have, with both paths in single quotes for the shell.
 */
export function hookCommand(script: string, platform: NodeJS.Platform = process.platform, execPath: string = process.execPath, dataDir = ''): string {
  if (platform === 'win32') return dataDir ? `node "${script}" "${dataDir.replace(/\\+$/, '')}"` : `node "${script}"`;
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [execPath, script, ...(dataDir ? [dataDir] : [])].map(quote).join(' ');
}

/** The data folder to name in the hook command: none when it is the default one. */
function hookDataDir(): string {
  const port = process.env.DASHED_PORT;
  return process.env.DASHED_DATA_DIR?.trim() || (port && port !== '4650') ? DATA_DIR : '';
}

const normCmd = (s: string): string => s.replace(/\//g, '\\').toLowerCase();

function isOurHook(hook: unknown, script: string): boolean {
  const h = obj(hook);
  const target = normCmd(script);
  return [str(h.command), ...arr(h.args).map(str)].some((part) => part && normCmd(part).includes(target));
}

function groupHasOurs(group: unknown, script: string): boolean {
  return arr(obj(group).hooks).some((h) => isOurHook(h, script));
}

function ourEntry(script: string): Json {
  return { matcher: '', hooks: [{ type: 'command', command: hookCommand(script, process.platform, process.execPath, hookDataDir()), timeout: 5 }] };
}

const shapeError = () =>
  new HttpError(409, 'The hooks section of your Claude Code settings has an unexpected shape, so Dashed left the file unchanged.');

/** Adds the Dashed entry to each hook event that lacks it. Returns true when anything changed. */
export function addHookEntries(settings: Json, script: string): boolean {
  if (settings.hooks !== undefined && !isPlainObject(settings.hooks)) throw shapeError();
  const hooks: Json = isPlainObject(settings.hooks) ? settings.hooks : {};
  let changed = false;
  for (const event of HOOK_EVENTS) {
    const current = hooks[event];
    if (current !== undefined && !Array.isArray(current)) throw shapeError();
    const list = Array.isArray(current) ? current : [];
    const wanted = ourEntry(script);
    const command = (wanted.hooks as Json[])[0].command;
    const ours = list.filter((g) => groupHasOurs(g, script));
    if (ours.some((g) => arr(obj(g).hooks).some((h) => obj(h).command === command || Array.isArray(obj(h).args)))) continue;
    // An entry of ours with an outdated command (another data folder or Node) is replaced; other hooks in it stay.
    const kept = list.flatMap((g) => {
      if (!groupHasOurs(g, script)) return [g];
      const rest = arr(obj(g).hooks).filter((h) => !isOurHook(h, script));
      return rest.length ? [{ ...obj(g), hooks: rest }] : [];
    });
    hooks[event] = [...kept, wanted];
    changed = true;
  }
  if (changed) settings.hooks = hooks;
  return changed;
}

/** Removes only the Dashed hook from the three events. Returns true when anything changed. */
export function removeHookEntries(settings: Json, script: string): boolean {
  const hooks = settings.hooks;
  if (!isPlainObject(hooks)) return false;
  let changed = false;
  for (const event of HOOK_EVENTS) {
    const list = hooks[event];
    if (!Array.isArray(list)) continue;
    const next: unknown[] = [];
    let eventChanged = false;
    for (const group of list) {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
        next.push(group);
        continue;
      }
      const kept = group.hooks.filter((h) => !isOurHook(h, script));
      if (kept.length === group.hooks.length) {
        next.push(group);
        continue;
      }
      eventChanged = true;
      if (kept.length) next.push({ ...group, hooks: kept });
    }
    if (!eventChanged) continue;
    changed = true;
    if (next.length) hooks[event] = next;
    else delete hooks[event];
  }
  return changed;
}

export function hooksInstalled(settings: unknown, script: string): boolean {
  const hooks = obj(obj(settings).hooks);
  return HOOK_EVENTS.every((event) => arr(hooks[event]).some((g) => groupHasOurs(g, script)));
}

/** JSON in the file's own indentation and line endings. */
function serialize(value: Json, original?: string): string {
  const indent = original?.match(/\n([ \t]+)"/)?.[1] ?? '  ';
  let text = JSON.stringify(value, null, indent);
  if (original === undefined || /\n\s*$/.test(original)) text += '\n';
  if (original?.includes('\r\n')) text = text.replace(/\n/g, '\r\n');
  return text;
}

// ---------------------------------------------------------------- module

export interface SessionsOptions {
  /** ~/.claude/projects */
  projectsDir?: string;
  /** ~/.claude/settings.json */
  settingsFile?: string;
  hookScript?: string;
  /** hook.token in Dashed's data folder, read by the hook script. */
  hookTokenFile?: string;
  listSessions?: (options: ListSessionsOptions) => Promise<SDKSessionInfo[]>;
  now?: () => number;
  pollMs?: number;
  /** Delay before the refresh that follows a hook event. */
  refreshDelayMs?: number;
}

interface Meta {
  lastModified: number;
  entrypoint?: string;
  createdAt?: string;
}

type SessionsDeps = BaseDeps & {
  raiseNeed: Runner['raiseNeed'];
  decideNeed?: (needId: string, decision: 'dismiss') => Promise<unknown>;
  needs?: Runner['needs'];
  hookToken: string;
};

async function sdkListSessions(options: ListSessionsOptions): Promise<SDKSessionInfo[]> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  return sdk.listSessions(options);
}

async function readHead(file: string): Promise<{ entrypoint?: string; createdAt?: string }> {
  let fh: FileHandle | undefined;
  try {
    fh = await fs.promises.open(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    return parseHead(buf.subarray(0, bytesRead).toString('utf8'));
  } catch {
    return {};
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const worker = async (): Promise<void> => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** How many settings.json.dashed-backup-* copies stay beside Claude Code's settings.json. */
export const SETTINGS_BACKUPS_KEPT = 5;

/** Removes the oldest backups Dashed made of settings.json, keeping the newest few. Returns the names removed. */
export async function pruneSettingsBackups(settingsFile: string, keep: number = SETTINGS_BACKUPS_KEPT): Promise<string[]> {
  const dir = path.dirname(settingsFile);
  const prefix = `${path.basename(settingsFile)}.dashed-backup-`;
  let names: string[] = [];
  try {
    names = (await fs.promises.readdir(dir)).filter((n) => n.startsWith(prefix)).sort();
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    try {
      await fs.promises.rm(path.join(dir, name), { force: true });
      removed.push(name);
    } catch {
      /* stays until next time */
    }
  }
  return removed;
}

export function createSessionsWith(deps: SessionsDeps, opts: SessionsOptions = {}): Sessions {
  const projectsDir = opts.projectsDir ?? path.join(CLAUDE_DIR, 'projects');
  const settingsFile = opts.settingsFile ?? path.join(CLAUDE_DIR, 'settings.json');
  const hookScript = opts.hookScript ?? DEFAULT_HOOK_SCRIPT;
  const hookTokenFile = opts.hookTokenFile ?? dataPath('hook.token');
  const listFn = opts.listSessions ?? sdkListSessions;
  const now = opts.now ?? Date.now;

  let infos: SDKSessionInfo[] = [];
  let sessions: SessionInfo[] = [];
  const meta = new Map<string, Meta>();
  let transcripts = new Map<string, string>();
  let lastScan = 0;
  const marks = new Map<string, HookMark>();
  /** One pending "Needs you" item per session; needId is filled in once the runner returns it. */
  const pending = new Map<string, { needId?: string; at: number }>();
  const canonCache = new Map<string, string>();
  let lastEventAt: string | undefined;
  let lastKey = '';
  let lastProblem = '';
  let settingsCache: { key: string; installed: boolean } | undefined;
  let settingsChain: Promise<void> = Promise.resolve();
  let inflight: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;

  // A need leaves "pending" when the owner decides it (or it expires): the next wait may raise a new one.
  deps.bus.on((e) => {
    if (e.t !== 'need' || e.need.kind !== 'session' || !e.need.sessionId) return;
    const p = pending.get(e.need.sessionId);
    if (p?.needId === e.need.id && e.need.status !== 'pending') pending.delete(e.need.sessionId);
  });

  // ------------------------------------------------ transcripts

  async function scanTranscripts(): Promise<void> {
    lastScan = now();
    const next = new Map<string, { file: string; mtime: number }>();
    let dirs: fs.Dirent[] = [];
    try {
      dirs = await fs.promises.readdir(projectsDir, { withFileTypes: true });
    } catch {
      dirs = [];
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dir = path.join(projectsDir, d.name);
      let names: string[] = [];
      try {
        names = await fs.promises.readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue;
        const id = name.slice(0, -6);
        if (!SESSION_ID.test(id)) continue;
        const file = path.join(dir, name);
        const prev = next.get(id);
        if (!prev) {
          next.set(id, { file, mtime: 0 });
          continue;
        }
        // The same session in two project folders (for example c-- and C--): keep the newer file.
        const mtime = (f: string) => {
          try {
            return fs.statSync(f).mtimeMs;
          } catch {
            return 0;
          }
        };
        const a = prev.mtime || mtime(prev.file);
        const b = mtime(file);
        next.set(id, b > a ? { file, mtime: b } : { file: prev.file, mtime: a });
      }
    }
    transcripts = new Map([...next].map(([id, v]) => [id, v.file]));
  }

  function rememberTranscript(id: string, file: string): void {
    if (!file || file.length > 2048 || path.basename(file) !== `${id}.jsonl`) return;
    const parent = canonLower(projectsDir);
    const dir = canonLower(path.dirname(file));
    if (path.dirname(dir) !== parent) return; // must be <projects>\<folder>\<id>.jsonl
    transcripts.set(id, file);
  }

  async function metaFor(id: string): Promise<Meta | undefined> {
    const known = meta.get(id);
    if (known?.entrypoint) return known;
    let file = transcripts.get(id);
    if (!file && now() - lastScan >= RESCAN_MIN_MS) {
      await scanTranscripts();
      file = transcripts.get(id);
    }
    if (!file) return known;
    const head = await readHead(file);
    const m: Meta = { lastModified: known?.lastModified ?? 0, ...head };
    meta.set(id, m);
    return m;
  }

  // ------------------------------------------------ folders

  function canonLower(p: string): string {
    let c = canonCache.get(p);
    if (c === undefined) {
      c = canonical(p).toLowerCase();
      if (canonCache.size > 5000) canonCache.clear();
      canonCache.set(p, c);
    }
    return c;
  }

  /** sameOrInside() from paths.ts, on cached canonical forms so a whole task list stays fast. */
  function inside(child: string, parent: string): boolean {
    const c = canonLower(child);
    const p = canonLower(parent);
    if (c === p) return true;
    const rel = path.relative(p, c);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  // ------------------------------------------------ list

  function build(): SessionInfo[] {
    const t = now();
    const out: SessionInfo[] = [];
    for (const s of infos) {
      if (s.archived === true) continue;
      const m = meta.get(s.sessionId);
      const st = sessionState(s.lastModified, marks.get(s.sessionId), t);
      const info: SessionInfo = {
        id: s.sessionId,
        title: titleOf(s),
        app: appFor(m?.entrypoint),
        lastActivity: new Date(s.lastModified).toISOString(),
        sizeKb: Math.max(0, Math.round((s.fileSize ?? 0) / 1024)),
        state: st.state,
      };
      if (s.cwd) info.folder = s.cwd;
      if (s.gitBranch) info.branch = oneLine(s.gitBranch, 200);
      const created = typeof s.createdAt === 'number' && Number.isFinite(s.createdAt) ? new Date(s.createdAt).toISOString() : m?.createdAt;
      if (created) info.createdAt = created;
      if (st.waitingMessage) info.waitingMessage = st.waitingMessage;
      out.push(info);
    }
    out.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity) || a.id.localeCompare(b.id));
    return out;
  }

  function publish(): void {
    sessions = build();
    const shown = sessions.slice(0, EMIT_LIMIT);
    const key = JSON.stringify(shown);
    if (key === lastKey) return;
    lastKey = key;
    deps.bus.emit({ t: 'sessions', sessions: shown });
  }

  async function doRefresh(): Promise<void> {
    let listed: SDKSessionInfo[];
    try {
      listed = await listFn({ limit: LIST_LIMIT, includeProgrammatic: true });
      lastProblem = '';
    } catch (err) {
      const problem = redact(String((err as Error)?.message ?? err)).slice(0, 300);
      if (problem !== lastProblem) {
        lastProblem = problem;
        deps.log.warn('Dashed could not list Claude Code sessions', problem);
      }
      return;
    }
    infos = arr(listed).filter(
      (s): s is SDKSessionInfo =>
        isPlainObject(s) && typeof s.sessionId === 'string' && SESSION_ID.test(s.sessionId) && typeof s.lastModified === 'number' && Number.isFinite(s.lastModified),
    );

    if (infos.some((s) => !transcripts.has(s.sessionId)) && (lastScan === 0 || now() - lastScan >= RESCAN_MIN_MS)) {
      await scanTranscripts();
    }

    const todo = infos.filter((s) => {
      const m = meta.get(s.sessionId);
      if (!m) return true;
      if (m.lastModified === s.lastModified) return false;
      if (m.entrypoint && (m.createdAt || s.createdAt)) {
        m.lastModified = s.lastModified; // entrypoint and start time never change
        return false;
      }
      return true;
    });
    await eachLimit(todo, HEAD_CONCURRENCY, async (s) => {
      const file = transcripts.get(s.sessionId);
      const head = file ? await readHead(file) : {};
      meta.set(s.sessionId, { lastModified: s.lastModified, ...head });
    });

    const live = new Set(infos.map((s) => s.sessionId));
    if (meta.size > 4 * LIST_LIMIT) for (const id of meta.keys()) if (!live.has(id)) meta.delete(id);
    const t = now();
    for (const [id, mark] of marks) if (t - mark.at > MARK_TTL_MS) marks.delete(id);
    publish();
  }

  function scheduleRefresh(): void {
    if (soon) return;
    soon = setTimeout(() => {
      soon = undefined;
      void api.refresh();
    }, opts.refreshDelayMs ?? 500);
    soon.unref?.();
  }

  // ------------------------------------------------ needs

  /** After a restart the saved waiting items are still pending, but which session each one belongs to was only in memory. */
  let adopted = false;
  function adoptSaved(): void {
    if (adopted || !deps.needs) return;
    try {
      for (const n of deps.needs()) {
        if (n.kind === 'session' && n.status === 'pending' && n.sessionId && !pending.has(n.sessionId)) pending.set(n.sessionId, { needId: n.id, at: now() });
      }
      adopted = true;
    } catch (err) {
      deps.log.warn('Dashed could not read the saved session waits', redact(String((err as Error)?.message ?? err)));
    }
  }

  async function raiseFor(id: string, cwd: string | undefined, message: string): Promise<void> {
    adoptSaved();
    if (pending.has(id)) return; // one pending need per session
    pending.set(id, { at: now() });
    try {
      const info = sessions.find((s) => s.id === id);
      const folder = cwd ?? info?.folder;
      const app = info?.app ?? appFor((await metaFor(id))?.entrypoint);
      const short = shortFolder(folder);
      if (!pending.has(id)) return; // answered or cleared while the metadata was read
      const need = deps.raiseNeed({
        kind: 'session',
        title: short ? `Claude Code session in ${short} is waiting for you` : 'A Claude Code session is waiting for you',
        detail: message,
        risk: 'low',
        reason: 'Your Claude Code session asked for you.',
        sessionId: id,
        session: { title: info?.title ?? (short ? `Session in ${short}` : 'Claude Code session'), app, folder, message },
      });
      if (pending.has(id)) pending.set(id, { needId: need.id, at: now() });
    } catch (err) {
      pending.delete(id);
      deps.log.warn('Dashed could not raise a "Needs you" item for a Claude Code session', redact(String((err as Error)?.message ?? err)));
    }
  }

  /** The owner answered in the session (or its turn ended): the waiting item is no longer true. */
  function dismissFor(id: string): void {
    adoptSaved();
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (p.needId && deps.decideNeed) {
      void deps.decideNeed(p.needId, 'dismiss').catch((err) =>
        deps.log.warn('Dashed could not clear a session wait', redact(String((err as Error)?.message ?? err))),
      );
    }
  }

  // ------------------------------------------------ hook file

  function installedNow(): boolean {
    let st: fs.Stats;
    try {
      st = fs.statSync(settingsFile);
    } catch {
      return false;
    }
    const key = `${st.mtimeMs}:${st.size}`;
    if (settingsCache?.key === key) return settingsCache.installed;
    let installed = false;
    try {
      installed = hooksInstalled(JSON.parse(fs.readFileSync(settingsFile, 'utf8').replace(/^﻿/, '')), hookScript);
    } catch {
      installed = false;
    }
    settingsCache = { key, installed };
    return installed;
  }

  async function readSettings(): Promise<{ buf?: Buffer; text?: string; value: Json }> {
    let buf: Buffer;
    try {
      buf = await fs.promises.readFile(settingsFile);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { value: {} };
      throw new HttpError(500, 'Dashed could not read your Claude Code settings file.');
    }
    if (buf.length > 5_000_000) throw new HttpError(409, 'Your Claude Code settings file is unusually large, so Dashed left it unchanged.');
    const text = buf.toString('utf8');
    let value: unknown;
    try {
      value = text.trim() ? JSON.parse(text.replace(/^﻿/, '')) : {};
    } catch {
      throw new HttpError(409, 'Your Claude Code settings file is not valid JSON, so Dashed left it unchanged. Fix the file, then try again.');
    }
    if (!isPlainObject(value)) throw new HttpError(409, 'Your Claude Code settings file does not hold a JSON object, so Dashed left it unchanged.');
    return { buf, text, value };
  }

  async function backup(buf: Buffer): Promise<void> {
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    for (let n = 0; n < 20; n++) {
      const file = `${settingsFile}.dashed-backup-${stamp}${n ? `-${n}` : ''}`;
      try {
        // 0600: the backup holds the same settings (and any tokens in them) as the original.
        await fs.promises.writeFile(file, buf, { flag: 'wx', mode: 0o600 });
        await pruneSettingsBackups(settingsFile);
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new HttpError(500, 'Dashed could not back up your Claude Code settings, so it left them unchanged.');
        }
      }
    }
    throw new HttpError(500, 'Dashed could not back up your Claude Code settings, so it left them unchanged.');
  }

  function serial(job: () => Promise<void>): Promise<void> {
    const next = settingsChain.then(job, job);
    settingsChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function ensureTokenFile(): Promise<void> {
    if (!deps.hookToken || deps.hookToken.length < 32) return;
    try {
      if ((await fs.promises.readFile(hookTokenFile, 'utf8')).trim() === deps.hookToken) return;
    } catch {
      /* missing: write it below */
    }
    try {
      await fs.promises.mkdir(path.dirname(hookTokenFile), { recursive: true });
      await fs.promises.writeFile(hookTokenFile, deps.hookToken, { encoding: 'utf8', mode: 0o600 });
    } catch {
      deps.log.warn('Dashed could not write the session hook token file, so the hook cannot reach Dashed yet.');
    }
  }

  // ------------------------------------------------ the module

  const api: Sessions = {
    list: () => sessions.slice(),

    refresh(): Promise<void> {
      inflight ??= doRefresh()
        .catch((err) => deps.log.error('Refreshing Claude Code sessions failed', redact(String((err as Error)?.message ?? err))))
        .finally(() => {
          inflight = undefined;
        });
      return inflight;
    },

    onHook(evt: SessionHookEvent): void {
      const e = obj(evt);
      const name = str(e.hook_event_name);
      const id = str(e.session_id);
      if (!KNOWN_EVENTS.has(name) || !SESSION_ID.test(id)) return;
      const t = now();
      lastEventAt = new Date(t).toISOString();
      rememberTranscript(id, str(e.transcript_path));
      const rawCwd = str(e.cwd).trim();
      const cwd = rawCwd && rawCwd.length <= 1024 && isAbsolutePath(rawCwd) ? rawCwd : undefined;
      if (name === 'Notification') {
        const message = oneLine(str(e.message), 500) || 'Claude Code is waiting for your input.';
        marks.set(id, { kind: 'waiting', at: t, message });
        void raiseFor(id, cwd, message);
      } else if (name === 'Stop' || name === 'SessionEnd') {
        marks.set(id, { kind: 'idle', at: t });
        dismissFor(id); // the turn ended, so an earlier permission wait is over
      } else {
        marks.delete(id); // UserPromptSubmit or SessionStart: no longer waiting
        dismissFor(id);
      }
      publish();
      scheduleRefresh();
    },

    hookStatus(): IntegrationStatus['sessionsHook'] {
      const status: IntegrationStatus['sessionsHook'] = { installed: installedNow() };
      if (lastEventAt) status.lastEventAt = lastEventAt;
      return status;
    },

    async installHook(): Promise<void> {
      await serial(async () => {
        const { buf, text, value } = await readSettings();
        if (!addHookEntries(value, hookScript)) return;
        if (buf) await backup(buf);
        await atomicWrite(settingsFile, serialize(value, text));
      });
      settingsCache = undefined;
      await ensureTokenFile();
    },

    async uninstallHook(): Promise<void> {
      await serial(async () => {
        const { buf, text, value } = await readSettings();
        if (!buf || !removeHookEntries(value, hookScript)) return;
        await backup(buf);
        await atomicWrite(settingsFile, serialize(value, text));
      });
      settingsCache = undefined;
    },

    startedOutsideToday(): number {
      const today = localDay(now());
      return sessions.filter((s) => s.app !== 'dashed' && s.createdAt && localDay(Date.parse(s.createdAt)) === today).length;
    },

    folderActivity(folder: string): { lastActivity?: string; titles: string[] } {
      if (typeof folder !== 'string' || !folder.trim() || !isAbsolutePath(folder.trim())) return { titles: [] };
      const hits = sessions.filter((s) => s.folder && inside(s.folder, folder.trim()));
      const out: { lastActivity?: string; titles: string[] } = { titles: hits.slice(0, 5).map((s) => s.title) };
      if (hits[0]) out.lastActivity = hits[0].lastActivity;
      return out;
    },

    start(): void {
      if (timer) return;
      void api.refresh();
      timer = setInterval(() => void api.refresh(), opts.pollMs ?? POLL_MS);
      timer.unref?.();
    },

    stop(): void {
      if (timer) clearInterval(timer);
      if (soon) clearTimeout(soon);
      timer = undefined;
      soon = undefined;
    },
  };
  return api;
}

export const createSessions: CreateSessions = (deps) => createSessionsWith(deps);
