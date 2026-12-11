// Runs: every agent run on this computer, newest first, filterable by agent, status, origin and date.
// Rows update live as runs move on; selecting one opens the Run drawer.
import { Fragment, memo, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, History, Search } from 'lucide-react';
import type { AgentDef, Run, RunOrigin, RunStatus } from '../../../shared/types.ts';
import { installedLabel, loadLabel, runLoad } from '../../../shared/routing.ts';
import { ORIGIN_LABEL, RUN_STATUS_LABEL, RUN_STATUS_TONE, clockTime, dayLabel, elapsedMs, fmtClock, isBusy, runStatusLabel, useNow, useRunTrend } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { AgentAvatar, AgentMark, Button, NumberTicker, SPRING, Thinking, cx, fmtCost, fmtDuration } from '../ui/kit.tsx';
import { DeltaPill, Ring, Spark, TrendEmpty } from '../ui/insightKit.tsx';
import { deltaInfo } from '../ui/insight.ts';
import { LiveRing, pickStartedRun, useFreshIds } from './fxTasks.tsx';
import { Badge, Meter, PageHero } from './vwKit.tsx';
import { Select } from '../ui/Select.tsx';
import { JobQueues } from './Jobs.tsx';
import TodayOutput from '../home/TodayOutput.tsx';
import './views.css';
import './fx-tasks.css';

type StatusFilter = 'all' | 'live' | 'waiting' | 'idle' | 'parked' | 'done' | 'failed' | 'stopped';
type DateFilter = 'today' | '7d' | '30d' | 'all';
type SortKey = 'started' | 'duration' | 'cost';

const STATUS_FILTERS: { value: StatusFilter; label: string; match: (s: RunStatus) => boolean }[] = [
  { value: 'all', label: 'Any status', match: () => true },
  { value: 'live', label: 'Running now', match: (s) => s === 'queued' || s === 'starting' || s === 'working' || s === 'waiting' },
  { value: 'waiting', label: 'Needs you', match: (s) => s === 'waiting' },
  { value: 'idle', label: 'Open, waiting', match: (s) => s === 'idle' },
  { value: 'parked', label: 'Parked', match: (s) => s === 'parked' },
  { value: 'done', label: 'Done', match: (s) => s === 'done' },
  { value: 'failed', label: 'Error or interrupted', match: (s) => s === 'failed' || s === 'interrupted' },
  { value: 'stopped', label: 'Stopped', match: (s) => s === 'stopped' },
];

