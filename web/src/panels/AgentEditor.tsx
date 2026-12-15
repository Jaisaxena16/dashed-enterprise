// Agent editor, and the host that shows the right agent dialog for store.agentEditor:
// 'new' and 'edit' open this editor, 'wizard' the New agent start (describe, copy or blank), 'import' the import
// dialog, 'chains' the chains dialog and 'reorder' the order of the agents.
// The editor is the one form for creating your own agent and for changing any agent later (
// own agent"): identity, its look in the studio with a live 3D preview, the brief, behaviour, skills and tools, limits,
// and pause. Grants and the safety policy are not fields here: nothing in this form can widen what server/agents/policy.ts
// allows.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Copy, Globe, Lock, Pause, Plus, Sparkles, SquareTerminal, Trash2, type LucideIcon } from 'lucide-react';
import { ClaudeMark, CreateWithClaude, CreateWithClaudeButton } from './CreateWithClaude.tsx';
import { Select, Suggest } from '../ui/Select.tsx';
import { takeParkedChain, parkedChainWaiting, setParkedAgent } from '../home/chainPark.ts';
import { ROUTES, type AgentInput, type GrantsResponse, type SuggestResponse } from '../../../shared/api.ts';
import { AGENT_COLORS, colorForIndex } from '../../../shared/palette.ts';
import {
  MODEL_LABELS,
  type AgentDef,
  type AgentLook,
  type DashedToolGroup,
  type Effort,
  type Grant,
  type McpRisk,
  type McpServerInfo,
  type ModelId,
  type PermissionLevel,
  type SkillMode,
} from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { examplePath } from '../platform.ts';
import { useDashed, type DashedState } from '../store.ts';
import { SkelRows } from '../ui/Boot.tsx';
import { AGENT_ICONS, AgentAvatar, Button, Drawer, Empty, Segmented, Spinner, Thinking, TimeAgo, Toggle, cx, shortPath, type Tone } from '../ui/kit.tsx';
import { Badge } from './vwKit.tsx';
import {
  AgentWizard,
  DASHED_TOOLS,
  DASHED_TOOL_INFO,
  EFFORTS,
  EFFORT_LABEL,
  MODELS,
  PERMISSION_HINT,
  PERMISSION_LABEL,
  SKILL_MODE_HINT,
  SKILL_MODE_LABEL,
  claudeDraft,
  readDraft,
  type DraftMeta,
} from './AgentWizard.tsx';
import { ChainsDialog } from './ChainsDialog.tsx';
import { ProjectsDialog } from './ProjectsDialog.tsx';
import { SchedulesDialog } from './SchedulesDialog.tsx';
import { ReportsDialog } from './ReportsDialog.tsx';
import { ImportDialog } from './ImportDialog.tsx';
import { LookPicker, radioKeys } from './LookPicker.tsx';
import { MAX_BUDGET, MAX_TURNS, duplicateDraft, validateForm } from './agentForm.ts';


import { ReorderDialog } from './ReorderDialog.tsx';
import { editableLook, figureLook, startingLook } from '../mission/figure.ts';
import { SkillPicker, useApiGet, useMcpCatalogue, useSkillCatalogue } from './SkillPicker.tsx';

type EditorState = DashedState['agentEditor'];

// ---------------------------------------------------------------- host

/** Renders the right agent dialog for store.agentEditor (new, edit, wizard, import, chains). */
export function AgentEditorHost() {
  const editor = useDashed((s) => s.agentEditor);
  const close = useCallback(() => {
    useDashed.getState().openAgentEditor(undefined);
    takeParkedChain();
  }, []);
  const mode = editor?.mode;
  return (
    <>
      <AgentEditorDrawer editor={mode === 'new' || mode === 'edit' ? editor : undefined} onClose={close} />
      <AgentWizard open={mode === 'wizard'} draft={mode === 'wizard' ? editor?.draft : undefined} onClose={close} />
      <ImportDialog open={mode === 'import'} onClose={close} />
      <ChainsDialog open={mode === 'chains'} onClose={close} />
      <SchedulesDialog open={mode === 'schedules'} onClose={close} />
      <ReportsDialog open={mode === 'reports'} onClose={close} />
      <ProjectsDialog open={mode === 'projects'} onClose={close} />
      <ReorderDialog open={mode === 'reorder'} onClose={close} />
    </>
  );
}

// ---------------------------------------------------------------- form model

interface Form {
  name: string;
  role: string;
  instructions: string;
  color: string;
  icon: string;
  model: ModelId;
  effort: Effort | '';
  level: PermissionLevel;
  allowWeb: boolean;
  allowShell: boolean;
  coreSkills: string[];
  skillMode: SkillMode;
  mcpServers: string[];
  dashedTools: DashedToolGroup[];
  folder: string;
  useWorktree: boolean;
  maxTurns: string;
  maxBudgetUsd: string;
  dailyLimitUsd: string;
  autoStart: boolean;
  saveAsClaudeAgent: boolean;
  look: AgentLook;
  paused: boolean;
}
type FormErrors = Partial<Record<keyof Form, string>>;

const DEFAULT_TURNS = 40;
const NO_ROOTS: string[] = [];

const RISK_LABEL: Record<McpRisk, string> = {
  read: 'Reads only',
  write: 'Can change things',
  external: 'Reaches outside services',
  spend: 'Can spend money',
};
const RISK_TONE: Record<McpRisk, Tone> = { read: 'mint', write: 'amber', external: 'iris', spend: 'coral' };
const SCOPE_LABEL: Record<McpServerInfo['scope'], string> = {
  dashed: 'Built into Dashed',
  user: 'One of your Claude Code servers',
  project: 'Project server',
  plugin: 'Plugin server',
};
const GRANT_LABEL: Record<Grant['tool'], string> = { Edit: 'Edit files', Write: 'Create files', Bash: 'Run commands' };

