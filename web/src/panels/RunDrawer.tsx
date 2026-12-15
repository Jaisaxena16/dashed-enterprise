// Run drawer: everything about one run, live. Steps stream in as they happen; approvals, changes,
// files, skills and follow-ups are one click away.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  Check,
  ChevronDown,
  CircleX,
  Copy,
  CornerDownLeft,
  FileText,
  FolderOpen,
  Hand,
  ListPlus,
  Info,
  MessageSquareText,
  PauseCircle,
  Send,
  Sparkles,
  Square,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { ROUTES, type RunFollowUpRequest } from '../../../shared/api.ts';
import { installedLabel, loadLabel, runLoad } from '../../../shared/routing.ts';
import type { FigureState } from '../../../shared/figure.ts';
import type { AgentDef, NeedItem, Run, RunAttachment, RunStatus, RunStep, StepKind, Task } from '../../../shared/types.ts';
import { AgentAvatar, Button, DiffView, Drawer, NumberTicker, Pill, SPRING, Thinking, cx, fmtCost, fmtDuration, shortPath } from '../ui/kit.tsx';
import { Markdown } from '../ui/Markdown.tsx';
import { AttachButton, AttachChips, AttachDrop, ICONS, useAttach } from '../ui/Attach.tsx';
import { BUSY_TITLE, kindIcon, sizeLabel } from '../ui/attachLogic.ts';
import { api, path } from '../api.ts';
import { useDashed } from '../store.ts';
import { SkelLines, SkelRows } from '../ui/Boot.tsx';
import {
  ORIGIN_LABEL,
  clockTime,
  copyText,
  dayLabel,
  diffSummary,
  elapsedMs,
  errorText,
  fmtClock,
  isBusy,
  isKeepSession,
  isLive,
  loadDiff,
  openFolder,
  pauseRun,
  rememberRun,
  runStatusLabel,
  runStatusTone,
  sendMessage,
  stopRun,
  useAgentMap,
  useAgentSessions,
  useEarlierSteps,
  useLastDefined,
  useNow,
  useRunSteps,
} from '../hooks.ts';
import { GLIDE, SHAKE_T, SHAKE_X, useFxEvent } from '../fx/motion.ts';
import { motionReduced } from '../fx/prefs.ts';
import { AgentText, NeedActions } from './NeedsYou.tsx';
import { JobsBoard } from './Jobs.tsx';
import { chatEntries, isReadableFile, workSummary } from './chatLogic.ts';
import { METHOD_LABEL } from './RunComposer.tsx';
import { DoneTick, PopOnChange } from './fxTasks.tsx';
import { endedFor, focusAfterRemoval, stepAnchor, stepMode, type RunEndKind, type StepAnchor, type StepMode } from './fxLogic.ts';
import { fileManagerName, showInFileManager } from '../platform.ts';