const DATE_FILTERS: { value: DateFilter; label: string }[] = [
  { value: 'all', label: 'Any date' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

const ORIGINS = Object.keys(ORIGIN_LABEL) as RunOrigin[];
const PAGE = 100;

// Filters survive switching views for the rest of this visit.
const memory: { q: string; agent: string; status: StatusFilter; origin: '' | RunOrigin; date: DateFilter; hideTests: boolean } = {
  q: '',
  agent: '',
  status: 'all',
  origin: '',
  date: 'all',
  hideTests: true,
};

/** Test runs: titles that start with [TESTING], and the win.ini smoke test. */
const isTestRun = (r: Run) => /^\s*\[testing\]/i.test(r.title) || /win\.ini/i.test(r.title) || /win\.ini/i.test(r.prompt);
/** A short, readable title: the title or, failing that, the prompt, cut at 80 characters on one line. */
function runTitle(r: Run): string {
  const raw = (r.title?.trim() || r.prompt?.trim() || 'Untitled run').replace(/\s+/g, ' ');
  return raw.length > 80 ? `${raw.slice(0, 79).trimEnd()}…` : raw;
}
const groupKey = (r: Run) => `${r.agentId}|${(r.prompt?.trim() || r.title?.trim() || r.id).replace(/\s+/g, ' ').toLowerCase()}`;
/** Status words in the badge: idle reads "Open, waiting", parked says when it resumes. */
const statusWord = (r: Run, now: number) => (r.status === 'idle' ? 'Open, waiting' : r.status === 'parked' ? runStatusLabel(r, now) : (RUN_STATUS_LABEL[r.status] ?? r.status));

const startedAt = (r: Run) => r.startedAt ?? r.createdAt;

function inDate(iso: string, filter: DateFilter, now: number): boolean {
  if (filter === 'all') return true;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  if (filter === 'today') {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return t >= d.getTime();
  }
  const days = filter === '7d' ? 7 : 30;
  return t >= now - days * 86_400_000;
}

function whenText(iso: string, now: number): string {
  const day = dayLabel(iso, now);
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}, ${clockTime(iso)}`;
}

const DAY_CAPTION = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  } catch {
    return null;
  }
})();
const dayCaption = (ms: number): string => (DAY_CAPTION ? DAY_CAPTION.format(ms) : new Date(ms).toDateString());
const money = (n: number): string => `$${n.toFixed(2)}`;

/**
 * Three small answers above the table, from the runs the browser holds: how many runs a day, what they cost (an
 * API-equivalent estimate), and how many finished cleanly. With fewer than two days of runs there is no trend to
 * draw, so each shows one calm sentence instead.
 */
function RunsInsight({ runs }: { runs: Run[] }) {
  const { trend, compare } = useRunTrend(14);
  const delta = compare ? deltaInfo(compare.today, compare.yesterday) : null;
  const liveCount = runs.filter(isBusy).length;
  const labels = useMemo(() => trend.buckets.map((b) => dayCaption(b.start)), [trend]);
  const total = trend.buckets.reduce((n, b) => n + b.count, 0);
  const cost = trend.buckets.reduce((n, b) => n + b.costUsd, 0);
  const hasCost = trend.buckets.some((b) => b.costUsd > 0);
  const from = trend.buckets[0]?.start ?? 0;
  // Finished runs in the same window: done against error or interrupted (a run you stopped is your choice, so it is left out).
  const finished = useMemo(() => {
    let ok = 0;
    let bad = 0;
    for (const r of runs) {
      if (Date.parse(r.createdAt) < from) continue;
      if (r.status === 'done') ok += 1;
      else if (r.status === 'failed' || r.status === 'interrupted') bad += 1;
    }
    return { ok, all: ok + bad };
  }, [runs, from]);
  const pct = finished.all ? Math.round((finished.ok / finished.all) * 100) : null;
  const days = trend.buckets.length;
  return (
    <section className="rn-insight" aria-label="Runs at a glance">
      {trend.ready ? (
        <PageHero
          className="rn-card rn-card--hero"
          label={`Runs, last ${days} days`}
          value={total}
          delta={delta && delta.dir !== 'flat' ? <DeltaPill delta={delta} /> : null}
          note={
            compare
              ? `${compare.today} today, ${compare.yesterday} by this time yesterday${liveCount ? `. ${liveCount} running now` : ''}`
              : liveCount
                ? `${liveCount} running now`
                : undefined
          }
        >
          <Spark values={trend.buckets.map((b) => b.count)} labels={labels} format={(v) => `${Math.round(v)} ${Math.round(v) === 1 ? 'run' : 'runs'}`} label={`Runs a day, last ${days} days`} />
        </PageHero>
      ) : (
        <article className="rn-card rn-card--hero">
          <span className="rn-card__label">Runs each day</span>
          <TrendEmpty>A trend shows once runs have started on two different days.</TrendEmpty>
        </article>
      )}
      <article className="rn-card tone-black">
        <span className="rn-card__label">{trend.ready && hasCost ? `Estimated cost, last ${days} days` : 'Estimated cost'}</span>
        {trend.ready && hasCost ? (
          <>
            <NumberTicker value={cost} dim format={money} className="rn-card__value" />
            <Spark values={trend.buckets.map((b) => b.costUsd)} labels={labels} format={money} label={`Estimated cost a day, last ${days} days`} />
          </>
        ) : (
          <TrendEmpty>{trend.ready ? 'No run has reported a cost yet.' : 'It shows once runs have started on two different days.'}</TrendEmpty>
        )}
      </article>
      <article className="rn-card rn-card--ring">
        <div className="rn-card__text">
          <span className="rn-card__label">Finished cleanly</span>
          {pct !== null ? (
            <>
              <NumberTicker value={pct} unit="%" className="rn-card__value" />
              <span className="rn-card__sub">
                {finished.ok} of {finished.all} finished {finished.all === 1 ? 'run' : 'runs'}
              </span>
            </>
          ) : (
            <TrendEmpty>No run has finished in this period yet.</TrendEmpty>
          )}
        </div>
        {pct !== null ? <Ring fills={[pct / 100]} size={72} stroke={7} color={pct >= 80 ? 'var(--mint)' : pct >= 50 ? 'var(--amber)' : 'var(--coral)'} label={`${pct} percent of finished runs ended cleanly`} /> : null}
      </article>
    </section>
  );
}

export default function RunsView() {
  const runs = useDashed((s) => s.runs);
  const agents = useDashed((s) => s.agents);
  const [query, setQueryState] = useState(memory.q);
  const [agentId, setAgentState] = useState(memory.agent);
  const [status, setStatusState] = useState<StatusFilter>(memory.status);
  const [origin, setOriginState] = useState<'' | RunOrigin>(memory.origin);
  const [date, setDateState] = useState<DateFilter>(memory.date);
  const [hideTests, setHideTestsState] = useState(memory.hideTests);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'started', dir: -1 });
  const [limit, setLimit] = useState(PAGE);
  const [first, setFirst] = useState(true);
  // Runs the bus says just started: their rows slide in once. Opening the view never replays this.
  const startedNow = useFreshIds(pickStartedRun);
  const q = useDeferredValue(query.trim().toLowerCase());
  // Day labels only need a slow clock; live durations tick in their own cells.
  const now = useNow(60_000);

  useEffect(() => {
    const id = requestAnimationFrame(() => setFirst(false));
    return () => cancelAnimationFrame(id);
  }, []);

  // Rows that arrive after the view opened get a soft highlight once.
  const [seenAtOpen] = useState(() => new Set(runs.map((r) => r.id)));

  // Every filter and sort change goes back to the first page in the same event, never in a follow-up effect:
  // an effect after each search keystroke left an update pending, the pattern React 19 counts as a loop.
  const setQuery = (v: string) => {
    memory.q = v;
    setQueryState(v);
    setLimit(PAGE);
  };
  const setAgent = (v: string) => {
    memory.agent = v;
    setAgentState(v);
    setLimit(PAGE);
  };
  const setStatus = (v: StatusFilter) => {
    memory.status = v;
    setStatusState(v);
    setLimit(PAGE);
  };
  const setOrigin = (v: '' | RunOrigin) => {
    memory.origin = v;
    setOriginState(v);
    setLimit(PAGE);
  };
  const setDate = (v: DateFilter) => {
    memory.date = v;
    setDateState(v);
    setLimit(PAGE);
  };
  const setHideTests = (v: boolean) => {
    memory.hideTests = v;
    setHideTestsState(v);
    setLimit(PAGE);
  };
  const toggleGroup = (key: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const filtered = !!(q || agentId || status !== 'all' || origin || date !== 'all');
  const clear = () => {
    setQuery('');
    setAgent('');
    setStatus('all');
    setOrigin('');
    setDate('all');
  };

  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const testCount = useMemo(() => runs.filter(isTestRun).length, [runs]);

  const flat = useMemo(() => {
    const t = Date.now();
    const statusMatch = STATUS_FILTERS.find((f) => f.value === status)?.match ?? (() => true);
    const list = runs.filter(
      (r) =>
        (!agentId || r.agentId === agentId) &&
        statusMatch(r.status) &&
        (!hideTests || !isTestRun(r)) &&
        (!origin || r.origin === origin) &&
        inDate(startedAt(r), date, t) &&
        (!q || `${r.title} ${r.prompt} ${agentMap.get(r.agentId)?.name ?? ''}`.toLowerCase().includes(q)),
    );
    const val = (r: Run): number => (sort.key === 'started' ? Date.parse(startedAt(r)) || 0 : sort.key === 'duration' ? elapsedMs(r, t) : (r.costUsd ?? -1));
    return list.sort((a, b) => (val(a) - val(b)) * sort.dir || startedAt(b).localeCompare(startedAt(a)));
  }, [runs, agentId, status, origin, date, q, sort, agentMap, hideTests]);

  // Identical prompts to the same agent fold into one row with a count ("x6"); the newest leads the group.
  const rows = useMemo(() => {
    const byKey = new Map<string, Run[]>();
    for (const r of flat) {
      const k = groupKey(r);
      const g = byKey.get(k);
      if (g) g.push(r);
      else byKey.set(k, [r]);
    }
    const seen = new Set<string>();
    const out: { key: string; lead: Run; members: Run[] }[] = [];
    for (const r of flat) {
      const k = groupKey(r);
      if (seen.has(k)) continue;
      seen.add(k);
      const members = byKey.get(k) ?? [r];
      out.push({ key: k, lead: members.reduce((a, b) => (startedAt(b) > startedAt(a) ? b : a)), members });
    }
    return out;
  }, [flat]);

  // The Loaded column: what the Skill Router handed each run (shared/routing.ts). Shown once any run has a pick.
  const showSkills = useMemo(() => flat.some((r) => (r.pick?.skills?.length ?? 0) + (r.pick?.mcpServers?.length ?? 0) + (r.skillsUsed?.length ?? 0) > 0), [flat]);

  const liveCount = runs.filter(isBusy).length;
  const agentsWithRuns = useMemo(() => {
    const ids = new Set(runs.map((r) => r.agentId));
    return agents.filter((a) => ids.has(a.id)).sort((a, b) => a.name.localeCompare(b.name));
  }, [runs, agents]);

  const th = (key: SortKey, label: string, className: string) => {
    const active = sort.key === key;
    return (
      <th className={className} aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className="vw-th-sort" onClick={() => {
            setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : -1 }));
            setLimit(PAGE);
          }}>
          {label}
          {active ? sort.dir === 1 ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden /> : <ArrowUpDown aria-hidden className="vw-th-sort__idle" />}
        </button>
      </th>
    );
  };


  const shown = rows.slice(0, limit);
  // The inline bars under Duration and Cost: each row's share of the largest value on the page.
  let maxDur = 0;
  let maxCost = 0;
  for (const g of shown) {
    maxDur = Math.max(maxDur, g.lead.durationMs ?? elapsedMs(g.lead, now));
    maxCost = Math.max(maxCost, g.lead.costUsd ?? 0);
  }
  const hiddenTests = hideTests ? testCount : 0;

  return (
    <div className="vw vw-runs">
      <header className="vw-head">
        <div className="vw-head__text">
          <h1>Runs</h1>
          <p className="vw-sub">
            {runs.length ? `${flat.length} recent ${flat.length === 1 ? 'run' : 'runs'}, newest first.` : 'Every agent run on this computer appears here.'}
            {liveCount ? ` ${liveCount} running now.` : ''} Costs are API-equivalent estimates, because runs use your Claude subscription.
          </p>
        </div>
        <div className="vw-tools">
          <label className="vw-search">
            <Search aria-hidden />
            <input className="input" type="search" placeholder="Search runs" aria-label="Search runs" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
      </header>

      {runs.length ? <RunsInsight runs={runs} /> : null}
      {runs.length ? <TodayOutput /> : null}

      <JobQueues className="vw-jobq" />

      <div className="vw-filterbar" role="group" aria-label="Filter runs">
        <Select
          wrapClassName="sel--auto"
          aria-label="Agent"
          value={agentId}
          onChange={setAgent}
          searchPlaceholder="Search agents"
          options={[{ value: '', label: 'Every agent' }, ...agentsWithRuns.map((a) => ({ value: a.id, label: a.name, icon: <AgentMark agent={a} size={24} lamp={false} /> }))]}
        />
        <Select<StatusFilter> wrapClassName="sel--auto" aria-label="Status" value={status} onChange={setStatus} options={STATUS_FILTERS.map((f) => ({ value: f.value, label: f.label }))} />
        <Select<'' | RunOrigin>
          wrapClassName="sel--auto"
          aria-label="Started by"
          value={origin}
          onChange={setOrigin}
          options={[{ value: '' as const, label: 'Started any way' }, ...ORIGINS.map((o) => ({ value: o, label: ORIGIN_LABEL[o] }))]}
        />
        <Select<DateFilter> wrapClassName="sel--auto" aria-label="Date" value={date} onChange={setDate} options={DATE_FILTERS.map((f) => ({ value: f.value, label: f.label }))} />
        {testCount ? (
          <label className="vw-inline-check">
            <input type="checkbox" checked={hideTests} onChange={(e) => setHideTests(e.target.checked)} />
            Hide test runs ({testCount})
          </label>
        ) : null}
        {filtered ? (
          <Button variant="ghost" onClick={clear}>
            Clear filters
          </Button>
        ) : null}
        <span className="vw-filterbar__count" aria-live="polite">
          {filtered && runs.length ? `${flat.length} of ${runs.length - hiddenTests} runs` : ''}
        </span>
      </div>

      {!runs.length ? (
        <div className="vw-empty-panel">
          <div className="empty">
            <span className="empty__icon">
              <History width={20} height={20} aria-hidden />
            </span>
            <div className="empty__title">No runs yet</div>
            <div style={{ maxWidth: 420, fontSize: 'var(--fs-15)' }}>
              Start an agent from the Agents view, drag a task onto a figure on Home, or press Ctrl K and ask for something.
            </div>
          </div>
        </div>
      ) : !rows.length ? (
        <div className="vw-empty-panel">
          <div className="empty">
            <span className="empty__icon">
              <Search width={20} height={20} aria-hidden />
            </span>
            <div className="empty__title">No runs match these filters</div>
            <div style={{ maxWidth: 420, fontSize: 'var(--fs-15)' }}>
              {hideTests && testCount ? 'Test runs are hidden. Try a wider date range, a different status, or show the test runs.' : 'Try a wider date range or a different status.'}
            </div>
            <Button variant="quiet" onClick={clear}>
              Clear filters
            </Button>
          </div>
        </div>
      ) : (
        <div className="vw-table-panel">
          <div className="vw-table-wrap">
            <table className="vw-table vw-rt">
              <thead>
                <tr>
                  <th className="c-status">Status</th>
                  <th className="c-run">Run</th>
                  {th('started', 'Started', 'c-started')}
                  {th('duration', 'Duration', 'c-duration')}
                  {th('cost', 'Cost', 'c-cost')}
                  {showSkills ? (
                    <th className="c-skills" title="Skills and MCP servers the Skill Router handed the run, out of everything installed on this computer">
                      Loaded
                    </th>
                  ) : null}
                  <th className="c-go">
                    <span className="vw-sr">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((g) => (
                  <Fragment key={g.key}>
                    <RunRow
                      run={g.lead}
                      agent={agentMap.get(g.lead.agentId)}
                      now={now}
                      animateStatus={!first}
                      fresh={!seenAtOpen.has(g.lead.id)}
                      slide={startedNow.has(g.lead.id)}
                      showSkills={showSkills}
                      count={g.members.length}
                      expanded={expanded.has(g.key)}
                      onToggle={() => toggleGroup(g.key)}
                      maxDur={maxDur}
                      maxCost={maxCost}
                    />
                    {expanded.has(g.key)
                      ? g.members
                          .filter((m) => m.id !== g.lead.id)
                          .map((m) => (
                            <RunRow
                              key={m.id}
                              run={m}
                              agent={agentMap.get(m.agentId)}
                              now={now}
                              animateStatus={false}
                              fresh={false}
                              slide={false}
                              showSkills={showSkills}
                              sub
                              maxDur={maxDur}
                              maxCost={maxCost}
                            />
                          ))
                      : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > limit ? (
            <div className="vw-tt__foot">
              <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
                Show {Math.min(PAGE, rows.length - limit)} more ({rows.length - limit} left)
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** A live run's elapsed time, ticking every second without re-rendering the whole table. */
function LiveDuration({ run }: { run: Run }) {
  const now = useNow(1000);
  // Whole seconds, so the digits roll once a second like an odometer.
  return <NumberTicker value={Math.floor(elapsedMs(run, now) / 1000)} format={(n) => fmtClock(n * 1000)} />;
}

/** Memoised: a run event replaces one run object, so only that row re-renders (the rest keep the same props). */
const RunRow = memo(function RunRow({
  run,
  agent,
  now,
  animateStatus,
  fresh,
  slide,
  showSkills,
  count = 1,
  expanded,
  onToggle,
  sub,
  maxDur = 0,
  maxCost = 0,
}: {
  run: Run;
  agent?: AgentDef;
  now: number;
  animateStatus: boolean;
  fresh: boolean;
  slide: boolean;
  showSkills: boolean;
  count?: number;
  expanded?: boolean;
  onToggle?: () => void;
  sub?: boolean;
  maxDur?: number;
  maxCost?: number;
}) {
  const busy = isBusy(run);
  const anchor = useFxAnchor<HTMLTableRowElement>(`run:${run.id}`);
  const start = startedAt(run);
  const open = () => useDashed.getState().selectRun(run.id);
  const stats = useDashed((s) => s.stats);
  const installed = { skills: stats?.skills ?? 0, mcpServers: stats?.mcpServers ?? 0 };
  const load = run.pick ? runLoad(run, installed, agent?.skillMode) : undefined;
  const loadTitle = load
    ? [
        `${loadLabel(load)}${installedLabel(installed) ? ` ${installedLabel(installed)}` : ''}`,
        run.pick.skills.length && !load.allSkills ? `Skills: ${[...new Set(run.pick.skills)].join(', ')}` : '',
        run.pick.mcpServers.length ? `MCP servers: ${[...new Set(run.pick.mcpServers)].join(', ')}` : '',
        run.skillsUsed?.length ? `Used: ${run.skillsUsed.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    : undefined;
  const failed = run.status === 'failed' || run.status === 'interrupted';
  const detail = busy ? run.currentStep : failed ? run.error : run.status === 'done' ? run.summary : undefined;
  const title = runTitle(run);
  return (
    <tr ref={anchor} className={cx('vw-row--click', fresh && 'vw-flash', slide && 'fx-row-in', sub && 'vw-sub-row')} onClick={open} data-kn-row tabIndex={-1}>
      <td className="c-status">
        <motion.span
          key={run.status}
          className="vw-status-cell"
          initial={animateStatus ? { scale: 0.7, opacity: 0.2 } : false}
          animate={{ scale: 1, opacity: 1 }}
          transition={SPRING}
        >
          <Badge tone={RUN_STATUS_TONE[run.status] ?? 'neutral'} dot>
            {statusWord(run, now)}
          </Badge>
        </motion.span>
      </td>
      <td className="c-run">
        <div className="vw-run-cell">
          <span className="fx-av">
            {run.status === 'working' || run.status === 'starting' ? <LiveRing color="var(--live)" shape="avatar" /> : null}
            <AgentAvatar agent={agent} size={32} state={run.status === 'waiting' ? 'needs_you' : run.status === 'queued' ? 'queued' : undefined} />
          </span>
          <div className="vw-run-cell__text">
            <button
              type="button"
              className="vw-rowlink"
              title={run.title || run.prompt}
              onClick={(e) => {
                e.stopPropagation();
                open();
              }}
            >
              {title}
            </button>
            <span className="vw-run-cell__meta">
              <span>{agent?.name ?? run.agentId}</span>
              {run.keepWorking ? (
                <>
                  <Badge tone="info">Session</Badge>
                  <span>
                    {run.segments ?? 0} {run.segments === 1 ? 'turn' : 'turns'}
                  </span>
                </>
              ) : (
                <span>{ORIGIN_LABEL[run.origin] ?? run.origin}</span>
              )}
              {count > 1 && onToggle ? (
                <button
                  type="button"
                  className="vw-group-toggle"
                  aria-expanded={!!expanded}
                  aria-label={`${count} runs with this same prompt. ${expanded ? 'Hide' : 'Show'} them`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggle();
                  }}
                >
                  {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}x{count}
                </button>
              ) : null}
              {detail ? (
                busy ? (
                  <Thinking>{detail}</Thinking>
                ) : (
                  <span className={cx(failed && 'vw-coral')}>{detail}</span>
                )
              ) : null}
            </span>
          </div>
        </div>
      </td>
      <td className="c-started">
        <time dateTime={start} title={new Date(start).toLocaleString()}>
          {whenText(start, now)}
        </time>
      </td>
      <td className="c-duration">
        <Meter share={maxDur ? (run.durationMs ?? elapsedMs(run, now)) / maxDur : 0} tone={busy ? undefined : failed ? 'coral' : undefined}>
          {busy ? <LiveDuration run={run} /> : fmtDuration(run.durationMs ?? elapsedMs(run, now))}
        </Meter>
      </td>
      <td className="c-cost">
        {run.costUsd !== undefined ? (
          <Meter share={maxCost ? run.costUsd / maxCost : 0}>{fmtCost(run.costUsd)}</Meter>
        ) : (
          <span className="vw-muted">{busy ? 'Counting' : 'None'}</span>
        )}
      </td>
      {showSkills ? (
        <td className="c-skills" title={loadTitle}>
          {load && load.loaded ? (
            <span className="vw-load">
              {load.allSkills ? 'All skills' : `${load.skills} ${load.skills === 1 ? 'skill' : 'skills'}`}
              {load.servers ? <span className="vw-load__mcp"> · {load.servers} MCP</span> : null}
            </span>
          ) : (
            <span className="vw-muted">None</span>
          )}
        </td>
      ) : null}
      <td className="c-go" aria-hidden>
        <ChevronRight className="vw-go" />
      </td>
    </tr>
  );
});
