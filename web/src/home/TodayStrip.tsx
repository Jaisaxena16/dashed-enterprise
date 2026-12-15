// The Today strip on Home: what the agents did today, counting
// up live. Three tiles in Dealwren's bento: agent time today (every second while an agent works, with a breakdown by
// agent), tokens used today (and the API-equivalent estimate when runs reported one), and the Claude plan's limits from
// Claude Code's own usage data (server/claude-usage.ts, refreshed every few minutes and from the card's button) and
// the reports runs send. Every figure comes from home/ops.ts over data Dashed already has; nothing is invented, and a
// limit nobody has reported says so.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Clock3, Coins, Gauge, Info, RotateCw } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { ApiError, api, path } from '../api.ts';
import { AgentMark, NumberTicker, cx } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { useAgentMap, useNow } from '../hooks.ts';
import { fmtTokens, limitBars, runsToday, tokensToday, updatedAgo, workToday, type LimitBar } from './ops.ts';

const pad = (n: number) => String(n).padStart(2, '0');
/** Agent time as h:mm:ss, so the seconds roll while anyone works. */
const fmtClock = (sec: number) => `${Math.floor(sec / 3600)}:${pad(Math.floor((sec % 3600) / 60))}:${pad(Math.floor(sec % 60))}`;
const fmtShort = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
};
const fmtCount = (n: number) => Math.round(n).toLocaleString();
const fmtUsd = (n: number) => (n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);

/** The top three agents for a figure, each with its share as a bar that grows in: real data in the card's lower half. */
function Leaders({ rows, label, empty }: { rows: { agentId: string; value: number; text: string }[]; label: string; empty: string }) {
  const agents = useAgentMap();
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="td-lead td-lead--empty">{empty}</p>;
  return (
    <ol className="td-lead" aria-label={label}>
      {rows.slice(0, 3).map((r, i) => (
        <motion.li
          key={r.agentId}
          className="td-lead__row"
          layout="position"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: 'spring', stiffness: 300, damping: 30, delay: 0.06 * i }}
        >
          <AgentMark agent={agents[r.agentId] ?? { name: r.agentId, color: '#a4a29e', icon: 'bot' }} size={22} lamp={false} />
          <span className="td-lead__name">{agents[r.agentId]?.name ?? r.agentId}</span>
          <span className="td-lead__bar" aria-hidden>
            <motion.span
              initial={{ scaleX: 0 }}
              animate={{ scaleX: r.value / max }}
              transition={{ type: 'spring', stiffness: 120, damping: 22, delay: 0.1 + 0.06 * i }}
            />
          </span>
          <span className="td-lead__val mono">{r.text}</span>
        </motion.li>
      ))}
    </ol>
  );
}

