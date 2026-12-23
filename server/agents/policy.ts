// Dashed policy: one verdict (allow, ask or deny) for EVERY tool call an agent makes.
// It runs in the SDK PreToolUse hook and again in canUseTool.
// Order inside check(): hard denies (live Stripe keys, hidden Unicode, credential files, protected
// folders, dangerous commands, Dashed's own ports) always win; then the tool's own rule; an "ask" is
// upgraded to "allow" only by a standing grant or an "allow for this run" that matches exactly.
// Web tools never reach private addresses; a browser tool may open pages on this computer (never Dashed's ports), and
// only an agent with web access may open public pages. Built-in tools Dashed does not know are denied; an MCP tool it
// cannot place as a read asks. A send, post or share on a messaging server always asks, one action at a time.
// check() never throws: any failure is a deny.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_TOOL_NAMES } from '@anthropic-ai/claude-agent-sdk';
import { PORT, PORT_DEFAULT, REQUEST_DESK_PORT_DEFAULT, requestDeskPortFor } from '../../shared/api.ts';
import type { AgentDef, Grant } from '../../shared/types.ts';
import { REMEMBER_TOOL } from '../../shared/projects.ts';
import type { CreatePolicy, Policy, PolicyVerdict, ToolContext } from '../contracts.ts';
import { CLAUDE_DIR, CLAUDE_JSON, DATA_DIR, HOME, APP_DATA_BASE, PROJECT_DIR, canonical, pathInside, sameOrInside } from '../paths.ts';
import { hasHiddenUnicode, redact, truncate } from '../redact.ts';
import {
  DASHED_ALL_TOOL_NAMES,
  DASHED_READ_ONLY_TOOL_NAMES,
  DASHED_TOOL_PREFIX,
  SESSION_REPORT_TOOL,
  dashedToolGroup,
  npmLifecycleScripts,
  npmScriptCommand,
  roleToolOwner,
} from './dashed-tools.ts';

type Input = Record<string, unknown>;
type Ask = Extract<PolicyVerdict, { decision: 'ask' }>;

const BUILTIN = new Set<string>(BUILTIN_TOOL_NAMES);

const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
/** Background shell helpers (KillShell and KillBash are now TaskStop; BashOutput was removed). */
const SHELL_HELPERS = new Set(['BashOutput', 'KillShell', 'KillBash', 'TaskStop']);
const PLAIN_ALLOW = new Set(['TodoWrite', 'Skill', 'ToolSearch', 'StructuredOutput', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate']);
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

/** Folders whose files are keys or credentials wherever they are. */
const CREDENTIAL_FOLDERS = new Set(['.ssh', '.aws', '.azure', '.gnupg', '.docker', '.kube']);
/** Folders agents never write into, wherever they are (repository internals and editor or agent settings). */
const PROTECTED_SEGMENTS = new Set(['.git', '.github', '.vscode', '.claude']);
const HERMES_ENV = path.join(APP_DATA_BASE, 'hermes', '.env');
/** Ports Dashed itself listens on (API, Vite HMR, the request desk). Agents must never reach them. */
export const DASHED_PORTS = new Set(
  [PORT_DEFAULT, PORT_DEFAULT + 1, PORT_DEFAULT + 2, REQUEST_DESK_PORT_DEFAULT, PORT, PORT + 1, PORT + 2, requestDeskPortFor(PORT)].map(String),
);
/**
 * The request desk port can be changed in Settings, so it is read when a command is checked instead of being fixed at
 * start-up. The app registers the getter once; without one (tests of other parts) only the fixed ports above are blocked.
 */
let extraPorts: () => readonly number[] = () => [];
export function setDashedPortSource(fn: () => readonly number[]): void {
  extraPorts = fn;
}
function blockedPorts(): Set<string> {
  const out = new Set(DASHED_PORTS);
  try {
    for (const p of extraPorts()) if (Number.isInteger(p) && p > 0) out.add(String(p));
  } catch {
    /* keep the fixed ports */
  }
  return out;
}
const portPatterns = new Map<string, RegExp>();
/** A shell command that names one of Dashed's own ports, with or without a host in front. */
function dashedPortInCommand(): RegExp {
  const alt = [...blockedPorts()].sort().join('|');
  let re = portPatterns.get(alt);
  if (!re) {
    re = new RegExp(String.raw`(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)\s*:\s*(${alt})\b|:(${alt})\b`, 'i');
    portPatterns.clear();
    portPatterns.set(alt, re);
  }
  return re;
}

// ---------------------------------------------------------------- small helpers

const isRecord = (v: unknown): v is Input => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function allow(why: string): PolicyVerdict {
  return { decision: 'allow', why };
}
function deny(reason: string): PolicyVerdict {
  return { decision: 'deny', reason };
}
function ask(a: Omit<Ask, 'decision' | 'action'> & { action: string }): Ask {
  return { decision: 'ask', ...a, action: truncate(redact(a.action), 400) };
}

/** Windows ignores NTFS stream suffixes for the name and trailing dots and spaces. */
function cleanName(name: string): string {
  let n = name;
  const colon = n.indexOf(':');
  if (colon >= 0) n = n.slice(0, colon);
  return n.replace(/[. ]+$/, '').toLowerCase();
}

/** Credential file names (already cleaned, lowercase). */
export function isCredentialName(rawName: string): boolean {
  const n = cleanName(rawName);
  if (!n) return false;
  return (
    n === '.env' ||
    n.startsWith('.env.') ||
    n.endsWith('.env') ||
    n === '.envrc' ||
    n === '.credentials.json' ||
    n === 'credentials.json' ||
    n === 'token.json' ||
    n === '.mcp.json' ||
    n.startsWith('.mcp.json.bak') ||
    (n.startsWith('client_secret') && n.endsWith('.json')) ||
    n.endsWith('.tfvars') ||
    n.startsWith('.claude.json') ||
    n.endsWith('.pem') ||
    n.endsWith('.key') ||
    n.endsWith('.pfx') ||
    n.endsWith('.p12') ||
    n.startsWith('id_rsa') ||
    n.startsWith('id_dsa') ||
    n.startsWith('id_ecdsa') ||
    n.startsWith('id_ed25519') ||
    n === '.npmrc' ||
    n === '.git-credentials' ||
    n === '.netrc' ||
    n === '_netrc' ||
    n === '.pypirc' ||
    n === 'subscriptions.md' ||
    n === 'session.token' ||
    n === 'hook.token' ||
    n === 'stop.token'
  );
}

function segments(abs: string): string[] {
  return abs.split(/[\\/]+/).filter(Boolean).map(cleanName);
}

function isAbsoluteLike(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || /^\/[a-zA-Z](\/|$)/.test(p) || p.startsWith('~') || p.startsWith('/') || p.startsWith('\\');
}

/** UNC and device paths (\\server\share, //server/share, \\.\pipe). Long-path prefixes are not network paths. */
function isNetworkPath(p: string): boolean {
  if (/^[\\/]{2}\?[\\/]/.test(p)) return /^[\\/]{2}\?[\\/]unc[\\/]/i.test(p);
  return /^[\\/]{2}[^\\/]/.test(p);
}

function stripLongPrefix(p: string): string {
  return p.replace(/^[\\/]{2}\?[\\/](?=[a-zA-Z]:)/, '');
}

function envValue(name: string): string | undefined {
  if (name.toUpperCase() === 'HOME') return HOME;
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? process.env[key] : undefined;
}

/** Expand the variables an agent might use in a path: $env:X, %X%, ${X}, $X and ~. */
export function expandVars(s: string): string {
  return s
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (m, k: string) => envValue(k) ?? m)
    .replace(/%([A-Za-z_][A-Za-z0-9_()]*)%/g, (m, k: string) => envValue(k) ?? m)
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k: string) => envValue(k) ?? m)
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, k: string) => envValue(k) ?? m);
}

/** Where relative paths resolve: the agent's Claude Code working folder. */
function cwdOf(ctx: ToolContext): string {
  return ctx.run.worktree || ctx.run.folder;
}

/**
 * On Windows a path from the root with no drive (/Users/x, \Users\x) is on the drive of the agent's working folder,
 * as the agent's own tools read it, not on the drive the Dashed server happened to start on. Git Bash forms (/c/x),
 * network paths and paths with a drive are left alone.
 */
