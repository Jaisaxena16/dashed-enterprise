// Today's output: the old Home hero, now on the Runs page. Runs finished today as an
// odometer with the change against the same time yesterday, the clean share and failures, agents working now, agent time
// and estimated spend today, a goal bar with a yesterday marker, and runs finished per hour (today over yesterday's
// ghost bars; the last seven days by day when both are quiet). HourChart is also Home's slim summary chart. Every
// number comes from home/ops.ts over data Dashed already has.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, type Variants } from 'motion/react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { AgentMark, NumberTicker, cx } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { useAgentMap, useNow } from '../hooks.ts';
import { useMotionReduced } from '../fx/prefs.ts';
import { GLIDE } from '../fx/motion.ts';
import { goalFor } from '../mission/flow.ts';
import { useFlowGoal } from '../mission/prefs.ts';
import { daily, fmtHours, goalScale, growFrom, headline, hourly, newestDone } from './ops.ts';
const TILE: Variants = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0, transition: GLIDE } };

const fmtInt = (n: number) => String(Math.round(n));
const fmtMoney = (n: number) => n.toFixed(2);

// ---------------------------------------------------------------- the hero: today's output

/** Hour-by-hour bars: today in the accent, yesterday as dark ghost bars behind. They rise once on mount; after that a
 * bar whose height changes (a run finished this hour, or the scale moved) is redrawn at its new height and grows from
 * its old one by transform only (ops.ts growFrom). */
export function HourChart({ today, yesterday, hourNow, slim = false }: { today: (number | null)[]; yesterday: number[]; hourNow: number; slim?: boolean }) {
  const reduced = useMotionReduced();
  const max = Math.max(1, ...yesterday, ...today.map((v) => v ?? 0));
  const [hover, setHover] = useState<number | null>(null);
  const drawn = useRef<Map<string, number> | null>(null);
  const fracs = new Map<string, number>();
  /** The bar's key (it changes with the height, so a new height mounts fresh) and where its growth starts. */
  const bar = (id: string, frac: number, delay: number) => {
    fracs.set(id, frac);
    const key = `${id}:${frac.toFixed(4)}`;
    if (!drawn.current) return { key, initial: reduced ? (false as const) : { scaleY: 0 }, transition: { ...GLIDE, delay: reduced ? 0 : delay } };
    const before = drawn.current.get(id);
    const from = growFrom(before, frac);
    const initial = reduced ? (false as const) : from !== undefined ? { scaleY: from } : before === 0 && frac > 0 ? { scaleY: 0 } : (false as const);
    return { key, initial, transition: { ...GLIDE, delay: 0.12 } };
  };
  useEffect(() => {
    drawn.current = fracs;
  });
  const label = `Runs finished each hour. Today so far: ${today.reduce<number>((a, v) => a + (v ?? 0), 0)}. Yesterday: ${yesterday.reduce((a, v) => a + v, 0)}.`;
  return (
    <figure className={cx('hc', slim && 'hc--slim')} aria-label={label} role="img">
      <div className="hc__plot" onPointerLeave={() => setHover(null)}>
        {yesterday.map((y, h) => {
          const t = today[h];
          return (
            <div key={h} className={cx('hc__col', h === hourNow && 'is-now', hover === h && 'is-hover')} onPointerEnter={() => setHover(h)}>
              {(() => {
                const g = bar(`y${h}`, y / max, 0.1 + h * 0.012);
                return <motion.span key={g.key} className="hc__ghost" style={{ height: `${(y / max) * 100}%` }} initial={g.initial} animate={{ scaleY: 1 }} transition={g.transition} />;
              })()}
              {t !== null
                ? (() => {
                    const b = bar(`t${h}`, (t ?? 0) / max, 0.18 + h * 0.016);
                    return (
                      <motion.span
                        key={b.key}
                        className={cx('hc__bar', (t ?? 0) === 0 && 'is-zero')}
                        style={{ height: (t ?? 0) === 0 ? undefined : `${((t ?? 0) / max) * 100}%` }}
                        initial={b.initial}
                        animate={{ scaleY: 1 }}
                        transition={b.transition}
                      />
                    );
                  })()
                : null}
            </div>
          );
        })}
        <AnimatePresence>
          {hover !== null ? (
            <motion.span
              key="tip"
              className="hc__tip"
              style={{ left: `${((hover + 0.5) / 24) * 100}%` }}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
            >
              <span className="mono">{String(hover).padStart(2, '0')}:00</span> Today {today[hover] ?? 0}, yesterday {yesterday[hover]}
            </motion.span>
          ) : null}
        </AnimatePresence>
      </div>
      {slim ? null : <figcaption className="hc__axis" aria-hidden>
        {['00', '06', '12', '18', '23'].map((t) => (
          <span key={t}>{t}</span>
        ))}
      </figcaption>}
    </figure>
  );
}

