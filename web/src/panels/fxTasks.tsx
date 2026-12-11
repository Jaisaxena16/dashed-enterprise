// Shared pieces for the task, run, agent and command animations.
// Everything here is keyed off real state or bus events, animates transform and opacity only, and
// shows a still or cross-fade state when motion is reduced. Styles live in fx-tasks.css.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { AnimatePresence, animate, motion, useAnimate } from 'motion/react';
import { fx, type FxEvent } from '../fx/bus.ts';
import { KNOCK_T, KNOCK_X, SHAKE_T, SHAKE_X, SNAP, useFxEvent } from '../fx/motion.ts';
import { motionReduced } from '../fx/prefs.ts';
import { cx } from '../ui/kit.tsx';
import { bumpCount, dropCount } from './fxLogic.ts';
import './fx-tasks.css';

// ---------------------------------------------------------------- relay source marks

/** Tell the effect layer where the owner acted, before the request goes out. Never throws. */
export function markSourceEl(key: string, el: Element | null | undefined): void {
  try {
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    fx.markSource(key, r);
  } catch {
    // an animation hint must never get in the way of the action
  }
}

/** Mark a single point (a drop position) as the source. */
export function markSourcePoint(key: string, x: number, y: number, size = 24): void {
  try {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    fx.markSource(key, { left: x - size / 2, top: y - size / 2, width: size, height: size });
  } catch {
    // see markSourceEl
  }
}

// ---------------------------------------------------------------- live ring

/**
 * A rotating ring in an agent's colour, drawn just outside its parent. The parent needs
 * position: relative. Static under reduced motion (see fx-tasks.css).
 */
export function LiveRing({ color, shape = 'card' }: { color: string; shape?: 'card' | 'chip' | 'avatar' | 'tile' }) {
  return (
    <span className={cx('fx-ring', `fx-ring--${shape}`)} style={{ '--fx-c': color } as CSSProperties} aria-hidden>
      <i className="fx-ring__spin" />
    </span>
  );
}

// ---------------------------------------------------------------- rolling and swapping

/** A number that rolls (old value rises out, new value rises in) when it changes. */
export function RollNumber({ value }: { value: number }) {
  return (
    <span className="fx-roll">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={value}
          className="fx-roll__n"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={SNAP}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** Cross-fades its content whenever `k` changes (status pills). */
export function Swap({ k, children }: { k: string; children: ReactNode }) {
  return (
    <span className="fx-swap">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={k}
          className="fx-swap__item"
          initial={{ opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.92 }}
          transition={SNAP}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** Text that rolls in from 6 px below when `k` changes (the dock chip's current step). */
export function StepRoll({ k, children }: { k: string; children: ReactNode }) {
  return (
    <span className="fx-steproll">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={k}
          className="fx-steproll__line"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={SNAP}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/**
 * Pops (scale 0.82 to 1) when `k` changes while `scope` stays the same. Opening a different item
 * (a different `scope`) never pops. Reduced motion skips the pop.
 */
export function PopOnChange({ k, scope = '', children, className }: { k: string; scope?: string; children: ReactNode; className?: string }) {
  const [ref, run] = useAnimate<HTMLSpanElement>();
  const last = useRef({ k, scope });
  useEffect(() => {
    const prev = last.current;
    last.current = { k, scope };
    if (prev.scope !== scope || prev.k === k) return;
    if (motionReduced() || !ref.current) return;
    const c = run(ref.current, { scale: [0.82, 1] }, SNAP);
    return () => c.stop();
  }, [k, scope, ref, run]);
  return (
    <span ref={ref} className={cx('fx-popchange', className)}>
      {children}
    </span>
  );
}

// ---------------------------------------------------------------- bus-driven state

/**
 * Ids that just changed on the bus (`pick` returns the id for an event, or nothing). Each id stays
 * in the set for `ms`, so a component can play a one-shot effect while it is in there. Timers are
 * cleared on unmount.
 */
export function useFreshIds(pick: (e: FxEvent) => string | undefined, ms = 1600): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const t of live.values()) clearTimeout(t);
      live.clear();
    };
  }, []);
  useFxEvent((env) => {
    // The Preview showcase invents these events: real rows and cards never react to it.
    if (env.preview) return;
    const id = pick(env.event);
    if (!id) return;
    setIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    const old = timers.current.get(id);
    if (old) clearTimeout(old);
    timers.current.set(
      id,
      setTimeout(() => {
        timers.current.delete(id);
        setIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }, ms),
    );
  });
  return ids;
}

/**
 * How many times each id has been picked on the bus in the last `ms`. A rise in the count replays a
 * one-shot effect; an id drops out once it has been quiet for `ms`, so a card that remounts later
 * (a move to another column, the board and list toggle, a search) never replays it.
 */
export function useFxCounts(pick: (e: FxEvent) => string | undefined, ms = 1200): ReadonlyMap<string, number> {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const t of live.values()) clearTimeout(t);
      live.clear();
    };
  }, []);
  useFxEvent((env) => {
    if (env.preview) return;
    const id = pick(env.event);
    if (!id) return;
    setCounts((prev) => bumpCount(prev, id));
    const old = timers.current.get(id);
    if (old) clearTimeout(old);
    timers.current.set(
      id,
      setTimeout(() => {
        timers.current.delete(id);
        setCounts((prev) => dropCount(prev, id));
      }, ms),
    );
  });
  return counts;
}

