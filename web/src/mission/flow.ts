// The flow strip and the Chief of Staff's narration, as pure functions so the rules are tested
// on their own (tests/mission-flow.test.ts). The strip turns every piece of work on the board into a token in one of five
// stages; the narration turns what changed between two boards into plain full sentences from templates (no model calls).
import type { AgentDef, DispatchJob, Run, RunStep } from '../../../shared/types.ts';
import { STOP_LABEL, type Board, type Capsule } from './model.ts';

// ---------------------------------------------------------------- the flow strip

export const FLOW_STAGES = ['waiting', 'assigned', 'working', 'needs', 'done'] as const;
export type FlowStage = (typeof FLOW_STAGES)[number];
export const FLOW_LABEL: Record<FlowStage, string> = { waiting: 'Waiting', assigned: 'Assigned', working: 'Working', needs: 'Needs you', done: 'Done' };

export interface FlowToken {
  key: string;
  agentId: string;
  title: string;
  stage: Exclude<FlowStage, 'done'>;
}

/**
 * Which stage a piece of work is in. Waiting: in the Chief's own queue, or waiting on another job to finish. Assigned: in
 * an agent's queue, ready to start. Working: running. Needs you: a question, an approval or a proposal for the owner. Done:
 * finished today. Work that stopped with an error is not in the flow (it shows on its card).
 */
export function stageOf(c: Pick<Capsule, 'state' | 'zone'>, inChiefLane: boolean): FlowStage | undefined {
  if (c.zone === 'today') return 'done';
  if (c.state === 'needs' || c.state === 'hold') return 'needs';
  if (c.state === 'running') return 'working';
  if (c.state === 'waiting') return 'waiting';
  if (c.state === 'queued') return inChiefLane ? 'waiting' : 'assigned';
  return undefined;
}

/** Tokens for everything still moving, in a stable order (oldest first), and the real count of each stage. */
export function flowFor(board: Board, chiefId: string | undefined): { tokens: FlowToken[]; counts: Record<FlowStage, number> } {
  const counts: Record<FlowStage, number> = { waiting: 0, assigned: 0, working: 0, needs: 0, done: board.doneToday };
  const tokens: FlowToken[] = [];
  for (const c of [...board.capsules].sort((a, b) => a.at - b.at || a.key.localeCompare(b.key))) {
    const stage = stageOf(c, c.agentId === chiefId);
    if (!stage || stage === 'done') continue;
    counts[stage]++;
    tokens.push({ key: c.key, agentId: c.agentId, title: c.title, stage });
  }
  return { tokens, counts };
}

const sameLocalDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Pieces of work finished yesterday (local day), from the runs the browser holds. */
export function doneYesterday(runs: readonly Pick<Run, 'status' | 'endedAt'>[], now: number): number {
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  return runs.filter((r) => r.status === 'done' && r.endedAt && sameLocalDay(new Date(r.endedAt), y)).length;
}

export const DEFAULT_GOAL = 10;

/** Today's goal: the person's own number when set, else yesterday's finished count, else 10. Never below 1. */
export function goalFor(saved: number | undefined, runs: readonly Pick<Run, 'status' | 'endedAt'>[], now: number): { goal: number; source: 'saved' | 'yesterday' | 'default' } {
  if (saved && Number.isFinite(saved) && saved >= 1) return { goal: Math.round(saved), source: 'saved' };
  const y = doneYesterday(runs, now);
  return y > 0 ? { goal: y, source: 'yesterday' } : { goal: DEFAULT_GOAL, source: 'default' };
}

// ---------------------------------------------------------------- the narration

export interface NarrationLine {
  text: string;
  agentId?: string;
}

