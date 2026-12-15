// Dashed component kit. Every screen and panel builds from these, so the look stays one system.
import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { AnimatePresence, animate, motion, useMotionValue, useTransform } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Brain,
  ChevronLeft,
  CheckCircle2,
  Compass,
  Crown,
  FlaskConical,
  Hammer,
  Info,
  Megaphone,
  Palette,
  Scale,
  ScanSearch,
  Shield,
  ShieldCheck,
  Sparkles,
  Stamp,
  Telescope,
  Workflow,
  Wrench,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import type { FigureState } from '../../../shared/figure.ts';
import { studioColor } from '../../../shared/palette.ts';
import type { AgentDef, NeedItem, Run } from '../../../shared/types.ts';
import { useDashed } from '../store.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { GLIDE, SNAP } from '../fx/motion.ts';
import { useMotionReduced } from '../fx/prefs.ts';
import { ODO_CELLS, cellOffsetPct, changeDir, restCell, settleCell, wheelTarget } from './odometer.ts';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

/** Calm spring with no visible overshoot. Use for every UI movement. */
export const SPRING = { type: 'spring', stiffness: 420, damping: 40, mass: 0.9 } as const;
export const SPRING_SOFT = { type: 'spring', stiffness: 220, damping: 30, mass: 1 } as const;

// ---------------------------------------------------------------- icons for agents

export const AGENT_ICONS: Record<string, LucideIcon> = {
  compass: Compass,
  crown: Crown,
  telescope: Telescope,
  workflow: Workflow,
  'scan-search': ScanSearch,
  'flask-conical': FlaskConical,
  'shield-check': ShieldCheck,
  shield: Shield,
  wrench: Wrench,
  stamp: Stamp,
  scale: Scale,
  activity: Activity,
  palette: Palette,
  megaphone: Megaphone,
  hammer: Hammer,
  brain: Brain,
  sparkles: Sparkles,
  bot: Bot,
};
export const iconFor = (name?: string): LucideIcon => (name && AGENT_ICONS[name]) || Bot;

// ---------------------------------------------------------------- buttons

/** primary: the black pill (one per screen). secondary and quiet: the white pill with a hairline. accent: the
 * same black pill for an action inside a list. ghost: a text button. danger: a white pill in red ink. */
type BtnVariant = 'primary' | 'secondary' | 'accent' | 'mint' | 'quiet' | 'ghost' | 'danger';
export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onDrag' | 'onDragStart' | 'onDragEnd' | 'onAnimationStart'> {
  variant?: BtnVariant;
  size?: 'sm' | 'md' | 'lg';
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'quiet', size = 'md', icon: Icon, iconRight: IconRight, loading, children, className, disabled, ...rest },
  ref,
) {
  return (
    <motion.button
      ref={ref}
      whileTap={{ scale: 0.97 }}
      transition={SPRING}
      className={cx('btn', `btn--${variant}`, size !== 'md' && `btn--${size}`, className)}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden /> : Icon ? <Icon aria-hidden /> : null}
      {children}
      {IconRight ? <IconRight aria-hidden /> : null}
    </motion.button>
  );
});

export function IconButton({
  icon: Icon,
  label,
  size = 'md',
  className,
  ...rest
}: { icon: LucideIcon; label: string; size?: 'sm' | 'md' } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-label={label} title={label} className={cx('icon-btn', size === 'sm' && 'icon-btn--sm', className)} {...rest}>
      <Icon aria-hidden />
    </button>
  );
}

// ---------------------------------------------------------------- pills, dots, kbd

export type Tone = 'neutral' | 'accent' | 'azure' | 'mint' | 'amber' | 'coral' | 'iris' | 'solid';
export function Pill({ tone = 'neutral', dot, icon: Icon, children, className, style }: { tone?: Tone; dot?: boolean; icon?: LucideIcon; children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <span className={cx('pill', tone !== 'neutral' && `pill--${tone}`, className)} style={style}>
      {dot ? <span className="pill__dot" aria-hidden /> : null}
      {Icon ? <Icon aria-hidden /> : null}
      {children}
    </span>
  );
}

// ---------------------------------------------------------------- Badge (Dashed Studio)

