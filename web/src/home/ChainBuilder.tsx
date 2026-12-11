// The chain builder on Home: steps in order, each an agent and what to do (typed
// words or a task from the tracker), with an optional "wait for my OK" before a step. Save and start, or save as a draft.
// It opens from the studio's New chain button, Ctrl K "New chain", or a task dropped on the Chains card. The server
// queues the steps one after another through the dispatcher, so every existing rule still holds: change agents wait
// for Apply, Needs you items still raise, nothing sends, spends or goes live on its own.
// Create with Claude (panels/CreateWithClaude.tsx) at the top drafts the name, the steps, their agents and the waits;
// the draft fills this builder and nothing starts until Start chain or Save as draft. A step no agent fits says so,
// with "Create one with Claude": the chain is parked (home/chainPark.ts) and comes back with the new agent on that step.
import { isDone } from '../../../shared/tasks.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDown, ArrowUp, Link2, Plus, Trash2, X } from 'lucide-react';
import type { DraftChainResponse } from '../../../shared/api.ts';
import type { AgentDef, JobChainStep, Task } from '../../../shared/types.ts';
import { AgentMark, Button, IconButton, Modal, cx } from '../ui/kit.tsx';
import { Select } from '../ui/Select.tsx';
import { useDashed } from '../store.ts';
import { createJobChain, taskPrompt } from '../hooks.ts';
import { ClaudeMark, CreateWithClaude, CreateWithClaudeButton } from '../panels/CreateWithClaude.tsx';
import { parkChain, resumeSteps, type ParkedChain, type StepDraft } from './chainPark.ts';
import './chains.css';
import '../panels/create.css';

type Draft = StepDraft;

let nextKey = 1;
const blank = (agentId = ''): Draft => ({ key: nextKey++, agentId, mode: 'words', prompt: '', taskId: '', confirm: false });

const OPEN = (t: Task) => !isDone(t);

/** Steps the server accepts: an agent and something to do. Returns the first problem in words, or the steps. */
export function builtSteps(drafts: Draft[], tasks: readonly Task[]): { steps?: JobChainStep[]; why?: string } {
  const steps: JobChainStep[] = [];
  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i];
    if (!d.agentId) return { why: d.missing ? `Step ${i + 1} has no agent yet. Pick one, or create one with Claude.` : `Pick an agent for step ${i + 1}.` };
    if (d.mode === 'task') {
      const task = tasks.find((t) => t.id === d.taskId);
      if (!task) return { why: `Pick a task for step ${i + 1}.` };
      steps.push({ agentId: d.agentId, prompt: taskPrompt(task), title: task.title, taskId: task.id, ...(d.confirm && i > 0 ? { confirm: true } : {}) });
    } else {
      const prompt = d.prompt.trim();
      if (!prompt) return { why: `Say what step ${i + 1} should do.` };
      steps.push({ agentId: d.agentId, prompt, ...(d.confirm && i > 0 ? { confirm: true } : {}) });
    }
  }
  if (!steps.length) return { why: 'Add at least one step.' };
  return { steps };
}

/** A drafted chain as the builder's steps (every field still editable). */
export function draftedSteps(res: DraftChainResponse): Draft[] {
  return res.steps.map((s, i) => ({
    ...blank(s.agentId),
    prompt: s.prompt,
    confirm: i > 0 && s.confirm,
    ...(s.missingAgent && !s.agentId ? { missing: s.missingAgent } : {}),
    ...(s.why ? { why: s.why } : {}),
  }));
}

