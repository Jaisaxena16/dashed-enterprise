// Needs you on Home: a dense, actionable list. Next up, the single most urgent item
// (home/ops.ts nextUp), sits on top with its own buttons; the rest follow oldest first, one line each with how long they
// have waited. A row opens in place to show the full item and the same buttons the old panel had (NeedActions). Keys,
// on a focused item: A allow, D deny (tool and decision items only, as before), S snooze for an hour, Shift+S snooze until
// 8:30 tomorrow, Enter open or close, the arrows move. N jumps here from anywhere (hooks.ts). Snoozed items wait in a
// quiet line at the foot, each with Bring back.
import { useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlarmClock, BellRing, ChevronDown, Clock3 } from 'lucide-react';
import type { NeedItem } from '../../../shared/types.ts';
import { AgentMark, Button, DrawnTick, Kbd, NumberTicker, cx } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { RISK_LABEL, clockTime, isTypingTarget, snoozeNeed, useAgentMap, useNow } from '../hooks.ts';
import { GLIDE } from '../fx/motion.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { KIND_LABEL, NeedActions, NeedBody, faceFor, keyable, sendDecision } from '../panels/NeedsYou.tsx';
import { activeNeeds, nextUp, snoozedNeeds, waited } from './ops.ts';
import { PairingNeeds, usePairingCount } from '../panels/AddDevice.tsx';

const fmtInt = (n: number) => String(Math.round(n));
const DECIDED_WORD: Partial<Record<NeedItem['status'], string>> = { allowed: 'Allowed', denied: 'Denied', dismissed: 'Dismissed', expired: 'Expired' };

/** The keys every item answers to. Returns true when the key was used. */
function itemKeys(e: ReactKeyboardEvent<HTMLElement>, need: NeedItem, toggle: () => void): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return false;
  // Only when the item itself has focus, never from a button or a field inside it.
  if (e.target !== e.currentTarget) return false;
  const k = e.key.toLowerCase();
  if (k === 'enter' || k === ' ') {
    toggle();
    return true;
  }
  if ((k === 'a' || k === 'd') && keyable(need)) {
    void sendDecision(need, k === 'a' ? 'allow' : 'deny');
    return true;
  }
  if (k === 's') {
    void snoozeNeed(need, e.shiftKey ? 'tomorrow' : '1h');
    return true;
  }
  return false;
}

function SnoozeButtons({ need }: { need: NeedItem }) {
  return (
    <span className="nd-snooze" role="group" aria-label="Snooze">
      <button type="button" className="nd-chip" onClick={() => void snoozeNeed(need, '1h')} title="Snooze for an hour (S)">
        <AlarmClock aria-hidden />1 h
      </button>
      <button type="button" className="nd-chip" onClick={() => void snoozeNeed(need, 'tomorrow')} title="Snooze until 8:30 tomorrow (Shift+S)">
        Tomorrow 8:30
      </button>
    </span>
  );
}

