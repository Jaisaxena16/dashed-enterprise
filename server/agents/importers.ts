// Agent importers: Claude Code and plugin agent markdown, CrewAI agents.yaml, and AutoGen
// AgentChat component JSON. Each turns someone else's agent into an AgentInput. Imported agents
// always start read-only; tool lists, hooks, permission modes, model clients and framework tools
// are never carried over, and each one dropped is reported as a warning.
import { parse as parseYaml } from 'yaml';
import type { AgentInput } from '../../shared/api.ts';
import type { ModelId } from '../../shared/types.ts';
import { parseFrontMatter } from '../skills/catalogue.ts';

export interface ImportedAgent {
  input: AgentInput;
  sourceRef: string;
}

export interface ImportResult {
  agents: ImportedAgent[];
  warnings: string[];
}

/** Thrown for input that is not the format it claims to be. The registry turns it into a 400. */
export class ImportFormatError extends Error {}

const NAME_MAX = 40;
const ROLE_MAX = 240;
const INSTRUCTIONS_MAX = 20_000;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

// ---------------------------------------------------------------- shared helpers

/** "code-reviewer", "writer_agent" or "{topic} Senior Data Researcher" to "Code Reviewer" style names. */
export function prettyName(raw: string): string {
  const cleaned = raw
    .replace(/[{}]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const titled = cleaned
    .split(' ')
    .map((w) => {
      const lower = w.toLowerCase();
      if (ACRONYMS[lower]) return ACRONYMS[lower];
      return w.length > 1 && w === lower ? w[0].toUpperCase() + w.slice(1) : w;
    })
    .join(' ');
  return clip(titled || 'Imported agent', NAME_MAX);
}

const ACRONYMS: Record<string, string> = {
  ui: 'UI',
  ux: 'UX',
  qa: 'QA',
  seo: 'SEO',
  api: 'API',
  crm: 'CRM',
  pr: 'PR',
  ai: 'AI',
  tdd: 'TDD',
  e2e: 'E2E',
  mcp: 'MCP',
};

function clip(s: string, max: number): string {
  const t = s.trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** First sentence-ish summary without example blocks or markup, ending with a full stop. */
export function summarise(raw: string, max = ROLE_MAX): string {
  let t = raw
    .replace(/<example>[\s\S]*?<\/example>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\\n/g, ' ')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  const sentence = /^(.{20,}?[.!?])(\s|$)/.exec(t);
  if (sentence && sentence[1].length <= max) t = sentence[1];
  t = clip(t, max);
  return /[.!?…]$/.test(t) ? t : `${t}.`;
}

/** opus -> claude-opus-5-5, sonnet -> claude-sonnet-5-5, haiku -> claude-haiku-5-5, else default. */
export function mapModel(raw: unknown): ModelId {
  const m = str(raw).toLowerCase().trim();
  if (!m) return 'default';
  if (m === 'claude-opus-5-5' || m === 'claude-sonnet-5-5' || m === 'claude-haiku-5-5') return m;
  if (m === 'opus' || m.includes('opus')) return 'claude-opus-5-5';
  if (m === 'sonnet' || m.includes('sonnet')) return 'claude-sonnet-5-5';
  if (m === 'haiku' || m.includes('haiku')) return 'claude-haiku-5-5';
  return 'default';
}

/** A tool list from front matter: a JSON or YAML array, or a comma or space separated string. */
export function toolList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((t) => str(t).trim()).filter(Boolean);
  const s = str(raw).trim();
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.map((t) => str(t).trim()).filter(Boolean);
    } catch {
      /* fall through to splitting */
    }
  }
  return s
    .replace(/^\[|\]$/g, '')
    .split(/[,\s]+/)
    .map((t) => t.replace(/^["']|["']$/g, '').trim())
    .filter(Boolean);
}

const WEB_TOOLS = new Set(['webfetch', 'websearch']);
const CHANGE_TOOLS = new Set(['write', 'edit', 'multiedit', 'bash', 'notebookedit']);

// ---------------------------------------------------------------- Claude Code and plugin agents

/**
 * A Claude Code agent file: front matter name, description, tools, model; the body is the brief.
 * MCP servers come from mcp__<server>__ tool prefixes that exist in the catalogue.
 */
export function importClaudeAgent(
  text: string,
  ctx: { sourceRef: string; knownServers: Set<string>; fallbackName: string },
): ImportResult {
  const { data, body } = parseFrontMatter(text);
  const warnings: string[] = [];
  const rawName = str(data.name).trim() || ctx.fallbackName;
  if (!rawName) throw new ImportFormatError('This file has no agent name.');
  const name = prettyName(rawName);
  const description = str(data.description);
  const instructions = clip(body.trim(), INSTRUCTIONS_MAX);
  if (!instructions && !description.trim()) throw new ImportFormatError(`${name} has neither a description nor instructions to import.`);

  const tools = toolList(data.tools);
  const lower = tools.map((t) => t.toLowerCase());
  const allowWeb = lower.some((t) => WEB_TOOLS.has(t));
  const servers = new Set<string>();
  const unknown = new Set<string>();
  for (const t of tools) {
    const m = /^mcp__(.+?)__/.exec(t);
    if (!m) continue;
    if (ctx.knownServers.has(m[1])) servers.add(m[1]);
    else unknown.add(m[1]);
  }
  if (tools.length) warnings.push(`${name}: its tool list was not imported. Dashed decides tools from the permission level, tool groups and MCP servers.`);
  if (lower.some((t) => CHANGE_TOOLS.has(t))) {
    warnings.push(`${name}: it asked for tools that change files or run commands. Imported agents start read-only, so raise the permission level in the editor if it needs to make changes.`);
  }
  if (data.hooks !== undefined) warnings.push(`${name}: its hooks were ignored.`);
  if (data.permissionMode !== undefined) warnings.push(`${name}: its permission mode was ignored, because imported agents start read-only.`);
  for (const s of unknown) warnings.push(`${name}: the MCP server ${s} is not in your catalogue, so it was left out.`);
  const model = mapModel(data.model);
  if (str(data.model) && model === 'default' && !/^inherit$/i.test(str(data.model))) {
    warnings.push(`${name}: its model "${clip(str(data.model), 40)}" is not one Dashed knows, so it uses the Claude Code default.`);
  }

  return {
    agents: [
      {
        sourceRef: ctx.sourceRef,
        input: {
          name,
          role: summarise(description) || summarise(instructions) || `${name}, imported from Claude Code.`,
          instructions: instructions || description.trim(),
          model,
          level: 'read',
          allowWeb,
          allowShell: false,
          mcpServers: [...servers],
          coreSkills: [],
          dashedTools: [],
          autoStart: false,
        },
      },
    ],
    warnings,
  };
}

// ---------------------------------------------------------------- CrewAI

/** CrewAI agents.yaml: each top-level key is an agent with role, goal and backstory. */
export function importCrewAi(yamlText: string): ImportResult {
  let doc: unknown;
  try {
    doc = parseYaml(yamlText, { logLevel: 'error', uniqueKeys: false, maxAliasCount: 50 });
  } catch (err) {
    throw new ImportFormatError(`This is not valid YAML: ${err instanceof Error ? err.message.split('\n')[0] : 'it could not be read'}.`);
  }
  if (!isObj(doc)) throw new ImportFormatError('This does not look like a CrewAI agents.yaml file. Each agent should be a top-level key with a role and a goal.');
  const warnings: string[] = [];
  const agents: ImportedAgent[] = [];
  for (const [key, value] of Object.entries(doc)) {
    if (!isObj(value)) continue;
    const role = str(value.role).trim();
    const goal = str(value.goal).trim();
    const backstory = str(value.backstory).trim();
    if (!role && !goal) continue;
    const name = prettyName(role || key);
    const sections = [
      `## Role\n${role || name}`,
      goal ? `## Goal\n${goal}` : '',
      backstory ? `## Backstory\n${backstory}` : '',
      str(value.expected_output).trim() ? `## Expected output\n${str(value.expected_output).trim()}` : '',
    ].filter(Boolean);
    const toolsText = JSON.stringify(value.tools ?? '').toLowerCase();
    const allowWeb = /search|serper|scrape|website|browser|web/.test(toolsText);
    if (value.tools !== undefined) {
      warnings.push(`${name}: CrewAI tools are not imported.${allowWeb ? ' Its web tools were mapped to web access, which you can turn off in the editor.' : ''}`);
    }
    if (value.llm !== undefined) warnings.push(`${name}: its llm setting was not imported, because Dashed agents run on Claude.`);
    if (value.allow_delegation === true) warnings.push(`${name}: delegation was not imported. Dashed agents hand work on only through chains.`);
    agents.push({
      sourceRef: `crewai:${key}`,
      input: {
        name,
        role: summarise(goal || role) || `${name}, imported from CrewAI.`,
        instructions: clip(sections.join('\n\n'), INSTRUCTIONS_MAX),
        model: 'default',
        level: 'read',
        allowWeb,
        allowShell: false,
        coreSkills: [],
        mcpServers: [],
        dashedTools: [],
        autoStart: false,
      },
    });
  }
  if (!agents.length) throw new ImportFormatError('No CrewAI agents were found. Each agent needs at least a role or a goal.');
  return { agents, warnings };
}

// ---------------------------------------------------------------- AutoGen AgentChat

/** AutoGen AgentChat component JSON: one agent, a team (config.participants) or a list of them. */
export function importAutoGen(jsonText: string): ImportResult {
  let doc: unknown;
  try {
    doc = JSON.parse(jsonText);
  } catch {
    throw new ImportFormatError('This is not valid JSON. Paste an AutoGen agent or team component exported from AutoGen Studio or dump_component().');
  }
  const warnings: string[] = [];
  const agents: ImportedAgent[] = [];
  const seen = new Set<string>();

  const visit = (node: unknown, depth: number): void => {
    if (depth > 6) return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n, depth + 1);
      return;
    }
    if (!isObj(node)) return;
    if (isObj(node.component)) {
      visit(node.component, depth + 1);
      return;
    }
    const type = str(node.component_type).toLowerCase();
    const provider = str(node.provider);
    const config = isObj(node.config) ? node.config : {};
    if (type === 'team' || Array.isArray(config.participants)) {
      visit(config.participants, depth + 1);
      return;
    }
    if (type !== 'agent' && !provider.toLowerCase().includes('agent')) return;
    const rawName = str(config.name).trim() || str(node.label).trim() || 'autogen_agent';
    const name = prettyName(rawName);
    if (/userproxy/i.test(provider)) {
      warnings.push(`${name}: the user proxy stands in for you, so it was not imported.`);
      return;
    }
    if (seen.has(rawName)) return;
    seen.add(rawName);
    const description = str(config.description).trim() || str(node.description).trim();
    const system = str(config.system_message).trim();
    if (!description && !system) {
      warnings.push(`${name}: it has no description or system message, so it was skipped.`);
      return;
    }
    if (config.model_client !== undefined) warnings.push(`${name}: its model_client was not imported, because Dashed agents run on Claude.`);
    if (Array.isArray(config.tools) && config.tools.length) warnings.push(`${name}: its AutoGen tools were not imported.`);
    if (config.workbench !== undefined) warnings.push(`${name}: its workbench was not imported. Add MCP servers in the editor instead.`);
    const instructions = [system, description && description !== system ? `## About this agent\n${description}` : '']
      .filter(Boolean)
      .join('\n\n');
    agents.push({
      sourceRef: `autogen:${rawName}`,
      input: {
        name,
        role: summarise(description || system) || `${name}, imported from AutoGen.`,
        instructions: clip(instructions, INSTRUCTIONS_MAX),
        model: 'default',
        level: 'read',
        allowWeb: false,
        allowShell: false,
        coreSkills: [],
        mcpServers: [],
        dashedTools: [],
        autoStart: false,
      },
    });
  };

  visit(doc, 0);
  if (!agents.length) {
    throw new ImportFormatError('No AutoGen agents were found. Paste an agent component (component_type "agent") or a team whose config lists participants.');
  }
  return { agents, warnings };
}
