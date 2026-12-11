// The Chief of Staff's narration: one calm line under the greeting that types out what is
// happening now, built from real events with plain templates (mission/flow.ts, no model calls). The last five sentences
// open as a small history. Clicking a sentence brings that agent's card into view on the wall and lights it.
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown } from 'lucide-react';
import { TypeIn, cx } from '../ui/kit.tsx';
import { clockTime, useNow } from '../hooks.ts';
import { focusAgentCard, useNarration } from './live.ts';

/** A sentence older than this gives way to the summary of what is going on now. */
const FRESH_MS = 2 * 60_000;

export default function Narration() {
  const { entries, summary } = useNarration();
  const now = useNow(15_000);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const latest = entries[0];
  const current = latest && now - latest.at < FRESH_MS ? latest : undefined;
  const text = current?.text ?? summary;

  useEffect(() => {
    if (!open) return undefined;
    const down = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [open]);

  return (
    <div
      className="narr"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <span className={cx('narr__dot', current && 'is-live')} aria-hidden />
      <span className="narr__who">Chief of Staff</span>
      {current?.agentId ? (
        <button type="button" className="narr__line narr__line--link" onClick={() => focusAgentCard(current.agentId!)} title="Show this agent on the wall">
          <TypeIn key={current.id} text={text} speed={16} />
        </button>
      ) : (
        <span className="narr__line" aria-live="polite">
          <TypeIn key={text} text={text} speed={16} />
        </span>
      )}
      {entries.length ? (
        <button type="button" className="narr__more" aria-expanded={open} aria-controls="narr-history" onClick={() => setOpen((v) => !v)}>
          Earlier
          <ChevronDown aria-hidden className={cx('narr__chev', open && 'is-open')} />
        </button>
      ) : null}
      <AnimatePresence>
        {open ? (
          <motion.ol
            id="narr-history"
            className="narr__history"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
            aria-label="What the Chief of Staff said last"
          >
            {entries.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  className="narr__item"
                  disabled={!e.agentId}
                  onClick={() => {
                    if (e.agentId) focusAgentCard(e.agentId);
                    setOpen(false);
                  }}
                >
                  <span className="narr__time">{clockTime(new Date(e.at).toISOString())}</span>
                  <span className="narr__text">{e.text}</span>
                </button>
              </li>
            ))}
          </motion.ol>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
