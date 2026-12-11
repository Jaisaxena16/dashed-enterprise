// What each run loaded against what is installed (shared/routing.ts): the numbers behind the run drawer's
// "Loaded for this run" strip, the Runs table's Loaded column and the Agents page's Skill routing card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installedLabel, loadLabel, routingWeek, runLoad } from '../shared/routing.ts';
import type { RoutePick } from '../shared/types.ts';

const INST = { skills: 957, mcpServers: 125 };
const pick = (skills: string[], mcpServers: string[] = []): RoutePick => ({ skills, mcpServers, reasons: {}, method: 'scored' });

test('a run counts the skills and MCP servers it was handed, against everything installed', () => {
  const l = runLoad({ pick: pick(['deep-research', 'human-writing', 'deep-research'], ['markitdown']) }, INST, 'auto');
  assert.equal(l.skills, 2, 'duplicate ids count once');
  assert.equal(l.servers, 1);
  assert.equal(l.loaded, 3);
  assert.equal(l.installed, 1082);
  assert.ok(Math.abs(l.share - 3 / 1082) < 1e-9);
  assert.equal(loadLabel(l), '2 skills and 1 MCP server');
  assert.equal(installedLabel(INST, 'en-US'), 'of 1,082 on this computer');
});

test('an agent in All skills mode is counted as loading every skill, never flattered', () => {
  const l = runLoad({ pick: pick(['a'], ['b', 'c']) }, INST, 'all');
  assert.equal(l.allSkills, true);
  assert.equal(l.skills, 957);
  assert.equal(l.loaded, 959);
  assert.equal(loadLabel(l), 'Every skill and 2 MCP servers');
});

test('labels handle none, one and a missing pick', () => {
  assert.equal(loadLabel(runLoad({ pick: pick([]) }, INST)), 'No skills or MCP servers');
  assert.equal(loadLabel(runLoad({ pick: pick(['one']) }, INST)), '1 skill');
  assert.equal(loadLabel(runLoad({ pick: undefined as unknown as RoutePick }, INST)), 'No skills or MCP servers');
  assert.equal(installedLabel({ skills: 0, mcpServers: 0 }), '');
});

test('the week summary averages recent runs, skips old ones and runs without a pick, and ranks picked skills', () => {
  const now = Date.parse('2026-12-04T00:00:00Z');
  const day = 86_400_000;
  const at = (d: number) => new Date(now - d * day).toISOString();
  const runs = [
    { agentId: 'm', createdAt: at(1), pick: pick(['seo', 'writing'], ['markitdown']) },
    { agentId: 'm', createdAt: at(2), startedAt: at(2), pick: pick(['seo'], []) },
    { agentId: 'r', createdAt: at(3), pick: pick(['research', 'seo', 'writing'], ['tavily']) },
    { agentId: 'r', createdAt: at(10), pick: pick(['old1', 'old2', 'old3', 'old4'], ['x']) }, // outside 7 days
    { agentId: 'r', createdAt: at(1), pick: undefined as unknown as RoutePick }, // no pick recorded
  ];
  const w = routingWeek(runs, INST, () => 'auto', now);
  assert.equal(w.runs, 3);
  assert.equal(w.avgLoaded, (3 + 1 + 4) / 3);
  assert.equal(w.avgSkills, 2);
  assert.equal(w.avgServers, 2 / 3);
  assert.equal(w.installed, 1082);
  assert.deepEqual(w.top.map((t) => [t.id, t.runs]), [['seo', 3], ['writing', 2], ['research', 1]]);
});

test('an empty week is all zeros, not NaN', () => {
  const w = routingWeek([], INST, () => undefined, Date.now());
  assert.deepEqual([w.runs, w.avgLoaded, w.avgShare, w.top.length], [0, 0, 0, 0]);
});