function NextUp({ need, now }: { need: NeedItem; now: number }) {
  const agents = useAgentMap();
  const runs = useDashed((s) => s.runs);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const anchor = useFxAnchor<HTMLDivElement>(`need:${need.id}`);
  const face = faceFor(need, agents);
  return (
    <motion.div
      ref={anchor}
      key={need.id}
      className={cx('nd-next', need.risk === 'high' && 'is-high')}
      tabIndex={0}
      data-next-up
      data-need-row={need.id}
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (itemKeys(e, need, () => setOpen((v) => !v))) e.preventDefault();
      }}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={GLIDE}
    >
      <div className="nd-next__kicker">
        <span className="nd-next__label">Next up</span>
        <span className="nd-next__wait">
          <Clock3 aria-hidden />
          waiting <span className="mono">{waited(need.createdAt, now)}</span>
        </span>
      </div>
      <div className="nd-next__who">
        <AgentMark agent={face} size={28} state="needs_you" />
        <div className="nd-next__id">
          <span className="nd-next__title" id={titleId}>
            {need.title}
          </span>
          <span className="nd-next__sub">
            {face.name} <span aria-hidden>·</span> {KIND_LABEL[need.kind] ?? 'Item'}
            {need.kind !== 'reply' ? (
              <>
                {' '}
                <span aria-hidden>·</span> <span className={cx('nd-risk', `is-${need.risk}`)}>{RISK_LABEL[need.risk]}</span>
              </>
            ) : null}
          </span>
        </div>
      </div>
      {need.action ? <code className="nd-next__action">{need.action}</code> : need.reason && need.kind !== 'reply' ? <p className="nd-next__reason">{need.reason}</p> : null}
      <div className="nd-next__actions">
        <NeedActions need={need} />
      </div>
      <div className="nd-next__foot">
        <SnoozeButtons need={need} />
        <button type="button" className="nd-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide details' : 'Details'}
          <ChevronDown aria-hidden className={cx(open && 'is-open')} />
        </button>
      </div>
      {keyable(need) ? (
        <p className="nd-keys" aria-hidden>
          <Kbd>A</Kbd> allow <Kbd>D</Kbd> deny <Kbd>S</Kbd> snooze
        </p>
      ) : (
        <p className="nd-keys" aria-hidden>
          <Kbd>S</Kbd> snooze <Kbd>Enter</Kbd> details
        </p>
      )}
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div key="body" className="nd-body" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2 }}>
            {need.reason && need.action ? <p className="nd-next__reason">{need.reason}</p> : null}
            <NeedBody need={need} run={need.runId ? runs.find((r) => r.id === need.runId) : undefined} agents={agents} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}

function Row({ need, now, onMove }: { need: NeedItem; now: number; onMove: (e: ReactKeyboardEvent<HTMLLIElement>) => void }) {
  const agents = useAgentMap();
  const runs = useDashed((s) => s.runs);
  const [open, setOpen] = useState(false);
  const anchor = useFxAnchor<HTMLLIElement>(`need:${need.id}`);
  const face = faceFor(need, agents);
  return (
    <motion.li
      ref={anchor}
      layout="position"
      className={cx('nd-row', open && 'is-open', need.risk === 'high' && 'is-high')}
      tabIndex={0}
      data-need-row={need.id}
      aria-label={`${need.title}. ${face.name}. Waiting ${waited(need.createdAt, now)}.`}
      aria-expanded={open}
      onKeyDown={(e) => {
        if (itemKeys(e, need, () => setOpen((v) => !v))) e.preventDefault();
        else onMove(e);
      }}
      initial={{ opacity: 0, x: -8 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 16, transition: { duration: 0.18 } }}
      transition={GLIDE}
    >
      <button type="button" className="nd-row__btn" tabIndex={-1} onClick={() => setOpen((v) => !v)} aria-hidden>
        <AgentMark agent={face} size={24} state="needs_you" />
        <span className="nd-row__text">
          <span className="nd-row__title">{need.title}</span>
          <span className="nd-row__sub">
            {face.name} <span aria-hidden>·</span> {KIND_LABEL[need.kind] ?? 'Item'}
          </span>
        </span>
        <span className="nd-row__wait mono">{waited(need.createdAt, now)}</span>
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div key="body" className="nd-body" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2 }}>
            {need.action ? <code className="nd-next__action">{need.action}</code> : null}
            {need.reason && need.kind !== 'reply' ? <p className="nd-next__reason">{need.reason}</p> : null}
            <NeedBody need={need} run={need.runId ? runs.find((r) => r.id === need.runId) : undefined} agents={agents} />
            <div className="nd-next__actions">
              <NeedActions need={need} />
            </div>
            <SnoozeButtons need={need} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.li>
  );
}

