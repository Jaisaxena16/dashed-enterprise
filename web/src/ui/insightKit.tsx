// Small data pieces that make the numbers read as trends:
// a sparkline, a segmented ring, a delta pill, the floating bulk bar and the one-line shortcut hint.
// All geometry comes from ui/insight.ts (pure, tested). Motion is transform, opacity and SVG stroke only, and it
// stands still for reduced motion (the system setting or Settings > Motion).
import './insight.css';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, animate, motion } from 'motion/react';
import { ArrowDownRight, ArrowUpRight, Minus, X } from 'lucide-react';
import { GLIDE } from '../fx/motion.ts';
import { useMotionReduced } from '../fx/prefs.ts';
import { useDashed } from '../store.ts';
import { cx } from './kit.tsx';
import { FOOTER_KEYS } from '../home/keymap.ts';
import { nearestIndex, ringArcs, selectedLabel, sparkGeometry, type Delta } from './insight.ts';

// ---------------------------------------------------------------- delta pill

/** "+3" with a small arrow. Grey on purpose: more runs or more cost is not good or bad by itself. */
export function DeltaPill({ delta, className }: { delta: Delta; className?: string }) {
  const Icon = delta.dir === 'up' ? ArrowUpRight : delta.dir === 'down' ? ArrowDownRight : Minus;
  return (
    <span className={cx('delta', `delta--${delta.dir}`, className)}>
      <Icon aria-hidden />
      <span className="num">{delta.text}</span>
    </span>
  );
}

// ---------------------------------------------------------------- sparkline

const SPARK_FALLBACK_W = 120;

/**
 * A small line over a series (one value per day). The stroke draws in once when it appears, then follows the data
 * with a 300 ms ease. A dark pill follows the pointer with the day and its value. `values` may hold null for a day
 * with no complete history, which breaks the line instead of drawing a zero. The picture is laid out at its real
 * width (measured), so the line keeps its weight and the dash that draws it in stays true.
 */
