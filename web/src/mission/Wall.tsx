// Home's agents: the studio of small 3D figures, one per agent,
// with the Chief of Staff's narration and one slim line of the work in flow (waiting, assigned, working, needs you,
// done) above it. Each figure shows what its agent is doing now (mission/figure.ts figurePose): resting, typing at its
// laptop with its screen glowing in the agent's colour, standing with a hand up when it needs the owner, a small hop and a
// tick when it finishes, a slump and a red mark when it stops. When the Chief hands out work, a token flies from the
// Chief's figure to the agent's, which looks up and starts work; a handoff flies from one figure to the next. A click
// opens the run (or the question when it needs the owner). Queued work opens a menu to start now, move to the front or move to
// another agent; every move goes through the dispatcher (actions.ts). Real data only: the store's runs, jobs, needs and
// steps (model.ts, wall.ts). The figures themselves are mission/Studio.tsx and mission/Figures3D.tsx.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDown, ArrowRightLeft, ArrowUp, ChevronsUp, Play, Volume2, VolumeX, X } from 'lucide-react';
import type { AgentDef, JobChain, NeedItem, Run } from '../../../shared/types.ts';
import { AgentMark, DrawnTick, NumberTicker, cx } from '../ui/kit.tsx';
import { NeedActions, NeedBody } from '../panels/NeedsYou.tsx';
import { useDashed } from '../store.ts';
import { TASK_DRAG_TYPE, dropTaskOnAgent, fmtInt, hasTaskDrag, loadSteps, useAgentMap, useNow } from '../hooks.ts';
import { useMotionReduced } from '../fx/prefs.ts';
import { claimFlight, registerWallFlight, setAnchor } from '../fx/anchors.ts';
import { buildBoard, handTargets, isAllClear, reassignTargets, routesFor, shouldShowEndOfDay, type Board, type Capsule, type Route } from './model.ts';
import { buildWall, doneEvents, nextCard, type DoneEvent, type WallCard } from './wall.ts';
import { promoteJob, reassignJob, startJobNow } from './actions.ts';
import { FLOW_LABEL, FLOW_STAGES, flowFor, narrate, summaryLine, type FlowStage, type NarrationLine } from './flow.ts';
import { createFlightLayer, type FlightLayer } from './flightLayer.ts';
import { onFocusAgentCard, pushNarration, setNarrationSummary } from './live.ts';
import { MARKER_DOT_X, MARKER_H, edgeOf, markerLabel, markerPoint, seenIn, visibleArea, type Edge } from './offscreen.ts';
import { clickSound, lastEndOfDay, localDay, markEndOfDay, setSoundOn, useSoundOn } from './prefs.ts';
import { figurePose } from './figure.ts';
import Narration from './Narration.tsx';
import Studio, { type StudioFigure } from './Studio.tsx';
import './wall.css';

/** Popovers (reflow, open): calm and critically damped. */
const CARD_SPRING = { type: 'spring', stiffness: 300, damping: 32, mass: 0.9 } as const;
/** How long a new piece of work's title shows over the figure. */
const FLIP_HOLD_MS = 1700;
/** How long a finished figure keeps its tick and its hop pose. */
const DONE_HOLD_MS = 6000;

// ---------------------------------------------------------------- data

function useBoard(active: boolean): Board {
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const jobs = useDashed((s) => s.jobs);
  const needs = useDashed((s) => s.needs);
  const steps = useDashed((s) => s.steps);
  const now = useNow(20_000, active);
  return useMemo(() => buildBoard({ agents, runs, jobs, needs, steps, now }), [agents, runs, jobs, needs, steps, now]);
}

/**
 * What is live and what is a baseline. The first board after load, after a reconnect, and while Home is hidden is a
 * baseline: nothing flies, hops or ticks.
 */
