// The agent tiles: Dashed Studio's signature row. Every agent is a live 3D portrait of its own worker figure
// from the floor (head and shoulders, three-quarter, studio light) on a calm tile tinted with its colour, its
// name under it, and an iOS-style badge with the number of its open sessions (red when one needs you). The
// figure breathes at rest, turns to greet you on hover or focus, looks down to type while working and raises a
// hand when it needs you. A small state line shows only when the agent is not idle.
// Click a tile to open the agent; drop a task on it to start that agent on the task.
import { useMemo, useState, type CSSProperties, type Dispatch, type DragEvent, type SetStateAction } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { studioColor } from '../../../shared/palette.ts';
import type { FigureView } from '../../../shared/figure.ts';
import type { AgentDef, NeedItem, Run } from '../../../shared/types.ts';
import { AgentMark, cx } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { RISE, STAGGER, TASK_DRAG_TYPE, clockTime, dropTaskOnAgent, hasTaskDrag, isLive, useFigures, usePendingNeeds } from '../hooks.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { StepRoll, markSourcePoint, useChipFx } from './fxTasks.tsx';
import './fx-tasks.css';

/** Hover lifts 2 px and a press settles to 0.97, on the Studio spring (stiffness 400, damping 34). */
const TILE_SPRING = { type: 'spring', stiffness: 400, damping: 34 } as const;
const BADGE_SPRING = { type: 'spring', stiffness: 520, damping: 30 } as const;

/** What one agent's tile shows: open sessions, whether any needs you, and the short state line. */
export interface TileState {
  open: number;
  needsYou: boolean;
  working: number;
  line: string;
}

/** Pure: the tile summary from the agent's open runs, its pending needs and its figure. */
export function tileState(runs: Run[], needs: NeedItem[], figure: FigureView | undefined, now = Date.now()): TileState {
  const working = runs.filter((r) => r.status === 'working' || r.status === 'starting').length;
  const asking = runs.some((r) => r.status === 'waiting' || (r.status === 'idle' && !!r.waitingForOwner));
  const needsYou = asking || needs.length > 0 || figure?.state === 'needs_you';
  const queued = runs.filter((r) => r.status === 'queued').length;
  const parked = runs
    .filter((r) => r.status === 'parked' && r.parkedUntil && Date.parse(r.parkedUntil) > now)
    .map((r) => r.parkedUntil as string)
    .sort()[0];
  let line = '';
  if (needsYou) line = 'Needs you';
  else if (working) line = `${working} working`;
  else if (queued) line = `${queued} queued`;
  else if (parked) line = `Resumes ${shortClock(parked)}`;
  else if (runs.some((r) => r.status === 'parked')) line = 'Resuming';
  else if (figure?.state === 'error') line = 'Stopped with an error';
  else if (figure?.state === 'done') line = 'Finished';
  return { open: runs.length, needsYou, working, line };
}

/** "3 pm" or "3:30 pm" from an ISO time, for the tight tile line. */
function shortClock(iso: string): string {
  return clockTime(iso).replace(':00', '').replace(/\s*([ap])\.?m\.?/i, (_m, p: string) => ` ${p.toLowerCase()}m`);
}

