// The pure rules behind "create your own agent" (panels/AgentEditor.tsx, panels/AgentWizard.tsx, the Agents page):
// the limits the server applies, the checks said before you save, and the copy an agent starts from when you duplicate
// it. Nothing here touches the DOM or the store, so tests/custom-agents.test.ts runs it in node.
import type { AgentInput } from '../../../shared/api.ts';
import type { AgentDef, AgentLook } from '../../../shared/types.ts';
import { editableLook } from '../mission/figure.ts';
import { examplePath, isAbsolutePath } from '../platform.ts';

/** The server's limits (server/agents/registry.ts). */
export const NAME_MAX = 40;
export const MAX_TURNS = 200;
export const MAX_BUDGET = 1000;
export const HEX = /^#[0-9a-f]{6}$/i;

/** Names compare without case and with runs of spaces as one, the same way the server compares them. */
export const nameKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

export interface FormFields {
  name: string;
  role: string;
  instructions: string;
  maxTurns: string;
  maxBudgetUsd: string;
  /** The most this agent may spend in one day, in API-equivalent dollars. Empty for no limit. */
  dailyLimitUsd?: string;
  folder: string;
  look: AgentLook;
}
export type FieldErrors = Partial<Record<keyof FormFields, string>>;

/** Every rule the server applies, said before you press save. `agents` and `selfId` check the name is not taken. */
export function validateForm(f: FormFields, agents: Pick<AgentDef, 'id' | 'name'>[] = [], selfId?: string): FieldErrors {
  const e: FieldErrors = {};
  const clash = f.name.trim() ? agents.find((a) => a.id !== selfId && nameKey(a.name) === nameKey(f.name)) : undefined;
  if (!f.name.trim()) e.name = 'Give the agent a short name.';
  else if (f.name.trim().length > NAME_MAX) e.name = `Keep the name to ${NAME_MAX} characters or fewer.`;
  else if (clash) e.name = `Another agent is already called ${clash.name}. Choose a different name.`;
  if (!f.role.trim()) e.role = 'Say in one sentence what this agent does.';
  if (!f.instructions.trim()) e.instructions = 'Write the brief the agent works from.';
  const turns = Number(f.maxTurns);
  if (!f.maxTurns.trim() || !Number.isInteger(turns) || turns < 1 || turns > MAX_TURNS) e.maxTurns = `Use a whole number from 1 to ${MAX_TURNS}.`;
  if (f.maxBudgetUsd.trim()) {
    const b = Number(f.maxBudgetUsd);
    if (!Number.isFinite(b) || b <= 0 || b > MAX_BUDGET) e.maxBudgetUsd = `Use an amount above zero and up to ${MAX_BUDGET}, or leave it empty for no limit.`;
  }
  if (f.dailyLimitUsd?.trim()) {
    const d = Number(f.dailyLimitUsd);
    if (!Number.isFinite(d) || d <= 0 || d > 100_000) e.dailyLimitUsd = 'Use an amount above zero, or leave it empty for no daily limit.';
  }
  if (f.folder.trim() && !isAbsolutePath(f.folder)) e.folder = `Use a full folder path, such as ${examplePath()}.`;
  if (!HEX.test(f.look.color)) e.look = 'Choose the accessory colour, or type it as a hex code such as #1D1D1F.';
  return e;
}

/**
 * A copy of an agent to start a new one from ("Duplicate", or "Start from" in the New agent flow). Everything that
 * describes the agent comes along, its look included, under a free name ("Fixer copy", "Fixer copy 2"). Standing
 * permissions (grants) are never copied, and a change agent never starts on its own: the copy asks before risky steps
 * until you allow them for it.
 */
export function duplicateDraft(a: AgentDef, agents: Pick<AgentDef, 'name'>[]): { draft: AgentInput; why: Record<string, string> } {
  const taken = new Set(agents.map((x) => nameKey(x.name)));
  const stem = `${a.name} copy`.slice(0, NAME_MAX);
  let name = stem;
  for (let i = 2; taken.has(nameKey(name)) && i < 100; i++) name = `${stem.slice(0, NAME_MAX - 3).trimEnd()} ${i}`;
  const draft: AgentInput = {
    name,
    role: a.role,
    instructions: a.instructions,
    icon: a.icon,
    model: a.model,
    level: a.level,
    allowWeb: a.allowWeb,
    allowShell: a.allowShell,
    coreSkills: [...a.coreSkills],
    skillMode: a.skillMode,
    mcpServers: [...a.mcpServers],
    dashedTools: [...a.dashedTools],
    useWorktree: a.useWorktree,
    maxTurns: a.maxTurns,
    autoStart: a.level === 'read' ? a.autoStart : false,
    look: editableLook(a.id, a.look),
  };
  if (a.effort) draft.effort = a.effort;
  if (a.folder) draft.folder = a.folder;
  if (typeof a.maxBudgetUsd === 'number') draft.maxBudgetUsd = a.maxBudgetUsd;
  if (typeof a.dailyLimitUsd === 'number') draft.dailyLimitUsd = a.dailyLimitUsd;
  return {
    draft,
    why: { name: `Copied from ${a.name}. Change anything, then create it. Its standing permissions are not copied, so the copy asks before risky steps.` },
  };
}
