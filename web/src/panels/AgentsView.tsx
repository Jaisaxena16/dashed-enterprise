// Agents: every agent as a glossy tile card with its live state, open sessions and the doors to start,
// edit, chain and import them. A card grid, so nothing stretches across an ultrawide.
import { useDeferredValue, useMemo, useState, type CSSProperties, type MouseEvent } from 'react';
import { motion } from 'motion/react';
import { CalendarClock, Copy, Eye, Import, ListOrdered, Pause, Pencil, Play, PlayCircle, Plus, Search, Users, Workflow } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { duplicateDraft } from './agentForm.ts';
import type { FigureView } from '../../../shared/figure.ts';
import { MODEL_LABELS, isOpenRun, type AgentDef, type AgentSource } from '../../../shared/types.ts';
import { RISE, STAGGER, useFigures, useNow } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { AgentMark, Button, IconButton, NumberTicker, Segmented, cx } from '../ui/kit.tsx';
import { agentWeek, runFloor, spanParts, type AgentWeek } from '../ui/insight.ts';
import { studioColor } from '../../../shared/palette.ts';
import { PERMISSION_LABEL, SOURCE_LABEL } from './AgentWizard.tsx';
import { pickAddedAgent, useFreshIds } from './fxTasks.tsx';
import { Badge, FIGURE_TONE, LeadStat, PageHero } from './vwKit.tsx';
import ByAgent from '../home/ByAgent.tsx';
import RoutingCard from './RoutingCard.tsx';

const SOURCE_ORDER: AgentSource[] = ['builtin', 'custom', 'claude-code', 'plugin', 'crewai', 'autogen'];

// Filters survive switching views for the rest of this visit.
const memory: { source: AgentSource | 'all'; query: string } = { source: 'all', query: '' };

const STATE_WORD: Record<string, string> = { working: 'Working', needs_you: 'Needs you', error: 'Error', done: 'Done', queued: 'Queued' };

