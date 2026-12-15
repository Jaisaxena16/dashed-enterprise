// Command bar (Ctrl+K or /): one input for everything. Typed text goes to POST /api/command, and the
// answer decides what happens next. Suggestions complete agent prefixes ("fixer: "), "new agent: "
// and "task: ", start chains, and jump between views.
import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CalendarClock, CornerDownLeft, FileText, FolderKanban, History, Link2, ListTodo, Play, Search, Sparkles, UserPlus, Workflow, type LucideIcon } from 'lucide-react';
import { ROUTES, type CommandResponse } from '../../../shared/api.ts';
import { GO_KEYS_TEXT } from '../../../shared/views.ts';
import type { AgentDef, ChainDef } from '../../../shared/types.ts';
import { AgentAvatar, Kbd, Modal, SPRING, Thinking, cx } from '../ui/kit.tsx';
import { AttachButton, AttachChips, AttachDrop, useAttach } from '../ui/Attach.tsx';
import { BUSY_TITLE } from '../ui/attachLogic.ts';
import { api, path } from '../api.ts';
import { useDashed, type View } from '../store.ts';
import { VIEWS, VIEW_LABEL, errorText, isView, openChainBuilder, sessionStartedText, startChain, trapTab } from '../hooks.ts';
import { VIEW_ICONS } from './Rail.tsx';
import { useFxAnchor } from '../fx/anchors.ts';
import { fx } from '../fx/bus.ts';
import { PREVIEW_MS, startPreview } from '../fx/preview.ts';
import { markSourceEl } from './fxTasks.tsx';

interface Suggestion {
  id: string;
  kind: 'send' | 'fill' | 'view' | 'chain' | 'preview' | 'newChain' | 'newAgent' | 'schedules' | 'reports' | 'projects';
  label: string;
  hint?: string;
  icon?: LucideIcon;
  agent?: AgentDef;
  text?: string;
  fill?: string;
  view?: View;
  chainId?: string;
  chainPrompt?: string;
}

/** Commands sent this session, newest first. Kept in memory only, never written to disk. */
const recent: string[] = [];
function remember(text: string): void {
  const i = recent.indexOf(text);
  if (i !== -1) recent.splice(i, 1);
  recent.unshift(text);
  recent.length = Math.min(recent.length, 6);
}

const prefixFor = (a: AgentDef) => a.name.toLowerCase();
const agentFill = (a: AgentDef): Suggestion => ({
  id: `agent-${a.id}`,
  kind: 'fill',
  fill: `${prefixFor(a)}: `,
  label: `${prefixFor(a)}: …`,
  hint: `Start ${a.name}`,
  agent: a,
});
const NEW_AGENT: Suggestion = { id: 'new-agent', kind: 'fill', fill: 'new agent: ', label: 'new agent: …', hint: 'Draft an agent from one sentence', icon: Sparkles };
/** The New agent form itself: describe it, copy an agent you have, or start blank (panels/AgentWizard.tsx). */
const CREATE_AGENT: Suggestion = { id: 'create-agent', kind: 'newAgent', label: 'New agent', hint: 'Create your own agent, fully set up here', icon: UserPlus };
const NEW_TASK: Suggestion = { id: 'new-task', kind: 'fill', fill: 'task: ', label: 'task: …', hint: 'Add a task to the tracker', icon: ListTodo };
const PREVIEW: Suggestion = {
  id: 'preview-animations',
  kind: 'preview',
  label: 'Preview animations',
  hint: `A showcase of every animation, about ${Math.round(PREVIEW_MS / 1000)} seconds. Nothing real runs.`,
  icon: Play,
};
/** Home's chain builder: steps in order, each an agent and what to do. */
const NEW_CHAIN: Suggestion = { id: 'new-chain', kind: 'newChain', label: 'New chain', hint: 'Agents one after another, built on Home', icon: Link2 };
/** The Schedules dialog: work an agent repeats at times you choose. */
const SCHEDULES: Suggestion = { id: 'schedules', kind: 'schedules', label: 'Schedules', hint: 'Work agents repeat by themselves', icon: CalendarClock };
/** The Projects dialog: notes that go into every run for a category or folder. */
const PROJECTS: Suggestion = { id: 'projects', kind: 'projects', label: 'Projects', hint: 'Notes your agents read before they start', icon: FolderKanban };
/** The weekly reports dialog: hours, tokens, cost and runs by agent. */
const REPORTS: Suggestion = { id: 'reports', kind: 'reports', label: 'Weekly reports', hint: 'What your agents did this week', icon: FileText };
const chainFill = (c: ChainDef): Suggestion => ({ id: `chain-${c.id}`, kind: 'fill', fill: `${c.name}: `, label: `${c.name}: …`, hint: 'Run this chain', icon: Workflow });

