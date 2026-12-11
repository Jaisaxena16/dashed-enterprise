// The trust decision: which folders an agent run may load project settings from (mirrors the person's own Claude Code).
// Run: npx tsx --test tests/trust.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { decideTrust, folderTrust, gitRootOf, mcpJsonNames, settingsApprovals, trustKey, unreadableNote } from '../server/agents/trust.ts';

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-trust-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

function dir(...parts: string[]): string {
  const d = path.join(TMP, ...parts);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const json = (file: string, v: unknown) => fs.writeFileSync(file, JSON.stringify(v));

test('trustKey: slashes, trailing slash and (on Windows) case do not matter', () => {
  if (process.platform === 'win32') {
    assert.equal(trustKey('C:\\Work\\App\\', true), 'c:/work/app');
    assert.equal(trustKey('C:/work/app', true), 'c:/work/app');
  } else {
    assert.equal(trustKey('/Work/App/', true), '/work/app');
  }
  assert.notEqual(trustKey('/Work/App', false), trustKey('/work/app', false));
});

test('folderTrust: the folder itself, or its git root; only hasTrustDialogAccepted true counts', () => {
  const repo = dir('repo');
  fs.mkdirSync(path.join(repo, '.git'));
  const sub = dir('repo', 'packages', 'ui');
  assert.equal(gitRootOf(sub), repo);
  const win = process.platform === 'win32';
  const accept = { [repo.replace(/\\/g, '/')]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['a'], disabledMcpjsonServers: ['b'] } };
  const t = folderTrust(sub, { projects: accept }, win);
  assert.deepEqual(t, { trusted: true, enabled: ['a'], disabled: ['b'], enableAll: false });
  assert.equal(folderTrust(repo, { projects: accept }, win).trusted, true);
  assert.equal(folderTrust(sub, { projects: { [repo]: { hasTrustDialogAccepted: false } } }, win).trusted, false);
  assert.equal(folderTrust(sub, { projects: { [repo]: {} } }, win).trusted, false);
  assert.equal(folderTrust(sub, { projects: { [dir('elsewhere')]: { hasTrustDialogAccepted: true } } }, win).trusted, false);
  assert.equal(folderTrust(sub, undefined, win).trusted, false);
  assert.equal(folderTrust(sub, { projects: 'nope' }, win).trusted, false);
});

test('folderTrust: Windows paths match without case and with either slash', () => {
  const plain = dir('Case', 'Folder');
  const asKey = plain.replace(/\\/g, '/').toUpperCase();
  assert.equal(folderTrust(plain, { projects: { [asKey]: { hasTrustDialogAccepted: true } } }, true).trusted, true);
  assert.equal(folderTrust(plain, { projects: { [asKey]: { hasTrustDialogAccepted: true } } }, false).trusted, false, 'case matters elsewhere');
});

test('decideTrust: not trusted gives user settings only and nothing to switch off', () => {
  const f = dir('cold');
  const d = decideTrust({ folder: f, cwd: f, claudeJson: { projects: {} }, useAll: true });
  assert.deepEqual(d, { trusted: false, sources: ['user'], disabledMcpjsonServers: [] });
});

test('decideTrust: trusted loads all three sources and switches off .mcp.json servers you have not approved', () => {
  const f = dir('warm');
  json(path.join(f, '.mcp.json'), { mcpServers: { approved: {}, stranger: {}, blocked: {} } });
  const claudeJson = { projects: { [f]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['approved', 'blocked'], disabledMcpjsonServers: ['blocked'] } } };
  const d = decideTrust({ folder: f, cwd: f, claudeJson, useAll: true, win32: process.platform === 'win32' });
  assert.deepEqual(d.sources, ['user', 'project', 'local']);
  assert.deepEqual([...d.disabledMcpjsonServers].sort(), ['blocked', 'stranger']);
  const off = decideTrust({ folder: f, cwd: f, claudeJson, useAll: false, win32: process.platform === 'win32' });
  assert.deepEqual(off.disabledMcpjsonServers, ['blocked'], 'with Use all off nothing is loaded from .mcp.json; only your own disabled list is passed');
});

test('decideTrust: enableAllProjectMcpServers in your settings approves them all; ancestors .mcp.json files count', () => {
  const root = dir('mono');
  json(path.join(root, '.mcp.json'), { mcpServers: { top: {} } });
  const f = dir('mono', 'app');
  json(path.join(f, '.mcp.json'), { mcpServers: { inner: {} } });
  assert.deepEqual(mcpJsonNames(f).sort(), ['inner', 'top']);
  const claudeJson = { projects: { [f]: { hasTrustDialogAccepted: true } } };
  const win = process.platform === 'win32';
  assert.deepEqual([...decideTrust({ folder: f, cwd: f, claudeJson, useAll: true, win32: win }).disabledMcpjsonServers].sort(), ['inner', 'top']);
  fs.mkdirSync(path.join(f, '.claude'));
  json(path.join(f, '.claude', 'settings.local.json'), { enableAllProjectMcpServers: true });
  assert.deepEqual(decideTrust({ folder: f, cwd: f, claudeJson, useAll: true, win32: win }).disabledMcpjsonServers, []);
});