/** Studio badge tones. The older kit tone names are accepted too (vwKit.tsx Badge takes the same props). */
export type BadgeTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'solid';
const BADGE_FROM_TONE: Record<Tone, BadgeTone> = {
  neutral: 'neutral',
  accent: 'neutral',
  azure: 'info',
  mint: 'success',
  amber: 'warning',
  coral: 'danger',
  iris: 'neutral',
  solid: 'solid',
};
export const badgeTone = (t?: Tone | BadgeTone): BadgeTone => (!t ? 'neutral' : t in BADGE_FROM_TONE ? BADGE_FROM_TONE[t as Tone] : (t as BadgeTone));

/**
 * One badge: 22 px high, a pill, 12 px Geist 500, a tonal fill (success, warning, danger, info, neutral).
 * A dot only for live states (working, needs you). `filled` is a solid fill for the one state that must read at a glance.
 */
export function Badge({
  tone,
  dot,
  filled,
  icon: Icon,
  children,
  className,
  style,
  title,
}: {
  tone?: Tone | BadgeTone;
  dot?: boolean;
  filled?: boolean;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  title?: string;
}) {
  const t = badgeTone(tone);
  return (
    <span className={cx('badge', `badge--${t}`, filled && 'badge--filled', dot && 'badge--live', className)} style={style} title={title}>
      {dot ? <span className="badge__dot" aria-hidden /> : null}
      {Icon ? <Icon aria-hidden /> : null}
      {children}
    </span>
  );
}

export const STATE_LABEL: Record<FigureState, string> = {
  idle: 'Idle',
  queued: 'Queued',
  working: 'Working',
  needs_you: 'Needs you',
  done: 'Done',
  error: 'Error',
};
export const STATE_TONE: Record<FigureState, Tone> = {
  idle: 'neutral',
  queued: 'amber',
  working: 'azure',
  needs_you: 'amber',
  done: 'mint',
  error: 'coral',
};

export function StatePill({ state }: { state: FigureState }) {
  return (
    <Badge tone={STATE_TONE[state]}>
      {STATE_LABEL[state]}
    </Badge>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Spinner() {
  return <span className="spinner" role="status" aria-label="Loading" />;
}

/** Shimmering text for work in progress. */
export function Thinking({ children }: { children: ReactNode }) {
  return <span className="shimmer">{children}</span>;
}

// ---------------------------------------------------------------- avatar

/**
 * A small agent portrait: the agent's own worker figure (a still from the portrait studio, posed by its state) on a
 * calm tile in a soft tint of its colour, with a hairline and a soft shadow. The ring shows a state that is not idle.
 */
/**
 * The agent's mark (2026-11-23, owner: "i dont like the glass finishing ... with the shine on the 3d objects"): a flat,
 * softly shaded tile in a calm tint of the agent's colour with its icon in a deep ink of that colour. It replaces the
 * 3D portrait everywhere in the interface, matching the flat marks of the Build Index suite, and costs no WebGL.
 * `glyph` "initial" shows the first letter of the name instead of the icon.
 */
/**
 * The lamp (Night shift, 26 November 2026): Dashed's one signature. Every agent mark carries a small status lamp:
 * steady green while it works, amber when it needs you, dim when idle. One cheap map per store change, shared by every
 * mark (no per-mark scan of runs and needs).
 */
export type LampState = 'working' | 'needs' | 'idle';
const LAMP_LABEL: Record<LampState, string> = { working: 'working', needs: 'needs you', idle: 'idle' };
let lampCache: { runs: Run[]; needs: NeedItem[]; map: Map<string, LampState> } | null = null;
export function lampMap(runs: Run[], needs: NeedItem[]): Map<string, LampState> {
  if (lampCache && lampCache.runs === runs && lampCache.needs === needs) return lampCache.map;
  const map = new Map<string, LampState>();
  for (const r of runs) if (r.status === 'working' || r.status === 'starting') map.set(r.agentId, 'working');
  for (const r of runs) if (r.status === 'waiting') map.set(r.agentId, 'needs');
  for (const n of needs) if (n.status === 'pending' && n.agentId && (n.kind === 'tool' || n.kind === 'diff' || n.kind === 'reply')) map.set(n.agentId, 'needs');
  lampCache = { runs, needs, map };
  return map;
}
export const lampFromState = (s?: FigureState): LampState => (s === 'working' ? 'working' : s === 'needs_you' ? 'needs' : 'idle');
function useLamp(id: string | undefined, state: FigureState | undefined): LampState | null {
  const live = useDashed((s) => (id ? (lampMap(s.runs, s.needs).get(id) ?? 'idle') : null));
  return state ? lampFromState(state) : live;
}
export function Lamp({ state, size = 8 }: { state: LampState; size?: number }) {
  return <span className={cx('lamp', state !== 'idle' && `lamp--${state}`)} style={{ ['--lamp-size' as string]: `${size}px` }} title={LAMP_LABEL[state]} aria-hidden />;
}

/** `state` sets the lamp from a known state; otherwise it follows the agent's live work. `lamp={false}` hides it. */
export function AgentMark({ agent, size = 36, glyph = 'icon', className, state, lamp = true }: { agent?: Pick<AgentDef, 'color' | 'icon' | 'name'> & { id?: string }; size?: number; glyph?: 'icon' | 'initial'; className?: string; state?: FigureState; lamp?: boolean }) {
  const color = studioColor(agent?.color);
  const Icon = iconFor(agent?.icon);
  const initial = (agent?.name ?? '').trim().charAt(0).toUpperCase() || 'A';
  const lampState = useLamp(lamp ? agent?.id : undefined, lamp ? state : undefined);
  return (
    <span className={cx('mark', className)} style={{ width: size, height: size, ['--mk' as string]: color }} aria-hidden>
      {glyph === 'initial' ? <span className="mark__initial" style={{ fontSize: Math.round(size * 0.42) }}>{initial}</span> : <Icon className="mark__icon" style={{ width: Math.round(size * 0.48), height: Math.round(size * 0.48) }} strokeWidth={1.5} />}
      {lampState ? <Lamp state={lampState} size={Math.max(6, Math.min(10, Math.round(size * 0.22)))} /> : null}
    </span>
  );
}

export function AgentAvatar({ agent, size = 36, state }: { agent?: Pick<AgentDef, 'color' | 'icon' | 'name'> & { id?: string }; size?: number; state?: FigureState }) {
  const color = studioColor(agent?.color);
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        ['--av-c' as string]: color,
      }}
      role="img"
      aria-label={agent?.name || 'Agent'}
    >
      <AgentMark agent={agent} size={size} state={state} />
    </span>
  );
}