function Tile({
  agent,
  figure,
  state,
  selected,
  dropping,
  setDropOn,
}: {
  agent: AgentDef;
  figure?: FigureView;
  state: TileState;
  selected: boolean;
  dropping: boolean;
  setDropOn: Dispatch<SetStateAction<string | undefined>>;
}) {
  const selectAgent = useDashed((s) => s.selectAgent);
  const anchor = useFxAnchor<HTMLSpanElement>(`agent:${agent.id}`);
  const { wrap, flash } = useChipFx(agent.id);
  const color = studioColor(agent.color);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const figState = figure?.state ?? 'idle';
  const line = dropping ? `Drop to start ${agent.name}` : state.line;

  const onDragOver = (e: DragEvent<HTMLButtonElement>) => {
    if (!hasTaskDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dropping) setDropOn(agent.id);
  };
  const onDragLeave = (e: DragEvent<HTMLButtonElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    setDropOn((cur) => (cur === agent.id ? undefined : cur));
  };
  const onDrop = (e: DragEvent<HTMLButtonElement>) => {
    const taskId = e.dataTransfer.getData(TASK_DRAG_TYPE);
    setDropOn(undefined);
    if (!taskId) return;
    e.preventDefault();
    // The relay orb starts where the card was dropped.
    markSourcePoint(`agent:${agent.id}`, e.clientX, e.clientY);
    dropTaskOnAgent(taskId, agent.id);
  };

  const sessions = state.open === 1 ? '1 open session' : `${state.open} open sessions`;
  const label = `${agent.name}. ${state.open ? sessions : 'No open sessions'}${state.line ? `. ${state.line}` : ''}.`;

  return (
    <motion.li className="dock__item" variants={RISE}>
      <motion.button
        type="button"
        className={cx('agent-tile', `is-${figState}`, selected && 'is-selected', dropping && 'is-drop', state.needsYou && 'is-needs')}
        aria-label={label}
        aria-pressed={selected}
        onClick={() => selectAgent(agent.id)}
        onDragOver={onDragOver}
        onDragEnter={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        whileHover={{ y: -2 }}
        whileTap={{ scale: 0.97 }}
        transition={TILE_SPRING}
      >
        <span ref={wrap} className="agent-tile__wrap">
          <span ref={anchor} className="agent-tile__portrait" style={{ '--tile-c': color } as CSSProperties}>
            <AgentMark agent={agent} size={48} />
            {state.working > 0 ? <span className="agent-tile__pulse" aria-hidden /> : null}
          </span>
          <AnimatePresence>
            {state.open > 0 ? (
              <motion.span
                key="badge"
                className={cx('agent-tile__badge num', state.needsYou && 'is-red')}
                initial={{ scale: 0.4, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.4, opacity: 0, transition: { duration: 0.14 } }}
                transition={BADGE_SPRING}
                aria-hidden
              >
                <motion.span key={state.open} initial={{ y: -5, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={BADGE_SPRING}>
                  {state.open > 99 ? '99+' : state.open}
                </motion.span>
              </motion.span>
            ) : null}
          </AnimatePresence>
          {flash ? <span key={flash.n} className={`fx-flash fx-flash--${flash.tone} agent-tile__flash`} aria-hidden /> : null}
        </span>
        <span className="agent-tile__name">{agent.name}</span>
        <span className={cx('agent-tile__state', state.needsYou && 'is-needs')} aria-hidden>
          {line ? <StepRoll k={line}>{line}</StepRoll> : null}
        </span>
      </motion.button>
    </motion.li>
  );
}

const NO_RUNS: Run[] = [];
const NO_NEEDS: NeedItem[] = [];

export default function AgentDock() {
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const selected = useDashed((s) => s.selectedAgentId);
  const figures = useFigures();
  const pending = usePendingNeeds();
  const [dropOn, setDropOn] = useState<string>();
  const byAgent = useMemo(() => {
    const open = new Map<string, Run[]>();
    for (const r of runs) {
      if (!isLive(r)) continue;
      const list = open.get(r.agentId);
      if (list) list.push(r);
      else open.set(r.agentId, [r]);
    }
    const needs = new Map<string, NeedItem[]>();
    for (const n of pending) {
      if (!n.agentId) continue;
      const list = needs.get(n.agentId);
      if (list) list.push(n);
      else needs.set(n.agentId, [n]);
    }
    return { open, needs };
  }, [runs, pending]);
  if (!agents.length) return null;
  return (
    <motion.ul className="dock" aria-label="Agents" variants={STAGGER} initial="hidden" animate="show">
      {agents.map((a) => (
        <Tile
          key={a.id}
          agent={a}
          figure={figures[a.id]}
          state={tileState(byAgent.open.get(a.id) ?? NO_RUNS, byAgent.needs.get(a.id) ?? NO_NEEDS, figures[a.id])}
          selected={selected === a.id}
          dropping={dropOn === a.id}
          setDropOn={setDropOn}
        />
      ))}
    </motion.ul>
  );
}