test('decideTrust: trust comes from the run folder, .mcp.json from where Claude Code works (a private worktree)', () => {
  const folder = dir('origin');
  const wt = dir('worktrees', 'run-1');
  json(path.join(wt, '.mcp.json'), { mcpServers: { tracked: {} } });
  const claudeJson = { projects: { [folder]: { hasTrustDialogAccepted: true } } };
  const d = decideTrust({ folder, cwd: wt, claudeJson, useAll: true, win32: process.platform === 'win32' });
  assert.equal(d.trusted, true);
  assert.deepEqual(d.disabledMcpjsonServers, ['tracked']);
});

test('folderTrust: a non-repo folder is trusted by a parent; the nearest trusted entry decides', () => {
  const win = process.platform === 'win32';
  const parent = dir('parent');
  const child = dir('parent', 'a', 'b');
  assert.equal(gitRootOf(child), undefined);
  assert.equal(folderTrust(child, { projects: { [parent]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['p'] } } }, win).trusted, true);
  const near = folderTrust(child, { projects: { [parent]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['p'] }, [path.join(parent, 'a')]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['n'] } } }, win);
  assert.deepEqual(near.enabled, ['n']);
  const skipsUntrusted = folderTrust(child, { projects: { [parent]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['p'] }, [path.join(parent, 'a')]: { hasTrustDialogAccepted: false } } }, win);
  assert.deepEqual(skipsUntrusted.enabled, ['p'], 'an entry without trust is skipped');
});

test('folderTrust: a repo subfolder is trusted by the repo root entry; trust above the repo root does not count', () => {
  const win = process.platform === 'win32';
  const outer = dir('outer');
  const repo = dir('outer', 'repo');
  fs.mkdirSync(path.join(repo, '.git'));
  const sub = dir('outer', 'repo', 'src', 'deep');
  assert.equal(folderTrust(sub, { projects: { [repo]: { hasTrustDialogAccepted: true } } }, win).trusted, true);
  assert.equal(folderTrust(sub, { projects: { [outer]: { hasTrustDialogAccepted: true } } }, win).trusted, false, 'the parent of the repo is outside the walk');
  assert.equal(folderTrust(repo, { projects: { [outer]: { hasTrustDialogAccepted: true } } }, win).trusted, false);
  assert.equal(folderTrust(sub, { projects: { [outer]: { hasTrustDialogAccepted: true }, [repo]: { hasTrustDialogAccepted: true } } }, win).trusted, true);
});

test('folderTrust: a home folder entry never trusts anything, the home folder itself or anything under it', () => {
  const win = process.platform === 'win32';
  const home = dir('home-user');
  const below = dir('home-user', 'projects', 'app');
  const cj = { projects: { [home]: { hasTrustDialogAccepted: true } } };
  assert.equal(folderTrust(home, cj, win, home).trusted, false);
  assert.equal(folderTrust(below, cj, win, home).trusted, false);
  assert.equal(folderTrust(below, { projects: { [home]: { hasTrustDialogAccepted: true }, [path.join(home, 'projects')]: { hasTrustDialogAccepted: true } } }, win, home).trusted, true, 'a real project entry under home still counts');
  const repo = dir('home-user', 'repo');
  fs.mkdirSync(path.join(repo, '.git'));
  assert.equal(folderTrust(repo, cj, win, home).trusted, false);
});

test('folderTrust: an untrusted folder under an untrusted parent, and a sibling of a trusted folder, stay untrusted', () => {
  const win = process.platform === 'win32';
  const parent = dir('cold-parent');
  const child = dir('cold-parent', 'kid');
  assert.equal(folderTrust(child, { projects: { [parent]: { hasTrustDialogAccepted: false }, [child]: {} } }, win).trusted, false);
  const trustedOne = dir('sibs', 'trusted');
  const sibling = dir('sibs', 'other');
  const cj = { projects: { [trustedOne]: { hasTrustDialogAccepted: true } } };
  assert.equal(folderTrust(trustedOne, cj, win).trusted, true);
  assert.equal(folderTrust(sibling, cj, win).trusted, false);
  assert.equal(folderTrust(path.join(trustedOne, 'deeper'), cj, win).trusted, true);
});

test('decideTrust: .mcp.json approvals come from the own folder entry, else from the nearest trusted ancestor', () => {
  const win = process.platform === 'win32';
  const top = dir('tree');
  const mid = dir('tree', 'mid');
  const leaf = dir('tree', 'mid', 'leaf');
  json(path.join(top, '.mcp.json'), { mcpServers: { fromTop: {}, shared: {} } });
  json(path.join(mid, '.mcp.json'), { mcpServers: { fromMid: {} } });
  const cj = { projects: { [top]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['shared'] }, [mid]: { enabledMcpjsonServers: ['fromMid'] } } };
  const d = decideTrust({ folder: leaf, cwd: leaf, claudeJson: cj, useAll: true, win32: win });
  assert.equal(d.trusted, true);
  // mid has its own entry (approves fromMid); top's file uses top's entry (approves shared, not fromTop).
  assert.deepEqual(d.disabledMcpjsonServers, ['fromTop']);
  const noOwn = decideTrust({ folder: leaf, cwd: leaf, claudeJson: { projects: { [top]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['shared'] } } }, useAll: true, win32: win });
  assert.deepEqual([...noOwn.disabledMcpjsonServers].sort(), ['fromMid', 'fromTop']);
});