function StepRow({
  d,
  i,
  count,
  agents,
  tasks,
  onChange,
  onMove,
  onRemove,
  onCreateAgent,
}: {
  d: Draft;
  i: number;
  count: number;
  agents: AgentDef[];
  tasks: Task[];
  onChange: (d: Draft) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  onCreateAgent: () => void;
}) {
  const base = `cb-step-${d.key}`;
  return (
    <motion.li layout="position" className="cb-step" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }}>
      <span className="cb-step__n mono" aria-hidden>
        {i + 1}
      </span>
      <div className="cb-step__body">
        <div className="cb-step__row">
          <div className="cb-field cb-field--agent">
            <label className="cb-field__label" htmlFor={`${base}-agent`}>
              Agent
            </label>
            <Select
              id={`${base}-agent`}
              value={d.agentId}
              onChange={(v) => onChange({ ...d, agentId: v, missing: v ? undefined : d.missing })}
              placeholder="Pick an agent"
              searchPlaceholder="Search agents"
              invalid={!!d.missing && !d.agentId}
              options={agents.map((a) => ({
                value: a.id,
                label: a.name,
                hint: a.level === 'change' ? 'Changes wait for your Apply' : a.role,
                keywords: a.role,
                icon: <AgentMark agent={a} size={26} lamp={false} />,
              }))}
            />
          </div>
          <div className="cb-mode" role="radiogroup" aria-label={`What step ${i + 1} does`}>
            <button type="button" role="radio" aria-checked={d.mode === 'words'} className={cx('cb-mode__opt', d.mode === 'words' && 'is-on')} onClick={() => onChange({ ...d, mode: 'words' })}>
              Type it
            </button>
            <button type="button" role="radio" aria-checked={d.mode === 'task'} className={cx('cb-mode__opt', d.mode === 'task' && 'is-on')} onClick={() => onChange({ ...d, mode: 'task' })}>
              A task
            </button>
          </div>
          <span className="cb-step__tools">
            <IconButton icon={ArrowUp} label={`Move step ${i + 1} up`} onClick={() => onMove(-1)} disabled={i === 0} />
            <IconButton icon={ArrowDown} label={`Move step ${i + 1} down`} onClick={() => onMove(1)} disabled={i === count - 1} />
            <IconButton icon={Trash2} label={`Remove step ${i + 1}`} onClick={onRemove} disabled={count === 1} />
          </span>
        </div>
        {d.missing && !d.agentId ? (
          <div className="cwc-missing">
            <p>
              <strong>No agent fits this step yet.</strong> {d.missing}
            </p>
            <Button variant="secondary" size="sm" onClick={onCreateAgent}>
              Create one with Claude
            </Button>
          </div>
        ) : null}
        {d.mode === 'words' ? (
          <label className="cb-field" htmlFor={`${base}-prompt`}>
            <span className="cb-field__label">What to do</span>
            <textarea id={`${base}-prompt`} className="textarea cb-prompt" rows={2} value={d.prompt} placeholder={i === 0 ? 'For example: research the three cheapest SMS providers' : 'For example: check the research above for gaps'} onChange={(e) => onChange({ ...d, prompt: e.target.value })} />
          </label>
        ) : (
          <div className="cb-field">
            <label className="cb-field__label" htmlFor={`${base}-task`}>
              Task from the tracker
            </label>
            <Select
              id={`${base}-task`}
              value={d.taskId}
              onChange={(v) => onChange({ ...d, taskId: v })}
              placeholder="Pick a task"
              searchPlaceholder="Search tasks"
              emptyText={tasks.length ? undefined : 'There are no open tasks in the tracker.'}
              options={tasks.map((t) => ({ value: t.id, label: t.title, hint: t.status ? String(t.status) : undefined, keywords: t.category }))}
            />
          </div>
        )}
        {d.why ? <p className="cwc-why">{d.why}</p> : null}
        {i > 0 ? (
          <label className="cb-check">
            <input type="checkbox" checked={d.confirm} onChange={(e) => onChange({ ...d, confirm: e.target.checked })} />
            <span>Wait for my OK before this step starts</span>
          </label>
        ) : null}
      </div>
    </motion.li>
  );
}

