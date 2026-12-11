// Importer tests for all four formats (Claude Code, plugin, CrewAI, AutoGen), plus the registry
// that uses them: built-ins, create/update/remove, persistence, imports, grants, chains, drafts.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentDef, McpServerInfo, SkillInfo } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import { AGENT_COLORS } from '../shared/palette.ts';
import type { ServerEvent, SuggestResponse } from '../shared/api.ts';
import type { SkillCatalogue, SkillRouter, StructuredFn, StructuredRequest } from '../server/contracts.ts';
import { Bus } from '../server/events.ts';
import { HttpError } from '../server/http.ts';
import { JsonStore } from '../server/store.ts';
import { canonical } from '../server/paths.ts';
import { ImportFormatError, importAutoGen, importClaudeAgent, importCrewAi, mapModel, toolList } from '../server/agents/importers.ts';
import { createRegistryWith } from '../server/agents/registry.ts';
import { BUILTIN_IDS, builtinAgents } from '../server/agents/builtins.ts';
import { fx } from './helpers/paths.ts';

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
let tmp = '';

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-imp-'));
});
after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

// ---------------------------------------------------------------- formats

const CLAUDE_AGENT = `---
name: code-reviewer
description: "Expert code review specialist. Proactively reviews code for quality, security, and maintainability.\\n\\n<example>Context: something</example>"
tools: ["Read", "Grep", "WebFetch", "Bash", "mcp__docs-mcp__get_node", "mcp__ghost__thing"]
model: opus
permissionMode: acceptEdits
hooks:
  PreToolUse: []
---

You review code. Be precise.
`;

describe('Claude Code and plugin agents', () => {
  test('imports name, role, body, web access, known MCP servers and the model, and starts read-only', () => {
    const res = importClaudeAgent(CLAUDE_AGENT, { sourceRef: fx('x', 'code-reviewer.md'), knownServers: new Set(['docs-mcp']), fallbackName: 'x' });
    assert.equal(res.agents.length, 1);
    const a = res.agents[0].input;
    assert.equal(a.name, 'Code Reviewer');
    assert.equal(a.role, 'Expert code review specialist.');
    assert.equal(a.instructions, 'You review code. Be precise.');
    assert.equal(a.level, 'read');
    assert.equal(a.allowShell, false);
    assert.equal(a.allowWeb, true);
    assert.deepEqual(a.mcpServers, ['docs-mcp']);
    assert.equal(a.model, 'claude-opus-5-5');
    assert.equal(res.agents[0].sourceRef, fx('x', 'code-reviewer.md'));
    const w = res.warnings.join('\n');
    assert.match(w, /tool list was not imported/);
    assert.match(w, /read-only/);
    assert.match(w, /hooks were ignored/);
    assert.match(w, /permission mode was ignored/);
    assert.match(w, /ghost is not in your catalogue/);
  });

  test('accepts comma lists and maps model aliases', () => {
    assert.deepEqual(toolList('Read, Grep, WebSearch'), ['Read', 'Grep', 'WebSearch']);
    assert.deepEqual(toolList('[Read, Grep]'), ['Read', 'Grep']);
    assert.deepEqual(toolList(['Read']), ['Read']);
    assert.equal(mapModel('sonnet'), 'claude-sonnet-5-5');
    assert.equal(mapModel('haiku'), 'claude-haiku-5-5');
    assert.equal(mapModel('inherit'), 'default');
    assert.equal(mapModel('gpt-4o'), 'default');
    const res = importClaudeAgent('---\nname: ledger-helper\ndescription: Helps with the ledger.\ntools: Read, Grep, WebSearch\nmodel: haiku\n---\nBody', {
      sourceRef: 'p',
      knownServers: new Set(),
      fallbackName: 'x',
    });
    assert.equal(res.agents[0].input.allowWeb, true);
    assert.equal(res.agents[0].input.model, 'claude-haiku-5-5');
    assert.equal(res.agents[0].input.name, 'Ledger Helper');
  });

  test('refuses a file with nothing to import', () => {
    assert.throws(() => importClaudeAgent('---\nname: empty\n---\n', { sourceRef: 'p', knownServers: new Set(), fallbackName: 'x' }), ImportFormatError);
  });
});

