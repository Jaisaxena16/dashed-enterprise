// The Preview banner and sample task card shown while "Preview animations" plays.
// The bar says plainly that this is a sample and has a Stop button (Escape stops too, unless a dialog or the
// command bar is open and needs that Escape). The Stop button takes focus when the Preview starts and focus goes
// back where it was when it ends. The sample card floats bottom-left and walks through the same lifecycle as the timeline in preview.ts,
// using the motion tokens: it materialises, the agent avatar pops on with a ring in the agent's colour,
// a live ring turns while the agent works, the card knocks when it needs you, and a mint tick draws when
// it is done. The card is registered as anchor "preview:card" so relay orbs can leave from it.
import { useCallback, useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Square } from 'lucide-react';
import { studioColor } from '../../../shared/palette.ts';
import { useDashed } from '../store.ts';
import { AgentAvatar, Button, Pill, cx, type Tone } from '../ui/kit.tsx';
import { useFxAnchor } from './anchors.ts';
import { KNOCK_T, KNOCK_X, MATERIALISE, GLIDE, SNAP, FLOAT } from './motion.ts';
import { useMotionReduced } from './prefs.ts';
import { PREVIEW_TASK_ID, stopPreview, usePreviewActive, usePreviewCard, type PreviewCard, type PreviewStage } from './preview.ts';
import './preview.css';

const FOCUSABLE_SELECTOR = 'a[href], button, input, select, textarea, [tabindex]';

/** True when an open dialog or drawer should have this Escape. */
function dialogOpen(): boolean {
  if (typeof document === 'undefined') return false;
  return document.querySelector('[role="dialog"], [aria-modal="true"]') !== null;
}

