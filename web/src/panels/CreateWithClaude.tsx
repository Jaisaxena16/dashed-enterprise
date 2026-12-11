// Create with Claude: at the top of the New agent flow and the chain builder.
// One text box ("Describe the agent you want"), three example prompts as chips, and a short conversation: if the
// description is too vague Claude asks up to three short questions (answer them, or tap "You decide"), otherwise it
// drafts the whole agent or chain. The draft fills the normal editor or builder with every field editable; nothing is
// saved or started until the owner presses Create agent, Save as draft or Start chain there. The panel says that
// drafting uses a little of the Claude usage; the server allows one draft at a time and ten an hour.
import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUp, RotateCcw, X } from 'lucide-react';
import { ROUTES, type DraftAgentResponse, type DraftAnswer, type DraftChainResponse } from '../../../shared/api.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { Button, IconButton, Modal, Thinking, cx } from '../ui/kit.tsx';
import { FlatFigure } from '../mission/Studio.tsx';
import { ACCESSORY_COLORS, figureLook, type FigurePose } from '../mission/figure.ts';
import './create.css';

export type CreateKind = 'agent' | 'chain';

const COPY: Record<CreateKind, { title: string; ask: string; placeholder: string; working: string; examples: string[] }> = {
  agent: {
    title: 'Create an agent with Claude',
    ask: 'Describe the agent you want',
    placeholder: 'For example: reads our LinkedIn comments every morning and drafts replies for me to approve.',
    working: 'Drafting your agent...',
    examples: [
      'Checks the overnight test failures each morning and explains what broke in plain English.',
      'Reads our LinkedIn comments and drafts replies for me to approve.',
      'Reviews changes to the website repo for accessibility and plain English.',
    ],
  },
  chain: {
    title: 'Create a chain with Claude',
    ask: 'Describe the chain you want',
    placeholder: 'For example: research the three cheapest SMS providers, then check the research for gaps.',
    working: 'Drafting your chain...',
    examples: [
      'Research SMS providers for client reminders, then have the findings reviewed for gaps.',
      'Fix the overflow on the pricing page on mobile, then review and test the change.',
      "Check last night's test failures, then suggest fixes and write a short summary for me.",
    ],
  },
};

const NO_PREFERENCE = 'You decide.';

/** The small Claude Code figure used on the Create with Claude buttons and in the panel. */
export function ClaudeMark({ pose = 'idle', size = 28 }: { pose?: FigurePose; size?: number }) {
  return (
    <span className="cwc-mark" style={{ width: size, height: Math.round((size * 15) / 21) }} aria-hidden>
      <FlatFigure pose={pose} color="#FD6029" look={figureLook('create-with-claude', { prop: 'none', color: '#1D1D1F' })} />
    </span>
  );
}

/** The prominent button at the top of the New agent flow and the chain builder. */
export function CreateWithClaudeButton({ kind, onClick, compact }: { kind: CreateKind; onClick: () => void; compact?: boolean }) {
  return (
    <button type="button" className={cx('cwc-btn', compact && 'cwc-btn--compact')} onClick={onClick}>
      <ClaudeMark size={compact ? 26 : 34} />
      <span className="cwc-btn__text">
        <span className="cwc-btn__title">Create with Claude</span>
        {compact ? null : <span className="cwc-btn__sub">{kind === 'agent' ? 'Say what the agent should do and Claude drafts every field for you to check.' : 'Say what you want done and Claude drafts the steps and agents for you to check.'}</span>}
      </span>
    </button>
  );
}

type Said = { who: 'me'; text: string } | { who: 'claude'; text: string; questions?: string[] };

export interface CreateWithClaudeProps {
  open: boolean;
  kind: CreateKind;
  onClose: () => void;
  /** Starting words (the chain builder's "create one with Claude" for a step no agent fits). */
  prefill?: string;
  onAgentDraft?: (res: DraftAgentResponse) => void;
  onChainDraft?: (res: DraftChainResponse) => void;
}