/**
 * Slate and indigo: an agent's colour with 30 percent slate 800 mixed in, so the dots and edges it paints
 * on Home sit calmly on white at 3:1 or more while each agent keeps its own hue (yellow is the hardest, 3.25:1). Use it wherever
 * an agent colour paints chrome on Home.
 */
export function softAgent(hex: string): string {
  return `color-mix(in oklab, ${hex} 70%, #0d0c0a)`;
}

export function lighten(hex: string, amount: number): string {
  const n = hex.replace('#', '');
  const full = n.length === 3 ? n.split('').map((c) => c + c).join('') : n;
  const v = parseInt(full, 16);
  const r = (v >> 16) & 255;
  const g = (v >> 8) & 255;
  const b = v & 255;
  const mix = (c: number) => Math.round(c + (255 - c) * amount);
  return `#${[mix(r), mix(g), mix(b)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

// ---------------------------------------------------------------- glass panels with cursor light

export function useSpotlight<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${e.clientX - r.left}px`);
      el.style.setProperty('--my', `${e.clientY - r.top}px`);
      el.style.setProperty('--spot-o', '1');
    };
    const leave = () => el.style.setProperty('--spot-o', '0');
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    return () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
    };
  }, []);
  return ref;
}

export function Glass({ children, className, spotlight = true, padded = true, ...rest }: HTMLAttributes<HTMLDivElement> & { spotlight?: boolean; padded?: boolean }) {
  const ref = useSpotlight<HTMLDivElement>();
  return (
    <div ref={spotlight ? ref : undefined} className={cx('glass', spotlight && 'spot', padded && 'panel', className)} {...rest}>
      {children}
    </div>
  );
}

