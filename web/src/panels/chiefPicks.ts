// The Chief of Staff's suggested tasks as one checklist (Today, Needs you and Tasks): which rows there are,
// and what "Start selected" and "Dismiss the rest" do. Pure, so it is tested without a browser
// (tests/chief-picks.test.ts).
//
// Starting always goes through the paths that already carry the safety rules:
// - a row with a pending dispatch Need, started with the agent the Need proposed: decide that Need with 'start'
//   (the server's startProposal starts it with origin 'chief');
// - a row with a pending Need but another agent picked: start that agent through POST /api/runs with origin
//   'chief', then dismiss the old Need so it does not linger;
// - a row with no Need (a read agent Autopilot did not start, a task update): POST /api/runs with origin 'chief'.
// A change agent started any of these ways still works in a private copy and waits for the owner to apply its diff.
import { isDone } from '../../../shared/tasks.ts';
import type { StartRunRequest } from '../../../shared/api.ts';
import type { Brief, NeedItem, Run, Task } from '../../../shared/types.ts';

export type PickSource = 'top' | 'need' | 'update';

export interface ChiefPick {
  /** One row per task ("task:<id>"); a Need with no task is "need:<id>". Shared by every surface. */
  key: string;
  taskId?: string;
  title: string;
  why?: string;
  /** The suggested agent (the Need's proposal when there is one, else the Chief's pick). */
  agentId?: string;
  prompt: string;
  folder?: string;
  /** A pending dispatch Need for this task, and the agent that Need would start. */
  needId?: string;
  proposalAgentId?: string;
  /** An open run already working on this task: the row shows it and cannot be started again. */
  liveAgentId?: string;
  liveRunId?: string;
  /** What "Dismiss the rest" hides: the same suggestion, until the Chief makes a new one. */
  stamp: string;
  source: PickSource;
}

const OPEN: ReadonlySet<string> = new Set(['queued', 'starting', 'working', 'waiting', 'idle', 'parked']);

export function taskPromptOf(task: Pick<Task, 'title' | 'description'>): string {
  return [task.title, task.description].filter(Boolean).join('\n\n');
}

function liveByTask(runs: readonly Run[]): Map<string, Run> {
  const out = new Map<string, Run>();
  for (const r of runs) if (r.taskId && OPEN.has(r.status) && !out.has(r.taskId)) out.set(r.taskId, r);
  return out;
}

function dispatchByTask(needs: readonly NeedItem[]): Map<string, NeedItem> {
  const out = new Map<string, NeedItem>();
  for (const n of needs) {
    if (n.status !== 'pending' || n.kind !== 'dispatch' || !n.proposal) continue;
    const taskId = n.proposal.taskId ?? n.taskId;
    if (taskId && !out.has(taskId)) out.set(taskId, n);
  }
  return out;
}

function withLive(pick: ChiefPick, live?: Run): ChiefPick {
  return live ? { ...pick, liveAgentId: live.agentId, liveRunId: live.id } : pick;
}

/** Today: the briefing's top three, each joined to its task and to a pending dispatch Need for it. */
export function topPicks(brief: Brief | undefined | null, tasks: readonly Task[], needs: readonly NeedItem[], runs: readonly Run[]): ChiefPick[] {
  if (!brief) return [];
  const byTask = dispatchByTask(needs);
  const live = liveByTask(runs);
  const out: ChiefPick[] = [];
  for (const t of brief.top.slice(0, 3)) {
    const task = tasks.find((x) => x.id === t.taskId);
    if (!task) continue;
    const need = byTask.get(task.id);
    const proposal = need?.proposal;
    out.push(
      withLive(
        {
          key: `task:${task.id}`,
          taskId: task.id,
          title: task.title,
          why: t.why || undefined,
          agentId: proposal?.agentId ?? t.agentId,
          prompt: (proposal?.prompt || t.prompt || '').trim() || taskPromptOf(task),
          folder: task.folder,
          needId: need?.id,
          proposalAgentId: proposal?.agentId,
          stamp: need?.id ?? brief.at,
          source: 'top',
        },
        live.get(task.id),
      ),
    );
  }
  return out;
}