const WEEKDAY = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  } catch {
    return null;
  }
})();

/** The week by day: used when today and yesterday are both quiet, so the chart still says something true. */
export function WeekChart({ days, slim = false }: { days: { start: number; count: number }[]; slim?: boolean }) {
  const reduced = useMotionReduced();
  const max = Math.max(1, ...days.map((d) => d.count));
  const label = `Runs finished each day, last ${days.length} days: ${days.map((d) => d.count).join(', ')}.`;
  return (
    <figure className={cx('hc hc--week', slim && 'hc--slim')} aria-label={label} role="img">
      <div className="hc__plot">
        {days.map((d, i) => (
          <div key={d.start} className={cx('hc__col', i === days.length - 1 && 'is-now')}>
            {d.count ? (
              <motion.span
                className={i === days.length - 1 ? 'hc__bar hc__bar--day' : 'hc__ghost hc__ghost--day'}
                style={{ height: `${(d.count / max) * 100}%` }}
                initial={reduced ? false : { scaleY: 0 }}
                animate={{ scaleY: 1 }}
                transition={{ ...GLIDE, delay: reduced ? 0 : 0.1 + i * 0.04 }}
              />
            ) : null}
            {/* In the slim summary a quiet day is a bare baseline, not a column of zeros. */}
            {slim && !d.count ? null : <span className="hc__n mono">{d.count}</span>}
          </div>
        ))}
      </div>
      <figcaption className="hc__axis hc__axis--week" aria-hidden>
        {days.map((d, i) => (
          <span key={d.start}>{i === days.length - 1 ? 'Today' : WEEKDAY ? WEEKDAY.format(d.start) : ''}</span>
        ))}
      </figcaption>
    </figure>
  );
}

export function Delta({ now, before }: { now: number; before: number }) {
  const d = now - before;
  const Icon = d > 0 ? ArrowUpRight : d < 0 ? ArrowDownRight : Minus;
  return (
    <span className={cx('delta', d > 0 ? 'is-up' : d < 0 ? 'is-down' : 'is-flat')}>
      <Icon aria-hidden />
      <span className="mono">{d > 0 ? `+${d}` : d < 0 ? `${d}` : '0'}</span>
    </span>
  );
}

/** The hero's live moment: when runs finish, a small "+1" with the agent's mark floats up beside the number and fades. */
interface Moment {
  id: number;
  n: number;
  agentId?: string;
}
let momentSeq = 0;