const iconLabel = (key: string) => {
  const s = key.replace(/-/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function freeColor(agents: AgentDef[]): string {
  const used = new Set(agents.map((a) => a.color.toLowerCase()));
  return AGENT_COLORS.find((c) => !used.has(c.toLowerCase())) ?? colorForIndex(agents.length);
}

/** The accessory colour every agent in the studio wears now, so a new agent can start in one few others wear. */
const wornColours = (agents: AgentDef[]) => agents.map((a) => figureLook(a.id, a.look).color ?? '').filter(Boolean);

function formFrom(input: Partial<AgentInput>, agents: AgentDef[], agentId?: string): Form {
  return {
    name: input.name ?? '',
    role: input.role ?? '',
    instructions: input.instructions ?? '',
    color: input.color ?? freeColor(agents),
    icon: input.icon ?? 'bot',
    model: input.model ?? 'default',
    effort: input.effort ?? '',
    level: input.level ?? 'read',
    allowWeb: input.allowWeb ?? false,
    allowShell: input.allowShell ?? false,
    coreSkills: [...(input.coreSkills ?? [])],
    skillMode: input.skillMode ?? 'auto',
    mcpServers: [...(input.mcpServers ?? [])],
    dashedTools: [...(input.dashedTools ?? [])],
    folder: input.folder ?? '',
    useWorktree: input.useWorktree ?? true,
    maxTurns: String(input.maxTurns ?? DEFAULT_TURNS),
    maxBudgetUsd: typeof input.maxBudgetUsd === 'number' ? String(input.maxBudgetUsd) : '',
    dailyLimitUsd: typeof input.dailyLimitUsd === 'number' ? String(input.dailyLimitUsd) : '',
    autoStart: input.autoStart ?? false,
    saveAsClaudeAgent: input.saveAsClaudeAgent ?? false,
    look: input.look ? { ...input.look } : agentId ? editableLook(agentId) : startingLook(input.icon, wornColours(agents)),
    paused: input.paused ?? false,
  };
}

function formFromAgent(a: AgentDef, agents: AgentDef[]): Form {
  return formFrom(
    {
      name: a.name,
      role: a.role,
      instructions: a.instructions,
      color: a.color,
      icon: a.icon,
      model: a.model,
      effort: a.effort,
      level: a.level,
      allowWeb: a.allowWeb,
      allowShell: a.allowShell,
      coreSkills: a.coreSkills,
      skillMode: a.skillMode,
      mcpServers: a.mcpServers,
      dashedTools: a.dashedTools,
      folder: a.folder,
      useWorktree: a.useWorktree,
      maxTurns: a.maxTurns,
      maxBudgetUsd: a.maxBudgetUsd,
      dailyLimitUsd: a.dailyLimitUsd,
      autoStart: a.autoStart,
      look: editableLook(a.id, a.look),
      paused: !!a.paused,
    },
    agents,
    a.id,
  );
}

/** The request body. `before` is the form as it was loaded, so a cleared folder is sent as empty, and the look and
 * pause go only when they changed (a built-in keeps following its default look until you change it). */
function toInput(f: Form, before: Form, isNew: boolean): AgentInput {
  const input: AgentInput = {
    name: f.name.trim(),
    role: f.role.trim(),
    instructions: f.instructions.trim(),
    color: f.color,
    icon: f.icon,
    model: f.model,
    level: f.level,
    allowWeb: f.allowWeb,
    allowShell: f.allowShell,
    coreSkills: f.coreSkills,
    skillMode: f.skillMode,
    mcpServers: f.mcpServers,
    dashedTools: f.dashedTools,
    useWorktree: f.useWorktree,
    maxTurns: Math.round(Number(f.maxTurns)),
    autoStart: f.level === 'read' ? f.autoStart : false,
    saveAsClaudeAgent: f.saveAsClaudeAgent,
  };
  if (f.effort) input.effort = f.effort;
  if (f.folder.trim()) input.folder = f.folder.trim();
  else if (before.folder.trim()) input.folder = '';
  if (f.maxBudgetUsd.trim()) input.maxBudgetUsd = Number(f.maxBudgetUsd);
  if (f.dailyLimitUsd.trim()) input.dailyLimitUsd = Number(f.dailyLimitUsd);
  else if (before.dailyLimitUsd.trim()) input.dailyLimitUsd = null; // cleared: no daily limit any more
  if (isNew || f.look.prop !== before.look.prop || f.look.color.toLowerCase() !== before.look.color.toLowerCase()) input.look = { ...f.look };
  if (!isNew && f.paused !== before.paused) input.paused = f.paused;
  return input;
}

const FIELD_ORDER: (keyof Form)[] = ['name', 'role', 'instructions', 'folder', 'maxTurns', 'maxBudgetUsd', 'dailyLimitUsd'];

/** The editor's sections, in order, for the jump list at the top. */
const SECTIONS: { id: string; label: string }[] = [
  { id: 'who', label: 'Identity' },
  { id: 'look', label: 'Look' },
  { id: 'brief', label: 'Brief' },
  { id: 'perm', label: 'Behaviour' },
  { id: 'skills', label: 'Skills' },
  { id: 'mcp', label: 'MCP servers' },
  { id: 'tools', label: 'Dashed tools' },
  { id: 'where', label: 'Limits' },
];

function initialFor(editor: NonNullable<EditorState>, agents: AgentDef[]): { form: Form; why: Record<string, string>; agentId?: string; missing: boolean; meta?: DraftMeta } {
  if (editor.mode === 'edit') {
    const agent = agents.find((a) => a.id === editor.agentId);
    if (!agent) return { form: formFrom({}, agents), why: {}, agentId: editor.agentId, missing: true };
    return { form: formFromAgent(agent, agents), why: {}, agentId: agent.id, missing: false };
  }
  const { input, why, meta } = readDraft(editor.draft);
  return { form: formFrom(input ?? {}, agents), why, missing: false, meta };
}

// ---------------------------------------------------------------- editor drawer

function AgentEditorDrawer({ editor, onClose }: { editor?: EditorState; onClose: () => void }) {
  const open = editor?.mode === 'new' || editor?.mode === 'edit';
  const agents = useDashed((s) => s.agents);
  const roots = useDashed((s) => s.settings?.roots ?? NO_ROOTS);
  const uid = useId();

  const [prev, setPrev] = useState<EditorState>(undefined);
  const [form, setForm] = useState<Form>(() => formFrom({}, []));
  const [initial, setInitial] = useState<Form>(form);
  const [why, setWhy] = useState<Record<string, string>>({});
  const [meta, setMeta] = useState<DraftMeta>();
  const [claudeOpen, setClaudeOpen] = useState(false);
  const [agentId, setAgentId] = useState<string>();
  const [missing, setMissing] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [touched, setTouched] = useState<Set<keyof Form>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false); // set at once, so a second Ctrl+Enter before the next render cannot save twice
  const [confirm, setConfirm] = useState<'discard' | 'delete' | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [suggRaw, setSugg] = useState<SuggestResponse | null>(null);
  const [suggStateRaw, setSuggState] = useState<'idle' | 'loading' | 'error'>('idle');
  const suggSeq = useRef(0);

  // Each time the editor opens on something new, load it fresh.
  if (editor !== prev) {
    setPrev(editor);
    if (open && editor) {
      const init = initialFor(editor, agents);
      setForm(init.form);
      setInitial(init.form);
      setWhy(init.why);
      setMeta(init.meta);
      setClaudeOpen(false);
      setAgentId(init.agentId);
      setMissing(init.missing);
      setShowErrors(false);
      setTouched(new Set());
      setSaving(false);
      setConfirm(null);
      setDeleting(false);
      setSugg(null);
      setSuggState('idle');
    }
  }

  const agent = agentId ? agents.find((a) => a.id === agentId) : undefined;
  const gone = missing || (!!agentId && !agent && !deleting);
  const canDelete = !!agent && !agent.builtin && agent.source !== 'builtin';
  const errors = useMemo(() => validateForm(form, agents, agentId) as FormErrors, [form, agents, agentId]);
  const errorCount = Object.keys(errors).length;
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const shown = (k: keyof Form) => (showErrors || touched.has(k) ? errors[k] : undefined);
  const touch = (k: keyof Form) => setTouched((t) => (t.has(k) ? t : new Set(t).add(k)));

  const set = useCallback(<K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setConfirm((c) => (c === 'discard' ? null : c));
  }, []);

  // ------------------------------------------------ live suggestions, debounced 600 ms
  const suggKey = `${form.name.trim()}\u0000${form.role.trim()}\u0000${form.instructions.trim()}`;
  const enough = form.role.trim().length + form.instructions.trim().length >= 12;
  const sugg = enough ? suggRaw : null;
  const suggState = enough ? suggStateRaw : 'idle';
  useEffect(() => {
    if (!open || gone) return;
    const [name = '', role = '', instructions = ''] = suggKey.split('\u0000');
    const mine = ++suggSeq.current;
    // Too little text: nothing to ask. The suggestions are hidden by `enough` while rendering, so no state is set here
    // on every keystroke (that is the React #185 loop class, see tests/fx-panels.test.ts).
    if (!enough) return;
    const timer = setTimeout(async () => {
      setSuggState('loading');
      try {
        const res = await api.post<SuggestResponse>(path(ROUTES.agentsSuggest), { name, role, instructions });
        if (mine !== suggSeq.current) return;
        setSugg(res && typeof res === 'object' ? res : null);
        setSuggState('idle');
      } catch {
        if (mine === suggSeq.current) setSuggState('error');
      }
    }, 600);
    return () => clearTimeout(timer);
    // enough follows suggKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggKey, open, gone]);

  // The kit Drawer leaves focus where it was, so start keyboard users on the name field.
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => {
      const field = document.getElementById(`${uid}-name`);
      if (field && !field.contains(document.activeElement)) field.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [open, editor, uid]);

  // ------------------------------------------------ actions
  const requestClose = () => {
    if (saving || deleting) return;
    if (dirty && !gone) setConfirm('discard');
    else onClose();
  };

  const save = async () => {
    if (savingRef.current || deleting) return;
    setShowErrors(true);
    if (errorCount) {
      const first = FIELD_ORDER.find((k) => errors[k]);
      if (first) document.getElementById(`${uid}-${first}`)?.focus();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const st = useDashed.getState();
    try {
      const input = toInput(form, initial, !agentId);
      const saved = agentId
        ? await api.put<AgentDef>(path(ROUTES.agentsUpdate, { id: agentId }), input)
        : await api.post<AgentDef>(path(ROUTES.agentsCreate), input);
      if (saved?.id) st.apply({ t: 'agent', agent: saved });
      const name = saved?.name ?? input.name;
      st.toast('success', agentId ? `Saved ${name}.` : `${name} is ready to work.`);
      if (!agentId && saved?.id && parkedChainWaiting()) setParkedAgent(saved.id);
      savingRef.current = false;
      setSaving(false);
      onClose();
    } catch (err) {
      savingRef.current = false;
      setSaving(false);
      st.toast('error', `Dashed could not save the agent. ${errorText(err)}`);
    }
  };

  const duplicate = () => {
    if (!agent || saving || deleting) return;
    useDashed.getState().openAgentEditor({ mode: 'new', draft: duplicateDraft(agent, agents) });
  };

  const jump = (id: string) => {
    const el = document.getElementById(`${uid}-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.focus({ preventScroll: true });
  };

  const remove = async () => {
    if (!agent) return;
    setDeleting(true);
    const st = useDashed.getState();
    try {
      await api.del(path(ROUTES.agentsRemove, { id: agent.id }));
      st.apply({ t: 'agent.removed', id: agent.id });
      st.toast('success', `Deleted ${agent.name}.`);
      onClose();
    } catch (err) {
      st.toast('error', `Dashed could not delete ${agent.name}. ${errorText(err)}`);
    } finally {
      setDeleting(false);
      setConfirm(null);
    }
  };

  const suggLoading = suggState === 'loading';
  const suggestedMcp = (sugg?.mcpServers ?? []).filter((s) => !form.mcpServers.includes(s.name));
  const suggestedTools = (sugg?.dashedTools ?? []).filter((t) => !form.dashedTools.includes(t) && DASHED_TOOL_INFO[t]);

  const title = (
    <span className="vw-ed__title">
      <span className="vw-ed__name">{form.name.trim() || (agentId ? 'Agent' : 'Untitled agent')}</span>
      <span className="vw-ed__mode">{agentId ? 'Edit agent' : 'New agent'}</span>
    </span>
  );

  const footer = gone ? (
    <>
      <span className="vw-spacer" />
      <Button variant="primary" onClick={onClose}>
        Close
      </Button>
    </>
  ) : confirm === 'discard' ? (
    <div className="vw-confirm" role="alertdialog" aria-labelledby={`${uid}-discard`}>
      <span className="vw-confirm__text" id={`${uid}-discard`}>
        You have changes that are not saved.
      </span>
      <Button variant="ghost" onClick={() => setConfirm(null)}>
        Keep editing
      </Button>
      <Button variant="danger" onClick={onClose}>
        Discard changes
      </Button>
    </div>
  ) : confirm === 'delete' ? (
    <div className="vw-confirm" role="alertdialog" aria-labelledby={`${uid}-delete`}>
      <span className="vw-confirm__text" id={`${uid}-delete`}>
        Delete {agent?.name}? Its past runs stay in Runs. This cannot be undone.
      </span>
      <Button variant="ghost" onClick={() => setConfirm(null)}>
        Keep it
      </Button>
      <Button variant="danger" icon={Trash2} loading={deleting} onClick={remove}>
        Delete agent
      </Button>
    </div>
  ) : (
    <>
      {canDelete ? (
        <Button variant="danger" icon={Trash2} onClick={() => setConfirm('delete')}>
          Delete
        </Button>
      ) : null}
      {agent ? (
        <Button variant="ghost" icon={Copy} onClick={duplicate}>
          Duplicate
        </Button>
      ) : null}
      <span className="vw-spacer" />
      {showErrors && errorCount ? (
        <span className="vw-foot-error" role="alert">
          {errorCount === 1 ? 'One field needs attention.' : `${errorCount} fields need attention.`}
        </span>
      ) : null}
      <Button variant="ghost" onClick={requestClose}>
        Cancel
      </Button>
      <Button variant="primary" loading={saving} onClick={save}>
        {agentId ? 'Save changes' : 'Create agent'}
      </Button>
    </>
  );

  return (
    <>
    <CreateWithClaude
      open={open && claudeOpen}
      kind="agent"
      onClose={() => setClaudeOpen(false)}
      onAgentDraft={(res) => useDashed.getState().openAgentEditor({ mode: 'new', draft: claudeDraft(res) })}
    />
    <Drawer
      open={open}
      onClose={requestClose}
      width={880}
      title={title}
      icon={<AgentAvatar agent={{ color: form.color, icon: form.icon, name: form.name }} size={40} />}
      footer={footer}
    >
      {gone ? (
        <Empty icon={AlertTriangle} title="This agent no longer exists">
          It may have been deleted in another window. Close the editor to carry on.
        </Empty>
      ) : (
        <div
          className="vw-ed"
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              void save();
            }
          }}
        >
          {!agentId ? (
            meta?.drafted ? (
              <DraftedNote
                meta={meta}
                coreSkills={form.coreSkills}
                onAdd={(id) => set('coreSkills', form.coreSkills.includes(id) ? form.coreSkills : [...form.coreSkills, id])}
                onRedo={() => setClaudeOpen(true)}
              />
            ) : (
              <div className="vw-ed__claude">
                <CreateWithClaudeButton kind="agent" compact onClick={() => setClaudeOpen(true)} />
                <span className="vw-ed__claude-hint">Describe the agent and Claude fills in every field below for you to check.</span>
              </div>
            )
          ) : null}
          <nav className="na-jump" aria-label="Sections of this form">
            {SECTIONS.map((sec) => (
              <button key={sec.id} type="button" onClick={() => jump(sec.id)}>
                {sec.label}
              </button>
            ))}
          </nav>

          {/* ------------------------------------------------ identity */}
          <section className="vw-ed__sec" aria-labelledby={`${uid}-who`}>
            <h3 id={`${uid}-who`} tabIndex={-1}>
              Identity
            </h3>
            <p className="vw-ed__lead">
              Skills, servers and tools are suggested as you write the role and the brief.
              {suggLoading ? (
                <>
                  {' '}
                  <Thinking>Updating suggestions.</Thinking>
                </>
              ) : suggState === 'error' ? (
                ' Suggestions are not available right now.'
              ) : null}
            </p>
            <FormField id={`${uid}-name`} label="Name" hint="Short, like Fixer or Researcher." error={shown('name')}>
              <input
                id={`${uid}-name`}
                className="input vw-input-name"
                value={form.name}
                maxLength={60}
                autoComplete="off"
                aria-invalid={!!shown('name')}
                aria-describedby={`${uid}-name-msg`}
                onChange={(e) => set('name', e.target.value)}
                onBlur={() => touch('name')}
              />
            </FormField>
            <FormField id={`${uid}-role`} label="Role" hint={why.role ?? 'One plain sentence: what it does.'} sparkle={!!why.role} error={shown('role')}>
              <input
                id={`${uid}-role`}
                className="input"
                value={form.role}
                autoComplete="off"
                aria-invalid={!!shown('role')}
                aria-describedby={`${uid}-role-msg`}
                onChange={(e) => set('role', e.target.value)}
                onBlur={() => touch('role')}
              />
            </FormField>
            <div className="vw-grid2 vw-grid2--top">
              {/* No colour picker: the interface paints only orange, black, white and greys (),
                  so an agent is told apart by its name, icon and figure. The saved colour is kept as data. */}
              <fieldset className="vw-fieldset">
                <legend>Icon</legend>
                <div className="vw-icons" role="radiogroup" aria-label="Icon">
                  {Object.entries(AGENT_ICONS).map(([key, Icon]) => {
                    const on = form.icon === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        aria-label={iconLabel(key)}
                        title={iconLabel(key)}
                        tabIndex={on || (!AGENT_ICONS[form.icon] && key === 'bot') ? 0 : -1}
                        className="vw-iconbtn"
                        onClick={() => set('icon', key)}
                        onKeyDown={radioKeys}
                      >
                        <Icon aria-hidden />
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            </div>
          </section>

          {/* ------------------------------------------------ look in the studio */}
          <section className="vw-ed__sec" aria-labelledby={`${uid}-look`}>
            <h3 id={`${uid}-look`} tabIndex={-1}>
              Look in the studio
            </h3>
            <p className="vw-ed__lead">How its figure looks on Home. Choose an accessory and its colour; the preview turns to show you.</p>
            <LookPicker agentId={agentId} value={form.look} onChange={(v) => set('look', v)} active={open} />
            {shown('look') ? (
              <span className="vw-field__error" role="alert">
                {shown('look')}
              </span>
            ) : null}
          </section>

          {/* ------------------------------------------------ brief */}
          <section className="vw-ed__sec" aria-labelledby={`${uid}-brief`}>
            <h3 id={`${uid}-brief`} tabIndex={-1}>
              Brief
            </h3>
            <FormField
              id={`${uid}-instructions`}
              label="Standing brief"
              hint={why.instructions ?? 'Markdown. The agent reads this before every run. Dashed adds your house rules and the safety rules on top.'}
              sparkle={!!why.instructions}
              error={shown('instructions')}
            >
              <textarea
                id={`${uid}-instructions`}
                className="textarea vw-brief-input"
                rows={9}
                value={form.instructions}
                aria-invalid={!!shown('instructions')}
                aria-describedby={`${uid}-instructions-msg`}
                onChange={(e) => set('instructions', e.target.value)}
                onBlur={() => touch('instructions')}
              />
            </FormField>
          </section>

          {/* ------------------------------------------------ permissions */}
          <section className="vw-ed__sec" aria-labelledby={`${uid}-perm`}>
            <h3 id={`${uid}-perm`} tabIndex={-1}>
              Behaviour
            </h3>
            <div className="vw-grid2">
              <FormField id={`${uid}-model`} label="Model" hint={why.model ?? 'Claude Code default follows your Claude Code setting.'} sparkle={!!why.model}>
                <Select<ModelId>
                  id={`${uid}-model`}
                  aria-describedby={`${uid}-model-msg`}
                  value={form.model}
                  onChange={(v) => set('model', v)}
                  options={MODELS.map((m) => ({ value: m, label: MODEL_LABELS[m], hint: MODEL_HINT[m] }))}
                />
              </FormField>
              <FormField
                id={`${uid}-effort`}
                label="Thinking effort"
                hint={why.effort ?? 'Higher effort thinks longer and uses more of your limit.'}
                sparkle={!!why.effort}
              >
                <Select<Effort | ''>
                  id={`${uid}-effort`}
                  aria-describedby={`${uid}-effort-msg`}
                  value={form.effort}
                  onChange={(v) => set('effort', v)}
                  options={[{ value: '' as const, label: 'Automatic', hint: 'The Claude Code default' }, ...EFFORTS.map((x) => ({ value: x, label: EFFORT_LABEL[x] }))]}
                />
              </FormField>
            </div>
            <p className="vw-ed__lead">
              Some things are never allowed at any level: reading credential files, using live Stripe keys, sending email or
              messages, force pushes and publishing packages. Nothing on this form can change that.
            </p>
            <Segmented<PermissionLevel>
              label="Permission level"
              value={form.level}
              options={[
                { value: 'read', label: PERMISSION_LABEL.read },
                { value: 'change', label: PERMISSION_LABEL.change },
              ]}
              onChange={(v) => set('level', v)}
            />
            <p className="vw-ed__explain">{PERMISSION_HINT[form.level]}</p>
            {why.level ? <Why text={why.level} /> : null}
            {sugg && sugg.level && sugg.level !== form.level ? (
              <div className="vw-suggest">
                <span className="vw-suggest__label">
                  <Sparkles aria-hidden />
                  Suggested
                </span>
                <button type="button" className="vw-chip vw-chip--add" onClick={() => set('level', sugg.level)}>
                  <Plus aria-hidden />
                  {PERMISSION_LABEL[sugg.level]}
                </button>
              </div>
            ) : null}

            <div className="vw-opts">
              <OptionRow
                icon={Globe}
                title="Web access"
                hint="Can search the web and read pages."
                checked={form.allowWeb}
                onChange={(v) => set('allowWeb', v)}
                why={why.allowWeb}
                note={
                  form.level === 'read' && form.autoStart && form.allowWeb
                    ? 'Autopilot does not start agents with web access on their own, so this one waits to be asked.'
                    : sugg && typeof sugg.allowWeb === 'boolean' && sugg.allowWeb !== form.allowWeb
                      ? `Suggested: ${sugg.allowWeb ? 'turn web access on' : 'leave web access off'}.`
                      : undefined
                }
              />
              <OptionRow
                icon={SquareTerminal}
                title="Terminal commands"
                hint="Can run commands in a terminal on this computer."
                checked={form.allowShell}
                onChange={(v) => set('allowShell', v)}
                why={why.allowShell}
                warn={form.allowShell ? 'Every command will ask you first, unless you granted it with Always allow here.' : undefined}
              />
              {form.level === 'change' ? (
                <OptionRow
                  title="Private branch"
                  hint="In a git project it works on its own branch and sends you one set of changes to apply or discard. Outside git, every edit asks."
                  checked={form.useWorktree}
                  onChange={(v) => set('useWorktree', v)}
                  why={why.useWorktree}
                  note="Either way, nothing it changes is kept until you press Apply. It never starts on its own."
                />
              ) : (
                <OptionRow
                  title="Starts on its own"
                  hint="The Chief of Staff and Autopilot may start it without asking you. Only agents that look and report can do this."
                  checked={form.autoStart}
                  onChange={(v) => set('autoStart', v)}
                  why={why.autoStart}
                />
              )}
            </div>
          </section>

          {/* ------------------------------------------------ skills */}
          <section className="vw-ed__sec" aria-labelledby={`${uid}-skills`}>
            <h3 id={`${uid}-skills`} tabIndex={-1}>
              Skills
            </h3>
            <Segmented<SkillMode>
              label="How skills are chosen"
              value={form.skillMode}
              options={[
                { value: 'auto', label: SKILL_MODE_LABEL.auto },
                { value: 'all', label: SKILL_MODE_LABEL.all },
                { value: 'only', label: SKILL_MODE_LABEL.only },
              ]}
              onChange={(v) => set('skillMode', v)}
            />
            <p className="vw-ed__explain">{SKILL_MODE_HINT[form.skillMode]}</p>
            {why.skillMode ? <Why text={why.skillMode} /> : null}
            {why.coreSkills ? <Why text={why.coreSkills} /> : null}
            <SuggestedSkills
              suggestions={sugg?.skills ?? []}
              chosen={form.coreSkills}
              loading={suggLoading}
              onAdd={(ids) => set('coreSkills', [...form.coreSkills, ...ids.filter((id) => !form.coreSkills.includes(id))])}
            />
            {form.skillMode === 'all' ? (
              <p className="vw-muted vw-ed__note">
                Every skill is offered in this mode, so core skills only matter if you switch back to Automatic or Only these.
              </p>
            ) : null}
            <SkillPicker value={form.coreSkills} onChange={(v) => set('coreSkills', v)} />
          </section>

          {/* ------------------------------------------------ MCP servers */}
          <section className="vw-ed__sec" aria-labelledby={`${uid}-mcp`}>
            <h3 id={`${uid}-mcp`} tabIndex={-1}>
              MCP servers
            </h3>
            <p className="vw-ed__lead">
              Only the servers chosen here, plus any the Skill Router adds for a task, are handed to a run. Servers that need an interactive sign-in are locked.
            </p>
            {why.mcpServers ? <Why text={why.mcpServers} /> : null}
            <McpPicker value={form.mcpServers} onChange={(v) => set('mcpServers', v)} suggestions={suggestedMcp} />
          </section>

          {/* ------------------------------------------------ Dashed tools */}
          <section className="vw-ed__sec" aria-labelledby={`${uid}-tools`}>
            <h3 id={`${uid}-tools`} tabIndex={-1}>
              Dashed tools
            </h3>
            <p className="vw-ed__lead">Built-in tools that run inside Dashed, bound to the run's own folder.</p>
            {why.dashedTools ? <Why text={why.dashedTools} /> : null}
            <Suggested
              items={suggestedTools.map((t) => ({ id: t, label: DASHED_TOOL_INFO[t].label }))}
              onAdd={(id) => set('dashedTools', [...form.dashedTools, id as DashedToolGroup])}
            />
            <div className="vw-checks" role="group" aria-label="Dashed tools">
              {DASHED_TOOLS.map((t) => (
                <label key={t} className="vw-check">
                  <input
                    type="checkbox"
                    checked={form.dashedTools.includes(t)}
                    onChange={() => set('dashedTools', form.dashedTools.includes(t) ? form.dashedTools.filter((x) => x !== t) : [...form.dashedTools, t])}
                  />
                  <span className="vw-check__body">
                    <span className="vw-check__title">{DASHED_TOOL_INFO[t].label}</span>
                    <span className="vw-check__hint">{DASHED_TOOL_INFO[t].hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </section>

          {/* ------------------------------------------------ where and limits */}
          <section className="vw-ed__sec" aria-labelledby={`${uid}-where`}>
            <h3 id={`${uid}-where`} tabIndex={-1}>
              Where it works and its limits
            </h3>
            <FormField
              id={`${uid}-folder`}
              label="Working folder"
              hint={why.folder ?? 'Leave it empty to use the first agent folder in Settings. It must be inside one of the agent folders.'}
              sparkle={!!why.folder}
              error={shown('folder')}
            >
              <Suggest
                id={`${uid}-folder`}
                className="input mono"
                suggestions={roots}
                value={form.folder}
                placeholder={roots[0] ?? examplePath()}
                spellCheck={false}
                aria-invalid={!!shown('folder')}
                aria-describedby={`${uid}-folder-msg`}
                onChange={(v) => set('folder', v)}
                onBlur={() => touch('folder')}
              />
            </FormField>
            <div className="vw-grid2">
              <FormField id={`${uid}-maxTurns`} label="Turn limit" hint="The most steps it may take in one run." error={shown('maxTurns')}>
                <input
                  id={`${uid}-maxTurns`}
                  className="input num"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_TURNS}
                  step={1}
                  value={form.maxTurns}
                  aria-invalid={!!shown('maxTurns')}
                  aria-describedby={`${uid}-maxTurns-msg`}
                  onChange={(e) => set('maxTurns', e.target.value)}
                  onBlur={() => touch('maxTurns')}
                />
              </FormField>
              <FormField
                id={`${uid}-maxBudgetUsd`}
                label="Budget per run"
                hint="API-equivalent US dollars. Leave it empty for no limit."
                error={shown('maxBudgetUsd')}
              >
                <input
                  id={`${uid}-maxBudgetUsd`}
                  className="input num"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={MAX_BUDGET}
                  step={0.5}
                  value={form.maxBudgetUsd}
                  placeholder="No limit"
                  aria-invalid={!!shown('maxBudgetUsd')}
                  aria-describedby={`${uid}-maxBudgetUsd-msg`}
                  onChange={(e) => set('maxBudgetUsd', e.target.value)}
                  onBlur={() => touch('maxBudgetUsd')}
                />
              </FormField>
              <FormField
                id={`${uid}-dailyLimitUsd`}
                label="Daily limit"
                hint="The most this agent may spend in one day, in API-equivalent US dollars. Leave it empty for no daily limit."
                error={shown('dailyLimitUsd')}
              >
                <input
                  id={`${uid}-dailyLimitUsd`}
                  className="input num"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={1}
                  value={form.dailyLimitUsd}
                  placeholder="No limit"
                  aria-invalid={!!shown('dailyLimitUsd')}
                  aria-describedby={`${uid}-dailyLimitUsd-msg`}
                  onChange={(e) => set('dailyLimitUsd', e.target.value)}
                  onBlur={() => touch('dailyLimitUsd')}
                />
              </FormField>
            </div>
            <div className="vw-opts">
              <OptionRow
                title="Also save as a Claude Code agent"
                hint="Writes it to your Claude Code agents folder so ordinary Claude Code sessions can use it too."
                checked={form.saveAsClaudeAgent}
                onChange={(v) => set('saveAsClaudeAgent', v)}
              />
              {agentId ? (
                <OptionRow
                  icon={Pause}
                  title="Paused"
                  hint="While paused, nothing starts new work with it: not you, Autopilot, a chain or the Chief of Staff. Sessions already open carry on."
                  checked={form.paused}
                  onChange={(v) => set('paused', v)}
                />
              ) : null}
            </div>
          </section>

          {agentId && agent ? <GrantsSection agentId={agentId} /> : null}
        </div>
      )}
    </Drawer>
    </>
  );
}

// ---------------------------------------------------------------- pieces

const MODEL_HINT: Record<ModelId, string> = {
  default: 'Follows your Claude Code setting',
  'claude-opus-5-5': 'The most capable, uses the most of your limit',
  'claude-sonnet-5-5': 'Strong and quick, good for most agents',
  'claude-haiku-5-5': 'The fastest and lightest',
};

/** "Drafted by Claude" at the top of a new agent: what to check, a name it had to change, and the skills that are
 * never added automatically but may fit (Add puts one in its core skills, by hand). */
function DraftedNote({ meta, coreSkills, onAdd, onRedo }: { meta: DraftMeta; coreSkills: string[]; onAdd: (id: string) => void; onRedo: () => void }) {
  return (
    <div className="cwc-note" role="note">
      <ClaudeMark size={30} />
      <div className="cwc-note__text">
        <strong>Drafted by Claude</strong>
        <p>
          {meta.fallback
            ? 'Claude could not be reached, so this draft comes from your skill list alone. Check every field before you create it.'
            : 'Check each field and change anything you like. Nothing is saved until you press Create agent.'}
        </p>
        {meta.nameNote ? <p>{meta.nameNote}</p> : null}
        {meta.mayAdd.length ? (
          <>
            <p>These skills are never added automatically, but you may want to add them yourself:</p>
            <div className="cwc-note__add">
              {meta.mayAdd.map((m) =>
                coreSkills.includes(m.id) ? (
                  <span key={m.id} className="cwc-note__skill" aria-label={`${m.id} added`}>
                    {m.id} added
                  </span>
                ) : (
                  <button key={m.id} type="button" className="cwc-note__skill" title={m.reason} onClick={() => onAdd(m.id)} aria-label={`Add ${m.id}. ${m.reason}`}>
                    <Plus aria-hidden />
                    {m.id}
                  </button>
                ),
              )}
            </div>
          </>
        ) : null}
      </div>
      <Button variant="ghost" size="sm" onClick={onRedo}>
        Draft again
      </Button>
    </div>
  );
}

function FormField({
  id,
  label,
  hint,
  error,
  sparkle,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  sparkle?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cx('field', error && 'vw-field--error')}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {children}
      {error ? (
        <span className="vw-field__error" id={`${id}-msg`} role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className={cx('field__hint', sparkle && 'vw-why vw-why--hint')} id={`${id}-msg`}>
          {sparkle ? <Sparkles aria-hidden /> : null}
          <span>{hint}</span>
        </span>
      ) : null}
    </div>
  );
}

function Why({ text }: { text: string }) {
  return (
    <p className="vw-why">
      <Sparkles aria-hidden />
      <span>{text}</span>
    </p>
  );
}

function OptionRow({
  title,
  hint,
  checked,
  onChange,
  icon: Icon,
  warn,
  note,
  why,
}: {
  title: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  icon?: LucideIcon;
  warn?: string;
  note?: string;
  why?: string;
}) {
  return (
    <div className="vw-opt">
      {Icon ? (
        <span className="vw-opt__icon" aria-hidden>
          <Icon />
        </span>
      ) : null}
      <div className="vw-opt__text">
        <div className="vw-opt__title">{title}</div>
        <div className="vw-opt__hint">{hint}</div>
        {warn ? (
          <div className="vw-opt__warn">
            <AlertTriangle aria-hidden />
            <span>{warn}</span>
          </div>
        ) : null}
        {note ? <div className="vw-opt__note">{note}</div> : null}
        {why ? <Why text={why} /> : null}
      </div>
      <Toggle checked={checked} onChange={onChange} label={title} />
    </div>
  );
}

function Suggested({
  items,
  onAdd,
  onAddAll,
  loading = false,
}: {
  items: { id: string; label: string; reason?: string }[];
  onAdd: (id: string) => void;
  onAddAll?: () => void;
  loading?: boolean;
}) {
  if (!items.length && !loading) return null;
  return (
    <div className="vw-suggest" aria-live="polite">
      <span className="vw-suggest__label">
        <Sparkles aria-hidden />
        Suggested
      </span>
      {!items.length ? <Thinking>Looking for a good fit.</Thinking> : null}
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          className="vw-chip vw-chip--add"
          title={it.reason}
          aria-label={it.reason ? `Add ${it.label}. ${it.reason}` : `Add ${it.label}`}
          onClick={() => onAdd(it.id)}
        >
          <Plus aria-hidden />
          {it.label}
        </button>
      ))}
      {items.length > 1 && onAddAll ? (
        <Button variant="ghost" size="sm" onClick={onAddAll}>
          Add all
        </Button>
      ) : null}
    </div>
  );
}

/** Skill suggestions with their catalogue names. Mounted only while the editor is open. */
function SuggestedSkills({
  suggestions,
  chosen,
  loading,
  onAdd,
}: {
  suggestions: { id: string; reason: string }[];
  chosen: string[];
  loading: boolean;
  onAdd: (ids: string[]) => void;
}) {
  const { items } = useSkillCatalogue();
  const names = useMemo(() => new Map(items.map((s) => [s.id, s.name])), [items]);
  const list = suggestions.filter((s) => !chosen.includes(s.id)).map((s) => ({ id: s.id, label: names.get(s.id) ?? s.id, reason: s.reason }));
  return <Suggested items={list} loading={loading} onAdd={(id) => onAdd([id])} onAddAll={() => onAdd(list.map((s) => s.id))} />;
}

function McpPicker({ value, onChange, suggestions }: { value: string[]; onChange: (next: string[]) => void; suggestions: { name: string; reason: string }[] }) {
  const { items, loading, error, reload } = useMcpCatalogue();
  const [showAll, setShowAll] = useState(false);
  const chosen = useMemo(() => new Set(value), [value]);
  const sorted = useMemo(() => [...items].sort((a, b) => Number(b.usable) - Number(a.usable) || a.name.localeCompare(b.name)), [items]);
  const usableByName = useMemo(() => new Map(items.map((s) => [s.name, s.usable])), [items]);
  const known = useMemo(() => new Set(items.map((s) => s.name)), [items]);
  const visible = showAll ? sorted : sorted.filter((s, i) => i < 8 || chosen.has(s.name));
  const unknownChosen = items.length ? value.filter((v) => !known.has(v)) : [];
  const sugg = suggestions.filter((s) => usableByName.get(s.name) !== false);
  const toggle = (name: string) => onChange(chosen.has(name) ? value.filter((v) => v !== name) : [...value, name]);

  return (
    <div className="vw-mcp">
      <Suggested
        items={sugg.map((s) => ({ id: s.name, label: s.name, reason: s.reason }))}
        onAdd={(name) => onChange([...value, name])}
        onAddAll={() => onChange([...value, ...sugg.map((s) => s.name)])}
      />
      {loading && !items.length ? (
        <SkelRows n={3} label="Loading the MCP servers on this computer" />
      ) : error && !items.length ? (
        <div className="vw-skills__state">
          <span>The MCP server list did not load. {error}</span>
          <Button size="sm" onClick={reload}>
            Try again
          </Button>
        </div>
      ) : !items.length ? (
        <p className="vw-muted">No MCP servers were found on this computer.</p>
      ) : (
        <>
          <div className="vw-checks" role="group" aria-label="MCP servers">
            {visible.map((s) => {
              const on = chosen.has(s.name);
              const locked = !s.usable;
              return (
                <label key={s.name} className={cx('vw-check', locked && !on && 'vw-check--locked')}>
                  <input type="checkbox" checked={on} disabled={locked && !on} onChange={() => toggle(s.name)} />
                  <span className="vw-check__body">
                    <span className="vw-check__title">
                      <span className="mono">{s.name}</span>
                      <Badge tone={RISK_TONE[s.risk]}>{RISK_LABEL[s.risk]}</Badge>
                      {s.autoPick && s.usable ? <Badge>Router may add it</Badge> : null}
                    </span>
                    <span className="vw-check__hint">
                      {SCOPE_LABEL[s.scope] ?? s.scope}
                      {s.auth === 'oauth' ? '. Signs in with OAuth.' : s.auth === 'env' ? '. Uses a key from your environment.' : '.'}
                      {s.note && !locked ? ` ${s.note}` : ''}
                    </span>
                    {locked ? (
                      <span className="vw-check__lock">
                        <Lock aria-hidden />
                        <span>{s.note ?? 'It cannot be handed to an agent run from Dashed.'}</span>
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>
          {unknownChosen.length ? (
            <p className="vw-opt__warn">
              <AlertTriangle aria-hidden />
              <span>
                Not found on this computer, so runs skip them: {unknownChosen.join(', ')}.{' '}
                <button type="button" className="vw-linkbtn" onClick={() => onChange(value.filter((v) => known.has(v)))}>
                  Remove them
                </button>
              </span>
            </p>
          ) : null}
          {sorted.length > visible.length || showAll ? (
            <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer' : `Show all ${sorted.length} servers`}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

function GrantsSection({ agentId }: { agentId: string }) {
  const grants = useApiGet<GrantsResponse>(path(ROUTES.agentGrants, { id: agentId }));
  const [busy, setBusy] = useState<string>();
  const items = grants.data?.items ?? [];

  const revoke = async (g: Grant) => {
    setBusy(g.id);
    const st = useDashed.getState();
    try {
      await api.del(path(ROUTES.grantRevoke, { id: g.id }));
      st.toast('success', `Revoked: ${GRANT_LABEL[g.tool] ?? g.tool} in ${shortPath(g.folder)}. It asks again next time.`);
      grants.reload();
    } catch (err) {
      st.toast('error', `Could not revoke that permission. ${errorText(err)}`);
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <section className="vw-ed__sec" aria-labelledby="vw-grants-title">
      <h3 id="vw-grants-title">Standing permissions</h3>
      <p className="vw-ed__lead">These come from choosing Always allow here on a request. Revoke one and the agent asks you again next time.</p>
      {grants.loading && !grants.data ? (
        <SkelRows n={2} label="Loading permissions" />
      ) : grants.error && !grants.data ? (
        <div className="vw-skills__state">
          <span>The permissions did not load. {grants.error}</span>
          <Button size="sm" onClick={grants.reload}>
            Try again
          </Button>
        </div>
      ) : !items.length ? (
        <p className="vw-muted">No standing permissions. This agent asks before every risky step.</p>
      ) : (
        <ul className="vw-list">
          {items.map((g) => (
            <li key={g.id} className="vw-grant">
              <Badge tone={g.tool === 'Bash' ? 'amber' : 'accent'}>{GRANT_LABEL[g.tool] ?? g.tool}</Badge>
              <span className="vw-grant__where">
                <span className="mono" title={g.folder}>
                  {shortPath(g.folder)}
                </span>
                {g.commandPrefix ? <span className="mono vw-grant__cmd">{g.commandPrefix}</span> : null}
              </span>
              <span className="vw-grant__when">
                <TimeAgo iso={g.createdAt} />
              </span>
              <Button variant="danger" size="sm" loading={busy === g.id} onClick={() => revoke(g)}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