function onAgentDrive(p: string, ctx: ToolContext): string {
  if (process.platform !== 'win32' || !/^[\\/](?![\\/])/.test(p) || /^\/[a-zA-Z]\//.test(p)) return p;
  const drive = /^[a-zA-Z]:/.exec(cwdOf(ctx))?.[0];
  return drive ? drive + p : p;
}

/** Canonical absolute form of a path an agent gave, resolved against its working folder. */
function resolveAgentPath(raw: string, ctx: ToolContext): string {
  let s = stripLongPrefix(expandVars(raw.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')));
  s = isAbsoluteLike(s) ? onAgentDrive(s, ctx) : path.resolve(cwdOf(ctx), s);
  return canonical(s);
}

function inAny(abs: string, dirs: (string | undefined)[], inside: (child: string, parent: string) => boolean = sameOrInside): boolean {
  return dirs.some((d) => !!d && inside(abs, d));
}

/** The folders a path is "owned" by for this run (output folder and private worktree). */
function ownDirs(ctx: ToolContext): string[] {
  return [ctx.run.outputDir, ctx.run.worktree].filter((d): d is string => !!d);
}

/** Folders this agent may read without asking. */
function readableDirs(ctx: ToolContext): string[] {
  return [...ctx.roots, ctx.run.folder, ctx.run.worktree, ctx.run.outputDir, ...ctx.readRoots].filter((d): d is string => !!d);
}

/** The agent's own Claude Code session files (large tool results are saved there and read back). */
function ownSessionFile(abs: string, ctx: ToolContext, within: (child: string, parent: string) => boolean = sameOrInside): boolean {
  const sid = ctx.run.sessionId?.toLowerCase();
  if (!sid || !/^[0-9a-f-]{8,}$/.test(sid)) return false;
  const inside = within(abs, path.join(CLAUDE_DIR, 'projects')) || within(abs, path.join(os.tmpdir(), 'claude'));
  return inside && segments(abs).includes(sid);
}

/** Why reading or writing this path is never allowed, or null. */
function credentialReason(abs: string, ctx: ToolContext, inside: (child: string, parent: string) => boolean = sameOrInside): string | null {
  const name = path.basename(abs);
  if (isCredentialName(name)) return `${name} is a credential file. Dashed never lets agents read or change credential files.`;
  const segs = segments(abs);
  if (segs.some((s) => CREDENTIAL_FOLDERS.has(s))) return 'That folder holds keys and credentials. Dashed never lets agents into it.';
  if (segs.length >= 2 && segs[segs.length - 1] === 'config' && segs[segs.length - 2] === '.git') {
    return 'A git config file can hold access tokens, so agents never read it. Use the Dashed git tools instead.';
  }
  if (inside(abs, HERMES_ENV) || inside(abs, CLAUDE_JSON)) return 'That file holds secrets. Dashed never lets agents read it.';
  if (inside(abs, DATA_DIR) && !inAny(abs, ownDirs(ctx), inside)) {
    return "The Dashed data folder holds Dashed's own keys and other runs. Agents may only use their own output folder there.";
  }
  return null;
}

/** Why writing here is never allowed (beyond credential files), or null. */
function protectedWriteReason(abs: string, ctx: ToolContext): string | null {
  if (sameOrInside(abs, CLAUDE_DIR)) return 'Agents never write inside Claude Code settings (~/.claude).';
  if (sameOrInside(abs, PROJECT_DIR) && !inAny(abs, ownDirs(ctx))) return 'Agents never change the Dashed project itself.';
  const segs = segments(abs);
  const hit = segs.find((s) => PROTECTED_SEGMENTS.has(s));
  if (hit) return `Agents never write inside ${hit} folders (repository internals, CI, editor or agent settings).`;
  if (cleanName(path.basename(abs)) === '.mcp.json') return 'Agents never change MCP server settings (.mcp.json).';
  return null;
}

/** A path is a strict parent of a sensitive folder (a search there would cover credentials). */
function coversSensitive(dir: string): boolean {
  const sensitive = [DATA_DIR, CLAUDE_DIR, path.dirname(HERMES_ENV), ...[...CREDENTIAL_FOLDERS].map((f) => path.join(HOME, f))];
  return sensitive.some((s) => sameOrInside(s, dir) && !sameOrInside(dir, s));
}

/** Plain-English place for a title: the project folder's name when the path is in the run folder. */
function placeName(abs: string, ctx: ToolContext): string {
  if (sameOrInside(abs, ctx.run.folder) || (ctx.run.worktree && sameOrInside(abs, ctx.run.worktree))) return path.basename(ctx.run.folder) || ctx.run.folder;
  const parent = path.basename(path.dirname(abs));
  return parent || abs;
}

function runFolderName(ctx: ToolContext): string {
  return path.basename(ctx.run.folder) || ctx.run.folder;
}

// ---------------------------------------------------------------- global hard denies

const LIVE_STRIPE = /\b(?:sk|rk)_live_[A-Za-z0-9]{8,}/;

function globalDeny(toolName: string, input: Input): string | null {
  let json = '';
  try {
    json = JSON.stringify(input) ?? '';
  } catch {
    return 'Dashed could not read this request.';
  }
  if (LIVE_STRIPE.test(json)) return 'This contains a live Stripe key. Dashed never lets agents handle live Stripe keys.';
  if (SHELL_TOOLS.has(toolName) && hasHiddenUnicode(str(input.command))) {
    return 'This command contains hidden Unicode characters that can disguise what it does.';
  }
  for (const k of ['file_path', 'path', 'notebook_path', 'pattern']) {
    if (hasHiddenUnicode(str(input[k]))) return 'This path contains hidden Unicode characters.';
  }
  return null;
}

// ---------------------------------------------------------------- reads

function globBase(pattern: string, base: string): string {
  const parts = pattern.replace(/\\/g, '/').split('/');
  const fixed: string[] = [];
  for (const part of parts) {
    if (/[*?[\]{}]/.test(part)) break;
    fixed.push(part);
  }
  if (fixed.length === parts.length) fixed.pop(); // no wildcard: the last part is a name, not a folder
  const prefix = fixed.join('/');
  if (!prefix) return base;
  if (/^[a-zA-Z]:$/.test(prefix)) return `${prefix}/`;
  return isAbsoluteLike(prefix) ? prefix : path.join(base, prefix);
}

const CREDENTIAL_GLOB = /\.env\b|\.pem\b|\.key\b|\.pfx\b|\.p12\b|credentials|id_rsa|id_ed25519|\.npmrc|\.netrc|\.git-credentials|subscriptions\.md|\.ssh\b|\.claude\.json|\.mcp\.json|client_secret|token\.json|\.tfvars\b/i;

// A content search over a folder that holds credential files could print a secret to the agent.
const SCAN_TTL_MS = 60_000;
const SCAN_MAX_DEPTH = 3;
const SCAN_MAX_ENTRIES = 4000;
const SCAN_SKIP = new Set(['node_modules', '.git']);
const scanCache = new Map<string, { at: number; names: string[] }>();
/** Grep file types that never include credential files. */
const SAFE_GREP_TYPES = new Set(['ts', 'tsx', 'js', 'jsx', 'py', 'rust', 'go', 'java', 'css', 'html', 'md', 'markdown', 'cs', 'cpp', 'c', 'ruby', 'php', 'sql', 'swift', 'kotlin']);

/** Names of credential files and folders in dir, down to three levels deep. Cached per folder for 60 seconds. */
function credentialNamesUnder(dir: string): string[] {
  const cacheKey = dir.toLowerCase();
  const hit = scanCache.get(cacheKey);
  if (hit && Date.now() - hit.at < SCAN_TTL_MS) return hit.names;
  const names: string[] = [];
  let budget = SCAN_MAX_ENTRIES;
  const walk = (d: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (budget-- <= 0) return;
      const n = cleanName(e.name);
      if (e.isDirectory()) {
        if (CREDENTIAL_FOLDERS.has(n)) names.push(e.name);
        else if (depth < SCAN_MAX_DEPTH && !SCAN_SKIP.has(n)) walk(path.join(d, e.name), depth + 1);
      } else if (isCredentialName(e.name)) names.push(e.name);
    }
  };
  walk(dir, 1);
  scanCache.set(cacheKey, { at: Date.now(), names });
  return names;
}

/** A simple glob (*, **, ?, [abc], [!abc], {a,b}) as a case-insensitive regular expression for one file name. */
function globToRegExp(glob: string): RegExp {
  let re = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') i++;
      re += '.*';
    } else if (c === '?') re += '.';
    else if (c === '[' && glob.indexOf(']', i + 1) > i + 1) {
      const close = glob.indexOf(']', i + 1);
      const body = glob.slice(i + 1, close);
      const negated = body.startsWith('!') || body.startsWith('^');
      re += `[${negated ? '^' : ''}${(negated ? body.slice(1) : body).replace(/[\\\]^]/g, '\\$&')}]`;
      i = close;
    } else if (c === '{') {
      braces++;
      re += '(?:';
    } else if (c === '}' && braces > 0) {
      braces--;
      re += ')';
    } else if (c === ',' && braces > 0) re += '|';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

/** True when a Grep over this folder could reach a credential file because no glob or type rules them out. */
function searchReachesCredentials(abs: string, input: Input): boolean {
  const names = credentialNamesUnder(abs);
  if (!names.length) return false;
  if (SAFE_GREP_TYPES.has(str(input.type).trim().toLowerCase())) return false;
  const globs = splitGlob(str(input.glob));
  if (!globs.length) return true;
  return globs.some((glob) => {
    if (glob.startsWith('!')) return true;
    let re: RegExp;
    try {
      re = globToRegExp(glob.replace(/\\/g, '/').split('/').pop() ?? '');
    } catch {
      return true;
    }
    return names.some((n) => re.test(n));
  });
}

/** The separate patterns in a Grep glob: split on spaces, and on commas outside braces. */
function splitGlob(value: string): string[] {
  return value.match(/(?:\{[^}]*\}|[^\s,{])+|\{/g) ?? [];
}

function checkRead(toolName: string, input: Input, ctx: ToolContext): PolicyVerdict {
  const cwd = cwdOf(ctx);
  let target: string;
  let isDir = false;
  if (toolName === 'Read') {
    target = str(input.file_path);
    if (!target) return deny('Read needs a file path.');
  } else if (toolName === 'Glob') {
    const pattern = str(input.pattern);
    const lastPart = pattern.replace(/\\/g, '/').split('/').pop() ?? '';
    if (CREDENTIAL_GLOB.test(lastPart)) return deny('That search looks for credential files, which agents never read.');
    const base = str(input.path) || cwd;
    if (isNetworkPath(base) || isNetworkPath(pattern)) return deny('Network paths are not allowed.');
    target = globBase(pattern, isAbsoluteLike(base) ? base : path.join(cwd, base));
    isDir = true;
  } else {
    // Grep and LS
    target = str(input.path) || cwd;
    isDir = toolName === 'LS';
    if (toolName === 'Grep' && CREDENTIAL_GLOB.test(str(input.glob))) return deny('That search looks inside credential files, which agents never read.');
  }
  if (isNetworkPath(target)) return deny('Network paths are not allowed.');
  const abs = resolveAgentPath(target, ctx);
  const cred = credentialReason(abs, ctx);
  if (cred) return deny(cred);
  if (toolName === 'Grep') {
    try {
      isDir = fs.statSync(abs).isDirectory();
    } catch {
      isDir = true;
    }
  }
  const inside = inAny(abs, readableDirs(ctx)) || ownSessionFile(abs, ctx);
  const covers = isDir && coversSensitive(abs);
  const credFolder = toolName === 'Grep' && isDir && searchReachesCredentials(abs, input);
  if (inside && !covers && !credFolder) return allow('Inside the folders this agent may read.');
  const what = toolName === 'Read' ? 'read a file' : toolName === 'LS' ? 'list a folder' : 'search';
  return ask({
    risk: 'low',
    title: credFolder && inside && !covers ? `${ctx.agent.name} wants to search a folder that holds credential files` : `${ctx.agent.name} wants to ${what} outside its folders`,
    action: abs,
    reason: covers
      ? 'This search would cover a folder that holds credentials, so it waits for you.'
      : credFolder
        ? 'This folder holds credential files; searching all of it could show a secret to the agent.'
        : 'This is outside the folders this agent works in.',
    canAllowForRun: !credFolder,
    canGrant: false,
  });
}

// ---------------------------------------------------------------- writes

function writeTarget(toolName: string, input: Input): string {
  return toolName === 'NotebookEdit' ? str(input.notebook_path) : str(input.file_path);
}

function checkWrite(toolName: string, input: Input, ctx: ToolContext): PolicyVerdict {
  const target = writeTarget(toolName, input);
  if (!target) return deny(`${toolName} needs a file path.`);
  if (isNetworkPath(target)) return deny('Network paths are not allowed.');
  const abs = resolveAgentPath(target, ctx);
  const cred = credentialReason(abs, ctx);
  if (cred) return deny(cred);
  const prot = protectedWriteReason(abs, ctx);
  if (prot) return deny(prot);
  if (sameOrInside(abs, ctx.run.outputDir)) return allow("Inside the run's output folder.");
  if (ctx.agent.level !== 'change') return deny('Read agents may write files only to their own output folder.');
  if (ctx.run.worktree && sameOrInside(abs, ctx.run.worktree)) return allow("Inside the agent's private worktree.");
  if (!inAny(abs, ctx.roots)) return deny('That file is outside the folders agents may work in.');
  const verb = toolName === 'Write' ? 'write' : 'edit';
  return ask({
    risk: 'medium',
    title: `${ctx.agent.name} wants to ${verb} ${path.basename(abs)} in ${placeName(abs, ctx)}`,
    action: abs,
    reason: ctx.run.worktree
      ? "This file is outside the agent's private copy of the project, so the change would land in your own folder."
      : 'This folder has no private git copy for the agent, so each change to your files waits for you.',
    canAllowForRun: true,
    canGrant: true,
  });
}

// ---------------------------------------------------------------- shell

const SHELL_WRAPPERS = new Set(['sudo', 'env', 'builtin', 'command', 'exec', 'nohup', 'time', 'call', 'start', 'start-process', 'xargs']);
const SHELL_HOSTS = new Set(['cmd', 'bash', 'sh', 'zsh', 'dash', 'powershell', 'pwsh', 'wsl']);
const DELETE_WORDS = new Set(['rm', 'rmdir', 'rd', 'del', 'erase', 'remove-item', 'ri', 'unlink', 'shred', 'srm']);
const NET_WORDS = new Set([
  'curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'ssh', 'scp', 'sftp', 'ftp', 'tftp', 'telnet', 'nc', 'ncat', 'netcat',
  'start-bitstransfer', 'gh', 'az', 'aws', 'gcloud', 'vercel', 'netlify', 'wrangler', 'firebase', 'heroku', 'fly', 'flyctl', 'rsync',
  'test-netconnection', 'tnc', 'ping', 'nslookup', 'resolve-dnsname', 'certutil', 'bitsadmin',
]);
const DISK_WORDS = new Set(['diskpart', 'format', 'format-volume', 'clear-disk', 'initialize-disk', 'remove-partition', 'bcdedit', 'vssadmin', 'wbadmin', 'cipher']);
const POWER_WORDS = new Set(['shutdown', 'stop-computer', 'restart-computer', 'reboot', 'poweroff', 'halt', 'logoff']);
const SECURITY_WORDS = new Set(['set-mppreference', 'add-mppreference', 'remove-mppreference', 'set-executionpolicy', 'netsh', 'regedit', 'regedt32', 'regini', 'takeown']);
const HIDDEN_RUN_WORDS = new Set(['iex', 'invoke-expression', 'eval']);

export interface ShellInfo {
  deny?: string;
  network: boolean;
  push: boolean;
  install: boolean;
  remove: boolean;
  compound: boolean;
  /** A token uses a wildcard or variable, so the files it touches cannot be seen in advance. */
  dynamic: boolean;
}

/** Name fragments that mark a credential, wherever they appear in a wildcard or variable token. */
const CREDENTIAL_FRAGMENT = /\.claude\.json|credentials|\.env|token|\.pem|\.key|id_rsa|subscriptions|\.ssh|\.aws|\.azure/i;
/** Names a wildcard in the first folder level could expand to. */
const SENSITIVE_TOP_NAMES = ['.claude', '.claude.json', '.ssh', '.aws', '.azure', '.gnupg', '.docker', '.kube', '.npmrc', '.git-credentials'];

function isDynamicToken(t: string): boolean {
  // Bracket classes (.en[v]) are spelled out by shellSpellings, so each name they can match is checked.
  return /[*?$]/.test(t) || /%[^%\s]+%/.test(t);
}

/** Why a wildcard or variable token must never run, or null. Judged by its fixed start and its name fragments. */
function dynamicTokenDeny(expanded: string, ctx: ToolContext): string | null {
  if (CREDENTIAL_FRAGMENT.test(expanded)) return 'This command uses a wildcard or variable that could reach a credential file, so it is never allowed.';
  const cut = expanded.search(/[*?$%[]/);
  const prefix = cut >= 0 ? expanded.slice(0, cut) : expanded;
  if (!prefix) return null;
  const sepAt = Math.max(prefix.lastIndexOf('/'), prefix.lastIndexOf('\\'));
  const dirPart = sepAt >= 0 ? prefix.slice(0, sepAt + 1) : '';
  const partial = prefix.slice(sepAt + 1).toLowerCase();
  const abs = resolveAgentPath(dirPart || prefix, ctx);
  const cred = credentialReason(abs, ctx);
  if (cred) return cred;
  if (sameOrInside(abs, CLAUDE_DIR) || sameOrInside(abs, DATA_DIR) || sameOrInside(abs, path.dirname(HERMES_ENV))) {
    if (!inAny(abs, [...ownDirs(ctx), ...ctx.readRoots])) return 'This command uses a wildcard or variable inside a folder that holds keys or settings, so it is never allowed.';
  }
  if (partial.startsWith('.') && cut >= 0) {
    const re = globToRegExp(expanded.slice(sepAt + 1).split(/[\\/]/)[0].replace(/\$[A-Za-z_:{}][\w:{}]*|%[^%]*%/g, '*'));
    if (SENSITIVE_TOP_NAMES.some((n) => re.test(n)) && (dirPart === '' || abs === canonical(HOME))) {
      return 'This command uses a wildcard that could reach a credential folder, so it is never allowed.';
    }
  }
  return null;
}

/** Split into words, keeping quoted strings together (quotes removed). Best effort, not a parser. */
function words(segment: string): string[] {
  const out: string[] = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(segment))) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}

/** Words as the shell joins them: quoted pieces next to other text make one word, so ".en"v and .en""v are .env. */
function joinedWords(segment: string): string[] {
  const out: string[] = [];
  let cur = '';
  let started = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (/\s/.test(ch)) {
      if (started) out.push(cur);
      cur = '';
      started = false;
      continue;
    }
    started = true;
    if (ch === '"') {
      let j = i + 1;
      for (; j < segment.length && segment[j] !== '"'; j++) {
        if (segment[j] === '\\' && j + 1 < segment.length) cur += segment[j++];
        cur += segment[j];
      }
      i = j;
    } else if (ch === "'") {
      const j = segment.indexOf("'", i + 1);
      const end = j < 0 ? segment.length : j;
      cur += segment.slice(i + 1, end);
      i = end;
    } else cur += ch;
  }
  if (started) out.push(cur);
  return out;
}

/** One character of a word as the shell reads it; `lit` when it was quoted or escaped, so it is never a wildcard. */
interface ShellChar {
  c: string;
  lit: boolean;
}

/**
 * Words the way Git Bash reads them: quotes removed, a backslash outside single quotes (and a PowerShell backtick)
 * escapes the next character. Quoted and escaped characters are marked literal.
 */
function shellWordChars(command: string): ShellChar[][] {
  const out: ShellChar[][] = [];
  let cur: ShellChar[] = [];
  let started = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (/\s/.test(ch) || '|&;<>()'.includes(ch)) {
      if (started) out.push(cur);
      cur = [];
      started = false;
      continue;
    }
    started = true;
    if (ch === '\\' || ch === '`') {
      const next = command[i + 1];
      if (next === undefined) cur.push({ c: ch, lit: true });
      else if (next !== '\n') cur.push({ c: next, lit: true });
      i++;
    } else if (ch === "'") {
      const j = command.indexOf("'", i + 1);
      const end = j < 0 ? command.length : j;
      for (const c of command.slice(i + 1, end)) cur.push({ c, lit: true });
      i = end;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < command.length && command[j] !== '"'; j++) {
        // Inside double quotes a backslash escapes only $ ` " \ and a newline.
        if (command[j] === '\\' && '$`"\\\n'.includes(command[j + 1] ?? '')) j++;
        if (command[j] !== '\n' || command[j - 1] !== '\\') cur.push({ c: command[j], lit: true });
      }
      i = j;
    } else cur.push({ c: ch, lit: false });
  }
  if (started) out.push(cur);
  return out;
}

/** How many spellings of one word, and of one command, are checked. More than that cannot be seen in advance. */
const SPELLINGS_PER_WORD = 64;
const SPELLINGS_PER_COMMAND = 256;
const BRACE_WORD_MAX = 4096;

/** A word with its brace lists ({a,b}) expanded as bash does, nested ones included. null: a sequence ({1..3}) or too many. */
function expandBraces(w: ShellChar[], depth = 0): ShellChar[][] | null {
  if (!w.some((x) => !x.lit && x.c === '{')) return [w];
  if (depth > 8 || w.length > BRACE_WORD_MAX) return null;
  for (let i = 0; i < w.length; i++) {
    if (w[i].lit || w[i].c !== '{' || (i > 0 && !w[i - 1].lit && w[i - 1].c === '$')) continue;
    let level = 0;
    let close = -1;
    const commas: number[] = [];
    for (let j = i; j < w.length && close < 0; j++) {
      if (w[j].lit) continue;
      if (w[j].c === '{') level++;
      else if (w[j].c === '}' && --level === 0) close = j;
      else if (w[j].c === ',' && level === 1) commas.push(j);
    }
    if (close < 0) continue; // an unmatched brace is plain text
    if (!commas.length) {
      const inner = w.slice(i + 1, close).map((x) => x.c).join('');
      if (/^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(\.\.-?\d+)?$/.test(inner)) return null;
      continue; // {} and {x} are plain text
    }
    const pre = w.slice(0, i);
    const post = w.slice(close + 1);
    const bounds = [i, ...commas, close];
    const out: ShellChar[][] = [];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const sub = expandBraces([...pre, ...w.slice(bounds[k] + 1, bounds[k + 1]), ...post], depth + 1);
      if (!sub) return null;
      out.push(...sub);
      if (out.length > SPELLINGS_PER_WORD) return null;
    }
    return out;
  }
  return [w];
}

