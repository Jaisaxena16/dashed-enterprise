// A chain put aside while its missing agent is created.
// A drafted step that no agent fits has "Create one with Claude": the builder parks its steps here, closes, and the
// New agent flow opens with that step's words. When the editor or the New agent dialog closes, the builder opens
// again with every step as it was; if the agent was created, it is put on the step that needed it. Nothing is saved
// anywhere: the parked chain lives in this page only.

export interface StepDraft {
  key: number;
  agentId: string;
  mode: 'words' | 'task';
  prompt: string;
  taskId: string;
  confirm: boolean;
  /** Create with Claude found no agent for this step: what one would do. */
  missing?: string;
  /** Claude's reason for this step. */
  why?: string;
}

export interface ParkedChain {
  name: string;
  handoff: boolean;
  drafts: StepDraft[];
  drafted: boolean;
  /** The step waiting for a new agent. */
  stepKey: number;
  /** Set when the new agent was created. */
  agentId?: string;
}

let parked: ParkedChain | null = null;

export function parkChain(p: ParkedChain): void {
  parked = { ...p, drafts: p.drafts.map((d) => ({ ...d })) };
}

export function parkedChainWaiting(): boolean {
  return parked !== null;
}

export function setParkedAgent(agentId: string): void {
  if (parked) parked.agentId = agentId;
}

/** Hands the parked chain back to the builder (it reopens). Does nothing when no chain is parked. */
export function takeParkedChain(): void {
  if (!parked) return;
  const p = parked;
  parked = null;
  window.dispatchEvent(new CustomEvent('dashed:chain-builder', { detail: { parked: p } }));
}

/** The parked steps with the new agent on the step that waited for it. */
export function resumeSteps(p: ParkedChain): StepDraft[] {
  return p.drafts.map((d) => (d.key === p.stepKey && p.agentId ? { ...d, agentId: p.agentId, missing: undefined } : { ...d }));
}
