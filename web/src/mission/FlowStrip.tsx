// The flow strip: every real piece of work is a small token, tinted by its agent's colour,
// flowing left to right through Waiting, Assigned, Working, Needs you and Done. Stage counts sit above each segment and
// roll when they change. Finished work drops into the Today ring at the right, which fills toward the day's goal (the
// person's own number, else yesterday's finished count, else 10). Hover a token for its title and agent; click it to
// bring that agent's card into view. Transform-only motion; with reduced motion there is no flow, only the counts.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { studioColor } from '../../../shared/palette.ts';
import type { AgentDef } from '../../../shared/types.ts';
import { NumberTicker, cx, softAgent } from '../ui/kit.tsx';
import { fmtInt } from '../hooks.ts';
import { FLOW_LABEL, FLOW_STAGES, type FlowStage, type FlowToken } from './flow.ts';
import { focusAgentCard } from './live.ts';
import type { DoneEvent } from './wall.ts';

const TOKEN = 12;
const STEP = 18;
const ROWS = 2;
const TRACK_Y = 44;
/** The Today ring's drawn size. */
const RING = 76;
const TOKEN_SPRING = { type: 'spring', stiffness: 150, damping: 22, mass: 0.9 } as const;

interface Pos {
  x: number;
  y: number;
}

interface Props {
  tokens: FlowToken[];
  counts: Record<FlowStage, number>;
  agents: ReadonlyMap<string, AgentDef>;
  done: DoneEvent[];
  live: boolean;
  reduced: boolean;
  goal: number;
  goalSource: 'saved' | 'yesterday' | 'default';
}

function GoalRing({ done, goal, source, pulse }: { done: number; goal: number; source: Props['goalSource']; pulse: number }) {
  const r = 27;
  const c = 2 * Math.PI * r;
  const share = Math.min(1, goal > 0 ? done / goal : 0);
  const why = source === 'saved' ? 'your daily goal' : source === 'yesterday' ? 'yesterday’s finished count' : 'the default goal of 10';
  return (
    <div className="mc-goal" role="img" aria-label={`Today: ${done} of ${goal} finished. The goal is ${why}.`} title={`Goal: ${why}`}>
      <svg viewBox="0 0 64 64" width={RING} height={RING} aria-hidden>
        <circle className="mc-goal__track" cx="32" cy="32" r={r} />
        <circle className="mc-goal__fill" cx="32" cy="32" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - share)} transform="rotate(-90 32 32)" style={{ ['--goal-c' as string]: c }} />
      </svg>
      {pulse ? <span key={pulse} className="mc-goal__pulse" aria-hidden /> : null}
      <span className="mc-goal__num" aria-hidden>
        <NumberTicker value={done} format={fmtInt} />
        <span className="mc-goal__of">of {goal}</span>
      </span>
      <span className="mc-goal__label" aria-hidden>
        Today
      </span>
    </div>
  );
}

/**
 * A finished token on its way into the ring. It runs on the compositor (the Web Animations API on transform and opacity)
 * rather than through React state, so the drop costs nothing on the main thread while the wall settles around it.
 */
function DropToken({ from, to, color, onDone }: { from: Pos; to: Pos; color: string; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  const ref = useCallback(
    (el: HTMLSpanElement | null) => {
      if (!el) return undefined;
      const mid = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - 22 };
      const t = (p: Pos, s: number) => `translate(${p.x}px, ${p.y}px) scale(${s})`;
      let anim: Animation | undefined;
      try {
        anim = el.animate(
          [
            { transform: t(from, 1), opacity: 1, offset: 0 },
            { transform: t(mid, 1.1), opacity: 1, offset: 0.5 },
            { transform: t(to, 0.4), opacity: 0, offset: 1 },
          ],
          { duration: 900, easing: 'cubic-bezier(0.45, 0, 0.2, 1)', fill: 'forwards' },
        );
        anim.onfinish = () => done.current();
      } catch {
        done.current();
      }
      return () => anim?.cancel();
    },
    [from, to],
  );
  return <span ref={ref} className="mc-token mc-token--drop" aria-hidden style={{ ['--tc' as string]: softAgent(color), transform: `translate(${from.x}px, ${from.y}px)` }} />;
}