export function PreviewBar() {
  const active = usePreviewActive();
  const stopRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);

  // Escape stops the Preview, from anywhere, while it plays, but never takes an Escape that another layer used.
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || dialogOpen()) return;
      stopPreview();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);

  // Focus: onto Stop when the Preview starts (the button that started it may be gone), back when it ends.
  useEffect(() => {
    if (!active) return undefined;
    const el = document.activeElement;
    returnTo.current = el instanceof HTMLElement && el !== document.body ? el : null;
    stopRef.current?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      const lost = !now || now === document.body || now === stopRef.current || !document.body.contains(now);
      const back = returnTo.current;
      returnTo.current = null;
      // Only move focus when it was left on Stop or dropped; never pull it away from what the user moved to.
      if (!lost) return;
      const target = back && back.isConnected ? back : document.querySelector<HTMLElement>('main');
      if (!target) return;
      if (!target.matches(FOCUSABLE_SELECTOR)) target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    };
  }, [active]);

  return (
    <>
      {/* A live region that exists before its text does, so the start is announced reliably. */}
      <span className="pv-live" role="status" aria-live="polite">
        {active ? 'Animation preview started. This is a sample. Press Escape or the Stop button to end it.' : ''}
      </span>
      <AnimatePresence>
        {active ? (
          <div className="pv-bar-wrap" key="bar">
            <motion.div
              className="pv-bar"
              role="region"
              aria-label="Animation preview"
              initial={{ opacity: 0, y: -14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1, transition: GLIDE }}
              exit={{ opacity: 0, y: -10, transition: { duration: 0.14, ease: [0.4, 0, 1, 1] } }}
            >
              <span className="pv-bar__dot" aria-hidden />
              <span className="pv-bar__text">Preview: a sample, nothing here is real work</span>
              <Button ref={stopRef} size="sm" variant="primary" icon={Square} onClick={stopPreview} aria-keyshortcuts="Escape" title="Stop the preview (Escape)">
                Stop
              </Button>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
      <SampleCard />
    </>
  );
}

// ---------------------------------------------------------------- the sample task card

const STAGE_TONE: Record<PreviewStage, Tone> = {
  created: 'neutral',
  moved: 'azure',
  assigned: 'azure',
  working: 'azure',
  needs_you: 'amber',
  done: 'mint',
};

const STAGE_WORD: Record<PreviewStage, string> = {
  created: 'Not started',
  moved: 'In progress',
  assigned: 'In progress',
  working: 'Working',
  needs_you: 'Needs you',
  done: 'Done',
};

function sentence(stage: PreviewStage, who: string, label?: string): string {
  switch (stage) {
    case 'created':
      return 'A new task has arrived.';
    case 'moved':
      return 'The task moved to In Progress.';
    case 'assigned':
      return `${who} is picking this up.`;
    case 'working':
      return label ? `${who}: ${label}.` : `${who} is working on it.`;
    case 'needs_you':
      return `${who} is waiting for your approval.`;
    case 'done':
      return `${who} finished this task.`;
  }
}

function SampleCard() {
  const active = usePreviewActive();
  const card = usePreviewCard();
  return <AnimatePresence>{active && card ? <CardBody key="card" card={card} /> : null}</AnimatePresence>;
}

function CardBody({ card }: { card: PreviewCard }) {
  const reduced = useMotionReduced();
  const agent = useDashed((s) => (card.agentId ? s.agents.find((a) => a.id === card.agentId) : undefined));
  const anchorCard = useFxAnchor<HTMLDivElement>('preview:card');
  const anchorTask = useFxAnchor<HTMLDivElement>(`task:${PREVIEW_TASK_ID}`);
  const ref = useCallback(
    (el: HTMLDivElement | null) => {
      const a = anchorCard(el);
      const b = anchorTask(el);
      return () => {
        if (typeof a === 'function') a();
        if (typeof b === 'function') b();
      };
    },
    [anchorCard, anchorTask],
  );

  const who = agent?.name ?? 'The agent';
  const color = studioColor(agent?.color ?? '#1D1D1F');
  const needs = card.stage === 'needs_you';
  const working = card.stage === 'working';
  const done = card.stage === 'done';
  const assigned = Boolean(card.agentId) && card.stage !== 'created' && card.stage !== 'moved';

  return (
    <motion.div
      ref={ref}
      className={cx('pv-card', needs && 'pv-card--needs', done && 'pv-card--done', reduced && 'pv-card--still')}
      initial={MATERIALISE.initial}
      animate={{ ...MATERIALISE.animate, x: needs && !reduced ? KNOCK_X : 0, transition: needs && !reduced ? { x: KNOCK_T, default: GLIDE } : GLIDE }}
      exit={{ opacity: 0, y: 10, scale: 0.97, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } }}
      aria-label="Sample task card"
      role="group"
    >
      <span className="pv-card__sweep" aria-hidden />
      <div className="pv-card__head">
        <div className="pv-card__who">
          <AnimatePresence initial={false}>
            {assigned ? (
              <motion.span
                key="avatar"
                className="pv-card__avatar"
                initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.4 }}
                animate={{ opacity: 1, scale: 1, transition: reduced ? { duration: 0.2 } : FLOAT }}
                style={{ ['--pv-c' as string]: color }}
              >
                <AgentAvatar agent={agent} size={34} />
                <motion.span
                  className="pv-card__ring"
                  initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 1.5 }}
                  animate={{ opacity: 1, scale: 1, transition: reduced ? { duration: 0.2 } : FLOAT }}
                />
                {working && !reduced ? <span className="pv-card__live" /> : null}
              </motion.span>
            ) : (
              <motion.span key="slot" className="pv-card__slot" initial={false} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: SNAP }} aria-hidden />
            )}
          </AnimatePresence>
        </div>
        <div className="pv-card__text">
          <div className="pv-card__title">{card.title}</div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={`${card.stage}:${card.label ?? ''}`}
              className="pv-card__line"
              initial={{ opacity: 0, y: reduced ? 0 : 5 }}
              animate={{ opacity: 1, y: 0, transition: SNAP }}
              exit={{ opacity: 0, transition: { duration: 0.08 } }}
            >
              {sentence(card.stage, who, card.label)}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
      <div className="pv-card__foot">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={card.stage}
            initial={{ opacity: 0, scale: reduced ? 1 : 0.8 }}
            animate={{ opacity: 1, scale: 1, transition: SNAP }}
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
          >
            <Pill tone={STAGE_TONE[card.stage]} dot={!done}>
              {STAGE_WORD[card.stage]}
            </Pill>
          </motion.span>
        </AnimatePresence>
        {done ? (
          <svg className="pv-card__tick" viewBox="0 0 24 24" width="26" height="26" aria-hidden focusable="false">
            <circle cx="12" cy="12" r="11" className="pv-card__tick-bg" />
            <motion.path
              d="M7 12.5l3.2 3.2L17 8.8"
              className="pv-card__tick-path"
              initial={{ pathLength: reduced ? 1 : 0, opacity: reduced ? 0 : 1 }}
              animate={{ pathLength: 1, opacity: 1, transition: { duration: reduced ? 0.2 : 0.36, ease: [0.22, 1, 0.36, 1] } }}
            />
          </svg>
        ) : null}
      </div>
    </motion.div>
  );
}
