// "Needs you": every pending approval, diff, proposal, session wait, status batch, decision and question
// from a session, newest first. On Home it is a list that exists only when something needs you; empty, it
// is one line with a small green tick. Rows slide in when they arrive and collapse out once decided. Arrow keys move
// between rows; on a focused approval, A allows once and D denies.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion, useIsPresent, type Variants } from 'motion/react';
import { ArrowRight, BellRing, ChevronDown, FileDiff, FolderOpen } from 'lucide-react';
import { create } from 'zustand';
import { AGENT_COLORS } from '../../../shared/palette.ts';
import type { AgentDef, Decision, NeedItem, NeedKind, Run, SessionApp } from '../../../shared/types.ts';
import { SkelLines } from '../ui/Boot.tsx';
import { AgentAvatar, Badge, Button, DiffView, DrawnTick, Kbd, NumberTicker, SPRING, Thinking, cx, shortPath } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { Markdown } from '../ui/Markdown.tsx';
import { ChiefChecklist, useVisiblePicks } from './ChiefChecklist.tsx';
import { needPicks } from './chiefPicks.ts';
import { classifyFocus, mayFollowKeyboardDecision, mayHandOffLostFocus } from './needsFocus.ts';
import { fx } from '../fx/bus.ts';
import { anchorRect, useFxAnchor } from '../fx/anchors.ts';
import { DROP_EXIT, GLIDE, KNOCK_T, KNOCK_X, SNAP, useFxEvent, useFxPulse } from '../fx/motion.ts';
import {
  RISK_LABEL,
  RISK_TONE,
  ageShort,
  decideNeed,
  diffSummary,
  errorText,
  fmtInt,
  isTypingTarget,
  loadDiff,
  openFolder,
  untilShort,
  useAgentMap,
  useNow,
  usePendingNeeds,
} from '../hooks.ts';

// ---------------------------------------------------------------- one decision at a time per item

const useBusy = create<{ busy: Record<string, Decision> }>(() => ({ busy: {} }));

// How a row leaves: "fold" (allowed: the row folds into a mint tick) or "drop" (denied, dismissed or
// discarded: it tips and falls). Set when the decision is sent, so the row's exit is already chosen by
// the time the server answers. A decision that fails clears it again.
type Leave = 'fold' | 'drop';
const useLeaving = create<{ out: Record<string, Leave> }>(() => ({ out: {} }));
const leaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

function setLeaving(id: string, kind: Leave | null): void {
  useLeaving.setState((s) => {
    if ((s.out[id] ?? null) === kind) return s;
    const out = { ...s.out };
    if (kind) out[id] = kind;
    else delete out[id];
    return { out };
  });
}

/** Forget a row's exit choice a little after the row has gone. */
function forgetLeavingLater(id: string): void {
  clearTimeout(leaveTimers.get(id));
  leaveTimers.set(
    id,
    setTimeout(() => {
      leaveTimers.delete(id);
      setLeaving(id, null);
    }, 5000),
  );
}

const ALLOWING: ReadonlySet<Decision> = new Set<Decision>(['allow', 'allow_run', 'grant', 'apply', 'start']);

/** Send one decision. Every button and shortcut for that item is disabled until it settles. */
export async function sendDecision(need: NeedItem, decision: Decision, note?: string, text?: string): Promise<boolean> {
  if (useBusy.getState().busy[need.id]) return false;
  const allowing = ALLOWING.has(decision);
  // Where the owner acted, recorded BEFORE sending, so the mint orb for an allow leaves from this very row.
  if (allowing) {
    const rect = anchorRect(`need:${need.id}`);
    if (rect) fx.markSource(`need:${need.id}`, rect);
  }
  setLeaving(need.id, allowing ? 'fold' : 'drop');
  useBusy.setState((s) => ({ busy: { ...s.busy, [need.id]: decision } }));
  let ok = false;
  try {
    ok = (await decideNeed(need, decision, note, text)) !== null;
    return ok;
  } finally {
    useBusy.setState((s) => {
      const next = { ...s.busy };
      delete next[need.id];
      return { busy: next };
    });
    if (ok) forgetLeavingLater(need.id);
    else setLeaving(need.id, null);
  }
}