/** Plain text for a sentence: no em or en dashes, no trailing full stop, one line. */
export function clean(s: string | undefined): string {
  return (s ?? '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?:;,]+$/, '');
}

const lowerFirst = (s: string): string => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** "Researcher is reading rba.gov.au." for a step that starts with a verb in -ing; otherwise the stop it moved to. */
export function stepSentence(name: string, label: string | undefined, stop: Capsule['stop']): string | undefined {
  const l = clean(label);
  if (l && /^[A-Z][a-z]+ing\b/.test(l)) return `${name} is ${lowerFirst(l)}.`;
  if (stop) return `${name} moved on to ${STOP_LABEL[stop].toLowerCase()}.`;
  return undefined;
}

/** Who takes a job next: the agent of a job that waits for this one, when it is someone else. */
function nextAfter(jobId: string | undefined, agentId: string, jobs: readonly DispatchJob[], name: (id: string) => string): string {
  if (!jobId) return '';
  const next = jobs.find((j) => j.after?.includes(jobId) && j.agentId !== agentId);
  return next ? ` ${name(next.agentId)} takes it next.` : '';
}

const isWait = (s: Capsule['state']): boolean => s === 'needs' || s === 'hold';

/**
 * What changed between two boards, as sentences, newest last. Nothing for the first board after load or a reconnect
 * (`live` false). At most `max` sentences per change, so a busy moment never floods the line.
 */
export function narrate(args: {
  prev: ReadonlyMap<string, Capsule> | undefined;
  board: Board;
  jobs: readonly DispatchJob[];
  agents: readonly Pick<AgentDef, 'id' | 'name'>[];
  steps: Readonly<Record<string, readonly RunStep[]>>;
  live: boolean;
  max?: number;
}): NarrationLine[] {
  const { prev, board, jobs, agents, steps, live, max = 3 } = args;
  if (!live || !prev) return [];
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const name = (id: string) => names.get(id) ?? 'An agent';
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const out: NarrationLine[] = [];
  const say = (text: string, agentId: string) => out.push({ text, agentId });
  for (const c of board.capsules) {
    const who = name(c.agentId);
    const title = clean(c.title) || 'a piece of work';
    const before = prev.get(c.key);
    if (!before) {
      if (c.zone === 'today') continue;
      if (isWait(c.state)) say(`${who} is waiting for you on ${title}.`, c.agentId);
      else if (c.zone === 'queue' && c.jobId) say(`Handing ${title} to ${who}.${nextAfter(c.jobId, c.agentId, jobs, name)}`, c.agentId);
      else if (c.state === 'running') say(`${who} started ${title}.${nextAfter(c.jobId, c.agentId, jobs, name)}`, c.agentId);
      continue;
    }
    if (before.zone !== 'today' && c.zone === 'today') {
      say(`${who} finished ${title}.`, c.agentId);
      continue;
    }
    if (c.state === 'failed' && before.state !== 'failed') {
      say(`${who} stopped on ${title}. Open it to see why.`, c.agentId);
      continue;
    }
    if (before.agentId !== c.agentId && c.zone === 'queue') {
      say(`${title} moved from ${name(before.agentId)} to ${who}.`, c.agentId);
      continue;
    }
    if (isWait(c.state) && !isWait(before.state)) {
      say(`${who} is waiting for you on ${title}.`, c.agentId);
      continue;
    }
    if (c.state === 'running' && isWait(before.state)) {
      say(`${who} has your answer and is back on ${title}.`, c.agentId);
      continue;
    }
    if (c.state === 'running' && before.zone === 'queue') {
      const job = c.jobId ? jobById.get(c.jobId) : undefined;
      const dep = job?.after?.map((id) => jobById.get(id)).find((d) => d && d.agentId !== c.agentId);
      if (dep) say(`Handing ${title} from ${name(dep.agentId)} to ${who}.${nextAfter(c.jobId, c.agentId, jobs, name)}`, c.agentId);
      else say(`${who} started ${title}.`, c.agentId);
      continue;
    }
    if (c.state === 'running' && before.state === 'running' && c.stop && c.stop !== before.stop) {
      const runSteps = c.runId ? steps[c.runId] : undefined;
      const last = [...(runSteps ?? [])].reverse().find((s) => s.kind !== 'user' && s.kind !== 'say' && s.kind !== 'result');
      const text = stepSentence(who, last?.label ?? c.blurb, c.stop);
      if (text) say(text, c.agentId);
    }
  }
  return out.slice(-max);
}

/** The line when nothing has just happened: what is going on right now in real counts, or that all is quiet. */
export function summaryLine(counts: { working: number; needs: number; waiting: number }): string {
  const parts: string[] = [];
  if (counts.working) parts.push(counts.working === 1 ? '1 piece of work is running' : `${counts.working} pieces of work are running`);
  if (counts.needs) parts.push(`${counts.needs} ${counts.needs === 1 ? 'is' : 'are'} waiting for you`);
  if (counts.waiting) parts.push(`${counts.waiting} ${counts.waiting === 1 ? 'is' : 'are'} queued`);
  if (!parts.length) return 'All quiet. Work will show here when agents start.';
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Right now ${list}.`;
}