export const FlowStrip = memo(function FlowStrip({ tokens, counts, agents, done, live, reduced, goal, goalSource }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [ringAt, setRingAt] = useState<Pos>({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return undefined;
    const measure = () => {
      setW(el.clientWidth);
      const host = el.getBoundingClientRect();
      const ring = ringRef.current?.getBoundingClientRect();
      if (ring) setRingAt({ x: ring.left - host.left + ring.width / 2 - TOKEN / 2, y: ring.top - host.top + ring.height / 2 - TOKEN / 2 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Five equal segments across the strip; the ring sits just past the end of the Done segment.
  const ringW = RING + 14;
  const segW = Math.max(60, (w - ringW) / FLOW_STAGES.length);
  const perRow = Math.max(1, Math.floor((segW - 18) / STEP));
  const positions = useMemo(() => {
    const out = new Map<string, Pos>();
    const extra: Partial<Record<FlowStage, number>> = {};
    const index: Partial<Record<FlowStage, number>> = {};
    for (const t of tokens) {
      const i = index[t.stage] ?? 0;
      index[t.stage] = i + 1;
      if (i >= perRow * ROWS) {
        extra[t.stage] = (extra[t.stage] ?? 0) + 1;
        continue;
      }
      const s = FLOW_STAGES.indexOf(t.stage);
      out.set(t.key, { x: s * segW + 10 + (i % perRow) * STEP, y: TRACK_Y + Math.floor(i / perRow) * 16 });
    }
    return { out, extra };
  }, [tokens, segW, perRow]);

  // Where each token was last drawn, so a finished one can drop into the ring from there; and which tokens are new.
  const last = useRef(new Map<string, Pos>());
  const seen = useRef<Set<string> | undefined>(undefined);
  const isNew = (key: string) => !!seen.current && !seen.current.has(key);
  // Finished tokens drop into the ring one frame after the change lands, so the drop never shares a frame with the
  // card's own settled tick and the reflow of the wall.
  const [drops, setDrops] = useState<(DoneEvent & { from: Pos })[]>([]);
  useEffect(() => {
    if (!live || reduced || !done.length) return undefined;
    const list = done.map((d) => ({ ...d, from: last.current.get(d.key) })).filter((d): d is DoneEvent & { from: Pos } => !!d.from);
    if (!list.length) return undefined;
    const id = requestAnimationFrame(() => setDrops((all) => [...all.filter((a) => !list.some((l) => l.key === a.key)), ...list].slice(-6)));
    return () => cancelAnimationFrame(id);
  }, [done, live, reduced]);
  useLayoutEffect(() => {
    for (const [k, p] of positions.out) last.current.set(k, p);
    seen.current = new Set(tokens.map((t) => t.key));
  }, [positions, tokens]);

  const [hover, setHover] = useState<{ t: FlowToken; p: Pos } | undefined>();
  const [pulse, setPulse] = useState(0);
  const summary = FLOW_STAGES.map((s) => `${counts[s]} ${FLOW_LABEL[s].toLowerCase()}`).join(', ');
  // A stage with no token on its rail is drawn as a quiet empty lane, not a box (glass.css, "is-empty").
  const held = useMemo(() => new Set<FlowStage>(tokens.map((t) => t.stage)), [tokens]);

  return (
    <div className="mc-flow-wrap">
      <div ref={wrap} className="mc-flow" role="group" aria-label={`Work in flow: ${summary}.`}>
        {FLOW_STAGES.map((s, i) => (
          <div key={s} className={cx('mc-flow__seg', `mc-flow__seg--${s}`, !held.has(s) && 'is-empty')} style={{ left: i * segW, width: segW }}>
            <span className="mc-flow__head">
              <span className="mc-flow__label">{FLOW_LABEL[s]}</span>
              <NumberTicker value={counts[s]} format={fmtInt} className="mc-flow__count" />
              {positions.extra[s] ? <span className="mc-flow__more">and {positions.extra[s]} more</span> : null}
            </span>
            <span className="mc-flow__track" aria-hidden />
            {i < FLOW_STAGES.length - 1 ? <span className="mc-flow__arrow" aria-hidden /> : null}
          </div>
        ))}
        {!reduced
          ? tokens.map((t) => {
              const p = positions.out.get(t.key);
              if (!p) return null;
              const fresh = live && isNew(t.key);
              const color = studioColor(agents.get(t.agentId)?.color);
              return (
                <motion.button
                  key={t.key}
                  type="button"
                  tabIndex={-1}
                  aria-hidden
                  className="mc-token"
                  data-key={t.key}
                  data-agent={t.agentId}
                  style={{ ['--tc' as string]: softAgent(color) }}
                  initial={fresh ? { x: p.x - 28, y: p.y, opacity: 0, scale: 0.5 } : false}
                  animate={{ x: p.x, y: p.y, opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.4, transition: { duration: 0.2 } }}
                  transition={TOKEN_SPRING}
                  onPointerEnter={() => setHover({ t, p })}
                  onPointerLeave={() => setHover((h) => (h?.t.key === t.key ? undefined : h))}
                  onClick={() => focusAgentCard(t.agentId)}
                />
              );
            })
          : null}
        {drops.map((d) => (
          <DropToken
            key={`drop-${d.key}`}
            from={d.from}
            to={ringAt}
            color={studioColor(agents.get(d.agentId)?.color)}
            onDone={() => {
              setPulse((n) => n + 1);
              setDrops((all) => all.filter((x) => x.key !== d.key));
            }}
          />
        ))}
        <AnimatePresence>
          {hover ? (
            <motion.span
              key={hover.t.key}
              className="mc-flow__tip"
              role="tooltip"
              style={{ left: hover.p.x + TOKEN / 2, top: hover.p.y - 8 }}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.1 } }}
              transition={{ duration: 0.16 }}
            >
              <span className="mc-flow__tip-title">{hover.t.title}</span>
              <span className="mc-flow__tip-who">
                {agents.get(hover.t.agentId)?.name ?? 'An agent'}, {FLOW_LABEL[hover.t.stage].toLowerCase()}
              </span>
            </motion.span>
          ) : null}
        </AnimatePresence>
        <div ref={ringRef} className="mc-flow__ring" style={{ left: FLOW_STAGES.length * segW + 6 }}>
          <GoalRing done={counts.done} goal={goal} source={goalSource} pulse={pulse} />
        </div>
      </div>
    </div>
  );
});
