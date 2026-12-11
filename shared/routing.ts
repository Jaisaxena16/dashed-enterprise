// What each run loaded, next to what is installed on this computer. The Skill Router hands every run only the skills and
// MCP servers its job needs (server/agents/runner.ts passes `skills: run.pick.skills` and only `run.pick.mcpServers`);
// these pure helpers turn that into the numbers the run drawer, the Runs table and the Agents page show.
// An agent in "All skills" mode really is offered every skill, so it is counted that way, never flattered.
import type { Run, SkillMode } from './types.ts';

export interface Installed {
  skills: number;
  mcpServers: number;
}

export interface RunLoad {
  skills: number; // skills handed to the run
  servers: number; // MCP servers handed to the run
  loaded: number; // skills + servers
  installed: number; // every skill and MCP server on this computer
  allSkills: boolean; // the agent is in "All skills" mode
  share: number; // loaded / installed, 0 to 1
}

/** What one run was given, against what is installed. */
export function runLoad(run: Pick<Run, 'pick'>, installed: Installed, skillMode?: SkillMode): RunLoad {
  const allSkills = skillMode === 'all';
  const pickedSkills = new Set(run.pick?.skills ?? []).size;
  const servers = new Set(run.pick?.mcpServers ?? []).size;
  const skills = allSkills ? Math.max(installed.skills, pickedSkills) : pickedSkills;
  const total = Math.max(0, installed.skills) + Math.max(0, installed.mcpServers);
  const loaded = skills + servers;
  return { skills, servers, loaded, installed: total, allSkills, share: total ? Math.min(1, loaded / total) : 0 };
}

const plural = (n: number, one: string, many: string, locale?: string) => `${n.toLocaleString(locale)} ${n === 1 ? one : many}`;

/** "4 skills and 1 MCP server", "Every skill and 2 MCP servers", "No skills or MCP servers". */
export function loadLabel(l: RunLoad, locale?: string): string {
  const s = l.allSkills ? 'Every skill' : l.skills ? plural(l.skills, 'skill', 'skills', locale) : '';
  const m = l.servers ? plural(l.servers, 'MCP server', 'MCP servers', locale) : '';
  if (!s && !m) return 'No skills or MCP servers';
  return [s, m].filter(Boolean).join(' and ');
}

/** "of 1,082 on this computer" (957 skills and 125 MCP servers). Empty when the catalogue has not been read yet. */
export function installedLabel(installed: Installed, locale?: string): string {
  const total = installed.skills + installed.mcpServers;
  return total ? `of ${total.toLocaleString(locale)} on this computer` : '';
}

export interface RoutingWeek {
  runs: number; // runs in the window that have a pick
  avgLoaded: number; // mean skills + servers handed to a run
  avgSkills: number;
  avgServers: number;
  installed: number;
  avgShare: number; // avgLoaded / installed
  top: { id: string; runs: number }[]; // most-picked skills, most first
}

/**
 * The Agents page summary: across runs started in the last `days` days, how much the Skill Router handed each run on
 * average and which skills it picked most. Runs without a pick (very old records) are left out, not counted as zero.
 */
export function routingWeek(
  runs: Pick<Run, 'pick' | 'agentId' | 'createdAt' | 'startedAt'>[],
  installed: Installed,
  modeOf: (agentId: string) => SkillMode | undefined,
  now: number,
  days = 7,
  topN = 8,
): RoutingWeek {
  const since = now - days * 86_400_000;
  const recent = runs.filter((r) => r.pick && Date.parse(r.startedAt ?? r.createdAt) >= since);
  const total = Math.max(0, installed.skills) + Math.max(0, installed.mcpServers);
  if (!recent.length) return { runs: 0, avgLoaded: 0, avgSkills: 0, avgServers: 0, installed: total, avgShare: 0, top: [] };
  let skills = 0;
  let servers = 0;
  const counts = new Map<string, number>();
  for (const r of recent) {
    const l = runLoad(r, installed, modeOf(r.agentId));
    skills += l.skills;
    servers += l.servers;
    for (const id of new Set(r.pick.skills)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const n = recent.length;
  const avgLoaded = (skills + servers) / n;
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, topN)
    .map(([id, c]) => ({ id, runs: c }));
  return { runs: n, avgLoaded, avgSkills: skills / n, avgServers: servers / n, installed: total, avgShare: total ? Math.min(1, avgLoaded / total) : 0, top };
}
