// "Preview animations": a 30 second client-only showcase of the whole choreography (
// "Preview"). It emits bus events with { preview: true } and drives figure states on the floor through
// usePreviewFigures(); it never creates tasks or runs, never calls the server and never writes to the
// store. Every id it invents (task, run, need) starts with "preview:". The agents are real ones read from
// the store, so the figures on the floor are the ones the owner knows.
//
// Reduced motion: the Preview still plays; the effects themselves turn flights into cross-fades.
import { useSyncExternalStore } from 'react';
import { figureFor, type FigureView } from '../../../shared/figure.ts';
import type { AgentDef, NeedItem, Run } from '../../../shared/types.ts';
import { useDashed } from '../store.ts';
import { anchorRect } from './anchors.ts';
import { fx, type FxEvent } from './bus.ts';

/** Total length of the showcase. */
export const PREVIEW_MS = 30_000;

export const PREVIEW_TASK_ID = 'preview:task-1';
export const PREVIEW_RUN_A = 'preview:run-1';
export const PREVIEW_RUN_B = 'preview:run-2';
export const PREVIEW_RUN_C = 'preview:run-3';
export const PREVIEW_NEED_A = 'preview:need-1';
export const PREVIEW_NEED_B = 'preview:need-2';
/** Fallback agent id when the store has no agents at all. */
export const PREVIEW_NO_AGENT = 'preview:agent';

/** Where the sample card is in its lifecycle; the card in PreviewBar shows this. */
export type PreviewStage = 'created' | 'moved' | 'assigned' | 'working' | 'needs_you' | 'done';

export interface PreviewCard {
  stage: PreviewStage;
  taskId: string;
  title: string;
  /** The agent the card is assigned to (a real agent id), once assigned. */
  agentId?: string;
  /** Bubble text: the current step, or why it needs the owner. */
  label?: string;
  /** Bumped on every change, so the card can replay a one-shot effect. */
  tick: number;
}

const EMPTY: ReadonlyMap<string, FigureView> = new Map();
const listeners = new Set<() => void>();
let active = false;
let figures: ReadonlyMap<string, FigureView> = EMPTY;
let card: PreviewCard | null = null;
let timers: ReturnType<typeof setTimeout>[] = [];
let tick = 0;
/** True between an emitted triage.started and its triage.done, so a stop in between can close the scan. */
let triageOpen = false;