/** Needs you: every pending dispatch proposal from the Chief of Staff. */
export function needPicks(needs: readonly NeedItem[], tasks: readonly Task[], runs: readonly Run[]): ChiefPick[] {
  const live = liveByTask(runs);
  const seen = new Set<string>();
  const out: ChiefPick[] = [];
  for (const n of needs) {
    if (n.status !== 'pending' || n.kind !== 'dispatch' || !n.proposal) continue;
    const taskId = n.proposal.taskId ?? n.taskId;
    const key = taskId ? `task:${taskId}` : `need:${n.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const task = taskId ? tasks.find((t) => t.id === taskId) : undefined;
    out.push(
      withLive(
        {
          key,
          taskId,
          title: task?.title ?? n.proposal.title,
          why: n.reason || undefined,
          agentId: n.proposal.agentId,
          prompt: n.proposal.prompt,
          folder: task?.folder,
          needId: n.id,
          proposalAgentId: n.proposal.agentId,
          stamp: n.id,
          source: 'need',
        },
        taskId ? live.get(taskId) : undefined,
      ),
    );
  }
  return out;
}

/** Tasks: open tasks whose latest Chief of Staff update suggests an agent. */
export function updatePicks(tasks: readonly Task[], needs: readonly NeedItem[], runs: readonly Run[]): ChiefPick[] {
  const byTask = dispatchByTask(needs);
  const live = liveByTask(runs);
  const out: ChiefPick[] = [];
  for (const task of tasks) {
    const u = task.update;
    if (!u?.suggestedAgent || isDone(task)) continue;
    const need = byTask.get(task.id);
    const proposal = need?.proposal;
    out.push(
      withLive(
        {
          key: `task:${task.id}`,
          taskId: task.id,
          title: task.title,
          why: u.nextStep || u.whereItIs || undefined,
          agentId: proposal?.agentId ?? u.suggestedAgent,
          prompt: (proposal?.prompt || u.suggestedPrompt || '').trim() || taskPromptOf(task),
          folder: task.folder,
          needId: need?.id,
          proposalAgentId: proposal?.agentId,
          stamp: need?.id ?? u.at,
          source: 'update',
        },
        live.get(task.id),
      ),
    );
  }
  return out;
}

/** The key "Dismiss the rest" stores: the row and the suggestion it showed. */
export function hideKey(pick: Pick<ChiefPick, 'key' | 'stamp'>): string {
  return `${pick.key}@${pick.stamp}`;
}

/** The agent a row will start: the owner's choice, else the suggestion. */
export function agentOf(pick: ChiefPick, chosen: Readonly<Record<string, string>>): string | undefined {
  const c = chosen[pick.key];
  return c && c.trim() ? c : pick.agentId;
}

export type SkipReason = 'no_agent' | 'unknown_agent' | 'working';

export type PickAction =
  | { kind: 'decide'; key: string; needId: string; agentId: string; taskId?: string }
  | { kind: 'start'; key: string; req: StartRunRequest; replacesNeedId?: string };

export interface StartPlan {
  actions: PickAction[];
  skipped: { key: string; title: string; reason: SkipReason }[];
}

/** True when ticking this row and pressing Start would start something. */
export function isReady(pick: ChiefPick, chosen: Readonly<Record<string, string>>, knownAgents?: ReadonlySet<string>): boolean {
  if (pick.liveAgentId) return false;
  const agentId = agentOf(pick, chosen);
  return !!agentId && (!knownAgents || knownAgents.has(agentId));
}

/** What "Start selected" does with the ticked rows, in the order they are shown. */
export function planStart(
  picks: readonly ChiefPick[],
  ticked: ReadonlySet<string>,
  chosen: Readonly<Record<string, string>>,
  knownAgents?: ReadonlySet<string>,
): StartPlan {
  const actions: PickAction[] = [];
  const skipped: StartPlan['skipped'] = [];
  const done = new Set<string>();
  for (const p of picks) {
    if (!ticked.has(p.key) || done.has(p.key)) continue;
    done.add(p.key);
    const agentId = agentOf(p, chosen);
    if (p.liveAgentId) {
      skipped.push({ key: p.key, title: p.title, reason: 'working' });
      continue;
    }
    if (!agentId) {
      skipped.push({ key: p.key, title: p.title, reason: 'no_agent' });
      continue;
    }
    if (knownAgents && !knownAgents.has(agentId)) {
      skipped.push({ key: p.key, title: p.title, reason: 'unknown_agent' });
      continue;
    }
    if (p.needId && p.proposalAgentId === agentId) {
      actions.push({ kind: 'decide', key: p.key, needId: p.needId, agentId, ...(p.taskId ? { taskId: p.taskId } : {}) });
      continue;
    }
    const req: StartRunRequest = {
      agentId,
      prompt: p.prompt,
      title: p.title,
      origin: 'chief',
      keepWorking: false,
      untrustedInput: true,
      ...(p.taskId ? { taskId: p.taskId } : {}),
      ...(p.folder ? { folder: p.folder } : {}),
    };
    actions.push({ kind: 'start', key: p.key, req, ...(p.needId ? { replacesNeedId: p.needId } : {}) });
  }
  return { actions, skipped };
}

/** What "Dismiss the rest" does: unticked rows with a pending Need dismiss it; every unticked row is hidden. */
export function planDismiss(picks: readonly ChiefPick[], ticked: ReadonlySet<string>): { needIds: string[]; hide: string[] } {
  const needIds: string[] = [];
  const hide: string[] = [];
  for (const p of picks) {
    if (ticked.has(p.key) || p.liveAgentId) continue;
    if (p.needId && !needIds.includes(p.needId)) needIds.push(p.needId);
    hide.push(hideKey(p));
  }
  return { needIds, hide };
}

/** One sentence for the result of a Start: "Started 2 tasks." plus anything skipped and why. */
export function startSummary(started: number, failed: number, skipped: StartPlan['skipped']): string {
  const parts: string[] = [];
  if (started) parts.push(`Started ${started} ${started === 1 ? 'task' : 'tasks'}.`);
  if (failed) parts.push(`${failed} ${failed === 1 ? 'task' : 'tasks'} did not start.`);
  const noAgent = skipped.filter((s) => s.reason === 'no_agent' || s.reason === 'unknown_agent');
  if (noAgent.length) parts.push(`Choose an agent for ${noAgent.map((s) => s.title).join(', ')} first.`);
  const working = skipped.filter((s) => s.reason === 'working').length;
  if (working) parts.push(`${working} ${working === 1 ? 'task is' : 'tasks are'} already being worked on.`);
  return parts.join(' ') || 'Nothing was started.';
}