export default function NeedsPanel() {
  const needs = useDashed((s) => s.needs);
  const now = useNow(30_000);
  const list = useMemo(() => activeNeeds(needs, now), [needs, now]);
  const next = useMemo(() => nextUp(needs, now), [needs, now]);
  const rest = useMemo(() => list.filter((n) => n.id !== next?.id), [list, next]);
  const snoozed = useMemo(() => snoozedNeeds(needs, now), [needs, now]);
  const lastDecided = useMemo(
    () => needs.filter((n) => n.status !== 'pending' && n.decidedAt).sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? ''))[0],
    [needs],
  );
  const decided = useMemo(
    () => needs.filter((n) => n.status !== 'pending' && n.decidedAt).sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? '')).slice(0, 6),
    [needs],
  );
  const [showSnoozed, setShowSnoozed] = useState(false);
  const pairingWaiting = usePairingCount() > 0;
  const listRef = useRef<HTMLOListElement>(null);
  const panelAnchor = useFxAnchor<HTMLElement>('needs:panel');

  const onMove = (e: ReactKeyboardEvent<HTMLLIElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>(':scope > li') ?? []);
    const i = rows.indexOf(e.currentTarget);
    const target = e.key === 'ArrowDown' ? rows[i + 1] : i === 0 ? document.querySelector<HTMLElement>('[data-next-up]') : rows[i - 1];
    if (target) {
      e.preventDefault();
      target.focus();
    }
  };

  return (
    <section className={cx('ops-card ops-needs', list.length === 0 && 'is-clear')} ref={panelAnchor} aria-labelledby="ops-needs-title" tabIndex={0}>
      <header className="ops-card__head">
        <h2 className="ops-title" id="ops-needs-title">
          <BellRing aria-hidden className={cx('ops-needs__bell', list.length > 0 && 'is-live')} />
          Needs you
          {list.length ? <NumberTicker value={list.length} format={fmtInt} className="ops-needs__count" /> : null}
        </h2>
        <span className="ops-card__meta">
          {list.length > 1 ? (
            <>
              oldest <span className="mono">{waited(list[0].createdAt, now)}</span>
            </>
          ) : list.length === 0 && lastDecided?.decidedAt ? (
            <>last decision {clockTime(lastDecided.decidedAt)}</>
          ) : null}
        </span>
      </header>
      {/* A device waiting to sign in ("Add a device"): its row, with Review to type its code. */}
      <PairingNeeds />
      {next ? (
        <div
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && (e.target as HTMLElement).hasAttribute('data-next-up')) {
              const first = listRef.current?.querySelector<HTMLElement>(':scope > li');
              if (first) {
                e.preventDefault();
                first.focus();
              }
            }
          }}
        >
          <NextUp key={next.id} need={next} now={now} />
        </div>
      ) : pairingWaiting ? null : (
        <div className="nd-clear" role="status">
          <span className="nd-clear__icon" aria-hidden>
            <DrawnTick size={14} still />
          </span>
          <span>Nothing needs you. New approvals and questions land here first.</span>
        </div>
      )}
      {!next && decided.length ? (
        <>
          <p className="nd-then">Last decisions</p>
          <ul className="nd-list nd-decided">
            {decided.map((n) => (
              <li key={n.id} className="nd-decided__row">
                <span className={cx('nd-decided__word', n.status === 'allowed' ? 'is-ok' : 'is-off')}>{DECIDED_WORD[n.status] ?? 'Decided'}</span>
                <span className="nd-decided__title">{n.title}</span>
                <span className="nd-decided__when mono">{n.decidedAt ? clockTime(n.decidedAt) : ''}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {rest.length ? (
        <>
          <p className="nd-then">Then, oldest first</p>
          <motion.ol ref={listRef} className="nd-list" aria-label="Other items that need you, oldest first">
            <AnimatePresence initial={false}>
              {rest.map((n) => (
                <Row key={n.id} need={n} now={now} onMove={onMove} />
              ))}
            </AnimatePresence>
          </motion.ol>
        </>
      ) : null}
      {snoozed.length ? (
        <div className="nd-snoozed">
          <button type="button" className="nd-more" aria-expanded={showSnoozed} onClick={() => setShowSnoozed((v) => !v)}>
            <AlarmClock aria-hidden />
            {snoozed.length} snoozed
            <ChevronDown aria-hidden className={cx(showSnoozed && 'is-open')} />
          </button>
          <AnimatePresence initial={false}>
            {showSnoozed ? (
              <motion.ul key="list" className="nd-snoozed__list" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2 }}>
                {snoozed.map((n) => (
                  <li key={n.id}>
                    <span className="nd-snoozed__title">{n.title}</span>
                    <span className="nd-snoozed__when mono">back {clockTime(n.snoozedUntil)}</span>
                    <Button size="sm" variant="ghost" onClick={() => void snoozeNeed(n, null)}>
                      Bring back
                    </Button>
                  </li>
                ))}
              </motion.ul>
            ) : null}
          </AnimatePresence>
        </div>
      ) : null}
    </section>
  );
}
