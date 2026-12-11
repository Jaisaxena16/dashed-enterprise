// The lane model behind the mission control wall: a pure function from the live data (agents, runs, dispatch jobs,
// Needs you items and run steps) to lanes and capsules. It draws nothing and touches no store, so every rule that
// decides what the owner sees (which lane, which zone, which state, in which order, who may be moved) is tested on its own.
import type { AgentDef, DispatchJob, NeedItem, Run, RunStep } from '../../../shared/types.ts';
import { ERROR_HOLD_MS } from '../../../shared/figure.ts';

export const CHIEF_ID = 'chief-of-staff';

// ---------------------------------------------------------------- stops along a lane

/** The five stops a lane shows, in the order work usually moves through them. */
export const STOP_IDS = ['reading', 'searching', 'writing', 'testing', 'replying'] as const;
export type StopId = (typeof STOP_IDS)[number];
export const STOP_LABEL: Record<StopId, string> = {
  reading: 'Reading',
  searching: 'Searching',
  writing: 'Writing',
  testing: 'Testing',
  replying: 'Replying',
};

/** Which stop a step belongs to, from the plain-English label the runner writes (describeTool in server/agents/runner.ts). */
export function stopForStep(step: { label?: string; kind?: string }): StopId | undefined {
  const label = (step.label ?? '').trim();
  if (/^Waiting for you/i.test(label)) return undefined; // the signal shows that, not a stop
  if (step.kind === 'say' || step.kind === 'result') return 'replying';
  if (!label) return undefined;
  if (/^(Reporting|Asking you|You:)/i.test(label)) return 'replying';
  if (/^(Searching|Looking for|Looking up)/i.test(label)) return 'searching';
  if (/^(Writing|Editing|Updating its plan|Saving)/i.test(label)) return 'writing';
  if (/^Running\b/i.test(label) || /\b(tests?|validate|validation|lint|typecheck|build)\b/i.test(label)) return 'testing';
  if (/^(Reading|Listing|Opening|Checking|Using skill|Notion:|Browser:|Stopping)/i.test(label)) return 'reading';
  return undefined;
}

export interface Progress {
  /** The stop the run is at now (the capsule sits here and pulses). */
  current?: StopId;
  /** Stops that have lit: every one it has visited, or, when its steps are not loaded, every one up to the current stop. */
  lit: StopId[];
}

/** Progress from the run's steps; falls back to its current step text when the steps are not in the browser. */
export function progressFor(run: Pick<Run, 'currentStep'>, steps?: readonly RunStep[]): Progress {
  const visited = new Set<StopId>();
  let current: StopId | undefined;
  for (const s of steps ?? []) {
    const stop = stopForStep(s);
    if (!stop) continue;
    visited.add(stop);
    current = stop;
  }
  if (!current && run.currentStep) {
    current = stopForStep({ label: run.currentStep });
    if (current) {
      // Only the current step is known: assume the usual order, so the stops before it read as passed.
      for (const id of STOP_IDS.slice(0, STOP_IDS.indexOf(current) + 1)) visited.add(id);
    }
  }
  return { current, lit: STOP_IDS.filter((id) => visited.has(id)) };
}

// ---------------------------------------------------------------- capsules and lanes

/**
 * queued: a job waiting for a place (it can be moved). waiting: a job waiting on another job. hold: a job that waits for the owner
 * (a proposal, or the job before it failed). running: on its way along the lane. needs: stopped at the amber signal.
 * done: settled into Today. failed: stopped with an error, resting at the end of its lane for a while.
 */
export type CapsuleState = 'queued' | 'waiting' | 'hold' | 'running' | 'needs' | 'done' | 'failed';
export type Zone = 'queue' | 'track' | 'today';

