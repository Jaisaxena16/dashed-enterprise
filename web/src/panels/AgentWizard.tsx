// New agent: the one start of "create your own agent" (Agents page, Home's studio header, Ctrl K "new agent"). Three ways
// in, all ending in the same editor (panels/AgentEditor.tsx) where every field, the look in the studio included, can be
// changed before saving: Create with Claude at the top (panels/CreateWithClaude.tsx: describe it, answer any questions,
// and Claude drafts every field with a reason for each choice), start from a copy of an agent you already have, or start
// blank. A draft handed over by the command bar ("new agent: <sentence>") opens on the review step. This file also holds the plain-English vocabulary for agent
// fields, so the roster, the editor and the import dialog all describe an agent in the same words.
import { useId, useRef, useState } from 'react';
import { ArrowLeft, Copy, PenLine, Sparkles, WandSparkles, X } from 'lucide-react';
import { ROUTES, type AgentInput, type DraftAgentResponse } from '../../../shared/api.ts';
import {
  MODEL_LABELS,
  type AgentDef,
  type AgentSource,
  type DashedToolGroup,
  type Effort,
  type ModelId,
  type PermissionLevel,
  type SkillMode,
} from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { AgentAvatar, AgentMark, Button, IconButton, Modal, cx } from '../ui/kit.tsx';
import { Select } from '../ui/Select.tsx';
import { CreateWithClaude, CreateWithClaudeButton } from './CreateWithClaude.tsx';
import { FocusScope } from './SkillPicker.tsx';
import { duplicateDraft } from './agentForm.ts';
import { figureLook, startingLook } from '../mission/figure.ts';
import './views.css';
import './look.css';

// ---------------------------------------------------------------- shared vocabulary

export const PERMISSION_LABEL: Record<PermissionLevel, string> = {
  read: 'Looks and reports',
  change: 'Changes things with approval',
};

export const PERMISSION_HINT: Record<PermissionLevel, string> = {
  read: 'Reads, searches and reports back. It can only write inside its own run folder.',
  change:
    'Can also edit files. In a git project it works on a private branch and you approve one final set of changes. Anywhere else, every edit asks you first.',
};

export const SKILL_MODE_LABEL: Record<SkillMode, string> = { auto: 'Automatic', all: 'All skills', only: 'Only these' };

export const SKILL_MODE_HINT: Record<SkillMode, string> = {
  auto: 'Its core skills, plus the skills the Skill Router picks for each task.',
  all: 'Every skill on this computer is offered on every run.',
  only: 'Only the core skills chosen below. Nothing is added automatically.',
};

export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const EFFORT_LABEL: Record<Effort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Maximum',
};

