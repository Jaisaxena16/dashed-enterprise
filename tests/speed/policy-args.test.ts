// How long the MCP argument check takes on very long lists. What it decides is tested in tests/policy.test.ts (test 47).
// The files in tests/speed run one at a time, after the main suite (see "test" in package.json): beside the other test
// files, which use every core, the same work takes several times longer and says nothing about this code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { AgentDef, Run } from '../../shared/types.ts';
import type { ToolContext } from '../../server/contracts.ts';
import { isolateAppData } from '../helpers/paths.ts';

// A private data folder BEFORE any server module is imported (paths.ts reads the app data location on load).
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-speed-')));
fs.mkdirSync(isolateAppData(TMP), { recursive: true });
const { createPolicy } = await import('../../server/agents/policy.ts');
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

const now = new Date().toISOString();
const root = path.join(TMP, 'projects');
const folder = path.join(root, 'widgets');
fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
const pick: Run['pick'] = { skills: [], mcpServers: ['fs'], reasons: {}, method: 'core' };
const agent: AgentDef = {
  id: 'fixer', name: 'Fixer', role: 'Fixes bugs.', instructions: '', color: '#2B94BB', icon: 'wrench', model: 'default', level: 'change',
  allowWeb: false, allowShell: false, coreSkills: [], skillMode: 'auto', mcpServers: [], dashedTools: [], useWorktree: true, maxTurns: 30,
  autoStart: false, source: 'builtin', runtime: 'claude-agent-sdk', builtin: true, createdAt: now, updatedAt: now,
};
const run: Run = {
  id: 'run-test', agentId: 'fixer', title: 'Fix the widget', prompt: 'Fix the widget', origin: 'manual', status: 'working', folder,
  outputDir: path.join(TMP, 'out'), createdAt: now, pick, skillsUsed: [], stepCount: 0, files: [],
};
const c: ToolContext = { agent, run, roots: [root], readRoots: [], grants: [], runAllows: [] };

test('MCP arguments with 10,000 paths, files or routes are checked in under 100 ms', () => {
  const policy = createPolicy();
  const write = 'mcp__fs__update_rows';
  const paths = { paths: Array.from({ length: 10_000 }, (_, i) => `src/components/c${i}.tsx`) };
  const files = { files: Array.from({ length: 10_000 }, (_, i) => ({ path: `src/components/c${i}.tsx`, content: 'x' })) };
  const routes = { pages: Array.from({ length: 10_000 }, (_, i) => `/services/page-${i}`) };
  policy.check(write, { paths: ['src/warm.ts'] }, c); // module and disk caches warm, as in a running server
  const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  for (const [label, input] of [['paths', paths], ['files', files], ['routes', routes]] as const) {
    const checks: number[] = [];
    const keys: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      policy.check(write, input, c);
      const t1 = performance.now();
      policy.allowKey(write, input, c);
      checks.push(t1 - t0);
      keys.push(performance.now() - t1);
    }
    assert.ok(median(checks) < 100 && median(keys) < 100, `${label}: check ${checks.map((n) => n.toFixed(0))} ms, allowKey ${keys.map((n) => n.toFixed(0))} ms`);
  }
});