export interface Capsule {
  /** The job id when the work came from a dispatch job (so one capsule follows it from queue to done), else the run id. */
  key: string;
  jobId?: string;
  runId?: string;
  agentId: string;
  title: string;
  /** Four characters of the id, shown tiny in Mono. */
  tag: string;
  state: CapsuleState;
  zone: Zone;
  /** The stop it sits at (track zone). */
  stop?: StopId;
  lit: StopId[];
  /** The pending Needs you item it belongs to, when it has one. */
  needId?: string;
  /** Position in its lane's queue, 0 at the front (queue zone only). */
  queueIndex: number;
  /** Row in its lane (track zone: each running capsule has its own row). */
  row: number;
  /** Keys of the capsules it waits for (the dotted connector). */
  afterKeys: string[];
  /** A short sentence: why it waits, what it is doing, why it stopped. */
  blurb: string;
  /** Moves: only a job that has not started. */
  canReassign: boolean;
  canPromote: boolean;
  canStartNow: boolean;
  /** Running capsules cannot be dragged, but their work can be handed on as a new job. */
  canHand: boolean;
  /** Sort time for stable order (ms). */
  at: number;
}

export interface Lane {
  agentId: string;
  name: string;
  color: string;
  isChief: boolean;
  /** Full height: anything queued, running, waiting for the owner or recently failed. */
  busy: boolean;
  /** Track rows: one per running or failed capsule, at least one. */
  rows: number;
  queue: Capsule[];
  active: Capsule[];
  failed: Capsule[];
  /** Something in this lane is waiting for the owner (a question, an approval or a proposal). */
  needs: boolean;
  /** Sessions open but resting (between turns or parked): a quiet count on the label, not a capsule. */
  resting: number;
}

export interface Connector {
  from: string;
  to: string;
}

export interface Board {
  lanes: Lane[];
  today: Capsule[];
  /** Everything finished today (the day counter), not only those shown in the stack. */
  doneToday: number;
  capsules: Capsule[];
  connectors: Connector[];
}

export interface BoardInput {
  agents: readonly AgentDef[];
  runs: readonly Run[];
  jobs: readonly DispatchJob[];
  needs: readonly NeedItem[];
  steps: Readonly<Record<string, readonly RunStep[]>>;
  now: number;
}

const ACTIVE_STATUSES = new Set(['starting', 'working', 'waiting']);
const RESTING_STATUSES = new Set(['idle', 'parked']);
const RUN_NEED_KINDS = new Set(['tool', 'diff', 'reply']);
const MOVABLE_JOB = new Set(['queued', 'waiting']);

const oneLine = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
const ms = (iso: string | undefined): number => (iso ? Date.parse(iso) || 0 : 0);
const tagOf = (id: string): string => id.replace(/[^A-Za-z0-9]/g, '').slice(-4).toLowerCase();

