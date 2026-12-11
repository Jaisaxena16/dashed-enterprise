// The first-run welcome: one white stage card on the flat page colour, five calm steps, one idea (the handshake between
// Dashed and your Claude Code). It shows when Settings has welcomeDone false, after the lock screen has passed, and
// Settings can run it again. Nothing in it is required: "Skip the welcome" is always there, and the last step hands the
// stage card back to the app by shrinking it into the Dashed mark at the top left.
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { AnimatePresence, animate, motion, type Variants } from 'motion/react';
import { saveSettings } from '../hooks.ts';
import { useMotionReduced } from '../fx/prefs.ts';
import { useDashed } from '../store.ts';
import { Button, useFocusTrap } from '../ui/kit.tsx';
import { StepConnect, StepDone, StepFolders, StepFound, StepOptional } from './steps.tsx';
import { useCatalogue, useConnection } from './useWelcomeData.ts';
import { setWelcomeOpen, takeFocusTarget, useWelcomeRequest } from './welcomeOpen.ts';
import { INITIAL_WELCOME, SAVE_FAILED, STEP_COUNT, canContinue, canGoBack, dismissedAfter, enterAction, escapeAction, isLastStep, railFill, stepCounter, welcomeReducer, welcomeVisible, type Direction } from './welcomeLogic.ts';
import './welcome.css';

const SPRING_IN = { type: 'spring', stiffness: 380, damping: 32 } as const;

/** Next enters from +24 px, back from -24 px; the step leaving goes the other way, and faster. Only transform, opacity and filter move. */
function stepVariants(reduced: boolean): Variants {
  if (reduced) {
    return {
      enter: { opacity: 0 },
      center: { opacity: 1, transition: { duration: 0.2 } },
      exit: { opacity: 0, transition: { duration: 0.12 } },
    };
  }
  return {
    enter: (d: Direction) => ({ opacity: 0, x: d * 24, filter: 'blur(6px)' }),
    center: { opacity: 1, x: 0, filter: 'blur(0px)', transition: SPRING_IN },
    exit: (d: Direction) => ({ opacity: 0, x: d * -24, filter: 'blur(4px)', transition: { duration: 0.14, ease: [0.4, 0, 1, 1] } }),
  };
}

/** The place the stage card shrinks into: the Dashed mark in the top bar (desktop) or the phone top bar. */
function markRect(): DOMRect | undefined {
  const el = document.querySelector<HTMLElement>('.tb-brand__mark, .ptb-brand__mark');
  const r = el?.getBoundingClientRect();
  return r && r.width > 0 ? r : undefined;
}

/** A motion animation as a promise (its own thenable takes callbacks, not the Promise shape). */
const done = (c: { then: (resolve: () => void) => unknown }): Promise<void> => new Promise<void>((resolve) => void c.then(() => resolve()));

/**
 * The goodbye. The content fades, the stage card shrinks and slides into the Dashed mark (a FLIP: transform only), the page
 * colour thins out so the app shows through, and the mark gives one small pulse where the card landed. Under reduced motion the
 * whole layer just fades.
 */
async function playExit(layer: HTMLElement, backdrop: HTMLElement, card: HTMLElement, content: HTMLElement | null, ink: HTMLElement | null, reduced: boolean): Promise<void> {
  if (reduced) {
    await done(animate(layer, { opacity: 0 }, { duration: 0.25 }));
    return;
  }
  const to = markRect();
  const from = card.getBoundingClientRect();
  const tx = (to ? to.left + to.width / 2 : 40) - (from.left + from.width / 2);
  const ty = (to ? to.top + to.height / 2 : 40) - (from.top + from.height / 2);
  const sx = (to?.width ?? 32) / from.width;
  const sy = (to?.height ?? 32) / from.height;
  const run: Promise<void>[] = [];
  if (content) run.push(done(animate(content, { opacity: 0 }, { duration: 0.16, ease: 'easeOut' })));
  run.push(done(animate(card, { x: tx, y: ty, scaleX: sx, scaleY: sy }, { duration: 0.62, ease: [0.65, 0, 0.2, 1], delay: 0.08 })));
  // The card turns to ink by an overlaid layer whose opacity animates (only transform, opacity and filter ever move).
  if (ink) run.push(done(animate(ink, { opacity: 1 }, { duration: 0.4, delay: 0.2 })));
  run.push(done(animate(card, { opacity: [1, 1, 0] }, { duration: 0.62, delay: 0.08, times: [0, 0.78, 1] })));
  run.push(done(animate(backdrop, { opacity: 0 }, { duration: 0.5, delay: 0.14, ease: 'easeOut' })));
  await Promise.all(run);
  const mark = document.querySelector<HTMLElement>('.tb-brand__mark, .ptb-brand__mark');
  if (mark) void animate(mark, { scale: [1, 1.16, 1] }, { duration: 0.42, ease: [0.22, 1, 0.36, 1] });
  await done(animate(layer, { opacity: 0 }, { duration: 0.12 }));
}

