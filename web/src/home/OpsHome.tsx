// Home. It answers, in the order the owner
// glances: what did the agents do today (the Today strip: agent time counting up live, tokens used, the Claude plan's
// limits), who is working right now and on what (the studio: a small 3D figure per agent, mission/Wall.tsx, with a
// running chain drawn as an orange line from figure to figure), does anything need me (Needs you), and the chains
// (build one, follow it, pause or cancel it, and hand out tasks by dragging them onto a figure or a chain). The old
// summary row (date, briefing, "Quiet so far today") is gone; Recent opens from the studio header. The page scrolls
// when the window is short, so nothing is cramped. Every number comes from home/ops.ts over data Dashed already has.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, type Variants } from 'motion/react';
import { AlertTriangle, Check, CircleDot, History, Inbox, Link2, Play, Send, Square, SquareTerminal, UserPlus, X } from 'lucide-react';
import type { AgentDef } from '../../../shared/types.ts';
import { AgentMark, cx } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { clockTime, dayLabel, openChainBuilder, sameLocalDay, useAgentMap, useMediaQuery, useNow } from '../hooks.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { GLIDE } from '../fx/motion.ts';
import MissionWall from '../mission/Wall.tsx';
import NeedsPanel from './NeedsPanel.tsx';
import TodayStrip from './TodayStrip.tsx';
import ChainsPanel from './ChainsPanel.tsx';
import ComingUp from './ComingUp.tsx';
import SpendMeter from './SpendMeter.tsx';
import ChainBuilder from './ChainBuilder.tsx';
import { feed, type FeedItem } from './ops.ts';
import PhoneHome from '../phone/PhoneHome.tsx';
import { PHONE_QUERY } from '../phone/nav.ts';

const STAGE: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.06, delayChildren: 0.02 } } };
const TILE: Variants = { hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: GLIDE } };

/** The studio header's actions: New chain, New agent (the same New agent start as the Agents page and Ctrl K), and the
 * Recent feed (moved here from the old summary row). New chain stays the one orange action; the others are white. */
function StudioActions({ onRecent, recentCount, recentOpen }: { onRecent: () => void; recentCount: number; recentOpen: boolean }) {
  return (
    <span className="hm-actions">
      <button type="button" className="hm-chain-btn" onClick={() => openChainBuilder()}>
        <Link2 aria-hidden />
        New chain
      </button>
      <button type="button" className="hm-recent-btn" onClick={() => useDashed.getState().openAgentEditor({ mode: 'wizard' })}>
        <UserPlus aria-hidden />
        New agent
      </button>
      <button type="button" className={cx('hm-recent-btn', recentOpen && 'is-open')} onClick={onRecent} aria-expanded={recentOpen} aria-controls="hm-recent">
        <History aria-hidden />
        Recent
        {recentCount ? <span className="hm-recent-btn__n mono">{recentCount}</span> : null}
      </button>
    </span>
  );
}

// ---------------------------------------------------------------- Recent: the feed, in a drawer

const FEED_WORD: Record<FeedItem['kind'], string> = {
  started: 'Started',
  finished: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
  need: 'Needs you',
  decided: 'Decided',
  request: 'Request in',
  assigned: 'Assigned',
};
const FEED_ICON: Record<FeedItem['kind'], typeof Check> = {
  started: Play,
  finished: Check,
  failed: AlertTriangle,
  stopped: Square,
  need: CircleDot,
  decided: Check,
  request: Inbox,
  assigned: Send,
};

const FeedRow = memo(function FeedRow({ item, agent, now, onOpen }: { item: FeedItem; agent?: AgentDef; now: number; onOpen: (item: FeedItem) => void }) {
  const Icon = FEED_ICON[item.kind];
  const day = sameLocalDay(new Date(item.at), new Date(now));
  return (
    <motion.li layout="position" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} transition={GLIDE} className={cx('feed__row', `is-${item.kind}`)}>
      <button type="button" className="feed__btn" onClick={() => onOpen(item)} data-kn-row>
        <span className="feed__time mono">{day ? clockTime(new Date(item.at).toISOString()) : dayLabel(new Date(item.at).toISOString(), now)}</span>
        <span className="feed__who" aria-hidden>
          {agent ? (
            <AgentMark agent={agent} size={24} lamp={false} />
          ) : (
            <span className="feed__dot">
              <SquareTerminal />
            </span>
          )}
        </span>
        <span className="feed__text">
          <span className="feed__line">
            <span className="feed__kind">
              <Icon aria-hidden />
              {FEED_WORD[item.kind]}
            </span>
            {agent ? <span className="feed__agent">{agent.name}</span> : null}
          </span>
          <span className="feed__title">{item.text}</span>
          {item.sub ? <span className="feed__sub">{item.sub}</span> : null}
        </span>
      </button>
    </motion.li>
  );
});

