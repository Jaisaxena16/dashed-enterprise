// Which tasks are ticked for a bulk action (the floating bar on the Tasks page). One small store, so a card or a table
// row re-renders only when its own tick changes. The set logic lives in ui/insight.ts, where it is tested.
import { create } from 'zustand';
import { pruneSelected, toggleSelected } from '../ui/insight.ts';

interface TaskSelection {
  ids: ReadonlySet<string>;
  toggle: (id: string) => void;
  clear: () => void;
  /** Drops ids of tasks that are gone (done elsewhere, removed, filtered out of the tracker). */
  prune: (existing: ReadonlySet<string>) => void;
}

export const useTaskSelection = create<TaskSelection>((set, get) => ({
  ids: new Set<string>(),
  toggle: (id) => set({ ids: toggleSelected(get().ids, id) }),
  clear: () => {
    if (get().ids.size) set({ ids: new Set<string>() });
  },
  prune: (existing) => {
    const next = pruneSelected(get().ids, existing);
    if (next !== get().ids) set({ ids: next });
  },
}));