export default function AgentsView() {
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const figures = useFigures();
  const fresh = useFreshIds(pickAddedAgent);
  const [source, setSourceState] = useState<AgentSource | 'all'>(memory.source);
  const [query, setQueryState] = useState(memory.query);
  const q = useDeferredValue(query.trim().toLowerCase());

  const setSource = (v: AgentSource | 'all') => {
    memory.source = v;
    setSourceState(v);
  };
  const setQuery = (v: string) => {
    memory.query = v;
    setQueryState(v);
  };

  const counts = useMemo(() => {
    const m = new Map<AgentSource, number>();
    for (const a of agents) m.set(a.source, (m.get(a.source) ?? 0) + 1);
    return m;
  }, [agents]);
  const present = SOURCE_ORDER.filter((s) => counts.get(s));
  const activeSource = source !== 'all' && !counts.get(source) ? 'all' : source;

  // Open sessions per agent: every run that is still open (working, waiting, idle or parked).
  const openSessions = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of runs) if (isOpenRun(r)) m.set(r.agentId, (m.get(r.agentId) ?? 0) + 1);
    return m;
  }, [runs]);

  // The last seven days of each agent (runs, average time, estimated cost), from the runs the browser holds.
  const clock = useNow(60_000);
  const weeks = useMemo(() => {
    const floor = runFloor(runs);
    const m = new Map<string, AgentWeek>();
    for (const a of agents) m.set(a.id, agentWeek(runs, a.id, clock, floor));
    return m;
  }, [runs, agents, clock]);

  const list = useMemo(
    () => agents.filter((a) => (activeSource === 'all' || a.source === activeSource) && (!q || `${a.name} ${a.role} ${a.id}`.toLowerCase().includes(q))),
    [agents, activeSource, q],
  );

  const working = agents.filter((a) => figures[a.id]?.state === 'working').length;
  const waiting = agents.filter((a) => figures[a.id]?.state === 'needs_you').length;
  const st = useDashed.getState;
  // The lead row: who is working now (the hero), and the week across every agent.
  const lead = useMemo(() => {
    let weekRuns = 0;
    let weekCost = 0;
    let costKnown = false;
    for (const w of weeks.values()) {
      weekRuns += w.runs;
      if (w.costUsd !== null) {
        weekCost += w.costUsd;
        costKnown = true;
      }
    }
    let open = 0;
    for (const n of openSessions.values()) open += n;
    return { weekRuns, weekCost: costKnown ? weekCost : null, open };
  }, [weeks, openSessions]);
  const openWord = `${lead.open} open ${lead.open === 1 ? 'session' : 'sessions'} in all`;

  const sub = [
    `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`,
    working ? `${working} working now` : '',
    waiting ? `${waiting} waiting for you` : '',
  ]
    .filter(Boolean)
    .join(', ');

  const sourceOptions: { value: AgentSource | 'all'; label: string }[] = [
    { value: 'all', label: `All (${agents.length})` },
    ...present.map((s) => ({ value: s, label: `${SOURCE_LABEL[s]} (${counts.get(s)})` })),
  ];

  const openCard = (e: MouseEvent<HTMLElement>, id: string) => {
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    st().selectAgent(id);
  };

  return (
    <div className="vw vw-agents">
      <header className="vw-head">
        <div className="vw-head__text">
          <h1>Agents</h1>
          <p className="vw-sub">{sub}. Each one has its own brief, skills and permissions, and works only where you allow it.</p>
        </div>
        <div className="vw-tools">
          <label className="vw-search">
            <Search aria-hidden />
            <input className="input" type="search" placeholder="Search agents" aria-label="Search agents" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <Button variant="quiet" icon={Workflow} onClick={() => st().openAgentEditor({ mode: 'chains' })}>
            Chains
          </Button>
          <Button variant="quiet" icon={CalendarClock} onClick={() => st().openAgentEditor({ mode: 'schedules' })}>
            Schedules
          </Button>
          <Button variant="quiet" icon={Import} onClick={() => st().openAgentEditor({ mode: 'import' })}>
            Import
          </Button>
          <Button variant="quiet" icon={ListOrdered} onClick={() => st().openAgentEditor({ mode: 'reorder' })}>
            Reorder
          </Button>
          <Button variant="accent" icon={Plus} onClick={() => st().openAgentEditor({ mode: 'wizard' })}>
            New agent
          </Button>
        </div>
      </header>

      {agents.length ? (
        <section className="vw-lead" aria-label="Agents at a glance">
          <PageHero label="Working now" value={working} unit={`of ${agents.length}`} note={waiting ? `${waiting} waiting for you. ${openWord}` : `Nobody is waiting for you. ${openWord}`} />
          <LeadStat label="Runs, last 7 days" value={lead.weekRuns} note="Across every agent" />
          <LeadStat label="Waiting for you" value={waiting} tone={waiting ? 'amber' : undefined} note={waiting ? 'Answer them on Home' : 'Nothing to answer'} card="black" />
          <LeadStat label="Est. cost, last 7 days" value={lead.weekCost} dim format={(n) => `$${n.toFixed(2)}`} note="An API-equivalent estimate" />
        </section>
      ) : null}

      {agents.length ? <RoutingCard /> : null}

      {agents.length ? <ByAgent /> : null}

      {present.length > 1 ? (
        <div className="vw-filterbar">
          <Segmented label="Where agents come from" value={activeSource} options={sourceOptions} onChange={setSource} />
        </div>
      ) : null}

      {!agents.length ? (
        <div className="vw-empty-panel">
          <div className="empty">
            <span className="empty__icon">
              <Users width={20} height={20} aria-hidden />
            </span>
            <div className="empty__title">No agents yet</div>
            <div style={{ maxWidth: 380, fontSize: 'var(--fs-15)' }}>
              Describe one in a sentence and Claude drafts the rest, or import the agents you already use in Claude Code.
            </div>
            <Button variant="accent" icon={Plus} onClick={() => st().openAgentEditor({ mode: 'wizard' })}>
              New agent
            </Button>
          </div>
        </div>
      ) : !list.length ? (
        <div className="vw-empty-panel">
          <div className="empty">
            <span className="empty__icon">
              <Search width={20} height={20} aria-hidden />
            </span>
            <div className="empty__title">No agents match</div>
            <div style={{ maxWidth: 380, fontSize: 'var(--fs-15)' }}>Try a different name, or show agents from every source.</div>
            <Button
              variant="quiet"
              onClick={() => {
                setQuery('');
                setSource('all');
              }}
            >
              Show every agent
            </Button>
          </div>
        </div>
      ) : (
        <motion.ul className="vw-agrid" variants={STAGGER} initial="hidden" animate="show">
          {list.map((a) => (
            <AgentCard key={a.id} agent={a} figure={figures[a.id]} open={openSessions.get(a.id) ?? 0} week={weeks.get(a.id)} fresh={fresh.has(a.id)} onOpen={openCard} />
          ))}
        </motion.ul>
      )}
    </div>
  );
}