// ---------------------------------------------------------------- labels

export const KIND_LABEL: Record<NeedKind, string> = {
  tool: 'Approval',
  diff: 'Changes to review',
  dispatch: 'Suggestion',
  session: 'Session waiting',
  statuses: 'Status updates',
  decision: 'Decision',
  reply: 'Question',
  review: 'Result to review',
  held: 'Held by a limit',
  memory: 'Remember for a project',
};

const APP_LABEL: Record<SessionApp, string> = {
  desktop: 'Desktop app',
  vscode: 'VS Code',
  terminal: 'Terminal',
  dashed: 'Dashed',
  other: 'Other app',
};

type Face = Pick<AgentDef, 'name' | 'color' | 'icon'>;
const SESSION_FACE: Face = { name: 'Claude Code session', color: AGENT_COLORS[11], icon: 'bot' };
const DASHED_FACE: Face = { name: 'Dashed', color: '#8e8e95', icon: 'sparkles' };

export function faceFor(need: NeedItem, agents: Record<string, AgentDef>): Face {
  const own = need.agentId ? agents[need.agentId] : undefined;
  const proposed = need.proposal ? agents[need.proposal.agentId] : undefined;
  return own ?? proposed ?? (need.kind === 'session' ? SESSION_FACE : DASHED_FACE);
}

/** A and D work on tool approvals and plain decisions, never on diffs, proposals or status batches. */
export const keyable = (n: NeedItem) => n.kind === 'tool' || (n.kind === 'decision' && !n.proposal);

// ---------------------------------------------------------------- the buttons (also used in the run drawer)

export function NeedActions({ need }: { need: NeedItem }) {
  const busy = useBusy((s) => s.busy[need.id]);
  const [denying, setDenying] = useState(false);
  const [note, setNote] = useState('');
  const denyBtn = useRef<HTMLButtonElement>(null);
  // The one the need belongs to: a keep-working session clears its approvals at every new turn.
  const keepSession = useDashed((s) => (need.runId ? s.runs.find((r) => r.id === need.runId)?.keepWorking === true : false));
  // Cancel and Escape drop the note field; focus goes back to the Deny button that opened it.
  const stopDenying = () => {
    setDenying(false);
    setTimeout(() => denyBtn.current?.focus(), 0);
  };
  const go = (d: Decision, n?: string) => void sendDecision(need, d, n);
  const state = (d: Decision) => ({ type: 'button' as const, loading: busy === d, disabled: !!busy && busy !== d });

  if (denying) {
    return (
      <form
        className="need-deny"
        onSubmit={(e) => {
          e.preventDefault();
          go('deny', note);
        }}
      >
        <input
          className="input"
          autoFocus
          value={note}
          maxLength={400}
          placeholder="Tell the agent why (optional)"
          aria-label="Note for the agent"
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              stopDenying();
            }
          }}
        />
        <div className="need-actions">
          <Button variant="danger" {...state('deny')} type="submit">
            Deny
          </Button>
          <Button variant="ghost" type="button" disabled={!!busy} onClick={stopDenying}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }

  switch (need.kind) {
    case 'reply':
      return <ReplyBox need={need} />;
    case 'tool':
      return (
        <div className="need-actions">
          <Button variant="primary" {...state('allow')} onClick={() => go('allow')}>
            Allow once
          </Button>
          {need.canAllowForRun ? (
            <Button {...state('allow_run')} onClick={() => go('allow_run')}>
              {keepSession ? 'Allow for this turn' : 'Allow for this run'}
            </Button>
          ) : null}
          {need.canGrant ? (
            <Button {...state('grant')} onClick={() => go('grant')}>
              Always allow here
            </Button>
          ) : null}
          <Button ref={denyBtn} variant="danger" {...state('deny')} onClick={() => setDenying(true)}>
            Deny
          </Button>
        </div>
      );
    case 'diff':
      return (
        <div className="need-actions">
          <Button variant="primary" {...state('apply')} onClick={() => go('apply')}>
            Apply changes
          </Button>
          <Button variant="danger" {...state('discard')} onClick={() => go('discard')}>
            Discard
          </Button>
        </div>
      );
    case 'held':
      return (
        <div className="need-actions">
          <Button variant="primary" {...state('allow')} onClick={() => go('allow')}>
            Start anyway
          </Button>
          <Button variant="ghost" {...state('dismiss')} onClick={() => go('dismiss')}>
            Keep waiting
          </Button>
        </div>
      );
    case 'review':
      return <ReviewBox need={need} />;
    case 'memory':
      return <MemoryBox need={need} />;
    case 'session':
      return (
        <div className="need-actions">
          {need.session?.folder ? (
            <Button icon={FolderOpen} type="button" disabled={!!busy} onClick={() => void openFolder(need.session!.folder!)}>
              Open folder in VS Code
            </Button>
          ) : null}
          <Button variant="ghost" {...state('dismiss')} onClick={() => go('dismiss')}>
            Dismiss
          </Button>
        </div>
      );
    case 'statuses':
      return (
        <div className="need-actions">
          <Button variant="primary" {...state('apply')} onClick={() => go('apply')}>
            Apply the changes
          </Button>
          <Button variant="ghost" {...state('dismiss')} onClick={() => go('dismiss')}>
            Dismiss
          </Button>
        </div>
      );
    case 'dispatch':
      return (
        <div className="need-actions">
          <Button variant="primary" {...state('start')} onClick={() => go('start')}>
            Start
          </Button>
          <Button variant="ghost" {...state('dismiss')} onClick={() => go('dismiss')}>
            Dismiss
          </Button>
        </div>
      );
    case 'decision':
      return need.proposal ? (
        <div className="need-actions">
          <Button variant="primary" {...state('start')} onClick={() => go('start')}>
            Start
          </Button>
          <Button variant="ghost" {...state('dismiss')} onClick={() => go('dismiss')}>
            Dismiss
          </Button>
        </div>
      ) : (
        <div className="need-actions">
          <Button variant="primary" {...state('allow')} onClick={() => go('allow')}>
            Allow
          </Button>
          <Button ref={denyBtn} variant="danger" {...state('deny')} onClick={() => setDenying(true)}>
            Deny
          </Button>
          <Button variant="ghost" {...state('dismiss')} onClick={() => go('dismiss')}>
            Dismiss
          </Button>
        </div>
      );
    default:
      return null;
  }
}

