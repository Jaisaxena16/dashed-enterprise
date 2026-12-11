// The studio: Home's one view of the agents, a small 3D figure per agent laid out in
// balanced rows (mission/figure.ts studioLayout). The figures are drawn by one shared canvas (mission/Figures3D.tsx,
// loaded on demand, aria-hidden); everything you can read, focus or click is HTML laid over it from the same layout:
// a button over each figure (click opens the run, or the question when it needs you), the agent's name with its state
// lamp, the one line of what it is doing and for how long, a bubble over its head (needs you, finished, stopped, new
// work) and a tooltip on hover or focus. A soft floor band runs under each row. Without WebGL, or when the canvas
// fails, the same cells show 2D figures with the same poses and props.
import { Component, Suspense, lazy, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, X } from 'lucide-react';
import type { AgentDef, JobChain } from '../../../shared/types.ts';
import { studioColor } from '../../../shared/palette.ts';
import { TypeIn, cx, softAgent, timeAgo } from '../ui/kit.tsx';
import { useNow } from '../hooks.ts';
import { POSE_WORD, clawdCells, figureLine, figureLineParts, figureLook, rowFloors, shortClock, sizedCell, studioLayout, trimHex, type FigureLook, type FigurePose, type FigureProp, type StudioCell } from './figure.ts';
import type { FigureSlot } from './Figures3D.tsx';
import type { DoneEvent, WallCard } from './wall.ts';
import './studio.css';

const Figures3D = lazy(() => import('./Figures3D.tsx'));

export interface StudioFigure {
  card: WallCard;
  agent?: AgentDef;
  pose: FigurePose;
  done?: DoneEvent;
  /** A new piece of work just arrived (its title shows over the head for a moment). */
  brief?: string;
  /** An assignment is flying to this figure: the line waits until it lands. */
  incoming: boolean;
  /** Non-zero while the figure is pointed at from the narration (changes each time). */
  highlight: number;
  /** Bumps when an assignment lands: the figure looks up. */
  cue: number;
  chief: boolean;
}

interface Props {
  figures: StudioFigure[];
  /** Chains built on Home that are still going: a thin orange line runs from figure to figure, the current step lit. */
  chains?: JobChain[];
  reduced: boolean;
  active: boolean;
  dropOn?: string;
  register: (id: string, el: HTMLElement | null) => void;
  onOpen: (card: WallCard) => void;
  onAnswer: (card: WallCard, el: HTMLElement) => void;
  onQueue: (card: WallCard, el: HTMLElement) => void;
  onKey: (e: ReactKeyboardEvent<HTMLElement>, card: WallCard) => void;
  onTaskDrag: (e: ReactDragEvent<HTMLElement>, id: string) => void;
  onTaskDrop: (e: ReactDragEvent<HTMLElement>, id: string) => void;
  onTaskLeave: (e: ReactDragEvent<HTMLElement>) => void;
}

// ---------------------------------------------------------------- WebGL, once

let webgl: boolean | null = null;
function webglAvailable(): boolean {
  if (webgl !== null) return webgl;
  try {
    const c = document.createElement('canvas');
    const ctx = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    webgl = !!ctx;
    ctx?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webgl = false;
  }
  return webgl;
}

