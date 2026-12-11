// The phone layout's pure rules: which widths get the touch shell, the bottom tab bar and its
// More sheet, which tab lights for each page, and the order of the "Who is working" list on Home. No React and no
// store import (only the shared page list), so tests can load it as it is.
import { VIEW_LABELS, type ViewId } from '../../../shared/views.ts';

/** The page names, as the store has them (store.ts View): the one list in shared/views.ts. */
export type PageView = ViewId;

/** Phones: one column, the 2D figures, no 3D studio unless asked for. */
export const PHONE_QUERY = '(max-width: 767.98px)';
/** Phones and portrait tablets: the compact top bar and the bottom tab bar instead of the desktop top bar. */
export const COMPACT_QUERY = '(max-width: 1023.98px)';
/** Matches a coarse pointer (a finger). Used only for touch affordances, never for layout. */
export const TOUCH_QUERY = '(pointer: coarse)';

export type PhoneTab = 'home' | 'tasks' | 'runs' | 'requests' | 'more';

export const PHONE_TABS: readonly { id: PhoneTab; label: string }[] = [
  { id: 'home', label: VIEW_LABELS.home },
  { id: 'tasks', label: VIEW_LABELS.tasks },
  { id: 'runs', label: VIEW_LABELS.runs },
  { id: 'requests', label: VIEW_LABELS.requests },
  { id: 'more', label: 'More' },
];

export type MoreItem =
  | { kind: 'view'; id: string; view: PageView; label: string; hint: string }
  | { kind: 'action'; id: string; action: 'new-agent' | 'new-chain' | 'add-device'; label: string; hint: string };

/** What the More sheet lists, in order. Keyboard shortcuts are left out on purpose: a phone has no keyboard. */
export const MORE_ITEMS: readonly MoreItem[] = [
  { kind: 'view', id: 'agents', view: 'agents', label: VIEW_LABELS.agents, hint: 'Every agent, what each one is doing and its settings' },
  { kind: 'view', id: 'sessions', view: 'sessions', label: VIEW_LABELS.sessions, hint: 'Claude Code sessions open on this computer' },
  { kind: 'view', id: 'settings', view: 'settings', label: VIEW_LABELS.settings, hint: 'Work days, alerts, connections and motion' },
  { kind: 'action', id: 'new-agent', action: 'new-agent', label: 'New agent', hint: 'Make an agent of your own' },
  { kind: 'action', id: 'new-chain', action: 'new-chain', label: 'New chain', hint: 'Hand one piece of work through several agents' },
  { kind: 'action', id: 'add-device', action: 'add-device', label: 'Add a device', hint: 'Let another browser on this computer in with the code it shows' },
];

/** The views the tab bar holds directly; every other page lives under More. */
const DIRECT: ReadonlySet<PageView> = new Set<PageView>(['home', 'tasks', 'runs', 'requests']);

/** Which tab is lit for a page: its own tab, or More for the pages listed in the More sheet. */
export function phoneTabFor(view: PageView): PhoneTab {
  return DIRECT.has(view) ? (view as PhoneTab) : 'more';
}

/** The page a tab opens; More opens the sheet instead, so it has none. */
export function tabTarget(tab: PhoneTab): PageView | undefined {
  return tab === 'more' ? undefined : tab;
}

/** The pages under More, for showing which one is open inside the sheet. */
export const MORE_VIEWS: readonly PageView[] = MORE_ITEMS.flatMap((i) => (i.kind === 'view' ? [i.view] : []));

// ---------------------------------------------------------------- Who is working (Home on a phone)

export type CrewState = 'needs' | 'working' | 'stopped' | 'queued' | 'idle';

/** Needs you first, then working, then stopped, then work waiting to start; free agents go in their own fold. */
const RANK: Record<CrewState, number> = { needs: 0, working: 1, stopped: 2, queued: 3, idle: 4 };

export interface CrewMember {
  agentId: string;
  state: CrewState;
  /** When the work in hand started (ms). The longest running comes first among equals. */
  startedAt?: number;
}

/**
 * Splits the agents into the busy list (needs you, working, stopped, queued, in that order; the longest running first
 * within a state, then the roster order) and the free fold (idle agents, in roster order). Stable: two agents in the
 * same state with no start time keep the roster order, so rows do not jump about on every update.
 */
export function crewGroups<T extends CrewMember>(members: readonly T[]): { busy: T[]; free: T[] } {
  const indexed = members.map((m, i) => ({ m, i }));
  const busy = indexed
    .filter(({ m }) => m.state !== 'idle')
    .sort((a, b) => {
      const r = RANK[a.m.state] - RANK[b.m.state];
      if (r) return r;
      const sa = a.m.startedAt ?? Number.POSITIVE_INFINITY;
      const sb = b.m.startedAt ?? Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
      return a.i - b.i;
    })
    .map(({ m }) => m);
  const free = indexed.filter(({ m }) => m.state === 'idle').map(({ m }) => m);
  return { busy, free };
}

/** "Free (3)": the fold's label. */
export const freeLabel = (n: number): string => `Free (${n})`;

/** Elapsed time for a row: "45 s", "12 min", "2 h 05 min". Empty when there is no start. */
export function elapsedWord(startedAt: number | undefined, now: number): string {
  if (startedAt === undefined || !Number.isFinite(startedAt)) return '';
  const s = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

// ---------------------------------------------------------------- the 3D studio on a phone

const STUDIO_KEY = 'dashed.phone.studio3d';

/** Whether the person turned the 3D studio on for this phone. Off unless they did; storage may be blocked. */
export function readStudio3D(storage: Pick<Storage, 'getItem'> | undefined): boolean {
  try {
    return storage?.getItem(STUDIO_KEY) === '1';
  } catch {
    return false;
  }
}
export function writeStudio3D(storage: Pick<Storage, 'setItem'> | undefined, on: boolean): void {
  try {
    storage?.setItem(STUDIO_KEY, on ? '1' : '0');
  } catch {
    // the choice still holds for this visit
  }
}
