// Home on a phone: one column in the order the owner checks it away from their
// desk. Needs you with Next up first (big Allow, Deny, Reply and Snooze buttons), then the live Today cards in a row
// that swipes sideways, then "Who is working": one row per agent with its small 2D figure, name, lamp, what it is doing
// and for how long, the busy ones first and the free ones folded under "Free (n)". The 3D studio is not drawn on a phone
// unless the person turns it on (battery and speed); the choice is kept per phone. Then the chains, compact, with Pause
// and Cancel. Every number comes from the same store and helpers as the desktop Home; nothing is invented here.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, History } from 'lucide-react';
import type { JobChain } from '../../../shared/types.ts';
import { studioColor } from '../../../shared/palette.ts';
import { Toggle, cx } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { useNow } from '../hooks.ts';
import { GLIDE } from '../fx/motion.ts';
import { buildBoard } from '../mission/model.ts';
import { buildWall, type WallCard } from '../mission/wall.ts';
import { POSE_WORD, figureLineParts, figureLook, figurePose, type FigurePose } from '../mission/figure.ts';
import { FlatFigure } from '../mission/Studio.tsx';
import MissionWall from '../mission/Wall.tsx';
import NeedsPanel from '../home/NeedsPanel.tsx';
import TodayStrip from '../home/TodayStrip.tsx';
import ChainsPanel from '../home/ChainsPanel.tsx';
import ComingUp from '../home/ComingUp.tsx';
import SpendMeter from '../home/SpendMeter.tsx';
import { crewGroups, elapsedWord, freeLabel, readStudio3D, writeStudio3D } from './nav.ts';
import { goToNextUp } from './PhoneShell.tsx';

/** True while the element is on screen, so its live counters can rest while it is scrolled away. */
function useOnScreen<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [on, setOn] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => setOn(entries.some((e) => e.isIntersecting)), { rootMargin: '80px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, on];
}

const LAMP: Record<FigurePose, string> = { idle: 'idle', working: 'working', needs: 'needs', finished: 'done', failed: 'failed' };