const CREW = `
researcher:
  role: >
    {topic} Senior Data Researcher
  goal: >
    Uncover cutting-edge developments in {topic}.
  backstory: >
    You're a seasoned researcher with a knack for uncovering the latest developments.
  tools:
    - SerperDevTool
  llm: openai/gpt-4o
  allow_delegation: true
reporting_analyst:
  role: Reporting Analyst
  goal: Create detailed reports based on research findings.
  backstory: You're a meticulous analyst.
`;

describe('CrewAI', () => {
  test('makes one agent per key with Role, Goal and Backstory sections', () => {
    const res = importCrewAi(CREW);
    assert.equal(res.agents.length, 2);
    const [r, a] = res.agents.map((x) => x.input);
    assert.equal(r.name, 'Topic Senior Data Researcher');
    assert.equal(r.role, 'Uncover cutting-edge developments in {topic}.');
    assert.match(r.instructions, /## Role\n\{topic\} Senior Data Researcher/);
    assert.match(r.instructions, /## Goal/);
    assert.match(r.instructions, /## Backstory/);
    assert.equal(r.level, 'read');
    assert.equal(r.allowWeb, true);
    assert.equal(a.name, 'Reporting Analyst');
    assert.equal(a.allowWeb, false);
    assert.equal(res.agents[0].sourceRef, 'crewai:researcher');
    const w = res.warnings.join('\n');
    assert.match(w, /tools are not imported/);
    assert.match(w, /llm setting was not imported/);
    assert.match(w, /delegation was not imported/);
  });

  test('rejects YAML that is not an agents file', () => {
    assert.throws(() => importCrewAi('- a\n- b\n'), ImportFormatError);
    assert.throws(() => importCrewAi('key: [unclosed'), ImportFormatError);
    assert.throws(() => importCrewAi('agent:\n  llm: x\n'), ImportFormatError);
  });
});

const ASSISTANT = {
  provider: 'autogen_agentchat.agents.AssistantAgent',
  component_type: 'agent',
  version: 1,
  description: 'An agent that provides assistance with tool use.',
  config: {
    name: 'writer_agent',
    model_client: { provider: 'autogen_ext.models.openai.OpenAIChatCompletionClient', config: { model: 'gpt-4o' } },
    tools: [{ provider: 'autogen_core.tools.FunctionTool', config: {} }],
    description: 'Writes short articles.',
    system_message: 'You write short, clear articles.',
  },
};

describe('AutoGen', () => {
  test('imports a single AssistantAgent', () => {
    const res = importAutoGen(JSON.stringify(ASSISTANT));
    assert.equal(res.agents.length, 1);
    const a = res.agents[0].input;
    assert.equal(a.name, 'Writer Agent');
    assert.equal(a.role, 'Writes short articles.');
    assert.match(a.instructions, /You write short, clear articles\./);
    assert.equal(a.level, 'read');
    assert.equal(res.agents[0].sourceRef, 'autogen:writer_agent');
    const w = res.warnings.join('\n');
    assert.match(w, /model_client was not imported/);
    assert.match(w, /tools were not imported/);
  });

  test('imports the participants of a team and skips the user proxy', () => {
    const team = {
      component: {
        provider: 'autogen_agentchat.teams.RoundRobinGroupChat',
        component_type: 'team',
        config: {
          participants: [
            ASSISTANT,
            { ...ASSISTANT, config: { ...ASSISTANT.config, name: 'critic', description: 'Critiques drafts.', system_message: 'You critique.' } },
            { provider: 'autogen_agentchat.agents.UserProxyAgent', component_type: 'agent', config: { name: 'user' } },
          ],
          termination_condition: {},
        },
      },
    };
    const res = importAutoGen(JSON.stringify(team));
    assert.deepEqual(res.agents.map((a) => a.input.name), ['Writer Agent', 'Critic']);
    assert.match(res.warnings.join('\n'), /user proxy/);
  });

  test('rejects invalid JSON and JSON without agents', () => {
    assert.throws(() => importAutoGen('{nope'), ImportFormatError);
    assert.throws(() => importAutoGen(JSON.stringify({ provider: 'x', component_type: 'model', config: {} })), ImportFormatError);
  });
});

// ---------------------------------------------------------------- registry

const SKILLS: SkillInfo[] = ['nemesis', 'karpathy-guidelines', 'deep-research', 'human-writing', 'superpowers:systematic-debugging', 'e2e-testing'].map((id) => ({
  id,
  name: id,
  description: `${id} skill`,
  source: 'user',
  category: 'other',
  autoPick: true,
}));
const SERVERS: McpServerInfo[] = [
  { name: 'dashed', scope: 'dashed', transport: 'sdk', auth: 'none', risk: 'write', usable: true, autoPick: false },
  { name: 'docs-mcp', scope: 'project', transport: 'stdio', auth: 'none', risk: 'read', usable: true, autoPick: false },
  { name: 'playwright', scope: 'user', transport: 'stdio', auth: 'none', risk: 'external', usable: true, autoPick: true },
];

function setup(name: string, structured?: StructuredFn) {
  const dir = path.join(tmp, name);
  const agentsDir = path.join(dir, 'claude-agents');
  const pluginRoot = path.join(dir, 'plugin-root');
  fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(path.join(pluginRoot, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(pluginRoot, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ruflo-core' }));
  fs.writeFileSync(path.join(pluginRoot, 'agents', 'coder.md'), '---\nname: coder\ndescription: Implementation specialist.\nmodel: sonnet\n---\nWrite clean code.');
  fs.writeFileSync(path.join(agentsDir, 'ledger-diagnosis.md'), '---\nname: ledger-diagnosis\ndescription: Diagnoses failing ledger reports.\ntools: ["Read", "mcp__docs-mcp__get_node"]\nmodel: opus\n---\nYou diagnose ledger reports.');
  const byId = new Map(SKILLS.map((s) => [s.id, s]));
  const catalogue: SkillCatalogue = {
    skills: () => SKILLS,
    skill: (id) => byId.get(id),
    mcpServers: () => SERVERS,
    mcpConfigs: () => ({ configs: {}, skipped: [] }),
    skillRoots: () => [pluginRoot],
    refresh: async () => undefined,
  };
  const suggestion: SuggestResponse = {
    skills: [{ id: 'deep-research', reason: 'Matches research.' }, { id: 'human-writing', reason: 'Matches writing.' }],
    mcpServers: [],
    dashedTools: ['notion'],
    level: 'read',
    allowWeb: true,
  };
  const router: SkillRouter = {
    pick: async () => ({ skills: [], mcpServers: [], reasons: {}, method: 'core' }),
    suggest: async () => suggestion,
  };
  const store = new JsonStore(path.join(dir, 'store'));
  const bus = new Bus();
  const events: ServerEvent[] = [];
  bus.on((e) => events.push(e));
  const fallback = (async () => {
    throw new Error('no model in tests');
  }) as StructuredFn;
  const deps = { store, bus, log: quiet, settings: () => ({ ...DEFAULT_SETTINGS }), catalogue, router, structured: structured ?? fallback };
  return { dir, agentsDir, pluginRoot, store, events, deps };
}

async function rejects(p: Promise<unknown>, status: number, message?: RegExp): Promise<void> {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof HttpError, `expected HttpError, got ${String(err)}`);
    assert.equal(err.status, status);
    if (message) assert.match(err.message, message);
    return true;
  });
}

describe('registry', () => {
  test('only the reviewer, auditor and governance built-ins list a skill, and it is security-review', () => {
    const withSkills = builtinAgents().filter((a) => a.coreSkills.length > 0);
    assert.deepEqual(withSkills.map((a) => a.id).sort(), ['auditor', 'governance', 'reviewer']);
    for (const a of withSkills) assert.deepEqual(a.coreSkills, ['security-review'], a.id);
  });

  test('lists the thirteen built-ins in colour order with no private core skills', async () => {
    const { deps } = setup('builtins');
    const reg = await createRegistryWith(deps, { agentsDir: path.join(tmp, 'unused') });
    const list = reg.list();
    assert.deepEqual(list.map((a) => a.id), BUILTIN_IDS);
    assert.equal(list.length, 13);
    list.forEach((a, i) => assert.equal(a.color, AGENT_COLORS[i]));
    const fixer = reg.get('fixer') as AgentDef;
    assert.deepEqual(fixer.coreSkills, [], 'no built-in names a private skill: the router picks from the person own catalogue');
    assert.equal(fixer.maxTurns, 80);
    assert.equal(reg.get('builder')?.allowShell, true);
    assert.equal(reg.get('builder')?.model, 'claude-opus-5-5');
    assert.deepEqual(reg.get('tester')?.mcpServers, ['playwright']);
    for (const a of list) {
      assert.ok(!/[\u2013\u2014]/.test(`${a.role}\n${a.instructions}`), `${a.id} must not use dashes`);
      assert.ok(!/applicant/i.test(a.instructions), `${a.id} must not say applicant`);
      if (a.autoStart) assert.equal(a.level, 'read');
    }
  });

  test('refuses to remove a built-in and validates new agents', async () => {
    const { deps } = setup('validate');
    const reg = await createRegistryWith(deps);
    await rejects(reg.remove('fixer'), 400, /built-in/);
    await rejects(reg.create({ name: '', role: 'x', instructions: '' }), 400, /name/);
    await rejects(reg.create({ name: 'A', role: 'x', instructions: '', coreSkills: ['made-up'] }), 400, /made-up/);
    await rejects(reg.create({ name: 'A', role: 'x', instructions: '', mcpServers: ['ghost'] }), 400, /ghost/);
    await rejects(reg.create({ name: 'A', role: 'x', instructions: '', folder: 'relative\\path' }), 400, /full path/);
    await rejects(reg.create({ name: 'A', role: 'x', instructions: '', maxTurns: 0 }), 400, /Max turns/);
    await rejects(reg.remove('nobody'), 404);
  });

  test('creates, updates and removes custom agents, and keeps built-in edits across restarts', async () => {
    const { deps, events, store, dir } = setup('crud');
    const reg = await createRegistryWith(deps);
    // A name another agent already has (any case) is refused; the id is still made unique from the name.
    await rejects(reg.create({ name: 'fixer', role: 'Another fixer.', instructions: 'Fix.' }), 400, /already called Fixer/);
    const a = await reg.create({ name: 'Fixer 2', role: 'Another fixer.', instructions: 'Fix.', level: 'change', autoStart: true, coreSkills: ['nemesis'] });
    assert.equal(a.id, 'fixer-2');
    assert.equal(a.source, 'custom');
    assert.equal(a.builtin, false);
    assert.equal(a.autoStart, false, 'change agents never start on their own');
    assert.equal(a.useWorktree, true);
    assert.ok(AGENT_COLORS.includes(a.color as (typeof AGENT_COLORS)[number]));
    assert.ok(events.some((e) => e.t === 'agent' && e.agent.id === 'fixer-2'));

    const b = await reg.update('fixer-2', { role: 'Fixes harder bugs.', folder: tmp });
    assert.equal(b.role, 'Fixes harder bugs.');
    assert.equal(b.folder, canonical(tmp));
    const cleared = await reg.update('fixer-2', { folder: '' } as never);
    assert.equal(cleared.folder, undefined);

    await reg.update('researcher', { role: 'Researches lenders and rates.' });
    const again = await createRegistryWith({ ...deps, store: new JsonStore(path.join(dir, 'store')) });
    assert.equal(again.get('researcher')?.role, 'Researches lenders and rates.');
    assert.equal(again.get('researcher')?.builtin, true);
    assert.equal(again.get('fixer-2')?.role, 'Fixes harder bugs.');

    await reg.remove('fixer-2');
    assert.equal(reg.get('fixer-2'), undefined);
    assert.ok(events.some((e) => e.t === 'agent.removed' && e.id === 'fixer-2'));
    await store.flush();
  });

  test('lists import sources and imports each format read-only', async () => {
    const { deps, agentsDir, pluginRoot } = setup('import');
    const reg = await createRegistryWith(deps, { agentsDir });
    const sources = await reg.importSources();
    const cc = sources.find((s) => s.kind === 'claude-code');
    const pl = sources.find((s) => s.kind === 'plugin');
    assert.equal(cc?.name, 'ledger-diagnosis');
    assert.equal(cc?.alreadyImported, false);
    assert.equal(pl?.plugin, 'ruflo-core');
    assert.equal(pl?.id, canonical(path.join(pluginRoot, 'agents', 'coder.md')));

    const one = await reg.import({ kind: 'claude-code', path: cc?.id ?? '' });
    assert.equal(one.agents[0].source, 'claude-code');
    assert.equal(one.agents[0].level, 'read');
    assert.deepEqual(one.agents[0].mcpServers, ['docs-mcp']);
    assert.equal(one.agents[0].model, 'claude-opus-5-5');
    assert.equal((await reg.importSources()).find((s) => s.kind === 'claude-code')?.alreadyImported, true);
    await rejects(reg.import({ kind: 'claude-code', path: cc?.id ?? '' }), 409);
    await rejects(reg.import({ kind: 'claude-code', path: path.join(tmp, 'elsewhere.md') }), 400, /import list/);

    const plugin = await reg.import({ kind: 'plugin', path: pl?.id ?? '' });
    assert.equal(plugin.agents[0].source, 'plugin');
    assert.equal(plugin.agents[0].name, 'Coder');

    const crew = await reg.import({ kind: 'crewai', yaml: CREW });
    assert.equal(crew.agents.length, 2);
    assert.ok(crew.agents.every((a) => a.source === 'crewai' && a.level === 'read' && !a.allowShell));
    assert.ok(crew.warnings.length >= 2);

    const auto = await reg.import({ kind: 'autogen', json: JSON.stringify(ASSISTANT) });
    assert.equal(auto.agents[0].source, 'autogen');
    assert.equal(auto.agents[0].sourceRef, 'autogen:writer_agent');

    await rejects(reg.import({ kind: 'crewai', yaml: '- nope' }), 400);
  });

  test('adds, dedupes and revokes grants with canonical folders', async () => {
    const { deps } = setup('grants');
    const reg = await createRegistryWith(deps);
    const g = await reg.addGrant({ agentId: 'fixer', tool: 'Bash', folder: tmp, commandPrefix: 'npm test' });
    assert.equal(g.folder, canonical(tmp));
    const dup = await reg.addGrant({ agentId: 'fixer', tool: 'Bash', folder: tmp, commandPrefix: 'npm test' });
    assert.equal(dup.id, g.id);
    await reg.addGrant({ agentId: 'tester', tool: 'Edit', folder: tmp });
    assert.equal(reg.grants('fixer').length, 1);
    assert.equal(reg.grants().length, 2);
    await rejects(reg.addGrant({ agentId: 'fixer', tool: 'Bash', folder: tmp }), 400, /command/);
    await rejects(reg.addGrant({ agentId: 'ghost', tool: 'Edit', folder: tmp }), 404);
    await reg.revokeGrant(g.id);
    assert.equal(reg.grants('fixer').length, 0);
    await rejects(reg.revokeGrant(g.id), 404);
  });

  test('ships the two built-in chains with agents that exist', async () => {
    const { deps } = setup('chains');
    const reg = await createRegistryWith(deps);
    const chains = reg.chains();
    assert.deepEqual(chains.map((c) => c.id), ['fix-and-check', 'research-to-decision']);
    const ids = new Set(reg.list().map((a) => a.id));
    for (const c of chains) for (const s of c.steps) for (const id of [s.agentId, ...(s.alongside ?? [])]) assert.ok(ids.has(id), `${c.id} uses ${id}`);
    assert.deepEqual(chains[0].steps[1].alongside, ['governance', 'tester']);
  });

  test('drafts an agent and keeps only skills and servers that exist', async () => {
    const calls: StructuredRequest[] = [];
    const structured = (async (req: StructuredRequest) => {
      calls.push(req);
      return {
        value: {
          name: 'Lender Watch',
          role: 'Tracks lender rate changes and summarises them for the owner.',
          instructions: '## Your job\nTrack lender rates.',
          icon: 'not-an-icon',
          color: '#00A8E8',
          model: 'claude-sonnet-5-5',
          level: 'read',
          allowWeb: true,
          coreSkills: ['deep-research', 'invented-skill'],
          mcpServers: ['playwright', 'ghost'],
          dashedTools: ['notion', 'nonsense'],
          why: { coreSkills: 'Research fits.', level: 'It only reads.' },
        },
      };
    }) as StructuredFn;
    const { deps } = setup('draft', structured);
    const reg = await createRegistryWith(deps);
    const res = await reg.draft({ description: 'Watch lender rate changes every week and tell me what changed.' });
    assert.equal(calls[0].model, 'claude-sonnet-5-5');
    assert.match(calls[0].prompt, /<description>/);
    assert.deepEqual(res.draft.coreSkills, ['deep-research']);
    assert.deepEqual(res.draft.mcpServers, ['playwright']);
    assert.deepEqual(res.draft.dashedTools, ['notion']);
    assert.equal(res.draft.icon, 'sparkles');
    assert.ok(AGENT_COLORS.includes(res.draft.color as (typeof AGENT_COLORS)[number]), 'the draft takes a colour from the agent palette');
    assert.equal(res.draft.level, 'read');
    assert.equal(res.why.level, 'It only reads.');

    const { deps: d2 } = setup('draft-fallback');
    const fallback = await (await createRegistryWith(d2)).draft({ description: 'Research competitor brokers in Perth.' });
    assert.deepEqual(fallback.draft.coreSkills, ['deep-research', 'human-writing']);
    assert.equal(fallback.draft.allowWeb, true);
    assert.ok(fallback.why.name.length > 0);
    await rejects((await createRegistryWith(d2)).draft({ description: '   ' }), 400);
  });

  test('saves a Claude Code agent file without overwriting an existing one', async () => {
    const { deps, agentsDir } = setup('save');
    fs.writeFileSync(path.join(agentsDir, 'rate-watcher.md'), 'existing');
    const reg = await createRegistryWith(deps, { agentsDir });
    await reg.create({ name: 'Rate Watcher', role: 'Watches rates.', instructions: 'Watch rates.', allowWeb: true, model: 'claude-haiku-5-5', saveAsClaudeAgent: true });
    assert.equal(fs.readFileSync(path.join(agentsDir, 'rate-watcher.md'), 'utf8'), 'existing');
    const written = fs.readFileSync(path.join(agentsDir, 'rate-watcher-2.md'), 'utf8');
    assert.match(written, /^---\nname: rate-watcher-2\ndescription: "Watches rates\."\ntools: \["Read","Grep","Glob","WebFetch","WebSearch"\]\nmodel: haiku\n---\n\nWatch rates\.\n$/);
  });
});
