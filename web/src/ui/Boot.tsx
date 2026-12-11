// Loading, designed. The first screen is the shell itself in glass skeletons: the rail,
// the top bar with the Dashed mark settling in and a progress line tied to the snapshot load, and Home's panels as
// skeletons with a soft light sweep. When the snapshot lands, the line completes, the skeleton fades and the real panels
// rise in their stagger underneath. It never holds the app back for more than 1.2 s from the first paint, and on a
// reload in the same browser session the mark's entrance is skipped (the skeleton simply hands over). Reduced motion
// (the system setting or Settings > Motion: Reduced) turns all of it into plain fades.
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { DashedMark } from '../panels/TopBar.tsx';
import { motionReduced } from '../fx/prefs.ts';
import './loading.css';
import '../home/today.css';

// ---------------------------------------------------------------- the progress of the first load

let progress = 0.06;
const subs = new Set<() => void>();
/** Moves the boot line forward (never back). Stages: request sent, answer received, snapshot applied. */
export function setBootProgress(p: number): void {
  if (p <= progress) return;
  progress = Math.min(1, p);
  subs.forEach((fn) => fn());
}
const useBootProgress = () =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => progress,
  );

const SEEN_KEY = 'dashed.entry.seen';
const MAX_HOLD_MS = 1200;
const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
/** True the first time Dashed opens in this browser session (the mark gets its entrance only then). */
export const firstEntry = (() => {
  try {
    const seen = sessionStorage.getItem(SEEN_KEY);
    sessionStorage.setItem(SEEN_KEY, '1');
    return !seen;
  } catch {
    return true;
  }
})();

// ---------------------------------------------------------------- skeleton pieces

/** One skeleton block: a quiet glass shape with a soft light sweep (transform only). */
export function Skel({ w, h = 12, r, className, style }: { w?: number | string; h?: number | string; r?: number; className?: string; style?: CSSProperties }) {
  return <span className={className ? `skel ${className}` : 'skel'} style={{ width: w, height: h, borderRadius: r, ...style }} aria-hidden />;
}

/** A few text lines of decreasing width. */
export function SkelLines({ n = 3, gap = 10, first = '72%' }: { n?: number; gap?: number; first?: string }) {
  const widths = [first, '92%', '64%', '84%', '48%'];
  return (
    <span className="skel-lines" style={{ gap }} aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <Skel key={i} w={widths[i % widths.length]} h={10} />
      ))}
    </span>
  );
}

/** Skeleton rows for a list or a run's steps while they load. */
export function SkelRows({ n = 4, label = 'Loading' }: { n?: number; label?: string }) {
  return (
    <div className="skel-rows" role="status" aria-label={label}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="skel-row" style={{ ['--i' as string]: i }}>
          <Skel w={28} h={28} r={8} />
          <span className="skel-row__text">
            <Skel w={`${68 - (i % 3) * 12}%`} h={11} />
            <Skel w={`${44 + (i % 2) * 18}%`} h={9} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Home's skeleton: the same areas as Home (home/OpsHome.tsx): the Today strip, the studio and Needs you. */
function HomeSkeleton() {
  return (
    <div className="hm boot-ops">
      {/* The live Today strip (home/TodayStrip.tsx): agent time, tokens, and the Claude plan limits. */}
      <div className="hm-today">
        <div className="td">
          <div className="td-tile boot-glass">
            <Skel w={120} h={11} />
            <Skel w={180} h={44} r={8} />
            <Skel w={140} h={10} />
          </div>
          <div className="td-tile boot-glass">
            <Skel w={130} h={11} />
            <Skel w={220} h={44} r={8} />
            <Skel w={200} h={10} />
          </div>
          <div className="td-tile boot-glass">
            <Skel w={140} h={11} />
            <Skel w="100%" h={8} r={4} />
            <Skel w="100%" h={8} r={4} />
          </div>
        </div>
      </div>
      <div className="hm-studio boot-glass boot-studio">
        <Skel w="44%" h={14} />
        <span className="boot-studio__grid" aria-label="Loading your agents">
          {Array.from({ length: 14 }, (_, i) => (
            <span key={i} className="boot-studio__fig">
              <Skel w={96} h={68} r={10} />
              <Skel w={72} h={10} />
            </span>
          ))}
        </span>
      </div>
      <div className="hm-side">
        <div className="ops-card ops-needs boot-glass">
          <Skel w={110} h={16} r={6} />
          <SkelRows n={3} label="Loading Needs you" />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the boot screen

export function BootScreen({ slow, ready, onDone }: { slow: boolean; ready: boolean; onDone: () => void }) {
  const p = useBootProgress();
  const [leaving, setLeaving] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!ready) return;
    setBootProgress(1);
    // The mark's entrance (first visit in the session) gets to settle, but never past 1.2 s from the first paint.
    const elapsed = performance.now() - t0;
    const hold = motionReduced() ? 0 : firstEntry ? Math.max(180, Math.min(MAX_HOLD_MS, 620) - elapsed) : 120;
    const a = setTimeout(() => setLeaving(true), Math.max(0, Math.min(hold, MAX_HOLD_MS - elapsed)));
    return () => clearTimeout(a);
  }, [ready]);
  useEffect(() => {
    if (!leaving) return;
    const b = setTimeout(() => done.current(), motionReduced() ? 160 : 380);
    return () => clearTimeout(b);
  }, [leaving]);
  return (
    <div className={`boot${leaving ? ' is-leaving' : ''}${firstEntry ? ' is-first' : ''}`} aria-busy={!ready} role="status" aria-label={ready ? 'Dashed is ready' : 'Connecting to Dashed'}>
      <aside className="boot__rail" aria-hidden>
        <Skel w={36} h={36} r={10} />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skel key={i} w={22} h={22} r={7} style={{ ['--i' as string]: i } as CSSProperties} />
        ))}
      </aside>
      <header className="boot__top">
        <span className="boot__mark">
          <DashedMark size={22} />
          <span className="boot__word">Dashed</span>
        </span>
        <span className="boot__status">{slow ? 'Dashed is not answering yet. Check that it is still running, or start it again from its desktop shortcut.' : ready ? 'Ready' : 'Connecting to Dashed'}</span>
        <span className="boot__line" aria-hidden>
          <span className="boot__fill" style={{ transform: `scaleX(${p})` }} />
        </span>
      </header>
      <main className="boot__main" aria-hidden>
        <HomeSkeleton />
      </main>
    </div>
  );
}
