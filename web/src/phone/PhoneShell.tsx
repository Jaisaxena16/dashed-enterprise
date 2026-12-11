// The touch shell for phones and portrait tablets: a compact top bar (the
// Dashed mark and the page name, the Live dot, Ask or start as an icon and the Needs you bell with its count) and a
// bottom tab bar (Home, Tasks, Runs, Requests, More) that sits over the home indicator. More opens a sheet with the
// other pages, New agent, New chain, Autopilot and the system state written out in full (the desktop top bar keeps
// those in tooltips, which a finger cannot hover). Keyboard shortcuts are not offered: a phone has no keyboard.
// Nothing here renders on a desktop or ultrawide screen; App.tsx swaps it in only under COMPACT_QUERY.
import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BellRing, ChevronRight, Ellipsis, Link2, MonitorSmartphone, Search, UserPlus, X } from 'lucide-react';
import { NumberTicker, Toggle, cx, useEscape, useFocusTrap } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { VIEW_LABEL, openChainBuilder, saveSettings, useActiveNeeds } from '../hooks.ts';
import { VIEW_ICONS } from '../panels/Rail.tsx';
import { stateLinks } from '../panels/TopBar.tsx';
import { AUTOPILOT_PAUSED, hasDoneRole } from '../../../shared/tasks.ts';
import { usePairingCount } from '../panels/AddDevice.tsx';
import { MORE_ITEMS, MORE_VIEWS, PHONE_TABS, phoneTabFor, tabTarget, type MoreItem, type PhoneTab } from './nav.ts';

function useLive(): 'connected' | 'connecting' | 'reconnecting' {
  const connected = useDashed((s) => s.connected);
  const ever = useRef(false);
  if (connected) ever.current = true;
  return connected ? 'connected' : ever.current ? 'reconnecting' : 'connecting';
}

/** Goes to Next up on Home (the bell, and a row that needs you in Who is working). */
export function goToNextUp(): void {
  const st = useDashed.getState();
  if (st.view !== 'home') st.setView('home');
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('[data-next-up]') ?? document.querySelector<HTMLElement>('.hm-side');
      el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el?.focus({ preventScroll: true });
    }),
  );
}

// ---------------------------------------------------------------- the on-screen keyboard

const TEXT_FIELD = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"]), textarea, select, [contenteditable="true"]';

/**
 * Keeps a focused field in sight above the iPhone keyboard. While the keyboard covers part of the screen the html
 * element carries `is-kb` (the tab bar steps aside) and `--kb` (how much is covered), and the field is scrolled to the
 * middle of what is left, again whenever the visible area changes size.
 */
export function useKeyboardAware(): void {
  useEffect(() => {
    const root = document.documentElement;
    const vv = window.visualViewport;
    const field = (): HTMLElement | null => {
      const el = document.activeElement;
      return el instanceof HTMLElement && el.matches(TEXT_FIELD) ? el : null;
    };
    const reveal = () => field()?.scrollIntoView({ block: 'center', inline: 'nearest' });
    let t: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(t);
      t = setTimeout(reveal, 280);
    };
    // iOS keeps the page height and shrinks the visible area; Android shrinks the page itself. Both are caught: the
    // tallest height seen so far is the screen without a keyboard.
    let tallest = window.innerHeight;
    const onResize = () => {
      tallest = Math.max(tallest, window.innerHeight);
      const covered = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      root.classList.toggle('is-kb', covered > 120 || (!!field() && window.innerHeight < tallest - 120));
      root.style.setProperty('--kb', `${Math.round(covered)}px`);
      if (field()) later();
    };
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches(TEXT_FIELD)) later();
    };
    const onBlur = () => setTimeout(onResize, 60);
    vv?.addEventListener('resize', onResize);
    window.addEventListener('resize', onResize);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    return () => {
      clearTimeout(t);
      vv?.removeEventListener('resize', onResize);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      root.classList.remove('is-kb');
      root.style.removeProperty('--kb');
    };
  }, []);
}

// ---------------------------------------------------------------- the compact top bar

