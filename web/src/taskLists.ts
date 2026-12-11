// The task lists the person set (statuses with a role, priorities, categories) as the web app sees them, plus the
// small shared pieces the Tasks view, the editor and Settings all use: the colour of a status role, finding a task's
// status in the list, whether Notion is connected, and the polite announcements for screen readers.
import { useMemo, useSyncExternalStore } from 'react';
import { DEFAULT_TASK_CATEGORIES, DEFAULT_TASK_PRIORITIES, DEFAULT_TASK_STATUSES, findStatus } from '../../shared/tasks.ts';
import type { StatusRole, Task, TaskOption, TaskStatusDef } from '../../shared/types.ts';
import { useDashed } from './store.ts';

export interface TaskLists {
  statuses: TaskStatusDef[];
  priorities: TaskOption[];
  categories: TaskOption[];
}

export function useTaskLists(): TaskLists {
  const s = useDashed((st) => st.settings?.taskStatuses);
  const p = useDashed((st) => st.settings?.taskPriorities);
  const c = useDashed((st) => st.settings?.taskCategories);
  return useMemo(() => ({ statuses: s?.length ? s : DEFAULT_TASK_STATUSES, priorities: p ?? DEFAULT_TASK_PRIORITIES, categories: c ?? DEFAULT_TASK_CATEGORIES }), [s, p, c]);
}

/** Colour only where it means something: live work is green, waiting is amber, the rest are quiet. */
export const ROLE_COLOR: Record<StatusRole, string> = {
  todo: 'var(--ink-4)',
  active: 'var(--live)',
  waiting: 'var(--amber)',
  done: 'var(--ink-3)',
  parked: 'var(--ink-3)',
};

/** The status of a task in the person's list, by id first and then by name. */
export const statusOf = (task: Pick<Task, 'status' | 'statusId'>, statuses: readonly TaskStatusDef[]): TaskStatusDef | undefined =>
  findStatus(statuses, { id: task.statusId, label: task.status });

/**
 * True when Notion is connected to a source (a token and a chosen data source). Everything that mentions Notion in the
 * Tasks view is gated on this, so a person who never connects Notion never reads the word.
 */
export function useNotionLinked(): boolean {
  const state = useDashed((s) => s.status?.notion?.state);
  return state !== undefined && state !== 'no_token' && state !== 'not_configured';
}

// ---------------------------------------------------------------- announcements

let message = '';
let tick = 0;
const listeners = new Set<() => void>();

/** Says something politely to screen readers (a drag picked up, a task moved). The Tasks view renders the live region. */
export function announce(text: string): void {
  // Alternating a trailing space makes a repeated sentence read again.
  tick += 1;
  message = tick % 2 ? text : `${text} `;
  for (const l of listeners) l();
}

export function useAnnouncement(): string {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => message,
    () => '',
  );
}

/** Puts focus back on the control that opened a dialog, found by its data-focus-key. */
export function focusKey(key: string): boolean {
  const el = document.querySelector<HTMLElement>(`[data-focus-key="${key.replace(/"/g, '')}"]`);
  if (!el) return false;
  el.focus({ preventScroll: true });
  return true;
}
