// Notices: short messages Dashed keeps in front of the owner until they dismiss them. They survive a restart.
import { randomUUID } from 'node:crypto';
import type { AppNotice, ServerEvent } from '../shared/api.ts';
import type { JsonStore } from './store.ts';

export interface Notices {
  list(): AppNotice[];
  add(n: { kind: AppNotice['kind']; text: string }): AppNotice;
  dismiss(id: string): boolean;
}

const KEEP = 20;

export function createNotices(deps: { store: JsonStore; bus: { emit(e: ServerEvent): void }; log?: { warn(m: string, e?: unknown): void } }): Notices {
  const raw = deps.store.read<unknown>('notices', []);
  let items: AppNotice[] = Array.isArray(raw)
    ? raw.filter((n): n is AppNotice => !!n && typeof n === 'object' && typeof (n as AppNotice).id === 'string' && typeof (n as AppNotice).text === 'string')
    : [];
  const save = (): void => {
    deps.bus.emit({ t: 'notices', notices: items });
    deps.store.write('notices', items).catch((err) => deps.log?.warn('Could not save the notices', err));
  };
  return {
    list: () => items,
    add({ kind, text }) {
      const n: AppNotice = { id: randomUUID().slice(0, 8), kind, text, at: new Date().toISOString() };
      items = [n, ...items].slice(0, KEEP);
      save();
      return n;
    },
    dismiss(id) {
      const next = items.filter((n) => n.id !== id);
      if (next.length === items.length) return false;
      items = next;
      save();
      return true;
    },
  };
}
