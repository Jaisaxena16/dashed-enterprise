// House rules: the optional Markdown file every agent follows. Validation, the 8 KB cap, the cache reset on save,
// and where the text lands in the system prompt.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { AgentDef, Run } from '../shared/types.ts';
import { DEFAULT_SETTINGS, migrateSettings } from '../shared/types.ts';
import { fx } from './helpers/paths.ts';
import {
  HOUSE_RULES_MAX_BYTES,
  agentSystemAppend,
  checkHouseRulesFile,
  loadHouseRules,
  resetRulesCache,
  setHouseRulesFile,
} from '../server/agents/rules.ts';

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-house-')));
after(() => {
  setHouseRulesFile('');
  fs.rmSync(TMP, { recursive: true, force: true });
});
beforeEach(() => setHouseRulesFile(''));

const now = () => new Date().toISOString();
const agent: AgentDef = {
  id: 'helper',
  name: 'Helper',
  role: 'Helps.',
  instructions: 'Do the work.',
  color: '#2B94BB',
  icon: 'wrench',
  model: 'default',
  level: 'read',
  allowWeb: false,
  allowShell: false,
  coreSkills: [],
  skillMode: 'auto',
  mcpServers: [],
  dashedTools: [],
  useWorktree: false,
  maxTurns: 10,
  autoStart: false,
  source: 'builtin',
  runtime: 'claude-agent-sdk',
  builtin: true,
  createdAt: now(),
  updatedAt: now(),
};
const run: Run = {
  id: 'run-1',
  agentId: 'helper',
  title: 'Help',
  prompt: 'Help',
  origin: 'manual',
  status: 'starting',
  folder: TMP,
  outputDir: path.join(TMP, 'out'),
  createdAt: now(),
  pick: { skills: [], mcpServers: [], reasons: {}, method: 'scored' },
  skillsUsed: [],
  stepCount: 0,
  files: [],
};
const append = () => agentSystemAppend(agent, run, run.pick);

function write(name: string, text: string): string {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, text);
  return file;
}

test('the setting is empty by default and survives migration', () => {
  assert.equal(DEFAULT_SETTINGS.houseRulesFile, '');
  assert.equal(migrateSettings({}).houseRulesFile, '');
  assert.equal(migrateSettings({ houseRulesFile: fx('x', 'rules.md') }).houseRulesFile, fx('x', 'rules.md'));
});

test('validation: empty, or an absolute path to an existing .md file', () => {
  const good = write('rules.md', '# Rules\nBe kind.');
  assert.deepEqual(checkHouseRulesFile(''), { ok: true, value: '' });
  assert.deepEqual(checkHouseRulesFile('   '), { ok: true, value: '' });
  assert.deepEqual(checkHouseRulesFile(undefined), { ok: true, value: '' });
  assert.deepEqual(checkHouseRulesFile(` ${good} `), { ok: true, value: good });
  const relative = checkHouseRulesFile('rules.md');
  assert.equal(relative.ok, false);
  assert.match(relative.ok ? '' : relative.error, /full path/);
  const wrongType = checkHouseRulesFile(write('rules.txt', 'x'));
  assert.equal(wrongType.ok, false);
  assert.match(wrongType.ok ? '' : wrongType.error, /\.md/);
  const missing = checkHouseRulesFile(path.join(TMP, 'nope.md'));
  assert.equal(missing.ok, false);
  assert.match(missing.ok ? '' : missing.error, /no file/);
  fs.mkdirSync(path.join(TMP, 'folder.md'));
  const folder = checkHouseRulesFile(path.join(TMP, 'folder.md'));
  assert.equal(folder.ok, false);
  assert.match(folder.ok ? '' : folder.error, /folder/);
  assert.equal(checkHouseRulesFile(42).ok, false);
});

test('with no file set there is no House rules section', () => {
  assert.equal(loadHouseRules(), '');
  assert.doesNotMatch(append(), /House rules/);
});

test('the file text goes into the prompt before the Dashed rules, with a note that it never loosens them', () => {
  setHouseRulesFile(write('tone.md', 'Always write in plain English.'));
  const text = append();
  assert.match(text, /## House rules \(written by the person you work for\)/);
  assert.match(text, /Always write in plain English\./);
  assert.match(text, /never loosen the Dashed rules/);
  assert.ok(text.indexOf('Always write in plain English.') < text.indexOf('Never push to git'), 'house rules come before the Dashed rules');
});

test('only the first 8 KB is read, and the cut is stated', () => {
  const big = `${'a'.repeat(HOUSE_RULES_MAX_BYTES)}ZZZ-TAIL`;
  setHouseRulesFile(write('big.md', big));
  const rules = loadHouseRules();
  assert.ok(rules.startsWith('a'.repeat(100)));
  assert.doesNotMatch(rules, /ZZZ-TAIL/);
  assert.match(rules, /left out because it is longer than 8 KB/);
});

test('the file is read once and cached until the cache is reset (what saving Settings does)', () => {
  const file = write('live.md', 'First version.');
  setHouseRulesFile(file);
  assert.match(loadHouseRules(), /First version\./);
  fs.writeFileSync(file, 'Second version.');
  assert.match(loadHouseRules(), /First version\./, 'cached');
  resetRulesCache();
  assert.match(loadHouseRules(), /Second version\./, 'fresh after a reset');
  setHouseRulesFile('');
  assert.equal(loadHouseRules(), '', 'clearing the setting clears the rules');
});

test('an unreadable file leaves the Dashed rules in place without throwing', () => {
  setHouseRulesFile(path.join(TMP, 'deleted-since.md'));
  assert.equal(loadHouseRules(), '');
  assert.match(append(), /Never push to git/);
});

test('network (UNC) paths are rejected', () => {
  for (const p of ['\\\\host\\share\\rules.md','//host/share/rules.md']) {
    const r = checkHouseRulesFile(p);
    assert.equal(r.ok, false, p);
    assert.match(r.ok ? '' : r.error, /network path/);
  }
});

test('a missing file logs a warning and is not cached, so the next read retries', () => {
  const warnings: string[] = [];
  const file = path.join(TMP, 'appears-later.md');
  setHouseRulesFile(file, { warn: (m) => warnings.push(m) });
  assert.equal(loadHouseRules(), '');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /could not be read/);
  fs.writeFileSync(file, 'Now it exists.');
  assert.match(loadHouseRules(), /Now it exists\./, 'no stale empty result');
  assert.equal(warnings.length, 1, 'no warning once it reads');
});

test('the 8 KB cut never splits a multi-byte character', () => {
  const text = 'a'.repeat(HOUSE_RULES_MAX_BYTES - 1) + '\u00e9\u00e9\u00e9';
  setHouseRulesFile(write('multibyte.md', text));
  const rules = loadHouseRules();
  assert.doesNotMatch(rules, /\ufffd/);
  assert.match(rules, /left out because it is longer than 8 KB/);
  assert.ok(rules.startsWith('a'.repeat(HOUSE_RULES_MAX_BYTES - 1)));
});
