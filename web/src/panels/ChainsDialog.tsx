// Chains: fixed sequences of agents such as Fix and check and Research to decision.
// Each chain is drawn as a small flow of agents; start one with a prompt or a task, and follow its
// recent runs and reports here.
import { isDone } from '../../../shared/tasks.ts';
import { useMemo, useState } from 'react';
import { ArrowRight, ChevronDown, Play, Workflow, X } from 'lucide-react';
import type { AgentDef, ChainDef, ChainRun } from '../../../shared/types.ts';
import { startChain } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { AgentAvatar, Button, Empty, IconButton, Modal, TimeAgo, cx, fmtDuration, type Tone } from '../ui/kit.tsx';
import { Badge } from './vwKit.tsx';
import { Select } from '../ui/Select.tsx';
import { joinAnd } from './AgentWizard.tsx';
import { FocusScope } from './SkillPicker.tsx';
import './views.css';

const RUN_TONE: Record<ChainRun['status'], Tone> = { running: 'accent', done: 'mint', failed: 'coral', stopped: 'neutral' };
const RUN_LABEL: Record<ChainRun['status'], string> = { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

export function ChainsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chains = useDashed((s) => s.chains);
  const chainRuns = useDashed((s) => s.chainRuns);
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const tasks = useDashed((s) => s.tasks);
  const [startFor, setStartFor] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [taskId, setTaskId] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string>();
  const [report, setReport] = useState<string | null>(null);

  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setStartFor(null);
      setPrompt('');
      setTaskId('');
      setBusy(false);
      setFormError(undefined);
      setReport(null);
    }
  }

  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const runAgent = useMemo(() => new Map(runs.map((r) => [r.id, r.agentId])), [runs]);
  const chainById = useMemo(() => new Map(chains.map((c) => [c.id, c])), [chains]);
  const openTasks = useMemo(() => tasks.filter((t) => !isDone(t)).sort((a, b) => a.title.localeCompare(b.title)), [tasks]);
  const recent = useMemo(() => [...chainRuns].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12), [chainRuns]);

  const beginStart = (id: string) => {
    setStartFor((cur) => (cur === id ? null : id));
    setPrompt('');
    setTaskId('');
    setFormError(undefined);
  };

  const submit = async (chain: ChainDef) => {
    if (!prompt.trim() && !taskId) {
      setFormError('Say what the chain should work on, or choose a task.');
      return;
    }
    setBusy(true);
    const started = await startChain(chain.id, { prompt: prompt.trim() || undefined, taskId: taskId || undefined });
    setBusy(false);
    if (started) {
      setStartFor(null);
      setPrompt('');
      setTaskId('');
    }
  };

  const openRun = (runId: string) => {
    onClose();
    useDashed.getState().selectRun(runId);
  };

  return (
    <Modal open={open} onClose={onClose} label="Chains">
      <FocusScope active={open}>
        <div className="vw-mhead">
          <span className="vw-mhead__icon" aria-hidden>
            <Workflow />
          </span>
          <div className="vw-mhead__text">
            <h2>Chains</h2>
            <p>Agents that work in sequence. Each step hands its result to the next, and you see one report at the end.</p>
          </div>
          <IconButton icon={X} label="Close" className="vw-mhead__close" onClick={onClose} />
        </div>

        <div className="vw-mbody">
          {!chains.length ? (
            <Empty icon={Workflow} title="No chains yet">
              Chains appear here once Dashed has loaded its agents.
            </Empty>
          ) : (
            <div className="vw-chains">
              {chains.map((chain) => (
                <section key={chain.id} className="vw-chain" aria-labelledby={`vw-chain-${chain.id}`}>
                  <div className="vw-chain__head">
                    <div className="vw-chain__text">
                      <h3 id={`vw-chain-${chain.id}`}>{chain.name}</h3>
                      {chain.description ? <p>{chain.description}</p> : null}
                    </div>
                    <Button
                      variant={startFor === chain.id ? 'ghost' : 'quiet'}
                      icon={startFor === chain.id ? undefined : Play}
                      aria-expanded={startFor === chain.id}
                      onClick={() => beginStart(chain.id)}
                    >
                      {startFor === chain.id ? 'Cancel' : 'Start'}
                    </Button>
                  </div>
                  <ChainFlow chain={chain} byId={byId} />
                  {startFor === chain.id ? (
                    <form
                      className="vw-chain__start"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submit(chain);
                      }}
                    >
                      <div className={cx('field', formError && 'vw-field--error')}>
                        <label className="field__label" htmlFor={`vw-chain-prompt-${chain.id}`}>
                          What should it work on?
                        </label>
                        <textarea
                          id={`vw-chain-prompt-${chain.id}`}
                          className="textarea"
                          rows={3}
                          autoFocus
                          value={prompt}
                          aria-invalid={!!formError}
                          aria-describedby={`vw-chain-hint-${chain.id}`}
                          placeholder="For example: the pricing page overflows on small phones."
                          onChange={(e) => {
                            setPrompt(e.target.value);
                            setFormError(undefined);
                          }}
                        />
                        {formError ? (
                          <span className="vw-field__error" id={`vw-chain-hint-${chain.id}`} role="alert">
                            {formError}
                          </span>
                        ) : (
                          <span className="field__hint" id={`vw-chain-hint-${chain.id}`}>
                            The first agent reads this. Later steps get the result of the step before.
                          </span>
                        )}
                      </div>
                      <div className="field">
                        <label className="field__label" htmlFor={`vw-chain-task-${chain.id}`}>
                          Task (optional)
                        </label>
                        <Select
                          id={`vw-chain-task-${chain.id}`}
                          aria-describedby={`vw-chain-task-hint-${chain.id}`}
                          value={taskId}
                          onChange={(v) => {
                            setTaskId(v);
                            setFormError(undefined);
                          }}
                          searchPlaceholder="Search tasks"
                          options={[{ value: '', label: 'No task' }, ...openTasks.map((t) => ({ value: t.id, label: t.title, hint: t.status ? String(t.status) : undefined }))]}
                        />
                        <span className="field__hint" id={`vw-chain-task-hint-${chain.id}`}>
                          The chain's report is linked to this task.
                        </span>
                      </div>
                      <div className="vw-chain__actions">
                        <Button type="submit" variant="accent" icon={Play} loading={busy}>
                          Start {chain.name}
                        </Button>
                      </div>
                    </form>
                  ) : null}
                </section>
              ))}
            </div>
          )}

          <section className="vw-chain-runs" aria-labelledby="vw-chain-runs-title">
            <h3 id="vw-chain-runs-title">Recent chain runs</h3>
            {!recent.length ? (
              <p className="vw-muted">No chain runs yet. Start one above and it appears here.</p>
            ) : (
              <ul className="vw-list">
                {recent.map((cr) => {
                  const chain = chainById.get(cr.chainId);
                  const steps = chain?.steps.length ?? 0;
                  const tookMs = cr.endedAt ? Date.parse(cr.endedAt) - Date.parse(cr.createdAt) : undefined;
                  return (
                    <li key={cr.id} className="vw-crun">
                      <div className="vw-crun__row">
                        <Badge tone={RUN_TONE[cr.status]} dot>
                          {RUN_LABEL[cr.status]}
                        </Badge>
                        <div className="vw-crun__main">
                          <div className="vw-strong">{cr.title}</div>
                          <div className="vw-muted">
                            {chain?.name ?? 'Chain'}
                            {steps ? ` · ${cr.status === 'done' ? `all ${steps} steps` : `step ${Math.min(cr.stepIndex + 1, steps)} of ${steps}`}` : ''}
                            {' · started '}
                            <TimeAgo iso={cr.createdAt} />
                            {tookMs !== undefined && Number.isFinite(tookMs) ? `, took ${fmtDuration(tookMs)}` : ''}
                          </div>
                        </div>
                        <div className="vw-crun__runs">
                          {cr.runIds.map((id) => {
                            const agent = byId.get(runAgent.get(id) ?? '');
                            return (
                              <button
                                key={id}
                                type="button"
                                className="vw-avatar-btn"
                                aria-label={`Open the ${agent?.name ?? 'agent'} run`}
                                title={`Open the ${agent?.name ?? 'agent'} run`}
                                onClick={() => openRun(id)}
                              >
                                <AgentAvatar agent={agent} size={28} />
                              </button>
                            );
                          })}
                        </div>
                        {cr.report ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            iconRight={ChevronDown}
                            className={cx('vw-disclose', report === cr.id && 'vw-disclose--open')}
                            aria-expanded={report === cr.id}
                            onClick={() => setReport((r) => (r === cr.id ? null : cr.id))}
                          >
                            Report
                          </Button>
                        ) : null}
                      </div>
                      {report === cr.id && cr.report ? <div className="vw-report">{cr.report}</div> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <div className="vw-mfoot">
          <span className="vw-spacer" />
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </FocusScope>
    </Modal>
  );
}

function ChainFlow({ chain, byId }: { chain: ChainDef; byId: Map<string, AgentDef> }) {
  return (
    <ol className="vw-flow" aria-label={`Steps in ${chain.name}`}>
      {chain.steps.map((step, i) => {
        const group = [step.agentId, ...(step.alongside ?? [])];
        const names = group.map((id) => byId.get(id)?.name ?? id);
        return (
          <li key={i} className="vw-flow__item">
            {i > 0 ? <ArrowRight className="vw-flow__arrow" aria-hidden /> : null}
            <span className="vw-flow__step">
              <span className="vw-flow__stack" aria-hidden>
                {group.map((id) => (
                  <AgentAvatar key={id} agent={byId.get(id)} size={26} />
                ))}
              </span>
              <span className="vw-flow__names">
                {joinAnd(names)}
                {group.length > 1 ? <span className="vw-sr"> at the same time</span> : null}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
