// Chains on Home: every chain that is a draft, running, paused, waiting for the owner or
// stopped, plus the newest finished ones, as compact rows (name, step x of n, the agent at work, status) with Pause,
// Carry on, Cancel, Start and Delete. Beside it a tray of open tasks: drag one onto a figure to assign it, onto a chain
// row to add it as that chain's last step, or onto New chain to start a chain with it.
import { isDone } from '../../../shared/tasks.ts';
import { useMemo, useState, type DragEvent as ReactDragEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { GripVertical, Link2, Pause, Play, Plus, Search, Trash2, UserPlus, X } from 'lucide-react';
import type { JobChain, Task } from '../../../shared/types.ts';
import { AgentMark, Button, Modal, ModalTitle, cx } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { TASK_DRAG_TYPE, dropTaskOnAgent, hasTaskDrag, jobChainAction, openChainBuilder, setTaskDrag, taskPrompt, useAgentMap, useMediaQuery } from '../hooks.ts';
import { COMPACT_QUERY } from '../phone/nav.ts';
import './chains.css';

const STATUS_WORD: Record<JobChain['status'], string> = {
  draft: 'Draft',
  running: 'Running',
  paused: 'Paused',
  waiting: 'Waits for your OK',
  stopped: 'Stopped',
  done: 'Done',
  cancelled: 'Cancelled',
};
const LIVE: ReadonlySet<JobChain['status']> = new Set(['running', 'paused', 'waiting', 'stopped']);

function ChainRow({ chain, onDropTask }: { chain: JobChain; onDropTask: (chain: JobChain, taskId: string) => void }) {
  const agents = useAgentMap();
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const step = chain.steps[chain.current] ?? chain.steps[0];
  const agent = step ? agents[step.agentId] : undefined;
  const act = async (a: Parameters<typeof jobChainAction>[1]) => {
    setBusy(true);
    await jobChainAction(chain, a);
    setBusy(false);
  };
  const canDrop = chain.status !== 'cancelled';
  return (
    <motion.li
      layout="position"
      className={cx('ch-row', `is-${chain.status}`, over && 'is-drop')}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.14 } }}
      data-chain={chain.id}
      onDragOver={(e: ReactDragEvent) => {
        if (!canDrop || !hasTaskDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
      }}
      onDragLeave={(e: ReactDragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e: ReactDragEvent) => {
        setOver(false);
        const id = e.dataTransfer.getData(TASK_DRAG_TYPE);
        if (!id || !canDrop) return;
        e.preventDefault();
        onDropTask(chain, id);
      }}
    >
      <div className="ch-row__main">
        <span className="ch-row__name">{chain.name}</span>
        <span className="ch-row__meta">
          <span className={cx('ch-pill', `is-${chain.status}`)}>{STATUS_WORD[chain.status]}</span>
          <span className="mono">
            {chain.status === 'draft' ? `${chain.steps.length} ${chain.steps.length === 1 ? 'step' : 'steps'}` : `Step ${Math.min(chain.current + 1, chain.steps.length)} of ${chain.steps.length}`}
          </span>
          {agent && chain.status !== 'done' && chain.status !== 'cancelled' ? (
            <span className="ch-row__who">
              <AgentMark agent={agent} size={20} lamp={false} />
              {agent.name}
            </span>
          ) : null}
        </span>
        <span className="ch-dots" aria-hidden>
          {chain.steps.map((_, i) => (
            <span key={i} className={cx('ch-dot', chain.status !== 'draft' && i < chain.current && 'is-done', chain.status !== 'draft' && i === chain.current && `is-now is-${chain.status}`, chain.status === 'done' && 'is-done')} />
          ))}
        </span>
        {chain.why && chain.status !== 'running' && chain.status !== 'done' ? <span className="ch-row__why">{chain.why}</span> : null}
      </div>
      <div className="ch-row__actions">
        {chain.status === 'draft' ? (
          <>
            <Button size="sm" variant="primary" icon={Play} disabled={busy} onClick={() => void act('start')}>
              Start
            </Button>
            <Button size="sm" variant="ghost" icon={Trash2} disabled={busy} onClick={() => void act('cancel')} aria-label={`Delete the draft ${chain.name}`}>
              Delete
            </Button>
          </>
        ) : LIVE.has(chain.status) ? (
          <>
            {chain.status === 'paused' ? (
              <Button size="sm" variant="secondary" icon={Play} disabled={busy} onClick={() => void act('resume')} aria-label={`Carry on with ${chain.name}`}>
                Carry on
              </Button>
            ) : chain.status === 'running' ? (
              <Button size="sm" variant="secondary" icon={Pause} disabled={busy} onClick={() => void act('pause')} aria-label={`Pause ${chain.name}`}>
                Pause
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" icon={X} disabled={busy} onClick={() => void act('cancel')} aria-label={`Cancel ${chain.name}`}>
              Cancel
            </Button>
          </>
        ) : null}
      </div>
    </motion.li>
  );
}

/**
 * On a touch screen there is no drag and drop, so each task has a Start button that opens this picker instead.
 * Picking an agent does exactly what dropping the task on that agent's figure does.
 */
function AgentPicker({ task, onClose }: { task?: Task; onClose: () => void }) {
  const agents = useDashed((s) => s.agents);
  const pickable = agents.filter((a) => !a.paused);
  return (
    <Modal open={!!task} onClose={onClose} label="Start an agent on this task">
      <div className="ch-pick">
        <ModalTitle>Start an agent on it</ModalTitle>
        <p className="ch-pick__task">{task?.title}</p>
        <ul className="ch-pick__list">
          {pickable.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                className="ch-pick__agent"
                onClick={() => {
                  if (task) dropTaskOnAgent(task.id, a.id);
                  onClose();
                }}
              >
                <AgentMark agent={a} size={32} lamp={false} />
                <span className="ch-pick__name">{a.name}</span>
                {task?.agentId === a.id ? <span className="ch-pick__tag">Assigned</span> : null}
              </button>
            </li>
          ))}
        </ul>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </Modal>
  );
}