function notify(): void {
  for (const l of [...listeners]) {
    try {
      l();
    } catch {
      // a broken listener must not stop the others
    }
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

// ---------------------------------------------------------------- agents

interface PreviewAgents {
  /** Does the first run: gets the task, is allowed to go on, finishes. */
  worker: string;
  /** Has a run that is denied and ends with an error. */
  failing: string;
  /** Works alongside the others (a third hologram on the floor) and finishes. Equals another pick when there are few agents. */
  helper: string;
  /** The Chief of Staff: runs the triage. */
  chief: string;
}

const PREFERRED = ['chief-of-staff', 'researcher', 'reviewer', 'tester'];

/**
 * Real agent ids for the figures: the preferred four when they exist, otherwise the first agents. Agents that
 * are busy for real (working, waiting on the owner, queued, or showing a result) come last, so the showcase only
 * overwrites a real figure when there are not enough idle agents.
 */
export function pickPreviewAgents(ids: readonly string[], busy: ReadonlySet<string> = new Set()): PreviewAgents {
  const have = new Set(ids);
  const preferred = PREFERRED.filter((id) => have.has(id));
  const rest = ids.filter((id) => !PREFERRED.includes(id));
  const ordered = [...new Set([...preferred, ...rest])];
  const picks = [...ordered.filter((id) => !busy.has(id)), ...ordered.filter((id) => busy.has(id))].slice(0, 4);
  const chief = picks.includes('chief-of-staff') ? 'chief-of-staff' : (picks[0] ?? PREVIEW_NO_AGENT);
  const others = picks.filter((id) => id !== chief);
  const worker = others[0] ?? chief;
  const failing = others[1] ?? worker;
  const helper = others[2] ?? failing;
  return { worker, failing, helper, chief };
}

// ---------------------------------------------------------------- state helpers

function setFigure(agentId: string, state: FigureView['state'], label?: string, runId?: string): void {
  if (!active || agentId === PREVIEW_NO_AGENT) return;
  const next = new Map(figures);
  next.set(agentId, { agentId, state, label, runId, since: new Date().toISOString(), sessions: [] });
  figures = next;
  notify();
}

function setCard(patch: Partial<PreviewCard> & { stage: PreviewStage }): void {
  if (!active || !card) return;
  card = { ...card, ...patch, tick: ++tick };
  notify();
}

function emit(event: FxEvent): void {
  if (!active) return;
  if (event.type === 'triage.started') triageOpen = true;
  else if (event.type === 'triage.done' || event.type === 'triage.failed') triageOpen = false;
  fx.emit(event, { preview: true });
}

/** Tell the effect layer where a relay should leave from: the sample card, standing in for a clicked one. */
function markCard(keys: string[]): void {
  const r = anchorRect('preview:card');
  if (!r) return;
  for (const k of keys) fx.markSource(k, r);
}

// ---------------------------------------------------------------- the timeline

interface Step {
  /** Milliseconds from the start. */
  at: number;
  run: (a: PreviewAgents) => void;
}

/** The showcase, in choreography order. Exported so tests can read the order and length. */
export const PREVIEW_STEPS: readonly Step[] = [
  // The worker's task arrives, moves and is assigned (the sample card).
  {
    at: 400,
    run: () => {
      card = { stage: 'created', taskId: PREVIEW_TASK_ID, title: 'Sample task: review this week', tick: ++tick };
      notify();
      emit({ type: 'task.created', taskId: PREVIEW_TASK_ID });
    },
  },
  {
    at: 1_600,
    run: () => {
      setCard({ stage: 'moved' });
      emit({ type: 'task.moved', taskId: PREVIEW_TASK_ID, from: 'Not Started', to: 'In Progress' });
    },
  },
  {
    at: 2_600,
    run: (a) => {
      setCard({ stage: 'assigned', agentId: a.worker });
      emit({ type: 'task.assigned', taskId: PREVIEW_TASK_ID, agentId: a.worker });
    },
  },
  // The owner starts it: the relay leaves the card and the worker walks to its desk (about four seconds).
  {
    at: 3_800,
    run: (a) => {
      markCard([`task:${PREVIEW_TASK_ID}`, `run:${PREVIEW_RUN_A}`, `agent:${a.worker}`]);
      setCard({ stage: 'working', label: 'Starting' });
      setFigure(a.worker, 'working', 'Starting', PREVIEW_RUN_A);
      emit({ type: 'run.started', runId: PREVIEW_RUN_A, agentId: a.worker, taskId: PREVIEW_TASK_ID, origin: 'manual' });
    },
  },
  {
    at: 5_400,
    run: (a) => {
      setCard({ stage: 'working', label: 'Reading the task list' });
      setFigure(a.worker, 'working', 'Reading the task list', PREVIEW_RUN_A);
      emit({ type: 'run.step', runId: PREVIEW_RUN_A, agentId: a.worker, label: 'Reading the task list' });
    },
  },
  // The Chief sends a second agent to work alongside: a second hologram rises when it arrives.
  {
    at: 6_200,
    run: (a) => {
      if (!distinct(a.helper, a)) return;
      setFigure(a.helper, 'working', 'Running the checks', PREVIEW_RUN_C);
      emit({ type: 'run.started', runId: PREVIEW_RUN_C, agentId: a.helper, origin: 'chief' });
    },
  },
  {
    at: 7_400,
    run: (a) => {
      setCard({ stage: 'working', label: 'Checking what is overdue' });
      setFigure(a.worker, 'working', 'Checking what is overdue', PREVIEW_RUN_A);
      emit({ type: 'run.step', runId: PREVIEW_RUN_A, agentId: a.worker, label: 'Checking what is overdue' });
    },
  },
  // And a third, which will later be refused and fail.
  {
    at: 8_600,
    run: (a) => {
      setFigure(a.failing, 'working', 'Looking through the folder', PREVIEW_RUN_B);
      emit({ type: 'run.started', runId: PREVIEW_RUN_B, agentId: a.failing, origin: 'chief' });
    },
  },
  {
    at: 9_600,
    run: (a) => {
      if (!distinct(a.helper, a)) return;
      setFigure(a.helper, 'working', 'Checking the booking flow', PREVIEW_RUN_C);
      emit({ type: 'run.step', runId: PREVIEW_RUN_C, agentId: a.helper, label: 'Checking the booking flow' });
    },
  },
  // The worker needs the owner: it walks to the approvals desk and raises a hand.
  {
    at: 10_600,
    run: (a) => {
      setCard({ stage: 'needs_you', label: 'Wants your approval' });
      setFigure(a.worker, 'needs_you', 'Wants your approval', PREVIEW_RUN_A);
      emit({ type: 'need.raised', needId: PREVIEW_NEED_A, agentId: a.worker, needKind: 'tool' });
    },
  },
  {
    at: 12_800,
    run: (a) => {
      setCard({ stage: 'working', label: 'Writing the summary' });
      setFigure(a.worker, 'working', 'Writing the summary', PREVIEW_RUN_A);
      emit({ type: 'need.decided', needId: PREVIEW_NEED_A, agentId: a.worker, outcome: 'allowed' });
    },
  },
  {
    at: 14_000,
    run: (a) => {
      setFigure(a.failing, 'working', 'Reading the changes', PREVIEW_RUN_B);
      emit({ type: 'run.step', runId: PREVIEW_RUN_B, agentId: a.failing, label: 'Reading the changes' });
    },
  },
  {
    at: 15_200,
    run: (a) => {
      emit({ type: 'run.step', runId: PREVIEW_RUN_A, agentId: a.worker, label: 'Writing the summary' });
    },
  },
  {
    at: 16_400,
    run: (a) => {
      if (!distinct(a.helper, a)) return;
      setFigure(a.helper, 'working', 'All checks pass', PREVIEW_RUN_C);
      emit({ type: 'run.step', runId: PREVIEW_RUN_C, agentId: a.helper, label: 'All checks pass' });
    },
  },
  {
    at: 17_600,
    run: (a) => {
      if (!distinct(a.helper, a)) return;
      setFigure(a.helper, 'done', 'Done', PREVIEW_RUN_C);
      emit({ type: 'run.done', runId: PREVIEW_RUN_C, agentId: a.helper });
    },
  },
  {
    at: 18_800,
    run: (a) => {
      setFigure(a.failing, 'needs_you', 'Wants to change a file', PREVIEW_RUN_B);
      emit({ type: 'need.raised', needId: PREVIEW_NEED_B, agentId: a.failing, needKind: 'diff' });
    },
  },
  // The sample task finishes: the card ticks and the worker cheers at its desk.
  {
    at: 19_800,
    run: (a) => {
      setCard({ stage: 'done', label: 'Done' });
      setFigure(a.worker, 'done', 'Done', PREVIEW_RUN_A);
      emit({ type: 'run.done', runId: PREVIEW_RUN_A, agentId: a.worker, taskId: PREVIEW_TASK_ID });
    },
  },
  {
    at: 21_000,
    run: (a) => {
      setFigure(a.failing, 'working', 'Carrying on without it', PREVIEW_RUN_B);
      emit({ type: 'need.decided', needId: PREVIEW_NEED_B, agentId: a.failing, outcome: 'denied' });
    },
  },
  {
    at: 22_200,
    run: (a) => {
      setFigure(a.failing, 'error', 'Stopped with an error', PREVIEW_RUN_B);
      emit({ type: 'run.failed', runId: PREVIEW_RUN_B, agentId: a.failing, stopped: false });
    },
  },
  {
    at: 23_400,
    run: () => {
      emit({ type: 'needs.cleared' });
    },
  },
  {
    at: 24_600,
    run: (a) => {
      setFigure(a.chief, 'working', 'Reading the task wall');
      emit({ type: 'triage.started' });
    },
  },
  {
    at: 27_600,
    run: (a) => {
      setFigure(a.chief, 'idle');
      emit({ type: 'triage.done' });
    },
  },
  {
    at: PREVIEW_MS,
    run: () => stopPreview(),
  },
];

/**
 * The helper only plays when it is a separate agent, so one figure never gets two scripts. With no agents
 * at all every pick is PREVIEW_NO_AGENT: the events still play (no figure is touched), as for the others.
 */
function distinct(id: string, a: PreviewAgents): boolean {
  if (id === PREVIEW_NO_AGENT) return true;
  return id !== a.worker && id !== a.failing && id !== a.chief;
}

// ---------------------------------------------------------------- public API

function clearTimers(): void {
  for (const t of timers) clearTimeout(t);
  timers = [];
}

/** Plays the showcase once. A preview already playing is cancelled first. */
export function startPreview(): void {
  stopPreview();
  active = true;
  figures = EMPTY;
  card = null;
  triageOpen = false;
  let agents: PreviewAgents;
  try {
    const st = useDashed.getState();
    agents = pickPreviewAgents(
      st.agents.map((a) => a.id),
      busyAgentIds(st.agents, st.runs, st.needs),
    );
  } catch {
    agents = pickPreviewAgents([]);
  }
  for (const step of PREVIEW_STEPS) {
    timers.push(
      setTimeout(() => {
        if (!active) return;
        try {
          step.run(agents);
        } catch (err) {
          console.warn('Dashed: a Preview step failed and was skipped.', err);
        }
      }, step.at),
    );
  }
  notify();
}

/** Ids of agents whose real figure is not idle right now (the same rule the floor uses). */
export function busyAgentIds(agents: readonly AgentDef[], runs: readonly Run[], needs: readonly NeedItem[]): Set<string> {
  const out = new Set<string>();
  const now = Date.now();
  for (const a of agents) if (figureFor(a, runs as Run[], needs as NeedItem[], now).state !== 'idle') out.add(a.id);
  return out;
}

export function stopPreview(): void {
  clearTimers();
  if (triageOpen && active) {
    // Stopped mid-triage: close the scan the Preview opened, or the 3D floor keeps sweeping with nothing running.
    triageOpen = false;
    fx.emit({ type: 'triage.done' }, { preview: true });
  }
  triageOpen = false;
  const was = active || figures.size > 0 || card !== null;
  active = false;
  figures = EMPTY;
  card = null;
  if (was) notify();
}

export function isPreviewActive(): boolean {
  return active;
}

/** Non-hook readers, for tests and for code outside React. */
export function getPreviewFigures(): ReadonlyMap<string, FigureView> {
  return figures;
}

export function getPreviewCard(): PreviewCard | null {
  return card;
}

export function usePreviewActive(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => active,
    () => false,
  );
}

/** Figure states the Preview wants on the floor (agent id -> view); empty when no preview runs. */
export function usePreviewFigures(): ReadonlyMap<string, FigureView> {
  return useSyncExternalStore(
    subscribe,
    () => figures,
    () => EMPTY,
  );
}

/** The sample task card's lifecycle; null before it appears and when no preview runs. */
export function usePreviewCard(): PreviewCard | null {
  return useSyncExternalStore(
    subscribe,
    () => card,
    () => null,
  );
}
