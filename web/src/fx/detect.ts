// Trigger logic for every animation: compares two store states and returns the live changes worth
// showing. Pure and deterministic, so it is fully unit-tested.
//
// RULES (see tests/fx-detect.test.ts):
// - No baseline means no events: prev.ready is false, or next.snapshotSeq !== prev.snapshotSeq (a snapshot
//   after load or reconnect replaces everything, so it is a new baseline and never a change), or
//   next.bootId !== prev.bootId, or nowMs < quietUntil (just reconnected: replayed events are history).
// - Runs: run.started fires once per run, the first time it is seen past the queue (a new run that is not
//   queued, or a known run that leaves queued). Moving from starting to working does not fire it again.
//   currentStep/stepCount change while live -> run.step (label = currentStep). Status into done ->
//   run.done; into failed/interrupted -> run.failed {stopped:false}; into stopped -> run.failed
//   {stopped:true}. Runs whose endedAt is older than 20 s before nowMs are stale history and are ignored.
// - Keep-working sessions (one Run holds every turn): a turn ending in idle, and parked, are calm: no run.done and
//   no run.step. goalDoneAt newly set on a known run -> one run.done (toast "<Agent> finished the goal: <title>").
//   The bus has no run.parked or run.resumed event (fx/bus.ts is not detect.ts's file), so those stay silent.
// - Needs: a pending need new to next -> need.raised. A need leaving pending -> need.decided with outcome
//   allowed, denied, expired or dismissed. When the pending count goes from above 0 to 0 because of
//   decisions in this diff -> needs.cleared (after the need.decided events).
// - Tasks: a task id new to next -> task.created; status changed -> task.moved {from,to}; agentId newly
//   set or changed -> task.assigned. A bulk change (more than BULK_TASK_EVENTS task events at once) is a
//   tracker sync, not the owner's work, so it is dropped.
// - Agents: an agent id new to next -> agent.added.
// - Triage: triageRunning false -> true -> triage.started; true -> false -> triage.done when the run ended with a
//   new briefing (triageOk), otherwise triage.failed (the scan ends, the Today cards are never dealt).
// - Order inside one diff: agent, task, run.started, run.step, need.raised, need.decided, needs.cleared,
//   run.done/run.failed, triage. Never two events of the same type for the same id in one diff.
import type { AgentDef, NeedItem, Run, Task } from '../../../shared/types.ts';
import type { FxEvent } from './bus.ts';

export interface FxState {
  ready: boolean;
  connected: boolean;
  bootId?: string;
  /** Increments on every snapshot the store applies (store.ts). */
  snapshotSeq: number;
  agents: readonly AgentDef[];
  runs: readonly Run[];
  needs: readonly NeedItem[];
  tasks: readonly Task[];
  triageRunning: boolean;
  /** True when the last triage run ended with a new briefing; false when it failed. Read when triageRunning falls. */
  triageOk: boolean;
}

export const EMPTY_FX_STATE: FxState = {
  ready: false,
  connected: false,
  snapshotSeq: 0,
  agents: [],
  runs: [],
  needs: [],
  tasks: [],
  triageRunning: false,
  triageOk: true,
};

/** A run that ended longer ago than this is history, not news. */
export const STALE_RUN_MS = 20_000;
/** More task events than this in one diff is a tracker sync, so none of them animate. */
export const BULK_TASK_EVENTS = 12;

const TERMINAL = new Set<string>(['done', 'failed', 'stopped', 'interrupted']);

function stale(run: Run, nowMs: number): boolean {
  if (!run.endedAt) return false;
  const t = Date.parse(run.endedAt);
  return Number.isFinite(t) && nowMs - t > STALE_RUN_MS;
}

function staleGoal(run: Run, nowMs: number): boolean {
  const t = run.goalDoneAt ? Date.parse(run.goalDoneAt) : NaN;
  return Number.isFinite(t) && nowMs - t > STALE_RUN_MS;
}

function byId<T extends { id: string }>(list: readonly T[]): Map<string, T> {
  const m = new Map<string, T>();
  for (const x of list) if (!m.has(x.id)) m.set(x.id, x);
  return m;
}

function endEvent(run: Run): FxEvent | null {
  switch (run.status) {
    case 'done':
      return { type: 'run.done', runId: run.id, agentId: run.agentId, taskId: run.taskId };
    case 'failed':
    case 'interrupted':
      return { type: 'run.failed', runId: run.id, agentId: run.agentId, stopped: false };
    case 'stopped':
      return { type: 'run.failed', runId: run.id, agentId: run.agentId, stopped: true };
    default:
      return null;
  }
}

