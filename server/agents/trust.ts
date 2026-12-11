// Mirrors the person's own Claude Code trust for one folder (live probes, CLI 2.1.325, scripts/live-probes):
// with project settings loaded, a project apiKeyHelper runs its command and a project .mcp.json server starts at init
// with no trust prompt. Claude Code itself only does so after you accepted its trust dialog, so Dashed reads that answer
// from ~/.claude.json (projects[<path>].hasTrustDialogAccepted) and loads project settings only then.
// The rules are those of the bundled CLI 2.1.325 (its trust functions ML, bS, SS and N2o):
// - inside a git repo the walk goes from the folder up to the repo root and stops there; trust recorded above the repo
//   root does not count;
// - outside any repo it goes up to the filesystem root, and the nearest entry with trust accepted wins;
// - the home folder's trust is session-only in Claude Code, so a home folder entry never trusts anything.
// Only the Dashed server reads ~/.claude.json; agents are denied it by the policy.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const unreadableNote = (file: string): string => `Dashed could not read ${file}, so this folder's project settings and MCP servers were not loaded.`;

export const UNTRUSTED_NOTE =
  'This folder is not trusted in Claude Code, so its project settings, CLAUDE.md and MCP servers were not loaded. Open it in Claude Code once and accept the trust prompt to use them.';

export interface TrustDecision {
  trusted: boolean;
  /** Settings sources to give the agent run. */
  sources: ('user' | 'project' | 'local')[];
  /** .mcp.json server names to switch off through the flag settings (trusted folders only). */
  disabledMcpjsonServers: string[];
  /** A .mcp.json that could not be read or parsed: the run falls back to user settings only. */
  unreadable?: string;
}

type Json = Record<string, unknown>;
const isRec = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** One comparable form of a folder path: forward slashes, no trailing slash, lower case on Windows. */
export function trustKey(p: string, win32 = process.platform === 'win32'): string {
  let k = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
  if (!k) k = '/';
  return win32 ? k.toLowerCase() : k;
}

/** The nearest folder at or above `start` that holds a .git entry, or undefined. */
export function gitRootOf(start: string): string | undefined {
  let dir = path.resolve(start);
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

export interface FolderTrust {
  trusted: boolean;
  enabled: string[];
  disabled: string[];
  enableAll: boolean;
}

function projectEntries(claudeJson: unknown, win32: boolean): Map<string, Json> {
  const byKey = new Map<string, Json>();
  if (isRec(claudeJson) && isRec(claudeJson.projects)) for (const [k, v] of Object.entries(claudeJson.projects)) if (isRec(v)) byKey.set(trustKey(k, win32), v);
  return byKey;
}

/** The folder and its parents, nearest first: up to the git repo root when inside a repo, else up to the filesystem root. */
function chain(folder: string): string[] {
  const root = gitRootOf(folder);
  const stop = root ? path.resolve(root) : undefined;
  const out: string[] = [];
  let dir = path.resolve(folder);
  for (let i = 0; i < 60; i++) {
    out.push(dir);
    if (stop && dir === stop) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return out;
}

/**
 * See the rules at the top of this file. The nearest entry with trust accepted decides, and its MCP approval lists are
 * returned. `home` is injectable for tests.
 */
export function folderTrust(folder: string, claudeJson: unknown, win32 = process.platform === 'win32', home: string = os.homedir()): FolderTrust {
  const entries = projectEntries(claudeJson, win32);
  const homeKey = trustKey(home, win32);
  for (const dir of chain(folder)) {
    const key = trustKey(dir, win32);
    if (key === homeKey) continue; // home trust is session-only
    const entry = entries.get(key);
    if (entry && entry.hasTrustDialogAccepted === true) return { trusted: true, enabled: strList(entry.enabledMcpjsonServers), disabled: strList(entry.disabledMcpjsonServers), enableAll: entry.enableAllProjectMcpServers === true };
  }
  return { trusted: false, enabled: [], disabled: [], enableAll: false };
}

/** Reads a JSON file, tolerating a UTF-8 byte order mark (PowerShell 5.1 writes one). `missing` when the file is absent. */
export function readJsonFile(file: string): { state: 'missing' } | { state: 'bad' } | { state: 'ok'; value: unknown } {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'bad' };
  }
  try {
    return { state: 'ok', value: JSON.parse(text.replace(/^﻿/, '')) };
  } catch {
    return { state: 'bad' };
  }
}