/** The compact chat-style panel. Full screen on a phone. */
export function CreateWithClaude({ open, kind, onClose, prefill, onAgentDraft, onChainDraft }: CreateWithClaudeProps) {
  const copy = COPY[kind];
  const uid = useId();
  const [text, setText] = useState('');
  const [description, setDescription] = useState('');
  const [said, setSaid] = useState<Said[]>([]);
  const [questions, setQuestions] = useState<string[]>([]);
  const [answers, setAnswers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [lastBody, setLastBody] = useState<{ description: string; answers?: DraftAnswer[] } | null>(null);
  const seq = useRef(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const firstAnswer = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // Fresh every time it opens.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setText(prefill ?? '');
      setDescription('');
      setSaid([]);
      setQuestions([]);
      setAnswers([]);
      setBusy(false);
      setError(undefined);
      setLastBody(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => (questions.length ? firstAnswer.current : box.current)?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [open, questions.length]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [said.length, busy, error]);

  const close = () => {
    seq.current++;
    onClose();
  };

  const send = async (body: { description: string; answers?: DraftAnswer[] }) => {
    const mine = ++seq.current;
    setBusy(true);
    setError(undefined);
    setLastBody(body);
    try {
      if (kind === 'agent') {
        const res = await api.post<DraftAgentResponse>(path(ROUTES.agentsDraft), {
          ...body,
          mayAsk: true,
          lookColors: ACCESSORY_COLORS.map((c) => c.hex),
        });
        if (mine !== seq.current) return;
        if (res?.kind === 'questions' && res.questions?.length) return askBack(res.questions);
        if (!res?.draft) throw new Error('The draft came back empty.');
        setBusy(false);
        onAgentDraft?.(res);
      } else {
        const res = await api.post<DraftChainResponse>(path(ROUTES.chainsDraft), body);
        if (mine !== seq.current) return;
        if (res?.kind === 'questions' && res.questions?.length) return askBack(res.questions);
        if (!res?.steps?.length) throw new Error('The draft came back with no steps.');
        setBusy(false);
        onChainDraft?.(res);
      }
    } catch (err) {
      if (mine !== seq.current) return;
      setBusy(false);
      setError(`Claude could not draft that. ${errorText(err)}`);
    }
  };

  const askBack = (qs: string[]) => {
    setBusy(false);
    setQuestions(qs);
    setAnswers(qs.map(() => ''));
    setSaid((s) => [...s, { who: 'claude', text: qs.length === 1 ? 'One quick question first, so the draft fits what you need.' : `${qs.length} quick questions first, so the draft fits what you need. Answer what you can, or let me decide.`, questions: qs }]);
  };

  const describe = () => {
    const words = text.trim();
    if (words.length < 3 || busy) return;
    setDescription(words);
    setSaid([{ who: 'me', text: words }]);
    setText('');
    void send({ description: words });
  };

  const answer = (all?: string) => {
    if (busy) return;
    const given = questions.map((q, i) => ({ question: q, answer: (all ?? answers[i] ?? '').trim() || NO_PREFERENCE }));
    setSaid((s) => [...s, { who: 'me', text: given.map((g) => g.answer).join(' ') }]);
    setQuestions([]);
    void send({ description, answers: given });
  };

  const tryAgain = () => {
    if (lastBody) void send(lastBody);
  };

  const startOver = () => {
    seq.current++;
    setText(description || text);
    setDescription('');
    setSaid([]);
    setQuestions([]);
    setAnswers([]);
    setBusy(false);
    setError(undefined);
    setLastBody(null);
    requestAnimationFrame(() => box.current?.focus());
  };

  const started = said.length > 0;
  return (
    <Modal open={open} onClose={close} label={copy.title} size="full">
      <div className="cwc">
        <header className="cwc-head">
          <span className="cwc-head__mark">
            <ClaudeMark pose={busy ? 'working' : questions.length ? 'needs' : 'idle'} size={40} />
          </span>
          <div className="cwc-head__text">
            <h2 className="cwc-head__title">{copy.title}</h2>
            <p className="cwc-head__sub">Claude drafts it, you check and change anything, and nothing is saved until you press {kind === 'agent' ? 'Create agent' : 'Start chain or Save as draft'}.</p>
          </div>
          <IconButton icon={X} label="Close" onClick={close} />
        </header>

        <div className="cwc-body" ref={scroller} aria-live="polite">
          {!started ? (
            <div className="cwc-examples">
              <span className="cwc-examples__label">Try one of these</span>
              <div className="cwc-chips">
                {copy.examples.map((x) => (
                  <button key={x} type="button" className="cwc-chip" onClick={() => {
                    setText(x);
                    box.current?.focus();
                  }}>
                    {x}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <AnimatePresence initial={false}>
            {said.map((m, i) => (
              <motion.div key={i} className={cx('cwc-msg', m.who === 'me' ? 'cwc-msg--me' : 'cwc-msg--claude')} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
                {m.who === 'claude' ? <ClaudeMark size={32} /> : null}
                <div className="cwc-bubble">
                  <p>{m.text}</p>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
          {busy ? (
            <div className="cwc-msg cwc-msg--claude cwc-msg--busy" role="status">
              <ClaudeMark pose="working" size={32} />
              <div className="cwc-bubble">
                <Thinking>{copy.working}</Thinking>
              </div>
            </div>
          ) : null}
          {error ? (
            <div className="cwc-error" role="alert">
              <p>{error}</p>
              <div className="cwc-error__actions">
                <Button variant="secondary" size="sm" icon={RotateCcw} onClick={tryAgain} disabled={!lastBody}>
                  Try again
                </Button>
                <Button variant="ghost" size="sm" onClick={startOver}>
                  Change what I wrote
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        <div className="cwc-compose">
          {questions.length ? (
            <form
              className="cwc-answers"
              onSubmit={(e) => {
                e.preventDefault();
                answer();
              }}
            >
              {questions.map((q, i) => (
                <label key={q} className="cwc-answer" htmlFor={`${uid}-a${i}`}>
                  <span className="cwc-answer__q">{q}</span>
                  <span className="cwc-answer__row">
                    <input
                      id={`${uid}-a${i}`}
                      ref={i === 0 ? firstAnswer : undefined}
                      className="input"
                      value={answers[i] ?? ''}
                      maxLength={600}
                      autoComplete="off"
                      placeholder="Your answer"
                      onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))}
                    />
                    <button type="button" className="cwc-chip cwc-chip--quick" onClick={() => setAnswers((a) => a.map((x, j) => (j === i ? NO_PREFERENCE : x)))}>
                      You decide
                    </button>
                  </span>
                </label>
              ))}
              <div className="cwc-answers__foot">
                <Button type="button" variant="ghost" onClick={() => answer(NO_PREFERENCE)} disabled={busy}>
                  Skip and draft it
                </Button>
                <Button type="submit" variant="primary" loading={busy}>
                  Send answers
                </Button>
              </div>
            </form>
          ) : started ? null : (
            <div className="cwc-ask">
              <label className="cwc-ask__label" htmlFor={`${uid}-text`}>
                {copy.ask}
              </label>
              <div className="cwc-ask__row">
                <textarea
                  id={`${uid}-text`}
                  ref={box}
                  className="textarea cwc-ask__box"
                  rows={3}
                  maxLength={2000}
                  value={text}
                  placeholder={copy.placeholder}
                  disabled={busy}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      if (error && !text.trim()) tryAgain();
                      else describe();
                    }
                  }}
                />
                <button type="button" className="cwc-send" aria-label={kind === 'agent' ? 'Draft the agent' : 'Draft the chain'} disabled={busy || text.trim().length < 3} onClick={describe}>
                  <ArrowUp aria-hidden />
                </button>
              </div>
            </div>
          )}
          <p className="cwc-cost">Drafting uses a small amount of your Claude usage (at most ten drafts an hour). Enter sends, Shift and Enter adds a line.</p>
        </div>
      </div>
    </Modal>
  );
}
