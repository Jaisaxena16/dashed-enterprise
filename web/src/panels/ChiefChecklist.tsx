// The Chief of Staff's suggested tasks as a checklist (Today, Needs you, Tasks). Every row starts unticked,
// shows the agent that will do it (a small picker changes it), and one black pill starts the ticked rows
// together. Ticks are shared between the three lists, so a row ticked in Today is ticked in Needs you too.
// Starting goes through the existing paths (chiefPicks.ts says which), and each ticked row sends its Relay
// orb to the agent: its rect is marked as the source just before the request.
import { useId, useMemo, useState, type CSSProperties } from 'react';
import { motion, type Variants } from 'motion/react';
import { Play } from 'lucide-react';
import { create } from 'zustand';
import { studioColor } from '../../../shared/palette.ts';
import type { AgentDef } from '../../../shared/types.ts';
import { AgentAvatar, AgentMark, Badge, Button, cx } from '../ui/kit.tsx';
import { Select } from '../ui/Select.tsx';
import { useDashed } from '../store.ts';
import { fx } from '../fx/bus.ts';
import { anchorRect, useFxAnchor } from '../fx/anchors.ts';
import { RISE, STAGGER, decideNeed, setTaskDrag, startRun } from '../hooks.ts';
import { hideKey, isReady, planDismiss, planStart, startSummary, type ChiefPick } from './chiefPicks.ts';
import './chief.css';

const CHIEF_ID = 'chief-of-staff';
const HIDDEN_KEY = 'dashed.chief.hidden.v1';

function loadHidden(): Record<string, true> {
  try {
    const raw = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return {};
    return Object.fromEntries(raw.filter((k): k is string => typeof k === 'string').map((k) => [k, true as const]));
  } catch {
    return {};
  }
}

function saveHidden(hidden: Record<string, true>): void {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(Object.keys(hidden).slice(-300)));
  } catch {
    /* private window or blocked storage: hiding lasts until reload */
  }
}

interface PickState {
  ticked: Record<string, true>;
  chosen: Record<string, string>;
  hidden: Record<string, true>;
}

/** Shared between Today, Needs you and Tasks. */
export const useChiefPicks = create<PickState>(() => ({ ticked: {}, chosen: {}, hidden: loadHidden() }));

function setTicked(key: string, on: boolean): void {
  useChiefPicks.setState((s) => {
    const ticked = { ...s.ticked };
    if (on) ticked[key] = true;
    else delete ticked[key];
    return { ticked };
  });
}

function setChosen(key: string, agentId: string): void {
  useChiefPicks.setState((s) => ({ chosen: { ...s.chosen, [key]: agentId } }));
}

/** The rows that are not hidden by "Dismiss the rest". */
export function useVisiblePicks(picks: readonly ChiefPick[]): ChiefPick[] {
  const hidden = useChiefPicks((s) => s.hidden);
  return useMemo(() => picks.filter((p) => !hidden[hideKey(p)]), [picks, hidden]);
}

type Surface = 'today' | 'needs' | 'tasks';

function anchorKey(surface: Surface, pick: ChiefPick): string {
  // Today keeps its own anchor name, which the relay also falls back to for a run on that task.
  return surface === 'today' && pick.taskId ? `today:${pick.taskId}` : `chief:${surface}:${pick.key}`;
}

function ringStyle(agent?: AgentDef): CSSProperties | undefined {
  return agent?.color ? ({ ['--cp-agent' as string]: studioColor(agent.color) } as CSSProperties) : undefined;
}