export function SectionHead({ title, count, action, icon: Icon }: { title: string; count?: number; action?: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="section-head">
      {Icon ? <Icon width={17} height={17} strokeWidth={1.9} aria-hidden style={{ color: 'var(--ink-3)' }} /> : null}
      <h3>{title}</h3>
      {count !== undefined ? <span className="section-head__count">{count}</span> : null}
      {action ? <div className="section-head__action">{action}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- animated numbers and text

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
const ODO_STEP_S = 0.035;
/** Three runs of 0 to 9, so a wheel can roll either way without spinning back through every digit (odometer.ts). */
const ODO_STRIP = [...DIGITS, ...DIGITS, ...DIGITS];

/**
 * One odometer wheel. It rests in the middle run of the strip, rolls in the direction the number changed
 * (dir: 1 up, -1 down), then snaps back to the middle run without any visible movement. Transform only.
 */
function OdoWheel({ digit, fromRight, dir, dim }: { digit: number; fromRight: number; dir: number; dim?: boolean }) {
  // Every figure counts up from zero when it first appears (the entry and each view change), then rolls on change.
  const cell = useRef(restCell(0));
  const pos = useMotionValue(cell.current);
  const first = useRef(true);
  const y = useTransform(pos, (c) => `${cellOffsetPct(c)}%`);
  const dirRef = useRef(dir);
  dirRef.current = dir;
  const flight = useRef<{ stop: () => void } | null>(null);
  useEffect(() => {
    // Cancel a roll still in flight and fold the strip back into the middle run (same digit, same picture).
    flight.current?.stop();
    flight.current = null;
    const shift = cell.current - settleCell(cell.current);
    if (shift !== 0) {
      cell.current -= shift;
      pos.set(Math.max(0, Math.min(ODO_CELLS - 1, pos.get() - shift)));
    }
    const target = wheelTarget(cell.current, digit, dirRef.current);
    const isFirst = first.current;
    first.current = false;
    if (target === cell.current) {
      // Nothing to roll; make sure a stopped roll (a remount) never leaves the strip between two digits.
      if (pos.get() !== target) pos.set(target);
      return;
    }
    cell.current = target;
    const run = animate(pos, target, isFirst ? { duration: 0.9, ease: [0.22, 1, 0.36, 1], delay: 0.12 + fromRight * 0.05 } : { ...GLIDE, delay: Math.min(fromRight * ODO_STEP_S, 0.14) });
    flight.current = run;
    void run.then(() => {
      if (flight.current !== run) return; // a newer change took over
      flight.current = null;
      cell.current = settleCell(target);
      pos.set(cell.current);
    });
  }, [digit, fromRight, pos]);
  useEffect(
    () => () => {
      flight.current?.stop();
    },
    [],
  );
  return (
    <span className={cx('odo__col', dim && 'odo__dim')}>
      <motion.span className="odo__strip" style={{ y }}>
        {ODO_STRIP.map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </motion.span>
    </span>
  );
}

/**
 * A number that rolls like an odometer when it changes, digit by digit, always turning the way the number
 * moved. Wheels are keyed from the right so a number that gains a digit keeps the old wheels turning. First
 * paint is still, and reduced motion (system or Dashed setting) shows plain text.
 */
export function NumberTicker({
  value,
  format = (n) => String(Math.round(n)),
  className,
  unit,
  dim,
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
  /** A suffix such as "min" or "agents": smaller and grey, so the figure itself stays calm. */
  unit?: string;
  /** Grey the part after the decimal point ($1,365,192.43 reads as a calm figure). */
  dim?: boolean;
}) {
  const reduce = useMotionReduced();
  const before = useRef(value);
  const dir = changeDir(before.current, value);
  useEffect(() => {
    before.current = value;
  });
  const text = format(value);
  const unitEl = unit ? <span className="num__unit">{unit}</span> : null;
  if (reduce) {
    const dot = dim ? text.indexOf('.') : -1;
    return (
      <span className={cx('num', className)}>
        {dot >= 0 ? (
          <>
            {text.slice(0, dot)}
            <span className="num__dim">{text.slice(dot)}</span>
          </>
        ) : (
          text
        )}
        {unitEl}
      </span>
    );
  }
  const chars = Array.from(text);
  const dot = dim ? chars.indexOf('.') : -1;
  return (
    <span className={cx('num', className)}>
      <span className="fx-sr">{unit ? `${text} ${unit}` : text}</span>
      <span className="odo" aria-hidden>
        {chars.map((ch, i) => {
          const fromRight = chars.length - 1 - i;
          const soft = dot >= 0 && i >= dot;
          return /^[0-9]$/.test(ch) ? (
            <OdoWheel key={`d${fromRight}`} digit={Number(ch)} fromRight={fromRight} dir={dir} dim={soft} />
          ) : (
            <span key={`s${fromRight}`} className={cx('odo__sym', soft && 'odo__dim')}>
              {ch}
            </span>
          );
        })}
      </span>
      {unitEl ? <span aria-hidden>{unitEl}</span> : null}
    </span>
  );
}

/** A check mark that draws itself (SVG stroke-dashoffset). `still` shows it fully drawn at once. */
export function DrawnTick({ size = 18, delay = 0, still, className }: { size?: number; delay?: number; still?: boolean; className?: string }) {
  return (
    <svg
      className={cx('tick', still && 'tick--still', className)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden
      focusable="false"
      style={delay ? ({ ['--tick-delay' as string]: `${delay}s` } as CSSProperties) : undefined}
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} />
    </svg>
  );
}

/** Text that rolls up into place when it changes (a one-line status, a step). `k` is the change key. */
export function RollText({ k, children, className }: { k: string; children: ReactNode; className?: string }) {
  return (
    <span className={cx('roll', className)}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={k}
          className="roll__item"
          initial={{ y: '70%', opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: '-70%', opacity: 0 }}
          transition={SNAP}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** Text that types itself in once, then stays. */
export function TypeIn({ text, speed = 14, className }: { text: string; speed?: number; className?: string }) {
  const reduce = useMotionReduced();
  const [n, setN] = useState(reduce ? text.length : 0);
  useEffect(() => {
    if (reduce) {
      setN(text.length);
      return;
    }
    setN(0);
    const step = Math.max(1, Math.ceil(text.length / 90));
    const id = setInterval(() => setN((c) => (c >= text.length ? (clearInterval(id), c) : c + step)), speed);
    return () => clearInterval(id);
  }, [text, speed, reduce]);
  return (
    <span className={className}>
      <span className="fx-sr">{text}</span>
      <span aria-hidden>{text.slice(0, n)}</span>
      {n < text.length ? <span aria-hidden style={{ opacity: 0.35 }}>▍</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------- time and formatting

export function timeAgo(iso?: string, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export function daysSince(iso?: string, now = Date.now()): number | undefined {
  if (!iso) return undefined;
  return Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000));
}

export function TimeAgo({ iso }: { iso?: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  return (
    <time dateTime={iso} title={iso ? new Date(iso).toLocaleString() : undefined}>
      {timeAgo(iso)}
    </time>
  );
}

export const fmtCost = (usd?: number) => (usd === undefined ? '' : usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`);
export const fmtDuration = (ms?: number) => {
  if (ms === undefined) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(s % 60).padStart(2, '0')}s`;
};
export const shortPath = (p?: string) => (p ? p.split(/[\\/]+/).filter(Boolean).slice(-2).join('/') : '');

// ---------------------------------------------------------------- overlays

export function Drawer({ open, onClose, title, icon, actions, footer, children, width }: { open: boolean; onClose: () => void; title: ReactNode; icon?: ReactNode; actions?: ReactNode; footer?: ReactNode; children: ReactNode; width?: number }) {
  useEscape(open, onClose);
  useCloseOnNavigate(open, onClose);
  const trap = useFocusTrap<HTMLDivElement>(open);
  const titleId = useId();
  // Reduced motion: the drawer fades in place instead of sliding in.
  const slide = useMotionReduced() ? 0 : 40;
  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            ref={trap}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="drawer"
            style={width ? { width: `min(${width}px, calc(100vw - 20px))` } : undefined}
            initial={{ x: slide, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: slide, opacity: 0 }}
            transition={SPRING}
          >
            <div className="drawer__head">
              {/* On a phone the drawer fills the screen and this Back button stands in for the close cross (
                  "Phone"); on wider screens it is display: none and the cross stays. */}
              <button type="button" className="drawer__back" onClick={onClose}>
                <ChevronLeft aria-hidden />
                Back
              </button>
              {icon}
              <div className="drawer__title title-serif" id={titleId} role="heading" aria-level={2}>
                {title}
              </div>
              {actions}
              <IconButton icon={X} label="Close" onClick={onClose} />
            </div>
            <div className="drawer__body">{children}</div>
            {footer ? <div className="drawer__foot">{footer}</div> : null}
          </motion.div>
        </>
      ) : null}
    </AnimatePresence>
  );
}

/** A modal's own heading, set in the display serif by the theme through the `title-serif` hook. */
export function ModalTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cx('modal__title', 'title-serif', className)}>{children}</h2>;
}

/**
 * A dialog. On a phone it rises as a bottom sheet; `size="full"` makes it a full-screen sheet
 * instead, for the bigger builders. Wider screens ignore `size`.
 */
export function Modal({ open, onClose, children, label, title, size }: { open: boolean; onClose: () => void; children: ReactNode; label: string; title?: ReactNode; size?: 'full' }) {
  useEscape(open, onClose);
  useCloseOnNavigate(open, onClose);
  const trap = useFocusTrap<HTMLDivElement>(open);
  const lift = useMotionReduced() ? 0 : 1;
  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            ref={trap}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            className={cx('modal', size === 'full' && 'modal--full')}
            initial={{ opacity: 0, y: -10 * lift, scale: lift ? 0.98 : 1, x: '-50%' }}
            animate={{ opacity: 1, y: 0, scale: 1, x: '-50%' }}
            exit={{ opacity: 0, y: -6 * lift, scale: lift ? 0.98 : 1, x: '-50%' }}
            transition={SPRING}
          >
            {title ? (
              <div className="modal__head">
                <ModalTitle>{title}</ModalTitle>
              </div>
            ) : null}
            {children}
          </motion.div>
        </>
      ) : null}
    </AnimatePresence>
  );
}

/** Moving to another page (a link, Back, a changed address) closes a dialog or drawer, so its overlay never stays up over the new page. */
export function useCloseOnNavigate(open: boolean, onClose: () => void) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    if (!open) return;
    const away = () => latest.current();
    window.addEventListener('hashchange', away);
    window.addEventListener('popstate', away);
    return () => {
      window.removeEventListener('hashchange', away);
      window.removeEventListener('popstate', away);
    };
  }, [open]);
}