function buildSuggestions(raw: string, agents: AgentDef[], chains: ChainDef[]): Suggestion[] {
  const q = raw.trim();
  if (!q) {
    const out: Suggestion[] = recent.slice(0, 3).map((r, i) => ({ id: `recent-${i}`, kind: 'send', text: r, label: r, hint: 'Recent', icon: History }));
    out.push(NEW_CHAIN, SCHEDULES, REPORTS, CREATE_AGENT, ...agents.filter((a) => !a.id.startsWith('chief')).slice(0, 3).map(agentFill), NEW_AGENT, NEW_TASK, PREVIEW, ...chains.slice(0, 2).map(chainFill));
    return out.slice(0, 10);
  }

  const lead: Suggestion[] = [];
  const m = /^([^:\n]{1,48}):\s*([\s\S]*)$/.exec(q);
  if (m) {
    const prefix = m[1].trim().toLowerCase();
    const rest = m[2].trim();
    const chain = chains.find((c) => c.name.toLowerCase() === prefix || c.id.toLowerCase() === prefix);
    if (chain) {
      lead.push({
        id: `run-chain-${chain.id}`,
        kind: 'chain',
        chainId: chain.id,
        chainPrompt: rest,
        label: rest ? `Run ${chain.name} on: ${rest}` : `Run ${chain.name}`,
        hint: rest ? 'Chain' : 'Say what it should work on',
        icon: Workflow,
      });
    }
    const agent = agents.find((a) => a.id.toLowerCase() === prefix || a.name.toLowerCase() === prefix);
    if (agent) lead.push({ id: 'send', kind: 'send', text: q, label: rest ? `Start ${agent.name} on: ${rest}` : `Start ${agent.name}`, hint: 'Agent', agent });
    else if (prefix === 'new agent') lead.push({ id: 'send', kind: 'send', text: q, label: rest ? `Draft a new agent: ${rest}` : 'Draft a new agent', hint: 'Agent wizard', icon: Sparkles });
    else if (prefix === 'task') lead.push({ id: 'send', kind: 'send', text: q, label: rest ? `Create a task: ${rest}` : 'Create a task', hint: 'Tracker', icon: ListTodo });
  }
  const send: Suggestion = { id: 'send', kind: 'send', text: q, label: q, hint: 'Ask Dashed', icon: CornerDownLeft };
  if (m) return lead.some((s) => s.kind === 'send') ? lead : [...lead, send];

  // No colon yet: offer completions. A single word is usually the start of a prefix, so completions lead.
  const word = q.toLowerCase();
  const fills: Suggestion[] = [];
  for (const a of agents) if (a.name.toLowerCase().startsWith(word) || a.id.toLowerCase().startsWith(word)) fills.push(agentFill(a));
  if ('new agent'.startsWith(word) || (word.length >= 3 && ('create agent'.startsWith(word) || 'agent'.startsWith(word)))) fills.push(CREATE_AGENT, NEW_AGENT);
  if ('task'.startsWith(word)) fills.push(NEW_TASK);
  if ('new chain'.startsWith(word) || (word.length >= 3 && 'chain'.startsWith(word))) fills.push(NEW_CHAIN);
  if ('schedules'.startsWith(word) || (word.length >= 3 && 'schedule'.startsWith(word))) fills.push(SCHEDULES);
  if ('projects'.startsWith(word) || (word.length >= 3 && ('project'.startsWith(word) || 'project notes'.startsWith(word)))) fills.push(PROJECTS);
  if ('reports'.startsWith(word) || (word.length >= 3 && ('report'.startsWith(word) || 'weekly report'.startsWith(word)))) fills.push(REPORTS);
  if ('preview animations'.startsWith(word) || (word.length >= 3 && 'animations'.startsWith(word))) fills.push(PREVIEW);
  for (const c of chains) if (c.name.toLowerCase().includes(word)) fills.push(chainFill(c));
  for (const v of VIEWS) {
    const label = VIEW_LABEL[v].toLowerCase();
    if (label.startsWith(word) || `go to ${label}`.startsWith(word) || `open ${label}`.startsWith(word)) {
      fills.push({ id: `view-${v}`, kind: 'view', view: v, label: `Go to ${VIEW_LABEL[v]}`, hint: 'View', icon: VIEW_ICONS[v] });
    }
  }
  const single = !/\s/.test(q);
  // "new agent" typed out (or most of it): the New agent form leads, so Enter opens it.
  if (word.length >= 5 && ('new agent'.startsWith(word) || 'create agent'.startsWith(word))) return [CREATE_AGENT, NEW_AGENT, send].slice(0, 8);
  return (single ? [...fills, send] : [send, ...fills]).slice(0, 8);
}