function TaskTray() {
  const tasks = useDashed((s) => s.tasks);
  const touch = useMediaQuery(COMPACT_QUERY);
  const [picking, setPicking] = useState<Task | undefined>();
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const open = tasks.filter((t) => !isDone(t));
    const k = q.trim().toLowerCase();
    return (k ? open.filter((t) => t.title.toLowerCase().includes(k) || (t.category ?? '').toLowerCase().includes(k)) : open).slice(0, 30);
  }, [tasks, q]);
  return (
    <div className="ch-tray">
      <div className="ch-tray__head">
        <span className="ch-title">Tasks to hand out</span>
        <label className="ch-search">
          <Search aria-hidden />
          <span className="fx-sr">Find a task</span>
          <input type="search" value={q} placeholder="Find a task" onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      <p className="ch-tray__hint">
        {touch
          ? 'Tap Start to pick an agent for a task, or the chain button to start a chain with it.'
          : 'Drag a task onto a figure to start that agent on it, or onto a chain to add it as the last step.'}
      </p>
      {list.length ? (
        <ul className="ch-tray__list">
          {list.map((t) => (
            <TaskChip key={t.id} task={t} onStart={touch ? () => setPicking(t) : undefined} />
          ))}
        </ul>
      ) : (
        <p className="ch-empty">{tasks.length ? 'No open task matches.' : 'Tasks from the tracker show here.'}</p>
      )}
      {touch ? <AgentPicker task={picking} onClose={() => setPicking(undefined)} /> : null}
    </div>
  );
}

function TaskChip({ task, onStart }: { task: Task; onStart?: () => void }) {
  const agents = useAgentMap();
  const agent = task.agentId ? agents[task.agentId] : undefined;
  return (
    <li className={cx('ch-task', onStart && 'is-touch')} draggable={!onStart} onDragStart={onStart ? undefined : (e) => setTaskDrag(e, task)} title={onStart ? undefined : 'Drag onto a figure or a chain'}>
      {onStart ? null : <GripVertical aria-hidden className="ch-task__grip" />}
      <span className="ch-task__title">{task.title}</span>
      {task.priority ? <span className="ch-task__tag">{task.priority.replace(/\s*-\s*.*$/, '')}</span> : null}
      {agent ? <AgentMark agent={agent} size={20} lamp={false} /> : null}
      {onStart ? (
        <button type="button" className="ch-task__start" onClick={onStart} aria-label={`Start an agent on ${task.title}`}>
          <UserPlus aria-hidden />
          Start
        </button>
      ) : null}
      <button type="button" className="ch-task__add" onClick={() => openChainBuilder({ steps: [{ agentId: task.agentId ?? '', prompt: taskPrompt(task), title: task.title, taskId: task.id }] })} aria-label={`Start a chain with ${task.title}`} title="Start a chain with this task">
        <Link2 aria-hidden />
      </button>
    </li>
  );
}

export default function ChainsPanel() {
  const chains = useDashed((s) => s.jobChains);
  const tasks = useDashed((s) => s.tasks);
  const [drop, setDrop] = useState(false);
  const shown = useMemo(() => {
    const open = chains.filter((c) => c.status === 'draft' || LIVE.has(c.status));
    const ended = chains.filter((c) => !open.includes(c)).slice(0, Math.max(0, 6 - open.length));
    return [...open, ...ended];
  }, [chains]);
  const onDropTask = (chain: JobChain, taskId: string) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const last = chain.steps[chain.steps.length - 1];
    void jobChainAction(chain, { append: { agentId: task.agentId || last?.agentId || '', prompt: taskPrompt(task), title: task.title, taskId: task.id } });
  };
  return (
    <section className="ch" aria-label="Chains and tasks to hand out">
      <div className="ch-list">
        <div className="ch-list__head">
          <span className="ch-title">Chains</span>
          <span className="ch-count mono">{chains.filter((c) => LIVE.has(c.status)).length || ''}</span>
          <button
            type="button"
            className={cx('ch-new', drop && 'is-drop')}
            onClick={() => openChainBuilder()}
            onDragOver={(e) => {
              if (!hasTaskDrag(e)) return;
              e.preventDefault();
              setDrop(true);
            }}
            onDragLeave={() => setDrop(false)}
            onDrop={(e) => {
              setDrop(false);
              const id = e.dataTransfer.getData(TASK_DRAG_TYPE);
              const task = tasks.find((t) => t.id === id);
              if (!task) return;
              e.preventDefault();
              openChainBuilder({ steps: [{ agentId: task.agentId ?? '', prompt: taskPrompt(task), title: task.title, taskId: task.id }] });
            }}
          >
            <Plus aria-hidden />
            New chain
          </button>
        </div>
        {shown.length ? (
          <ol className="ch-rows">
            <AnimatePresence initial={false}>
              {shown.map((c) => (
                <ChainRow key={c.id} chain={c} onDropTask={onDropTask} />
              ))}
            </AnimatePresence>
          </ol>
        ) : (
          <p className="ch-empty">No chains yet. A chain runs agents one after another, each picking up where the last one finished.</p>
        )}
      </div>
      <TaskTray />
    </section>
  );
}