/** A line an agent suggests for a project's notes: Keep adds it to Learned, Edit changes the words first, Discard drops it. */
function MemoryBox({ need }: { need: NeedItem }) {
  const busy = useBusy((s) => s.busy[need.id]);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(need.memory?.text ?? '');
  const id = useId();
  const editBtn = useRef<HTMLButtonElement>(null);
  const stop = () => {
    setEditing(false);
    setTimeout(() => editBtn.current?.focus(), 0);
  };
  if (editing) {
    return (
      <form
        className="prj-mem__edit"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() && !busy) void sendDecision(need, 'allow', undefined, text.trim());
        }}
      >
        <label className="fx-sr" htmlFor={id}>
          The line to keep
        </label>
        <textarea
          id={id}
          className="textarea need-reply__box"
          rows={3}
          maxLength={600}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              stop();
            }
          }}
        />
        <div className="need-actions">
          <Button variant="primary" type="submit" loading={busy === 'allow'} disabled={!text.trim() || (!!busy && busy !== 'allow')}>
            Keep this version
          </Button>
          <Button variant="ghost" type="button" disabled={!!busy} onClick={stop}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div className="need-actions">
      <Button variant="primary" loading={busy === 'allow'} disabled={!!busy && busy !== 'allow'} onClick={() => void sendDecision(need, 'allow')}>
        Keep
      </Button>
      <Button ref={editBtn} disabled={!!busy} onClick={() => setEditing(true)}>
        Edit
      </Button>
      <Button variant="danger" loading={busy === 'deny'} disabled={!!busy && busy !== 'deny'} onClick={() => void sendDecision(need, 'deny')}>
        Discard
      </Button>
    </div>
  );
}