export function PhoneTop() {
  useKeyboardAware();
  const view = useDashed((s) => s.view);
  const setView = useDashed((s) => s.setView);
  const setCommandOpen = useDashed((s) => s.setCommandOpen);
  // Devices waiting to sign in ("Add a device") count with Needs you.
  const needs = useActiveNeeds().length + usePairingCount();
  const live = useLive();
  const word = live === 'connected' ? 'Live' : live === 'connecting' ? 'Connecting' : 'Reconnecting';
  return (
    <header className="ptb" data-phone-top>
      <button type="button" className="ptb-brand" onClick={() => setView('home')} aria-label="Dashed, go to Home">
        <svg className="ptb-brand__mark" width="30" height="30" viewBox="0 0 64 64" aria-hidden focusable="false">
          <rect x="4" y="4" width="56" height="56" rx="15" style={{ fill: 'var(--ink)' }} />
          <path d="M18 20h14a12 12 0 0 1 0 24H18z" fill="none" style={{ stroke: '#ffffff' }} strokeWidth="6" strokeLinejoin="round" />
          <circle cx="44" cy="20" r="4.5" style={{ fill: 'var(--accent)' }} />
        </svg>
      </button>
      <span className="ptb-title">{view === 'home' ? 'Dashed' : VIEW_LABEL[view]}</span>
      {/* A small dot only; the word is for screen readers (and shows in orange when the stream drops). */}
      <span className={cx('ptb-live', `is-${live}`)} role="status" aria-label={word}>
        <span className="ptb-live__dot" aria-hidden />
        {live === 'connected' ? null : (
          <span className="ptb-live__word" aria-hidden>
            {word}
          </span>
        )}
      </span>
      <span className="ptb-gap" />
      <button type="button" className="ptb-icon" onClick={() => setCommandOpen(true)} aria-label="Ask or start" aria-haspopup="dialog">
        <Search aria-hidden />
      </button>
      <button
        type="button"
        className={cx('ptb-icon ptb-bell', needs > 0 && 'is-live')}
        onClick={goToNextUp}
        aria-label={needs ? `${needs} ${needs === 1 ? 'item needs' : 'items need'} you. Go to Next up.` : 'Nothing needs you. Go to Needs you.'}
      >
        <BellRing aria-hidden />
        {needs > 0 ? <NumberTicker value={needs} format={(n) => String(Math.round(n))} className="ptb-bell__count" /> : null}
      </button>
    </header>
  );
}

// ---------------------------------------------------------------- the bottom tab bar

const TAB_ICON: Record<PhoneTab, typeof Ellipsis> = {
  home: VIEW_ICONS.home,
  tasks: VIEW_ICONS.tasks,
  runs: VIEW_ICONS.runs,
  requests: VIEW_ICONS.requests,
  more: Ellipsis,
};