export function Spark({
  values,
  labels,
  format = (v) => String(Math.round(v)),
  height = 36,
  label,
  className,
}: {
  values: readonly (number | null)[];
  /** One caption per value, shown in the tooltip ("Wed 18 Nov"). */
  labels: readonly string[];
  format?: (v: number) => string;
  height?: number;
  /** What the picture says, for screen readers. */
  label: string;
  className?: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [w, setW] = useState(SPARK_FALLBACK_W);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setW((cur) => {
      const next = Math.max(48, Math.round(el.getBoundingClientRect().width));
      return next === cur ? cur : next;
    });
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  const geo = useMemo(() => sparkGeometry(values, w, height, 3), [values, w, height]);
  const [hover, setHover] = useState<number | null>(null);
  const last = geo.points[geo.points.length - 1];
  const over = hover !== null ? geo.points.find((p) => p.i === hover) : undefined;
  const move = (e: PointerEvent<HTMLSpanElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(nearestIndex((e.clientX - r.left) / Math.max(1, r.width), values.length));
  };
  const hoverValue = hover !== null ? values[hover] : null;
  return (
    <span ref={box} className={cx('spark', className)} style={{ height }} onPointerMove={move} onPointerLeave={() => setHover(null)} role="img" aria-label={label}>
      <svg width={w} height={height} viewBox={`0 0 ${w} ${height}`} aria-hidden focusable="false">
        {geo.area ? <path className="spark__area" d={geo.area} /> : null}
        {geo.line ? <path className="spark__line" d={geo.line} pathLength={1} /> : null}
      </svg>
      {last ? <span className="spark__dot" style={{ left: last.x, top: last.y }} aria-hidden /> : null}
      {over ? <span className="spark__dot spark__dot--hover" style={{ left: over.x, top: over.y }} aria-hidden /> : null}
      <AnimatePresence>
        {over && hoverValue !== null && hover !== null ? (
          <motion.span
            key="tip"
            className="spark__tip"
            style={{ left: over.x }}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            aria-hidden
          >
            {labels[hover] ?? ''}: <span className="num">{format(hoverValue)}</span>
          </motion.span>
        ) : null}
      </AnimatePresence>
    </span>
  );
}

/** What a trend shows while there is not enough to draw: one calm sentence, never a flat made-up line. */
export function TrendEmpty({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx('trend-empty', className)}>{children}</p>;
}

// ---------------------------------------------------------------- ring

/**
 * A ring of equal arcs, one per item, each filling from 0 to 1 (a single arc is a plain progress ring). Arcs sweep
 * in once when the ring appears and again whenever a fill changes. `children` sit in the middle.
 */
export function Ring({
  fills,
  size = 44,
  stroke = 4,
  color = 'var(--ink)',
  label,
  children,
  className,
}: {
  fills: readonly number[];
  size?: number;
  stroke?: number;
  color?: string;
  label: string;
  children?: ReactNode;
  className?: string;
}) {
  const reduced = useMotionReduced();
  const [on, setOn] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const r = (size - stroke) / 2;
  const multi = fills.length > 1;
  const arcs = ringArcs(Math.max(1, fills.length), multi ? 0.06 : 0);
  const cx0 = size / 2;
  const list = fills.length ? fills : [0];
  const circle = (a: { from: number; to: number }, fill: number | null, key: string) => {
    const span = a.to - a.from;
    const shown = fill === null ? span : span * Math.max(0, Math.min(1, fill)) * (on || reduced ? 1 : 0);
    return (
      <circle
        key={key}
        className={fill === null ? 'ring__track' : 'ring__fill'}
        cx={cx0}
        cy={cx0}
        r={r}
        pathLength={1}
        strokeWidth={stroke}
        strokeLinecap={multi ? 'butt' : 'round'}
        strokeDasharray={`${Math.max(0, shown)} 1`}
        strokeDashoffset={-a.from}
        transform={`rotate(-90 ${cx0} ${cx0})`}
        style={fill === null ? undefined : { stroke: color }}
      />
    );
  };
  return (
    <span className={cx('ring', className)} style={{ width: size, height: size } as CSSProperties} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden focusable="false">
        {arcs.map((a, i) => circle(a, null, `t${i}`))}
        {arcs.map((a, i) => (list[i] > 0 ? circle(a, list[i], `f${i}`) : null))}
      </svg>
      {children ? <span className="ring__mid">{children}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------- bulk bar

/**
 * The floating bar that rises when rows are selected: "2 selected", the actions (one of them the black pill), and a
 * clear button. Portalled to the page and animated with transform and opacity.
 */
export function BulkBar({ count, onClear, children, label }: { count: number; onClear: () => void; children: ReactNode; label: string }) {
  const id = useId();
  const reduced = useMotionReduced();
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>
      {count > 0 ? (
        <motion.div
          key="bulk"
          className="bulk"
          role="region"
          aria-labelledby={id}
          aria-label={label}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 28 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: 20, transition: { duration: 0.14 } }}
          transition={GLIDE}
        >
          <span className="bulk__count num" id={id} aria-live="polite">
            {selectedLabel(count)}
          </span>
          <div className="bulk__actions">{children}</div>
          <button type="button" className="bulk__clear" aria-label="Clear the selection" title="Clear the selection" onClick={onClear}>
            <X aria-hidden />
          </button>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

// ---------------------------------------------------------------- shortcut hint

/** The keycap line at the foot of every page (home/keymap.ts FOOTER_KEYS): move, select, views, next up, shortcuts. */
export function KeyHint() {
  return (
    <p className="key-hint" aria-label="Press J and K to move, Enter to select, 1 to 7 for the views, N for Next up and ? for every shortcut.">
      {FOOTER_KEYS.map((k) => (
        <span key={k.what} className="key-hint__item" aria-hidden>
          {k.keys.map((key, i) => (
            <span key={key} className="key-hint__keys">
              {i > 0 ? <span className="key-hint__sep">{k.what === 'views' ? 'to' : ''}</span> : null}
              <kbd className="kbd">{key}</kbd>
            </span>
          ))}
          <span className="key-hint__what">{k.what}</span>
        </span>
      ))}
    </p>
  );
}

// ---------------------------------------------------------------- a count that pops with the others

/**
 * Wraps a count so it gives one small pop when its value changes live. The spec row, the rail badge and the filter
 * pills all read one selector (hooks.ts useCounts), so they change and pop in the same render. A change that comes
 * with a new snapshot (a reconnect, the first load) never pops.
 */
export function Pop({ k, children, className }: { k: number | string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef(k);
  const reduced = useMotionReduced();
  const snapshotSeq = useDashed((s) => s.snapshotSeq);
  const seenSeq = useRef(snapshotSeq);
  useEffect(() => {
    if (prev.current === k) return;
    prev.current = k;
    if (seenSeq.current !== snapshotSeq) {
      seenSeq.current = snapshotSeq;
      return;
    }
    const el = ref.current;
    if (!el || reduced) return;
    const c = animate(el, { scale: [1, 1.2, 1] }, { duration: 0.3, ease: [0.22, 1, 0.36, 1] });
    return () => c.stop();
  }, [k, snapshotSeq, reduced]);
  return (
    <span ref={ref} className={cx('pop', className)}>
      {children}
    </span>
  );
}

// ---------------------------------------------------------------- a strip of days

/**
 * One capsule per day, tall in proportion to its value (zero is a small dot). The capsules rise in once, left to
 * right, and each carries its day and value as text for hover and for screen readers.
 */
export function DayStrip({
  values,
  labels,
  noun,
  label,
  height = 44,
}: {
  values: readonly number[];
  labels: readonly string[];
  /** "request" gives "3 requests". */
  noun: string;
  label: string;
  height?: number;
}) {
  const max = Math.max(1, ...values);
  const first = labels[0];
  const last = labels[labels.length - 1];
  return (
    <div className="strip-wrap" style={{ ['--strip-n' as string]: values.length } as CSSProperties}>
      <ul className="strip" role="img" aria-label={label} style={{ height }}>
        {values.map((v, i) => (
          <li key={i} className={cx('strip__day', v === 0 && 'is-zero')} title={`${labels[i] ?? ''}: ${v} ${v === 1 ? noun : `${noun}s`}`}>
            <span className="strip__bar" style={{ height: v === 0 ? 4 : Math.max(10, (v / max) * height), animationDelay: `${Math.min(i, 14) * 24}ms` }} />
          </li>
        ))}
      </ul>
      {first && last && first !== last ? (
        <span className="strip__axis" aria-hidden>
          <span>{first}</span>
          <span>{last}</span>
        </span>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- selecting rows

/** The round checkbox on a row. It shows on hover and focus, and stays once anything is selected. */
export function SelectBox({ checked, onChange, label, className }: { checked: boolean; onChange: (v: boolean) => void; label: string; className?: string }) {
  return (
    <input
      type="checkbox"
      className={cx('sel-check', className)}
      checked={checked}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}