function sameDay(aIso: string | undefined, now: number): boolean {
  if (!aIso) return false;
  const a = new Date(aIso);
  const b = new Date(now);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function runTitle(run: Run): string {
  return oneLine(run.title) || oneLine(run.prompt).slice(0, 80) || 'Untitled work';
}

export function buildBoard(input: BoardInput): Board {
  const { agents, runs, jobs, needs, steps, now } = input;
  const pending = needs.filter((n) => n.status === 'pending');
  const agentIds = new Set(agents.map((a) => a.id));
  const jobByRun = new Map<string, DispatchJob>();
  for (const j of jobs) if (j.runId) jobByRun.set(j.runId, j);

  // The oldest pending need of a run, and the need that belongs to a job.
  const needByRun = new Map<string, NeedItem>();
  for (const n of [...pending].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (n.runId && RUN_NEED_KINDS.has(n.kind) && !needByRun.has(n.runId)) needByRun.set(n.runId, n);
  }
  const needByJob = new Map<string, NeedItem>();
  for (const n of pending) if (n.jobId && !needByJob.has(n.jobId)) needByJob.set(n.jobId, n);

  const all: Capsule[] = [];
  const restingBy = new Map<string, number>();
  const keyOfJob = new Map<string, string>();

  // 1. Runs.
  for (const run of runs) {
    if (!agentIds.has(run.agentId)) continue;
    const job = jobByRun.get(run.id);
    const key = job?.id ?? run.id;
    if (job) keyOfJob.set(job.id, key);
    const need = needByRun.get(run.id);
    const base = {
      key,
      ...(job ? { jobId: job.id } : {}),
      runId: run.id,
      agentId: run.agentId,
      title: job ? oneLine(job.title) || runTitle(run) : runTitle(run),
      tag: tagOf(run.id),
      lit: [] as StopId[],
      queueIndex: 0,
      row: 0,
      afterKeys: [] as string[],
      canReassign: false,
      canPromote: false,
      canStartNow: false,
      canHand: false,
      at: ms(run.createdAt),
    };
    const active = ACTIVE_STATUSES.has(run.status) || !!need;
    if (active) {
      const p = progressFor(run, steps[run.id]);
      all.push({
        ...base,
        state: need || run.status === 'waiting' ? 'needs' : 'running',
        zone: 'track',
        stop: p.current,
        lit: p.lit,
        ...(need ? { needId: need.id } : {}),
        blurb: need ? need.title : oneLine(run.currentStep) || 'Starting',
        canHand: true,
      });
    } else if (run.status === 'queued') {
      all.push({ ...base, state: 'queued', zone: 'queue', blurb: 'Waiting for a free place.', at: ms(run.createdAt) });
    } else if (run.status === 'done' && sameDay(run.endedAt ?? run.createdAt, now)) {
      all.push({ ...base, state: 'done', zone: 'today', blurb: oneLine(run.summary) || 'Finished.', at: ms(run.endedAt ?? run.createdAt) });
    } else if ((run.status === 'failed' || run.status === 'interrupted') && now - ms(run.endedAt ?? run.createdAt) < ERROR_HOLD_MS) {
      all.push({ ...base, state: 'failed', zone: 'track', blurb: oneLine(run.error) || 'It stopped with an error.', at: ms(run.endedAt ?? run.createdAt) });
    } else if (RESTING_STATUSES.has(run.status)) {
      restingBy.set(run.agentId, (restingBy.get(run.agentId) ?? 0) + 1);
    }
  }

  // 2. Jobs that have no run yet: waiting in their agent's queue, or waiting for the owner.
  for (const job of jobs) {
    keyOfJob.set(job.id, job.id);
    if (job.runId) continue; // already a capsule through its run
    if (!agentIds.has(job.agentId)) continue;
    const need = needByJob.get(job.id) ?? (job.needId ? pending.find((n) => n.id === job.needId) : undefined);
    const common = {
      key: job.id,
      jobId: job.id,
      agentId: job.agentId,
      title: oneLine(job.title) || 'Untitled job',
      tag: tagOf(job.id),
      lit: [] as StopId[],
      queueIndex: 0,
      row: 0,
      afterKeys: [] as string[],
      canHand: false,
      at: job.seq,
    };
    if (job.state === 'queued' || job.state === 'waiting') {
      all.push({
        ...common,
        state: job.state,
        zone: 'queue',
        blurb: oneLine(job.why) || (job.state === 'waiting' ? 'Waiting on the job before it.' : 'Waiting for a free place.'),
        canReassign: true,
        canPromote: false, // set below, once the order is known
        canStartNow: job.state === 'queued',
      });
    } else if (job.state === 'proposed' || job.state === 'held') {
      all.push({
        ...common,
        state: 'hold',
        zone: 'queue',
        ...(need ? { needId: need.id } : {}),
        blurb: need?.title ?? (oneLine(job.why) || 'Waiting for you.'),
        canReassign: false,
        canPromote: false,
        canStartNow: false,
      });
    } else if (job.state === 'running') {
      // Handed to the runner but the run has not come back yet: it is already on the lane.
      all.push({ ...common, state: 'running', zone: 'track', blurb: 'Starting', canReassign: false, canPromote: false, canStartNow: false });
    }
  }

  // 3. Connectors: a waiting or held job to the job it waits for, when that job is a capsule on a lane.
  const present = new Set(all.filter((c) => c.zone !== 'today').map((c) => c.key));
  const connectors: Connector[] = [];
  for (const job of jobs) {
    if (!job.after?.length) continue;
    const to = job.id;
    if (!present.has(to)) continue;
    const cap = all.find((c) => c.key === to)!;
    for (const depId of job.after) {
      const from = keyOfJob.get(depId);
      if (from && from !== to && present.has(from)) {
        connectors.push({ from, to });
        cap.afterKeys.push(from);
      }
    }
  }

  // 4. Lanes: the Chief first, then the agents in roster order.
  const ordered = [...agents].sort((a, b) => (a.id === CHIEF_ID ? -1 : b.id === CHIEF_ID ? 1 : 0));
  const built: Lane[] = ordered.map((a) => {
    const mine = all.filter((c) => c.agentId === a.id);
    // Queue: runs the runner already holds first, then jobs by their order (seq), so a promoted job moves to the front.
    const queue = mine
      .filter((c) => c.zone === 'queue')
      .sort((x, y) => (x.runId ? 0 : 1) - (y.runId ? 0 : 1) || x.at - y.at);
    queue.forEach((c, i) => {
      c.queueIndex = i;
    });
    const movable = queue.filter((c) => c.canReassign);
    for (const c of movable) c.canPromote = movable[0] !== c;
    const active = mine.filter((c) => c.zone === 'track' && c.state !== 'failed').sort((x, y) => x.at - y.at || x.key.localeCompare(y.key));
    active.forEach((c, i) => {
      c.row = i;
    });
    const failed = mine.filter((c) => c.state === 'failed').sort((x, y) => y.at - x.at);
    failed.forEach((c, i) => {
      c.row = active.length + i;
    });
    return {
      agentId: a.id,
      name: a.name,
      color: a.color,
      isChief: a.id === CHIEF_ID,
      busy: queue.length + active.length + failed.length > 0,
      rows: Math.max(1, active.length + failed.length),
      needs: mine.some((c) => c.state === 'needs' || c.state === 'hold'),
      queue,
      active,
      failed,
      resting: restingBy.get(a.id) ?? 0,
    };
  });

  // Busy lanes sit under the Chief's line and the quiet ones collapse into a tail below them, so a question that needs the owner is
  // never off screen. Within each group the roster order holds, so a lane only moves when it becomes busy or goes quiet.
  const lanes = [...built.filter((l) => l.isChief), ...built.filter((l) => !l.isChief && l.busy), ...built.filter((l) => !l.isChief && !l.busy)];

  const today = all.filter((c) => c.zone === 'today').sort((x, y) => y.at - x.at);
  return { lanes, today, doneToday: today.length, capsules: all, connectors };
}

// ---------------------------------------------------------------- who may be moved, and where

/** Agents a queued job may be moved to: everyone except the Chief and the agent it is already in. */
export function reassignTargets(agents: readonly AgentDef[], cap: Pick<Capsule, 'agentId' | 'canReassign'>): AgentDef[] {
  if (!cap.canReassign) return [];
  return agents.filter((a) => a.id !== CHIEF_ID && a.id !== cap.agentId);
}

/** Agents the work of a running capsule may be handed to as a new job: everyone except the Chief and its own agent. */
export function handTargets(agents: readonly AgentDef[], cap: Pick<Capsule, 'agentId' | 'canHand'>): AgentDef[] {
  if (!cap.canHand) return [];
  return agents.filter((a) => a.id !== CHIEF_ID && a.id !== cap.agentId);
}

// ---------------------------------------------------------------- keyboard

export interface FocusItem {
  key: string;
  /** Lane index (top to bottom). */
  lane: number;
  /** Horizontal centre. */
  x: number;
}

/**
 * The capsule that arrow keys move to. Left and right stay in the lane, in the order the capsules appear on screen.
 * Up and down go to the nearest capsule (by horizontal position) in the closest lane above or below that has one.
 * Returns the same key when there is nowhere to go.
 */
export function nextFocus(items: readonly FocusItem[], from: string | undefined, dir: 'left' | 'right' | 'up' | 'down'): string | undefined {
  if (!items.length) return undefined;
  const me = items.find((i) => i.key === from);
  if (!me) return [...items].sort((a, b) => a.lane - b.lane || a.x - b.x)[0].key;
  if (dir === 'left' || dir === 'right') {
    const row = items.filter((i) => i.lane === me.lane).sort((a, b) => a.x - b.x || a.key.localeCompare(b.key));
    const at = row.findIndex((i) => i.key === me.key);
    const next = row[at + (dir === 'left' ? -1 : 1)];
    return (next ?? me).key;
  }
  const step = dir === 'up' ? -1 : 1;
  const lanes = [...new Set(items.map((i) => i.lane))].sort((a, b) => a - b);
  const at = lanes.indexOf(me.lane);
  const target = lanes[at + step];
  if (target === undefined) return me.key;
  const row = items.filter((i) => i.lane === target);
  let best = row[0];
  for (const i of row) if (Math.abs(i.x - me.x) < Math.abs(best.x - me.x)) best = i;
  return best.key;
}

/** Tab order is one stop for the whole board (roving): the capsule last focused, else the first in reading order. */
export function tabStop(items: readonly FocusItem[], last: string | undefined): string | undefined {
  if (last && items.some((i) => i.key === last)) return last;
  return [...items].sort((a, b) => a.lane - b.lane || a.x - b.x)[0]?.key;
}

// ---------------------------------------------------------------- the end of the day

/** Every lane is clear: nothing queued, running, waiting for the owner or stopped with an error. */
export function isAllClear(board: Pick<Board, 'capsules'>): boolean {
  return !board.capsules.some((c) => c.zone !== 'today');
}

/** The end-of-day moment shows once a day, only when work has just run out (a live change), and only if something was finished. */
export function shouldShowEndOfDay(args: { wasClear: boolean; isClear: boolean; live: boolean; doneToday: number; lastShownDay?: string; today: string }): boolean {
  return args.live && args.isClear && !args.wasClear && args.doneToday > 0 && args.lastShownDay !== args.today;
}

// ---------------------------------------------------------------- what changed (which capsules travel)

export type RouteKind = 'assign' | 'handoff';
export interface Route {
  /** Changes whenever the capsule has a new journey to play. */
  id: string;
  kind: RouteKind;
  /** For a handoff: the lane the work comes from. */
  fromAgentId?: string;
}

/**
 * Which capsules should travel now: a capsule that was not on the board before comes down from the Chief's line,
 * and a job that has just started after another job finished comes across from that job's lane (a handoff).
 * Nothing travels for the first board after load or a reconnect (`live` false): that is a baseline, never a change.
 */
export function routesFor(prev: ReadonlyMap<string, Pick<Capsule, 'state' | 'agentId'>> | undefined, board: Board, jobs: readonly DispatchJob[], live: boolean, seq: number): Map<string, Route> {
  const out = new Map<string, Route>();
  if (!live || !prev) return out;
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  for (const c of board.capsules) {
    if (c.zone === 'today') continue;
    const before = prev.get(c.key);
    if (!before) {
      out.set(c.key, { id: `${c.key}:${seq}`, kind: 'assign' });
      continue;
    }
    const started = c.zone === 'track' && (before.state === 'queued' || before.state === 'waiting' || before.state === 'hold');
    const job = c.jobId ? jobById.get(c.jobId) : undefined;
    if (started && job?.after?.length) {
      const dep = job.after.map((id) => jobById.get(id)).find((d) => d && d.agentId !== c.agentId);
      if (dep) out.set(c.key, { id: `${c.key}:${seq}`, kind: 'handoff', fromAgentId: dep.agentId });
    }
  }
  return out;
}
