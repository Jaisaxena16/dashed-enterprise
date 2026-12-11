// Home lists beside the floor (Dashed Studio): Today (the briefing's top three tasks), and one compact
// "At work" list that groups each agent's open sessions under the agent ("Researcher · 3 sessions"), with
// Waiting on others in the same list. Empty states are one line. Rows keep their Relay anchors and motion:
// a run that ends while showing blooms mint (done) or shakes (failed) before it leaves.
import { isDone } from '../../../shared/tasks.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { AnimatePresence, motion, type Variants } from 'motion/react';
import { Square, XCircle } from 'lucide-react';
import { studioColor } from '../../../shared/palette.ts';
import type { AgentDef, Run, Task, WaitingOn } from '../../../shared/types.ts';
import { AgentAvatar, Badge, Button, DrawnTick, IconButton, NumberTicker, RollText, Thinking, cx, daysSince, type BadgeTone } from '../ui/kit.tsx';
import { ChiefChecklist, useChiefPicks, useVisiblePicks } from './ChiefChecklist.tsx';
import { Ring } from '../ui/insightKit.tsx';
import { topPicks } from './chiefPicks.ts';
import './sessions.css';
import RequestsHome from './RequestsHome.tsx';
import { JobQueues } from './Jobs.tsx';
import { useDashed } from '../store.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { GLIDE, SHAKE_T, SHAKE_X, staggerDelay, useFxEvent, useFxPulse } from '../fx/motion.ts';
import {
  RISE,
  STAGGER,
  clockTime,
  dayLabel,
  elapsedMs,
  fmtClock,
  fmtInt,
  isLive,
  runStatusLabel,
  sameLocalDay,
  setTaskDrag,
  stopRun,
  useAgentMap,
  useNow,
} from '../hooks.ts';