export default function ChainBuilder() {
  const agents = useDashed((s) => s.agents);
  const allTasks = useDashed((s) => s.tasks);
  const tasks = useMemo(() => allTasks.filter(OPEN), [allTasks]);
  const pickable = useMemo(() => agents.filter((a) => !a.id.startsWith('chief')), [agents]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [handoff, setHandoff] = useState(true);
  const [drafts, setDrafts] = useState<Draft[]>([blank()]);
  const [busy, setBusy] = useState<'start' | 'draft' | null>(null);
  const [problem, setProblem] = useState<string>();
  const [drafted, setDrafted] = useState(false);
  const [claudeOpen, setClaudeOpen] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const seed = (e as CustomEvent<{ steps?: JobChainStep[]; parked?: ParkedChain }>).detail;
      setProblem(undefined);
      setBusy(null);
      setClaudeOpen(false);
      if (seed?.parked) {
        // Back from creating the agent a drafted step needed.
        setName(seed.parked.name);
        setHandoff(seed.parked.handoff);
        setDrafted(seed.parked.drafted);
        setDrafts(resumeSteps(seed.parked));
        setOpen(true);
        return;
      }
      setName('');
      setHandoff(true);
      setDrafted(false);
      setDrafts(
        seed?.steps?.length
          ? seed.steps.map((st) => ({ ...blank(st.agentId), mode: st.taskId ? ('task' as const) : ('words' as const), prompt: st.taskId ? '' : st.prompt, taskId: st.taskId ?? '', confirm: !!st.confirm }))
          : [blank(), blank()],
      );
      setOpen(true);
    };
    window.addEventListener('dashed:chain-builder', onOpen);
    return () => window.removeEventListener('dashed:chain-builder', onOpen);
  }, []);
  useEffect(() => {
    if (open) requestAnimationFrame(() => nameRef.current?.focus());
  }, [open]);

  const close = () => setOpen(false);
  const save = async (draft: boolean) => {
    const built = builtSteps(drafts, tasks);
    if (!built.steps) {
      setProblem(built.why);
      return;
    }
    setProblem(undefined);
    setBusy(draft ? 'draft' : 'start');
    const chain = await createJobChain({ name: name.trim() || undefined, steps: built.steps, handoff, draft });
    setBusy(null);
    if (chain) setOpen(false);
  };
  const move = (i: number, dir: -1 | 1) =>
    setDrafts((list) => {
      const j = i + dir;
      if (j < 0 || j >= list.length) return list;
      const next = [...list];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const applyDraft = (res: DraftChainResponse) => {
    setName(res.name);
    setHandoff(res.handoff);
    setDrafts(draftedSteps(res));
    setDrafted(true);
    setProblem(undefined);
    setClaudeOpen(false);
  };
  const createAgentFor = (d: Draft) => {
    parkChain({ name, handoff, drafts, drafted, stepKey: d.key });
    setOpen(false);
    useDashed.getState().openAgentEditor({ mode: 'wizard', draft: { claude: true, prefill: d.missing ?? d.prompt } });
  };

  return (
    <>
      <Modal open={open} onClose={close} label="New chain" size="full">
        <div className="cb">
          <header className="cb-head">
            <span className="cb-head__icon" aria-hidden>
              <Link2 />
            </span>
            <div className="cb-head__text">
              <h2 className="cb-head__title">New chain</h2>
              <p className="cb-head__sub">Steps run one after another. Each starts when the one before it finishes.</p>
            </div>
            <IconButton icon={X} label="Close" onClick={close} />
          </header>
          <div className="cb-body">
            {drafted ? (
              <div className="cwc-note" role="note">
                <ClaudeMark size={30} />
                <div className="cwc-note__text">
                  <strong>Drafted by Claude</strong>
                  <p>Check each step, its agent and its words, and change anything you like. Nothing starts until you press Start chain or Save as draft.</p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setClaudeOpen(true)}>
                  Draft again
                </Button>
              </div>
            ) : (
              <CreateWithClaudeButton kind="chain" onClick={() => setClaudeOpen(true)} />
            )}
            <label className="cb-field" htmlFor="cb-name">
              <span className="cb-field__label">Name (optional)</span>
              <input id="cb-name" ref={nameRef} className="input" value={name} maxLength={80} placeholder="For example: SMS provider decision" onChange={(e) => setName(e.target.value)} />
            </label>
            <ol className="cb-steps">
              <AnimatePresence initial={false}>
                {drafts.map((d, i) => (
                  <StepRow
                    key={d.key}
                    d={d}
                    i={i}
                    count={drafts.length}
                    agents={pickable}
                    tasks={tasks}
                    onChange={(next) => setDrafts((list) => list.map((x) => (x.key === d.key ? next : x)))}
                    onMove={(dir) => move(i, dir)}
                    onRemove={() => setDrafts((list) => list.filter((x) => x.key !== d.key))}
                    onCreateAgent={() => createAgentFor(d)}
                  />
                ))}
              </AnimatePresence>
            </ol>
            <div className="cb-more">
              <Button variant="secondary" size="sm" icon={Plus} onClick={() => setDrafts((list) => [...list, blank()])} disabled={drafts.length >= 12}>
                Add a step
              </Button>
              <label className="cb-check">
                <input type="checkbox" checked={handoff} onChange={(e) => setHandoff(e.target.checked)} />
                <span>Give each step the result of the step before it</span>
              </label>
            </div>
            <p className="cb-note">Change agents still wait for your Apply, and anything that needs you shows in Needs you. Nothing sends messages, spends money or goes live by itself.</p>
            {problem ? (
              <p className="cb-problem" role="alert">
                {problem}
              </p>
            ) : null}
          </div>
          <footer className="cb-foot">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="secondary" loading={busy === 'draft'} disabled={!!busy} onClick={() => void save(true)}>
              Save as draft
            </Button>
            <Button variant="primary" loading={busy === 'start'} disabled={!!busy} onClick={() => void save(false)}>
              Start chain
            </Button>
          </footer>
        </div>
      </Modal>
      <CreateWithClaude open={open && claudeOpen} kind="chain" onClose={() => setClaudeOpen(false)} onChainDraft={applyDraft} />
    </>
  );
}
