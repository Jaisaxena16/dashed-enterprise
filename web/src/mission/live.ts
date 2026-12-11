// Small shared state between the wall and the rest of Home: the Chief of Staff's narration (the
// last five sentences and the current summary) and a request to bring an agent's card into view. Both live outside React
// so the wall can write and the greeting can read without re-rendering Home.
import { useSyncExternalStore } from 'react';
import type { NarrationLine } from './flow.ts';

export interface NarrationEntry extends NarrationLine {
  id: number;
  at: number;
}

const HISTORY = 5;
let entries: NarrationEntry[] = [];
let summary = 'All quiet. Work will show here when agents start.';
let seq = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
let snap = { entries, summary };

export function pushNarration(lines: readonly NarrationLine[], at = Date.now()): void {
  if (!lines.length) return;
  entries = [...lines.map((l) => ({ ...l, id: ++seq, at })).reverse(), ...entries].slice(0, HISTORY);
  snap = { entries, summary };
  notify();
}

export function setNarrationSummary(text: string): void {
  if (text === summary) return;
  summary = text;
  snap = { entries, summary };
  notify();
}

const read = () => snap;
/** Newest first, at most five, plus the summary of what is happening now. */
export const useNarration = (): { entries: NarrationEntry[]; summary: string } => useSyncExternalStore(subscribe, read, read);

// ---------------------------------------------------------------- bring a card into view

const FOCUS_EVENT = 'dashed:wall-focus';

/** Scrolls the wall to this agent's card and highlights it for a moment (the Chief's id highlights the inbox). */
export function focusAgentCard(agentId: string): void {
  try {
    window.dispatchEvent(new CustomEvent(FOCUS_EVENT, { detail: { agentId } }));
  } catch {
    // no window (tests): nothing to show
  }
}

export function onFocusAgentCard(fn: (agentId: string) => void): () => void {
  const h = (e: Event) => {
    const id = (e as CustomEvent<{ agentId?: string }>).detail?.agentId;
    if (id) fn(id);
  };
  window.addEventListener(FOCUS_EVENT, h);
  return () => window.removeEventListener(FOCUS_EVENT, h);
}

/** For tests. */
export function _resetNarration(): void {
  entries = [];
  summary = 'All quiet. Work will show here when agents start.';
  snap = { entries, summary };
}