/**
 * The characters a bracket class at w[at] matches, and where it ends. undefined: no closing bracket, so it is plain
 * text. null: a class that is not listed here (negated, [:alpha:] and the like, or too wide).
 */
function bracketClass(w: ShellChar[], at: number, quotedToo: boolean): { chars: string[]; end: number } | null | undefined {
  const open = (x: ShellChar | undefined): boolean => !!x && (quotedToo || !x.lit);
  let j = at + 1;
  const negated = open(w[j]) && (w[j].c === '!' || w[j].c === '^');
  if (negated) j++;
  const start = j;
  if (w[j]?.c === ']') j++; // a ] straight after the opening bracket is a member
  while (j < w.length && !(w[j].c === ']' && open(w[j]))) j++;
  if (j >= w.length) return undefined;
  const body = w.slice(start, j).map((x) => x.c).join('');
  if (negated || /\[[:=.]/.test(body)) return null;
  const chars = new Set<string>();
  for (let k = 0; k < body.length; k++) {
    if (body[k + 1] === '-' && k + 2 < body.length) {
      const a = body.charCodeAt(k);
      const b = body.charCodeAt(k + 2);
      if (b < a || b - a >= SPELLINGS_PER_WORD) return null;
      for (let code = a; code <= b; code++) chars.add(String.fromCharCode(code));
      k += 2;
    } else chars.add(body[k]);
  }
  return chars.size ? { chars: [...chars], end: j } : null;
}

/** Every name a word can match through its bracket classes. Only unquoted classes, unless quotedToo. null: too many. */
function expandBrackets(w: ShellChar[], quotedToo: boolean): string[] | null {
  if (!w.some((x) => x.c === '[' && (quotedToo || !x.lit))) return [w.map((x) => x.c).join('')];
  let out = [''];
  for (let i = 0; i < w.length; i++) {
    const x = w[i];
    const cls = x.c === '[' && (quotedToo || !x.lit) ? bracketClass(w, i, quotedToo) : undefined;
    if (cls === null) return null;
    if (cls === undefined) {
      out = out.map((s) => s + x.c);
      continue;
    }
    if (out.length * cls.chars.length > SPELLINGS_PER_WORD) return null;
    out = out.flatMap((s) => cls.chars.map((c) => s + c));
    i = cls.end;
  }
  return out;
}

/**
 * The names a command's words spell once the shell has read them: escapes and quotes removed, brace lists expanded and
 * unquoted bracket classes listed. Quoted classes are listed too, because PowerShell treats a quoted -Path as a
 * wildcard, but a quoted class that cannot be listed is plain text (a regex or a jq path). `unsure` is set when a word
 * cannot be spelled out (a brace sequence, a negated class, too many names): the command is then a wildcard.
 */
function shellSpellings(command: string): { names: string[]; unsure: boolean } {
  const names = new Set<string>();
  let unsure = false;
  for (const w of shellWordChars(command)) {
    const braced = expandBraces(w);
    if (!braced) {
      unsure = true;
      names.add(w.map((x) => x.c).join(''));
      continue;
    }
    for (const b of braced) {
      const plain = expandBrackets(b, false);
      if (!plain) {
        unsure = true;
        names.add(b.map((x) => x.c).join(''));
      } else plain.forEach((n) => names.add(n));
      if (b.some((x) => x.lit && x.c === '[')) expandBrackets(b, true)?.forEach((n) => names.add(n));
    }
    if (names.size > SPELLINGS_PER_COMMAND) return { names: [...names], unsure: true };
  }
  return { names: [...names], unsure };
}

/**
 * Tokens for path and credential checks: words as written, as the shell joins them and as the shell spells them
 * (shellSpellings), split further on = and ,. `unsure`: a word could not be spelled out.
 */
function pathTokens(command: string): { tokens: string[]; unsure: boolean } {
  const out = new Set<string>();
  const cleaned = command.replace(/[|&;<>()`{}]/g, ' ');
  const spelled = shellSpellings(command);
  for (const w of [...words(cleaned), ...joinedWords(cleaned), ...spelled.names]) {
    for (const part of w.split(/[=,]/)) if (part.trim()) out.add(part.trim());
  }
  return { tokens: [...out], unsure: spelled.unsure };
}

function commandWord(w: string): string {
  const base = w.replace(/^["']|["']$/g, '').split(/[\\/]/).pop() ?? '';
  return base.toLowerCase().replace(/\.(exe|com|cmd|bat|ps1)$/, '');
}

function splitSegments(command: string): string[] {
  return command
    .split(/\r?\n|&&|\|\||[;|&]|\$\(|`|[(){}]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function gitSub(args: string[]): { sub: string; rest: string[] } {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    i += ['-c', '-C', '--git-dir', '--work-tree', '--namespace'].includes(args[i]) ? 2 : 1;
  }
  return { sub: (args[i] ?? '').toLowerCase(), rest: args.slice(i + 1) };
}

function isFlag(a: string, word: string): boolean {
  if (a.startsWith('-')) return true;
  // cmd.exe style switches (/s /q) for its built-in commands; POSIX paths start with / too.
  return ['rd', 'rmdir', 'del', 'erase'].includes(word) && /^\/[a-z?]$/i.test(a);
}

function isRootOrHome(abs: string): boolean {
  const parsed = path.parse(abs);
  if (abs === parsed.root || /^[a-zA-Z]:\\?$/.test(abs)) return true;
  return sameOrInside(HOME, abs); // the user folder itself or one of its parents
}

/** A network tool given this computer and one of Dashed's ports as separate words (nc 127.0.0.1 4650, -Port 4650). */
function reachesDashedPort(args: string[]): boolean {
  const local = args.some((a) => {
    const host = a.replace(/^-{1,2}[a-z]+[=:]/i, '');
    if (!/[a-z.:]/i.test(host)) return false; // a bare number is a count or a port, not a host
    try {
      const h = new URL(`http://${host}`).hostname;
      return isLoopbackHost(h) || h === '0.0.0.0' || h === '[::]';
    } catch {
      return false;
    }
  });
  if (!local) return false;
  const ports = blockedPorts();
  return args.some((a) => ports.has(a.replace(/^-{1,2}p(ort)?[=:]/i, '')));
}

/** MCP shell tools (desktop-commander start_process and the like) run PowerShell by default on Windows. */
const MCP_SHELL_IS_PS = process.platform === 'win32';

/** PowerShell commands and aliases that read, write, copy, move, list or open files named by a path argument. */
const PS_FILE_COMMANDS = new Set([
  'get-content', 'gc', 'cat', 'type', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'tee-object', 'tee', 'copy-item', 'copy',
  'cp', 'cpi', 'move-item', 'move', 'mv', 'mi', 'remove-item', 'rm', 'del', 'erase', 'rd', 'rmdir', 'ri', 'rename-item', 'ren',
  'rni', 'new-item', 'ni', 'get-item', 'gi', 'get-childitem', 'gci', 'ls', 'dir', 'select-string', 'sls', 'import-csv', 'ipcsv',
  'export-csv', 'epcsv', 'import-clixml', 'export-clixml', 'invoke-item', 'ii', 'get-filehash', 'format-hex', 'fhx',
  'expand-archive', 'compress-archive', 'import-powershelldatafile', 'start-process', 'saps', 'start',
]);

/** PowerShell parameters whose value is never a file path (a search pattern, a filter, text to write, a count). */
const PS_NON_PATH_PARAMS = ['pattern', 'filter', 'value', 'encoding', 'include', 'exclude', 'itemtype', 'totalcount', 'tail', 'head', 'first', 'last', 'readcount', 'delimiter', 'context'];
/** PowerShell parameters that take a path: an abbreviation that could mean one of these counts as a path. */
const PS_PATH_PARAMS = ['path', 'literalpath', 'pspath', 'lp', 'filepath', 'destination', 'newname'];

function psNonPathParam(name: string): boolean {
  const n = name.toLowerCase();
  return n.length >= 2 && PS_NON_PATH_PARAMS.some((p) => p.startsWith(n)) && !PS_PATH_PARAMS.some((p) => p.startsWith(n));
}

/** The arguments after a PowerShell command name, quotes and brackets kept, up to the end of the group it sits in. */
function psArgs(s: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    const start = i;
    let depth = 0;
    let closed = false;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (ch === '`') i++;
      else if (ch === "'") {
        const j = s.indexOf("'", i + 1);
        i = j < 0 ? s.length : j;
      } else if (ch === '"') {
        let j = i + 1;
        while (j < s.length && s[j] !== '"') j += s[j] === '`' ? 2 : 1;
        i = j;
      } else if (ch === '(' || ch === '{') depth++;
      else if (ch === ')' || ch === '}') {
        if (depth === 0) {
          closed = true;
          break;
        }
        depth--;
      } else if (depth === 0 && /\s/.test(ch)) break;
    }
    if (i > start) out.push(s.slice(start, Math.min(i, s.length)));
    if (closed) break;
  }
  return out;
}

/** Why a PowerShell path value is a wildcard (a bracket class, or ? without *) that can match a credential name, or null. */
function psWildcardReason(value: string): string | null {
  const name = value.replace(/^(['"])([^]*)\1$/, '$2').split(/[\\/]/).pop() ?? '';
  if (!name.includes('[') && !(name.includes('?') && !name.includes('*'))) return null;
  // As a wildcard: a closed bracket class is any one character, * any run, ? one; everything else is literal.
  let glob = '';
  for (let i = 0; i < name.length; i++) {
    const close = name[i] === '[' ? name.indexOf(']', i + 2) : -1;
    if (close > 0) {
      glob += '.';
      i = close;
    } else glob += name[i] === '*' ? '.*' : name[i] === '?' ? '.' : name[i].replace(/[.*+?^${}()|[\]\\]/, '\\$&');
  }
  const re = new RegExp(`^${glob}$`, 'i');
  return CREDENTIAL_SAMPLES.some((n) => re.test(n)) ? 'This command uses a wildcard that could reach a credential file, so it is never allowed.' : null;
}

/**
 * How a PowerShell command builds text while it runs. `dynamic`: it is anything more than a command with bare words,
 * -Parameters and quoted literals (no $variable other than $env:X and $HOME, no backtick, bracket, operator, method
 * call, splatting or here-string), so Dashed cannot see what it touches: high risk, never remembered. `deny`: a file command (Get-Content,
 * Set-Content, Copy-Item ... and [IO.File] methods, a Module\ prefix allowed) gets a built value as its path, or a
 * wildcard in its path can match a credential name. Search patterns, filters and text to write are not paths.
 */
function psBuiltPath(command: string, depth = 0): { deny?: string; dynamic: boolean } {
  const built = 'This PowerShell command builds a file name while it runs, so Dashed cannot see which file it reads or writes. It is never allowed: write the path out in full.';
  // $env:X and $HOME are read like any path variable, unless the command sets an environment variable itself.
  const setsEnv = /\$\{?env:\w+\}?\s*=(?!=)|(set|new)-item\s+(-path\s+)?['"]?env:|setenvironmentvariable/i.test(command);
  const whole = setsEnv ? command : command.replace(/\$\{env:\w+\}|\$env:\w+|\$home\b/gi, '');
  // Quoted text emptied, so a regex or a message inside quotes is not read as code. Only single quotes stop $variables.
  const unquoted = (s: string): string => s.replace(/"(?:`[^]|[^"`])*"|'[^']*'/g, (q) => q[0] + q[0]);
  const noSingle = (s: string): string => s.replace(/"(?:`[^]|[^"`])*"|'[^']*'/g, (q) => (q[0] === "'" ? "''" : q));
  const builds = (s: string): boolean => {
    const u = unquoted(s);
    return (
      /['"]\s*\+|\+\s*['"]/.test(u) ||
      (/\{\d+\}/.test(s) && /\s-f\b/i.test(u)) ||
      /-join\b/i.test(u) ||
      /['")]\.\w+\s*\(/.test(u) || // a method call on a string ('.eXv'.Replace('X','n'))
      /\$(?=[\w{(?^$])|`/.test(noSingle(s))
    );
  };
  // Allow-list: only bare words, -Parameters and quoted literals keep a command's normal ask. Brackets of any kind,
  // a method or property on a string, operators, the call operator, splatting, here-strings, or a statement that
  // starts with a string (an expression, not a command) make it dynamic.
  const u = unquoted(whole);
  const plain =
    !/[()[\]{}]/.test(u) &&
    !/(?:''|"")\.\w/.test(u) &&
    !/(?:^|[\s=,;|])@/.test(u) &&
    !/(?:^|[\s;|])&(?!&)/.test(u) &&
    !/(?:^|\s)-(?:f|[ci]?join|[ci]?replace|[ci]?split)(?![\w-])/i.test(u) &&
    !/(?:^|\s|''|"")\+|\+(?:\s|''|""|$)/.test(u) &&
    !whole.split(/\r?\n|[;|]|&&/).some((s) => /^\s*['"]/.test(s)) &&
    !/[^\x00-\x7f]/.test(u); // a letter outside ASCII, outside quotes, may be read by PowerShell as something else
  let dynamic = builds(whole) || !plain;
  // A command that starts PowerShell with its script in quotes: check that script as PowerShell too.
  if (depth < 3 && /\b(powershell|pwsh)(\.exe)?\b/i.test(whole)) {
    for (const q of whole.match(/"(?:`[^]|[^"`])*"|'[^']*'/g) ?? []) {
      const sub = psBuiltPath(q.slice(1, -1), depth + 1);
      if (sub.deny) return sub;
      dynamic ||= sub.dynamic;
    }
  }
  for (const step of whole.split(/\r?\n|[;|]|&&/)) {
    const starts: { at: number; name: string }[] = [];
    const re = /(?:^|[=({]|&\s*["']?)\s*(?:[A-Za-z][\w.]*\\)?([A-Za-z][\w-]*)(?=$|[\s)"'])/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(step))) {
      // Past the closing quote of a quoted name (& 'Get-Content').
      const q = /^&\s*(["'])/.exec(m[0].trimStart())?.[1];
      if (PS_FILE_COMMANDS.has(m[1].toLowerCase())) starts.push({ at: m.index + m[0].length + (q && step[m.index + m[0].length] === q ? 1 : 0), name: m[1].toLowerCase() });
    }
    const io = /\[(system\.)?io\.(file|directory|path)\]::\w+/i.exec(step);
    if (io) starts.push({ at: io.index + io[0].length, name: 'io' });
    for (const { at, name } of starts) {
      const args = psArgs(step.slice(at));
      let positional = 0;
      for (let k = 0; k < args.length; k++) {
        const param = /^-([A-Za-z][\w-]*)(:?)([^]*)$/.exec(args[k]);
        let value: string | undefined;
        let isPath: boolean;
        if (param) {
          value = param[2] ? param[3] : args[k + 1] !== undefined && !/^-[A-Za-z]/.test(args[k + 1]) ? args[++k] : undefined;
          isPath = !psNonPathParam(param[1]);
        } else {
          value = args[k];
          // Select-String's first positional argument is its search pattern.
          isPath = !((name === 'select-string' || name === 'sls') && positional === 0);
          positional++;
        }
        if (!value || !isPath) continue;
        if (builds(value)) return { deny: built, dynamic: true };
        const wild = psWildcardReason(value);
        if (wild) return { deny: wild, dynamic: true };
      }
    }
  }
  return { dynamic };
}

/** Why a Bash word with an unquoted ? wildcard (and no *) can match a credential file name, or null. */
function questionWildcardReason(command: string): string | null {
  for (const w of shellWordChars(command)) {
    if (!w.some((x) => !x.lit && x.c === '?') || w.some((x) => !x.lit && x.c === '*')) continue;
    const slash = w.map((x) => x.c).lastIndexOf('/');
    const name = w.slice(slash + 1);
    let glob = '';
    for (let i = 0; i < name.length; i++) {
      const x = name[i];
      const cls = !x.lit && x.c === '[' ? bracketClass(name, i, false) : undefined;
      if (cls === null) {
        glob += '.';
        i = name.findIndex((y, j) => j > i && !y.lit && y.c === ']');
        if (i < 0) break;
      } else if (cls) {
        glob += `[${cls.chars.map((c) => c.replace(/[\\\]^-]/g, '\\$&')).join('')}]`;
        i = cls.end;
      } else glob += !x.lit && x.c === '?' ? '.' : x.c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    const re = new RegExp(`^${glob}$`, 'i');
    if (CREDENTIAL_SAMPLES.some((n) => re.test(n))) return 'This command uses a wildcard that could reach a credential file, so it is never allowed.';
  }
  return null;
}

/**
 * Whether a command reads the user's or the machine's stored environment variables, where keys and tokens are kept:
 * the Environment registry keys (reg, PowerShell's registry drives, Microsoft.Win32.Registry), Win32_Environment, or
 * GetEnvironmentVariable(s) with any scope argument. The process's own environment is not covered.
 */
function readsStoredEnvironment(command: string): boolean {
  if (/\b(hkcu|hkey_current_user|hklm|hkey_local_machine)\b|registry\]?\s*::\s*(currentuser|localmachine)\b/i.test(command) && /environment/i.test(command)) return true;
  if (/\bwin32_environment\b/i.test(command) || /\bwmic(\.exe)?\b[^\n]*\benvironment\b/i.test(command)) return true;
  const re = /getenvironmentvariable(s?)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(command))) {
    const rest = command.slice(m.index + m[0].length);
    // Only GetEnvironmentVariable('NAME') and GetEnvironmentVariables(), which read the process, are left to the usual checks.
    const processOnly = m[1] ? /^\s*\(\s*\)/.test(rest) : /^\s*\(\s*('[^',()]*'|"[^",()]*"|[\w$:]+)\s*\)/.test(rest);
    if (!processOnly) return true;
  }
  return false;
}

/**
 * Whether a command reads the user registry (HKCU, HKEY_USERS), where keys and tokens are kept: a reg query, export,
 * save, copy or compare (reg in any spelling) of any key but a plain HKLM, HKCR or HKCC key, or the user hives through
 * PowerShell's registry provider (HKCU:, HKU:, Registry::...) or Microsoft.Win32.Registry.
 */
function readsUserRegistry(command: string): boolean {
  if (/\b(hkcu|hku):|registry::\s*\\*(hkcu|hku)\b|\b(hkey_current_user|hkey_users)\b|registry(hive)?\]\s*::\s*(currentuser|users)\b|\bopen(remote)?basekey\b/i.test(command)) return true;
  // cmd's ^ and quotes are removed first, so "re"g and r^eg read as reg.
  const text = command.replace(/[\^"']/g, '');
  // Read without backslashes too, as Bash does (r\eg, HK\CU): a statement that runs reg and has a word starting with a
  // user hive (HKCU\Software reads as HKCUSoftware there).
  for (const statement of text.replace(/\\/g, '').split(/[\n;&|]/)) {
    if (/(?:^|[\s/(=,])reg(?:\.exe)?(?=\s|$)/i.test(statement) && /\b(hkcu|hku|hkey_current_user|hkey_users)/i.test(statement)) return true;
  }
  for (const statement of text.split(/[\n;&|]/)) {
    const reg = /(?:^|[\s\\/(=,])reg(?:\.exe)?(?=\s|$)/i.exec(statement);
    if (!reg) continue;
    if (/\b(hkcu|hku)\b/i.test(statement)) return true;
    // The key a read names (Start-Process reg -ArgumentList ... too) must be written out and be a machine key.
    const sub = /^\s+(?:-\w+[:\s]+)*(query|export|save|copy|compare)\b([^]*)/i.exec(statement.slice(reg.index + reg[0].length));
    if (!sub) continue;
    const keys = sub[2].split(/[\s,()@]+/).filter(Boolean);
    for (const key of keys.slice(0, /^(copy|compare)$/i.test(sub[1]) ? 2 : 1)) {
      if (key !== '/?' && !/^(\\\\[^\\]+\\)?(hklm|hkey_local_machine|hkcr|hkey_classes_root|hkcc|hkey_current_config)(\\|$)/i.test(key)) return true;
    }
  }
  return false;
}

/** -EncodedCommand or -EncodedArguments in any spelling PowerShell accepts: any prefix, -ec, -ea, with -, -- or /. */
function encodedSwitch(arg: string): boolean {
  const m = /^(?:--?|\/)([a-z]+)(?::|$)/i.exec(arg);
  if (!m) return false;
  const f = m[1].toLowerCase();
  return f === 'ec' || f === 'ea' || 'encodedcommand'.startsWith(f) || 'encodedarguments'.startsWith(f);
}

/** powershell.exe switches that take no value. */
const PS_NO_VALUE = ['noprofile', 'nologo', 'noninteractive', 'noexit', 'nop', 'noni', 'sta', 'mta', 'login', 'interactive', 'help', '?'];

/**
 * Whether powershell or pwsh's own switches, before the command or script it runs, include an encoded command. A
 * quoted argument list (Start-Process powershell -ArgumentList '-enc ...') is read word by word. What follows -Command,
 * -File or the first word that is not a switch or its value is the command itself (-ea there is -ErrorAction).
 */
function hasEncodedSwitch(args: string[]): boolean {
  const words = args.flatMap((a) => (/^(--?|\/)/.test(a) ? a.split(/[\s,]+/).filter(Boolean) : [a]));
  let takesValue = false;
  for (const w of words) {
    if (!/^(--?|\/)/.test(w)) {
      if (!takesValue) return false;
      takesValue = false;
      continue;
    }
    if (encodedSwitch(w)) return true;
    const f = /^(?:--?|\/)([a-z?]+)/i.exec(w)?.[1].toLowerCase() ?? '';
    if (/^(c|co|com|comm|comma|comman|command|commandwithargs|cwa|f|fi|fil|file)$/.test(f)) return false;
    takesValue = !w.includes(':') && !PS_NO_VALUE.some((n) => n === f || (f.length >= 3 && n.startsWith(f)));
  }
  return false;
}

/** Commands that move the shell to another folder. popd and Pop-Location go back to a folder Dashed cannot see. */
const LOCATION_WORDS = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location', 'popd', 'pop-location']);

/** Whether a cd / Set-Location / pushd stays inside the run folder. No target, -, ~, +N, a drive such as HKCU: or two targets: no. */
function locationInside(args: string[], ctx: ToolContext): boolean {
  let target: string | undefined;
  const loose: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^-(path|literalpath|lp|pspath)(:|$)/i.test(a)) {
      target = a.includes(':') ? a.slice(a.indexOf(':') + 1) : args[++i];
    } else if (a === '-') return false;
    else if (!a.startsWith('-')) loose.push(a);
  }
  if (target === undefined) {
    if (loose.length !== 1) return false;
    target = loose[0];
  } else if (loose.length) return false;
  if (!target || target.startsWith('~') || /^[+-]\d+$/.test(target) || /^[^\\/]{2,}:/.test(target)) return false;
  return sameOrInside(resolveAgentPath(target, ctx), cwdOf(ctx));
}

/** PowerShell's own quote, dash and space characters, as PowerShell itself reads them. */
function psOwnAscii(s: string): string {
  return s
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014\u2015]/g, '-')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/[\u0085\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
}

/** Every Unicode quote, dash and space look-alike changed to ASCII. */
function lookalikesAscii(s: string): string {
  return psOwnAscii(s)
    .replace(/[\u201F\u2032\u2035\uFF07]/g, "'")
    .replace(/[\u2033\u2036\uFF02]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2212\uFE58\uFE63\uFF0D]/g, '-');
}

/**
 * Analyse a shell command: hard denies and the categories that set risk and rememberability. `ps`: the command runs in
 * PowerShell (the PowerShell tool, or an MCP shell tool on Windows); a command that starts powershell or pwsh is too.
 * A command with Unicode quotes, dashes or spaces is checked twice: with every look-alike made ASCII, and as the shell
 * itself reads it (PowerShell's own quotes and dashes made ASCII; Bash reads them as plain letters). Either deny counts.
 */
export function analyseShell(command: string, ctx: ToolContext, depth = 0, ps = false): ShellInfo {
  const forms = [...new Set([lookalikesAscii(command), ps ? psOwnAscii(command) : command])];
  if (forms.length === 1 && forms[0] === command) return analyseShellText(command, ctx, depth, ps);
  const all = forms.map((f) => analyseShellText(f, ctx, depth, ps));
  const denied = all.find((r) => r.deny);
  if (denied) return denied;
  return all.reduce((a, r) => ({
    network: a.network || r.network,
    push: a.push || r.push,
    install: a.install || r.install,
    remove: a.remove || r.remove,
    compound: a.compound || r.compound,
    dynamic: a.dynamic || r.dynamic,
  }));
}

function analyseShellText(command: string, ctx: ToolContext, depth: number, ps: boolean): ShellInfo {
  const info: ShellInfo = { network: false, push: false, install: false, remove: false, dynamic: false, compound: /[;&|`\n<>]|\$\(/.test(command) };
  const lower = command.toLowerCase();
  const set = (reason: string): ShellInfo => ({ ...info, deny: reason });

  // Whole-command nets (catch what segment splitting could miss).
  if (/\bgit\b[^\n]*\bpush\b[^\n]*(\s--force|\s--mirror|\s-[a-z]*f\b|\s\+\S)/i.test(command)) return set('Force pushes (and mirror pushes) are never allowed.');
  if (/\b(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod)\b[^\n]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|pwsh|powershell|python3?|node|perl|ruby|cmd|iex|invoke-expression)\b/i.test(command)) {
    return set('Downloading a script and running it straight away is never allowed.');
  }
  if (/(<|\$)\(\s*(curl|wget|iwr|irm)\b/i.test(command)) return set('Running downloaded text as a command is never allowed.');
  if (/\bbase64\b[^\n]*(-d|--decode)[^\n]*\|\s*(sh|bash|zsh|pwsh|powershell|iex)\b/i.test(command)) return set('Decoding hidden text and running it is never allowed.');
  if (/frombase64string/i.test(command) && /\b(iex|invoke-expression|invoke-command|start-process)\b/i.test(command)) return set('Decoding hidden text and running it is never allowed.');
  if (dashedPortInCommand().test(command)) return set('Agents may never reach Dashed itself.');
  if (/--no-preserve-root/.test(lower)) return set('Deleting from the root of a drive is never allowed.');
  if (readsStoredEnvironment(command)) {
    return set('Reading the user or machine environment variables is never allowed: that is where keys and tokens are kept.');
  }
  if (readsUserRegistry(command)) {
    return set('Reading the user registry (HKCU or HKEY_USERS), or a registry key Dashed cannot see, is never allowed: that is where keys and tokens are kept.');
  }
  if (ps || /\b(powershell|pwsh)(\.exe)?\b/i.test(command)) {
    const built = psBuiltPath(command);
    if (built.deny) return set(built.deny);
    if (built.dynamic) info.dynamic = true;
  }
  if (!ps) {
    const why = questionWildcardReason(command);
    if (why) return set(why);
  }

  for (const segment of splitSegments(command)) {
    let ws = words(segment);
    const assigned = ws.length;
    while (ws.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[0])) ws = ws.slice(1); // VAR=value prefixes
    const prefixed = ws.length < assigned; // CDPATH=.. cd src goes where CDPATH says
    while (ws.length && SHELL_WRAPPERS.has(commandWord(ws[0]))) {
      const wrapper = commandWord(ws[0]);
      ws = ws.slice(1);
      // builtin -- cd, command -p cd: the options of these two come before the command they run.
      if (wrapper === 'builtin' || wrapper === 'command') while (ws.length && ws[0].startsWith('-')) ws = ws.slice(1);
    }
    if (!ws.length) continue;
    const word = commandWord(ws[0]);
    const args = ws.slice(1);
    const largs = args.map((a) => a.toLowerCase());

    // A change of folder out of the run folder: the shell keeps it for later commands, so it is never remembered.
    if (LOCATION_WORDS.has(word) && (prefixed || word === 'popd' || word === 'pop-location' || !locationInside(args, ctx))) info.dynamic = true;

    // A shell inside the shell (bash -c, cmd /c, powershell -Command, wsl ...): analyse what it runs.
    if (SHELL_HOSTS.has(word)) {
      if ((word === 'powershell' || word === 'pwsh') && hasEncodedSwitch(largs)) {
        return set('Encoded PowerShell commands hide what they do, so they are never allowed.');
      }
      info.compound = true;
      if (depth >= 3) return set('That command nests too many shells to check.');
      const i = largs.findIndex((a) => ['/c', '/k', '/r', '-c', '-command', '-commandwithargs'].includes(a));
      let inner: string[] = [];
      if (i >= 0) inner = args.slice(i + 1);
      else {
        const j = args.findIndex((a) => !a.startsWith('-') && !a.startsWith('/'));
        if (j >= 0) inner = args.slice(j);
      }
      if (inner.length) {
        const sub = analyseShell(inner.join(' '), ctx, depth + 1);
        if (sub.deny) return set(sub.deny);
        info.network ||= sub.network;
        info.push ||= sub.push;
        info.install ||= sub.install;
        info.remove ||= sub.remove;
        info.dynamic ||= sub.dynamic;
      }
      continue;
    }

    if (DISK_WORDS.has(word)) return set('Disk and system recovery tools are never allowed.');
    if (POWER_WORDS.has(word)) return set('Shutting down or restarting the computer is never allowed.');
    if (SECURITY_WORDS.has(word)) return set('Security, registry and network settings are never changed by agents.');
    if (HIDDEN_RUN_WORDS.has(word)) return set('Commands that run text as code hide what they do, so they are never allowed.');
    if (word === 'reg' && ['add', 'delete', 'import', 'restore', 'load', 'unload', 'copy', 'save'].includes(largs[0] ?? '')) {
      return set('Registry changes are never allowed.');
    }
    if (/^(set|new|remove|rename|clear|copy|move)-item(property)?$/.test(word) && largs.some((a) => /^(-path:)?(hklm|hkcu|hkcr|hku|hkcc|registry)::?/.test(a) || a.startsWith('hkey_'))) {
      return set('Registry changes are never allowed.');
    }
    if (word === 'schtasks' && largs.some((a) => /^\/(create|delete|change|run)$/.test(a))) return set('Scheduled tasks are never changed by agents.');
    if (word === 'sc' && ['create', 'delete', 'config', 'stop', 'start', 'failure', 'sdset'].includes(largs[0] ?? '')) return set('Windows services are never changed by agents.');

    // Publishing.
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(word) && largs.some((a) => a === 'publish' || a === 'unpublish')) return set('Publishing packages is never allowed.');
    if ((word === 'cargo' || word === 'poetry') && largs[0] === 'publish') return set('Publishing packages is never allowed.');
    if (word === 'twine' && largs[0] === 'upload') return set('Publishing packages is never allowed.');
    if (word === 'gem' && largs[0] === 'push') return set('Publishing packages is never allowed.');
    if (word === 'dotnet' && largs[0] === 'nuget' && largs[1] === 'push') return set('Publishing packages is never allowed.');
    if (word === 'gh' && largs[0] === 'repo' && largs[1] === 'delete') return set('Deleting GitHub repositories is never allowed.');

    // Git.
    if (word === 'git') {
      const { sub, rest } = gitSub(args);
      const lrest = rest.map((r) => r.toLowerCase());
      if (sub === 'push') {
        if (lrest.some((a) => a.startsWith('--force') || a === '--mirror' || /^-[a-z]*f[a-z]*$/.test(a) || a.startsWith('+'))) return set('Force pushes (and mirror pushes) are never allowed.');
        info.push = true;
        info.network = true;
      }
      if (sub === 'clean') {
        if (lrest.some((a) => /^-[a-z]*x/i.test(a))) return set('git clean that removes ignored files (such as .env and node_modules) is never allowed.');
        info.remove = true;
      }
      if (sub === 'rm' || (sub === 'reset' && lrest.includes('--hard'))) info.remove = true;
      if (sub === 'checkout' && (lrest.includes('--') || lrest.includes('.'))) info.remove = true;
      if (['fetch', 'pull', 'clone', 'ls-remote', 'submodule', 'remote'].includes(sub)) info.network = true;
      if (sub === 'config' && lrest.some((a) => a === '--global' || a === '--system')) return set('Agents never change your global git settings.');
    }

    // Network and installs.
    if (NET_WORDS.has(word)) {
      if (reachesDashedPort(args)) return set('Agents may never reach Dashed itself.');
      info.network = true;
    }
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(word)) {
      const sub = largs[0] ?? '';
      if (['i', 'install', 'add', 'ci', 'update', 'up', 'upgrade', 'dlx', 'x', 'exec', 'create', 'init'].includes(sub) || (word === 'yarn' && !sub)) info.install = true;
    }
    if (['npx', 'pnpx', 'bunx'].includes(word)) info.install = true;
    if (['pip', 'pip3', 'uv', 'poetry', 'pipx', 'conda'].includes(word) && ['install', 'add', 'sync', 'pip', 'download'].includes(largs[0] ?? '')) info.install = true;
    if (['python', 'python3', 'py'].includes(word) && largs[0] === '-m' && ['pip', 'ensurepip'].includes(largs[1] ?? '')) info.install = true;
    if (['cargo', 'go', 'gem', 'choco', 'winget', 'scoop', 'brew'].includes(word) && ['install', 'add', 'get', 'upgrade'].includes(largs[0] ?? '')) info.install = true;
    if (word === 'dotnet' && (largs[0] === 'add' || (largs[0] === 'tool' && largs[1] === 'install'))) info.install = true;
    if (/^install-(module|package|script)$/.test(word)) info.install = true;

    // Deletes: never a drive, the user folder, or anything outside the run's own folders.
    if (DELETE_WORDS.has(word)) {
      info.remove = true;
      for (const t of args.filter((a) => !isFlag(a, word))) {
        const expanded = expandVars(t);
        if (/[$%]/.test(expanded)) continue; // cannot resolve: it still asks, at high risk
        if (isNetworkPath(expanded)) return set('Deleting on a network path is never allowed.');
        const abs = resolveAgentPath(expanded, ctx);
        if (isRootOrHome(abs)) return set('Deleting a whole drive or your user folder is never allowed.');
        if (!inAny(abs, [ctx.run.folder, ctx.run.worktree, ctx.run.outputDir])) {
          return set('Agents may only delete files inside their own working folder.');
        }
      }
    }
  }

  // Every token: credential files and protected areas are never touched by a command.
  const tokens = pathTokens(command);
  // A word that cannot be spelled out is a wildcard: high risk and never remembered.
  if (tokens.unsure) info.dynamic = true;
  // Words of git commands, where NAME~1 is a revision, not a file (except git diff --no-index, which reads files).
  const gitWords = new Set<string>();
  for (const segment of splitSegments(command)) {
    const ws = words(segment);
    if (commandWord(ws[0] ?? '') === 'git' && !ws.includes('--no-index')) ws.slice(1).forEach((w) => gitWords.add(w));
  }
  for (const token of tokens.tokens) {
    const expanded = expandVars(token);
    const name = expanded.split(/[\\/]/).pop() ?? '';
    if (isCredentialName(name)) return set(`This command touches ${name}, a credential file. Dashed never lets agents near credential files.`);
    if (isDynamicToken(expanded)) {
      // Wildcards and variables cannot be resolved here: high risk, never remembered, denied near credentials.
      info.dynamic = true;
      if (isNetworkPath(expanded)) return set('Network paths are not allowed.');
      const why = dynamicTokenDeny(expanded, ctx);
      if (why) return set(why);
      continue;
    }
    // ~<digit> marks an 8.3 short name (ENV~1 is .env), so it is resolved like any path.
    const pathish = /[\\/]/.test(expanded) || expanded.startsWith('~') || expanded.startsWith('.') || /^[a-zA-Z]:/.test(expanded) || /~\d/.test(expanded);
    if (!pathish) continue;
    if (isNetworkPath(expanded)) return set('Network paths are not allowed.');
    const abs = resolveAgentPath(expanded, ctx);
    const cred = credentialReason(abs, ctx);
    if (cred) return set(cred);
    if (sameOrInside(abs, CLAUDE_DIR) && !inAny(abs, ctx.readRoots)) return set('Agents never touch Claude Code settings (~/.claude) from a command.');
    // A short name names whatever file has it in the folder it is read in, and that file can change at any time (a
    // file named "npm rc" gets the short name .npmrc has elsewhere). Outside git, where NAME~1 is a revision such as
    // HEAD~1, every such word as written is high risk and never remembered. ($env:TEMP may expand to a short name of
    // the server's own; that is not a word the agent wrote.)
    if (/~\d/.test(token) && !gitWords.has(token)) info.dynamic = true;
  }

  if (/https?:\/\/|\bftp:\/\//i.test(command) || /net\.webclient|downloadstring|downloadfile/i.test(command)) info.network = true;
  return info;
}

/** Interpreters and script runners: what they do depends on a file or script, so a command is never remembered. */
const SHELL_KEY_BLOCKED = new Set([
  'node', 'python', 'py', 'python3', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'tsx', 'ts-node', 'powershell', 'pwsh', 'cmd', 'bash', 'sh', 'wsl',
]);
/** Real git subcommands. Anything else may be an alias that runs another program. */
const GIT_SUBCOMMANDS = new Set([
  'status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'blame', 'describe', 'shortlog', 'tag', 'add', 'commit',
  'checkout', 'switch', 'restore', 'merge', 'rebase', 'stash', 'reset', 'cherry-pick', 'revert', 'mv', 'rm', 'grep', 'cat-file', 'whatchanged', 'reflog',
]);

/** The command's own words with VAR=value prefixes and wrappers (env, time, sudo ...) removed. */
function commandWords(command: string): string[] {
  let ws = words(command.trim());
  while (ws.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[0])) ws = ws.slice(1);
  while (ws.length && SHELL_WRAPPERS.has(commandWord(ws[0]))) ws = ws.slice(1);
  return ws;
}

/** One command, whitespace squeezed, lower-cased except flags (-d is not -D): what a grant or an "allow for this run" matches. */
export function normalCommand(command: string): string {
  return command.trim().split(/\s+/).map((w) => (w.startsWith('-') ? w : w.toLowerCase())).join(' ');
}

/**
 * "shell|<the exact command>" for simple, low-impact commands; null when it must never be remembered.
 * Interpreters and script runners (node, python, npm, powershell ...), git with -c or an alias, wildcards and
 * variables, and anything compound, networked, installing or deleting are never remembered.
 */
function shellKey(command: string, info: ShellInfo): string | null {
  if (info.deny || info.network || info.push || info.install || info.remove || info.compound || info.dynamic) return null;
  const ws = commandWords(command);
  if (!ws.length || !ws[0]) return null;
  const word = commandWord(ws[0]);
  if (SHELL_KEY_BLOCKED.has(word) || /\.(ps1|bat|cmd|sh|js|mjs|cjs|py)["']?$/i.test(ws[0])) return null;
  if (word === 'git') {
    const args = ws.slice(1);
    if (args.some((a) => /^(-c|--config-env)\b/i.test(a) || /^-c./.test(a))) return null;
    if (!GIT_SUBCOMMANDS.has(gitSub(args).sub)) return null;
  }
  const exact = normalCommand(command);
  return exact ? `shell|${exact}` : null;
}

/** The start of a command for a title: up to three words, stopping at the first shell operator. */
function shortCommand(command: string): string {
  const first = command.trim().split(/\r?\n/)[0] ?? '';
  const all = first.split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (const w of all) {
    if (/^(&&|\|\||\||;|&|>>?|<|2>&1)$/.test(w) || kept.length === 3) break;
    kept.push(w);
  }
  const text = kept.join(' ');
  return truncate(kept.length < all.length || first !== command.trim() ? `${text} …` : text, 60);
}

function checkShell(toolName: string, input: Input, ctx: ToolContext): PolicyVerdict {
  if (!ctx.agent.allowShell) return deny('This agent is not allowed to run commands.');
  const command = str(input.command);
  if (!command.trim()) return deny('That command is empty.');
  const info = analyseShell(command, ctx, 0, toolName === 'PowerShell');
  if (info.deny) return deny(info.deny);
  const key = shellKey(command, info);
  const high = info.network || info.push || info.install || info.remove || info.dynamic;
  const reason = info.push
    ? 'Pushing sends code to GitHub. Dashed never pushes on its own.'
    : info.install
      ? 'Installing packages runs code from the internet on this computer.'
      : info.network
        ? 'This command reaches the internet or another computer.'
        : info.remove
          ? 'This command deletes or discards files.'
          : info.dynamic
            ? 'This command uses wildcards or variables, or builds text while it runs, so Dashed cannot see exactly which files it touches.'
            : 'Commands can change files on this computer, so each one waits for you unless you have allowed it.';
  return ask({
    risk: high ? 'high' : 'medium',
    title: `${ctx.agent.name} wants to run ${shortCommand(command)} in ${runFolderName(ctx)}`,
    action: command,
    reason,
    canAllowForRun: key !== null,
    canGrant: key !== null,
  });
}

// ---------------------------------------------------------------- web

function ipv4Private(h: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

/** True for this computer, the local network and names that point at them. */
export function isPrivateHost(hostname: string): boolean {
  let h = hostname.toLowerCase().replace(/\.$/, '');
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true;
  if (h.startsWith('localhost.') || WILDCARD_DNS_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`))) return true;
  if (ipv4Private(h)) return true;
  if (h.includes(':')) {
    if (h === '::1' || h === '::' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)) return true;
    const mapped = /^::ffff:(.+)$/.exec(h);
    if (mapped) {
      const tail = mapped[1];
      if (tail.includes('.')) return ipv4Private(tail);
      const g = tail.split(':');
      if (g.length === 2) {
        const n = (parseInt(g[0], 16) << 16) + parseInt(g[1], 16);
        return ipv4Private([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
      }
      return true;
    }
    return false;
  }
  // Wildcard DNS names that embed a private address, such as 127.0.0.1.nip.io or 10-0-0-1.sslip.io.
  if (/(^|[.-])(127|10|0)[.-]\d{1,3}[.-]\d{1,3}[.-]\d{1,3}([.-]|$)/.test(h) || /(^|[.-])192[.-]168[.-]/.test(h) || /(^|[.-])169[.-]254[.-]/.test(h)) return true;
  if (/(^|[.-])172[.-](1[6-9]|2\d|3[01])[.-]/.test(h)) return true;
  return false;
}

const WILDCARD_DNS_DOMAINS = ['nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'vcap.me', 'lacolhost.com'];

/** Well-known DNS names that point at private or loopback addresses. Checks here are synchronous, so the whole name is refused. */
function isWildcardDnsHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return h.endsWith('.localhost') || h.startsWith('localhost.') || WILDCARD_DNS_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}

function checkUrl(raw: string, opts: { allowLocal: boolean }): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'That is not a valid web address.';
  }
  if (u.protocol === 'about:' && u.href === 'about:blank') return null;
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Only http and https web addresses are allowed.';
  const host = u.hostname;
  const lowerHost = host.toLowerCase().replace(/\.$/, '');
  if (isWildcardDnsHost(host)) return 'That address uses a wildcard DNS name that can point at this computer or the local network, so it is not allowed.';
  const local = isPrivateHost(host);
  if (!local && u.port && u.port !== '80' && u.port !== '443') return 'Web addresses with an unusual port number are not allowed.';
  if (local && blockedPorts().has(u.port || (u.protocol === 'https:' ? '443' : '80'))) return 'Agents may never reach Dashed itself.';
  if (local && !opts.allowLocal) return 'Agents may not reach this computer or the local network from the web tools.';
  return null;
}

function checkWeb(toolName: string, input: Input, ctx: ToolContext): PolicyVerdict {
  if (!ctx.agent.allowWeb) return deny('This agent is not allowed to use the web.');
  if (toolName === 'WebSearch') return allow('Web search is on for this agent.');
  const why = checkUrl(str(input.url), { allowLocal: false });
  return why ? deny(why) : allow('Public web page.');
}

// ---------------------------------------------------------------- MCP

function splitMcp(name: string): { server: string; tool: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { server: m[1], tool: m[2] } : null;
}

/** Words in a tool name: get_records, getRecords, API-post-search, notion-fetch. */
function toolWords(tool: string): string[] {
  return tool
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const MCP_DENY_VERBS = new Set([
  'send', 'post', 'publish', 'activate', 'deactivate', 'delete', 'execute', 'exec', 'trigger', 'merge', 'push', 'reply', 'forward', 'invite',
  'broadcast', 'tweet', 'notify', 'pay', 'purchase', 'buy', 'charge', 'refund', 'transfer', 'trade', 'destroy', 'drop', 'trash', 'wipe', 'purge',
]);
const MCP_WRITE_VERBS = new Set([
  'create', 'update', 'set', 'add', 'edit', 'write', 'upsert', 'insert', 'modify', 'patch', 'put', 'move', 'rename', 'upload', 'import', 'convert',
  'apply', 'save', 'enable', 'disable', 'assign', 'complete', 'mark', 'label', 'tag', 'approve', 'schedule', 'book', 'cancel', 'restore', 'copy',
  'duplicate', 'remove', 'archive', 'run', 'start', 'stop', 'submit', 'share', 'sync', 'deploy', 'install', 'reset', 'revoke', 'grant', 'login',
]);
const MCP_READ_VERBS = new Set(['get', 'list', 'search', 'read', 'query', 'fetch', 'find', 'describe', 'status', 'show', 'retrieve']);

/** MCP servers that drive a web browser (Playwright, Puppeteer, Chrome DevTools, browser-use and the like). */
export const isBrowserServer = (server: string): boolean => /playwright|puppeteer|browser|chrom(e|ium)|selenium|webdriver/i.test(server);

/** This computer only: localhost, 127.x.x.x and ::1 (not the local network). */
function isLoopbackHost(hostname: string): boolean {
  let h = hostname.toLowerCase().replace(/\.$/, '');
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h === 'localhost' || h === '::1') return true;
  const v4 = /^(?:::ffff:)?(\d{1,3})\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.exec(h);
  return !!v4 && Number(v4[1]) === 127;
}

/**
 * Argument names that carry a web address to a browser tool: url, href, uri, their plurals, any name ending in "url",
 * and upstream (browser_route fetches its responses from there).
 */
const isBrowserUrlKey = (k: string): boolean => /^(url|href|uri)s?$/i.test(k) || /url$/i.test(k) || /^upstream$/i.test(k);

/** Argument names of Playwright tools that name a file the browser reads or writes (Playwright MCP 0.0.87). */
const BROWSER_FILE_KEYS = new Set(['filename', 'bodyfile', 'paths']);

/** Every file name a browser tool was given, nested objects and lists included (a few levels deep). */
function browserFiles(input: Input): string[] {
  const out: string[] = [];
  const visit = (v: unknown, named: boolean, depth: number): void => {
    if (depth > 4 || out.length > 50) return;
    if (typeof v === 'string') {
      if (named && v.trim()) out.push(v.trim());
    } else if (Array.isArray(v)) v.slice(0, 50).forEach((x) => visit(x, named, depth + 1));
    else if (isRecord(v)) for (const [k, x] of Object.entries(v)) visit(x, BROWSER_FILE_KEYS.has(k.toLowerCase()), depth + 1);
  };
  visit(input, false, 0);
  return out;
}

/** A browser_route that answers the page from a site off this computer. */
function routesOffComputer(tool: string, input: Input): boolean {
  if (tool !== 'browser_route' || !str(input.upstream).trim()) return false;
  try {
    return !isLoopbackHost(new URL(str(input.upstream).trim()).hostname);
  } catch {
    return true;
  }
}

/** Every web address a browser tool was given, nested objects and lists included (a few levels deep). */
function browserUrls(input: Input): string[] {
  const out: string[] = [];
  const visit = (v: unknown, named: boolean, depth: number): void => {
    if (depth > 4 || out.length > 50) return;
    if (typeof v === 'string') {
      if (named && v.trim()) out.push(v.trim());
    } else if (Array.isArray(v)) v.slice(0, 50).forEach((x) => visit(x, named, depth + 1));
    else if (isRecord(v)) for (const [k, x] of Object.entries(v)) visit(x, isBrowserUrlKey(k), depth + 1);
  };
  visit(input, false, 0);
  return out;
}

/**
 * Where a browser may go. Never Dashed itself. An agent with web access may open public pages and local dev servers.
 * An agent without web access may open pages on this computer only, so text it was given cannot send it to a public site.
 */
function browserUrlReason(raw: string, ctx: ToolContext): string | null {
  const why = checkUrl(raw, { allowLocal: true });
  if (why) return why;
  if (ctx.agent.allowWeb) return null;
  const u = new URL(raw); // checkUrl has parsed it already
  if (u.protocol === 'about:') return null;
  return isLoopbackHost(u.hostname) ? null : 'This agent is not allowed to use the web, so its browser may only open pages on this computer.';
}

function checkPlaywright(tool: string, input: Input, ctx: ToolContext): PolicyVerdict {
  if (tool === 'browser_run_code_unsafe') return deny('Running unrestricted code in the browser is never allowed.');
  for (const u of browserUrls(input)) {
    const why = browserUrlReason(u, ctx);
    if (why) return deny(why);
  }
  // Files the browser reads or writes (a response body, saved storage state, a snapshot): the same credential checks as
  // any other tool. Playwright resolves relative names in the agent's working folder.
  const files = browserFiles(input);
  for (const f of files) {
    if (hasHiddenUnicode(f)) return deny('An argument contains hidden Unicode characters.');
    if (isNetworkPath(f)) return deny('Network paths are not allowed.');
    const why = writtenCredentialReason(f) ?? credentialReason(resolveAgentPath(f, ctx), ctx);
    if (why) return deny(why);
  }
  // A file the browser writes (snapshot, screenshot, response body) follows the same rules as Write.
  const written = str(input.filename).trim();
  if (written && tool !== 'browser_set_storage_state') {
    const verdict = checkWrite('Write', { file_path: written }, ctx);
    if (verdict.decision !== 'allow') return verdict;
  }
  if (routesOffComputer(tool, input)) {
    return ask({
      risk: 'medium',
      title: `${ctx.agent.name} wants the browser to answer requests from another site`,
      action: `${str(input.pattern)} from ${str(input.upstream)}`,
      reason: 'The page would be answered by that web address, and what the page sends would go there too.',
      canAllowForRun: false,
      canGrant: false,
    });
  }
  if (tool === 'browser_drop' && files.length) {
    return ask({
      risk: 'high',
      title: `${ctx.agent.name} wants to drop ${files.length === 1 ? 'a file' : `${files.length} files`} onto a page`,
      action: files.join('\n'),
      reason: 'Dropping files on a page sends them from this PC to that website.',
      canAllowForRun: false,
      canGrant: false,
    });
  }
  if (tool === 'browser_file_upload') {
    const paths = Array.isArray(input.paths) ? input.paths.filter((p): p is string => typeof p === 'string') : [];
    for (const p of paths) {
      if (isNetworkPath(p)) return deny('Network paths are not allowed.');
      const abs = resolveAgentPath(p, ctx);
      const cred = credentialReason(abs, ctx);
      if (cred) return deny(cred);
    }
    return ask({
      risk: 'high',
      title: `${ctx.agent.name} wants to upload ${paths.length === 1 ? 'a file' : `${paths.length} files`} in the browser`,
      action: paths.length ? paths.join('\n') : 'browser_file_upload',
      reason: 'Uploading sends files from this computer to a website.',
      canAllowForRun: false,
      canGrant: false,
    });
  }
  if (tool === 'browser_evaluate') {
    return ask({
      risk: 'medium',
      title: `${ctx.agent.name} wants to run JavaScript in the browser`,
      action: str(input.function) || str(input.expression) || JSON.stringify(input),
      reason: ctx.agent.allowWeb
        ? 'Scripts in the page can read or change what the page shows and sends.'
        : 'Scripts in the page can read or change what the page shows and sends, and could reach the web, which this agent may not use.',
      // Without web access each script is checked by you, so a script cannot quietly send data to a public site.
      canAllowForRun: ctx.agent.allowWeb,
      canGrant: false,
    });
  }
  return allow('Browser automation.');
}

function checkDashedTool(name: string, input: Input, ctx: ToolContext): PolicyVerdict {
  if (name === REMEMBER_TOOL) {
    // It only asks the owner to keep one line: nothing is written until they choose Keep, so every agent may call it.
    return allow('Asks the person you work for; changes nothing until they keep it.');
  }
  if (name === SESSION_REPORT_TOOL) {
    // It only tells Dashed the goal is done or that the owner is needed; it changes nothing.
    return ctx.run.keepWorking === true ? allow('Reports to Dashed; changes nothing.') : deny('Only keep-working sessions report this way. Put your answer in your final message.');
  }
  // Role tools belong to one built-in agent by id. Their own server code is the guard:
  // dispatch decides what starts and what waits for the owner.
  const owner = roleToolOwner(name);
  if (owner) {
    if (ctx.agent.id !== owner) return deny('Only the Chief of Staff dispatches work to other agents.');
    return allow('Chief of Staff dispatch: Dashed decides what starts and what waits for the person you work for.');
  }
  if (!DASHED_ALL_TOOL_NAMES.includes(name)) return deny('Dashed does not have that tool.');
  const group = dashedToolGroup(name);
  if (!group || !ctx.agent.dashedTools.includes(group)) return deny(`This agent does not have the Dashed ${group ?? 'tool'} tools.`);
  if (DASHED_READ_ONLY_TOOL_NAMES.includes(name)) return allow('Read-only Dashed tool.');
  const short = name.slice(DASHED_TOOL_PREFIX.length);
  const folderName = runFolderName(ctx);
  if (short === 'run_tests') {
    const script = str(input.script) || 'test';
    const shown = script === 'test' ? 'npm test' : `npm run ${script}`;
    const cmd = npmScriptCommand(cwdOf(ctx), script);
    const hooks = npmLifecycleScripts(cwdOf(ctx), script);
    const skipped = hooks.length ? `\nThese also exist but will NOT run: ${hooks.map((h) => `${h.name} (${h.command})`).join(', ')}` : '';
    return ask({
      risk: 'medium',
      title: `${ctx.agent.name} wants to run ${shown} in ${folderName}`,
      action: `${cmd ? `${shown}  (runs: ${cmd})` : shown}${skipped}`,
      reason: hooks.length
        ? `Tests run the project's own scripts on this computer, and the agent may have changed them. This project also has ${hooks.map((h) => h.name).join(' and ')}, which Dashed will not run.`
        : "Tests run the project's own scripts on this computer, and the agent may have changed them.",
      canAllowForRun: false,
      canGrant: false,
    });
  }
  if (short === 'notion_add_comment') {
    return ask({
      risk: 'medium',
      title: `${ctx.agent.name} wants to comment on a task`,
      action: `Task ${str(input.id)}: ${str(input.text)}`,
      reason: 'This adds a comment to the task tracker, where anyone who can see the tracker can read it.',
      canAllowForRun: false,
      canGrant: false,
    });
  }
  if (short === 'notion_set_status') {
    return ask({
      risk: 'medium',
      title: `${ctx.agent.name} wants to change a task's status`,
      action: `Task ${str(input.id)}: set status to "${str(input.status)}"`,
      reason: 'This changes the task tracker, where anyone who can see the tracker can see the new status.',
      canAllowForRun: false,
      canGrant: false,
    });
  }
  return deny('Dashed does not allow that tool.');
}

/** Argument names that carry a file path, a file address or a web address to an MCP tool. */
const MCP_PATH_KEYS = new Set([
  'uri', 'url', 'path', 'file', 'filepath', 'file_path', 'paths', 'filename', 'files', 'urls', 'uris',
  'source', 'sources', 'destination', 'src', 'dest', 'file_paths', 'filepaths', 'filenames', 'directory', 'dir', 'folder', 'cwd',
]);
/** Argument names that may hold a mail or app folder (/Inbox) rather than a file path. */
const MCP_FOLDER_KEYS = new Set(['folder', 'folders', 'mailbox']);
/** Argument names that may name a file without being a path name: target, outputPath, name, from, attachment ... */
const isFileArgKey = (k: string): boolean => /path|file|dir|folder|source|src|dest|target|location|attachment|document|name|^from$|^cwd$|^root$/i.test(k);
/** How far into nested arguments the check looks. Bigger arguments count as naming a place outside the folders. */
const MCP_ARG_MAX_DEPTH = 12;
const MCP_ARG_MAX_NODES = 20_000;
const MCP_ARG_MAX_CHARS = 1_000_000;
/** How many paths are looked up on disk (links, 8.3 names, which folder they are in). More make the call wait for you. */
const MCP_ARG_MAX_RESOLVED = 32;

/** Why a path names a credential as written (its name, a key folder, a git config), or null. No disk access. */
function writtenCredentialReason(raw: string): string | null {
  let p = raw.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  if (/^file:/i.test(p)) {
    try {
      p = fileURLToPath(p);
    } catch {
      return null; // reported as an invalid file address by the full check
    }
  }
  if (/[$%~]/.test(p)) p = expandVars(p);
  const parts = p.split(/[\\/]+/).filter(Boolean);
  const name = parts[parts.length - 1] ?? '';
  if (isCredentialName(name)) return `${name} is a credential file. Dashed never lets agents read or change credential files.`;
  const segs = parts.map(cleanName);
  if (segs.some((s) => CREDENTIAL_FOLDERS.has(s))) return 'That folder holds keys and credentials. Dashed never lets agents into it.';
  if (segs.length >= 2 && segs[segs.length - 1] === 'config' && segs[segs.length - 2] === '.git') {
    return 'A git config file can hold access tokens, so agents never read it. Use the Dashed git tools instead.';
  }
  return null;
}

/**
 * The path a value reaches, worked out from its text alone: variables and ~ expanded, both slash styles read as one,
 * and . and .. collapsed the way Windows does before it opens a file (only an exact .. climbs, never above the start).
 * Drive (C:/), rooted (/x) and Git Bash (/c/) forms keep their start. Network paths are returned as written: they are
 * refused anyway. Every check on a path argument runs on this form, so /zzz/../Users is judged as /Users.
 */
function lexicalPath(raw: string): string {
  let s = raw.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  if (/[$%~]/.test(s)) s = expandVars(s);
  if (isNetworkPath(s)) return s;
  s = stripLongPrefix(s);
  if (/^~(?=$|[\\/])/.test(s)) s = HOME + s.slice(1);
  s = s.replace(/\\/g, '/');
  const drive = /^[a-zA-Z]:/.exec(s)?.[0] ?? '';
  const rest = s.slice(drive.length);
  return rest ? drive + path.posix.normalize(rest) : s;
}

/** sameOrInside with each path looked up on disk once per check. */
type Inside = (child: string, parent: string) => boolean;
function memoInside(): Inside {
  const seen = new Map<string, string>();
  const canon = (p: string): string => {
    let c = seen.get(p);
    if (c === undefined) {
      c = canonical(p);
      seen.set(p, c);
      seen.set(c, c);
    }
    return c;
  };
  return (child, parent) => pathInside(canon(child), canon(parent));
}

/**
 * A value that starts at the root of the drive (/Inbox, /api/v1) is a file path only when its first folder exists there.
 * Give it the lexicalPath form, so /zzz/../Users is judged by Users. Answers are kept for one check, so a long list of
 * routes costs one look at the disk. The root is the root of the agent's drive (onAgentDrive).
 */
function rootPathChecker(ctx: ToolContext): (v: string) => boolean {
  const seen = new Map<string, boolean>();
  return (v) => {
    if (!/^[\\/](?![\\/])/.test(v) || /^\/[a-zA-Z]\//.test(v)) return true;
    const first = v.split(/[\\/]+/).filter(Boolean)[0];
    if (!first) return true; // the root itself
    // Windows folder names ignore case; on Mac and Linux /TMP and /tmp may be different folders, so they are kept apart.
    const key = process.platform === 'win32' ? first.toLowerCase() : first;
    let real = seen.get(key);
    if (real === undefined) {
      real = fs.existsSync(path.resolve(onAgentDrive(path.sep + first, ctx)));
      seen.set(key, real);
    }
    return real;
  };
}

/** The result of inspectMcpArgs for the input of the check in progress: one tool call is looked at once. */
let mcpArgsMemo: WeakMap<object, McpArgs> | null = null;

/**
 * A value under any argument name that is plainly a path on this computer: C:\..., /c/..., a path from the root with a
 * folder in it (/Users/..., every full path on Mac and Linux), ~/..., \\server\..., file:, %VAR%\... Under free text, a
 * path from the root counts as a file only when its first folder exists (rootPathChecker), so /api/v1 is not one.
 */
function looksLikeLocalPath(v: string): boolean {
  if (v.length > 4096 || /[\r\n]/.test(v)) return false;
  return (
    /^[a-zA-Z]:[\\/]/.test(v) ||
    /^[\\/][^\\/\s]+[\\/]/.test(v) ||
    /^~[\\/]/.test(v) ||
    /^\\\\[^\\]/.test(v) ||
    /^file:/i.test(v) ||
    /^(%[A-Za-z_][\w()]*%|\$env:[A-Za-z_]\w*|\$\{?[A-Za-z_]\w*\}?)[\\/]/i.test(v)
  );
}

/** A value that may name a file (a relative path, a path that starts at a root, or an 8.3 short name): its credential name is checked. */
function mayNameCredential(v: string): boolean {
  if (v.length > 4096 || /\s/.test(v) || /^[a-z][a-z0-9+.-]*:\/\//i.test(v) || isNetworkPath(v)) return false;
  return /[\\/]/.test(v) || v.startsWith('.') || /~\d/.test(v); // ~<digit>: an 8.3 short name (ENV~1)
}

/** A value that may name a file and is worth looking up on disk: a parent folder, an 8.3 short name, or a path from a root. */
function looseNeedsResolving(v: string): boolean {
  return /^[\\/~%$]/.test(v) || v.split(/[\\/]+/).some((s) => s === '..' || /~\d/.test(s));
}

interface McpArgs {
  deny?: string;
  /** A file path or file:// address outside the folders this agent may read. */
  outside: boolean;
  /** A web address argument (already checked as public). */
  hasUrl: boolean;
  /** Any path or address argument at all. */
  any: boolean;
}

/**
 * Look at the string arguments that name files or addresses, at any depth: credentials and local addresses are denied.
 * Values under a path name (path, url, source ...) are paths or addresses. Under any other name, a value that is plainly a
 * path on this computer is checked as a path, and a value that may name a file has its credential name checked.
 */
function inspectMcpArgs(input: Input, ctx: ToolContext): McpArgs {
  const hit = mcpArgsMemo?.get(input);
  if (hit) return hit;
  const res = inspectMcpArgsOnce(input, ctx);
  mcpArgsMemo?.set(input, res);
  return res;
}

function inspectMcpArgsOnce(input: Input, ctx: ToolContext): McpArgs {
  const res: McpArgs = { outside: false, hasUrl: false, any: false };
  // Values under a path name, or plainly paths. `exempt`: under a folder name (a mail folder such as /Inbox) or no path
  // name, so a root path whose first folder does not exist is not a file. A value under a file name is never exempt.
  const values: { raw: string; exempt: boolean }[] = [];
  const loose: string[] = [];
  let nodes = 0;
  let chars = 0;
  let tooBig = false;
  const isRealRoot = rootPathChecker(ctx);
  // Each value's lexicalPath form is needed up to three times below: worked out once, so a long list stays cheap.
  const lexical = new Map<string, string>();
  const lexicalOf = (raw: string): string => {
    let p = lexical.get(raw);
    if (p === undefined) {
      p = lexicalPath(raw);
      lexical.set(raw, p);
    }
    return p;
  };
  // `fileKey`: the argument name may name a file (target, outputPath, name, from ...), so a relative path, a bare
  // credential name or the last word of a value with spaces is checked too. Free text (query, title, body) is not.
  const visit = (v: unknown, named: boolean, depth: number, folderKey = false, fileKey = false): void => {
    if (tooBig) return;
    if (++nodes > MCP_ARG_MAX_NODES || depth > MCP_ARG_MAX_DEPTH) {
      tooBig = true;
      return;
    }
    if (typeof v === 'string') {
      chars += v.length;
      if (chars > MCP_ARG_MAX_CHARS) {
        tooBig = true;
        return;
      }
      const s = v.trim();
      if (!s) return;
      // A value from the root under no path name (a route, a regular expression such as \w+\.npmrc) is a path only
      // when its first folder exists; otherwise it is read as free text or a file name below. A Git Bash drive (/c/) is
      // always a path, tested as written: .. after it (/c/../zzz/.env) must not turn it into a missing first folder.
      if (named || (looksLikeLocalPath(s) && (/^\/[a-zA-Z]\//.test(s) || isRealRoot(lexicalOf(s))))) values.push({ raw: s, exempt: folderKey || !named });
      else if (!fileKey) {
        // Free text: only a value that is plainly a path (above) is checked.
      } else if (mayNameCredential(s)) loose.push(s);
      else if (/\s/.test(s)) {
        // A path through a folder with a space ("sub dir/../.env"): its last word is checked when it has a folder in it.
        const last = s.split(/\s+/).pop() ?? '';
        if (/[\\/]/.test(last) && mayNameCredential(last)) loose.push(last);
      } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/[*?[\]{}]/.test(s) && isCredentialName(s)) loose.push(s); // a bare name (credentials.json), not a pattern (*.env)
      // JSON inside a string is read like the arguments around it (within the same limits).
      if (/^[[{]/.test(s)) {
        let inner: unknown;
        try {
          inner = JSON.parse(s);
        } catch {
          return;
        }
        visit(inner, false, depth + 1);
      }
    } else if (Array.isArray(v)) {
      for (const x of v) visit(x, named, depth + 1, folderKey, fileKey);
    } else if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) {
        const lk = k.toLowerCase();
        visit(x, MCP_PATH_KEYS.has(lk), depth + 1, MCP_FOLDER_KEYS.has(lk), isFileArgKey(lk));
      }
    }
  };
  visit(input, false, 0);
  // Arguments too big to check in full are treated as naming a place outside the folders: they wait for you.
  if (tooBig) res.outside = true;
  // Every value as written first: credential names and key folders, with no disk access, so a long list costs little.
  for (const raw of [...loose, ...values.map((x) => x.raw)]) {
    if (/^https?:\/\//i.test(raw)) continue;
    let why = writtenCredentialReason(raw);
    if (!why && !/^file:/i.test(raw)) {
      const p = lexicalOf(raw);
      if (p !== raw) why = writtenCredentialReason(p); // the same text gives the same answer, so it is not asked twice
    }
    if (why) return { ...res, deny: why };
  }
  // Then on disk (links, 8.3 names, which folder a path is in), for a limited number of paths. Past that the call waits.
  const inside = memoInside();
  const readable = readableDirs(ctx);
  const resolved = new Map<string, string>();
  let budget = MCP_ARG_MAX_RESOLVED;
  const resolve = (p: string): string | null => {
    let abs = resolved.get(p);
    if (abs === undefined) {
      if (budget <= 0) return null;
      budget--;
      abs = resolveAgentPath(p, ctx);
      resolved.set(p, abs);
    }
    return abs;
  };
  for (const raw of loose) {
    if (!looseNeedsResolving(raw)) continue;
    const p = lexicalOf(raw);
    if (!isRealRoot(p)) continue;
    const abs = resolve(p);
    if (abs === null) {
      res.outside = true;
      break;
    }
    const cred = credentialReason(abs, ctx, inside);
    if (cred) return { ...res, deny: cred };
  }
  for (const { raw, exempt } of values) {
    res.any = true;
    if (hasHiddenUnicode(raw)) return { ...res, deny: 'An argument contains hidden Unicode characters.' };
    if (/^https?:\/\//i.test(raw)) {
      res.hasUrl = true;
      const why = checkUrl(raw, { allowLocal: false });
      if (why) return { ...res, deny: why };
      continue;
    }
    let p = raw;
    if (/^file:/i.test(raw)) {
      try {
        p = fileURLToPath(raw);
      } catch {
        return { ...res, deny: 'That file address is not valid.' };
      }
    }
    if (isNetworkPath(p)) return { ...res, deny: 'Network paths are not allowed.' };
    p = lexicalOf(p);
    if (isNetworkPath(p)) return { ...res, deny: 'Network paths are not allowed.' };
    // A mail folder (/Inbox) is not a file: where it may be one, only a path whose first folder exists is a file.
    if (exempt && !isRealRoot(p)) continue;
    const abs = resolve(p);
    if (abs === null) {
      res.outside = true;
      continue;
    }
    const cred = credentialReason(abs, ctx, inside);
    if (cred) return { ...res, deny: cred };
    if (!(inAny(abs, readable, inside) || ownSessionFile(abs, ctx, inside))) res.outside = true;
  }
  return res;
}

/**
 * Credential names a file pattern is tested against: a pattern that can match one aims at credential files. Names with
 * an everyday extension (credentials.json, Subscriptions.md) are left to the scan of the folder, so *.json and *.md
 * searches are not held back where no such file exists.
 */
const CREDENTIAL_SAMPLES = [
  '.env', '.env.local', 'prod.env', '.envrc', '.npmrc', '.netrc', '_netrc', '.pypirc', '.git-credentials', '.credentials.json', '.mcp.json',
  '.claude.json', 'prod.tfvars', 'server.pem', 'server.key', 'cert.pfx', 'cert.p12', 'id_rsa', 'id_ed25519', 'session.token', 'hook.token',
];

/**
 * A file search through an MCP tool (desktop-commander start_search) that could reach a credential file, like a Grep
 * that waits: hidden files included, a file pattern that can match a credential name, or a folder holding credential
 * files that the pattern does not rule out. Such a search is never allowed for the run.
 */
function searchMayReachCredentials(tool: string, input: Input, ctx: ToolContext): boolean {
  if (!toolWords(tool).includes('search')) return false;
  if (input.includeHidden === true || input.include_hidden === true) return true;
  const pattern = str(input.filePattern ?? input.file_pattern ?? input.glob).trim();
  // A pattern that matches everything (*, *.*) is no pattern: the folder scan below decides.
  const globs = pattern.split(/[|,;]/).map((p) => p.trim().replace(/\\/g, '/').split('/').pop() ?? '').filter((g) => g && !/^\*(\.\*)?$/.test(g));
  let tests: RegExp[] = [];
  if (globs.length) {
    try {
      tests = globs.map((g) => globToRegExp(g));
    } catch {
      return true;
    }
    // As in a shell glob, a wildcard does not match the leading dot of a hidden name.
    if (CREDENTIAL_SAMPLES.some((n) => globs.some((g, i) => (!n.startsWith('.') || g.startsWith('.')) && tests[i].test(n)))) return true;
  }
  const where = str(input.path) || cwdOf(ctx);
  if (isNetworkPath(where)) return true;
  const names = credentialNamesUnder(resolveAgentPath(where, ctx));
  return names.some((n) => !tests.length || tests.some((re) => re.test(n)));
}

/** Converters read whatever file or address they are given, so an approval is never reused. */
const isConverterServer = (server: string): boolean => /markitdown/i.test(server);

/** Argument names whose value is a command for the tool to run. */
const MCP_COMMAND_KEYS = new Set(['command', 'commands', 'cmd', 'cmdline', 'command_line', 'commandline', 'shell_command', 'script']);
/** Words in a server or tool name that mark a tool running commands on this computer (start_process, run_in_terminal). */
const MCP_SHELL_WORDS = new Set(['process', 'processes', 'subprocess', 'terminal', 'terminals', 'shell', 'pty', 'repl', 'console']);

interface McpCommands {
  /** The server or tool runs commands on this computer, so its commands get the same checks as a Bash command. */
  shell: boolean;
  /** The command texts in the arguments (for a shell tool, also the text typed into a running process). */
  texts: string[];
}

function mcpCommands(server: string, tool: string, input: Input): McpCommands {
  const shell = [...toolWords(server), ...toolWords(tool)].some((w) => MCP_SHELL_WORDS.has(w));
  const texts: string[] = [];
  let nodes = 0;
  // A shell tool's command arguments at any depth ({options:{command}}, {steps:[{cmd}]}), within the argument check's limits.
  // Other tools are read at the top level only, as before.
  const visit = (obj: Record<string, unknown>, depth: number): void => {
    for (const [k, v] of Object.entries(obj)) {
      if (++nodes > MCP_ARG_MAX_NODES) return;
      const key = k.toLowerCase();
      if (MCP_COMMAND_KEYS.has(key) || (shell && key === 'input')) {
        if (typeof v === 'string') {
          if (v.trim()) texts.push(v);
        } else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) {
          // A list of commands, or one command as a list of words: each piece and the whole line.
          texts.push(...v.filter((x) => x.trim()), v.join(' '));
        } else if (v !== undefined && v !== null) {
          texts.push(JSON.stringify(v) ?? '');
        }
      } else if (shell && depth < MCP_ARG_MAX_DEPTH) {
        if (isRecord(v)) visit(v, depth + 1);
        else if (Array.isArray(v)) for (const x of v) if (isRecord(x)) visit(x, depth + 1);
      }
    }
    // A shell tool given a program and its arguments ({program:'cmd', args:['/c', ...]}) runs that command line.
    const program = shell ? str(obj.program ?? obj.executable ?? obj.file) : '';
    if (program.trim()) {
      const args = obj.args ?? obj.argv ?? obj.arguments;
      texts.push([program, ...(Array.isArray(args) ? args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))) : [])].join(' '));
    }
  };
  visit(input, 0);
  return { shell, texts: texts.filter((t) => t.trim()) };
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/**
 * The "allow for this run" key for an MCP call, or null when it is never remembered. Most tools are remembered by name, so
 * one approval covers later calls whose arguments pass the same checks. A tool that runs a command is remembered for this
 * exact call only, like a Bash command, and never for a command Bash would never remember.
 */
function mcpRunKey(server: string, tool: string, input: Input, ctx: ToolContext): string | null {
  const args = inspectMcpArgs(input, ctx);
  if (args.deny || args.outside || args.hasUrl) return null;
  if (searchMayReachCredentials(tool, input, ctx)) return null;
  const cmds = mcpCommands(server, tool, input);
  if (!cmds.texts.length) return `mcp|${server}|${tool}`;
  if (cmds.shell && cmds.texts.some((t) => shellKey(t, analyseShell(t, ctx, 0, MCP_SHELL_IS_PS)) === null)) return null;
  return `mcp|${server}|${tool}|${createHash('sha256').update(stableJson(input)).digest('hex').slice(0, 32)}`;
}

/**
 * Name segments of servers (or tools) that carry messages to other people: mail, chat, SMS, calendars and support desks.
 * Names are cut into words (help-desk, google-calendar, conversationsAddMessage) and each word is compared whole, so
 * "desktop" or "composite" never count. Any word holding "mail" counts (gmail, email, mailchimp).
 */
const MESSAGING_WORDS = new Set(['gmail', 'outlook', 'slack', 'teams', 'discord', 'telegram', 'whatsapp', 'sms', 'twilio', 'chat', 'message', 'messaging', 'intercom', 'zendesk', 'calendar', 'desk', 'ticket']);
/** On a messaging server, a tool whose name holds one of these (as whole words, in this order) reaches other people. */
const MESSAGING_SEND_PARTS = ['send', 'post', 'reply', 'forward', 'publish', 'create_message', 'add_message', 'create_draft', 'comment', 'invite', 'share'].map((p) => p.split('_'));

/** A word, or the same word without a plural s (tickets, comments, chats). */
const sameWord = (w: string, want: string): boolean => w === want || w === `${want}s`;

const isMessagingName = (name: string): boolean =>
  toolWords(name).some((w) => w.includes('mail') || [...MESSAGING_WORDS].some((m) => sameWord(w, m)));

/** True when this MCP call could send, post or share something to other people through a messaging server. */
export function isMessagingSend(server: string, tool: string): boolean {
  if (!isMessagingName(server) && !isMessagingName(tool)) return false;
  const ws = toolWords(tool);
  return MESSAGING_SEND_PARTS.some((part) => ws.some((_, i) => part.every((p, j) => i + j < ws.length && sameWord(ws[i + j], p))));
}

/** A tool on a browser server that runs a script in the page (browser_evaluate, javascript_tool, run_code, evaluate). */
export function isBrowserScriptTool(server: string, tool: string): boolean {
  if (!isBrowserServer(server)) return false;
  const ws = toolWords(tool);
  return ws.some((w) => ['evaluate', 'eval', 'javascript', 'js', 'script', 'scripts'].includes(w)) || (ws.includes('run') && ws.includes('code'));
}

function checkMcp(name: string, input: Input, ctx: ToolContext): PolicyVerdict {
  if (name.startsWith(DASHED_TOOL_PREFIX)) return checkDashedTool(name, input, ctx);
  const parts = splitMcp(name);
  if (!parts) return deny('Dashed does not allow that tool.');
  const { server, tool } = parts;
  if (!ctx.allowUnpickedMcp && !ctx.run.pick.mcpServers.includes(server)) return deny(`The ${server} MCP server was not given to this run.`);
  if (/playwright/i.test(server)) return checkPlaywright(tool, input, ctx);
  if (isBrowserServer(server)) {
    for (const u of browserUrls(input)) {
      const why = browserUrlReason(u, ctx);
      if (why) return deny(why);
    }
  }
  const args = inspectMcpArgs(input, ctx);
  if (args.deny) return deny(args.deny);
  const ws = toolWords(tool);
  if (ws.some((w) => MCP_DENY_VERBS.has(w))) return deny('Agents never send, post, publish, delete, execute, trigger, merge, push or pay through MCP tools.');
  const cmds = mcpCommands(server, tool, input);
  // A tool given a command to run is never a plain read, whatever its name.
  const readOnly = !cmds.texts.length && !ws.some((w) => MCP_WRITE_VERBS.has(w)) && ws.some((w) => MCP_READ_VERBS.has(w));
  // An agent whose shell is off gets no shell through MCP either, as an agent without web access gets no web.
  if (cmds.shell && !ctx.agent.allowShell && !readOnly) return deny(`This agent has no shell, so it may not run commands through ${server}.`);
  if (cmds.shell) {
    // A command run through an MCP tool may never do what a Bash command may never do.
    for (const text of cmds.texts) {
      if (hasHiddenUnicode(text)) return deny('This command contains hidden Unicode characters that can disguise what it does.');
      const info = analyseShell(text, ctx, 0, MCP_SHELL_IS_PS);
      if (info.deny) return deny(info.deny);
    }
  }
  if (isBrowserScriptTool(server, tool)) {
    return ask({
      risk: 'medium',
      title: `${ctx.agent.name} wants to run a script in the browser`,
      action: `${server}: ${tool} ${JSON.stringify(input)}`,
      reason: ctx.agent.allowWeb
        ? 'Scripts in the page can read or change what the page shows and sends.'
        : 'Scripts in the page can read or change what the page shows and sends, and could reach the web, which this agent may not use.',
      // The same rule as browser_evaluate: without web access you check each script.
      canAllowForRun: ctx.agent.allowWeb,
      canGrant: false,
    });
  }
  if (isMessagingSend(server, tool)) {
    // A draft, a comment or an added message reaches other people. You see each one; it is never allowed for the whole run.
    return ask({
      risk: 'high',
      title: `${ctx.agent.name} wants to use ${tool} on ${server}`,
      action: `${server}: ${tool} ${JSON.stringify(input)}`,
      reason: `This could send, post or share something to other people through ${server}, so you decide each time.`,
      canAllowForRun: false,
      canGrant: false,
    });
  }
  const converter = isConverterServer(server);
  if (readOnly && !converter && !args.outside && !args.hasUrl) return allow('Read-only MCP tool.');
  if (readOnly) {
    return ask({
      risk: 'low',
      title: `${ctx.agent.name} wants to use ${tool} on ${server} with ${args.outside ? 'a file outside its folders' : 'a web address or file'}`,
      action: `${server}: ${tool} ${JSON.stringify(input)}`,
      reason: args.outside ? 'This tool would read a file outside the folders this agent works in.' : 'This tool would fetch a web address or file, so it waits for you.',
      canAllowForRun: false,
      canGrant: false,
    });
  }
  return ask({
    risk: 'medium',
    title: `${ctx.agent.name} wants to use ${tool} on ${server}`,
    action: `${server}: ${tool} ${JSON.stringify(input)}`,
    reason: args.outside ? `This tool can change things in ${server}, and it names a file outside the folders this agent works in.` : `This tool can change things in ${server}.`,
    canAllowForRun: !converter && mcpRunKey(server, tool, input, ctx) !== null,
    canGrant: false,
  });
}

// ---------------------------------------------------------------- one tool call

function evaluate(toolName: string, input: Input, ctx: ToolContext): PolicyVerdict {
  if (READ_TOOLS.has(toolName)) return checkRead(toolName, input, ctx);
  if (WRITE_TOOLS.has(toolName)) return checkWrite(toolName, input, ctx);
  if (SHELL_TOOLS.has(toolName)) return checkShell(toolName, input, ctx);
  if (toolName === 'WebFetch' || toolName === 'WebSearch') return checkWeb(toolName, input, ctx);
  if (toolName.startsWith('mcp__')) return checkMcp(toolName, input, ctx);
  if (PLAIN_ALLOW.has(toolName)) return allow('Planning and lookup tools are always allowed.');
  if (SHELL_HELPERS.has(toolName)) return ctx.agent.allowShell ? allow("Manages the agent's own background commands.") : deny('This agent has no shell.');
  if (SUBAGENT_TOOLS.has(toolName)) return deny('Dashed agents do not start sub-agents. Do the work yourself.');
  if (toolName === 'AskUserQuestion') {
    return ctx.run.keepWorking === true
      ? deny('Ask the owner with mcp__dashed__session_report (status needs_owner, your question), then end your turn.')
      : deny('Nobody can answer questions during a Dashed run. Make a sensible choice and say what you assumed.');
  }
  return deny(`Dashed does not allow the ${toolName} tool.`);
}

// ---------------------------------------------------------------- remembering approvals

function keyFor(toolName: string, input: Input, ctx: ToolContext): string | null {
  if (WRITE_TOOLS.has(toolName)) {
    const target = writeTarget(toolName, input);
    if (!target || isNetworkPath(target)) return null;
    return `write|${path.dirname(resolveAgentPath(target, ctx))}`;
  }
  if (SHELL_TOOLS.has(toolName)) {
    const command = str(input.command);
    if (!command.trim()) return null;
    return shellKey(command, analyseShell(command, ctx, 0, toolName === 'PowerShell'));
  }
  if (READ_TOOLS.has(toolName)) {
    const raw = toolName === 'Read' ? str(input.file_path) : toolName === 'Glob' ? globBase(str(input.pattern), str(input.path) || cwdOf(ctx)) : str(input.path) || cwdOf(ctx);
    if (!raw || isNetworkPath(raw)) return null;
    const abs = resolveAgentPath(raw, ctx);
    // A search that waits because its folder holds credential files is never remembered.
    if (toolName === 'Grep' && searchReachesCredentials(abs, input) && safeIsDir(abs)) return null;
    // A single file outside the roots is remembered by its exact path, never by its folder.
    return `read|${abs}`;
  }
  if (toolName.startsWith(DASHED_TOOL_PREFIX)) return null;
  const parts = splitMcp(toolName);
  if (parts) {
    if (/playwright/i.test(parts.server) && parts.tool === 'browser_file_upload') return null;
    if (/playwright/i.test(parts.server) && (parts.tool === 'browser_drop' || routesOffComputer(parts.tool, input))) return null;
    if (isConverterServer(parts.server)) return null;
    if (isMessagingSend(parts.server, parts.tool)) return null; // never remembered, not even for this run
    // A browser script from an agent without web access is checked by you every time.
    if (!ctx.agent.allowWeb && (isBrowserScriptTool(parts.server, parts.tool) || (/playwright/i.test(parts.server) && parts.tool === 'browser_evaluate'))) return null;
    return mcpRunKey(parts.server, parts.tool, input, ctx);
  }
  return null;
}

function safeIsDir(abs: string): boolean {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return true; // unknown: treat as a folder, which is the cautious reading
  }
}

function keyCovers(allowed: string, key: string): boolean {
  const [ak, ...arest] = allowed.split('|');
  const [k, ...rest] = key.split('|');
  if (ak !== k) return false;
  if (k === 'write' || k === 'read') return sameOrInside(rest.join('|'), arest.join('|'));
  if (k === 'shell') return allowed === key;
  return allowed.toLowerCase() === key.toLowerCase();
}

/** A standing grant or an "allow for this run" that covers this exact call, or null. */
export function standingAllow(toolName: string, input: Input, ctx: ToolContext): string | null {
  const key = keyFor(toolName, input, ctx);
  if (!key) return null;
  if (ctx.runAllows.some((ra) => keyCovers(ra.key, key))) return 'You allowed this for the rest of the run.';
  for (const g of ctx.grants) {
    if (g.agentId !== ctx.agent.id) continue;
    if (WRITE_TOOLS.has(toolName) && (g.tool === 'Edit' || g.tool === 'Write')) {
      const abs = resolveAgentPath(writeTarget(toolName, input), ctx);
      if (sameOrInside(abs, g.folder)) return 'Allowed by your standing permission for this folder.';
    }
    if (SHELL_TOOLS.has(toolName) && g.tool === 'Bash' && g.commandPrefix) {
      // A grant names one exact command (older grants named two words, so they now match only that exact text).
      if (normalCommand(str(input.command)) === normalCommand(g.commandPrefix) && sameOrInside(ctx.run.folder, g.folder)) {
        return 'Allowed by your standing permission for this command.';
      }
    }
  }
  return null;
}

/**
 * The grant "Always allow here" creates for this call, or null when it cannot be granted.
 * Edit and Write: the run's project folder when the file is in it, else the file's folder.
 * Bash and PowerShell: the exact command (never a prefix), in the run's project folder.
 */
export function grantFor(toolName: string, input: Input, ctx: ToolContext): Omit<Grant, 'id' | 'createdAt'> | null {
  const key = keyFor(toolName, input, ctx);
  if (!key) return null;
  if (WRITE_TOOLS.has(toolName)) {
    const abs = resolveAgentPath(writeTarget(toolName, input), ctx);
    const folder = sameOrInside(abs, ctx.run.folder) ? canonical(ctx.run.folder) : path.dirname(abs);
    return { agentId: ctx.agent.id, tool: toolName === 'Write' ? 'Write' : 'Edit', folder };
  }
  if (SHELL_TOOLS.has(toolName)) {
    const prefix = str(input.command).trim().replace(/\s+/g, ' ');
    return prefix ? { agentId: ctx.agent.id, tool: 'Bash', folder: canonical(ctx.run.folder), commandPrefix: prefix } : null;
  }
  return null;
}

// ---------------------------------------------------------------- the policy

export const createPolicy: CreatePolicy = (): Policy => ({
  check(toolName: string, rawInput: Record<string, unknown>, ctx: ToolContext): PolicyVerdict {
    mcpArgsMemo = new WeakMap();
    try {
      const input = isRecord(rawInput) ? rawInput : {};
      const hard = globalDeny(toolName, input);
      if (hard) return deny(hard);
      const verdict = evaluate(toolName, input, ctx);
      if (verdict.decision !== 'ask') return verdict;
      const standing = standingAllow(toolName, input, ctx);
      return standing ? allow(standing) : verdict;
    } catch {
      return deny('Dashed could not check this action, so it was refused.');
    } finally {
      mcpArgsMemo = null;
    }
  },

  allowKey(toolName: string, rawInput: Record<string, unknown>, ctx: ToolContext): string | null {
    mcpArgsMemo = new WeakMap();
    try {
      return keyFor(toolName, isRecord(rawInput) ? rawInput : {}, ctx);
    } catch {
      return null;
    } finally {
      mcpArgsMemo = null;
    }
  },

  disallowedTools(agent: AgentDef): string[] {
    const out = [
      'Agent',
      'Task',
      'Read(**/.env)',
      'Read(**/.env.*)',
      'Read(**/*.env)',
      'Read(**/*.pem)',
      'Read(**/*.key)',
      'Read(**/*.pfx)',
      'Read(**/*.p12)',
      'Read(**/id_ed25519*)',
      'Read(**/.envrc)',
      'Read(**/.netrc)',
      'Read(**/_netrc)',
      'Read(**/.pypirc)',
      'Read(**/id_rsa*)',
      'Read(**/.credentials.json)',
      'Read(**/.claude.json)',
      'Read(**/.mcp.json)',
      'Read(**/.mcp.json.bak*)',
      'Read(**/credentials.json)',
      'Read(**/client_secret*.json)',
      'Read(**/token.json)',
      'Read(**/*.tfvars)',
      'Read(**/.npmrc)',
      'Read(**/.git-credentials)',
      'Read(**/Subscriptions.md)',
      'Read(**/.ssh/**)',
      'Bash(git push --force*)',
      'Bash(git push -f*)',
      'Bash(git push --mirror*)',
      'Bash(npm publish*)',
    ];
    if (!agent.allowShell) out.push('Bash', 'PowerShell');
    if (!agent.allowWeb) out.push('WebFetch', 'WebSearch');
    return out;
  },

  builtinTools(agent: AgentDef): string[] {
    const tools = ['Read', 'Grep', 'Glob', 'TodoWrite', 'Skill', 'Write'];
    if (agent.allowWeb) tools.push('WebSearch', 'WebFetch');
    if (agent.level === 'change') tools.push('Edit', 'NotebookEdit');
    if (agent.allowShell) tools.push('Bash', 'PowerShell', 'TaskStop');
    return tools.filter((t) => BUILTIN.has(t));
  },
});