class CanvasBoundary extends Component<{ onFail: (e: unknown) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    this.props.onFail(err);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// ---------------------------------------------------------------- the 2D figure (no WebGL)

/** The character's pixel map, placed in the 2D figure's grid (2 columns of room on the left, 3 rows above). */
const PX = 2;
const PY = 3;
const CELLS = clawdCells();
const px = (kind: string) => CELLS.filter((c) => c.kind === kind).map((c) => ({ x: c.col + PX, y: c.row + PY }));
const LEGS = px('F');
const EYES = px('e');
const ARM_L = px('L');
const ARM_R = px('R');

/** The accessory as pixels in the agent's colour (--ac): on top, on the face or front, or on the floor beside it. */
function FlatProp({ prop }: { prop: FigureProp }) {
  switch (prop) {
    case 'hardHat':
    case 'boltHat':
      return (
        <g className="st-flat__ac">
          <rect x="5.3" y="1.4" width="11.4" height="1.6" />
          <rect x="3.9" y="2.6" width="14.2" height="0.6" />
          <rect x="10.4" y="0.9" width="1.2" height="0.6" />
          {prop === 'boltHat' ? <path className="st-flat__spark" d="M11.4 1.5 L10.2 2.4 L11 2.4 L10.6 3 L11.9 2 L11.1 2 Z" /> : null}
        </g>
      );
    case 'beret':
      return (
        <g className="st-flat__ac" transform="rotate(-4 10 2.5)">
          <rect x="4.6" y="2" width="11.4" height="1.2" rx="0.4" />
          <rect x="10" y="1.3" width="0.8" height="0.8" />
        </g>
      );
    case 'headset':
      return (
        <g>
          <rect x="4.4" y="2.2" width="13.2" height="0.5" fill="#3C3A38" />
          <rect x="4.4" y="2.2" width="0.5" height="2.4" fill="#3C3A38" />
          <rect x="17.1" y="2.2" width="0.5" height="2.4" fill="#3C3A38" />
          <rect className="st-flat__ac" x="3.9" y="4.4" width="1.1" height="2.4" />
          <rect className="st-flat__ac" x="17" y="4.4" width="1.1" height="2.4" />
          <rect x="4.4" y="6.8" width="2.6" height="0.4" fill="#3C3A38" />
          <rect className="st-flat__ac" x="6.8" y="6.6" width="0.8" height="0.8" />
        </g>
      );
    case 'glasses':
      return (
        <g className="st-flat__frame">
          <rect x="6.3" y="4.4" width="2.4" height="3.2" />
          <rect x="13.3" y="4.4" width="2.4" height="3.2" />
          <path d="M8.7 5 H13.3" />
        </g>
      );
    case 'monocle':
      return (
        <g>
          <rect x="6.3" y="4.4" width="2.4" height="3.2" fill="rgb(238 236 232 / 0.4)" stroke="#F7F6F3" strokeWidth="0.4" />
          <path d="M8.2 7.8 h0.4 v0.5 h0.4 v0.5 h0.4 v0.5" fill="none" stroke="#F7F6F3" strokeWidth="0.3" />
          <rect className="st-flat__ac" x="0.4" y="10.4" width="2" height="2.6" />
          <rect x="0.7" y="10.9" width="1.4" height="0.5" fill="#EFEAE3" />
        </g>
      );
    case 'tie':
      return (
        <g className="st-flat__ac">
          <rect x="10.3" y="7" width="1.4" height="0.8" />
          <rect x="10.55" y="7.8" width="0.9" height="2.6" />
          <rect x="10.2" y="8.8" width="1.6" height="0.3" fill="#F7F6F3" />
        </g>
      );
    case 'shield':
      return <path className="st-flat__ac" d="M13 8 H15.2 V9.4 L14.1 10.6 L13 9.4 Z" />;
    case 'bell':
      return (
        <g className="st-flat__ac">
          <rect x="9.6" y="6.4" width="1" height="1.2" />
          <rect x="11.4" y="6.4" width="1" height="1.2" />
          <rect x="10.5" y="6.6" width="1" height="0.8" />
          <path d="M0.4 12.6 A1.1 1.1 0 0 1 2.6 12.6 Z" />
          <rect x="0.2" y="12.6" width="2.6" height="0.4" fill="#3C3A38" />
        </g>
      );
    case 'magnifier':
      return (
        <g>
          <rect x="1.3" y="11" width="0.5" height="2" fill="var(--ac)" />
          <rect x="0.6" y="9.4" width="1.9" height="1.9" fill="rgb(238 236 232 / 0.4)" stroke="var(--ac)" strokeWidth="0.45" />
        </g>
      );
    case 'clipboard':
      return (
        <g>
          <rect className="st-flat__ac" x="0.2" y="9.6" width="2.6" height="3.4" />
          <rect x="0.6" y="10.2" width="1.8" height="2.4" fill="#EFEAE3" />
          <rect x="1" y="9.3" width="1" height="0.5" fill="#A3A19E" />
          <path d="M0.8 10.8 h0.3 M0.8 11.5 h0.3 M0.8 12.2 h0.3" stroke="var(--ac)" strokeWidth="0.3" />
          <path d="M1.3 10.8 h0.9 M1.3 11.5 h0.9 M1.3 12.2 h0.9" stroke="#1F1612" strokeWidth="0.2" />
        </g>
      );
    case 'wrench':
      return (
        <g>
          <rect className="st-flat__ac" x="1.1" y="11.4" width="0.8" height="1.6" />
          <rect x="1.2" y="10.2" width="0.6" height="1.3" fill="#A3A19E" />
          <rect x="0.6" y="9.7" width="1.8" height="0.6" fill="#A3A19E" />
          <rect x="0.6" y="9.1" width="0.5" height="0.7" fill="#A3A19E" />
          <rect x="1.9" y="9.1" width="0.5" height="0.7" fill="#A3A19E" />
        </g>
      );
    case 'stamp':
      return (
        <g>
          <rect className="st-flat__ac" x="0.9" y="10.3" width="1.2" height="0.9" />
          <rect x="1.25" y="11.1" width="0.5" height="0.8" fill="#8B5E43" />
          <rect x="0.5" y="11.8" width="2" height="0.7" fill="#8B5E43" />
          <rect className="st-flat__ac" x="0.3" y="12.5" width="2.4" height="0.5" />
        </g>
      );
    case 'megaphone':
      return (
        <g>
          <path className="st-flat__ac" d="M0.6 12.4 L1.6 12 L2.6 9.8 L0.2 10.4 Z" />
          <path d="M0.2 10.4 L2.6 9.8" stroke="#EFEAE3" strokeWidth="0.35" />
          <rect x="1.2" y="12.2" width="0.5" height="0.8" fill="#3C3A38" />
        </g>
      );
    default:
      return null;
  }
}

/** The Claude Code character as pixel art, for browsers without WebGL. Same poses and accessories, CSS motion only. */
export function FlatFigure({ pose, color, look }: { pose: FigurePose; color: string; look: FigureLook }) {
  return (
    <svg className={cx('st-flat', `is-${pose}`)} viewBox="0 0 21 15" preserveAspectRatio="xMidYMax meet" shapeRendering="crispEdges" style={{ ['--ac' as string]: trimHex(look), ['--clay' as string]: look.tint }} aria-hidden focusable="false">
      <ellipse className="st-flat__shadow" cx="11" cy="13.15" rx="8.4" ry="0.75" shapeRendering="auto" />
      <g className="st-flat__fig">
        {LEGS.map((c) => (
          <rect key={`${c.x},${c.y}`} className="st-flat__clay" x={c.x} y={c.y} width="1" height="1.02" />
        ))}
        <g className="st-flat__body">
          <rect className="st-flat__clay" x={3 + PX} y={PY} width="12" height="8" />
          <rect x={3 + PX} y={PY} width="12" height="1" fill="#fff" opacity="0.12" />
          <rect x={14 + PX} y={PY} width="1" height="8" fill="#000" opacity="0.1" />
          <rect x={3 + PX} y={PY + 7} width="12" height="1" fill="#000" opacity="0.1" />
          <g className="st-flat__eyes">
            {EYES.map((c) => (
              <rect key={`${c.x},${c.y}`} x={c.x} y={c.y} width="1" height="1.02" fill="#1F1612" />
            ))}
          </g>
          <g className="st-flat__arm st-flat__arm--l">
            {ARM_L.map((c) => (
              <rect key={`${c.x},${c.y}`} className="st-flat__clay" x={c.x} y={c.y} width="1.02" height="1.02" />
            ))}
          </g>
          <g className="st-flat__arm st-flat__arm--r">
            {ARM_R.map((c) => (
              <rect key={`${c.x},${c.y}`} className="st-flat__clay" x={c.x} y={c.y} width="1.02" height="1.02" />
            ))}
          </g>
          <FlatProp prop={look.prop} />
        </g>
      </g>
      <g className="st-flat__laptop">
        <rect className="st-flat__screen" x="8" y="10" width="6" height="2.6" />
        <rect x="7.5" y="12.4" width="7" height="0.6" fill="#4A4846" />
      </g>
      <g className="st-flat__dots">
        <rect x="9.6" y="0.6" width="0.8" height="0.8" />
        <rect x="10.7" y="0.6" width="0.8" height="0.8" />
        <rect x="11.8" y="0.6" width="0.8" height="0.8" />
      </g>
    </svg>
  );
}

/**
 * Where the 2D figure sits inside its button: the same place and size as the 3D figure (feet on the floor point, the
 * body centred on baseX, one voxel = a tenth of a figure unit), so names, bubbles and flights line up with it exactly.
 * The SVG's body centre is x 11 and its feet are at y 13 (viewBox 0 0 21 15, see FlatFigure).
 */
export function flatBox(cell: Pick<StudioCell, 'x' | 'y' | 'baseX' | 'baseY' | 'scale'>, stageTop: number, inset = 8): { left: number; top: number; width: number; height: number } {
  const v = cell.scale * 0.1;
  return { left: cell.baseX - cell.x - inset - 11 * v, top: cell.baseY - cell.y - stageTop - 13 * v, width: 21 * v, height: 15 * v };
}

// ---------------------------------------------------------------- one figure's HTML

const LAMP_WORD: Record<FigurePose, string> = { idle: 'idle', working: 'working', needs: 'needs', finished: 'done', failed: 'failed' };

interface CellProps {
  fig: StudioFigure;
  cell: StudioCell;
  now: number;
  flat: boolean;
  dropOn: boolean;
  hot: boolean;
  setHot: (id: string | undefined) => void;
  reduced: boolean;
  register: Props['register'];
  onOpen: Props['onOpen'];
  onAnswer: Props['onAnswer'];
  onQueue: Props['onQueue'];
  onKey: Props['onKey'];
  onTaskDrag: Props['onTaskDrag'];
  onTaskDrop: Props['onTaskDrop'];
  onTaskLeave: Props['onTaskLeave'];
}

const FigureCell = memo(function FigureCell({ fig, cell: base, now, flat, dropOn, hot, setHot, reduced, register, onOpen, onAnswer, onQueue, onKey, onTaskDrag, onTaskDrop, onTaskLeave }: CellProps) {
  const { card, pose } = fig;
  const color = studioColor(card.color);
  const look = figureLook(card.agentId, fig.agent?.look);
  // The Chief stands a little larger: its head, mark and title sit higher (the flight lands on the head).
  const cell = sizedCell(base, look.size);
  const ref = useCallback((el: HTMLElement | null) => register(card.agentId, el), [register, card.agentId]);
  // A paused agent at rest says so, so it is clear why nothing is handed to it.
  const pausedRest = !!fig.agent?.paused && pose === 'idle';
  const line = pausedRest ? 'Paused' : figureLine(card, pose, now, fig.done);
  const parts: { text: string; clock?: string } = pausedRest ? { text: 'Paused' } : figureLineParts(card, pose, now, fig.done);
  const name = card.name;
  const label = `${name}. ${POSE_WORD[pose]}. ${line}.${card.queue.length ? ` ${card.queue.length} waiting.` : ''}${pose === 'needs' ? ' Press Enter to answer.' : ' Press Enter to open.'}`;
  const stageTop = cell.stageY - cell.y;
  const btn = useRef<HTMLButtonElement>(null);
  const open = () => {
    if (pose === 'needs' && card.primary?.needId && btn.current) onAnswer(card, btn.current);
    else onOpen(card);
  };
  // The line types in when work starts or changes step; it waits while an assignment is still in the air.
  const typed = pose === 'working' && !reduced;
  const lineKey = `${pose}:${parts.text}`;
  return (
    <div
      ref={ref}
      role="listitem"
      className={cx('st-cell', `is-${pose}`, fig.chief && 'is-chief', dropOn && 'is-drop', hot && 'is-hot')}
      data-mc-agent={card.agentId}
      data-lit={fig.highlight ? 'true' : undefined}
      style={{ left: cell.x, top: cell.y, width: cell.w, height: cell.h, ['--c' as string]: softAgent(color) }}
      onDragOver={(e) => onTaskDrag(e, card.agentId)}
      onDragLeave={onTaskLeave}
      onDrop={(e) => onTaskDrop(e, card.agentId)}
    >
      <button
        ref={btn}
        type="button"
        className="st-fig"
        data-mc-open={card.agentId}
        style={{ top: stageTop, height: cell.stageH }}
        aria-label={label}
        onClick={open}
        onKeyDown={(e) => onKey(e, card)}
        onPointerEnter={() => setHot(card.agentId)}
        onPointerLeave={() => setHot(undefined)}
        onFocus={() => setHot(card.agentId)}
        onBlur={() => setHot(undefined)}
      >
        {flat ? (
          <span className="st-fig__flat" style={flatBox(cell, stageTop)}>
            <FlatFigure pose={pose} color={color} look={look} />
          </span>
        ) : null}
      </button>
      <span className="st-fig__head" aria-hidden style={{ left: cell.baseX - cell.x, top: cell.headY - cell.y }} />
      {fig.highlight ? <span key={fig.highlight} className="st-lit" aria-hidden style={{ left: cell.baseX - cell.x, top: cell.headY - cell.y + cell.scale * 0.45 }} /> : null}

      <AnimatePresence>
        {fig.brief ? (
          <motion.span
            key="brief"
            className="st-bubble st-bubble--brief"
            style={{ left: cell.baseX - cell.x, top: cell.bubbleY - cell.y }}
            initial={reduced ? false : { opacity: 0, y: 6, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.2 } }}
            transition={{ type: 'spring', stiffness: 320, damping: 28 }}
            aria-hidden
          >
            New: {fig.brief}
          </motion.span>
        ) : pose === 'needs' ? (
          <motion.span key="needs" className={cx('st-bubble st-bubble--needs', reduced && 'is-still')} style={{ left: cell.markX - cell.x, top: cell.markY - cell.y }} initial={reduced ? false : { opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} transition={{ type: 'spring', stiffness: 360, damping: 24 }} aria-hidden>
            !
          </motion.span>
        ) : pose === 'finished' ? (
          <motion.span key="done" className={cx('st-bubble st-bubble--done', reduced && 'is-still')} style={{ left: cell.markX - cell.x, top: cell.markY - cell.y }} initial={reduced ? false : { opacity: 0, scale: 0.6, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.6 } }} transition={{ type: 'spring', stiffness: 360, damping: 22 }} aria-hidden>
            <Check />
          </motion.span>
        ) : pose === 'failed' ? (
          <motion.span key="failed" className="st-bubble st-bubble--failed" style={{ left: cell.markX - cell.x, top: cell.markY - cell.y }} initial={reduced ? false : { opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} aria-hidden>
            <X />
          </motion.span>
        ) : null}
      </AnimatePresence>

      <div className="st-cap" style={{ top: cell.captionY - cell.y }}>
        <span className="st-cap__name">
          <span className={cx('st-lamp', `is-${LAMP_WORD[pose]}`)} aria-hidden />
          <span className="st-cap__text">{name}</span>
          {card.also.length && (pose === 'working' || pose === 'needs') ? (
            <span className="st-cap__copies" title={`${name} is working on ${card.also.length + 1} things at once`}>
              ×{card.also.length + 1}
            </span>
          ) : null}
        </span>
        <span className={cx('st-cap__line', pose === 'working' && 'is-live')} aria-hidden>
          {fig.incoming ? (
            <span>&nbsp;</span>
          ) : (
            <>
              <span className="st-cap__words">{typed ? <TypeIn key={lineKey} text={parts.text} speed={18} /> : parts.text}</span>
              {parts.clock ? <span className="st-cap__clock">{parts.clock}</span> : null}
            </>
          )}
        </span>
        {card.queue.length && pose !== 'idle' ? (
          <button type="button" className="st-cap__queue" onClick={(e) => onQueue(card, e.currentTarget)} aria-label={`${card.queue.length} waiting for ${name}. Open the next one.`}>
            +{card.queue.length} waiting
          </button>
        ) : null}
      </div>
    </div>
  );
});

// ---------------------------------------------------------------- the tooltip

function Tip({ fig, cell, now, width }: { fig: StudioFigure; cell: StudioCell; now: number; width: number }) {
  const { card, pose } = fig;
  // Beside the figure, never over it: to the right when there is room, else to the left.
  const w = 288;
  const reach = cell.scale * 0.62;
  const left = cell.baseX + reach + w + 8 <= width ? cell.baseX + reach : Math.max(8, cell.baseX - reach - w);
  const result = fig.done?.result || card.last?.result;
  const step = pose === 'working' || pose === 'needs' || pose === 'failed' ? card.line : '';
  return (
    <motion.div
      className="st-tip"
      role="tooltip"
      style={{ left, top: Math.max(4, cell.headY - 8), width: w }}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ duration: 0.16 }}
    >
      <span className="st-tip__head">
        <span className="st-tip__name">{card.name}</span>
        <span className={cx('st-tip__state', `is-${LAMP_WORD[pose]}`)}>{POSE_WORD[pose]}</span>
      </span>
      {card.primary && pose !== 'idle' ? <span className="st-tip__title">{card.primary.title}</span> : null}
      {step ? <span className="st-tip__step">{step}</span> : null}
      {card.also.length && pose !== 'idle' ? (
        <span className="st-tip__also">
          <span className="st-tip__label">Also working on</span>
          {card.also.slice(0, 4).map((w) => (
            <span key={w.key} className="st-tip__also-row">{w.title}</span>
          ))}
          {card.also.length > 4 ? <span className="st-tip__also-row">and {card.also.length - 4} more</span> : null}
        </span>
      ) : null}
      {card.startedAt && (pose === 'working' || pose === 'needs') ? (
        <span className="st-tip__row">
          <span>Elapsed</span>
          <span className="mono">{shortClock(now - card.startedAt)}</span>
        </span>
      ) : null}
      {card.queue.length ? (
        <span className="st-tip__row">
          <span>Waiting behind it</span>
          <span className="mono">{card.queue.length}</span>
        </span>
      ) : null}
      {result ? (
        <span className="st-tip__last">
          <span className="st-tip__label">Last result{card.last?.at ? `, ${timeAgo(new Date(card.last.at).toISOString(), now)}` : ''}</span>
          {result}
        </span>
      ) : !step ? (
        <span className="st-tip__last">Nothing finished yet today.</span>
      ) : null}
      <span className="st-tip__hint">{pose === 'needs' ? 'Click to answer' : 'Click to open'}</span>
    </motion.div>
  );
}

