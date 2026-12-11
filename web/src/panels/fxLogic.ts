// Pure helpers behind the task, run and step animations. Nothing here touches React
// or the DOM, so node:test covers it (tests/fx-panels.test.ts).
import type { RunStatus } from '../../../shared/types.ts';

// ---------------------------------------------------------------- one-shot counts

/** A copy of `prev` with the count for `id` raised by one. */
export function bumpCount(prev: ReadonlyMap<string, number>, id: string): ReadonlyMap<string, number> {
  const next = new Map(prev);
  next.set(id, (prev.get(id) ?? 0) + 1);
  return next;
}

/** A copy of `prev` without `id`; the same map when `id` is not there, so React skips the render. */
export function dropCount(prev: ReadonlyMap<string, number>, id: string): ReadonlyMap<string, number> {
  if (!prev.has(id)) return prev;
  const next = new Map(prev);
  next.delete(id);
  return next;
}

// ---------------------------------------------------------------- optimistic task updates

/**
 * Splits a task change into what may show at once and what waits for the server. A task that gets an
 * agent is celebrated (ring, glance) the moment the store sees it, so setting an agent waits for the
 * confirmed task: a refused change then never celebrates and has nothing to undo. Clearing an agent,
 * and every other field, still shows at once.
 */
export function splitOptimistic<T extends { agentId?: unknown }>(optimistic: T): { now: Partial<T>; held: Partial<T> } {
  if (!('agentId' in optimistic) || !optimistic.agentId) return { now: { ...optimistic }, held: {} };
  const { agentId, ...rest } = optimistic;
  return { now: rest as unknown as Partial<T>, held: { agentId } as unknown as Partial<T> };
}

// ---------------------------------------------------------------- the run drawer's ending

export type RunEndKind = 'done' | 'failed';

/**
 * What the open drawer may celebrate. `kind` comes only from a live bus event for this run (never from
 * a store diff, which a snapshot or reconnect also produces); it counts only while the run's status
 * still matches it.
 */
export function endedFor(kind: RunEndKind | null, status: RunStatus): RunStatus | null {
  if (kind === 'done' && status === 'done') return 'done';
  if (kind === 'failed' && (status === 'failed' || status === 'interrupted')) return status;
  return null;
}

// ---------------------------------------------------------------- focus after a callout goes

export type FocusTarget = 'callout' | 'drawer' | null;

/**
 * Where focus should go when pending callouts change. Only when one went away and focus was lost
 * (it fell to the page body): the next callout when one remains, else the drawer itself.
 */
export function focusAfterRemoval(prevIds: readonly string[], nextIds: readonly string[], focusLost: boolean): FocusTarget {
  if (!focusLost) return null;
  const now = new Set(nextIds);
  if (!prevIds.some((id) => !now.has(id))) return null;
  return nextIds.length ? 'callout' : 'drawer';
}

// ---------------------------------------------------------------- the step list

/** The last steps that may play an entrance when a long run opens; older ones are simply there. */
export const STEP_ANIM_WINDOW = 30;

export interface StepAnchor {
  /** Newest step when the list first filled: later steps are arrivals. */
  base: number;
  /** Oldest step of the history window that still gets the gentle rise. */
  floor: number;
}

export type StepMode = 'arrive' | 'rise' | 'none';

export function stepAnchor(steps: readonly { seq: number }[], windowSize = STEP_ANIM_WINDOW): StepAnchor | null {
  if (!steps.length) return null;
  return { base: steps[steps.length - 1].seq, floor: steps[Math.max(0, steps.length - windowSize)].seq };
}

/** How one step enters: arrivals slide in, the newest history rises, older history does not animate. */
export function stepMode(seq: number, anchor: StepAnchor): StepMode {
  if (seq > anchor.base) return 'arrive';
  return seq >= anchor.floor ? 'rise' : 'none';
}