export function PhoneTabs() {
  const view = useDashed((s) => s.view);
  const setView = useDashed((s) => s.setView);
  const needs = useActiveNeeds().length + usePairingCount();
  const [more, setMore] = useState(false);
  const lit = more ? 'more' : phoneTabFor(view);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const pick = (tab: PhoneTab) => {
    const target = tabTarget(tab);
    if (!target) {
      setMore((v) => !v);
      return;
    }
    setMore(false);
    if (view === target) {
      // A second tap on the page you are on goes back to its top, as phone apps do.
      document.querySelector<HTMLElement>('.shell__main > .view:not([aria-hidden])')?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setView(target);
  };
  return (
    <>
      <nav className="ptabs" aria-label="Pages" data-phone-tabs>
        {PHONE_TABS.map((t) => {
          const Icon = TAB_ICON[t.id];
          const on = lit === t.id;
          const isMore = t.id === 'more';
          const moreOn = isMore && MORE_VIEWS.includes(view);
          return (
            <button
              key={t.id}
              ref={isMore ? moreBtn : undefined}
              type="button"
              className={cx('ptab', on && 'is-on')}
              aria-current={!isMore && on ? 'page' : undefined}
              aria-haspopup={isMore ? 'dialog' : undefined}
              aria-expanded={isMore ? more : undefined}
              data-phone-tab={t.id}
              onClick={() => pick(t.id)}
            >
              <span className="ptab__icon">
                <Icon aria-hidden />
                {t.id === 'home' && needs > 0 && view !== 'home' ? <span className="ptab__dot" aria-hidden /> : null}
              </span>
              <span className="ptab__label">{isMore && moreOn && !more ? VIEW_LABEL[view] : t.label}</span>
            </button>
          );
        })}
      </nav>
      <MoreSheet open={more} onClose={() => setMore(false)} back={moreBtn} />
    </>
  );
}

// ---------------------------------------------------------------- More

const ITEM_ICON = (item: MoreItem) =>
  item.kind === 'view' ? VIEW_ICONS[item.view] : item.action === 'new-agent' ? UserPlus : item.action === 'add-device' ? MonitorSmartphone : Link2;

function MoreSheet({ open, onClose, back }: { open: boolean; onClose: () => void; back: React.RefObject<HTMLButtonElement | null> }) {
  const view = useDashed((s) => s.view);
  const setView = useDashed((s) => s.setView);
  const status = useDashed((s) => s.status);
  const taskCount = useDashed((s) => s.tasks.length);
  const autopilot = useDashed((s) => s.settings?.autopilot ?? false);
  const noDone = useDashed((s) => !hasDoneRole(s.settings?.taskStatuses));
  const paused = autopilot && noDone;
  const live = useLive();
  const [saving, setSaving] = useState(false);
  const trap = useFocusTrap<HTMLDivElement>(open);
  const titleId = useId();
  useEscape(open, onClose);
  // Focus goes back to More when the sheet closes, so a screen reader is not left at the top of the page.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) wasOpen.current = true;
    else if (wasOpen.current) {
      wasOpen.current = false;
      back.current?.focus({ preventScroll: true });
    }
  }, [open, back]);
  // The sheet closes when the page changes underneath it (a link inside it, or the tab bar).
  useEffect(() => {
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const links = stateLinks(status, taskCount, live);
  const run = (item: MoreItem) => {
    onClose();
    if (item.kind === 'view') setView(item.view);
    else if (item.action === 'new-agent') useDashed.getState().openAgentEditor({ mode: 'wizard' });
    else if (item.action === 'add-device') useDashed.getState().setAddDeviceOpen(true);
    else {
      if (view !== 'home') setView('home');
      // The builder lives on Home; give Home a frame to mount before asking for it.
      requestAnimationFrame(() => requestAnimationFrame(() => openChainBuilder()));
    }
  };
  const toggleAutopilot = async (on: boolean) => {
    if (saving) return;
    setSaving(true);
    const next = await saveSettings({ autopilot: on });
    setSaving(false);
    if (next) useDashed.getState().toast('success', on ? (noDone ? `Autopilot is on. ${AUTOPILOT_PAUSED}` : 'Autopilot is on.') : 'Autopilot is off. Nothing starts without you.');
  };

  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.div className="overlay psheet-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            ref={trap}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="psheet"
            data-phone-more
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%', transition: { duration: 0.18 } }}
            transition={{ type: 'spring', stiffness: 380, damping: 38 }}
          >
            <span className="psheet__grip" aria-hidden />
            <header className="psheet__head">
              <h2 className="psheet__title" id={titleId}>
                More
              </h2>
              <button type="button" className="ptb-icon" onClick={onClose} aria-label="Close More">
                <X aria-hidden />
              </button>
            </header>
            <ul className="psheet__list">
              {MORE_ITEMS.map((item) => {
                const Icon = ITEM_ICON(item);
                const on = item.kind === 'view' && item.view === view;
                return (
                  <li key={item.id}>
                    <button type="button" className={cx('psheet__item', on && 'is-on')} onClick={() => run(item)} aria-current={on ? 'page' : undefined} data-more-item={item.id}>
                      <span className="psheet__icon" aria-hidden>
                        <Icon />
                      </span>
                      <span className="psheet__text">
                        <span className="psheet__label">{item.label}</span>
                        <span className="psheet__hint">{item.hint}</span>
                      </span>
                      <ChevronRight className="psheet__chev" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="psheet__auto">
              <span className="psheet__text">
                <span className="psheet__label">
                  Autopilot
                  {paused ? (
                    <span className="autopilot__paused">
                      <span className="autopilot__dot" aria-hidden />
                      Paused
                    </span>
                  ) : null}
                </span>
                <span className="psheet__hint">{paused ? AUTOPILOT_PAUSED : 'Runs the daily briefing on work days and may start read-only agents marked Auto start.'}</span>
              </span>
              <Toggle checked={autopilot} onChange={(v) => void toggleAutopilot(v)} label="Autopilot" />
            </div>
            <section className="psheet__state" aria-label="System state">
              <h3 className="psheet__sub">System state</h3>
              <ul>
                {links.map((l) => (
                  <li key={l.key}>
                    <button type="button" className={cx('psheet__stat', `is-${l.tone}`)} onClick={() => run({ kind: 'view', id: l.key, view: l.view, label: l.word, hint: '' })}>
                      <span className="psheet__lamp" aria-hidden />
                      <span className="psheet__text">
                        <span className="psheet__label">{l.word}</span>
                        <span className="psheet__hint">{l.detail}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </motion.div>
        </>
      ) : null}
    </AnimatePresence>
  );
}