// ---------------------------------------------------------------- chains: a line from figure to figure

/** At most this many chains draw at once (the newest), so the floor never turns into a tangle. */
const MAX_CHAIN_LINES = 3;

/** One chain as points on the floor under its figures, in step order (a step on the same agent as the one before adds no hop). */
export function chainPoints(chain: Pick<JobChain, 'steps'>, cellOf: (agentId: string) => { x: number; y: number } | undefined): { x: number; y: number; steps: number[] }[] {
  const out: { x: number; y: number; steps: number[]; agentId: string }[] = [];
  chain.steps.forEach((st, i) => {
    const at = cellOf(st.agentId);
    if (!at) return;
    const last = out[out.length - 1];
    if (last && last.agentId === st.agentId) last.steps.push(i);
    else out.push({ x: at.x, y: at.y, steps: [i], agentId: st.agentId });
  });
  return out.map(({ x, y, steps }) => ({ x, y, steps }));
}

/** A low arc along the floor that rises behind the figures between two points (drawn under the canvas, so the
 * figures stand in front of it and it never crosses a name). */
function arc(a: { x: number; y: number }, b: { x: number; y: number }, lift: number): string {
  const mx = (a.x + b.x) / 2;
  const my = Math.min(a.y, b.y) - lift - Math.min(70, Math.hypot(b.x - a.x, b.y - a.y) * 0.05);
  return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

function ChainLines({ chains, cellOf, reduced }: { chains: JobChain[]; cellOf: (agentId: string) => { x: number; y: number } | undefined; reduced: boolean }) {
  const live = chains.slice(0, MAX_CHAIN_LINES);
  if (!live.length) return null;
  const drawn = live.map((c, ci) => {
    const pts = chainPoints(c, (id) => {
      const at = cellOf(id);
      return at ? { x: at.x, y: at.y - 4 - ci * 6 } : undefined;
    });
    const nowIdx = pts.findIndex((p) => p.steps.includes(c.current));
    const stateOf = (k: number) => (nowIdx < 0 ? 'todo' : k < nowIdx ? 'done' : k === nowIdx ? 'now' : 'todo');
    return { c, pts, stateOf };
  });
  return (
    <>
      <svg className={cx('st-chains st-chains--lines', reduced && 'is-still')} aria-hidden focusable="false">
        {drawn.map(({ c, pts, stateOf }) => (
          <g key={c.id} className={cx('st-chain', `is-${c.status}`)} data-chain={c.id}>
            {pts.slice(1).map((b, k) => (
              <path key={k} className={cx('st-chain__seg', `is-${stateOf(k + 1)}`)} d={arc(pts[k], b, 16)} />
            ))}
          </g>
        ))}
      </svg>
      <svg className={cx('st-chains st-chains--nodes', reduced && 'is-still')} aria-hidden focusable="false">
        {drawn.map(({ c, pts, stateOf }) => (
          <g key={c.id} className={cx('st-chain', `is-${c.status}`)}>
            {pts.map((p, k) => {
              const state = stateOf(k);
              return (
                <g key={k} className={cx('st-chain__node', `is-${state}`)} transform={`translate(${p.x.toFixed(1)} ${(p.y + 14).toFixed(1)})`}>
                  {state === 'now' && c.status === 'running' ? <circle className="st-chain__pulse" r="11" /> : null}
                  <circle className="st-chain__dot" r={state === 'now' ? 10 : 8} />
                  <text className="st-chain__n" dy="0.35em" textAnchor="middle">
                    {p.steps.map((i) => i + 1).join(',')}
                  </text>
                </g>
              );
            })}
          </g>
        ))}
      </svg>
    </>
  );
}

// ---------------------------------------------------------------- the studio

export default function Studio({ figures, chains = [], reduced, active, dropOn, register, onOpen, onAnswer, onQueue, onKey, onTaskDrag, onTaskDrop, onTaskLeave }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return undefined;
    // A hidden Home (display: none, another page showing) measures 0 x 0: keep the last real size, so the canvas and
    // its figures stay exactly as they were instead of being torn down and rebuilt.
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w === 0 || h === 0) return;
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  // Draw only while the page is visible and the studio is on screen.
  const [visible, setVisible] = useState(() => !document.hidden);
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const onVis = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1];
      if (e) setOnScreen(e.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const [failed, setFailed] = useState(() => !webglAvailable());
  // A real context loss (the GPU reset, the driver updated) rebuilds the canvas, up to three times; only then do the
  // flat 2D figures take over. A crash inside the scene goes straight to the flat figures.
  const [glKey, setGlKey] = useState(0);
  const onFail = useCallback((err?: unknown) => {
    if (err instanceof Error && /context was lost/i.test(err.message)) {
      setGlKey((k) => {
        if (k >= 3) setFailed(true);
        return k + 1;
      });
      return;
    }
    setFailed(true);
  }, []);
  const [hot, setHot] = useState<string | undefined>();

  // Every size chooses its rows, so the ultrawide gets two rows of seven with clear air between figures (the owner found one
  // packed row too close); its figures are capped a little smaller than the space would allow.
  const layout = useMemo(
    () => studioLayout(figures.length, size.w, size.h, { captionH: size.w > 2000 ? 64 : 58, maxStage: size.w > 2000 ? 200 : 300 }),
    [figures.length, size.w, size.h],
  );
  const floors = useMemo(() => rowFloors(layout), [layout]);
  const anyLive = figures.some((f) => f.pose === 'working' || f.pose === 'needs');
  const now = useNow(1000, active && anyLive);

  const slots = useMemo<FigureSlot[]>(
    () =>
      figures.flatMap((f, i) => {
        const c = layout.cells[i];
        if (!c) return [];
        const look = figureLook(f.card.agentId, f.agent?.look);
        const main: FigureSlot = { id: f.card.agentId, color: studioColor(f.card.color), look, pose: f.pose, x: c.baseX, y: c.baseY, scale: c.scale, cue: f.cue, hot: hot === f.card.agentId };
        // One agent doing several things at once (2026-12-04): a smaller copy of the figure for each extra piece of
        // work, up to two, standing just behind it on either side and typing too. A copy pops out of the agent itself.
        if (f.chief || !(f.pose === 'working' || f.pose === 'needs')) return [main];
        const unit = c.scale * look.size;
        const dx = Math.max(unit * 0.55, Math.min(unit * 0.95, c.w / 2 - unit * 0.4));
        const copies = f.card.also.slice(0, 2).map((w, k): FigureSlot => ({
          id: `${f.card.agentId}::${w.key}`,
          color: main.color,
          look: { ...look, size: look.size * 0.62 },
          pose: 'working',
          x: c.baseX + (k === 0 ? -dx : dx),
          y: c.baseY - unit * 0.1,
          z: -unit * 1.4,
          scale: c.scale,
          cue: 0,
          hot: false,
          copyOf: { fromX: c.baseX, fromY: c.baseY },
        }));
        return [...copies, main];
      }),
    [figures, layout, hot],
  );
  const cellOf = useCallback(
    (agentId: string) => {
      const i = figures.findIndex((f) => f.card.agentId === agentId);
      const c = i >= 0 ? layout.cells[i] : undefined;
      return c ? { x: c.baseX, y: c.baseY } : undefined;
    },
    [figures, layout],
  );
  const hotFig = hot ? figures.find((f) => f.card.agentId === hot) : undefined;
  const hotBase = hotFig ? layout.cells[figures.indexOf(hotFig)] : undefined;
  const hotCell = hotFig && hotBase ? sizedCell(hotBase, figureLook(hotFig.card.agentId, hotFig.agent?.look).size) : undefined;

  return (
    <div ref={wrap} className={cx('st', failed && 'is-flat')} role="list" aria-label="Your agents. Each figure shows what that agent is doing now.">
      {!failed && size.w > 0 ? (
        <CanvasBoundary key={glKey} onFail={onFail}>
          <Suspense fallback={null}>
            <Figures3D slots={slots} width={size.w} height={size.h} reduced={reduced} active={active && visible && onScreen} onFail={onFail} />
          </Suspense>
        </CanvasBoundary>
      ) : null}
      {layout.cells.length
        ? floors.map((y) => <span key={y} className="st-floor" aria-hidden style={{ top: y, height: Math.round(layout.cells[0].scale * 0.62) }} />)
        : null}
      {layout.cells.length && chains.length ? <ChainLines chains={chains} cellOf={cellOf} reduced={reduced} /> : null}
      {figures.map((f, i) =>
        layout.cells[i] ? (
          <FigureCell
            key={f.card.agentId}
            fig={f}
            cell={layout.cells[i]}
            now={now}
            flat={failed}
            dropOn={dropOn === f.card.agentId}
            hot={hot === f.card.agentId}
            setHot={setHot}
            reduced={reduced}
            register={register}
            onOpen={onOpen}
            onAnswer={onAnswer}
            onQueue={onQueue}
            onKey={onKey}
            onTaskDrag={onTaskDrag}
            onTaskDrop={onTaskDrop}
            onTaskLeave={onTaskLeave}
          />
        ) : null,
      )}
      <AnimatePresence>{hotFig && hotCell ? <Tip key={hotFig.card.agentId} fig={hotFig} cell={hotCell} now={now} width={size.w} /> : null}</AnimatePresence>
    </div>
  );
}