function WorkTile({ now }: { now: number }) {
  const runs = useDashed((s) => s.runs);
  const agents = useAgentMap();
  const work = useMemo(() => workToday(runs, now), [runs, now]);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const popId = useId();
  useEffect(() => {
    if (!open) return undefined;
    const down = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [open]);
  const top = work.byAgent.slice(0, 8);
  const max = Math.max(1, ...top.map((a) => a.ms));
  return (
    <div
      className="td-tile td-tile--work tone-orange"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <span className="td-tile__label">
        <Clock3 aria-hidden />
        Agent time today
      </span>
      <span className={cx('td-tile__big', work.live > 0 && 'is-live')} data-today="hours">
        <NumberTicker value={Math.floor(work.ms / 1000)} format={fmtClock} />
      </span>
      <span className="td-tile__sub">
        {work.live > 0 ? (
          <span className="td-live">
            <span className="td-live__dot" aria-hidden />
            {work.live} {work.live === 1 ? 'turn' : 'turns'} working now
          </span>
        ) : (
          <span>Nothing working right now</span>
        )}
        <button type="button" className="td-link" aria-expanded={open} aria-controls={popId} onClick={() => setOpen((v) => !v)} disabled={!work.byAgent.length}>
          By agent
        </button>
      </span>
      <Leaders
        label="Most agent time today"
        empty="No agent has worked yet today. Time counts up here the moment one starts."
        rows={work.byAgent.map((a) => ({ agentId: a.agentId, value: a.ms, text: fmtShort(a.ms) }))}
      />
      <AnimatePresence>
        {open ? (
          <motion.div
            id={popId}
            className="td-pop"
            role="dialog"
            aria-label="Agent time today, by agent"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ type: 'spring', stiffness: 320, damping: 30 }}
          >
            <span className="td-pop__head">Agent time today</span>
            <ol className="td-pop__list">
              {top.map((a) => (
                <li key={a.agentId} className="td-pop__row">
                  <AgentMark agent={agents[a.agentId] ?? { name: a.agentId, color: '#a4a29e', icon: 'bot' }} size={24} lamp={false} />
                  <span className="td-pop__name">{agents[a.agentId]?.name ?? a.agentId}</span>
                  <span className="td-pop__bar" aria-hidden>
                    <span style={{ transform: `scaleX(${a.ms / max})` }} />
                  </span>
                  <span className="td-pop__val mono">{fmtShort(a.ms)}</span>
                </li>
              ))}
            </ol>
            <span className="td-pop__note">Time Claude Code reported for each turn, plus the turn running now. Waiting for you does not count.</span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function TokenTile({ now }: { now: number }) {
  const runs = useDashed((s) => s.runs);
  const t = useMemo(() => tokensToday(runs, now), [runs, now]);
  const short = fmtTokens(t.total);
  return (
    <div className="td-tile td-tile--tokens tone-black">
      <span className="td-tile__label">
        <Coins aria-hidden />
        Tokens used today
      </span>
      <span className="td-tile__big" data-today="tokens">
        <NumberTicker value={t.total} format={fmtCount} />
      </span>
      <span className="td-tile__sub td-split">
        <span>
          <span className="td-split__k is-in">In</span> <span className="mono">{fmtTokens(t.input).text}{fmtTokens(t.input).unit}</span>
        </span>
        <span>
          <span className="td-split__k is-out">Out</span> <span className="mono">{fmtTokens(t.output).text}{fmtTokens(t.output).unit}</span>
        </span>
        <span>
          <span className="td-split__k is-cache">Cache</span> <span className="mono">{fmtTokens(t.cacheRead + t.cacheWrite).text}{fmtTokens(t.cacheRead + t.cacheWrite).unit}</span>
        </span>
        {t.cost !== null ? (
          <span title="An API-equivalent estimate from Claude Code, not a bill: runs use your subscription.">
            <span className="td-split__k">Est.</span> <span className="mono">{fmtUsd(t.cost)}</span>
          </span>
        ) : null}
      </span>
      {t.total > 0 ? (
        <span className="td-mix" aria-hidden>
          {(
            [
              ['cache', t.cacheRead + t.cacheWrite],
              ['in', t.input],
              ['out', t.output],
            ] as const
          ).map(([k, v]) =>
            v > 0 ? (
              <motion.span
                key={k}
                className={`td-mix__seg is-${k}`}
                initial={{ flexGrow: 0 }}
                animate={{ flexGrow: Math.max(v / t.total, 0.012) }}
                transition={{ type: 'spring', stiffness: 110, damping: 22 }}
              />
            ) : null,
          )}
        </span>
      ) : null}
      <Leaders
        label="Most tokens today"
        empty="No tokens used yet today."
        rows={t.byAgent.map((a) => ({ agentId: a.agentId, value: a.total, text: fmtTokens(a.total).text + fmtTokens(a.total).unit }))}
      />
      <span className="fx-sr">
        {short.text}
        {short.unit} tokens from {t.runs} {t.runs === 1 ? 'run' : 'runs'} today.
      </span>
    </div>
  );
}

/** A reset time in local time: "3:00 pm" within the day, "Sat 3:00 pm" later in the week. */
function localReset(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const time = new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (t - now < 20 * 3_600_000) return time;
  const day = new Date(t).toLocaleDateString(undefined, { weekday: 'short' });
  return `${day} ${time}`;
}

function LimitRow({ bar }: { bar: LimitBar }) {
  // A sign-in without plan limits: one calm sentence, no bar and no percent.
  if (bar.key === 'plan') return <p className="td-limit__text td-limit__plain" data-limit="plan">{bar.text}</p>;
  const pct = bar.pct ?? (bar.tone === 'unknown' ? 0 : undefined);
  const stale = bar.age !== undefined && bar.age > 30 * 60_000;
  const sub = bar.pct !== undefined || bar.tone === 'unknown' ? bar.resetText || (bar.tone === 'unknown' ? bar.text : '') : bar.text;
  return (
    <div className={cx('td-limit', `is-${bar.tone}`)} data-limit={bar.key}>
      <span className="td-limit__head">
        <span className="td-limit__name">{bar.label}</span>
        <span className="td-limit__pct mono">{bar.pct !== undefined ? `${Math.round(bar.pct)}%` : bar.tone === 'unknown' ? '' : '?'}</span>
      </span>
      <span
        className={cx('td-limit__bar', pct === undefined && 'is-unknown')}
        {...(bar.pct !== undefined
          ? { role: 'meter', 'aria-label': `${bar.label} limit`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(bar.pct), 'aria-valuetext': bar.text }
          : { role: 'img', 'aria-label': `${bar.label} limit: ${bar.text}` })}
      >
        <span style={{ transform: `scaleX(${Math.min(100, pct ?? 0) / 100})` }} />
      </span>
      <span className="td-limit__text">
        {sub}
        {stale ? <span className="td-limit__age"> (heard {Math.round((bar.age ?? 0) / 60_000) >= 120 ? `${Math.round((bar.age ?? 0) / 3_600_000)} h` : `${Math.round((bar.age ?? 0) / 60_000)} min`} ago)</span> : null}
      </span>
    </div>
  );
}

/** A per-model weekly window: one compact line. */
function LimitMini({ bar }: { bar: LimitBar }) {
  return (
    <li className={cx('td-mini', `is-${bar.tone}`)} data-limit={bar.key}>
      <span className="td-mini__name">{bar.label}</span>
      <span className="td-mini__bar" aria-hidden>
        <span style={{ transform: `scaleX(${Math.min(100, bar.pct ?? 0) / 100})` }} />
      </span>
      <span className="td-mini__pct mono" title={bar.text}>
        {bar.pct !== undefined ? `${Math.round(bar.pct)}%` : bar.tone === 'at' ? 'Reached' : '?'}
      </span>
    </li>
  );
}

function LimitTile({ now }: { now: number }) {
  const claude = useDashed((s) => s.status?.claude);
  const bars = useMemo(() => limitBars(claude, now, (iso) => localReset(iso, now)), [claude, now]);
  const main = bars.filter((b) => !b.extra);
  const extras = bars.filter((b) => b.extra).slice(0, 4);
  const runs = useDashed((s) => s.runs);
  // A sign-in with no plan limits has nothing to draw. The card then says so in one line and shows today's runs by agent instead.
  const noLimits = main.length > 0 && main.every((b) => b.key === 'plan') && !extras.length;
  const todayRuns = useMemo(() => runsToday(runs, now), [runs, now]);
  const usage = claude?.usage;
  // The newest reading behind the two main bars (usage data or a run's report), for "Updated 2 min ago".
  const newest = [usage?.readAt, ...(['five_hour', 'seven_day'] as const).map((k) => claude?.limits?.[k]?.at)]
    .filter((s): s is string => !!s)
    .sort()
    .pop();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const nextAt = usage?.nextManualAt ? Date.parse(usage.nextManualAt) : 0;
  // The button comes back exactly when the server allows it again, not at the strip's next half-minute tick.
  const [, wake] = useState(0);
  useEffect(() => {
    const wait = nextAt - Date.now();
    if (wait <= 0) return undefined;
    const id = setTimeout(() => wake((n) => n + 1), wait + 50);
    return () => clearTimeout(id);
  }, [nextAt]);
  const waiting = nextAt > Date.now();
  const refreshing = busy || !!usage?.refreshing;
  const refresh = async () => {
    if (refreshing) return;
    setBusy(true);
    setSaid('');
    try {
      await api.post(path(ROUTES.claudeUsageRefresh));
    } catch (err) {
      setSaid(err instanceof ApiError ? err.message : 'Could not refresh just now.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="td-tile td-tile--limits">
      <span className="td-tile__label">
        <Gauge aria-hidden />
        <span className="td-tile__name">Claude plan usage</span>
        <span className="td-tile__hint" data-today="usage-age" title="Claude Code's own usage figures, checked every few minutes, plus what runs report.">
          {updatedAgo(newest, now) || 'Not read yet'}
        </span>
        <button
          type="button"
          className={cx('td-refresh', refreshing && 'is-spinning')}
          onClick={() => void refresh()}
          disabled={refreshing || waiting}
          aria-label={refreshing ? 'Refreshing Claude plan usage' : 'Refresh Claude plan usage'}
          title={refreshing ? 'Asking Claude Code now' : waiting ? 'Refreshed a moment ago' : 'Refresh now'}
        >
          <RotateCw aria-hidden />
        </button>
      </span>
      {noLimits ? (
        // A sign-in with no plan limits: the sentence and what Dashed can count instead (runs started today), set side by side on a
        // wide screen and stacked on a narrow one, so neither half floats in empty space.
        <div className="td-none" data-limit-state="none">
          <div className="td-none__note" role="note">
            <Info aria-hidden />
            {main.map((b) => (
              <LimitRow key={b.key} bar={b} />
            ))}
          </div>
          <div className="td-none__runs">
            <p className="td-none__title">Runs started today</p>
            <Leaders
              label="Runs started today"
              empty="No runs started yet today."
              rows={todayRuns.map((a) => ({ agentId: a.agentId, value: a.runs, text: `${a.runs} ${a.runs === 1 ? 'run' : 'runs'}` }))}
            />
          </div>
        </div>
      ) : (
        <div className="td-limits">
          {main.map((b) => (
            <LimitRow key={b.key} bar={b} />
          ))}
        </div>
      )}
      {extras.length ? (
        <ul className="td-minis" aria-label="Weekly limits per model">
          {extras.map((b) => (
            <LimitMini key={b.key} bar={b} />
          ))}
        </ul>
      ) : null}
      {said || (usage?.note && usage.available !== false) ? (
        <span className="td-limit__note" role="status">
          {said || usage?.note}
        </span>
      ) : null}
    </div>
  );
}

export default function TodayStrip({ active = true }: { active?: boolean }) {
  const runs = useDashed((s) => s.runs);
  const anyLive = runs.some((r) => !!r.turnStartedAt || r.status === 'working' || r.status === 'starting');
  // Every second while anything works (the clock rolls), every half minute otherwise; paused while Home is hidden.
  const now = useNow(anyLive ? 1000 : 30_000, active);
  return (
    <section className="td" aria-label="Today: agent time, tokens and the Claude plan limits">
      <WorkTile now={now} />
      <TokenTile now={now} />
      <LimitTile now={now} />
    </section>
  );
}
