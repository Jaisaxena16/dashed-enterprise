// The handshake: Dashed meeting your Claude Code. A thin line runs between the Dashed mark and a Claude Code node.
//  - Checking: the line draws itself and a small orange pulse travels along it, again and again.
//  - Connected: the line settles solid ink and the node shows the version, with a check that only a real success earns.
//  - Not signed in (or not reached): the line stops half way, and the node says so. There is never a check on a failure.
// Under reduced motion nothing draws and nothing pulses: the line is simply there, and the state changes with a fade.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { animate, motion, useMotionValue } from 'motion/react';
import { DashedMark } from '../panels/TopBar.tsx';
import type { ConnectView } from './welcomeLogic.ts';
import { useBootGone } from './welcomeOpen.ts';

const DOT = 12;

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setW(Math.round(el.getBoundingClientRect().width));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** The orange pulse. It travels the length of the line on repeat, only while the check is running. */
function Pulse({ width, active }: { width: number; active: boolean }) {
  const x = useMotionValue(0);
  const o = useMotionValue(0);
  useEffect(() => {
    if (!active || width <= DOT) {
      o.set(0);
      return;
    }
    x.set(0);
    const move = animate(x, [0, width - DOT], { duration: 1.5, ease: [0.45, 0, 0.2, 1], repeat: Infinity, repeatDelay: 0.25 });
    const fade = animate(o, [0, 1, 1, 0], { duration: 1.5, times: [0, 0.12, 0.86, 1], repeat: Infinity, repeatDelay: 0.25 });
    return () => {
      move.stop();
      fade.stop();
    };
  }, [active, width, x, o]);
  return <motion.span className="wl-pulse" aria-hidden style={{ x, opacity: o, width: DOT, height: DOT }} />;
}

export function Handshake({ view, reduced }: { view: ConnectView; reduced: boolean }) {
  const [trackRef, width] = useWidth<HTMLDivElement>();
  const checking = view.kind === 'checking';
  const connected = view.kind === 'connected';
  const stopped = !checking && !connected;
  // While the first check runs the line draws to its full length; the answer then settles it (full) or pulls it back to half.
  const target = checking ? 1 : view.reach;
  const mid = width / 2;
  // The line starts drawing only once the boot screen has gone, so the first draw is seen.
  const booted = useBootGone();
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (booted) setDrawn(true);
  }, [booted]);

  return (
    <div className={`wl-hand is-${view.kind}`} role="img" aria-label={`Dashed and Claude Code: ${view.nodeWord}${view.version ? `, version ${view.version}` : ''}`}>
      <div className="wl-hand__end wl-hand__end--dashed">
        <DashedMark size={64} />
        <span className="wl-hand__name">Dashed</span>
      </div>

      <div className="wl-hand__track" ref={trackRef}>
        {width > 0 ? (
          <svg className="wl-hand__svg" width={width} height={40} viewBox={`0 0 ${width} 40`} aria-hidden focusable="false">
            {/* the road not yet travelled: faint dots, so a stopped line still shows where it was going */}
            <path d={`M0 20 H${width}`} className="wl-hand__ghost" />
            <motion.path
              d={`M0 20 H${width}`}
              className="wl-hand__line"
              pathLength={1}
              initial={reduced ? false : { pathLength: 0 }}
              animate={{ pathLength: drawn || reduced ? target : 0, strokeWidth: connected ? 3 : 2 }}
              transition={reduced ? { duration: 0 } : { pathLength: { duration: checking ? 1.0 : 0.7, ease: [0.22, 1, 0.36, 1] }, strokeWidth: { duration: 0.4 } }}
            />
          </svg>
        ) : null}
        {!reduced ? <Pulse width={width} active={checking && booted} /> : null}
        {/* where the line stopped: a short bar, never a mark that looks like success */}
        {width > 0 && stopped ? (
          <motion.span
            className="wl-hand__stop"
            aria-hidden
            style={{ left: mid }}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scaleY: 0.2 }}
            animate={{ opacity: 1, scaleY: 1 }}
            transition={reduced ? { duration: 0.2 } : { delay: 0.55, type: 'spring', stiffness: 380, damping: 32 }}
          />
        ) : null}
      </div>

      <div className="wl-hand__end wl-hand__end--node">
        <div className={`wl-node is-${view.kind}`}>
          <span className="wl-node__title">Claude Code</span>
          <span className="wl-node__state">
            {connected && view.version ? <span className="wl-node__version">v{view.version.replace(/^v/i, '')}</span> : null}
            {connected && !view.version ? <span className="wl-node__word">{view.nodeWord}</span> : null}
            {!connected ? <span className={`wl-node__word${checking ? '' : ' is-alert'}`}>{view.nodeWord}</span> : null}
            {view.showTick ? <Tick reduced={reduced} /> : null}
          </span>
        </div>
      </div>
    </div>
  );
}

/** The check: only ever rendered for a real success (ConnectView.showTick). */
function Tick({ reduced }: { reduced: boolean }) {
  return (
    <motion.svg className="wl-tick" width="22" height="22" viewBox="0 0 22 22" aria-hidden focusable="false" initial={reduced ? { opacity: 0 } : { scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={reduced ? { duration: 0.2 } : { delay: 0.5, type: 'spring', stiffness: 420, damping: 26 }}>
      <circle cx="11" cy="11" r="11" className="wl-tick__disc" />
      <motion.path d="M6.2 11.4l3.2 3.2 6.4-6.8" className="wl-tick__mark" fill="none" pathLength={1} initial={reduced ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={reduced ? { duration: 0 } : { delay: 0.62, duration: 0.32, ease: [0.22, 1, 0.36, 1] }} />
    </motion.svg>
  );
}
