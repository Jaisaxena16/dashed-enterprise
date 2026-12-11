// The Floor without 3D: a calm grid of agents with the same states, clicks and task drops.
// Shown while the 3D floor loads, and instead of it when WebGL is not available.
import { useState, type DragEvent } from 'react';
import { motion } from 'motion/react';
import { Bot } from 'lucide-react';
import { AgentAvatar, Empty, StatePill, Thinking, cx } from '../ui/kit.tsx';
import type { FigureSession } from '../../../shared/figure.ts';
import { useDashed } from '../store.ts';
import './sessions.css';
import { RISE, STAGGER, TASK_DRAG_TYPE, hasTaskDrag, useFigures } from '../hooks.ts';

export interface FloorFallbackProps {
  selectedAgentId?: string;
  onSelectAgent: (agentId: string) => void;
  onDropTask: (taskId: string, agentId: string) => void;
  /** Why the grid is showing instead of the 3D floor. */
  note?: string;
  /** The 3D floor is still loading. */
  loading?: boolean;
}

const SESSION_WORD: Record<FigureSession['state'], string> = {
  needs_you: 'needs you',
  working: 'working',
  queued: 'queued',
  resting: 'resting',
  parked: 'parked',
};

/** "3 sessions: 1 needs you, 1 working, 1 resting" for screen readers. */
function sessionsLabel(sessions: FigureSession[]): string {
  const counts = new Map<FigureSession['state'], number>();
  for (const s of sessions) counts.set(s.state, (counts.get(s.state) ?? 0) + 1);
  const parts = [...counts.entries()].map(([state, n]) => `${n} ${SESSION_WORD[state]}`);
  return `${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}: ${parts.join(', ')}`;
}

export default function FloorFallback({ selectedAgentId, onSelectAgent, onDropTask, note, loading }: FloorFallbackProps) {
  const agents = useDashed((s) => s.agents);
  const figures = useFigures();
  const [dropOn, setDropOn] = useState<string>();

  const over = (id: string) => (e: DragEvent<HTMLButtonElement>) => {
    if (!hasTaskDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (dropOn !== id) setDropOn(id);
  };
  const leave = (id: string) => (e: DragEvent<HTMLButtonElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    setDropOn((cur) => (cur === id ? undefined : cur));
  };
  const drop = (id: string) => (e: DragEvent<HTMLButtonElement>) => {
    const taskId = e.dataTransfer.getData(TASK_DRAG_TYPE);
    setDropOn(undefined);
    if (!taskId) return;
    e.preventDefault();
    onDropTask(taskId, id);
  };

  return (
    <div className={cx('floor-fallback', loading && 'is-loading')} role="region" aria-label="Agent floor" aria-busy={loading || undefined}>
      {agents.length === 0 ? (
        <Empty icon={Bot} title="No agents yet">
          Create one from the Agents view, or import the agents you already use in Claude Code.
        </Empty>
      ) : (
        <motion.ul className="ff-grid" variants={STAGGER} initial="hidden" animate="show">
          {agents.map((a) => {
            const f = figures[a.id];
            const state = f?.state ?? 'idle';
            const dropping = dropOn === a.id;
            return (
              <motion.li key={a.id} variants={RISE}>
                <button
                  type="button"
                  className={cx('ff-tile', `is-${state}`, selectedAgentId === a.id && 'is-selected', dropping && 'is-drop')}
                  onClick={() => onSelectAgent(a.id)}
                  onDragOver={over(a.id)}
                  onDragEnter={over(a.id)}
                  onDragLeave={leave(a.id)}
                  onDrop={drop(a.id)}
                >
                  <AgentAvatar agent={a} size={44} state={state} />
                  <span className="ff-tile__name">{a.name}</span>
                  <StatePill state={state} />
                  {f && f.sessions.length > 0 ? (
                    <span className="ss-tile-sessions" aria-label={sessionsLabel(f.sessions)}>
                      <span className="ss-tile-sessions__dots" aria-hidden>
                        {f.sessions.map((x) => (
                          <span key={x.runId} className={cx('ss-dot', `is-${x.state}`)} />
                        ))}
                      </span>
                      <span className="ss-count">
                        {f.sessions.length} {f.sessions.length === 1 ? 'session' : 'sessions'}
                      </span>
                    </span>
                  ) : null}
                  <span className="ff-tile__label">
                    {dropping ? (
                      `Drop to start ${a.name} on this task`
                    ) : state === 'working' ? (
                      <Thinking>{f?.label ?? 'Working'}</Thinking>
                    ) : state === 'idle' ? (
                      a.role
                    ) : (
                      (f?.label ?? a.role)
                    )}
                  </span>
                </button>
              </motion.li>
            );
          })}
        </motion.ul>
      )}
      {loading ? (
        <p className="ff-note">
          <Thinking>Loading the 3D floor</Thinking>
        </p>
      ) : note ? (
        <p className="ff-note">{note}</p>
      ) : null}
    </div>
  );
}