/** A result to review: Accept, or Send back with a note (the note is required, so the agent knows what to change). */
function ReviewBox({ need }: { need: NeedItem }) {
  const busy = useBusy((s) => s.busy[need.id]);
  const [backing, setBacking] = useState(false);
  const [text, setText] = useState('');
  const id = useId();
  if (backing) {
    return (
      <form
        className="need-reply"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() && !busy) void sendDecision(need, 'deny', text.trim());
        }}
      >
        <label className="fx-sr" htmlFor={id}>
          What should the agent change?
        </label>
        <textarea id={id} className="textarea need-reply__box" rows={2} maxLength={2000} autoFocus value={text} placeholder="What should the agent change?" onChange={(e) => setText(e.target.value)} />
        <div className="need-actions">
          <Button variant="primary" type="submit" loading={busy === 'deny'} disabled={!text.trim() || (!!busy && busy !== 'deny')}>
            Send back with note
          </Button>
          <Button variant="ghost" type="button" disabled={!!busy} onClick={() => setBacking(false)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div className="need-actions">
      <Button variant="primary" loading={busy === 'allow'} disabled={!!busy && busy !== 'allow'} onClick={() => void sendDecision(need, 'allow')}>
        Accept
      </Button>
      <Button disabled={!!busy} onClick={() => setBacking(true)}>
        Send back
      </Button>
      <Button variant="ghost" loading={busy === 'dismiss'} disabled={!!busy && busy !== 'dismiss'} onClick={() => void sendDecision(need, 'dismiss')}>
        Dismiss
      </Button>
    </div>
  );
}

/**
 * A session asked you something: a small reply box. Send decides the item 'allow' with your words as the note,
 * which the server passes into the session as its next message. Clear question dismisses it; the session stays open.
 */
function ReplyBox({ need }: { need: NeedItem }) {
  const busy = useBusy((s) => s.busy[need.id]);
  const [text, setText] = useState('');
  const id = useId();
  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    void sendDecision(need, 'allow', t);
  };
  return (
    <form
      className="need-reply"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label className="fx-sr" htmlFor={id}>
        Your reply to the session
      </label>
      <textarea
        id={id}
        className="textarea need-reply__box"
        rows={2}
        maxLength={4000}
        value={text}
        placeholder="Write your reply"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Ctrl or Cmd and Enter sends; Enter alone adds a line.
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            send();
          }
        }}
      />
      <div className="need-actions">
        <Button variant="primary" type="submit" loading={busy === 'allow'} disabled={!text.trim() || (!!busy && busy !== 'allow')}>
          Send reply
        </Button>
        <Button variant="ghost" type="button" loading={busy === 'dismiss'} disabled={!!busy && busy !== 'dismiss'} onClick={() => void sendDecision(need, 'dismiss')}>
          Clear question
        </Button>
        <span className="need-reply__hint" aria-hidden>
          <Kbd>Ctrl</Kbd> <Kbd>Enter</Kbd> sends
        </span>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- kind-specific bodies

/** Agent text (a question, a decision pack) in the chat reading style. */
export function AgentText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cx('need-text', className)}>
      <Markdown className="md--read" text={text} />
    </div>
  );
}