function AgentCard({
  agent: a,
  figure,
  open,
  week,
  fresh,
  onOpen,
}: {
  agent: AgentDef;
  figure?: FigureView;
  open: number;
  week?: AgentWeek;
  fresh: boolean;
  onOpen: (e: MouseEvent<HTMLElement>, id: string) => void;
}) {
  const state = figure?.state ?? 'idle';
  const st = useDashed.getState;
  const color = studioColor(a.color);
  const tileStyle = { '--tile-c': color } as CSSProperties;
  // The figure turns to greet you while the card is hovered or anything in it has focus.
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pausing, setPausing] = useState(false);
  const paused = !!a.paused;
  // Pause or resume straight from the card: nothing starts new work with a paused agent (server/agents/runner.ts).
  const togglePause = async () => {
    setPausing(true);
    try {
      const saved = await api.put<AgentDef>(path(ROUTES.agentsUpdate, { id: a.id }), { paused: !paused });
      if (saved?.id) st().apply({ t: 'agent', agent: saved });
      st().toast('success', paused ? `${a.name} is back at work and can be given new tasks.` : `${a.name} is paused. Nothing new starts with it until you resume it.`);
    } catch (err) {
      st().toast('error', `Dashed could not ${paused ? 'resume' : 'pause'} ${a.name}. ${errorText(err)}`);
    } finally {
      setPausing(false);
    }
  };
  return (
    <motion.li
      className={cx('vw-acard', fresh && 'fx-materialise')}
      variants={RISE}
      data-kn-row
      tabIndex={-1}
      onClick={(e) => onOpen(e, a.id)}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocus(false);
      }}
    >
      {fresh ? <span className="fx-sweep" aria-hidden /> : null}
      <div className="vw-acard__top">
        <span className={cx('vw-tile', state === 'working' && 'vw-tile--working')} style={tileStyle} aria-hidden>
          <AgentMark agent={a} size={52} />
        </span>
        <div className="vw-acard__who">
          <button type="button" className="vw-acard__name" onClick={() => st().selectAgent(a.id)} title={a.name}>
            {a.name}
          </button>
          <p className="vw-acard__brief" title={a.role}>
            {a.role}
          </p>
        </div>
      </div>
      <div className="vw-acard__meta">
        <span className="vw-acard__model">{MODEL_LABELS[a.model] ?? a.model}</span>
        <Badge tone={a.level === 'change' ? 'warning' : 'neutral'} icon={a.level === 'change' ? Pencil : Eye}>
          {PERMISSION_LABEL[a.level]}
        </Badge>
        <Badge tone={open ? 'info' : 'neutral'}>
          {open} open {open === 1 ? 'session' : 'sessions'}
        </Badge>
        {state !== 'idle' ? (
          <Badge tone={FIGURE_TONE[state]} dot>
            {STATE_WORD[state] ?? state}
          </Badge>
        ) : null}
        {paused ? (
          <Badge tone="neutral" icon={Pause}>
            Paused
          </Badge>
        ) : null}
      </div>
      <AgentSpecs week={week} />
      <div className="vw-acard__foot">
        {paused ? (
          <Button variant="secondary" className="vw-acard__start" icon={PlayCircle} loading={pausing} aria-label={`Resume ${a.name}`} onClick={togglePause}>
            Resume
          </Button>
        ) : (
          <Button
            variant="secondary"
            className="vw-acard__start"
            icon={Play}
            aria-label={`New session with ${a.name}`}
            onClick={() => st().openRunComposer({ agentId: a.id, ...(a.folder ? { folder: a.folder } : {}) })}
          >
            New session
          </Button>
        )}
        <IconButton icon={Pencil} label={`Edit ${a.name}`} onClick={() => st().openAgentEditor({ mode: 'edit', agentId: a.id })} />
        <IconButton icon={Copy} label={`Duplicate ${a.name}`} onClick={() => st().openAgentEditor({ mode: 'new', draft: duplicateDraft(a, st().agents) })} />
        {paused ? null : <IconButton icon={Pause} label={`Pause ${a.name}`} disabled={pausing} onClick={togglePause} />}
      </div>
    </motion.li>
  );
}

const SINCE = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  } catch {
    return null;
  }
})();

/**
 * How the agent is doing, in three small figures: runs, average time and estimated cost over the last seven days.
 * Only what the runs really hold: an agent with no finished run has no average, and one with no reported cost has
 * no cost. When the browser's history starts after the week began, the label says since when.
 */
function AgentSpecs({ week }: { week?: AgentWeek }) {
  if (!week) return null;
  const since = week.partialSince !== null && SINCE ? SINCE.format(week.partialSince) : null;
  const avg = week.avgMs === null ? null : spanParts(week.avgMs);
  const cost = week.costUsd;
  return (
    <dl className="vw-acard__spec" aria-label="The last seven days">
      <div>
        <dt>{since ? `Runs since ${since}` : 'Runs, 7 days'}</dt>
        <dd>
          <NumberTicker value={week.runs} />
        </dd>
      </div>
      <div>
        <dt>Average time</dt>
        <dd>{avg ? <NumberTicker value={avg.value} unit={avg.unit} /> : <span className="vw-acard__none">None finished</span>}</dd>
      </div>
      <div>
        <dt>Est. cost</dt>
        <dd>
          {cost === null ? (
            <span className="vw-acard__none">None yet</span>
          ) : cost > 0 && cost < 0.01 ? (
            <span className="num">under $0.01</span>
          ) : (
            <NumberTicker value={cost} dim format={(n) => `$${n.toFixed(2)}`} />
          )}
        </dd>
      </div>
    </dl>
  );
}