function PickRow({ pick, surface, agents, rank, variants, custom }: { pick: ChiefPick; surface: Surface; agents: AgentDef[]; rank?: number; variants: Variants; custom: number }) {
  const id = useId();
  const ticked = useChiefPicks((s) => !!s.ticked[pick.key]);
  const chosen = useChiefPicks((s) => s.chosen[pick.key]);
  const task = useDashed((s) => (pick.taskId ? s.tasks.find((t) => t.id === pick.taskId) : undefined));
  const selectTask = useDashed((s) => s.selectTask);
  const setView = useDashed((s) => s.setView);
  const anchor = useFxAnchor<HTMLDivElement>(anchorKey(surface, pick));
  const agentId = chosen || pick.agentId;
  const agent = agents.find((a) => a.id === agentId);
  const liveAgent = pick.liveAgentId ? agents.find((a) => a.id === pick.liveAgentId) : undefined;
  const live = !!pick.liveAgentId;
  const options = agents.filter((a) => a.id !== CHIEF_ID);
  return (
    <motion.li variants={variants} custom={custom}>
      <div
        ref={anchor}
        className={cx('cp-row', ticked && !live && 'is-ticked', live && 'is-live')}
        style={ringStyle(agent)}
        draggable={!!task}
        onDragStart={task ? (e) => setTaskDrag(e, task) : undefined}
      >
        <span className="cp-row__box">
          <input
            id={id}
            type="checkbox"
            className="cp-check"
            checked={ticked && !live}
            disabled={live}
            onChange={(e) => setTicked(pick.key, e.target.checked)}
            aria-describedby={pick.why ? `${id}-why` : undefined}
          />
        </span>
        <div className="cp-row__main">
          <label htmlFor={id} className="cp-row__title">
            {rank ? (
              <span className="cp-row__rank num" aria-hidden>
                {rank}
              </span>
            ) : null}
            {pick.title}
          </label>
          {pick.why ? (
            <p className="cp-row__why" id={`${id}-why`}>
              {pick.why}
            </p>
          ) : null}
          <div className="cp-row__foot">
            {live ? (
              <span className="cp-row__agent">
                <AgentAvatar agent={liveAgent} size={22} state="working" />
                <span>{liveAgent?.name ?? 'An agent'} is working on it</span>
              </span>
            ) : (
              <span className="cp-row__agent">
                <AgentAvatar agent={agent} size={22} />
                <span className="fx-sr">Done by</span>
                <Select
                  wrapClassName="sel--auto cp-pick-wrap"
                  hideFieldIcon
                  aria-label={`Agent for ${pick.title}`}
                  value={agent ? agent.id : ''}
                  onChange={(v) => setChosen(pick.key, v)}
                  placeholder="Choose an agent"
                  searchPlaceholder="Search agents"
                  menuMinWidth={260}
                  options={options.map((a) => ({
                    value: a.id,
                    label: a.name,
                    hint: a.id === pick.agentId ? 'Suggested by the Chief of Staff' : a.role,
                    keywords: a.role,
                    icon: <AgentMark agent={a} size={24} lamp={false} />,
                  }))}
                />
              </span>
            )}
            <span className="cp-row__side">
              {live ? <Badge tone="info" dot>Working</Badge> : agent?.level === 'change' ? <Badge tone="neutral">Changes wait for you</Badge> : null}
              {task && surface !== 'tasks' ? (
                <button
                  type="button"
                  className="link-btn cp-row__open"
                  onClick={() => {
                    selectTask(task.id);
                    setView('tasks');
                  }}
                >
                  Open task
                </button>
              ) : null}
            </span>
          </div>
          {ticked && !live && !agent ? <p className="cp-row__hint">Choose an agent to start this one.</p> : null}
        </div>
      </div>
    </motion.li>
  );
}

/** Starts the ticked rows of `picks`, one after another, through the paths in chiefPicks.ts. */
async function startPicks(surface: Surface, picks: readonly ChiefPick[], knownAgents: ReadonlySet<string>): Promise<void> {
  const { ticked, chosen } = useChiefPicks.getState();
  const plan = planStart(picks, new Set(Object.keys(ticked)), chosen, knownAgents);
  let started = 0;
  let failed = 0;
  const startedKeys: string[] = [];
  for (const act of plan.actions) {
    const pick = picks.find((p) => p.key === act.key);
    const agentId = act.kind === 'decide' ? act.agentId : act.req.agentId;
    const taskId = act.kind === 'decide' ? act.taskId : act.req.taskId;
    // Where the owner acted, recorded just before the request, so the orb for this run leaves from this row.
    const rect = pick ? anchorRect(anchorKey(surface, pick)) : null;
    if (rect) {
      fx.markSource(`agent:${agentId}`, rect);
      if (taskId) fx.markSource(`task:${taskId}`, rect);
    }
    let ok = false;
    if (act.kind === 'decide') {
      const need = useDashed.getState().needs.find((n) => n.id === act.needId && n.status === 'pending');
      ok = need ? (await decideNeed(need, 'start')) !== null : false;
    } else {
      const run = await startRun(act.req, { quiet: true });
      ok = !!run;
      if (ok && act.replacesNeedId) {
        const old = useDashed.getState().needs.find((n) => n.id === act.replacesNeedId && n.status === 'pending');
        if (old) await decideNeed(old, 'dismiss');
      }
    }
    if (ok) {
      started += 1;
      startedKeys.push(act.key);
    } else {
      failed += 1;
      fx.clearSource(`agent:${agentId}`);
      if (taskId) fx.clearSource(`task:${taskId}`);
    }
  }
  if (startedKeys.length) {
    useChiefPicks.setState((s) => {
      const next = { ...s.ticked };
      for (const k of startedKeys) delete next[k];
      return { ticked: next };
    });
  }
  const text = startSummary(started, failed, plan.skipped);
  useDashed.getState().toast(failed || (!started && plan.skipped.length) ? 'error' : 'success', text);
}

