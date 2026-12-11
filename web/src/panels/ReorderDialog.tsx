// Reorder the agents: the order of the Agents page and of the figures in the studio (the Chief of Staff always stands
// first in the studio). Up and down buttons on every row, or Alt with the arrow keys on a focused row; Save order sends
// it to PUT /api/agents/order, which every open window follows.
import { useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, ListOrdered, X } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import type { AgentDef } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { AgentMark, Button, IconButton, Modal, cx } from '../ui/kit.tsx';
import { FocusScope } from './SkillPicker.tsx';
import './views.css';
import './look.css';

/** Moves the item at `from` by `step` places (clamped). Pure, for the tests. */
export function moveItem<T>(list: readonly T[], from: number, step: number): T[] {
  const to = Math.max(0, Math.min(list.length - 1, from + step));
  if (to === from || from < 0 || from >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function ReorderDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const agents = useDashed((s) => s.agents);
  const [order, setOrder] = useState<AgentDef[]>([]);
  const [moved, setMoved] = useState<string>();
  const [saving, setSaving] = useState(false);
  const list = useRef<HTMLOListElement>(null);

  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOrder(agents);
      setMoved(undefined);
      setSaving(false);
    }
  }

  const changed = order.map((a) => a.id).join('|') !== agents.map((a) => a.id).join('|');

  const move = (i: number, step: number, focusRow = false) => {
    const next = moveItem(order, i, step);
    const id = order[i]?.id;
    setOrder(next);
    setMoved(id);
    // Keep focus on the agent that moved, so the arrows can move it again.
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLElement>(`[data-ro="${id}"]`);
      const target = focusRow ? row : (row?.querySelector<HTMLElement>(step < 0 ? '[data-dir="up"]' : '[data-dir="down"]') ?? row);
      target?.focus();
    });
  };

  const onRowKey = (e: KeyboardEvent<HTMLLIElement>, i: number) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    move(i, e.key === 'ArrowUp' ? -1 : 1, true);
  };

  const save = async () => {
    if (!changed || saving) return;
    setSaving(true);
    const st = useDashed.getState();
    try {
      const ids = order.map((a) => a.id);
      await api.put(path(ROUTES.agentsOrder), { ids });
      st.apply({ t: 'agents.order', ids });
      st.toast('success', 'Saved the new order of your agents.');
      onClose();
    } catch (err) {
      st.toast('error', `Dashed could not save the order. ${errorText(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} label="Reorder agents">
      <FocusScope active={open}>
        <div className="vw-mhead">
          <span className="vw-mhead__icon" aria-hidden>
            <ListOrdered />
          </span>
          <div className="vw-mhead__text">
            <h2>Reorder agents</h2>
            <p>The Agents page and the studio on Home follow this order. The Chief of Staff always stands first in the studio. Alt and the arrow keys move a focused row.</p>
          </div>
          <IconButton icon={X} label="Close" className="vw-mhead__close" onClick={onClose} />
        </div>
        <div className="vw-mbody">
          <ol className="ro-list" ref={list} aria-label="Agents in order">
            {order.map((a, i) => (
              <li
                key={a.id}
                className={cx('ro-row', moved === a.id && 'is-moved')}
                data-ro={a.id}
                tabIndex={-1}
                aria-label={`${a.name}, place ${i + 1} of ${order.length}`}
                onKeyDown={(e) => onRowKey(e, i)}
              >
                <span className="ro-row__n mono">{i + 1}</span>
                <AgentMark agent={a} size={32} />
                <span className="ro-row__name">{a.name}</span>
                <span className="ro-row__btns">
                  <IconButton icon={ArrowUp} label={`Move ${a.name} up`} data-dir="up" disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton icon={ArrowDown} label={`Move ${a.name} down`} data-dir="down" disabled={i === order.length - 1} onClick={() => move(i, 1)} />
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div className="vw-mfoot">
          <span className="vw-spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="accent" loading={saving} disabled={!changed} onClick={save}>
            Save order
          </Button>
        </div>
      </FocusScope>
    </Modal>
  );
}