function Details({ text, rich }: { text: string; rich?: boolean }) {
  const [open, setOpen] = useState(rich === true && text.length < 900);
  return (
    <div className="need-more">
      <button type="button" className="need-more__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronDown className={cx('chev', open && 'is-open')} aria-hidden />
        {open ? 'Hide details' : 'Show details'}
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          rich ? (
            <motion.div key="detail" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={SPRING}>
              <AgentText text={text} />
            </motion.div>
          ) : (
            <motion.pre
              key="detail"
              className="need-more__text"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              transition={SPRING}
            >
              {text}
            </motion.pre>
          )
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function DiffPreview({ need, run }: { need: NeedItem; run?: Run }) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState('');
  const selectRun = useDashed((s) => s.selectRun);
  const summary = diffSummary(run?.diffStat) || 'Changes are ready to review';

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next || diff !== null) return;
    if (!need.runId) {
      setDiff(need.detail ?? '');
      return;
    }
    setError('');
    loadDiff(need.runId).then(setDiff, (err: unknown) => setError(errorText(err)));
  };

  return (
    <div className="need-diff">
      <div className="need-diff__bar">
        <button type="button" className="need-diff__toggle" aria-expanded={open} onClick={toggle}>
          <FileDiff aria-hidden />
          <span>{summary}</span>
          <ChevronDown className={cx('chev', open && 'is-open')} aria-hidden />
        </button>
        {need.runId ? (
          <button type="button" className="link-btn" onClick={() => selectRun(need.runId)}>
            Open run
          </button>
        ) : null}
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="diff"
            className="need-diff__view"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={SPRING}
          >
            {error ? (
              <p className="need__note need__note--error">{error}</p>
            ) : diff === null ? (
              <SkelLines n={4} />
            ) : diff.trim() ? (
              <DiffView diff={diff} />
            ) : (
              <p className="need__note">This run has no changes to show.</p>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function Proposal({ proposal, agents }: { proposal: NonNullable<NeedItem['proposal']>; agents: Record<string, AgentDef> }) {
  const agent = agents[proposal.agentId];
  return (
    <div className="need-proposal">
      <div className="need-proposal__who">
        {agent ? <AgentAvatar agent={agent} size={24} /> : null}
        <span>
          <strong>{agent?.name ?? proposal.agentId}</strong> on {proposal.title}
        </span>
      </div>
      {proposal.prompt ? <p className="need-proposal__prompt">{proposal.prompt}</p> : null}
    </div>
  );
}

function SessionWait({ session }: { session: NonNullable<NeedItem['session']> }) {
  return (
    <div className="need-session">
      <div className="need-session__where">
        <Badge tone="neutral">{APP_LABEL[session.app] ?? 'Claude Code'}</Badge>
        {session.folder ? (
          <span className="mono" title={session.folder}>
            {shortPath(session.folder)}
          </span>
        ) : null}
      </div>
      {session.message ? <blockquote className="need-session__msg">{session.message}</blockquote> : null}
    </div>
  );
}

function StatusTable({ items }: { items: NonNullable<NeedItem['statuses']> }) {
  return (
    <div className="need-statuses">
      <table>
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col">Proposed status</th>
          </tr>
        </thead>
        <tbody>
          {items.map((s) => (
            <tr key={s.taskId}>
              <td>
                <div className="need-statuses__title">{s.title}</div>
                {s.why ? <div className="need-statuses__why">{s.why}</div> : null}
              </td>
              <td className="need-statuses__change">
                <span className="need-statuses__from">{s.from || 'No status'}</span>
                <ArrowRight aria-label="changes to" />
                <strong>{s.to}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function NeedBody({ need, run, agents }: { need: NeedItem; run?: Run; agents: Record<string, AgentDef> }) {
  switch (need.kind) {
    case 'diff':
      return <DiffPreview need={need} run={run} />;
    case 'dispatch':
      return need.proposal ? <Proposal proposal={need.proposal} agents={agents} /> : null;
    case 'session':
      return need.session ? <SessionWait session={need.session} /> : null;
    case 'statuses':
      return need.statuses?.length ? <StatusTable items={need.statuses} /> : null;
    case 'reply':
      return need.detail ? <AgentText text={need.detail} className="need-question" /> : null;
    case 'memory':
      return need.memory ? (
        <div className="prj-mem">
          <p className="prj-mem__line">{need.memory.text}</p>
          {need.detail ? <Details text={need.detail} rich={false} /> : null}
        </div>
      ) : null;
    default:
      return (
        <>
          {need.proposal ? <Proposal proposal={need.proposal} agents={agents} /> : null}
          {need.detail ? <Details text={need.detail} rich={need.kind === 'decision'} /> : null}
        </>
      );
  }
}

// ---------------------------------------------------------------- one row

const LIST: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.04, delayChildren: 0.06 } } };
const ROW: Variants = {
  hidden: { opacity: 0, x: -16 },
  show: { opacity: 1, x: 0, transition: GLIDE },
  exit: { opacity: 0, x: 28, transition: { duration: 0.18, ease: [0.4, 0, 1, 1] } },
  // Denied, dismissed, discarded: tips 2 degrees, drops 12 px and fades.
  drop: DROP_EXIT,
  // Allowed: the content shrinks away (see NeedRow), a mint tick is drawn, then the row fades and the rows below glide up.
  fold: { opacity: 0, transition: { duration: 0.2, delay: 0.36, ease: [0.4, 0, 1, 1] } },
};

function NeedRow({
  need,
  face,
  run,
  agents,
  now,
  fresh,
}: {
  need: NeedItem;
  face: Face;
  run?: Run;
  agents: Record<string, AgentDef>;
  now: number;
  /** Raised just now: the row knocks once and the avatar ring pulses. */
  fresh: boolean;
}) {
  const titleId = useId();
  const reasonId = useId();
  const anchor = useFxAnchor<HTMLLIElement>(`need:${need.id}`);
  const leaving = useLeaving((s) => s.out[need.id]);
  const isPresent = useIsPresent();
  // The row is on its way out because it was allowed: fold the content into a mint tick.
  const folding = !isPresent && leaving === 'fold';
  const expires = untilShort(need.expiresAt, now);
  return (
    <motion.li
      ref={anchor}
      layout="position"
      variants={ROW}
      exit={leaving === 'fold' ? 'fold' : leaving === 'drop' ? 'drop' : 'exit'}
      className={cx('need', `need--${need.kind}`, need.risk === 'high' && 'need--high', folding && 'is-folding')}
      data-need-row={need.id}
      tabIndex={0}
      aria-labelledby={titleId}
      aria-describedby={need.reason && need.kind !== 'reply' ? reasonId : undefined}
    >
      <motion.div
        className="need__inner"
        initial={false}
        animate={folding ? { opacity: 0, scale: 0.92, x: 0 } : { opacity: 1, scale: 1, x: fresh ? KNOCK_X : 0 }}
        transition={folding ? { duration: 0.16, ease: 'easeIn' } : fresh ? { ...KNOCK_T, delay: 0.3 } : GLIDE}
      >
        <div className="need__top">
          <span className={cx('need__face', fresh && 'is-fresh')}>
            <AgentAvatar agent={face} size={34} state="needs_you" />
            {fresh ? <span className="need__burst" aria-hidden /> : null}
          </span>
          <div className="need__head">
            <div className="need__title" id={titleId}>
              {need.title}
            </div>
            <div className="need__meta">
              {need.kind === 'reply' ? null : <Badge tone={RISK_TONE[need.risk]}>{RISK_LABEL[need.risk]}</Badge>}
              <span>{KIND_LABEL[need.kind] ?? 'Item'}</span>
              <span className="num">{ageShort(need.createdAt, now)}</span>
              {expires ? <span>Expires {expires}</span> : null}
              {keyable(need) ? (
                <span className="need__keys" aria-hidden>
                  <Kbd>A</Kbd> {need.kind === 'tool' ? 'Allow once' : 'Allow'} <Kbd>D</Kbd> Deny
                </span>
              ) : null}
            </div>
          </div>
        </div>
        {need.action ? <code className="need__action">{need.action}</code> : null}
        {need.reason && need.kind !== 'reply' ? (
          <p className="need__reason" id={reasonId}>
            {need.reason}
          </p>
        ) : null}
        <NeedBody need={need} run={run} agents={agents} />
        <NeedActions need={need} />
      </motion.div>
      {folding ? (
        <motion.div className="need__tick" aria-hidden initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} transition={SNAP}>
          <span className="need__tick-disc">
            <DrawnTick size={24} delay={0.06} />
          </span>
        </motion.div>
      ) : null}
    </motion.li>
  );
}

/** "Nothing needs you.": one line with a small green tick, drawn and blooming only when decisions just emptied the list. */
function NeedsEmpty({ bloom }: { bloom: boolean }) {
  return (
    <p className="needs-clear">
      <span className={cx('needs-clear__icon', bloom && 'is-bloom')} aria-hidden>
        {bloom ? <span className="needs-clear__ring" /> : null}
        <DrawnTick size={12} still={!bloom} delay={0.12} />
      </span>
      <span className="needs-clear__text">Nothing needs you.</span>
    </p>
  );
}

// ---------------------------------------------------------------- the Chief of Staff's suggestions

/** Every pending dispatch proposal as one checklist card: tick the ones to start, then start them together. */
function ChiefSuggestions({ needs }: { needs: NeedItem[] }) {
  const tasks = useDashed((s) => s.tasks);
  const runs = useDashed((s) => s.runs);
  const chief = useDashed((s) => s.agents.find((a) => a.id === 'chief-of-staff'));
  const headId = useId();
  const all = useMemo(() => needPicks(needs, tasks, runs), [needs, tasks, runs]);
  const picks = useVisiblePicks(all);
  if (!picks.length) return null;
  return (
    <motion.section className="cp-group" aria-labelledby={headId} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={GLIDE}>
      <div className="cp-group__head">
        <AgentAvatar agent={chief ?? DASHED_FACE} size={30} />
        <h3 className="cp-group__title" id={headId}>
          The Chief of Staff suggests {picks.length === 1 ? 'one task' : `${picks.length} tasks`}
        </h3>
      </div>
      <p className="cp-group__sub">Tick the ones you want worked on, then start them together. An agent that changes files still waits for you to apply its changes.</p>
      <ChiefChecklist picks={picks} surface="needs" />
    </motion.section>
  );
}

// ---------------------------------------------------------------- the panel

export default function NeedsYou({ variant = 'column' }: { variant?: 'column' | 'drawer' }) {
  const all = usePendingNeeds();
  // The Chief's proposals sit together in one checklist card; every other item is its own row.
  const suggestions = useMemo(() => all.filter((n) => n.kind === 'dispatch' && n.proposal), [all]);
  const pending = useMemo(() => all.filter((n) => !(n.kind === 'dispatch' && n.proposal)), [all]);
  const agents = useAgentMap();
  const runs = useDashed((s) => s.runs);
  const now = useNow(30_000);
  const listRef = useRef<HTMLUListElement>(null);
  const focusNext = useRef<string | undefined>(undefined);
  const seen = useRef<{ order: string[]; focused?: string }>({ order: [] });
  const panelAnchor = useFxAnchor<HTMLDivElement>('needs:panel');

  // Live changes only: a row that was just raised knocks once; the bell rings and the count pops.
  const [fresh, setFresh] = useState<Record<string, true>>({});
  const [ringing, setRinging] = useState(false);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  };
  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const t of all) clearTimeout(t);
      all.clear();
    };
  }, []);
  useFxEvent((env) => {
    if (env.preview) return; // the Preview showcase is not a real change: no knock, no bell, no exit state
    const e = env.event;
    if (e.type === 'need.raised') {
      setFresh((f) => ({ ...f, [e.needId]: true }));
      later(
        () =>
          setFresh((f) => {
            const next = { ...f };
            delete next[e.needId];
            return next;
          }),
        1800,
      );
      setRinging(true);
      later(() => setRinging(false), 1100);
    } else if (e.type === 'need.decided' && !useLeaving.getState().out[e.needId] && e.outcome !== 'expired') {
      // Decided somewhere else (the run drawer, another tab): still pick the matching exit.
      setLeaving(e.needId, e.outcome === 'allowed' ? 'fold' : 'drop');
      forgetLeavingLater(e.needId);
    }
  });
  // The empty state blooms only when this list just emptied because of decisions (needs.cleared).
  const cleared = useFxPulse((e, env) => !env.preview && e.type === 'needs.cleared');
  const baseline = useRef(cleared);
  useEffect(() => {
    if (all.length > 0) baseline.current = cleared;
  }, [all.length, cleared]);
  const bloom = cleared !== baseline.current;

  // After a keyboard decision, keep the keyboard flow going on the next row.
  useEffect(() => {
    const rowFor = (id: string) =>
      Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-need-row]') ?? []).find((el) => el.dataset.needRow === id);
    const id = focusNext.current;
    const prev = seen.current;
    const order = pending.map((n) => n.id);
    seen.current = { order, focused: prev.focused && order.includes(prev.focused) ? prev.focused : undefined };
    // Never take focus from something the person is using: a field, the command bar, or a modal drawer.
    const here = classifyFocus(document.activeElement, listRef.current, document.body);
    const modal = document.querySelector('[role="dialog"][aria-modal="true"]');
    const state = { ...here, foreignModalOpen: Boolean(modal && !modal.contains(listRef.current)) };
    if (id) {
      focusNext.current = undefined;
      if (mayFollowKeyboardDecision(state)) rowFor(id)?.focus();
      return;
    }
    // A button decision removed the row that held focus: hand focus to the nearest remaining row, or the list.
    const lost = prev.focused;
    if (!lost || order.includes(lost)) return;
    if (!mayHandOffLostFocus(state, lost)) return;
    const at = prev.order.indexOf(lost);
    const nextId = prev.order.slice(at + 1).find((x) => order.includes(x)) ?? prev.order.slice(0, at).reverse().find((x) => order.includes(x));
    (nextId ? rowFor(nextId) : listRef.current)?.focus();
  }, [pending]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
    // Rows that are animating out stay in the DOM for a moment; only pending rows take focus.
    const live = new Set(pending.map((n) => n.id));
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-need-row]') ?? []).filter((el) => live.has(el.dataset.needRow ?? ''));
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-need-row]');
    const i = row ? rows.indexOf(row) : -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const target =
        e.key === 'Home'
          ? rows[0]
          : e.key === 'End'
            ? rows[rows.length - 1]
            : rows[e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1)];
      target?.focus();
      return;
    }
    const key = e.key.toLowerCase();
    if (key !== 'a' && key !== 'd') return;
    // A and D act only when the row itself has focus, never from a button or field inside it.
    if (!row || e.target !== row) return;
    const need = pending.find((n) => n.id === row.dataset.needRow);
    if (!need || !keyable(need)) return;
    e.preventDefault();
    focusNext.current = rows[i + 1]?.dataset.needRow ?? rows[i - 1]?.dataset.needRow;
    void sendDecision(need, key === 'a' ? 'allow' : 'deny').then((ok) => {
      if (!ok) focusNext.current = undefined;
    });
  };

  const body = (
    <div className="needs__body" ref={panelAnchor}>
      {suggestions.length ? <ChiefSuggestions needs={suggestions} /> : null}
      <motion.ul
        ref={listRef}
        className="needs__list"
        layoutScroll
        variants={LIST}
        initial="hidden"
        animate="show"
        onKeyDown={onKeyDown}
        onFocusCapture={(e) => {
          const r = (e.target as HTMLElement).closest<HTMLElement>('[data-need-row]');
          if (r) seen.current.focused = r.dataset.needRow;
        }}
        onBlurCapture={(e) => {
          // Focus left the list (a click elsewhere, another field): forget the row, so a later change here
          // can never pull focus back. A row that is removed while focused is not a blur to act on.
          const next = e.relatedTarget as Node | null;
          if (next && listRef.current?.contains(next)) return;
          if (!(e.target as Node).isConnected) return;
          seen.current.focused = undefined;
        }}
        tabIndex={-1}
        aria-label="Items that need you"
      >
        {/* Rows that leave stay in place while they play their exit, then the rows below glide up (layout). */}
        <AnimatePresence>
          {pending.map((n) => (
            <NeedRow
              key={n.id}
              need={n}
              face={faceFor(n, agents)}
              run={n.runId ? runs.find((r) => r.id === n.runId) : undefined}
              agents={agents}
              now={now}
              fresh={Boolean(fresh[n.id])}
            />
          ))}
        </AnimatePresence>
      </motion.ul>
      <AnimatePresence>
        {all.length === 0 ? (
          <motion.div
            key="empty"
            className="needs__empty"
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1, transition: { ...GLIDE, delay: 0.15 } }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
          >
            <NeedsEmpty key={bloom ? 'bloom' : 'quiet'} bloom={bloom} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );

  if (variant === 'drawer') return <div className="needs needs--drawer">{body}</div>;

  return (
    <section className={cx('needs', all.length === 0 && 'is-empty')} aria-label="Needs you">
      {all.length > 0 ? (
        <header className="needs__head">
          <span className={cx('needs__bell', 'is-live', ringing && 'is-ringing')} aria-hidden>
            <BellRing />
          </span>
          <h2>Needs you</h2>
          <NumberTicker value={all.length} format={fmtInt} className={cx('needs__count', 'is-live', ringing && 'is-pop')} />
        </header>
      ) : null}
      {body}
    </section>
  );
}