const escapeStack: (() => void)[] = [];
let escapeListening = false;
function onGlobalEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !escapeStack.length) return;
  e.preventDefault();
  escapeStack[escapeStack.length - 1]();
}

/** Escape closes only the topmost open overlay. */
export function useEscape(active: boolean, fn: () => void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!active) return;
    const entry = () => latest.current();
    escapeStack.push(entry);
    if (!escapeListening) {
      window.addEventListener('keydown', onGlobalEscape);
      escapeListening = true;
    }
    return () => {
      const i = escapeStack.lastIndexOf(entry);
      if (i >= 0) escapeStack.splice(i, 1);
    };
  }, [active]);
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keeps Tab inside an open dialog and returns focus to where it came from on close. */
export function useFocusTrap<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);
  // Where focus was when the dialog was asked for, read while rendering the frame that first shows it. A field inside the
  // dialog can take focus (autoFocus) before this hook's effect runs, and then "where it came from" would be that field.
  const opener = useRef<HTMLElement | null>(null);
  const wasActive = useRef(false);
  if (active && !wasActive.current) {
    const a = typeof document !== 'undefined' ? document.activeElement : null;
    opener.current = a instanceof HTMLElement && a !== document.body ? a : null;
  }
  wasActive.current = active;
  useEffect(() => {
    if (!active) return;
    const before = opener.current;
    const el = ref.current;
    const focusFirst = () => {
      const node = ref.current;
      if (!node || node.contains(document.activeElement)) return;
      // The first focusable that is shown: a control hidden at this width (the drawer's phone-only Back) is skipped.
      const first = node.querySelector<HTMLElement>('[data-autofocus]') ?? Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).find((x) => x.getClientRects().length > 0) ?? null;
      (first ?? node).focus({ preventScroll: true });
    };
    const raf = requestAnimationFrame(focusFirst);
    const onKey = (e: KeyboardEvent) => {
      const node = ref.current;
      if (e.key !== 'Tab' || !node) return;
      const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((x) => x.offsetParent !== null);
      // A dialog with nothing to tab to (the shortcuts list) still keeps focus: Tab must not walk out to the page behind it.
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    el?.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      el?.removeEventListener('keydown', onKey);
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, [active]);
  return ref;
}