function Welcome({ onLeaving, onClosed }: { onLeaving: () => void; onClosed: (dismiss: boolean) => void }) {
  const reduced = useMotionReduced();
  const [state, dispatch] = useReducer(welcomeReducer, INITIAL_WELCOME);
  const conn = useConnection(reduced);
  const catalogue = useCatalogue();
  const [foldersBusy, setFoldersBusy] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const ink = useRef<HTMLSpanElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const card = useFocusTrap<HTMLDivElement>(true);
  const { step, direction } = state;
  const busy = { folders: foldersBusy, finishing };
  const last = isLastStep(step);

  /** Plays the goodbye. dismiss closes the welcome for this browser session only (the setting stays false). */
  const leave = useCallback(
    async (dismiss: boolean) => {
      onLeaving();
      const l = layer.current;
      const b = backdrop.current;
      const c = card.current;
      try {
        if (l && b && c) await playExit(l, b, c, content.current, ink.current, reduced);
      } catch {
        /* a failed animation must never keep the welcome on screen */
      }
      onClosed(dismiss);
    },
    [onLeaving, onClosed, reduced, card],
  );

  const finish = useCallback(async () => {
    if (finishing) return;
    setFinishing(true);
    setSaveFailed(false);
    // Saved first: if the save fails the person is told, in the footer, and stays here with a way to carry on. Nothing half done.
    const saved = await saveSettings({ welcomeDone: true });
    if (!saved) {
      setFinishing(false);
      setSaveFailed(true);
      return;
    }
    await leave(false);
  }, [finishing, leave]);

  const continueWithoutSaving = useCallback(async () => {
    if (finishing) return;
    setFinishing(true);
    setSaveFailed(false);
    await leave(true);
  }, [finishing, leave]);

  const next = useCallback(() => {
    if (!canContinue(step, busy)) return;
    if (last) void finish();
    else dispatch({ type: 'next' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, foldersBusy, finishing, last, finish]);
  const back = useCallback(() => {
    if (canGoBack(step, busy)) dispatch({ type: 'back' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, finishing]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (finishing || e.nativeEvent.isComposing) return;
    const el = e.target as HTMLElement;
    if (e.key === 'Escape') {
      // Esc in a text field belongs to the field (it clears or leaves it); it never takes the person back a step.
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) return;
      // Esc closes an open menu first (it belongs to the menu), and does nothing at all on step 1.
      if (el.closest('[aria-expanded="true"], [role="listbox"]')) return;
      if (escapeAction(step) === 'back') {
        e.preventDefault();
        back();
      }
      return;
    }
    if (e.key === 'Enter') {
      const act = enterAction({ tag: el.tagName, role: el.getAttribute('role') ?? undefined, editable: el.isContentEditable }, { ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, shift: e.shiftKey });
      if (act === 'continue') {
        e.preventDefault();
        next();
      }
    }
  };

  const variants = stepVariants(reduced);
  return (
    <div className="wl-layer" ref={layer}>
      <div className="wl-backdrop" ref={backdrop} aria-hidden />
      <motion.div
        ref={card}
        className="wl-card"
        role="dialog"
        aria-modal="true"
        aria-label="Welcome to Dashed"
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 18, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={reduced ? { duration: 0.25 } : { ...SPRING_IN, opacity: { duration: 0.3 } }}
        onKeyDown={onKeyDown}
      >
        <span className="wl-ink" ref={ink} aria-hidden />
        <div className="wl-inner" ref={content}>
          <header className="wl-top">
            <div className="wl-rail" role="progressbar" aria-label="Welcome progress" aria-valuemin={1} aria-valuemax={STEP_COUNT} aria-valuenow={step + 1} aria-valuetext={stepCounter(step)}>
              {railFill(step).map((on, i) => (
                <span className="wl-seg" key={i}>
                  <motion.span
                    className="wl-seg__fill"
                    initial={false}
                    animate={reduced ? { opacity: on ? 1 : 0, scaleX: 1 } : { opacity: 1, scaleX: on ? 1 : 0 }}
                    transition={reduced ? { duration: 0.2 } : { type: 'spring', stiffness: 300, damping: 30 }}
                  />
                </span>
              ))}
            </div>
            <span className="wl-counter mono" aria-hidden>
              {stepCounter(step)}
            </span>
          </header>

          <div className="wl-stage">
            <AnimatePresence mode="popLayout" custom={direction} initial={false}>
              <motion.div key={step} className="wl-step" custom={direction} variants={variants} initial="enter" animate="center" exit="exit">
                {step === 0 ? <StepConnect conn={conn} reduced={reduced} onSeeFound={() => dispatch({ type: 'next' })} /> : null}
                {step === 1 ? <StepFound info={conn.info} catalogue={catalogue} reduced={reduced} /> : null}
                {step === 2 ? <StepFolders onBusy={setFoldersBusy} /> : null}
                {step === 3 ? <StepOptional /> : null}
                {step === 4 ? <StepDone info={conn.info} onOpen={() => void finish()} busy={finishing} /> : null}
              </motion.div>
            </AnimatePresence>
          </div>

          {saveFailed ? (
            <div className="wl-failbar" role="alert">
              <p>{SAVE_FAILED}</p>
              <Button variant="secondary" onClick={() => void continueWithoutSaving()} disabled={finishing}>
                Continue without saving
              </Button>
            </div>
          ) : null}

          <footer className="wl-foot">
            <div className="wl-foot__left">
              {last ? null : (
                <Button variant="ghost" onClick={() => void finish()} disabled={finishing}>
                  Skip the welcome
                </Button>
              )}
            </div>
            <div className="wl-foot__right">
              {step > 0 ? (
                <Button variant="ghost" onClick={back} disabled={!canGoBack(step, busy)}>
                  Back
                </Button>
              ) : null}
              {last ? null : (
                <Button variant="primary" onClick={next} disabled={!canContinue(step, busy)}>
                  Continue
                </Button>
              )}
            </div>
          </footer>
        </div>
      </motion.div>
    </div>
  );
}

/**
 * Mounts the welcome when Settings says welcomeDone is false, and keeps it mounted while it plays its goodbye (the setting
 * flips to true the moment the finish is saved, long before the card has landed in the mark). "Continue without saving" closes
 * it for this browser session only. Whatever had focus before it opened gets focus back when it closes.
 */
export default function WelcomeHost() {
  const done = useDashed((s) => s.settings?.welcomeDone);
  const request = useWelcomeRequest();
  const [latched, setLatched] = useState(done === false);
  const [dismissed, setDismissed] = useState(false);
  const open = welcomeVisible(done, latched, dismissed);
  const restore = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  // Captured while rendering the frame that first shows the welcome: its own focus trap has not moved focus yet.
  if (open && !wasOpen.current) {
    const a = typeof document !== 'undefined' ? document.activeElement : null;
    const remembered = takeFocusTarget();
    restore.current = a instanceof HTMLElement && a !== document.body ? a : remembered;
  }
  wasOpen.current = open;
  useEffect(() => {
    setDismissed((d) => dismissedAfter(done, d));
    if (done === false) setLatched(true);
  }, [done]);
  // "Run the welcome again" asks even when the setting already reads false (after a session dismissal).
  const firstRequest = useRef(request);
  useEffect(() => {
    if (request === firstRequest.current) return;
    setDismissed(false);
    setLatched(true);
  }, [request]);
  useEffect(() => {
    setWelcomeOpen(open);
    return () => setWelcomeOpen(false);
  }, [open]);
  const leaving = useCallback(() => setWelcomeOpen(false), []);
  const closed = useCallback((dismiss: boolean) => {
    setLatched(false);
    if (dismiss) setDismissed(true);
    const back = restore.current;
    requestAnimationFrame(() => {
      if (back && back.isConnected) back.focus({ preventScroll: true });
    });
  }, []);
  return open ? <Welcome onLeaving={leaving} onClosed={closed} /> : null;
}
