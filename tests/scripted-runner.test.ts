// Under npm test (DASHED_TEST_ISOLATION=1, set only by tests/helpers/isolation.mjs) Dashed behaves as with
// DASHED_FAKE_RUNNER=1 wherever it would start the real Claude Code: the runner's query, the usage poller and the skill
// probe. A test that forgets DASHED_FAKE_RUNNER can never launch a signed-in claude.exe. Production never sets the variable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scriptedRunner } from '../server/test-mode.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const source = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('scriptedRunner: on with DASHED_FAKE_RUNNER=1 or DASHED_TEST_ISOLATION=1, off otherwise', () => {
  assert.equal(scriptedRunner({}), false);
  assert.equal(scriptedRunner({ DASHED_FAKE_RUNNER: '0', DASHED_TEST_ISOLATION: '' }), false);
  assert.equal(scriptedRunner({ DASHED_FAKE_RUNNER: '1' }), true);
  assert.equal(scriptedRunner({ DASHED_TEST_ISOLATION: '1' }), true);
  assert.equal(scriptedRunner(), true, 'this test process runs under the isolation preload');
});

test('the three places that would start the real Claude Code ask scriptedRunner()', () => {
  const runner = source('server/agents/runner.ts');
  assert.match(runner, /const SCRIPTED = scriptedRunner\(\);/);
  assert.match(runner, /const queryFn: QueryFn = deps\.query \?\? \(SCRIPTED \? fakeQuery : /);
  assert.doesNotMatch(runner, /process\.env\.DASHED_FAKE_RUNNER/, 'the runner reads the flag only through scriptedRunner()');
  const index = source('server/index.ts');
  assert.match(index, /if \(!scriptedRunner\(\)\) usage\.start\(\);/);
  assert.doesNotMatch(index, /DASHED_FAKE_RUNNER !== '1'\) usage\.start/);
  const catalogue = source('server/skills/catalogue.ts');
  assert.match(catalogue, /if \(scriptedRunner\(\) \|\| envGet\(this\.env, 'DASHED_FAKE_RUNNER'\) === '1' \|\| envGet\(this\.env, 'DASHED_NO_SKILL_PROBE'\) === '1'\) return null;/);
});
