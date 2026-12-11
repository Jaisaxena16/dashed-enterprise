// Rail: the views as quiet icons on white. The active view sits on a black pill that glides between
// them; Home carries the count of items that need you. Tooltips sit to the right of the rail with a gap,
// appear after a short pause, and hide on click and whenever the page changes, so they never sit over
// the content you just opened.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { Activity, Bot, House, Inbox, Settings, SquareKanban, SquareTerminal, type LucideIcon } from 'lucide-react';
import { VIEWS, VIEW_ICON_NAMES } from '../../../shared/views.ts';
import { NumberTicker, SPRING, cx } from '../ui/kit.tsx';
import { Pop } from '../ui/insightKit.tsx';
import { useDashed, type View } from '../store.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { VIEW_LABEL, useCounts } from '../hooks.ts';

/** The icon components behind the icon names in shared/views.ts. */
const ICON_SET: Record<string, LucideIcon> = { Activity, Bot, House, Inbox, Settings, SquareKanban, SquareTerminal };

export const VIEW_ICONS: Record<View, LucideIcon> = Object.fromEntries(
  Object.entries(VIEW_ICON_NAMES).map(([id, name]) => [id, ICON_SET[name] ?? House]),
) as Record<View, LucideIcon>;

/** The main pages in rail order, each with its go-to hint. Settings sits apart, at the foot of the rail. */
const MAIN: { view: View; keys: string }[] = VIEWS.filter((v) => v.goKey).map((v) => ({ view: v.id, keys: `G then ${v.goKey!.toUpperCase()}` }));

/** The rail's own tooltip: one at a time, fixed to the right of the rail. */
interface Tip {
  view: View;
  label: string;
  keys?: string;
  top: number;
  left: number;
}

/** "item needs" becomes "items need". */
const pluralNoun = (n: string): string => n.replace(/^(w+) needs$/, '$1s need');

const TIP_DELAY_MS = 380;
const TIP_GAP_PX = 14;

function RailItem({
  view,
  keys,
  active,
  badge,
  badgeNoun = 'item needs',
  onSelect,
  onTip,
}: {
  view: View;
  keys?: string;
  active: boolean;
  badge: number;
  /** Singular phrase for the screen reader: "1 item needs you", "1 request needs you". */
  badgeNoun?: string;
  onSelect: (v: View) => void;
  onTip: (tip: Tip | null, delay: boolean) => void;
}) {
  const Icon = VIEW_ICONS[view];
  const label = VIEW_LABEL[view];
  const anchor = useFxAnchor<HTMLButtonElement>(`rail:${view}`);
  const show = (el: HTMLElement, delay: boolean) => {
    const r = el.getBoundingClientRect();
    const rail = el.closest('.rail')?.getBoundingClientRect();
    onTip({ view, label, keys, top: r.top + r.height / 2, left: (rail?.right ?? r.right) + TIP_GAP_PX }, delay);
  };
  return (
    <li>
      <button
        ref={anchor}
        type="button"
        className={cx('rail__btn', active && 'is-active')}
        aria-label={`${badge ? `${label}, ${badge} ${badge === 1 ? badgeNoun : pluralNoun(badgeNoun)} you` : label}${keys ? `. Shortcut: ${keys}` : ''}`}
        aria-current={active ? 'page' : undefined}
        onClick={() => {
          onTip(null, false);
          onSelect(view);
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') show(e.currentTarget, true);
        }}
        onPointerLeave={() => onTip(null, false)}
        onPointerDown={() => onTip(null, false)}
        onFocus={(e) => {
          // Keyboard focus only: a click also focuses the button, and that must not bring the tip back.
          if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, false);
        }}
        onBlur={() => onTip(null, false)}
      >
        {active ? <motion.span layoutId="rail-pill" className="rail__pill" transition={SPRING} /> : null}
        <Icon className={cx('rail__icon', `rail__icon--${view}`)} aria-hidden />
        <AnimatePresence>
          {badge > 0 ? (
            <motion.span
              key="badge"
              className="rail__badge num"
              initial={{ scale: 0.5, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.5, opacity: 0, transition: { duration: 0.14 } }}
              transition={SPRING}
              aria-hidden
            >
              <Pop k={badge}>
                <NumberTicker value={Math.min(badge, 100)} format={(n) => (n > 99 ? '99+' : String(Math.round(n)))} />
              </Pop>
            </motion.span>
          ) : null}
        </AnimatePresence>
      </button>
    </li>
  );
}

export default function Rail() {
  const view = useDashed((s) => s.view);
  const setView = useDashed((s) => s.setView);
  // One selector for every count, so the badges, the spec row and the filter pills agree in the same render.
  const { needs: pending, requestsAttention: requestsWaiting } = useCounts();
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const onTip = (next: Tip | null, delay: boolean) => {
    clearTimeout(timer.current);
    if (!next || !delay) {
      setTip(next);
      return;
    }
    setTip(null);
    timer.current = setTimeout(() => setTip(next), TIP_DELAY_MS);
  };

  // A route change (a click here, a hotkey, a link elsewhere) always hides the tip.
  useEffect(() => {
    clearTimeout(timer.current);
    setTip(null);
  }, [view]);
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <nav className="rail" aria-label="Views">
      <LayoutGroup id="rail">
        <ul className="rail__list">
          {MAIN.map((it) => (
            <RailItem key={it.view} view={it.view} keys={it.keys} active={view === it.view} badge={it.view === 'home' ? pending : it.view === 'requests' ? requestsWaiting : 0}
              badgeNoun={it.view === 'requests' ? 'request needs' : 'item needs'}
              onSelect={setView}
              onTip={onTip}
            />
          ))}
        </ul>
        <ul className="rail__list rail__foot">
          <RailItem view="settings" active={view === 'settings'} badge={0} onSelect={setView} onTip={onTip} />
        </ul>
      </LayoutGroup>
      {tip
        ? createPortal(
            <div className="rail-tip" role="tooltip" style={{ top: tip.top, left: tip.left }}>
              <span className="rail-tip__label">{tip.label}</span>
              {tip.keys ? <span className="rail-tip__keys">{tip.keys}</span> : null}
            </div>,
            document.body,
          )
        : null}
    </nav>
  );
}