function CrewRow({ card, now }: { card: WallCard; now: number }) {
  const agent = useDashed((s) => s.agents.find((a) => a.id === card.agentId));
  const selectRun = useDashed((s) => s.selectRun);
  const selectAgent = useDashed((s) => s.selectAgent);
  const pose = figurePose(card.state);
  const paused = !!agent?.paused && pose === 'idle';
  const parts = paused ? { text: 'Paused' } : figureLineParts(card, pose, now);
  // Work that waits to start shows as a free figure in the studio; in a list it says so in words.
  const stateWord = paused ? 'Paused' : card.state === 'queued' ? 'Queued' : POSE_WORD[pose];
  const since = pose === 'working' || pose === 'needs' ? elapsedWord(card.startedAt, now) : '';
  const open = () => {
    if (pose === 'needs') goToNextUp();
    else if (card.primary?.runId) selectRun(card.primary.runId);
    else selectAgent(card.agentId);
  };
  const label = `${card.name}. ${stateWord}. ${parts.text}${since ? `, for ${since}` : ''}.${card.queue.length ? ` ${card.queue.length} waiting.` : ''}`;
  return (
    <li className={cx('pcrew__row', `is-${pose}`)} data-crew-agent={card.agentId}>
      <button type="button" className="pcrew__btn" onClick={open} aria-label={label}>
        <span className="pcrew__fig" aria-hidden>
          <FlatFigure pose={pose} color={studioColor(card.color)} look={figureLook(card.agentId, agent?.look)} />
        </span>
        <span className="pcrew__text" aria-hidden>
          <span className="pcrew__name">
            <span className={cx('st-lamp', `is-${LAMP[pose]}`)} />
            <span className="pcrew__who">{card.name}</span>
            <span className={cx('pcrew__state', `is-${LAMP[pose]}`)}>{stateWord}</span>
          </span>
          <span className="pcrew__line">{parts.text}</span>
          {since || card.queue.length ? (
            <span className="pcrew__meta">
              {since ? <span className="mono">{since}</span> : null}
              {card.queue.length ? <span>+{card.queue.length} waiting</span> : null}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function Crew({ active, actions }: { active: boolean; actions?: ReactNode }) {
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const jobs = useDashed((s) => s.jobs);
  const needs = useDashed((s) => s.needs);
  const steps = useDashed((s) => s.steps);
  const [ref, onScreen] = useOnScreen<HTMLElement>();
  // The elapsed words move in seconds for the first minute only, so a five second beat is plenty; none while hidden.
  const now = useNow(5000, active && onScreen);
  const board = useMemo(() => buildBoard({ agents, runs, jobs, needs, steps, now }), [agents, runs, jobs, needs, steps, now]);
  const wall = useMemo(() => buildWall(board, runs, steps), [board, runs, steps]);
  const cards = useMemo(() => {
    const byId = new Map(wall.cards.map((c) => [c.agentId, c]));
    if (wall.chief) byId.set(wall.chief.agentId, wall.chief);
    const order = [...board.lanes.filter((l) => l.isChief), ...board.lanes.filter((l) => !l.isChief)];
    return order.flatMap((l) => {
      const c = byId.get(l.agentId);
      return c ? [c] : [];
    });
  }, [wall, board.lanes]);
  const { busy, free } = useMemo(() => crewGroups(cards), [cards]);
  const [showFree, setShowFree] = useState(false);
  return (
    <section ref={ref} className={cx('pcrew ops-card', !onScreen && 'is-off')} aria-labelledby="pcrew-title">
      <header className="pcrew__head">
        <h2 className="ops-title" id="pcrew-title">
          Who is working
        </h2>
        <span className="pcrew__count mono">{busy.length ? `${busy.length} busy` : 'All free'}</span>
        {actions}
      </header>
      {busy.length ? (
        <ul className="pcrew__list">
          {busy.map((c) => (
            <CrewRow key={c.agentId} card={c} now={now} />
          ))}
        </ul>
      ) : cards.length ? (
        <p className="pcrew__quiet">Nobody is working right now. Every agent is free.</p>
      ) : (
        <p className="pcrew__quiet">Your agents show here once you add one.</p>
      )}
      {free.length ? (
        <>
          <button type="button" className="pcrew__fold" aria-expanded={showFree} aria-controls="pcrew-free" onClick={() => setShowFree((v) => !v)}>
            {freeLabel(free.length)}
            <ChevronDown aria-hidden className={cx(showFree && 'is-open')} />
          </button>
          <AnimatePresence initial={false}>
            {showFree ? (
              <motion.ul id="pcrew-free" className="pcrew__list pcrew__list--free" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={GLIDE}>
                {free.map((c) => (
                  <CrewRow key={c.agentId} card={c} now={now} />
                ))}
              </motion.ul>
            ) : null}
          </AnimatePresence>
        </>
      ) : null}
    </section>
  );
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export default function PhoneHome({ active, liveChains, onRecent, recentOpen, recentCount }: { active: boolean; liveChains: JobChain[]; onRecent: () => void; recentOpen: boolean; recentCount: number }) {
  const [studio, setStudio] = useState(() => readStudio3D(storage()));
  const [todayRef, todayOn] = useOnScreen<HTMLDivElement>();
  const toggleStudio = (on: boolean) => {
    setStudio(on);
    writeStudio3D(storage(), on);
  };
  return (
    <div className="hm hm--phone">
      <div className="hm-side">
        <NeedsPanel />
        <ComingUp />
        <SpendMeter />
      </div>
      <div className="hm-today" ref={todayRef}>
        <TodayStrip active={active && todayOn} />
      </div>
      <Crew
        active={active}
        actions={
          <button type="button" className={cx('pcrew__recent', recentOpen && 'is-open')} onClick={onRecent} aria-expanded={recentOpen} aria-controls="hm-recent">
            <History aria-hidden />
            Recent
            {recentCount ? <span className="mono">{recentCount}</span> : null}
          </button>
        }
      />
      <div className="pstudio">
        <div className="pstudio__row">
          <span className="pstudio__text">
            <span className="pstudio__label">Show 3D studio</span>
            <span className="pstudio__hint">The figures in 3D. Uses more battery, so it is off on a phone.</span>
          </span>
          <Toggle checked={studio} onChange={toggleStudio} label="Show 3D studio" />
        </div>
        {studio ? (
          <section className="hm-studio pstudio__stage" aria-label="Studio">
            <MissionWall active={active} chains={liveChains} />
          </section>
        ) : null}
      </div>
      <div className="hm-chains">
        <ChainsPanel />
      </div>
    </div>
  );
}