export const MODELS: ModelId[] = ['default', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

export const DASHED_TOOLS: DashedToolGroup[] = ['git', 'tests', 'notion', 'sessions'];
export const DASHED_TOOL_INFO: Record<DashedToolGroup, { label: string; hint: string }> = {
  git: { label: 'Git', hint: 'History, status and diffs in its working folder. Dashed never pushes.' },
  tests: { label: 'Tests', hint: 'Runs the project tests in its working folder.' },
  notion: { label: 'Notion', hint: 'Works with your tasks, and with Notion when you have connected it.' },
  sessions: { label: 'Claude Code sessions', hint: 'Reads recent sessions on this computer and what they were working on.' },
};

export const SOURCE_LABEL: Record<AgentSource, string> = {
  builtin: 'Built in',
  custom: 'Custom',
  'claude-code': 'Claude Code',
  plugin: 'Plugin',
  crewai: 'CrewAI',
  autogen: 'AutoGen',
};

export const FIELD_LABEL: Partial<Record<keyof AgentInput, string>> = {
  name: 'Name',
  role: 'Role',
  instructions: 'Brief',
  color: 'Colour',
  icon: 'Icon',
  model: 'Model',
  effort: 'Thinking effort',
  level: 'Permission',
  allowWeb: 'Web access',
  allowShell: 'Terminal commands',
  coreSkills: 'Core skills',
  skillMode: 'Skills',
  mcpServers: 'MCP servers',
  dashedTools: 'Dashed tools',
  folder: 'Working folder',
  useWorktree: 'Private branch',
  maxTurns: 'Turn limit',
  maxBudgetUsd: 'Budget per run',
  autoStart: 'Starts on its own',
  saveAsClaudeAgent: 'Claude Code agent',
};

/** "a", "a and b", "a, b and c". */
export function joinAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export function isDraftResponse(v: unknown): v is DraftAgentResponse {
  if (!v || typeof v !== 'object') return false;
  const d = (v as { draft?: unknown }).draft;
  return !!d && typeof d === 'object';
}

/** What Create with Claude adds to a draft it hands the editor: the "Drafted by Claude" note and what goes in it. */
export interface DraftMeta {
  drafted: boolean;
  mayAdd: { id: string; reason: string }[];
  nameNote?: string;
  fallback?: boolean;
}

/** The editor's starting draft from Create with Claude (or a command bar draft opened in the editor). */
export function claudeDraft(res: DraftAgentResponse): DraftAgentResponse & { drafted: true } {
  return { ...res, drafted: true };
}

/** What the command bar or the wizard hands over: a DraftAgentResponse or a bare AgentInput. */
export function readDraft(v: unknown): { input?: AgentInput; why: Record<string, string>; meta?: DraftMeta } {
  if (isDraftResponse(v)) {
    const why = v.why && typeof v.why === 'object' ? v.why : {};
    const drafted = (v as { drafted?: unknown }).drafted === true;
    const meta: DraftMeta | undefined = drafted
      ? { drafted, mayAdd: Array.isArray(v.mayAdd) ? v.mayAdd.filter((m) => m && typeof m.id === 'string') : [], nameNote: v.nameNote, fallback: v.fallback === true }
      : undefined;
    return { input: v.draft, why, ...(meta ? { meta } : {}) };
  }
  if (v && typeof v === 'object' && typeof (v as { name?: unknown }).name === 'string') return { input: v as AgentInput, why: {} };
  return { why: {} };
}

/** One field of a drafted agent in plain English. */
export function describeField(key: keyof AgentInput, input: AgentInput): string {
  switch (key) {
    case 'model':
      return MODEL_LABELS[input.model ?? 'default'] ?? String(input.model);
    case 'effort':
      return input.effort ? EFFORT_LABEL[input.effort] : 'Automatic';
    case 'level':
      return PERMISSION_LABEL[input.level ?? 'read'];
    case 'allowWeb':
      return input.allowWeb ? 'Can search the web and read pages' : 'No web access';
    case 'allowShell':
      return input.allowShell ? 'Can run terminal commands, and each one asks you first' : 'No terminal commands';
    case 'skillMode':
      return SKILL_MODE_LABEL[input.skillMode ?? 'auto'];
    case 'coreSkills':
      return input.coreSkills?.length ? joinAnd(input.coreSkills) : 'None';
    case 'mcpServers':
      return input.mcpServers?.length ? joinAnd(input.mcpServers) : 'None';
    case 'dashedTools':
      return input.dashedTools?.length ? joinAnd(input.dashedTools.map((t) => DASHED_TOOL_INFO[t]?.label ?? t)) : 'None';
    case 'folder':
      return input.folder || 'The first agent folder in Settings';
    case 'useWorktree':
      return input.useWorktree === false ? 'Edits the folder directly' : 'Works on a private branch in git projects';
    case 'maxTurns':
      return input.maxTurns ? `${input.maxTurns} turns` : 'The standard limit';
    case 'maxBudgetUsd':
      return input.maxBudgetUsd ? `$${input.maxBudgetUsd} API-equivalent` : 'No limit';
    case 'autoStart':
      return input.autoStart ? 'Yes, while it only looks and reports' : 'No, it waits to be asked';
    case 'saveAsClaudeAgent':
      return input.saveAsClaudeAgent ? 'Also saved for Claude Code sessions' : 'Dashed only';
    default: {
      const v = input[key];
      return Array.isArray(v) ? joinAnd(v.map(String)) : v === undefined ? '' : String(v);
    }
  }
}

// ---------------------------------------------------------------- the wizard

type Step = 'start' | 'review';

const REVIEW_FIELDS: (keyof AgentInput)[] = [
  'model',
  'effort',
  'level',
  'allowWeb',
  'allowShell',
  'skillMode',
  'coreSkills',
  'mcpServers',
  'dashedTools',
  'folder',
  'useWorktree',
  'maxTurns',
  'maxBudgetUsd',
  'autoStart',
];

export function AgentWizard({ open, draft, onClose }: { open: boolean; draft?: unknown; onClose: () => void }) {
  const [step, setStep] = useState<Step>('start');
  const [result, setResult] = useState<{ input: AgentInput; why: Record<string, string> } | null>(null);
  const [saving, setSaving] = useState(false);
  const [fullBrief, setFullBrief] = useState(false);
  const [copyFrom, setCopyFrom] = useState('');
  const [claude, setClaude] = useState<{ open: boolean; prefill?: string }>({ open: false });
  const agents = useDashed((s) => s.agents);
  const uid = useId();
  const seq = useRef(0);

  // Start fresh every time the wizard opens. A draft handed over (from the command bar) skips to review; a request to
  // create with Claude (the chain builder's "create one with Claude") opens the panel with its words.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      const handed = readDraft(draft);
      const ask = draft && typeof draft === 'object' && (draft as { claude?: unknown }).claude === true ? (draft as { prefill?: unknown }).prefill : undefined;
      setResult(handed.input ? { input: handed.input, why: handed.why } : null);
      setStep(handed.input ? 'review' : 'start');
      setSaving(false);
      setFullBrief(false);
      setCopyFrom('');
      setClaude(ask !== undefined ? { open: true, prefill: typeof ask === 'string' ? ask : '' } : { open: false });
    }
  }

  const close = () => {
    seq.current++;
    onClose();
  };

  const toEditor = () => {
    if (!result) return;
    seq.current++;
    useDashed.getState().openAgentEditor({ mode: 'new', draft: { draft: result.input, why: result.why, drafted: true } });
  };

  const blank = () => {
    seq.current++;
    useDashed.getState().openAgentEditor({ mode: 'new' });
  };

  const startFromCopy = () => {
    const source = agents.find((a) => a.id === copyFrom);
    if (!source) return;
    seq.current++;
    useDashed.getState().openAgentEditor({ mode: 'new', draft: duplicateDraft(source, agents) });
  };

  const saveAsDrafted = async () => {
    if (!result) return;
    setSaving(true);
    try {
      // A drafted agent starts with the accessory its icon suggests, in a colour few others wear.
      const worn = agents.map((a) => figureLook(a.id, a.look).color ?? '').filter(Boolean);
      const body: AgentInput = result.input.look ? result.input : { ...result.input, look: startingLook(result.input.icon, worn) };
      const agent = await api.post<AgentDef>(path(ROUTES.agentsCreate), body);
      const st = useDashed.getState();
      if (agent?.id) st.apply({ t: 'agent', agent });
      st.toast('success', `${agent?.name ?? result.input.name} is ready to work.`);
      onClose();
    } catch (err) {
      useDashed.getState().toast('error', `Dashed could not save the agent. ${errorText(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const reviewing = step === 'review' && result;
  const input = result?.input;
  const why = result?.why ?? {};

  return (
    <>
      <Modal open={open} onClose={close} label="New agent" size="full">
        <FocusScope active={open && !claude.open}>
          <div className="vw-mhead">
            <span className="vw-mhead__icon" aria-hidden>
              <WandSparkles />
            </span>
            <div className="vw-mhead__text">
              <h2>{reviewing ? 'Check the drafted agent' : 'New agent'}</h2>
              <p>
                {reviewing
                  ? 'Claude explains each choice. Open it in the editor to change anything, its look in the studio included, before you save.'
                  : 'Let Claude draft it from a description, copy an agent you already have, or start blank. You can change everything before saving.'}
              </p>
            </div>
            <IconButton icon={X} label="Close" className="vw-mhead__close" onClick={close} />
          </div>

          {reviewing && input ? (
            <div className="vw-mbody">
              <div className="vw-review__who">
                <AgentAvatar agent={{ color: input.color ?? '#1D1D1F', icon: input.icon ?? 'bot', name: input.name }} size={52} />
                <div className="vw-review__id">
                  <div className="vw-review__name">{input.name || 'Unnamed agent'}</div>
                  <div className="vw-review__role">{input.role}</div>
                </div>
              </div>
              {why.role || why.name ? (
                <p className="vw-why">
                  <Sparkles aria-hidden />
                  <span>{why.role ?? why.name}</span>
                </p>
              ) : null}

              <dl className="vw-review">
                {REVIEW_FIELDS.map((key) => {
                  const reason = why[key];
                  if (input[key] === undefined && !reason) return null;
                  return (
                    <div key={key} className="vw-review__row">
                      <dt>{FIELD_LABEL[key] ?? key}</dt>
                      <dd>
                        <span>{describeField(key, input)}</span>
                        {reason ? (
                          <span className="vw-why">
                            <Sparkles aria-hidden />
                            <span>{reason}</span>
                          </span>
                        ) : null}
                      </dd>
                    </div>
                  );
                })}
              </dl>

              <div className="vw-review__brief">
                <h3>Brief</h3>
                {why.instructions ? (
                  <p className="vw-why">
                    <Sparkles aria-hidden />
                    <span>{why.instructions}</span>
                  </p>
                ) : null}
                <div className={cx('vw-brief', !fullBrief && 'vw-brief--clamped')}>{input.instructions || 'No brief was drafted.'}</div>
                {(input.instructions ?? '').length > 420 ? (
                  <Button variant="ghost" size="sm" onClick={() => setFullBrief((v) => !v)}>
                    {fullBrief ? 'Show less' : 'Show the full brief'}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="vw-mbody">
              <CreateWithClaudeButton kind="agent" onClick={() => setClaude({ open: true })} />

              {agents.length ? (
                <div className="na-start">
                  <div className="field">
                    <label className="field__label" htmlFor={`${uid}-copy`}>
                      Or start from an agent you already have
                    </label>
                    <Select
                      id={`${uid}-copy`}
                      value={copyFrom}
                      onChange={setCopyFrom}
                      placeholder="Choose an agent to copy"
                      searchPlaceholder="Search agents"
                      options={agents.map((a) => ({ value: a.id, label: a.name, hint: a.role, keywords: a.role, icon: <AgentMark agent={a} size={26} lamp={false} /> }))}
                    />
                  </div>
                  <Button variant="quiet" icon={Copy} disabled={!copyFrom} onClick={startFromCopy}>
                    Copy and edit
                  </Button>
                </div>
              ) : null}
            </div>
          )}

          <div className="vw-mfoot">
            {reviewing ? (
              <>
                <Button variant="ghost" icon={ArrowLeft} onClick={() => setStep('start')}>
                  Back
                </Button>
                <span className="vw-spacer" />
                <Button variant="quiet" loading={saving} onClick={saveAsDrafted}>
                  Save as drafted
                </Button>
                <Button variant="accent" icon={PenLine} onClick={toEditor}>
                  Open in the editor
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={blank}>
                  Start from a blank agent
                </Button>
                <span className="vw-spacer" />
                <Button variant="ghost" onClick={close}>
                  Cancel
                </Button>
              </>
            )}
          </div>
        </FocusScope>
      </Modal>
      <CreateWithClaude
        open={open && claude.open}
        kind="agent"
        prefill={claude.prefill}
        onClose={() => setClaude({ open: false })}
        onAgentDraft={(res) => {
          seq.current++;
          useDashed.getState().openAgentEditor({ mode: 'new', draft: claudeDraft(res) });
        }}
      />
    </>
  );
}