export const pickCreatedTask = (e: FxEvent): string | undefined => (e.type === 'task.created' ? e.taskId : undefined);
export const pickAssignedTask = (e: FxEvent): string | undefined => (e.type === 'task.assigned' ? e.taskId : undefined);
export const pickStartedRun = (e: FxEvent): string | undefined => (e.type === 'run.started' ? e.runId : undefined);
export const pickAddedAgent = (e: FxEvent): string | undefined => (e.type === 'agent.added' ? e.agentId : undefined);

// ---------------------------------------------------------------- dock chip reactions

export interface ChipFlash {
  tone: 'mint' | 'coral' | 'amber';
  n: number;
}

/**
 * Reactions of one agent's dock chip: an amber knock when it raises a need, a mint flash when its
 * run is done, a coral shake when its run fails. Attach `wrap` to the element that should move.
 */
export function useChipFx(agentId: string) {
  const wrap = useRef<HTMLSpanElement>(null);
  const [flash, setFlash] = useState<ChipFlash | null>(null);
  useFxEvent((env) => {
    // A Preview run.failed on a real agent must not shake its real chip.
    if (env.preview) return;
    const e = env.event;
    let tone: ChipFlash['tone'] | null = null;
    if (e.type === 'run.done' && e.agentId === agentId) tone = 'mint';
    else if (e.type === 'run.failed' && e.agentId === agentId) tone = 'coral';
    else if (e.type === 'need.raised' && e.agentId === agentId) tone = 'amber';
    if (!tone) return;
    const t = tone;
    setFlash((f) => ({ tone: t, n: (f?.n ?? 0) + 1 }));
    const el = wrap.current;
    if (!el || motionReduced()) return;
    if (t === 'coral') animate(el, { x: SHAKE_X }, SHAKE_T);
    else if (t === 'amber') animate(el, { x: KNOCK_X }, KNOCK_T);
  });
  return { wrap, flash };
}

// ---------------------------------------------------------------- pointer tilt

/** A gentle 3D tilt toward the pointer, at most `max` degrees, transform only. Off for touch and reduced motion. */
export function useTilt<T extends HTMLElement>(max = 4) {
  const rect = useRef<DOMRect | null>(null);
  const onPointerEnter = useCallback((e: PointerEvent<T>) => {
    rect.current = e.currentTarget.getBoundingClientRect();
  }, []);
  const onPointerMove = useCallback(
    (e: PointerEvent<T>) => {
      if (e.pointerType !== 'mouse' || motionReduced()) return;
      const el = e.currentTarget;
      const r = rect.current ?? (rect.current = el.getBoundingClientRect());
      if (r.width < 1 || r.height < 1) return;
      const px = Math.max(-0.5, Math.min(0.5, (e.clientX - r.left) / r.width - 0.5));
      const py = Math.max(-0.5, Math.min(0.5, (e.clientY - r.top) / r.height - 0.5));
      el.style.transform = `perspective(700px) rotateX(${(-py * 2 * max).toFixed(2)}deg) rotateY(${(px * 2 * max).toFixed(2)}deg)`;
    },
    [max],
  );
  const onPointerLeave = useCallback((e: PointerEvent<T>) => {
    rect.current = null;
    e.currentTarget.style.transform = '';
  }, []);
  return { onPointerEnter, onPointerMove, onPointerLeave };
}

// ---------------------------------------------------------------- the done tick

/** A mint disc with a tick drawn as a path. `draw` plays the stroke (and one ring) once; otherwise it is simply there. */
export function DoneTick({ draw }: { draw: boolean }) {
  const play = draw && !motionReduced();
  return (
    <span className="fx-tick" aria-hidden>
      <svg viewBox="0 0 24 24">
        <motion.path
          d="M6 12.5l4 4 8-9"
          initial={play ? { pathLength: 0 } : false}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.42, ease: 'easeOut', delay: 0.12 }}
        />
      </svg>
      {draw ? <span className="fx-tick__ring" /> : null}
    </span>
  );
}