/** A section heading in the Studio voice: 20 px Geist 500, a grey count, an optional meta line on the right. */
function ListHead({ title, count, meta, id, lead }: { title: string; count?: number; meta?: string; id?: string; lead?: ReactNode }) {
  return (
    <div className="list-head">
      <h2 id={id}>{title}</h2>
      {count !== undefined && count > 0 ? <NumberTicker value={count} format={fmtInt} className="list-head__count" /> : null}
      {lead}
      {meta ? <span className="list-head__meta">{meta}</span> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Today: the briefing's top three

// A finished triage deals the cards in one after another: each rises and its small tilt settles to 0.
const DEAL_LIST: Variants = { hidden: {}, show: {} };
const DEAL: Variants = {
  hidden: (i: number) => ({ opacity: 0, y: 18, scale: 0.97, rotate: i % 2 === 0 ? -2 : 2 }),
  show: (i: number) => ({ opacity: 1, y: 0, scale: 1, rotate: 0, transition: { ...GLIDE, delay: 0.04 + staggerDelay(i) } }),
};

/**
 * Today: the briefing's top three as a checklist. Each row starts unticked and shows the agent that will do it;
 * "Start selected" starts the ticked ones together (ChiefChecklist). With no briefing today it is one line.
 */
export function TodayTasks() {
  const brief = useDashed((s) => s.brief);
  const tasks = useDashed((s) => s.tasks);
  const needs = useDashed((s) => s.needs);
  const runs = useDashed((s) => s.runs);
  const now = useNow(60_000);
  const fresh = !!brief && sameLocalDay(new Date(brief.at), new Date(now));
  // Rises each time a triage finishes live; the list below is keyed on it so the rows deal in again.
  const dealt = useFxPulse((e) => e.type === 'triage.done');
  const all = useMemo(() => (fresh ? topPicks(brief, tasks, needs, runs) : []), [brief, tasks, needs, runs, fresh]);
  const items = useVisiblePicks(all);
  // One arc per suggested task: it fills when the task is ticked or an agent is already working on it.
  const ticked = useChiefPicks((st) => st.ticked);
  const fills = items.map((p) => (ticked[p.key] || p.liveAgentId ? 1 : 0));
  const chosen = fills.filter(Boolean).length;
  const meta = brief && fresh ? `Briefing at ${clockTime(brief.at)}` : brief ? `Last briefing ${dayLabel(brief.at, now)}` : undefined;
  return (
    <section className="home-list today" aria-labelledby="today-head">
      <ListHead
        id="today-head"
        title="Today"
        count={items.length}
        meta={meta}
        lead={
          items.length ? (
            <Ring fills={fills} size={34} stroke={4} label={`${chosen} of ${items.length} tasks ticked or started`} className="today__ring">
              <span className="num">{`${chosen}/${items.length}`}</span>
            </Ring>
          ) : null
        }
      />
      {items.length ? (
        <>
          <p className="today__lead">Tick the tasks you want worked on, then start them together.</p>
          <ChiefChecklist
            picks={items}
            surface="today"
            ranked
            list={{ variants: dealt > 0 ? DEAL_LIST : STAGGER, key: dealt }}
            item={dealt > 0 ? DEAL : RISE}
          />
        </>
      ) : (
        <p className="home-list__quiet">
          {fresh && all.length ? "You dismissed the rest of today's suggestions." : fresh ? 'The briefing found nothing pressing for today.' : 'No briefing yet today. Run the briefing to pick the three tasks that matter most.'}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Waiting on others

const WHO: Record<WaitingOn, string> = {
  you: 'You',
  manager: 'Manager',
  ceo: 'CEO',
  agent: 'An agent',
  external: 'External',
  nobody: 'Nobody',
};

function dayTone(days: number): BadgeTone {
  return days >= 7 ? 'danger' : days >= 3 ? 'warning' : 'neutral';
}

interface WaitEntry {
  taskId: string;
  task: Task;
  on: WaitingOn;
  days: number;
  note?: string;
}

function useWaiting(): WaitEntry[] {
  const brief = useDashed((s) => s.brief);
  const tasks = useDashed((s) => s.tasks);
  const now = useNow(60_000);
  return useMemo<WaitEntry[]>(() => {
    const out = new Map<string, WaitEntry>();
    for (const w of brief?.waiting ?? []) {
      if (w.on === 'you' || w.on === 'nobody') continue;
      const task = tasks.find((t) => t.id === w.taskId);
      if (!task || isDone(task)) continue;
      out.set(w.taskId, { taskId: w.taskId, task, on: w.on, days: w.days ?? daysSince(w.since, now) ?? 0, note: w.note });
    }
    // Chief of Staff updates arrive between briefings; include anything newly waiting on someone.
    for (const task of tasks) {
      const u = task.update;
      if (!u || out.has(task.id) || isDone(task)) continue;
      if (u.waitingOn !== 'manager' && u.waitingOn !== 'ceo' && u.waitingOn !== 'external') continue;
      out.set(task.id, { taskId: task.id, task, on: u.waitingOn, days: daysSince(u.waitingSince ?? u.at, now) ?? 0, note: u.nextStep });
    }
    return [...out.values()].sort((a, b) => b.days - a.days);
  }, [brief, tasks, now]);
}

function Waiting() {
  const items = useWaiting();
  return (
    <div className="atwork__waiting" role="group" aria-labelledby="waiting-head">
      <h3 className="atwork__sub" id="waiting-head">
        Waiting on others
        {items.length ? <span className="atwork__sub-count num">{items.length}</span> : null}
      </h3>
      {items.length === 0 ? (
        <p className="home-list__quiet">Nothing is waiting on anyone else.</p>
      ) : (
        <motion.ul className="wait-list" variants={STAGGER} initial="hidden" animate="show">
          {items.map((w) => (
            <motion.li key={w.taskId} variants={RISE}>
              <div className="wait-item" draggable onDragStart={(e) => setTaskDrag(e, w.task)}>
                <div className="wait-item__main">
                  <div className="wait-item__title">{w.task.title}</div>
                  <div className="wait-item__who">
                    <span className="wait-item__on">{WHO[w.on]}</span>
                    {w.note ? `: ${w.note}` : null}
                  </div>
                </div>
                <Badge tone={dayTone(w.days)} className="wait-item__days">
                  {w.days === 0 ? 'Today' : `${w.days} ${w.days === 1 ? 'day' : 'days'}`}
                </Badge>
              </div>
            </motion.li>
          ))}
        </motion.ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- At work: sessions grouped by agent

type Ending = 'done' | 'failed';

/** The short state word on a session row, its badge tone, and whether it is live (a dot that breathes). */
export function sessionBadge(run: Pick<Run, 'status' | 'waitingForOwner'>): { word: string; tone: BadgeTone; live: boolean } {
  switch (run.status) {
    case 'starting':
    case 'working':
      return { word: 'Working', tone: 'info', live: true };
    case 'waiting':
      return { word: 'Needs you', tone: 'warning', live: true };
    case 'queued':
      return { word: 'Queued', tone: 'neutral', live: false };
    case 'idle':
      return run.waitingForOwner ? { word: 'Asked you', tone: 'warning', live: true } : { word: 'Resting', tone: 'neutral', live: false };
    case 'parked':
      return { word: 'Parked', tone: 'warning', live: false };
    default:
      return { word: 'Open', tone: 'neutral', live: false };
  }
}

/** How loud a session is, for ordering groups: anything that needs you first, then work, then rest. */
function loudness(run: Run): number {
  if (run.status === 'waiting' || (run.status === 'idle' && run.waitingForOwner)) return 0;
  if (run.status === 'working' || run.status === 'starting') return 1;
  if (run.status === 'queued') return 2;
  if (run.status === 'parked') return 3;
  return 4;
}

function short(text: string, n = 90): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** The step line under a session's title. */
export function sessionStep(run: Run, now: number, ending?: Ending): string {
  if (ending) return ending === 'done' ? 'Finished' : 'Stopped with an error';
  const paused = run.rateLimitedUntil && Date.parse(run.rateLimitedUntil) > now ? clockTime(run.rateLimitedUntil) : '';
  if (paused) return `Paused by the subscription limit until ${paused}`;
  switch (run.status) {
    case 'starting':
    case 'working':
      return run.currentStep ?? 'Starting';
    case 'waiting':
      return 'Waiting for you in Needs you';
    case 'queued':
      return 'Queued until a slot is free';
    case 'idle':
      if (run.waitingForOwner) return `Asks: ${short(run.waitingForOwner)}`;
      if (run.goalDoneAt) return 'Reported done by the agent. Waiting for you.';
      return run.pendingMessages ? `${run.pendingMessages} ${run.pendingMessages === 1 ? 'message' : 'messages'} queued for its next turn` : 'Open, waiting for you';
    case 'parked':
      return runStatusLabel(run, now);
    default:
      return run.currentStep ?? '';
  }
}

/** The agent colour as a CSS variable for the rotating live ring. */
function ringStyle(agent?: AgentDef): CSSProperties | undefined {
  return agent?.color ? ({ ['--ring-c' as string]: studioColor(agent.color) } as CSSProperties) : undefined;
}

function WorkRow({ run, agent, now, ending, ref }: { run: Run; agent?: AgentDef; now: number; ending?: Ending; /** AnimatePresence (popLayout) measures the row through this. */ ref?: Ref<HTMLLIElement> }) {
  const selectRun = useDashed((s) => s.selectRun);
  const anchor = useFxAnchor<HTMLLIElement>(`work:${run.id}`);
  // The row is both an effect anchor and the element AnimatePresence measures, so it carries both refs.
  const setRef = useCallback(
    (el: HTMLLIElement | null) => {
      const dropAnchor = anchor(el);
      const passed = typeof ref === 'function' ? ref(el) : undefined;
      if (ref && typeof ref !== 'function') ref.current = el;
      return () => {
        dropAnchor?.();
        if (typeof ref === 'function') {
          if (typeof passed === 'function') passed();
          else ref(null);
        } else if (ref) ref.current = null;
      };
    },
    [anchor, ref],
  );
  const [stopping, setStopping] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const badge = sessionBadge(run);
  const busy = run.status === 'working' || run.status === 'starting';
  const live = !ending && busy;
  const step = sessionStep(run, now, ending);
  const showClock = !ending && (busy || run.status === 'waiting' || run.status === 'queued');
  const asking = !ending && (run.status === 'waiting' || (run.status === 'idle' && !!run.waitingForOwner));
  const endWord = run.keepWorking ? 'End' : 'Stop';
  return (
    <motion.li
      ref={setRef}
      layout="position"
      className={cx('work-row', ending && `is-${ending}`)}
      initial={{ opacity: 0, y: 8 }}
      animate={ending === 'failed' ? { opacity: 1, y: 0, x: SHAKE_X } : { opacity: 1, y: 0, x: 0 }}
      exit={{ opacity: 0, x: 24, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } }}
      transition={ending === 'failed' ? { ...GLIDE, x: SHAKE_T } : GLIDE}
    >
      {confirming ? (
        <div className="ss-confirm ss-confirm--row" role="group" aria-label={`End ${run.title}`}>
          <p className="ss-confirm__text">End this session? The conversation stays in Runs.</p>
          <Button variant="ghost" size="sm" autoFocus onClick={() => setConfirming(false)}>
            Keep it open
          </Button>
          <Button
            variant="danger"
            size="sm"
            icon={Square}
            loading={stopping}
            onClick={async () => {
              setStopping(true);
              if (await stopRun(run)) setConfirming(false);
              setStopping(false);
            }}
          >
            End session
          </Button>
        </div>
      ) : (
        <>
      <button type="button" className="work-row__open" onClick={() => selectRun(run.id)} aria-label={`${run.title}. ${ending ? step : `${badge.word}. ${step}`}`}>
        <span className={cx('work-ring', live && 'is-live')} style={ringStyle(agent)} aria-hidden>
          {ending === 'done' ? (
            <span className="work-row__end work-row__end--done">
              <DrawnTick size={14} />
            </span>
          ) : ending === 'failed' ? (
            <span className="work-row__end work-row__end--failed">
              <XCircle width={16} height={16} />
            </span>
          ) : (
            <span className={cx('work-row__mark', `is-${badge.tone}`)} />
          )}
        </span>
        <span className="work-row__text">
          <span className="work-row__line">
            <span className="work-row__title">{run.title}</span>
            {ending ? null : (
              <Badge tone={badge.tone} dot={badge.live}>
                {badge.word}
              </Badge>
            )}
          </span>
          <span className={cx('work-row__step', asking && 'is-waiting', ending && `is-${ending}`)}>
            <RollText k={step}>{live ? <Thinking>{step}</Thinking> : step}</RollText>
          </span>
        </span>
        {showClock ? <span className="work-row__time num">{fmtClock(elapsedMs(run, now))}</span> : null}
      </button>
      <IconButton
        icon={Square}
        size="sm"
        label={`${endWord} ${run.title}`}
        className="work-row__stop"
        disabled={stopping || Boolean(ending)}
        onClick={async () => {
          if (run.keepWorking) {
            setConfirming(true);
            return;
          }
          setStopping(true);
          if (!(await stopRun(run))) setStopping(false);
        }}
      />
        </>
      )}
    </motion.li>
  );
}

interface Lingering {
  run: Run;
  ending: Ending;
}

interface Group {
  agentId: string;
  agent?: AgentDef;
  rows: { run: Run; ending?: Ending }[];
  open: number;
  loud: number;
}

/** At work: every open session, grouped under its agent, plus Waiting on others. */
export function AtWorkList() {
  const runs = useDashed((s) => s.runs);
  const open = useMemo(() => runs.filter(isLive), [runs]);
  const agents = useAgentMap();
  const now = useNow(1000, open.length > 0);
  // A run that ends while it is showing here stays for a moment: it blooms mint (done) or shakes (failed), then leaves.
  const [lingering, setLingering] = useState<Record<string, Lingering>>({});
  const shown = useRef(new Set<string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    shown.current = new Set(open.map((r) => r.id));
  }, [open]);
  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const t of all) clearTimeout(t);
      all.clear();
    };
  }, []);
  const keep = useCallback((runId: string, ending: Ending) => {
    if (!shown.current.has(runId)) return;
    const run = useDashed.getState().runs.find((r) => r.id === runId);
    if (!run) return;
    setLingering((l) => ({ ...l, [runId]: { run, ending } }));
    const t = setTimeout(
      () => {
        timers.current.delete(t);
        setLingering((l) => {
          const next = { ...l };
          delete next[runId];
          return next;
        });
      },
      ending === 'done' ? 1300 : 1100,
    );
    timers.current.add(t);
  }, []);
  useFxEvent((env) => {
    if (env.preview) return;
    const e = env.event;
    if (e.type === 'run.done') keep(e.runId, 'done');
    else if (e.type === 'run.failed' && !e.stopped) keep(e.runId, 'failed');
  });
  const groups = useMemo<Group[]>(() => {
    const by = new Map<string, Group>();
    const add = (run: Run, ending?: Ending) => {
      const g = by.get(run.agentId) ?? { agentId: run.agentId, agent: agents[run.agentId], rows: [], open: 0, loud: 9 };
      g.rows.push({ run, ending });
      if (!ending) {
        g.open += 1;
        g.loud = Math.min(g.loud, loudness(run));
      }
      by.set(run.agentId, g);
    };
    for (const r of open) if (!lingering[r.id]) add(r);
    for (const l of Object.values(lingering)) add(l.run, l.ending);
    const out = [...by.values()];
    for (const g of out) g.rows.sort((a, b) => loudness(a.run) - loudness(b.run) || a.run.createdAt.localeCompare(b.run.createdAt));
    return out.sort((a, b) => a.loud - b.loud || (a.agent?.name ?? a.agentId).localeCompare(b.agent?.name ?? b.agentId));
  }, [open, lingering, agents]);

  return (
    <section className="home-list atwork" aria-labelledby="atwork-head">
      <ListHead id="atwork-head" title="At work" count={open.length} />
      {groups.length === 0 ? (
        <p className="home-list__quiet">No agent is working right now. Drag a task onto an agent to start one.</p>
      ) : (
        <ul className="atwork__groups">
          {groups.map((g) => (
            <li key={g.agentId} className="atwork__group">
              <div className="atwork__agent">
                {g.agent ? <AgentAvatar agent={g.agent} size={24} /> : null}
                <span className="atwork__name">{g.agent?.name ?? 'An agent'}</span>
                <span className="atwork__count">
                  {g.open} {g.open === 1 ? 'session' : 'sessions'}
                </span>
              </div>
              <ul className="atwork__rows">
                <AnimatePresence initial={false} mode="popLayout">
                  {g.rows.map((r) => (
                    <WorkRow key={r.run.id} run={r.run} agent={g.agent} now={now} ending={r.ending} />
                  ))}
                </AnimatePresence>
              </ul>
            </li>
          ))}
        </ul>
      )}
      <JobQueues />
      <RequestsHome />
      <Waiting />
    </section>
  );
}

// ---------------------------------------------------------------- column (kept for older layouts)

export default function TodayColumn() {
  return (
    <motion.div className="today-col" variants={STAGGER}>
      <motion.div variants={RISE}>
        <TodayTasks />
      </motion.div>
      <motion.div variants={RISE}>
        <AtWorkList />
      </motion.div>
    </motion.div>
  );
}