function useFeedItems(now: number): FeedItem[] {
  const runs = useDashed((s) => s.runs);
  const needs = useDashed((s) => s.needs);
  const requests = useDashed((s) => s.requests);
  const jobs = useDashed((s) => s.jobs);
  return useMemo(() => feed({ runs, needs, requests, jobs, now, limit: 40 }), [runs, needs, requests, jobs, now]);
}

function Recent({ open, onClose, items, now }: { open: boolean; onClose: () => void; items: FeedItem[]; now: number }) {
  const selectRun = useDashed((s) => s.selectRun);
  const selectRequest = useDashed((s) => s.selectRequest);
  const setView = useDashed((s) => s.setView);
  const agents = useAgentMap();
  const panel = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    back.current = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && !panel.current?.contains(t) && !t.closest('.hm-recent-btn')) onClose();
    };
    document.addEventListener('pointerdown', down, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      back.current?.focus?.({ preventScroll: true });
    };
  }, [open, onClose]);
  const openItem = (item: FeedItem) => {
    if (item.runId) selectRun(item.runId);
    else if (item.requestId !== undefined) {
      setView('requests');
      selectRequest(item.requestId);
    } else if (item.needId) document.querySelector<HTMLElement>('[data-next-up]')?.focus();
    onClose();
  };
  return (
    <AnimatePresence>
      {open ? (
        <motion.aside
          ref={panel}
          id="hm-recent"
          className="hm-recent"
          role="dialog"
          aria-label="Recent activity"
          tabIndex={-1}
          initial={{ opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 24, transition: { duration: 0.16 } }}
          transition={{ type: 'spring', stiffness: 320, damping: 34 }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onClose();
            }
          }}
        >
          <header className="hm-recent__head">
            <h2 className="ops-title">Recent</h2>
            <span className="ops-card__meta">Last two days</span>
            <button type="button" className="hm-icon-btn" aria-label="Close Recent" onClick={onClose}>
              <X aria-hidden />
            </button>
          </header>
          {items.length ? (
            <ol className="feed" aria-live="polite" aria-relevant="additions">
              <AnimatePresence initial={false}>
                {items.map((it) => (
                  <FeedRow key={it.key} item={it} agent={it.agentId ? agents[it.agentId] : undefined} now={now} onOpen={openItem} />
                ))}
              </AnimatePresence>
            </ol>
          ) : (
            <p className="ops-empty">Runs, requests and decisions from the last two days show here as they happen.</p>
          )}
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}

// ---------------------------------------------------------------- the page

const LIVE_CHAIN = new Set(['running', 'paused', 'waiting', 'stopped']);

export default function OpsHome({ active = true }: { active?: boolean }) {
  const narrow = useMediaQuery('(max-width: 1179.98px)');
  // A phone gets its own one-column Home: Needs you first, no 3D unless asked for.
  const phone = useMediaQuery(PHONE_QUERY);
  const stageAnchor = useFxAnchor<HTMLElement>('floor:stage');
  const [recent, setRecent] = useState(false);
  const now = useNow(30_000, active);
  const items = useFeedItems(now);
  const today = items.filter((i) => sameLocalDay(new Date(i.at), new Date(now))).length;
  const jobChains = useDashed((s) => s.jobChains);
  const liveChains = useMemo(() => jobChains.filter((c) => LIVE_CHAIN.has(c.status)), [jobChains]);
  useEffect(() => {
    if (!active) setRecent(false);
  }, [active]);
  if (phone) {
    return (
      <>
        <h1 className="fx-sr">Home</h1>
        <PhoneHome active={active} liveChains={liveChains} onRecent={() => setRecent((v) => !v)} recentOpen={recent} recentCount={today} />
        <Recent open={recent} onClose={() => setRecent(false)} items={items} now={now} />
        <ChainBuilder />
      </>
    );
  }
  return (
    <motion.div className={cx('hm', narrow && 'is-narrow')} variants={STAGE} initial="hidden" animate="show">
      <h1 className="fx-sr">Home</h1>
      <motion.div className="hm-today" variants={TILE}>
        <TodayStrip active={active} />
      </motion.div>
      <motion.section className="hm-studio" variants={TILE} ref={stageAnchor} aria-label="Who is working">
        <MissionWall active={active} chains={liveChains} actions={<StudioActions onRecent={() => setRecent((v) => !v)} recentCount={today} recentOpen={recent} />} />
      </motion.section>
      <motion.div className="hm-side" variants={TILE}>
        <NeedsPanel />
        <ComingUp />
      </motion.div>
      <motion.div className="hm-chains" variants={TILE}>
        <ChainsPanel />
      </motion.div>
      <motion.div className="hm-spend" variants={TILE}>
        <SpendMeter />
      </motion.div>
      <Recent open={recent} onClose={() => setRecent(false)} items={items} now={now} />
      <ChainBuilder />
    </motion.div>
  );
}