/** Every .mcp.json from the working folder up to the filesystem root (Claude Code loads the ones in its ancestors too). */
export function mcpJsonFiles(cwd: string): string[] {
  const out: string[] = [];
  let dir = path.resolve(cwd);
  for (let i = 0; i < 40; i++) {
    const file = path.join(dir, '.mcp.json');
    if (fs.existsSync(file)) out.push(file);
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return out;
}

export function mcpJsonNames(cwd: string): string[] {
  return [...new Set(mcpJsonServers(cwd).servers.map((x) => x.name))];
}

/** Each .mcp.json server name with the folder whose file declares it, and the files that could not be read or parsed. */
export function mcpJsonServers(cwd: string): { servers: { name: string; dir: string }[]; unreadable: string[] } {
  const servers: { name: string; dir: string }[] = [];
  const unreadable: string[] = [];
  for (const file of mcpJsonFiles(cwd)) {
    const r = readJsonFile(file);
    if (r.state !== 'ok' || !isRec(r.value)) {
      unreadable.push(file);
      continue;
    }
    if (isRec(r.value.mcpServers)) for (const name of Object.keys(r.value.mcpServers)) servers.push({ name, dir: path.dirname(file) });
  }
  return { servers, unreadable };
}

export interface SettingsApprovals {
  enabled: string[];
  disabled: string[];
  enableAll: boolean;
}

/**
 * The .mcp.json approvals Claude Code also reads from settings files: your user settings.json, and the project
 * .claude/settings.json and settings.local.json. The project files are read from each of `dirs` (the folder the run started
 * on as well as the working folder: a private worktree has no untracked settings.local.json). A file that cannot be read adds nothing.
 */
export function settingsApprovals(dirs: string[], claudeDir?: string): SettingsApprovals {
  const files = [claudeDir ? path.join(claudeDir, 'settings.json') : ''];
  for (const d of dirs) files.push(path.join(d, '.claude', 'settings.json'), path.join(d, '.claude', 'settings.local.json'));
  const out: SettingsApprovals = { enabled: [], disabled: [], enableAll: false };
  for (const f of new Set(files.filter(Boolean))) {
    const r = readJsonFile(f);
    if (r.state !== 'ok' || !isRec(r.value)) continue;
    out.enabled.push(...strList(r.value.enabledMcpjsonServers));
    out.disabled.push(...strList(r.value.disabledMcpjsonServers));
    if (r.value.enableAllProjectMcpServers === true) out.enableAll = true;
  }
  return out;
}

/**
 * What an agent run may load. `folder` is the folder the run was started on (not a private worktree); `cwd` is where Claude
 * Code actually works. Not trusted: user settings only. Trusted: all three sources, and with `useAll` every .mcp.json server
 * you have not approved in Claude Code is switched off, so no project server starts without your own approval. Approvals are
 * the union of the ~/.claude.json entry and the settings files, and a disable always wins. A .mcp.json that cannot be read
 * fails closed: user settings only, with `unreadable` naming the file.
 */
export function decideTrust(opts: { folder: string; cwd: string; claudeJson: unknown; useAll: boolean; claudeDir?: string; win32?: boolean; home?: string }): TrustDecision {
  const win32 = opts.win32 ?? process.platform === 'win32';
  const t = folderTrust(opts.folder, opts.claudeJson, win32, opts.home);
  if (!t.trusted) return { trusted: false, sources: ['user'], disabledMcpjsonServers: [] };
  const fromSettings = settingsApprovals([...new Set([opts.cwd, opts.folder])], opts.claudeDir);
  const disabled = new Set<string>([...t.disabled, ...fromSettings.disabled]);
  if (opts.useAll) {
    const found = mcpJsonServers(opts.cwd);
    if (found.unreadable.length) return { trusted: false, sources: ['user'], disabledMcpjsonServers: [], unreadable: found.unreadable[0] };
    const entries = projectEntries(opts.claudeJson, win32);
    for (const { name, dir } of found.servers) {
      // Approvals come from the entry for the folder whose .mcp.json this is, else from the nearest trusted ancestor's.
      const own = entries.get(trustKey(dir, win32));
      const enabled = [...(own ? strList(own.enabledMcpjsonServers) : t.enabled), ...fromSettings.enabled];
      for (const d of own ? strList(own.disabledMcpjsonServers) : []) disabled.add(d);
      const all = fromSettings.enableAll || (own ? own.enableAllProjectMcpServers === true : t.enableAll);
      if (!all && !enabled.includes(name)) disabled.add(name);
    }
  }
  return { trusted: true, sources: ['user', 'project', 'local'], disabledMcpjsonServers: [...disabled] };
}