function CommandBody({ onClose }: { onClose: () => void }) {
  const agents = useDashed((s) => s.agents);
  const chains = useDashed((s) => s.chains);
  const [text, setText] = useState('');
  // With an empty input nothing is highlighted, so Enter cannot re-send a recent command by accident.
  const [active, setActive] = useState(-1);
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<{ text: string; error?: boolean } | null>(null);
  const attach = useAttach();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const anchor = useFxAnchor<HTMLInputElement>('cmd');
  const setInput = useCallback(
    (el: HTMLInputElement | null) => {
      inputRef.current = el;
      const off = anchor(el);
      return () => {
        inputRef.current = null;
        if (typeof off === 'function') off();
      };
    },
    [anchor],
  );
  const listId = useId();
  const suggestions = useMemo(() => buildSuggestions(text, agents, chains), [text, agents, chains]);

  // The text and its highlight change in the same event. A follow-up effect (useEffect on text) left a
  // low-priority update pending after every keystroke, and React 19 counts 50 of those in a row (fast
  // typing, a paste burst, a typing tool) as an infinite loop: it threw "Maximum update depth exceeded"
  // and dropped that keystroke, so "reply" reached the agent as "repy". scripts/check-fast-typing.mjs proves it.
  const changeText = (next: string) => {
    setText(next);
    setActive(next.trim() ? 0 : -1);
  };

  const handle = useCallback(
    (res: CommandResponse) => {
      const st = useDashed.getState();
      const message = res?.message?.trim() ?? '';
      switch (res?.kind) {
        case 'run':
          if (res.runId) {
            onClose();
            st.selectRun(res.runId);
            void sessionStartedText(res.runId, message || 'Started a session.').then((text) => useDashed.getState().toast('success', text));
            return;
          }
          break;
        case 'agent-draft':
          if (res.draft) {
            onClose();
            st.openAgentEditor({ mode: 'wizard', draft: res.draft });
            return;
          }
          break;
        case 'navigate':
          if (isView(res.navigate)) {
            onClose();
            st.setView(res.navigate);
            return;
          }
          break;
        case 'task':
        case 'chain':
          onClose();
          st.toast('success', message || (res.kind === 'task' ? 'The task was created.' : 'The chain has started.'));
          return;
        default:
          break;
      }
      setAnswer({ text: message || 'Done.' });
    },
    [onClose],
  );

  const send = async (value: string) => {
    const t = value.trim();
    if (!t || sending) return;
    if (attach.busy) {
      setAnswer({ text: `${BUSY_TITLE}.`, error: true });
      return;
    }
    // "new agent" on its own opens the New agent form; "new agent: <what it does>" still drafts one on the server.
    if (/^(new|create)( an?)? agent$/i.test(t)) {
      onClose();
      useDashed.getState().openAgentEditor({ mode: 'wizard' });
      return;
    }
    setSending(true);
    setAnswer(null);
    // The relay orb leaves the command bar.
    markSourceEl('cmd', inputRef.current);
    try {
      const res = await api.post<CommandResponse>(path(ROUTES.command), attach.field ? { text: t, attachments: attach.field } : { text: t });
      remember(t);
      handle(res);
    } catch (err) {
      // The request failed, so no orb should leave the command bar for it.
      fx.clearSource('cmd');
      setAnswer({ text: errorText(err), error: true });
    } finally {
      setSending(false);
    }
  };

  const pick = async (s: Suggestion) => {
    if (sending) return;
    switch (s.kind) {
      case 'fill':
        changeText(s.fill ?? '');
        inputRef.current?.focus();
        return;
      case 'view':
        if (s.view) useDashed.getState().setView(s.view);
        onClose();
        return;
      case 'newAgent':
        onClose();
        useDashed.getState().openAgentEditor({ mode: 'wizard' });
        return;
      case 'reports':
        onClose();
        useDashed.getState().openAgentEditor({ mode: 'reports' });
        return;
      case 'projects':
        onClose();
        useDashed.getState().openAgentEditor({ mode: 'projects' });
        return;
      case 'schedules':
        onClose();
        useDashed.getState().openAgentEditor({ mode: 'schedules' });
        return;
      case 'newChain':
        onClose();
        useDashed.getState().setView('home');
        // Home mounts the builder; give the view a frame to show before it opens.
        requestAnimationFrame(() => openChainBuilder());
        return;
      case 'preview':
        onClose();
        try {
          startPreview();
        } catch (err) {
          console.warn('Dashed: the animation preview could not start.', err);
        }
        return;
      case 'chain': {
        if (!s.chainId) return;
        if (!s.chainPrompt) {
          const name = chains.find((c) => c.id === s.chainId)?.name ?? s.chainId;
          changeText(`${name}: `);
          inputRef.current?.focus();
          return;
        }
        if (attach.busy) {
          setAnswer({ text: `${BUSY_TITLE}.`, error: true });
          return;
        }
        setSending(true);
        markSourceEl('cmd', inputRef.current);
        const started = await startChain(s.chainId, { prompt: s.chainPrompt, ...(attach.field ? { attachments: attach.field } : {}) });
        setSending(false);
        if (started) {
          remember(text.trim());
          onClose();
        }
        return;
      }
      default:
        await send(s.text ?? text);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const n = suggestions.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (n ? (i + 1) % n : -1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (n ? (i < 0 ? n - 1 : (i - 1 + n) % n) : -1));
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const s = suggestions[active];
      if (s) void pick(s);
      else void send(text);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const s = suggestions[active]?.kind === 'fill' ? suggestions[active] : suggestions.find((x) => x.kind === 'fill');
      if (s?.fill) changeText(s.fill);
    }
  };

  const activeId = suggestions[active] ? `${listId}-opt-${active}` : undefined;

  return (
    <motion.div
      className="cmd"
      onKeyDown={trapTab}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.12, ease: 'easeOut' }}
    >
      <AttachDrop attach={attach} className="attach-drop--fill">
        <div className="cmd__input-row">
          <Search className="cmd__search" aria-hidden />
          <input
            ref={setInput}
            className="cmd__input"
            value={text}
            autoFocus
            readOnly={sending}
            spellCheck={false}
            autoComplete="off"
            placeholder="Ask or start anything. Try: fixer: the pricing page overflows on mobile"
            role="combobox"
            aria-label="Command"
            aria-expanded={suggestions.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            onChange={(e) => {
              changeText(e.target.value);
              if (answer) setAnswer(null);
            }}
            onKeyDown={onKeyDown}
          />
          <AttachButton attach={attach} />
          {sending ? <span className="spinner" aria-hidden /> : null}
        </div>
        {attach.chips.length || attach.note ? <AttachChips attach={attach} className="cmd__attach" /> : null}

        <AnimatePresence initial={false}>
          {answer ? (
            <motion.div
              key="answer"
              role="status"
              className={cx('cmd__answer', answer.error && 'is-error')}
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              transition={SPRING}
            >
              {answer.text}
            </motion.div>
          ) : null}
        </AnimatePresence>

        <ul className="cmd__list" role="listbox" id={listId} aria-label="Suggestions">
          {suggestions.map((s, i) => {
            const Icon = s.icon;
            const isActive = i === active;
            return (
              <li
                key={s.id}
                id={`${listId}-opt-${i}`}
                role="option"
                aria-selected={isActive}
                className={cx('cmd__opt', isActive && 'is-active')}
                onMouseMove={() => (isActive ? undefined : setActive(i))}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void pick(s)}
              >
                {isActive ? <motion.span layoutId={`${listId}-active`} className="cmd__opt-bg" transition={SPRING} /> : null}
                <span className="cmd__opt-icon">{s.agent ? <AgentAvatar agent={s.agent} size={26} /> : Icon ? <Icon aria-hidden /> : null}</span>
                <span className={cx('cmd__opt-label', s.kind === 'fill' && 'mono')}>{s.label}</span>
                {s.hint ? <span className="cmd__opt-hint">{s.hint}</span> : null}
              </li>
            );
          })}
        </ul>

        <div className="cmd__foot">
          {sending ? (
            <Thinking>Working on it</Thinking>
          ) : (
            <>
              <span>
                <Kbd>Enter</Kbd> Run
              </span>
              <span>
                <Kbd>Tab</Kbd> Complete
              </span>
              <span>
                <Kbd>Esc</Kbd> Close
              </span>
              <span className="cmd__foot-tip">Press G then {GO_KEYS_TEXT} to jump between views.</span>
            </>
          )}
        </div>
      </AttachDrop>
    </motion.div>
  );
}

export default function CommandBar() {
  const open = useDashed((s) => s.commandOpen);
  const setCommandOpen = useDashed((s) => s.setCommandOpen);
  const close = useCallback(() => setCommandOpen(false), [setCommandOpen]);
  return (
    <Modal open={open} onClose={close} label="Command bar">
      {open ? <CommandBody onClose={close} /> : null}
    </Modal>
  );
}