const WIN = process.platform === 'win32';

test('decideTrust: a .mcp.json with a byte order mark still parses', () => {
  const f = dir('bom');
  fs.writeFileSync(path.join(f, '.mcp.json'), '﻿' + JSON.stringify({ mcpServers: { fromBom: {} } }));
  const d = decideTrust({ folder: f, cwd: f, claudeJson: { projects: { [f]: { hasTrustDialogAccepted: true } } }, useAll: true, win32: WIN });
  assert.equal(d.trusted, true);
  assert.deepEqual(d.disabledMcpjsonServers, ['fromBom']);
});

test('decideTrust: a broken .mcp.json fails closed to user settings only and names the file', () => {
  const f = dir('broken');
  fs.writeFileSync(path.join(f, '.mcp.json'), '{ "mcpServers": ');
  const d = decideTrust({ folder: f, cwd: f, claudeJson: { projects: { [f]: { hasTrustDialogAccepted: true } } }, useAll: true, win32: WIN });
  assert.equal(d.trusted, false);
  assert.deepEqual(d.sources, ['user']);
  assert.equal(d.unreadable, path.join(f, '.mcp.json'));
  assert.match(unreadableNote(d.unreadable!), /could not read .*\.mcp\.json, so this folder's project settings and MCP servers were not loaded\.$/);
});

test('settingsApprovals: enabled and disabled lists and enable-all come from user, project and local settings, from both folders', () => {
  const claudeDir = dir('uc');
  json(path.join(claudeDir, 'settings.json'), { enabledMcpjsonServers: ['u'] });
  const origin = dir('so');
  const wt = dir('swt');
  fs.mkdirSync(path.join(origin, '.claude'));
  fs.mkdirSync(path.join(wt, '.claude'));
  json(path.join(origin, '.claude', 'settings.local.json'), { enabledMcpjsonServers: ['local-only'], disabledMcpjsonServers: ['off'] });
  json(path.join(wt, '.claude', 'settings.json'), { enableAllProjectMcpServers: true });
  const a = settingsApprovals([wt, origin], claudeDir);
  assert.deepEqual([...a.enabled].sort(), ['local-only', 'u']);
  assert.deepEqual(a.disabled, ['off']);
  assert.equal(a.enableAll, true);
});

test('decideTrust: settings-file approvals union with the claude.json entry, and a disable always wins', () => {
  const claudeDir = dir('uc2');
  json(path.join(claudeDir, 'settings.json'), { enabledMcpjsonServers: ['fromUser', 'both'] });
  const folder = dir('apr');
  const wt = dir('apr-wt');
  json(path.join(wt, '.mcp.json'), { mcpServers: { fromUser: {}, fromJson: {}, fromLocal: {}, both: {}, nobody: {} } });
  fs.mkdirSync(path.join(folder, '.claude'));
  json(path.join(folder, '.claude', 'settings.local.json'), { enabledMcpjsonServers: ['fromLocal'], disabledMcpjsonServers: ['both'] });
  const claudeJson = { projects: { [folder]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['fromJson'] } } };
  const d = decideTrust({ folder, cwd: wt, claudeJson, useAll: true, claudeDir, win32: WIN });
  assert.deepEqual([...d.disabledMcpjsonServers].sort(), ['both', 'nobody'], 'a local settings file in the run folder counts even though the worktree has none');
});

test('decideTrust: enableAllProjectMcpServers in your user settings approves everything, in the run folder too', () => {
  const claudeDir = dir('uc3');
  json(path.join(claudeDir, 'settings.json'), { enableAllProjectMcpServers: true });
  const f = dir('all');
  json(path.join(f, '.mcp.json'), { mcpServers: { a: {}, b: {} } });
  const d = decideTrust({ folder: f, cwd: f, claudeJson: { projects: { [f]: { hasTrustDialogAccepted: true } } }, useAll: true, claudeDir, win32: WIN });
  assert.deepEqual(d.disabledMcpjsonServers, []);
});

test('claudeConfigPaths: CLAUDE_CONFIG_DIR moves both the Claude folder and the config file; without it, the home folder', async () => {
  const { claudeConfigPaths } = await import('../server/paths.ts');
  const own = dir('cfg');
  assert.deepEqual(claudeConfigPaths({ CLAUDE_CONFIG_DIR: own }, '/h'), { dir: own, json: path.join(own, '.claude.json') });
  assert.deepEqual(claudeConfigPaths({}, '/h'), { dir: path.join('/h', '.claude'), json: path.join('/h', '.claude.json') });
  assert.deepEqual(claudeConfigPaths({ CLAUDE_CONFIG_DIR: '  ' }, '/h'), { dir: path.join('/h', '.claude'), json: path.join('/h', '.claude.json') });
});