export function runFigureState(run?: Run): FigureState | undefined {
  if (!run) return undefined;
  switch (run.status) {
    case 'working':
    case 'starting':
      return 'working';
    case 'waiting':
      return 'needs_you';
    case 'queued':
      return 'queued';
    case 'idle':
      return run.waitingForOwner ? 'needs_you' : 'idle';
    case 'parked':
      return 'idle';
    case 'done':
      return 'done';
    case 'failed':
    case 'interrupted':
      return 'error';
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------- header facts

/** What the run is doing right now, while it is open. */
function RunNow({ run, steps }: { run: Run; steps: RunStep[] }) {
  const now = useNow(1000, isBusy(run) || run.status === 'parked');
  if (!isLive(run)) return null;
  const paused = run.rateLimitedUntil && Date.parse(run.rateLimitedUntil) > now ? clockTime(run.rateLimitedUntil) : '';
  const nowText = paused
    ? `Paused by the subscription limit until ${paused}`
    : run.status === 'waiting'
      ? 'Waiting for you'
      : run.status === 'idle'
        ? run.waitingForOwner
          ? 'Waiting for your reply'
          : run.goalDoneAt
            ? 'Reported done by the agent. Waiting for you.'
            : 'Open and waiting for your next message'
        : run.status === 'parked'
          ? 'Parked, it picks up again by itself'
          : run.status === 'queued'
            ? 'Queued until a slot is free'
            : (run.currentStep ?? steps.at(-1)?.label ?? 'Starting');
  return (
    <div className={cx('rd-now', (run.status === 'waiting' || (run.status === 'idle' && !!run.waitingForOwner)) && 'is-waiting')}>
      <span className="rd-now__label">Now</span>
      {run.status === 'working' || run.status === 'starting' ? <Thinking>{nowText}</Thinking> : <span>{nowText}</span>}
      {isBusy(run) ? (
        <span className="rd-now__time" title="How long this run has been going">
          <NumberTicker value={Math.floor(elapsedMs(run, now) / 1000)} format={(n) => fmtClock(n * 1000)} />
        </span>
      ) : null}
    </div>
  );
}

/** The facts about a run (agent, folder, times, cost, origin), folded away under "About this run". */
function RunMeta({ run, agent }: { run: Run; agent?: AgentDef }) {
  const live = isLive(run);
  const now = useNow(1000, isBusy(run) || run.status === 'parked');
  const started = run.startedAt ?? run.createdAt;
  const day = dayLabel(started, now);
  const facts: [string, ReactNode][] = [
    [
      'Agent',
      <span className="meta-agent" key="a">
        <AgentAvatar agent={agent} size={20} />
        {agent?.name ?? run.agentId}
      </span>,
    ],
    [
      'Folder',
      <span className="mono" title={run.folder} key="f">
        {shortPath(run.folder) || 'Not set'}
      </span>,
    ],
    ['Started', `${clockTime(started)}${day && day !== 'today' ? `, ${day}` : ''}`],
    [
      'Duration',
      live ? (
        <span className="num" key="d">
          {fmtClock(elapsedMs(run, now))}
        </span>
      ) : (
        fmtDuration(run.durationMs ?? elapsedMs(run, now)) || 'Did not start'
      ),
    ],
    [
      'API-equivalent cost',
      run.costUsd !== undefined ? (
        <span className="num" key="c">
          {fmtCost(run.costUsd)}
        </span>
      ) : (
        'Not known yet'
      ),
    ],
    ['Started from', ORIGIN_LABEL[run.origin] ?? run.origin],
  ];
  if (run.keepWorking && run.goal && run.goal.trim() !== run.prompt.trim()) facts.push(['Goal', run.goal]);
  return (
    <dl className="meta-grid">
      {facts.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** "About this run": the facts and the skills, closed by default so the conversation comes first. */
function AboutRun({ run, agent }: { run: Run; agent?: AgentDef }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="dsection rd-about">
      <button type="button" className="rd-about__toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronDown className={cx('chev', open && 'is-open')} aria-hidden />
        About this run
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div key="about" className="rd-about__body" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={SPRING}>
            <RunMeta run={run} agent={agent} />
            <SkillsCompare run={run} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

function RunToolbar({ run }: { run: Run }) {
  const [working, setWorking] = useState<'pause' | 'end' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const live = isLive(run);
  const keep = isKeepSession(run);
  const canPause = keep && (run.status === 'working' || run.status === 'starting');
  // A finished run that no task owns (started from the command bar) can become a task with its result attached.
  const [saving, setSaving] = useState(false);
  const owned = useDashed((st) => st.tasks.some((t) => t.runIds?.includes(run.id) || t.result?.runId === run.id));
  const saveable = !run.taskId && !owned && (run.status === 'done' || run.status === 'failed' || (run.status === 'idle' && !!run.goalDoneAt));
  const saveAsTask = async () => {
    setSaving(true);
    try {
      const task = await api.post<Task>(path(ROUTES.runSaveAsTask, { id: run.id }));
      useDashed.getState().apply({ t: 'task', task });
      useDashed.getState().toast('success', 'Saved as a task, with the result attached.');
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setSaving(false);
    }
  };
  // A pause or an end is over when the status moves on (or the session closes).
  useEffect(() => {
    setWorking(null);
    if (!isLive(run)) setConfirming(false);
  }, [run.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const end = async () => {
    setWorking('end');
    if (await stopRun(run)) setConfirming(false);
    else setWorking(null);
  };
  return (
    <div className="toolbar">
      {canPause ? (
        <Button
          icon={PauseCircle}
          loading={working === 'pause'}
          onClick={async () => {
            setWorking('pause');
            if (!(await pauseRun(run))) setWorking(null);
          }}
        >
          Pause
        </Button>
      ) : null}
      {live && !confirming ? (
        <Button variant="danger" icon={Square} loading={working === 'end'} onClick={() => (keep ? setConfirming(true) : void end())}>
          {keep ? 'End session' : 'Stop'}
        </Button>
      ) : null}
      {saveable ? (
        <Button icon={ListPlus} loading={saving} onClick={() => void saveAsTask()}>
          Save as task
        </Button>
      ) : null}
      {run.folder ? (
        <Button icon={FolderOpen} onClick={() => void openFolder(run.folder)}>
          Open folder in VS Code
        </Button>
      ) : null}
      {run.sessionId ? (
        <Button icon={Copy} onClick={() => void copyText(`claude --resume ${run.sessionId}`, 'Resume command copied. Run it in a terminal opened in the run folder.')}>
          Copy resume command
        </Button>
      ) : null}
      {keep && confirming ? (
        <div className="ss-confirm" role="group" aria-label="End this session">
          <p className="ss-confirm__text">End this session? The conversation stays in Runs.</p>
          <Button variant="ghost" autoFocus onClick={() => setConfirming(false)}>
            Keep it open
          </Button>
          <Button variant="danger" icon={Square} loading={working === 'end'} onClick={() => void end()}>
            End session
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Who the session is, what state it is in, which turn it is on and what it has cost so far. */
function SessionHeader({ run, agent }: { run: Run; agent?: AgentDef }) {
  const now = useNow(1000, run.status === 'parked');
  const turn = Math.max(1, (run.segments ?? 0) + (isBusy(run) ? 1 : 0));
  return (
    <div className="ss-head">
      <span className="ss-head__agent">
        <span className="ss-head__swatch" style={{ ['--swatch' as string]: 'var(--sl-black)' }} aria-hidden />
        {agent?.name ?? run.agentId}
      </span>
      <div className="ss-head__facts">
        <Pill tone={runStatusTone(run)} dot>
          {runStatusLabel(run, now)}
        </Pill>
        {run.keepWorking ? <Pill tone="accent">Keep working</Pill> : null}
        <span className="num" title="Turns in this conversation">
          Turn {turn}
        </span>
        <span className="num" title="API-equivalent estimate, not a bill">
          {run.costUsd !== undefined ? fmtCost(run.costUsd) : 'No cost yet'}
        </span>
      </div>
    </div>
  );
}

/** Small tabs for the other open sessions of this agent, so you can hop between them without closing the drawer. */
function SessionTabs({ run }: { run: Run }) {
  const sessions = useAgentSessions(run.agentId);
  if (sessions.length < 2) return null;
  return (
    <ul className="ss-tabs" aria-label="Open sessions of this agent">
      {sessions.map((r) => {
        const state =
          r.status === 'idle' ? 'resting' : r.status === 'parked' ? 'parked' : r.status === 'queued' ? 'queued' : r.status === 'waiting' || r.waitingForOwner ? 'needs_you' : 'working';
        return (
          <li key={r.id}>
            <button
              type="button"
              className={cx('ss-tab', r.id === run.id && 'is-active')}
              aria-current={r.id === run.id ? 'true' : undefined}
              onClick={() => useDashed.getState().selectRun(r.id)}
            >
              <span className={cx('ss-dot', `is-${state}`)} aria-hidden />
              <span className="ss-tab__title">{r.title}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Why a session is parked, and when it picks up again. */
function ParkedBanner({ run }: { run: Run }) {
  const now = useNow(1000, true);
  const at = run.parkedUntil ? Date.parse(run.parkedUntil) : NaN;
  const future = Number.isFinite(at) && at > now;
  const why = run.parkReason === 'error' ? 'Paused after an error.' : 'Paused for your usage limit.';
  return (
    <div className="ss-banner" role="status">
      <PauseCircle aria-hidden />
      {run.parkReason === 'restart' ? (
        <span>Dashed restarted. Picking up again.</span>
      ) : future ? (
        <span>
          {why} Resumes at <span className="num">{clockTime(run.parkedUntil)}</span>.
        </span>
      ) : (
        <span>{why} Picking up again.</span>
      )}
    </div>
  );
}

function PendingCallout({ need }: { need: NeedItem }) {
  return (
    <div className="rd-pending" role="group" aria-label="Needs you">
      <div className="rd-pending__head">
        <Hand aria-hidden />
        <span>{need.title}</span>
      </div>
      {need.action ? <code className="need__action">{need.action}</code> : null}
      {need.kind === 'reply' && need.detail ? <AgentText text={need.detail} /> : need.reason ? <p className="rd-pending__reason">{need.reason}</p> : null}
      {need.kind === 'decision' && need.detail ? <AgentText text={need.detail} /> : null}
      <NeedActions need={need} />
    </div>
  );
}

/** The agent's face and name beside a message, as in a chat. */
function AgentFace({ agent, size = 32 }: { agent?: AgentDef; size?: number }) {
  return (
    <span className="chat-face" aria-hidden>
      <AgentAvatar agent={agent} size={size} />
    </span>
  );
}

/**
 * How the run ended, as the agent's last message: the answer (blooming mint when it just finished), or a
 * plain card for a stop or an error. `ended` is set only when the bus said this run just finished (a live
 * run.done or run.failed), so opening an old run, a reconnect or a fresh snapshot never celebrates.
 */
function Outcome({ run, agent, ended, label = 'Answer' }: { run: Run; agent?: AgentDef; ended: RunStatus | null; label?: string }) {
  const name = agent?.name ?? run.agentId;
  const at = run.endedAt ? clockTime(run.endedAt) : '';
  if (run.status === 'failed' || run.status === 'interrupted') {
    const shake = ended === run.status;
    return (
      <li className="chat-row chat-row--agent">
        <AgentFace agent={agent} />
        <motion.div className="chat-msg" initial={{ x: 0 }} animate={{ x: shake && !motionReduced() ? SHAKE_X : 0 }} transition={SHAKE_T}>
          <div className="chat-who">
            {name}
            {at ? <time dateTime={run.endedAt}>{at}</time> : null}
          </div>
          <div className={cx('chat-card chat-card--error', shake && 'fx-fail')} role="status">
            <p className="chat-card__lead">
              <CircleX aria-hidden />
              {run.status === 'interrupted' ? 'This run was interrupted when Dashed restarted.' : 'This run stopped with an error.'}
            </p>
            {run.error ? <p className="chat-card__plain">{run.error}</p> : null}
          </div>
        </motion.div>
      </li>
    );
  }
  if (run.status === 'stopped') {
    return (
      <li className="chat-row chat-row--agent">
        <AgentFace agent={agent} />
        <div className="chat-msg">
          <div className="chat-who">
            {name}
            {at ? <time dateTime={run.endedAt}>{at}</time> : null}
          </div>
          <div className="chat-card chat-card--quiet" role="status">
            <p className="chat-card__lead">
              <Square aria-hidden />
              This run was stopped.
            </p>
            {run.summary ? <Markdown className="md--read" text={run.summary} /> : null}
          </div>
        </div>
      </li>
    );
  }
  if (!run.summary) return null;
  const bloom = ended === 'done' && run.status === 'done';
  return (
    <motion.li
      key={bloom ? 'bloom' : 'still'}
      className="chat-row chat-row--agent fx-bloom"
      initial={bloom && !motionReduced() ? { opacity: 0, scale: 0.97, y: 8 } : false}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={GLIDE}
    >
      <AgentFace agent={agent} />
      <div className="chat-msg">
        <div className="chat-who">
          {name}
          <span className="chat-tag">
            {run.status === 'done' ? <DoneTick draw={bloom} /> : null}
            {label}
          </span>
          {at ? <time dateTime={run.endedAt}>{at}</time> : null}
        </div>
        <div className="chat-card chat-card--answer">
          <Markdown className="md--read" text={run.summary} />
          <div className="chat-card__tools">
            <button type="button" className="link-btn" onClick={() => void copyText(run.summary ?? '', 'The answer is copied.')}>
              <Copy aria-hidden />
              Copy the answer
            </button>
          </div>
        </div>
      </div>
    </motion.li>
  );
}

// ---------------------------------------------------------------- changes (diff)

function ChangesSection({ run, pending }: { run: Run; pending?: NeedItem }) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState('');
  const stat = run.diffStat;
  const statKey = stat ? `${stat.files}:${stat.insertions}:${stat.deletions}` : '';
  // Load whenever the panel is open and the run or its change summary moves on, so an open panel never sticks on "Loading".
  useEffect(() => {
    setDiff(null);
    setError('');
    if (!open) return;
    let live = true;
    loadDiff(run.id, statKey).then(
      (d) => {
        if (live) setDiff(d);
      },
      (err: unknown) => {
        if (live) setError(errorText(err));
      },
    );
    return () => {
      live = false;
    };
  }, [open, run.id, statKey]);

  const toggle = () => setOpen((v) => !v);

  return (
    <section className="dsection">
      <h3 className="dsection__title">Changes</h3>
      <div className="changes-bar">
        <span className="changes-bar__sum">{diffSummary(stat) || (run.worktree ? 'Edits are on a private branch.' : 'No changes recorded yet.')}</span>
        {run.branch ? <span className="mono meta-note">{run.branch}</span> : null}
        <Button variant="quiet" aria-expanded={open} onClick={toggle}>
          {open ? 'Hide changes' : 'Show changes'}
        </Button>
      </div>
      {pending ? (
        <div className="changes-decide">
          <p className="meta-note">{pending.reason || 'Apply the changes to commit them on the branch, or discard them to remove the branch.'}</p>
          <NeedActions need={pending} />
        </div>
      ) : null}
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div key="diff" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={SPRING}>
            {error ? (
              <p className="dsection__empty is-error">{error}</p>
            ) : diff === null ? (
              <SkelLines n={4} />
            ) : diff.trim() ? (
              <DiffView diff={diff} />
            ) : (
              <p className="dsection__empty">There are no changes in this run.</p>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

// ---------------------------------------------------------------- the conversation

const STEP_ICON: Record<StepKind, LucideIcon> = {
  say: MessageSquareText,
  tool: Wrench,
  result: CornerDownLeft,
  skill: Sparkles,
  approval: Hand,
  note: Info,
  error: CircleX,
  user: Send,
};

interface StepItemProps {
  step: RunStep;
  isOpen: boolean;
  current: boolean;
  onToggle: (seq: number) => void;
}

/** One quiet activity line inside an expanded work row. Memoised by its own props. */
const StepItem = memo(function StepItem({ step: s, isOpen, current, onToggle }: StepItemProps) {
  const Icon = STEP_ICON[s.kind] ?? Info;
  const label = current ? <Thinking>{s.label}</Thinking> : s.label;
  return (
    <li className={cx('step', `step--${s.kind}`, s.ok === false && 'step--fail', current && 'is-current')}>
      <span className="step__icon" aria-hidden>
        <Icon />
      </span>
      <div className="step__body">
        <div className="step__line">
          {s.detail ? (
            <button type="button" className="step__label" aria-expanded={isOpen} onClick={() => onToggle(s.seq)}>
              {label}
              <ChevronDown className={cx('chev', isOpen && 'is-open')} aria-hidden />
            </button>
          ) : (
            <span className="step__label">{label}</span>
          )}
          <time className="step__time" dateTime={s.at}>
            {clockTime(s.at)}
          </time>
        </div>
        {isOpen && s.detail ? <pre className="step__detail">{s.detail}</pre> : null}
      </div>
    </li>
  );
});

/** How an entry enters when it mounts: an arrival slides up, recent history rises, older history just sits there. */
function enterFrom(mode: StepMode): false | { opacity: number; y: number } {
  if (motionReduced()) return false;
  return mode === 'arrive' ? { opacity: 0, y: 10 } : mode === 'rise' ? { opacity: 0, y: 6 } : false;
}

/** A long request (a Chief of Staff brief, a task) folds to a few lines with "Show all". */
function ClampText({ text }: { text: string }) {
  const long = text.length > 480 || text.split('\n').length > 8;
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={cx('chat-bubble__text', long && !open && 'is-clamped')}>{text}</div>
      {long ? (
        <button type="button" className="chat-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </>
  );
}

/** The owner's message (the request, or "You: ..." at a later turn), or the Chief's brief: a bubble on the right. */
function OwnerMessage({ who, text, at, mine, mode }: { who: string; text: string; at?: string; mine: boolean; mode: StepMode }) {
  return (
    <motion.li className={cx('chat-row chat-row--me', !mine && 'is-delegated')} initial={enterFrom(mode)} animate={{ opacity: 1, y: 0 }} transition={GLIDE}>
      <div className="chat-who">
        {who}
        {at ? <time dateTime={at}>{clockTime(at)}</time> : null}
      </div>
      <div className="chat-bubble">
        <ClampText text={text} />
      </div>
    </motion.li>
  );
}

/** Something the agent said: its portrait, its name and the text rendered for reading. */
function AgentMessage({ agent, name, text, at, mode }: { agent?: AgentDef; name: string; text: string; at: string; mode: StepMode }) {
  return (
    <motion.li className="chat-row chat-row--agent" initial={enterFrom(mode)} animate={{ opacity: 1, y: 0 }} transition={GLIDE}>
      <AgentFace agent={agent} />
      <div className="chat-msg">
        <div className="chat-who">
          {name}
          <time dateTime={at}>{clockTime(at)}</time>
        </div>
        <div className="chat-card">
          <Markdown className="md--read" text={text} />
        </div>
      </div>
    </motion.li>
  );
}

/** The tool work between two messages: one quiet line (the latest step and a count) that opens to every step. */
function WorkEntry({ steps, current, mode }: { steps: RunStep[]; current: boolean; mode: StepMode }) {
  const [open, setOpen] = useState(false);
  const [openSteps, setOpenSteps] = useState<ReadonlySet<number>>(() => new Set());
  const toggleStep = useCallback(
    (seq: number) =>
      setOpenSteps((prev) => {
        const next = new Set(prev);
        if (next.has(seq)) next.delete(seq);
        else next.add(seq);
        return next;
      }),
    [],
  );
  const last = steps[steps.length - 1];
  const { text, problems } = workSummary(steps);
  // Red only when the latest step went wrong; an earlier hiccup the agent worked past is a note in the count.
  const failedNow = last.kind === 'error' || last.ok === false;
  return (
    <motion.li className={cx('chat-work', current && 'is-current', failedNow && 'has-problems')} initial={enterFrom(mode)} animate={{ opacity: 1, y: 0 }} transition={GLIDE}>
      <button type="button" className="chat-work__line" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={cx('chat-work__icon', current && 'fx-spin')} aria-hidden>
          {failedNow ? <CircleX /> : <Wrench />}
        </span>
        <span className="chat-work__label">{current ? <Thinking>{last.label}</Thinking> : last.label}</span>
        <span className="chat-work__count num">
          {text}
          {problems > 0 ? `, ${problems} with a problem` : ''}
        </span>
        <ChevronDown className={cx('chev', open && 'is-open')} aria-hidden />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.ol
            key="steps"
            className="steps steps--quiet"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={SPRING}
          >
            {steps.map((s) => (
              <StepItem key={s.seq} step={s} isOpen={openSteps.has(s.seq)} current={current && s.seq === last.seq} onToggle={toggleStep} />
            ))}
          </motion.ol>
        ) : null}
      </AnimatePresence>
    </motion.li>
  );
}

/**
 * The run as a conversation: the owner's messages on the right, the agent's replies on the left with its portrait,
 * the tool work folded into quiet lines, and the answer (or how it ended) as the last message.
 */
function ChatThread({
  run,
  agent,
  steps,
  hidden,
  busy,
  ended,
  answerLabel,
}: {
  run: Run;
  agent?: AgentDef;
  steps: RunStep[];
  hidden: number;
  busy: boolean;
  ended: RunStatus | null;
  answerLabel: string;
}) {
  // The steps present when the list first fills are history: the newest few rise in, older ones just sit
  // there (a long run never starts hundreds of springs). Later steps are arrivals and slide in.
  const [fixed, setFixed] = useState<StepAnchor | null>(null);
  const anchor = fixed ?? stepAnchor(steps);
  useEffect(() => {
    if (fixed === null && steps.length) setFixed(stepAnchor(steps));
  }, [fixed, steps]);
  const entries = useMemo(
    () =>
      chatEntries(
        { id: run.id, prompt: run.prompt, origin: run.origin, createdAt: run.createdAt, startedAt: run.startedAt, summary: run.summary, status: run.status },
        steps,
        hidden,
      ),
    [run.id, run.prompt, run.origin, run.createdAt, run.startedAt, run.summary, run.status, steps, hidden],
  );
  const name = agent?.name ?? run.agentId;
  const modeOf = (seq: number): StepMode => (anchor ? stepMode(seq, anchor) : 'arrive');
  const lastEntry = entries[entries.length - 1];
  return (
    <ol className="chat" aria-label={`Conversation with ${name}`}>
      {entries.map((e) => {
        switch (e.t) {
          case 'opening':
            return <OwnerMessage key={e.key} who={e.who} mine={e.mine} text={e.text} at={e.at} mode="none" />;
          case 'owner':
            return <OwnerMessage key={e.key} who="You" mine text={e.text} at={e.at} mode={modeOf(e.seq)} />;
          case 'dashed':
            return (
              <li key={e.key} className="ss-note">
                {e.text}
                <time dateTime={e.at}>{clockTime(e.at)}</time>
              </li>
            );
          case 'agent':
            return <AgentMessage key={e.key} agent={agent} name={name} text={e.text} at={e.at} mode={modeOf(e.seq)} />;
          case 'work':
            return <WorkEntry key={e.key} steps={e.steps} current={busy && e === lastEntry} mode={modeOf(e.seq)} />;
          default:
            return null;
        }
      })}
      {busy && lastEntry?.t !== 'work' ? (
        <li className="chat-row chat-row--agent chat-typing">
          <AgentFace agent={agent} />
          <span className="chat-typing__text">
            <Thinking>{run.status === 'queued' ? `${name} is waiting for a free slot` : `${name} is working`}</Thinking>
          </span>
        </li>
      ) : null}
      <Outcome run={run} agent={agent} ended={ended} label={answerLabel} />
    </ol>
  );
}

// ---------------------------------------------------------------- skills, files

/**
 * "Loaded for this run", always in view: the skills and MCP servers the Skill Router handed this run, against every
 * skill and server installed on this computer (shared/routing.ts). The thin bar is the share loaded; it is meant to look tiny.
 * The full picked-versus-used comparison stays under "About this run".
 */
function RunLoad({ run, agent }: { run: Run; agent?: AgentDef }) {
  const stats = useDashed((s) => s.stats);
  if (!run.pick) return null;
  const installed = { skills: stats?.skills ?? 0, mcpServers: stats?.mcpServers ?? 0 };
  const load = runLoad(run, installed, agent?.skillMode);
  const used = new Set(run.skillsUsed ?? []);
  const chips = [
    ...(load.allSkills ? [] : [...new Set(run.pick.skills)].map((id) => ({ id, mcp: false }))),
    ...[...new Set(run.pick.mcpServers)].map((id) => ({ id, mcp: true })),
  ];
  const MAX = 8;
  const more = chips.length - MAX;
  const of = installedLabel(installed);
  return (
    <section className="rd-load" aria-label="Loaded for this run">
      <div className="rd-load__head">
        <span className="rd-load__label">Loaded for this run</span>
        <span className="rd-load__count">
          <strong>{loadLabel(load)}</strong>
          {of ? ` ${of}` : ''}
        </span>
      </div>
      {load.installed ? (
        <span className="rd-load__bar" aria-hidden>
          <span style={{ width: `${Math.max(0.8, load.share * 100)}%` }} />
        </span>
      ) : null}
      {chips.length || load.allSkills ? (
        <div className="chips rd-load__chips">
          {load.allSkills ? <Pill tone="neutral">Every skill (All skills mode)</Pill> : null}
          {chips.slice(0, MAX).map((c) => (
            <span key={`${c.mcp ? 'm' : 's'}:${c.id}`} title={run.pick.reasons?.[c.id] ?? (c.mcp ? 'MCP server' : 'Skill')}>
              <Pill tone={c.mcp ? 'accent' : used.has(c.id) ? 'mint' : 'neutral'} icon={!c.mcp && used.has(c.id) ? Check : undefined}>
                {c.id}
              </Pill>
            </span>
          ))}
          {more > 0 ? <span className="meta-note">and {more} more under About this run</span> : null}
        </div>
      ) : null}
      <p className="rd-load__note">
        {METHOD_LABEL[run.pick.method]}. {load.allSkills ? 'This agent is set to All skills, so every skill is offered.' : 'Only these were handed to the run; a tick means the agent used it.'}
      </p>
    </section>
  );
}

/** "Project notes included: Widgets, 1,240 characters": says out loud that the owner's notes went into this run's prompt. */
function ProjectNotesLine({ run }: { run: Run }) {
  const n = run.projectNotes;
  if (!n) return null;
  return (
    <p className="rd-load__note rd-notes-line" data-project-notes>
      Project notes included: {n.projects.length ? n.projects.join(', ') : 'a project'}, {n.chars.toLocaleString('en-AU')} characters.
    </p>
  );
}

function SkillsCompare({ run }: { run: Run }) {
  const picked = run.pick?.skills ?? [];
  const used = run.skillsUsed ?? [];
  const usedSet = new Set(used);
  const pickedSet = new Set(picked);
  const servers = run.pick?.mcpServers ?? [];
  return (
    <section className="dsection">
      <h3 className="dsection__title">Skills</h3>
      <div className="skills-cmp">
        <div>
          <div className="skills-cmp__label">
            Skills picked {run.pick?.method ? <span className="meta-note">{METHOD_LABEL[run.pick.method]}</span> : null}
          </div>
          <div className="chips">
            {picked.length ? (
              picked.map((id) => (
                <span key={id} title={run.pick.reasons?.[id] ?? undefined}>
                  <Pill tone={usedSet.has(id) ? 'mint' : 'neutral'} icon={usedSet.has(id) ? Check : undefined}>
                    {id}
                  </Pill>
                </span>
              ))
            ) : (
              <span className="meta-note">None</span>
            )}
          </div>
        </div>
        <div>
          <div className="skills-cmp__label">Skills used</div>
          <div className="chips">
            {used.length ? (
              used.map((id) => (
                <span key={id} title={pickedSet.has(id) ? 'Picked and used' : 'Used without being picked'}>
                  <Pill tone={pickedSet.has(id) ? 'mint' : 'iris'}>{id}</Pill>
                </span>
              ))
            ) : (
              <span className="meta-note">{isLive(run) ? 'None yet' : 'None'}</span>
            )}
          </div>
        </div>
        {servers.length ? (
          <div>
            <div className="skills-cmp__label">MCP servers</div>
            <div className="chips">
              {servers.map((n) => (
                <Pill key={n} tone="accent">
                  {n}
                </Pill>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

async function revealFile(runId: string, name: string): Promise<void> {
  try {
    await api.post(path(ROUTES.runFileReveal, { id: runId, name }));
    useDashed.getState().toast('info', `Showing ${name} in ${fileManagerName()}.`);
  } catch (err) {
    useDashed.getState().toast('error', `Could not show ${name} in its folder. ${errorText(err)}`);
  }
}

/** A text file the agent wrote, opened inside the drawer and rendered like a message, with the file actions on top. */
function FileReader({ run, name, content }: { run: Run; name: string; content: string }) {
  const readable = isReadableFile(name);
  return (
    <motion.div className="file-reader" initial={motionReduced() ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={SPRING}>
      <div className="file-reader__bar">
        <span className="file-reader__name">{readable ? 'Shown here for reading. The file itself is unchanged.' : 'The raw text of this file.'}</span>
        <span className="file-reader__tools">
          {content ? (
            <button type="button" className="link-btn" onClick={() => void copyText(content, `The text of ${name} is copied.`)}>
              <Copy aria-hidden />
              Copy text
            </button>
          ) : null}
          <button type="button" className="link-btn" onClick={() => void revealFile(run.id, name)}>
            <FolderOpen aria-hidden />
            {showInFileManager()}
          </button>
        </span>
      </div>
      {!content ? (
        <p className="file-reader__empty">This file is empty.</p>
      ) : readable ? (
        <div className="file-reader__body">
          <Markdown className="md--read" text={content} />
        </div>
      ) : (
        <pre className="file-view">{content}</pre>
      )}
    </motion.div>
  );
}

/**
 * Files the agent wrote. A .md or .txt file opens inside the drawer, rendered the same readable way as the
 * conversation; other files show their raw text. Each one can also be shown in your file manager (Explorer, Finder).
 */
/** One attached file: an icon, or for an image a small thumbnail from the raw route (a same-origin GET, so the cookie is enough). */
function AttachedRow({ file }: { file: RunAttachment }) {
  const [broken, setBroken] = useState(false);
  const Icon = ICONS[kindIcon(file.kind, file.name)];
  return (
    <li className="attached__item">
      {file.kind === 'image' && !broken ? (
        <img className="attached__thumb" src={path(ROUTES.uploadsRaw, { id: file.id })} alt="" loading="lazy" onError={() => setBroken(true)} />
      ) : (
        <span className="attached__icon">
          <Icon aria-hidden />
        </span>
      )}
      <span className="attached__name" title={file.path}>
        {file.name}
      </span>
      <span className="attached__size num">{sizeLabel(file.size)}</span>
    </li>
  );
}

function AttachedSection({ run }: { run: Run }) {
  const files = run.attachments ?? [];
  return (
    <section className="dsection">
      <h3 className="dsection__title">
        Attached <span className="dsection__count num">{files.length}</span>
      </h3>
      <ul className="attached" aria-label="Attached files">
        {files.map((f) => (
          <AttachedRow key={f.path} file={f} />
        ))}
      </ul>
    </section>
  );
}

function FilesSection({ run }: { run: Run }) {
  const [openName, setOpenName] = useState<string>();
  const [contents, setContents] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<string>();
  const show = async (name: string) => {
    if (openName === name) {
      setOpenName(undefined);
      return;
    }
    setOpenName(name);
    if (contents[name] !== undefined) return;
    setLoading(name);
    try {
      const res = await api.get<{ name: string; content: string }>(path(ROUTES.runFile, { id: run.id, name }));
      setContents((c) => ({ ...c, [name]: res?.content ?? '' }));
    } catch (err) {
      setOpenName(undefined);
      useDashed.getState().toast('error', `Could not open ${name}. ${errorText(err)}`);
    } finally {
      setLoading(undefined);
    }
  };
  return (
    <section className="dsection">
      <h3 className="dsection__title">
        Files written <span className="dsection__count num">{run.files.length}</span>
      </h3>
      <ul className="files">
        {run.files.map((name) => {
          const isOpen = openName === name && contents[name] !== undefined;
          const readable = isReadableFile(name);
          return (
            <li key={name} className={cx('file-item', isOpen && 'is-open')}>
              <button type="button" className="file-row" aria-expanded={isOpen} onClick={() => void show(name)}>
                {readable ? <BookOpen aria-hidden /> : <FileText aria-hidden />}
                <span className="mono">{name}</span>
                <span className="file-row__hint">{isOpen ? 'Close' : readable ? 'Read here' : 'Show text'}</span>
                {loading === name ? <span className="spinner" aria-hidden /> : <ChevronDown className={cx('chev', isOpen && 'is-open')} aria-hidden />}
              </button>
              {isOpen ? <FileReader run={run} name={name} content={contents[name] ?? ''} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- follow-up (footer)

function FollowUp({ run }: { run: Run }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const attach = useAttach();
  const live = isLive(run);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || sending || live || attach.busy) return;
    setSending(true);
    try {
      const body: RunFollowUpRequest = { text: t };
      if (attach.field) body.attachments = attach.field;
      const next = await api.post<Run>(path(ROUTES.runFollowUp, { id: run.id }), body);
      rememberRun(next);
      setText('');
      attach.reset();
      field.current?.focus();
      useDashed.getState().toast('success', 'Follow-up sent.');
      if (next?.id && next.id !== run.id) useDashed.getState().selectRun(next.id);
    } catch (err) {
      useDashed.getState().toast('error', `The follow-up was not sent. ${errorText(err)}`);
    } finally {
      setSending(false);
    }
  };
  return (
    <AttachDrop attach={attach} className="followup-wrap">
      <AttachChips attach={attach} />
      <form className="followup" onSubmit={submit}>
        <AttachButton attach={attach} />
        <input
          ref={field}
          className="input"
          value={text}
          maxLength={8000}
          placeholder={live ? 'You can ask a follow-up when this run finishes' : 'Ask a follow-up'}
          aria-label="Ask a follow-up"
          disabled={live}
          readOnly={sending}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" variant="accent" icon={Send} loading={sending} disabled={live || !text.trim() || attach.busy} title={attach.busy ? BUSY_TITLE : undefined}>
          Send
        </Button>
      </form>
    </AttachDrop>
  );
}

/**
 * The message box of a keep-working session. It stays enabled while the session is open: while a turn runs your
 * message joins the next turn, and on an idle or parked session it starts the next turn now.
 */
function SessionMessage({ run, agent }: { run: Run; agent?: AgentDef }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const attach = useAttach();
  const busy = isBusy(run);
  const pending = run.pendingMessages ?? 0;
  const asking = run.status === 'idle' && !!run.waitingForOwner;
  const name = agent?.name ?? 'The agent';
  const submit = async () => {
    const t = text.trim();
    if (!t || sending || attach.busy) return;
    setSending(true);
    const ok = await sendMessage(run.id, t, attach.field);
    setSending(false);
    if (ok) {
      setText('');
      attach.reset();
      field.current?.focus();
    }
  };
  return (
    <AttachDrop attach={attach} className="ss-message-drop">
    <form
      className="ss-message"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {asking ? (
        <div className="ss-question" role="group" aria-label={`${name} is waiting for your reply`}>
          <p className="ss-question__label">{name} asked</p>
          <Markdown className="md--read ss-question__md" text={run.waitingForOwner ?? ""} />
        </div>
      ) : null}
      <AttachChips attach={attach} />
      <div className="ss-message__row">
        <AttachButton attach={attach} />
        <textarea
          ref={field}
          className="textarea"
          rows={2}
          value={text}
          maxLength={8000}
          placeholder={asking ? `Reply to ${name}` : `Message ${name}`}
          aria-label={asking ? `Reply to ${name}` : `Message ${name}`}
          readOnly={sending}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <Button type="submit" variant="accent" icon={Send} loading={sending} disabled={!text.trim() || attach.busy} title={attach.busy ? BUSY_TITLE : undefined}>
          Send
        </Button>
      </div>
      <p className="ss-hint" aria-live="polite">
        <span>{busy ? 'Your message joins its next turn.' : 'Sending starts its next turn now.'}</span>
        {pending > 0 ? (
          <span>
            <span className="num">{pending}</span> {pending === 1 ? 'message is' : 'messages are'} waiting for the next turn.
          </span>
        ) : null}
      </p>
    </form>
    </AttachDrop>
  );
}

// ---------------------------------------------------------------- drawer

function RunBody({ run, agent }: { run: Run; agent?: AgentDef }) {
  const live = useRunSteps(run.id);
  // Until this run's steps first arrive, the conversation shows glass skeleton rows instead of an empty thread.
  const stepsLoaded = useDashed((s) => s.steps[run.id] !== undefined);
  const keep = isKeepSession(run);
  // A long session keeps only its newest 400 steps live: "Earlier turns" fetches the rest on request.
  const { steps, hidden, loading: loadingEarlier, loadEarlier } = useEarlierSteps(run.id, live, run.stepCount ?? 0);
  const needs = useDashed((s) => s.needs);
  const pending = useMemo(() => needs.filter((n) => n.status === 'pending' && n.runId === run.id), [needs, run.id]);
  const pendingDiff = pending.find((n) => n.kind === 'diff');
  const showChanges = !!(run.diffStat || run.worktree || pendingDiff);
  // Celebrate only a finish the bus announced for this run while the drawer is open: never on opening an
  // old run, a reconnect, a fresh snapshot or a long hidden tab, and never for the Preview.
  const [endKind, setEndKind] = useState<RunEndKind | null>(null);
  useFxEvent((env) => {
    if (env.preview) return;
    const e = env.event;
    if (e.type === 'run.done' && e.runId === run.id) setEndKind('done');
    else if (e.type === 'run.failed' && e.runId === run.id) setEndKind('failed');
  });
  // A run that is live again (a restart) starts clean. Set while rendering, so there is no stale frame.
  if (endKind !== null && isLive(run)) setEndKind(null);
  const ended = endedFor(endKind, run.status);

  // Deciding from a callout removes the focused button. Hand focus to the next callout, else to the
  // drawer itself, so the screen reader keeps its place and Tab stays inside the modal.
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingIds = useMemo(() => pending.map((n) => n.id), [pending]);
  const lastIds = useRef(pendingIds);
  useEffect(() => {
    const prev = lastIds.current;
    lastIds.current = pendingIds;
    const active = document.activeElement;
    const target = focusAfterRemoval(prev, pendingIds, !active || active === document.body);
    if (!target) return;
    const root = rootRef.current;
    if (!root) return;
    const next = target === 'callout' ? root.querySelector<HTMLElement>('.rd-pending button:not([disabled]), .changes-decide button:not([disabled])') : null;
    (next ?? root.closest<HTMLElement>('[role="dialog"]'))?.focus({ preventScroll: true });
  }, [pendingIds]);
  return (
    <div className="rd" ref={rootRef}>
      {keep ? <SessionTabs run={run} /> : null}
      {keep ? <SessionHeader run={run} agent={agent} /> : null}
      {run.status === 'parked' ? <ParkedBanner run={run} /> : null}
      <RunNow run={run} steps={steps} />
      <RunToolbar run={run} />
      {pending
        .filter((n) => n.kind !== 'diff')
        .map((n) => (
          <PendingCallout key={n.id} need={n} />
        ))}
      <RunLoad run={run} agent={agent} />
      <ProjectNotesLine run={run} />
      <JobsBoard runId={run.id} />
      <section className="dsection rd-chat">
        <h3 className="fx-sr">Conversation</h3>
        {hidden > 0 && stepsLoaded ? (
          <div className="ss-earlier">
            <Button variant="quiet" loading={loadingEarlier} onClick={loadEarlier}>
              {keep ? 'Earlier turns' : 'Earlier steps'} ({hidden})
            </Button>
          </div>
        ) : null}
        {!stepsLoaded && (run.stepCount ?? 1) > 0 ? (
          <SkelRows n={5} label="Loading the steps of this run" />
        ) : (
        <ChatThread
          run={run}
          agent={agent}
          steps={steps}
          hidden={hidden}
          busy={isBusy(run) || run.status === 'queued'}
          ended={ended}
          answerLabel={keep ? (run.goalDoneAt ? 'Reported done' : 'Latest answer') : 'Answer'}
        />
        )}
      </section>
      {showChanges ? <ChangesSection run={run} pending={pendingDiff} /> : null}
      {run.attachments?.length ? <AttachedSection run={run} /> : null}
      {run.files?.length ? <FilesSection run={run} /> : null}
      <AboutRun run={run} agent={agent} />
    </div>
  );
}

function RunMissing() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 6000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="dsection__empty">
      {late ? 'This run is not in the recent list any more. Open the Runs view to find older runs.' : <SkelRows n={3} label="Loading this run" />}
    </div>
  );
}

export default function RunDrawer() {
  const selected = useDashed((s) => s.selectedRunId);
  const selectRun = useDashed((s) => s.selectRun);
  const runId = useLastDefined(selected);
  const run = useDashed((s) => (runId ? s.runs.find((r) => r.id === runId) : undefined));
  const agents = useAgentMap();
  const agent = run ? agents[run.agentId] : undefined;
  const close = useCallback(() => selectRun(undefined), [selectRun]);
  return (
    <Drawer
      open={!!selected}
      onClose={close}
      width={760}
      icon={<AgentAvatar agent={agent} size={40} state={runFigureState(run)} />}
      title={
        <span className="dtitle">
          <span className="dtitle__name">{run?.title ?? 'Run'}</span>
          <span className="dtitle__sub">
            {agent?.name ?? run?.agentId ?? ''}
            {run ? ` · ${clockTime(run.startedAt ?? run.createdAt)}` : ''}
          </span>
        </span>
      }
      actions={
        run ? (
          <PopOnChange k={run.status} scope={run.id}>
            <Pill tone={runStatusTone(run)} dot>
              {runStatusLabel(run)}
            </Pill>
          </PopOnChange>
        ) : null
      }
      footer={run ? isKeepSession(run) && isLive(run) ? <SessionMessage key={run.id} run={run} agent={agent} /> : <FollowUp key={run.id} run={run} /> : undefined}
    >
      {run ? <RunBody key={run.id} run={run} agent={agent} /> : <RunMissing />}
    </Drawer>
  );
}