// ---------------------------------------------------------------- forms

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      {children}
      {hint ? <span className="field__hint">{hint}</span> : null}
    </label>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className="toggle" onClick={() => onChange(!checked)}>
      <motion.span className="toggle__knob" animate={{ x: checked ? 16 : 0 }} transition={SPRING} />
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  const id = useId();
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.value === value ? <motion.span layoutId={`seg-${id}`} className="segmented__thumb" transition={SPRING} /> : null}
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- empty, diff, toasts

export function Empty({ icon: Icon = Sparkles, title, children, action }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty__icon">
        <Icon width={20} height={20} aria-hidden />
      </span>
      <div className="empty__title">{title}</div>
      {children ? <div style={{ maxWidth: 360, fontSize: 'var(--fs-14)' }}>{children}</div> : null}
      {action}
    </div>
  );
}

const DIFF_LINE_LIMIT = 4000;

export function DiffView({ diff }: { diff: string }) {
  const all = diff.split('\n');
  const lines = all.length > DIFF_LINE_LIMIT ? all.slice(0, DIFF_LINE_LIMIT) : all;
  return (
    <div className="diff" role="region" aria-label="Changes">
      {lines.map((l, i) => {
        const cls = l.startsWith('diff --git') || l.startsWith('+++') || l.startsWith('---') ? 'file' : l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '';
        return (
          <div key={i} className={cls}>
            {l || ' '}
          </div>
        );
      })}
      {all.length > DIFF_LINE_LIMIT ? (
        <div className="diff__more" role="status">
          Showing the first {DIFF_LINE_LIMIT.toLocaleString()} of {all.length.toLocaleString()} lines. Open the folder to review the rest.
        </div>
      ) : null}
    </div>
  );
}

