// The five steps of the welcome. Each one is a heading (the thing focus moves to), one plain sentence and its own content.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, FolderPlus, RefreshCw, TerminalSquare, X } from 'lucide-react';
import type { ConnectionInfo } from '../../../shared/types.ts';
import { saveSettings } from '../hooks.ts';
import { examplePath, isAbsolutePath, isWindows } from '../platform.ts';
import { useDashed } from '../store.ts';
import { Button } from '../ui/kit.tsx';
import { NotionPanel } from '../panels/TaskListsPanel.tsx';
import { RequestFormChoice } from '../panels/RequestLink.tsx';
import { Handshake } from './Handshake.tsx';
import type { Catalogue, ConnectionState } from './useWelcomeData.ts';
import {
  MISSING_FOLDER,
  SIGN_IN_FIX,
  addFolder,
  checkAgainIn,
  checkAgainWords,
  connectFacts,
  connectView,
  foundColumns,
  landed,
  rollValue,
  ROLL_MS,
  SETUP_UNREAD,
  setupUnread,
  summarise,
  type FoundColumn,
} from './welcomeLogic.ts';

// ---------------------------------------------------------------- the frame every step shares

/** The heading takes focus when a step arrives, so a keyboard or screen reader user starts at the top of what is new. */
export function StepFrame({ heading, sentence, children, headingKey }: { heading: string; sentence: string; children?: ReactNode; headingKey?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <div className="wl-head">
        <h1 className="wl-title" tabIndex={-1} ref={ref} aria-live="polite">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={headingKey ?? heading} className="wl-title__text" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={{ type: 'spring', stiffness: 380, damping: 32 }}>
              {heading}
            </motion.span>
          </AnimatePresence>
        </h1>
        <p className="wl-sentence">{sentence}</p>
      </div>
      {children}
    </>
  );
}

// ---------------------------------------------------------------- 1. Claude Code, connected

/** One sentence of the fix, with the command set in mono. */
function FixLine({ text }: { text: string }) {
  const i = text.indexOf('claude');
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <code className="wl-code">claude</code>
      {text.slice(i + 'claude'.length)}
    </>
  );
}

export function StepConnect({ conn, reduced, onSeeFound }: { conn: ConnectionState; reduced: boolean; onSeeFound: () => void }) {
  const view = connectView(conn.info, conn.failed, conn.loading);
  const [now, setNow] = useState(() => Date.now());
  const wait = checkAgainIn(now, conn.info?.checkedAt);
  // A once-a-second tick, only while the button is held, so the words count down and the button frees itself.
  useEffect(() => {
    if (view.kind === 'checking' || view.kind === 'connected') return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [view.kind, conn.info?.checkedAt]);
  const held = view.kind !== 'checking' && wait > 0;
  const showFix = view.kind === 'signedOut' || view.kind === 'failed';
  const canCheck = view.kind !== 'connected';
  const facts = view.kind === 'connected' ? connectFacts(conn.info) : [];
  return (
    <StepFrame heading={view.heading} headingKey={view.kind} sentence={view.sentence}>
      <Handshake view={view} reduced={reduced} />
      {facts.length ? (
        <motion.dl className="wl-facts" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 32, delay: 0.55 }}>
          {facts.map((f) => (
            <div className="wl-facts__item" key={f.label}>
              <dt>{f.label}</dt>
              <dd>
                {f.link ? (
                  <button type="button" className="wl-facts__link" onClick={onSeeFound}>
                    {f.value}
                  </button>
                ) : (
                  f.value
                )}
              </dd>
            </div>
          ))}
        </motion.dl>
      ) : null}
      <AnimatePresence initial={false}>
        {canCheck && view.kind !== 'checking' ? (
          <motion.div
            key="fix"
            className="wl-fix"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ type: 'spring', stiffness: 380, damping: 32 }}
          >
            {showFix ? (
              <p className="wl-fix__text">
                <TerminalSquare aria-hidden />
                <span>
                  <FixLine text={view.fix ?? SIGN_IN_FIX} />
                </span>
              </p>
            ) : null}
            <div className="wl-fix__row">
              <Button variant="secondary" icon={RefreshCw} onClick={conn.check} disabled={held} aria-describedby="wl-gate">
                Check again
              </Button>
              <span className="wl-fix__gate" id="wl-gate" role="status">
                {held ? checkAgainWords(wait) : 'You can check again now.'}
              </span>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </StepFrame>
  );
}

// ---------------------------------------------------------------- 2. what Dashed found