function useFeed(board: Board, active: boolean): { routes: Map<string, Route>; done: DoneEvent[]; lines: NarrationLine[]; live: boolean } {
  const jobs = useDashed((s) => s.jobs);
  const agents = useDashed((s) => s.agents);
  const steps = useDashed((s) => s.steps);
  const snapshotSeq = useDashed((s) => s.snapshotSeq);
  const st = useRef<{ seq: number; prev?: Map<string, Capsule> }>({ seq: snapshotSeq });
  const counter = useRef(0);
  const live = active && st.current.prev !== undefined && st.current.seq === snapshotSeq;
  const routes = useMemo(() => routesFor(st.current.prev, board, jobs, live, ++counter.current), [board, jobs, live]);
  const done = useMemo(() => doneEvents(st.current.prev, board, live), [board, live]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lines = useMemo(() => narrate({ prev: st.current.prev, board, jobs, agents, steps, live }), [board, live]);
  useEffect(() => {
    st.current = { seq: snapshotSeq, prev: new Map([...board.capsules, ...board.today].map((c) => [c.key, c])) };
  }, [board, snapshotSeq]);
  return { routes, done, lines, live };
}

// ---------------------------------------------------------------- the flow, in one slim line

const FLOW_TONE: Record<FlowStage, string> = { waiting: 'idle', assigned: 'live', working: 'live', needs: 'needs', done: 'done' };

/** Waiting, Assigned, Working, Needs you, Done: one line of counts that roll when they change. */
function FlowLine({ counts }: { counts: Record<FlowStage, number> }) {
  const summary = FLOW_STAGES.map((s) => `${counts[s]} ${FLOW_LABEL[s].toLowerCase()}`).join(', ');
  return (
    <dl className="st-flow" aria-label={`Work in flow today: ${summary}.`}>
      {FLOW_STAGES.map((s) => (
        <div key={s} className={cx('st-flow__item', `is-${FLOW_TONE[s]}`, counts[s] > 0 && 'has-some')} data-flow={s}>
          <dt>{FLOW_LABEL[s]}</dt>
          <dd>
            <NumberTicker value={counts[s]} format={fmtInt} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The point a flight leaves from or lands on: the top of the figure's head (Studio.tsx), else the element itself. */
const headOf = (el: HTMLElement | null | undefined) => el?.querySelector('.st-fig__head') ?? el;
/** The centre of an element on screen, or undefined when it is gone or has no size. */
const centre = (el: Element | null | undefined) => {
  if (!el || !el.isConnected) return undefined;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};
/** A landing point for the flight: the head's centre, with a small radius for the ring. */
const headPoint = (el: Element | null | undefined) => {
  const c = centre(el);
  return c ? { ...c, r: 7 } : undefined;
};
/** True when a point is inside the window (a flight never starts from somewhere the eye cannot see). */
const onScreen = (p: { x: number; y: number } | undefined) => !!p && p.x >= 0 && p.y >= 0 && p.x <= innerWidth && p.y <= innerHeight;

// ---------------------------------------------------------------- popovers (answer, menus)

function useOutside(ref: React.RefObject<HTMLElement | null>, onClose: () => void, ignore?: string) {
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || ref.current?.contains(t) || (ignore && t.closest(ignore))) return;
      onClose();
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [ref, onClose, ignore]);
}

function placeNear(anchor: DOMRect, width: number, height = 320): { left: number; top: number; maxHeight: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.min(Math.max(12, anchor.right - width), vw - width - 12);
  const below = vh - anchor.bottom - 16;
  const top = below > Math.min(height, 260) ? anchor.bottom + 8 : Math.max(12, anchor.top - 8 - Math.min(height, anchor.top - 20));
  return { left, top, maxHeight: below > Math.min(height, 260) ? below : anchor.top - 20 };
}

function AnswerPanel({ card, anchor, onClose }: { card: WallCard; anchor: DOMRect; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const agents = useAgentMap();
  const needId = card.primary?.needId;
  const need = useDashed((s) => (needId ? s.needs.find((n) => n.id === needId && n.status === 'pending') : undefined)) as NeedItem | undefined;
  const run = useDashed((s) => (card.primary?.runId ? s.runs.find((r) => r.id === card.primary!.runId) : undefined)) as Run | undefined;
  const pos = placeNear(anchor, Math.min(440, window.innerWidth - 24), 420);
  useEffect(() => root.current?.focus({ preventScroll: true }), []);
  const had = useRef(!!need);
  useEffect(() => {
    if (need) had.current = true;
    else if (had.current) onClose();
  }, [need, onClose]);
  useOutside(root, onClose);
  if (!need) return null;
  return createPortal(
    <motion.div
      ref={root}
      className="mc-pop mc-answer-pop"
      role="dialog"
      aria-label={`Needs you: ${need.title}`}
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight, width: Math.min(440, window.innerWidth - 24) }}
      initial={{ opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      transition={CARD_SPRING}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="mc-pop__head">
        <span className="mc-pop__kicker">Needs you</span>
        <button type="button" className="mc-pop__close" aria-label="Close" onClick={onClose}>
          <X aria-hidden />
        </button>
      </div>
      <h3 className="mc-pop__title">{need.title}</h3>
      {need.reason ? <p className="mc-pop__text">{need.reason}</p> : null}
      <NeedBody need={need} run={run} agents={agents} />
      <NeedActions need={need} />
    </motion.div>,
    document.body,
  );
}

interface MenuItem {
  id: string;
  label: string;
  icon?: typeof Play;
  agent?: AgentDef;
  run: () => void;
}

function MenuPanel({ title, items, anchor, onClose }: { title: string; items: MenuItem[]; anchor: DOMRect; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const pos = placeNear(anchor, 280, Math.min(420, 52 + items.length * 46));
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, []);
  useOutside(root, onClose);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const list = Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      list[(at + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus();
    } else if (e.key === 'Tab') {
      onClose();
    }
  };
  return createPortal(
    <motion.div
      ref={root}
      className="mc-pop mc-menu"
      role="menu"
      aria-label={title}
      style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
      initial={{ opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      transition={CARD_SPRING}
      onKeyDown={onKeyDown}
    >
      <p className="mc-menu__title">{title}</p>
      {items.map((it) => (
        <button key={it.id} type="button" role="menuitem" className="mc-menu__item" onClick={it.run}>
          {it.agent ? <AgentMark agent={it.agent} size={24} /> : it.icon ? <it.icon aria-hidden /> : null}
          <span>{it.label}</span>
        </button>
      ))}
      {!items.length ? <p className="mc-menu__empty">Nothing can be done with this one right now.</p> : null}
    </motion.div>,
    document.body,
  );
}

// ---------------------------------------------------------------- the studio wall

export interface Flip {
  id: string;
  title: string;
  blurb: string;
  kind: Route['kind'];
  fromName: string;
}

type MenuState = { title: string; items: MenuItem[]; anchor: DOMRect; back?: HTMLElement };

export default function MissionWall({ active = true, actions, chains }: { active?: boolean; actions?: ReactNode; chains?: JobChain[] }) {
  const board = useBoard(active);
  const { routes, done, lines, live } = useFeed(board, active);
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const steps = useDashed((s) => s.steps);
  const selectAgent = useDashed((s) => s.selectAgent);
  const selectRun = useDashed((s) => s.selectRun);
  const openRunComposer = useDashed((s) => s.openRunComposer);
  const reduced = useMotionReduced();
  const sound = useSoundOn();
  const wall = useMemo(() => buildWall(board, runs, steps), [board, runs, steps]);
  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const chiefId = wall.inbox?.lane.agentId;
  const flow = useMemo(() => flowFor(board, chiefId), [board, chiefId]);

  // The Chief of Staff's narration over the studio (mission/live.ts): what just happened, else what is going on now.
  useEffect(() => {
    // A beat after the change, so the narration line never types on the same frame as a flight or a tick.
    if (lines.length) setTimeout(() => pushNarration(lines), 240);
  }, [lines]);
  useEffect(() => {
    setNarrationSummary(summaryLine({ working: wall.working, needs: wall.needs, waiting: wall.waiting }));
  }, [wall.working, wall.needs, wall.waiting]);

  // Steps for the work in progress, so each figure's line is right for work that started earlier.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const c of board.capsules) {
      if (c.zone === 'track' && c.runId && c.state !== 'failed' && !steps[c.runId] && !asked.current.has(c.runId)) {
        asked.current.add(c.runId);
        void loadSteps(c.runId);
      }
    }
  }, [board, steps]);

  const root = useRef<HTMLDivElement>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const register = useCallback((id: string, el: HTMLElement | null) => {
    if (el) cardEls.current.set(id, el);
    else cardEls.current.delete(id);
    // The app-wide effects (a finished run's bloom, a task dropped on an agent) land on the agent's figure.
    setAnchor(`agent:${id}`, el);
  }, []);

  const [incoming, setIncoming] = useState<Record<string, number>>({});
  const bumpIncoming = useCallback(
    (id: string, d: number) =>
      setIncoming((m) => {
        const n = (m[id] ?? 0) + d;
        if (n > 0) return { ...m, [id]: n };
        const { [id]: _, ...rest } = m;
        return rest;
      }),
    [],
  );
  const [cues, setCues] = useState<Record<string, number>>({});
  const cue = useCallback((id: string) => setCues((c) => ({ ...c, [id]: (c[id] ?? 0) + 1 })), []);
  const flightLayer = useRef<FlightLayer | undefined>(undefined);
  useEffect(() => {
    const layer = createFlightLayer();
    flightLayer.current = layer;
    // For checks (scripts/record-preview.mjs and screenshots): how many flights are in the air right now.
    Object.assign(window as unknown as Record<string, unknown>, { __dashedFlights: layer.count, __dashedFlightsTotal: layer.total });
    return () => {
      flightLayer.current = undefined;
      layer.destroy();
    };
  }, []);
  const [flips, setFlips] = useState<Record<string, Flip>>({});
  const [dones, setDones] = useState<Record<string, DoneEvent>>({});
  const [answer, setAnswer] = useState<{ agentId: string; anchor: DOMRect; back: HTMLElement } | undefined>();
  const [menu, setMenu] = useState<MenuState | undefined>();
  const [taskDrop, setTaskDrop] = useState<string | undefined>();
  const [announce, setAnnounce] = useState('');
  const [eod, setEod] = useState<number | undefined>();
  const [lit, setLit] = useState<{ id: string; n: number } | undefined>();
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const later = useCallback((fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  }, []);
  const light = useCallback(
    (id: string) => {
      setLit((l) => ({ id, n: (l?.n ?? 0) + 1 }));
      later(() => setLit((l) => (l?.id === id ? undefined : l)), 1800);
    },
    [later],
  );

  // Off-screen landings (mission/offscreen.ts): the page never scrolls on its own. When a figure is below (or above)
  // what the eye can see (narrow windows only; Home fits the screen at 1600 x 980 and wider), the flight lands on a
  // "New work below" marker at the edge instead, and the figure looks up when it is scrolled into view.
  const [pending, setPending] = useState<{ id: string; edge: Edge }[]>([]);
  const [markers, setMarkers] = useState<Partial<Record<Edge, { x: number; y: number }>>>({});
  const landingFor = useCallback((agentId: string) => {
    const cell = cardEls.current.get(agentId);
    const head = headPoint(headOf(cell));
    if (!cell || !head) return undefined;
    const area = visibleArea(cell);
    const edge = edgeOf(head, area);
    if (!edge) return { edge, point: head };
    const w = root.current?.getBoundingClientRect() ?? { left: area.left, right: area.right };
    return { edge, point: { ...markerPoint(edge, area, { left: w.left, right: w.right, top: area.top, bottom: area.bottom }), r: 4 } };
  }, []);
  const markOffscreen = useCallback(
    (agentId: string) => {
      const edge = landingFor(agentId)?.edge;
      if (!edge) return false;
      setPending((l) => [...l.filter((p) => p.id !== agentId), { id: agentId, edge }]);
      return true;
    },
    [landingFor],
  );
  useLayoutEffect(() => {
    if (!pending.length) {
      setMarkers((m) => (m.below || m.above ? {} : m));
      return;
    }
    let raf = 0;
    const refresh = () => {
      raf = 0;
      const seen: string[] = [];
      const next: { id: string; edge: Edge }[] = [];
      let area: ReturnType<typeof visibleArea> | undefined;
      for (const p of pending) {
        const cell = cardEls.current.get(p.id);
        const head = headPoint(headOf(cell));
        if (!cell || !head) continue;
        const a = visibleArea(cell);
        area ??= a;
        const r = cell.getBoundingClientRect();
        if (seenIn({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }, head, a)) seen.push(p.id);
        else next.push({ id: p.id, edge: edgeOf(head, a) ?? p.edge });
      }
      if (next.length !== pending.length || next.some((p, i) => p.edge !== pending[i].edge)) setPending(next);
      for (const id of seen) cue(id);
      if (seen.length) light(seen[0]);
      const w = root.current?.getBoundingClientRect();
      const out: Partial<Record<Edge, { x: number; y: number }>> = {};
      if (area && w) for (const p of next) out[p.edge] ??= markerPoint(p.edge, area, { left: w.left, right: w.right, top: area.top, bottom: area.bottom });
      setMarkers((m) => (m.below?.x === out.below?.x && m.below?.y === out.below?.y && m.above?.x === out.above?.x && m.above?.y === out.above?.y ? m : out));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(refresh);
    };
    refresh();
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, [pending, cue, light]);
  const showPending = useCallback(
    (edge: Edge) => {
      const first = pending.find((p) => p.edge === edge);
      const cell = first && cardEls.current.get(first.id);
      cell?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    },
    [pending, reduced],
  );

  const showFlip = useCallback(
    (f: Flip & { agentId: string }) => {
      setFlips((s) => ({ ...s, [f.agentId]: f }));
      later(() => setFlips((s) => (s[f.agentId]?.id === f.id ? (({ [f.agentId]: _, ...rest }) => rest)(s) : s)), FLIP_HOLD_MS);
    },
    [later],
  );

  /** Where a flight from the Chief leaves: the Chief's head when it shows, else the Assigned count in the flow line. */
  const chiefSource = useCallback(() => {
    const candidates = [chiefId ? headOf(cardEls.current.get(chiefId)) : undefined, root.current?.querySelector('[data-flow="assigned"]')];
    return candidates.map((el) => centre(el)).find((p) => onScreen(p));
  }, [chiefId]);

  // Assignments and handoffs: a token leaves the Chief's figure (or the handing
  // agent's) on a curved path, drawn on one canvas (mission/flightLayer.ts), and lands on the target figure's head with
  // a ring. On landing the figure looks up, the new work's title shows over it for a moment and its line types in.
  // Reduced motion: the target figure is lit, nothing flies.
  useLayoutEffect(() => {
    if (!routes.size) return;
    for (const [key, route] of routes) {
      const cap = board.capsules.find((c) => c.key === key);
      if (!cap || cap.agentId === chiefId) continue;
      const fromName = route.kind === 'handoff' ? (agentById.get(route.fromAgentId ?? '')?.name ?? 'another agent') : 'the Chief of Staff';
      const flip = { id: route.id, agentId: cap.agentId, title: cap.title, blurb: cap.blurb, kind: route.kind, fromName };
      const who = agentById.get(cap.agentId)?.name ?? 'an agent';
      setAnnounce(route.kind === 'handoff' ? `${cap.title} was handed from ${fromName} to ${who}.` : `${who} has a new task: ${cap.title}.`);
      const from = route.kind === 'handoff' && route.fromAgentId ? centre(headOf(cardEls.current.get(route.fromAgentId))) : chiefSource();
      const target = () => landingFor(cap.agentId)?.point;
      const away = markOffscreen(cap.agentId);
      if (reduced || !from || !onScreen(from) || !target() || !flightLayer.current) {
        if (reduced && !away) light(cap.agentId);
        else showFlip(flip);
        continue;
      }
      claimFlight(cap.agentId);
      bumpIncoming(cap.agentId, 1);
      flightLayer.current.launch({
        from,
        target,
        targetKey: cap.agentId,
        onLand: () => {
          cue(cap.agentId);
          later(() => {
            showFlip(flip);
            bumpIncoming(cap.agentId, -1);
          }, 260);
        },
      });
    }
  }, [routes, board, chiefId, agentById, reduced, showFlip, later, bumpIncoming, landingFor, markOffscreen, chiefSource, cue, light]);

  // A run that starts without a route (a task started elsewhere, autopilot, the command bar) flies the same token from
  // the Chief. When the Chief is not on screen the figure only looks up. Reduced motion: the figure is lit.
  useEffect(() => {
    const fly = (agentId: string) => {
      const cell = cardEls.current.get(agentId);
      if (!cell || agentId === chiefId) return false;
      const away = markOffscreen(agentId);
      if (reduced) {
        if (!away) light(agentId);
        return true;
      }
      const from = chiefSource();
      const target = () => landingFor(agentId)?.point;
      claimFlight(agentId);
      if (!from || !target() || !flightLayer.current) {
        if (!away) cue(agentId);
        return true;
      }
      bumpIncoming(agentId, 1);
      flightLayer.current.launch({
        from,
        target,
        targetKey: agentId,
        onLand: () => {
          if (!landingFor(agentId)?.edge) cue(agentId);
          later(() => bumpIncoming(agentId, -1), 260);
        },
      });
      return true;
    };
    // For checks (screenshots and frame pacing): fly a started-run token to these agents, as a burst.
    Object.assign(window as unknown as Record<string, unknown>, { __dashedFly: (ids: string[]) => ids.map((id) => fly(id)) });
    return registerWallFlight(fly);
  }, [chiefId, reduced, later, bumpIncoming, landingFor, markOffscreen, chiefSource, cue, light]);

  // A narration sentence asked for an agent: bring its figure into view and light it for a moment.
  useEffect(
    () =>
      onFocusAgentCard((id) => {
        const el = cardEls.current.get(id);
        if (!el) return;
        el.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
        light(id);
      }),
    [reduced, light],
  );

  // Finished work: a hop, a tick over the head and the finished line for a few seconds.
  useEffect(() => {
    if (!done.length) return;
    setDones((s) => {
      const out = { ...s };
      for (const d of done) out[d.agentId] = d;
      return out;
    });
    setAnnounce(done.map((d) => `Finished ${d.title}.`).join(' '));
    for (const d of done) later(() => setDones((s) => (s[d.agentId]?.key === d.key ? (({ [d.agentId]: _, ...rest }) => rest)(s) : s)), DONE_HOLD_MS);
  }, [done, later]);

  // The end of the day, once a day, only when work has just run out.
  const wasClear = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const clear = isAllClear(board);
    const today = localDay();
    if (shouldShowEndOfDay({ wasClear: wasClear.current ?? true, isClear: clear, live, doneToday: board.doneToday, lastShownDay: lastEndOfDay(), today })) {
      markEndOfDay(today);
      setEod(board.doneToday);
    }
    wasClear.current = clear;
  }, [board, live]);

  // ---- moves (all through the dispatcher)
  const doReassign = useCallback(async (cap: Capsule, agent: AgentDef) => {
    if (!cap.jobId) return;
    const out = await reassignJob(cap.jobId, agent.id);
    if (!out.ok) return setAnnounce(`It did not move. ${out.why}`);
    clickSound();
    setAnnounce(out.job?.state === 'proposed' ? `${cap.title} is waiting for your go-ahead before ${agent.name} starts.` : `Moved ${cap.title} to ${agent.name}.`);
  }, []);
  const doFront = useCallback(async (cap: Capsule) => {
    if (!cap.jobId) return;
    const out = await promoteJob(cap.jobId);
    if (out.ok) {
      clickSound();
      setAnnounce(`${cap.title} is now first in line.`);
    }
  }, []);
  const doStart = useCallback(async (cap: Capsule) => {
    if (!cap.jobId) return;
    const out = await startJobNow(cap.jobId);
    setAnnounce(out.ok ? `${cap.title} is starting.` : out.why);
  }, []);
  const handTo = useCallback(
    (cap: Capsule, agent: AgentDef) => {
      const run = runs.find((r) => r.id === cap.runId);
      if (!run) return;
      // A new job through the same composer as any run the owner starts: he reads it and presses Start.
      openRunComposer({ agentId: agent.id, prompt: run.prompt, fromText: true, ...(run.taskId ? { taskId: run.taskId } : {}), ...(run.folder ? { folder: run.folder } : {}) });
    },
    [runs, openRunComposer],
  );

  const closeMenu = useCallback(() => {
    setMenu((m) => {
      if (m?.back) requestAnimationFrame(() => m.back?.focus({ preventScroll: true }));
      return undefined;
    });
  }, []);
  const pick = (fn: () => void) => () => {
    closeMenu();
    fn();
  };

  const moveItems = useCallback(
    (cap: Capsule, mode: 'move' | 'hand'): MenuItem[] =>
      (mode === 'move' ? reassignTargets(agents, cap) : handTargets(agents, cap)).map((a) => ({
        id: a.id,
        label: a.name,
        agent: a,
        run: () => {
          setMenu(undefined);
          if (mode === 'move') void doReassign(cap, a);
          else handTo(cap, a);
        },
      })),
    [agents, doReassign, handTo],
  );

  const capItems = useCallback(
    (cap: Capsule, back: HTMLElement): MenuItem[] => {
      const items: MenuItem[] = [];
      if (cap.canStartNow) items.push({ id: 'start', label: 'Start now', icon: Play, run: pick(() => void doStart(cap)) });
      if (cap.canPromote) items.push({ id: 'front', label: 'Move to the front', icon: ChevronsUp, run: pick(() => void doFront(cap)) });
      if (cap.canReassign)
        items.push({ id: 'move', label: 'Move to another agent', icon: ArrowRightLeft, run: () => setMenu({ title: `Move ${cap.title} to`, items: moveItems(cap, 'move'), anchor: back.getBoundingClientRect(), back }) });
      if (cap.canHand) items.push({ id: 'hand', label: 'Hand to another agent', icon: ArrowRightLeft, run: () => setMenu({ title: `Hand ${cap.title} to`, items: moveItems(cap, 'hand'), anchor: back.getBoundingClientRect(), back }) });
      return items;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doStart, doFront, moveItems],
  );

  const onQueue = useCallback(
    (card: WallCard, el: HTMLElement) => {
      const cap = card.queue[0];
      if (cap) setMenu({ title: `Next for ${card.name}: ${cap.title}`, items: capItems(cap, el), anchor: el.getBoundingClientRect(), back: el });
    },
    [capItems],
  );

  const onOpen = useCallback(
    (card: WallCard) => {
      if (card.primary?.runId) selectRun(card.primary.runId);
      else selectAgent(card.agentId);
    },
    [selectRun, selectAgent],
  );
  const onAnswer = useCallback((card: WallCard, el: HTMLElement) => setAnswer({ agentId: card.agentId, anchor: el.getBoundingClientRect(), back: el }), []);
  const closeAnswer = useCallback(() => {
    setAnswer((a) => {
      if (a?.back?.isConnected) requestAnimationFrame(() => a.back.focus({ preventScroll: true }));
      return undefined;
    });
  }, []);

  // Keys on a focused figure: the arrows move between figures, A answers, M hands its work on, S starts what waits.
  const onKey = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>, card: WallCard) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const dir = e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowRight' ? 'right' : e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : undefined;
      if (dir) {
        e.preventDefault();
        const items = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-mc-open]') ?? []).map((el) => {
          const r = el.getBoundingClientRect();
          return { id: el.dataset.mcOpen!, x: r.left + r.width / 2, y: r.top, el };
        });
        const next = nextCard(items, card.agentId, dir);
        items.find((i) => i.id === next)?.el.focus();
        return;
      }
      const k = e.key.toLowerCase();
      const p = card.primary;
      if (k === 'm' && p?.canHand) {
        e.preventDefault();
        const el = e.currentTarget;
        setMenu({ title: `Hand ${p.title} to`, items: moveItems(p, 'hand'), anchor: el.getBoundingClientRect(), back: el });
      } else if (k === 'a' && card.state === 'needs' && p?.needId) {
        e.preventDefault();
        onAnswer(card, e.currentTarget);
      } else if (k === 's' && card.queue[0]?.canStartNow) {
        e.preventDefault();
        void doStart(card.queue[0]);
      }
    },
    [moveItems, onAnswer, doStart],
  );

  // A task card dragged from Tasks or Today and dropped on a figure starts that agent on it.
  const onTaskDrag = useCallback((e: ReactDragEvent<HTMLElement>, id: string) => {
    if (!hasTaskDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setTaskDrop((t) => (t === id ? t : id));
  }, []);
  const onTaskLeave = useCallback((e: ReactDragEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTaskDrop(undefined);
  }, []);
  const onTaskDrop = useCallback((e: ReactDragEvent<HTMLElement>, id: string) => {
    const taskId = e.dataTransfer.getData(TASK_DRAG_TYPE);
    setTaskDrop(undefined);
    if (!taskId) return;
    e.preventDefault();
    dropTaskOnAgent(taskId, id);
  }, []);

  // The figures, in roster order with the Chief first, so a figure never changes place when its state does.
  const figures = useMemo<StudioFigure[]>(() => {
    const byId = new Map(wall.cards.map((c) => [c.agentId, c]));
    if (wall.chief) byId.set(wall.chief.agentId, wall.chief);
    const order = [...board.lanes.filter((l) => l.isChief), ...board.lanes.filter((l) => !l.isChief)];
    return order.flatMap((l) => {
      const card = byId.get(l.agentId);
      if (!card) return [];
      const d = dones[card.agentId];
      return [
        {
          card,
          agent: agentById.get(card.agentId),
          pose: figurePose(card.state, { done: !!d }),
          done: d,
          brief: flips[card.agentId]?.title,
          incoming: !!incoming[card.agentId],
          highlight: lit?.id === card.agentId ? lit.n : 0,
          cue: cues[card.agentId] ?? 0,
          chief: !!l.isChief,
        },
      ];
    });
  }, [wall, board.lanes, dones, flips, incoming, lit, cues, agentById]);

  const answerCard = answer ? [...wall.cards, ...(wall.chief ? [wall.chief] : [])].find((c) => c.agentId === answer.agentId && c.state === 'needs') : undefined;

  return (
    <div className="mc st-wall" ref={root} data-live={live ? 'true' : 'false'} role="region" aria-label="Your agents: who is working on what">
      <p className="fx-sr" role="status" aria-live="polite">
        {announce}
      </p>
      <div className="st-head">
        <Narration />
        <FlowLine counts={flow.counts} />
        {actions}
        <button
          type="button"
          className="st-sound"
          aria-pressed={sound}
          aria-label={sound ? 'Click sound is on. Turn it off.' : 'Click sound is off. Turn it on.'}
          title={sound ? 'Click sound on' : 'Click sound off'}
          onClick={() => setSoundOn(!sound)}
        >
          {sound ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
        </button>
      </div>

      <AnimatePresence>
        {eod !== undefined ? (
          <motion.div className="mc-eod" role="status" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={CARD_SPRING}>
            <DrawnTick size={20} still={reduced} />
            <span>
              All clear. {eod} {eod === 1 ? 'piece of work' : 'pieces of work'} finished today.
            </span>
            <button type="button" className="mc-eod__close" onClick={() => setEod(undefined)} aria-label="Close">
              <X aria-hidden />
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {figures.length ? (
        <Studio
          figures={figures}
          chains={chains}
          reduced={reduced}
          active={active}
          dropOn={taskDrop}
          register={register}
          onOpen={onOpen}
          onAnswer={onAnswer}
          onQueue={onQueue}
          onKey={onKey}
          onTaskDrag={onTaskDrag}
          onTaskDrop={onTaskDrop}
          onTaskLeave={onTaskLeave}
        />
      ) : (
        <p className="mc-empty">Your agents appear here once you add one on the Agents page.</p>
      )}

      <AnimatePresence>{answer && answerCard ? <AnswerPanel key={`answer-${answer.agentId}`} card={answerCard} anchor={answer.anchor} onClose={closeAnswer} /> : null}</AnimatePresence>
      {(['below', 'above'] as const).map((edge) => {
        const at = markers[edge];
        const names = pending.filter((p) => p.edge === edge).map((p) => agentById.get(p.id)?.name ?? 'An agent');
        if (!at || !names.length) return null;
        const Arrow = edge === 'below' ? ArrowDown : ArrowUp;
        return createPortal(
          <button
            key={`offscreen-${edge}`}
            type="button"
            className={cx('mc-offscreen', `is-${edge}`, reduced && 'is-still')}
            style={{ left: at.x - MARKER_DOT_X, top: at.y - MARKER_H / 2 }}
            onClick={() => showPending(edge)}
            aria-label={`${markerLabel(edge, names)}. Show ${names.length === 1 ? 'the figure' : 'the first figure'}.`}
          >
            <span className="mc-offscreen__dot" aria-hidden />
            <span className="mc-offscreen__text">{markerLabel(edge, names)}</span>
            <Arrow aria-hidden className="mc-offscreen__arrow" />
          </button>,
          document.body,
          `offscreen-${edge}`,
        );
      })}
      <AnimatePresence>{menu ? <MenuPanel key={`menu-${menu.title}`} title={menu.title} items={menu.items} anchor={menu.anchor} onClose={closeMenu} /> : null}</AnimatePresence>
    </div>
  );
}