async function dismissRest(picks: readonly ChiefPick[]): Promise<void> {
  const { ticked } = useChiefPicks.getState();
  const plan = planDismiss(picks, new Set(Object.keys(ticked)));
  for (const needId of plan.needIds) {
    const need = useDashed.getState().needs.find((n) => n.id === needId && n.status === 'pending');
    if (need) await decideNeed(need, 'dismiss');
  }
  if (plan.hide.length) {
    useChiefPicks.setState((s) => {
      const hidden = { ...s.hidden };
      for (const k of plan.hide) hidden[k] = true;
      saveHidden(hidden);
      return { hidden };
    });
  }
}

export interface ChiefChecklistProps {
  /** Rows to show (already filtered by useVisiblePicks). */
  picks: ChiefPick[];
  surface: Surface;
  /** Show 1, 2, 3 before the titles (Today's ranked top three). */
  ranked?: boolean;
  list?: { variants: Variants; key?: string | number };
  item?: Variants;
}

/** The rows, then the black "Start selected (N)" pill and a quiet "Dismiss the rest". */
export function ChiefChecklist({ picks, surface, ranked, list, item = RISE }: ChiefChecklistProps) {
  const agents = useDashed((s) => s.agents);
  const ticked = useChiefPicks((s) => s.ticked);
  const chosen = useChiefPicks((s) => s.chosen);
  const [starting, setStarting] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const known = useMemo(() => new Set(agents.map((a) => a.id)), [agents]);
  const ready = picks.filter((p) => ticked[p.key] && isReady(p, chosen, known)).length;
  const tickedHere = picks.filter((p) => ticked[p.key] && !p.liveAgentId).length;
  const rest = picks.filter((p) => !ticked[p.key] && !p.liveAgentId).length;
  const busy = starting || dismissing;
  return (
    <div className={cx('cp', `cp--${surface}`)}>
      <motion.ol key={list?.key} className="cp-list" variants={list?.variants ?? STAGGER} initial="hidden" animate="show">
        {picks.map((p, i) => (
          <PickRow key={p.key} pick={p} surface={surface} agents={agents} rank={ranked ? i + 1 : undefined} variants={item} custom={i} />
        ))}
      </motion.ol>
      <div className="cp-bar" role="group" aria-label="Start the ticked tasks">
        <Button
          variant="primary"
          icon={Play}
          loading={starting}
          disabled={!ready || dismissing}
          onClick={async () => {
            setStarting(true);
            try {
              await startPicks(surface, picks, known);
            } finally {
              setStarting(false);
            }
          }}
        >
          <span className="num">{`Start selected (${ready})`}</span>
        </Button>
        {rest > 0 ? (
          <Button
            variant="ghost"
            loading={dismissing}
            disabled={busy}
            onClick={async () => {
              setDismissing(true);
              try {
                await dismissRest(picks);
              } finally {
                setDismissing(false);
              }
            }}
          >
            {tickedHere ? 'Dismiss the rest' : 'Dismiss all'}
          </Button>
        ) : null}
        {tickedHere > ready ? <span className="cp-bar__note">{tickedHere - ready === 1 ? 'One ticked task has no agent yet.' : `${tickedHere - ready} ticked tasks have no agent yet.`}</span> : null}
      </div>
    </div>
  );
}