/** A figure that rolls up from 0 to its real value in about 700 ms, easing out. Under reduced motion it is simply the value. */
function Roll({ value, reduced, delay = 0 }: { value: number; reduced: boolean; delay?: number }) {
  const [shown, setShown] = useState(reduced ? value : 0);
  useEffect(() => {
    if (reduced) {
      setShown(value);
      return;
    }
    let raf = 0;
    const timer = setTimeout(() => {
      const t0 = performance.now();
      const tick = (t: number) => {
        const v = rollValue(value, t - t0);
        setShown(v);
        if (t - t0 < ROLL_MS) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }, delay * 1000);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [value, reduced, delay]);
  return (
    <span className="wl-figure__num" aria-label={String(value)}>
      <span aria-hidden>{shown}</span>
    </span>
  );
}

function Column({ col, index, reduced }: { col: FoundColumn; index: number; reduced: boolean }) {
  const base = 0.12 + index * 0.08;
  return (
    <motion.section
      className="wl-found"
      aria-label={col.label}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduced ? { duration: 0.2 } : { type: 'spring', stiffness: 380, damping: 32, delay: index * 0.06 }}
    >
      <h2 className="wl-found__label">{col.label}</h2>
      <Roll value={col.count} reduced={reduced} delay={base} />
      {col.count === 0 ? (
        <p className="wl-found__none">{col.whenNone}</p>
      ) : (
        <>
          <p className="wl-found__about">{col.about}</p>
          {col.names.length ? (
            <ul className="wl-chips" aria-label={`${col.label} Dashed found`}>
              {col.names.map((n, i) => (
                <motion.li
                  key={n}
                  className="wl-chip"
                  initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={reduced ? { duration: 0.2 } : { type: 'spring', stiffness: 420, damping: 30, delay: base + 0.25 + i * 0.03 }}
                >
                  {n}
                </motion.li>
              ))}
              {col.more > 0 ? (
                <motion.li
                  key="more"
                  className="wl-chip wl-chip--more"
                  initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={reduced ? { duration: 0.2 } : { type: 'spring', stiffness: 420, damping: 30, delay: base + 0.25 + col.names.length * 0.03 }}
                >
                  and {col.more} more
                </motion.li>
              ) : null}
            </ul>
          ) : (
            <p className="wl-found__none">Dashed shows each one by name when you pick it for an agent.</p>
          )}
        </>
      )}
    </motion.section>
  );
}

export function StepFound({ info, catalogue, reduced }: { info?: ConnectionInfo; catalogue: Catalogue; reduced: boolean }) {
  const cols = foundColumns({ info, skills: catalogue.skills, mcp: catalogue.mcp });
  const waiting = !info && !catalogue.skills && !catalogue.mcp;
  const unread = setupUnread(info, !!catalogue.failed);
  return (
    <StepFrame heading="Here is what Dashed found." sentence="These come from your own Claude Code, and every agent you make can use them.">
      {unread ? (
        <p className="wl-quiet">{SETUP_UNREAD}</p>
      ) : waiting ? (
        <p className="wl-quiet">Reading your setup.</p>
      ) : (
        <div className="wl-found-grid">
          {cols.map((c, i) => (
            <Column key={c.kind} col={c} index={i} reduced={reduced} />
          ))}
        </div>
      )}
    </StepFrame>
  );
}

// ---------------------------------------------------------------- 3. work folders

export function StepFolders({ onBusy }: { onBusy: (busy: boolean) => void }) {
  const roots = useDashed((s) => s.settings?.roots ?? []);
  const uid = useId();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const save = useCallback(
    async (next: string[]) => {
      setSaving(true);
      onBusy(true);
      try {
        return await saveSettings({ roots: next });
      } finally {
        setSaving(false);
        onBusy(false);
      }
    },
    [onBusy],
  );

  const add = async () => {
    if (saving || !value.trim()) return;
    const checked = addFolder(roots, value, isAbsolutePath, isWindows, examplePath());
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    const asked = checked.roots[checked.roots.length - 1];
    const saved = await save(checked.roots);
    if (!saved) {
      setError('Dashed could not save the folder list. Try again.');
      return;
    }
    // The server leaves out a folder that does not exist. A list that grew, or holds the path, means it was kept.
    if (!landed(saved.roots, asked, isWindows) && saved.roots.length <= roots.length) {
      setError(MISSING_FOLDER);
      input.current?.focus();
      return;
    }
    setValue('');
    setError(undefined);
  };

  const remove = async (r: string) => {
    if (saving) return;
    const saved = await save(roots.filter((x) => x !== r));
    if (!saved) setError('Dashed could not save the folder list. Try again.');
    else setError(undefined);
  };

  return (
    <StepFrame heading="Choose where your agents may work." sentence="Agents only read and change files inside the folders you list. Add the ones you use, or skip this and add them later in Settings.">
      <div className="wl-folders">
        {roots.length ? (
          <ul className="wl-roots" aria-label="Work folders">
            <AnimatePresence initial={false}>
              {roots.map((r) => (
                <motion.li
                  key={r}
                  className="wl-root"
                  layout="position"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, transition: { duration: 0.12 } }}
                  transition={{ type: 'spring', stiffness: 380, damping: 32 }}
                >
                  <span className="wl-root__path mono" title={r}>
                    {r}
                  </span>
                  <button type="button" className="wl-iconbtn" aria-label={`Remove ${r}`} title={`Remove ${r}`} onClick={() => void remove(r)} disabled={saving}>
                    <X aria-hidden />
                  </button>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        ) : (
          <p className="wl-quiet">No folders yet. That is fine, and you can add some whenever you like.</p>
        )}

        <div className={`wl-add${error ? ' has-error' : ''}`}>
          <label className="wl-add__label" htmlFor={`${uid}-path`}>
            Folder to add
          </label>
          <div className="wl-add__row">
            <input
              ref={input}
              id={`${uid}-path`}
              className="input mono wl-add__input"
              value={value}
              spellCheck={false}
              autoComplete="off"
              placeholder={examplePath()}
              aria-invalid={!!error}
              aria-describedby={error ? `${uid}-err` : undefined}
              onChange={(e) => {
                setValue(e.target.value);
                setError(undefined);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void add();
                } else if (e.key === 'Escape') {
                  // Clears what was typed; the welcome stays on this step.
                  e.preventDefault();
                  setValue('');
                  setError(undefined);
                }
              }}
            />
            <Button variant="secondary" icon={FolderPlus} onClick={() => void add()} loading={saving} disabled={!value.trim()}>
              Add folder
            </Button>
          </div>
          <AnimatePresence initial={false}>
            {error ? (
              <motion.span key="e" className="wl-add__error" id={`${uid}-err`} role="alert" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
                {error}
              </motion.span>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
    </StepFrame>
  );
}

// ---------------------------------------------------------------- 4. two optional cards

function OptionalCard({ title, lead, skipLabel, skipped, onSkip, onUndo, children, embed }: { title: string; lead: string; skipLabel: string; skipped: boolean; onSkip: () => void; onUndo: () => void; children: ReactNode; embed: string }) {
  return (
    <section className={`wl-opt wl-opt--${embed}${skipped ? ' is-skipped' : ''}`} aria-label={title}>
      <header className="wl-opt__head">
        <div>
          <h2 className="wl-opt__title">{title}</h2>
          <p className="wl-opt__lead">{lead}</p>
        </div>
        {skipped ? (
          <Button variant="ghost" onClick={onUndo}>
            Undo {skipLabel.replace(/^Skip/, "skip")}
          </Button>
        ) : (
          <Button variant="ghost" onClick={onSkip}>
            {skipLabel}
          </Button>
        )}
      </header>
      <AnimatePresence initial={false} mode="wait">
        {skipped ? (
          <motion.p key="s" className="wl-opt__skipped" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }}>
            Skipped for now. You can set this up later in Settings.
          </motion.p>
        ) : (
          <motion.div key="b" className="wl-opt__body" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }}>
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

export function StepOptional() {
  const [skipNotion, setSkipNotion] = useState(false);
  const [skipForm, setSkipForm] = useState(false);
  return (
    <StepFrame heading="Two extras, if you want them." sentence="Neither is needed. Dashed works fully on its own, and you can come back to both in Settings.">
      <div className="wl-opts">
        <OptionalCard embed="notion" skipLabel="Skip Notion" title="Connect Notion" lead="Read and update your tasks in a Notion database." skipped={skipNotion} onSkip={() => setSkipNotion(true)} onUndo={() => setSkipNotion(false)}>
          <NotionPanel />
        </OptionalCard>
        <OptionalCard embed="form" skipLabel="Skip request form" title="Your request form" lead="A page where other people can send you requests. It is off until you turn it on." skipped={skipForm} onSkip={() => setSkipForm(true)} onUndo={() => setSkipForm(false)}>
          <RequestFormChoice />
        </OptionalCard>
      </div>
    </StepFrame>
  );
}

// ---------------------------------------------------------------- 5. done

export function StepDone({ info, onOpen, busy }: { info?: ConnectionInfo; onOpen: () => void; busy: boolean }) {
  const roots = useDashed((s) => s.settings?.roots ?? []);
  const notion = useDashed((s) => s.settings?.notion?.title);
  const sum = summarise(info, roots, notion);
  const rows = [sum.claude, sum.folders, sum.notion];
  return (
    <StepFrame heading="You are set up." sentence="Start by asking for something in the bar at the top.">
      <ul className="wl-sum">
        {rows.map((r, i) => (
          <motion.li key={i} className={r.ok ? 'is-ok' : 'is-open'} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 32, delay: 0.1 + i * 0.05 }}>
            <span className="wl-sum__mark" aria-hidden>
              {r.ok ? <Check /> : null}
            </span>
            <span>{r.text}</span>
          </motion.li>
        ))}
      </ul>
      <div className="wl-open">
        <Button variant="primary" size="lg" onClick={onOpen} loading={busy} data-welcome-open>
          Open Dashed
        </Button>
      </div>
    </StepFrame>
  );
}