export function detect(prev: FxState, next: FxState, nowMs: number, quietUntil = 0): FxEvent[] {
  // A baseline is never a change.
  if (!prev.ready || !next.ready) return [];
  if (next.snapshotSeq !== prev.snapshotSeq) return [];
  if (next.bootId !== prev.bootId) return [];
  if (nowMs < quietUntil) return [];

  const agentEvents: FxEvent[] = [];
  const taskEvents: FxEvent[] = [];
  const started: FxEvent[] = [];
  const steps: FxEvent[] = [];
  const raised: FxEvent[] = [];
  const decided: FxEvent[] = [];
  const cleared: FxEvent[] = [];
  const ended: FxEvent[] = [];
  const triage: FxEvent[] = [];

  // Agents
  if (next.agents !== prev.agents) {
    const known = byId(prev.agents);
    const seen = new Set<string>();
    for (const a of next.agents) {
      if (known.has(a.id) || seen.has(a.id)) continue;
      seen.add(a.id);
      agentEvents.push({ type: 'agent.added', agentId: a.id });
    }
  }

  // Tasks
  if (next.tasks !== prev.tasks) {
    const known = byId(prev.tasks);
    const seen = new Set<string>();
    for (const t of next.tasks) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      const before = known.get(t.id);
      if (!before) {
        taskEvents.push({ type: 'task.created', taskId: t.id });
        if (t.agentId) taskEvents.push({ type: 'task.assigned', taskId: t.id, agentId: t.agentId });
        continue;
      }
      if (before.status !== t.status) {
        taskEvents.push({ type: 'task.moved', taskId: t.id, from: String(before.status), to: String(t.status) });
      }
      if (t.agentId && t.agentId !== before.agentId) {
        taskEvents.push({ type: 'task.assigned', taskId: t.id, agentId: t.agentId });
      }
    }
    if (taskEvents.length > BULK_TASK_EVENTS) taskEvents.length = 0;
  }

  // Runs
  if (next.runs !== prev.runs) {
    const known = byId(prev.runs);
    const seen = new Set<string>();
    for (const r of next.runs) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      const before = known.get(r.id);
      const terminal = TERMINAL.has(r.status);
      if (terminal && stale(r, nowMs)) continue;

      if (!before) {
        if (r.status !== 'queued') {
          started.push({ type: 'run.started', runId: r.id, agentId: r.agentId, taskId: r.taskId, origin: r.origin });
        }
        if (terminal) {
          const e = endEvent(r);
          if (e) ended.push(e);
        }
        continue;
      }

      if (before.status === 'queued' && r.status !== 'queued') {
        started.push({ type: 'run.started', runId: r.id, agentId: r.agentId, taskId: r.taskId, origin: r.origin });
      }
      // A resting (idle) or parked session is calm: no step flicker, and no run.done when a turn ends in idle.
      const resting = r.status === 'idle' || r.status === 'parked';
      if (!terminal && !resting && (r.currentStep !== before.currentStep || r.stepCount !== before.stepCount) && r.currentStep) {
        steps.push({ type: 'run.step', runId: r.id, agentId: r.agentId, label: r.currentStep });
      }
      if (!TERMINAL.has(before.status) && terminal) {
        const e = endEvent(r);
        if (e) ended.push(e);
      } else if (!terminal && r.keepWorking && r.goalDoneAt && !before.goalDoneAt && !staleGoal(r, nowMs)) {
        // A keep-working session reported its goal done: its one celebration (it stays open, so no status changed).
        ended.push({ type: 'run.done', runId: r.id, agentId: r.agentId, taskId: r.taskId });
      }
    }
  }

  // Needs
  if (next.needs !== prev.needs) {
    const known = byId(prev.needs);
    const seen = new Set<string>();
    let decisions = 0;
    for (const n of next.needs) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      const before = known.get(n.id);
      if (!before) {
        if (n.status === 'pending') raised.push({ type: 'need.raised', needId: n.id, agentId: n.agentId, needKind: n.kind });
        continue;
      }
      if (before.status === 'pending' && n.status !== 'pending') {
        decisions++;
        decided.push({ type: 'need.decided', needId: n.id, agentId: n.agentId, outcome: n.status });
      } else if (before.status !== 'pending' && n.status === 'pending') {
        raised.push({ type: 'need.raised', needId: n.id, agentId: n.agentId, needKind: n.kind });
      }
    }
    const pendingBefore = prev.needs.filter((n) => n.status === 'pending').length;
    const pendingAfter = next.needs.filter((n) => n.status === 'pending').length;
    if (decisions > 0 && pendingBefore > 0 && pendingAfter === 0) cleared.push({ type: 'needs.cleared' });
  }

  // Triage
  if (!prev.triageRunning && next.triageRunning) triage.push({ type: 'triage.started' });
  else if (prev.triageRunning && !next.triageRunning) triage.push({ type: next.triageOk ? 'triage.done' : 'triage.failed' });

  return [...agentEvents, ...taskEvents, ...started, ...steps, ...raised, ...decided, ...cleared, ...ended, ...triage];
}

/** The toast for a live run ending, or null (a run the owner stopped gets none). */
export interface RunToast {
  level: 'success' | 'error';
  text: string;
}

export function runToasts(events: readonly FxEvent[], state: Pick<FxState, 'agents' | 'runs'>): RunToast[] {
  const out: RunToast[] = [];
  for (const e of events) {
    if (e.type !== 'run.done' && e.type !== 'run.failed') continue;
    if (e.type === 'run.failed' && e.stopped) continue;
    const agent = state.agents.find((a) => a.id === e.agentId);
    const run = state.runs.find((r) => r.id === e.runId);
    const who = agent?.name || e.agentId;
    const title = (run?.title ?? '').trim().replace(/[.\s]+$/, '');
    if (e.type === 'run.done' && run?.keepWorking && run.status !== 'done') {
      // A session reached its goal; the session itself stays open.
      out.push({ level: 'success', text: title ? `${who} finished the goal: ${title}.` : `${who} finished the goal.` });
    } else if (e.type === 'run.done') out.push({ level: 'success', text: title ? `${who} finished: ${title}.` : `${who} finished.` });
    else out.push({ level: 'error', text: title ? `${who} stopped with an error: ${title}.` : `${who} stopped with an error.` });
  }
  return out;
}