const TOAST_ICON = { info: Info, success: CheckCircle2, warn: AlertTriangle, error: XCircle } as const;
const TOAST_COLOR = { info: 'var(--ink)', success: 'var(--mint-ink)', warn: 'var(--amber-ink)', error: 'var(--coral-ink)' } as const;
/** The progress line colour per level: ink for information, then the status colours. */
const TOAST_EDGE = { info: 'var(--ink)', success: 'var(--mint)', warn: 'var(--amber)', error: 'var(--coral)' } as const;

type ToastData = { id: string; level: keyof typeof TOAST_ICON; text: string; action?: { label: string; run: () => void } };
const TOAST_MS = 5000;
/** A toast with an Undo stays long enough to read it and decide. */
const TOAST_ACTION_MS = 8000;

function ToastItem({ toast: t, onDismiss }: { toast: ToastData; onDismiss: (id: string) => void }) {
  const Icon = TOAST_ICON[t.level];
  const [paused, setPaused] = useState(false);
  const ms = t.action ? TOAST_ACTION_MS : TOAST_MS;
  const left = useRef(ms);
  // Errors stay until dismissed. Others close after a few seconds, and the timer waits while the pointer or focus is on the toast.
  useEffect(() => {
    if (t.level === 'error' || paused) return;
    const started = Date.now();
    const timer = setTimeout(() => onDismiss(t.id), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(800, left.current - (Date.now() - started));
    };
  }, [t.id, t.level, paused, onDismiss]);
  return (
    <motion.div
      layout
      className={cx('toast', `toast--${t.level}`)}
      role={t.level === 'error' ? 'alert' : undefined}
      style={{ ['--edge' as string]: TOAST_EDGE[t.level] } as CSSProperties}
      initial={{ opacity: 0, y: 14, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, x: 30 }}
      transition={SPRING}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      {t.level === 'success' ? (
        <span className="toast__tick" aria-hidden>
          <DrawnTick size={12} delay={0.12} />
        </span>
      ) : (
        <Icon aria-hidden style={{ color: TOAST_COLOR[t.level] }} />
      )}
      <span className="toast__text">{t.text}</span>
      {t.action ? (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            const run = t.action?.run;
            onDismiss(t.id);
            run?.();
          }}
        >
          {t.action.label}
        </button>
      ) : null}
      <IconButton icon={X} label="Dismiss notification" size="sm" onClick={() => onDismiss(t.id)} />
      {/* A thin line drains while the toast waits to close and pauses with the timer; errors keep a full line. */}
      <span
        className={cx('toast__bar', t.level === 'error' && 'toast__bar--static')}
        style={t.level === 'error' ? undefined : { animationDuration: `${ms}ms`, animationPlayState: paused ? 'paused' : 'running' }}
        aria-hidden
      />
    </motion.div>
  );
}

export function Toaster({ toasts, onDismiss, className }: { toasts: ToastData[]; onDismiss: (id: string) => void; className?: string }) {
  const anchor = useFxAnchor<HTMLDivElement>('toaster');
  return (
    <div ref={anchor} className={cx('toaster', className)} aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} onDismiss={onDismiss} />
        ))}
      </AnimatePresence>
    </div>
  );
}