export default function TodayOutput({ id = 'today-output' }: { id?: string }) {
  const runs = useDashed((s) => s.runs);
  const ticked = useNow(30_000);
  // A run that has just finished counts at once, not at the next half-minute tick.
  const now = useMemo(() => Math.max(ticked, Date.now()), [ticked, runs]);
  const savedGoal = useFlowGoal();
  const reduced = useMotionReduced();
  const agentMap = useAgentMap();
  const h = useMemo(() => headline(runs, now), [runs, now]);
  const hours = useMemo(() => hourly(runs, now), [runs, now]);
  const week = useMemo(() => daily(runs, now, 7), [runs, now]);
  const [moments, setMoments] = useState<Moment[]>([]);
  const before = useRef<number | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = h.doneToday;
    if (was === null || h.doneToday <= was || reduced) return;
    const id = ++momentSeq;
    const agentId = newestDone(runs, now)?.agentId;
    setMoments((m) => [...m.slice(-2), { id, n: h.doneToday - was, agentId }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [h.doneToday]);
  const quiet = hours.today.every((v) => !v) && hours.yesterday.every((v) => !v);
  const { goal } = useMemo(() => goalFor(savedGoal, runs, now), [savedGoal, runs, now]);
  const scale = goalScale(h.doneToday, goal, h.doneYesterday);
  const time = fmtHours(h.agentMsToday);
  return (
    <motion.section id={id} className="ops-card ops-hero" variants={TILE} initial="hidden" animate="show" aria-label="Today's output">
      <header className="ops-hero__head">
        <div>
          <h2 className="ops-label">Finished today</h2>
        </div>
        <dl className="ops-hero__side">
          <div>
            <dt>Working now</dt>
            <dd>
              <NumberTicker value={h.workingNow} format={fmtInt} />
              <span className="unit">{h.workingNow === 1 ? 'agent' : 'agents'}</span>
            </dd>
          </div>
          <div>
            <dt>Agent time</dt>
            <dd>
              <NumberTicker value={Number(time.value)} format={fmtInt} />
              <span className="unit">{time.unit}</span>
              {time.rest ? <span className="unit">{time.rest}</span> : null}
            </dd>
          </div>
          <div>
            <dt>Spent, estimate</dt>
            <dd>
              {h.costToday === null ? (
                <span className="ops-none">None yet</span>
              ) : (
                <>
                  <span className="unit unit--pre">$</span>
                  <NumberTicker value={h.costToday} format={fmtMoney} dim />
                </>
              )}
            </dd>
          </div>
        </dl>
      </header>
      <div className="ops-hero__figure">
        <span className="ops-hero__numwrap">
          <NumberTicker value={h.doneToday} format={fmtInt} className="ops-hero__num" />
          <span className="ops-hero__moments" aria-hidden>
            {moments.map((m) => {
              const agent = m.agentId ? agentMap[m.agentId] : undefined;
              return (
                <span key={m.id} className="ops-hero__moment" onAnimationEnd={() => setMoments((l) => l.filter((x) => x.id !== m.id))}>
                  {agent ? <AgentMark agent={agent} size={20} lamp={false} /> : null}
                  <span className="mono">+{m.n}</span>
                </span>
              );
            })}
          </span>
        </span>
        <span className="ops-hero__unit">{h.doneToday === 1 ? 'run' : 'runs'}</span>
      </div>
      <p className="ops-hero__vs">
        <Delta now={h.doneToday} before={h.doneYesterdaySoFar} />
        <span>vs this time yesterday ({h.doneYesterdaySoFar})</span>
        {h.successToday !== null ? (
          <span className="ops-hero__clean">
            <span className="mono">{Math.round(h.successToday * 100)}%</span> finished cleanly
            {h.failedToday ? (
              <>
                , <span className="ops-fail mono">{h.failedToday}</span> failed
              </>
            ) : null}
          </span>
        ) : null}
      </p>
      <div className="goal" role="img" aria-label={`${h.doneToday} of a daily goal of ${goal}. Yesterday finished ${h.doneYesterday}.`}>
        <div className="goal__head" aria-hidden>
          <span>
            Goal <span className="mono">{goal}</span>
          </span>
          <span className="mono goal__pct">{Math.round((h.doneToday / Math.max(1, goal)) * 100)}%</span>
        </div>
        <div className="goal__track" aria-hidden>
          <motion.span className="goal__fill" initial={{ scaleX: 0 }} animate={{ scaleX: scale.donePct / 100 }} transition={{ ...GLIDE, delay: 0.15 }} />
          {scale.yesterdayPct !== null ? <span className="goal__mark goal__mark--y" style={{ left: `${scale.yesterdayPct}%` }} /> : null}
          <span className="goal__mark goal__mark--goal" style={{ left: `${scale.goalPct}%` }} />
        </div>
        <div className="goal__legend" aria-hidden>
          {scale.yesterdayPct !== null ? (
            <span className={cx('goal__tag', scale.yesterdayPct > 82 && 'is-end', scale.yesterdayPct < 18 && 'is-start')} style={{ left: `${scale.yesterdayPct}%` }}>
              Yesterday <span className="mono">{h.doneYesterday}</span>
            </span>
          ) : null}
        </div>
      </div>
      <div className="ops-hero__chart">
        {quiet ? (
          <>
            <div className="ops-hero__legend" aria-hidden>
              <span className="ops-key ops-key--today">Today</span>
              <span className="ops-key ops-key--y">Earlier days</span>
              <span className="ops-hero__legend-note">
                Nothing finished today or yesterday. Runs finished per day, last 7 days: <span className="mono">{week.reduce((a, d) => a + d.count, 0)}</span>
              </span>
            </div>
            <WeekChart days={week} />
          </>
        ) : (
          <>
            <div className="ops-hero__legend" aria-hidden>
              <span className="ops-key ops-key--today">Today</span>
              <span className="ops-key ops-key--y">Yesterday</span>
              <span className="ops-hero__legend-note">Runs finished per hour</span>
            </div>
            <HourChart today={hours.today} yesterday={hours.yesterday} hourNow={hours.hourNow} />
          </>
        )}
      </div>
    </motion.section>
  );
}
