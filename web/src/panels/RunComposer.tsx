// Start an agent: what it should do, an optional task and folder, and the Skill Router's preview of
// the skills and MCP servers it will use, shown as chips you can remove or add to before Start.
import { isDone } from '../../../shared/tasks.ts';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { GitBranch, Play, Plus, Puzzle, X } from 'lucide-react';
import { ROUTES, type PreviewRunResponse, type StartRunRequest } from '../../../shared/api.ts';
import type { RoutePick } from '../../../shared/types.ts';
import { AgentAvatar, Button, Field, IconButton, Kbd, Modal, Pill, SPRING, Thinking, Toggle } from '../ui/kit.tsx';
import { AttachButton, AttachChips, AttachDrop, useAttach } from '../ui/Attach.tsx';
import { BUSY_TITLE } from '../ui/attachLogic.ts';
import { MultiSelect, Select, Suggest } from '../ui/Select.tsx';
import { api, path } from '../api.ts';
import { useDashed, type DashedState } from '../store.ts';
import { errorText, loadMcp, loadSkills, startRun, taskPrompt, trapTab } from '../hooks.ts';
import { examplePath } from '../platform.ts';
import { markSourceEl } from './fxTasks.tsx';
import { composerUntrusted } from './runTrust.ts';
import './sessions.css';

type Init = NonNullable<DashedState['runComposer']>;
interface Option {
  value: string;
  label: string;
}

export const METHOD_LABEL: Record<RoutePick['method'], string> = {
  core: 'Core skills only',
  scored: 'Matched by the Skill Router',
  model: 'Chosen by the Skill Router',
  manual: 'Chosen by hand',
};

// ---------------------------------------------------------------- editable chip row

function ChipRow({
  label,
  items,
  reasons,
  onRemove,
  onAdd,
  load,
  noun,
}: {
  label: string;
  items: string[];
  reasons: Record<string, string>;
  onRemove: (id: string) => void;
  onAdd: (id: string) => void;
  load: () => Promise<Option[]>;
  noun: string;
}) {
  const [options, setOptions] = useState<Option[] | null>(null);
  useEffect(() => {
    let live = true;
    load().then(
      (o) => live && setOptions(o),
      () => live && setOptions([]),
    );
    return () => {
      live = false;
    };
  }, [load]);
  // Ids the router picked that the list does not hold (yet) still show, so they can be removed.
  const pickable = useMemo(() => {
    const known = options ?? [];
    const extra = items.filter((id) => !known.some((o) => o.value === id)).map((id) => ({ value: id, label: id }));
    return [...extra, ...known].map((o) => ({ value: o.value, label: o.value, hint: o.label !== o.value ? o.label : undefined, keywords: o.label }));
  }, [options, items]);

  return (
    <div className="route__row">
      <span className="route__label">{label}</span>
      <div className="route__chips">
        <AnimatePresence initial={false} mode="popLayout">
          {items.map((id) => (
            <motion.button
              layout
              key={id}
              type="button"
              className="route-chip"
              title={reasons[id] ? `${reasons[id]}. Click to remove.` : 'Click to remove.'}
              aria-label={`Remove ${id}`}
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.92, transition: { duration: 0.12 } }}
              transition={SPRING}
              onClick={() => onRemove(id)}
            >
              <span>{id}</span>
              <X aria-hidden />
            </motion.button>
          ))}
        </AnimatePresence>
        {items.length === 0 ? <span className="route__none">None</span> : null}
        <MultiSelect
          wrapClassName="sel--auto route-pick"
          aria-label={`Add or remove ${noun}s`}
          value={items}
          searchable
          searchPlaceholder={`Search ${noun}s`}
          menuMinWidth={320}
          emptyText={options === null ? 'Loading the list.' : undefined}
          onChange={(next) => {
            for (const id of next) if (!items.includes(id)) onAdd(id);
            for (const id of items) if (!next.includes(id)) onRemove(id);
          }}
          options={pickable}
        >
          <span className="route-pick__label">
            <Plus aria-hidden />
            Add
          </span>
        </MultiSelect>
      </div>
    </div>
  );
}

const loadSkillOptions = (): Promise<Option[]> =>
  loadSkills().then((list) =>
    list
      .map((s) => ({ value: s.id, label: s.autoPick ? s.name : `${s.name} (never picked automatically)` }))
      .sort((a, b) => a.value.localeCompare(b.value)),
  );
const loadMcpOptions = (): Promise<Option[]> =>
  loadMcp().then((list) =>
    list
      .filter((m) => m.usable)
      .map((m) => ({ value: m.name, label: `${m.name} (${m.risk})` }))
      .sort((a, b) => a.value.localeCompare(b.value)),
  );

// ---------------------------------------------------------------- composer

function Composer({ init, onClose }: { init: Init; onClose: () => void }) {
  const agent = useDashed((s) => s.agents.find((a) => a.id === init.agentId));
  const tasks = useDashed((s) => s.tasks);
  const roots = useDashed((s) => s.settings?.roots);
  const keepDefault = useDashed((s) => s.settings?.keepWorkingDefault ?? true);
  const openTasks = useMemo(() => tasks.filter((t) => !isDone(t)).sort((a, b) => a.title.localeCompare(b.title)), [tasks]);
  const initialTask = init.taskId ? tasks.find((t) => t.id === init.taskId) : undefined;

  const [prompt, setPrompt] = useState(() => init.prompt ?? (initialTask ? taskPrompt(initialTask) : ''));
  const [taskId, setTaskId] = useState(init.taskId ?? '');
  const [folder, setFolder] = useState(() => init.folder ?? initialTask?.folder ?? '');
  const [preview, setPreview] = useState<{ key: string; res: PreviewRunResponse }>();
  // A request still in flight for text that has since been cleared must not read as "Picking".
  // (the flag is derived below, so the effect never has to reset it on each keystroke)
  const [previewingRaw, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [skills, setSkills] = useState<string[]>([]);
  const [mcp, setMcp] = useState<string[]>([]);
  const [edited, setEdited] = useState(false);
  const [starting, setStarting] = useState(false);
  const [keepWorking, setKeepWorking] = useState(() => init.keepWorking ?? keepDefault);
  const [goal, setGoal] = useState(() => init.goal ?? '');
  const attach = useAttach();
  const startBtn = useRef<HTMLButtonElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const editedRef = useRef(false);
  editedRef.current = edited;
  const formId = useId();
  const keepId = useId();

  const task = taskId ? tasks.find((t) => t.id === taskId) : undefined;
  const key = JSON.stringify([init.agentId, prompt.trim(), taskId, folder.trim()]);
  const picking = previewingRaw && prompt.trim().length >= 8;

  // Ask the Skill Router what it would pick, once typing pauses.
  useEffect(() => {
    const text = prompt.trim();
    if (text.length < 8) return;
    let stale = false;
    const timer = setTimeout(async () => {
      setPreviewing(true);
      setPreviewError('');
      try {
        const res = await api.post<PreviewRunResponse>(path(ROUTES.runPreview), {
          agentId: init.agentId,
          prompt: text,
          title: task?.title,
          taskId: taskId || undefined,
          folder: folder.trim() || undefined,
        });
        if (stale || !res?.pick) return;
        setPreview({ key, res });
        if (!editedRef.current) {
          setSkills(res.pick.skills ?? []);
          setMcp(res.pick.mcpServers ?? []);
        }
      } catch (err) {
        if (!stale) setPreviewError(`The Skill Router could not preview this run. ${errorText(err)}`);
      } finally {
        setPreviewing(false);
      }
    }, 900);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // key captures every input the preview depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const edit = (fn: () => void) => {
    fn();
    setEdited(true);
  };

  const canStart = !!agent && prompt.trim().length > 0 && !starting && !attach.busy;
  const start = async () => {
    if (!canStart || !agent) return;
    setStarting(true);
    // The relay orb leaves the Start button (or the whole composer when Ctrl+Enter was used).
    markSourceEl(`agent:${agent.id}`, startBtn.current ?? composerRef.current);
    const req: StartRunRequest = { agentId: agent.id, prompt: prompt.trim(), origin: 'manual', keepWorking };
    // Text from a task or an earlier run: only the agent's own MCP servers, even after you edit it.
    if (composerUntrusted(init, task?.id)) req.untrustedInput = true;
    if (keepWorking && goal.trim()) req.goal = goal.trim();
    if (task) {
      req.taskId = task.id;
      req.title = task.title;
    }
    if (folder.trim()) req.folder = folder.trim();
    if (attach.field) req.attachments = attach.field;
    // Start exactly what the preview showed (or what you chose). Without a current preview the router picks at start.
    if (edited || preview?.key === key) {
      req.skills = skills;
      req.mcpServers = mcp;
    }
    const run = await startRun(req);
    setStarting(false);
    if (run) {
      onClose();
      useDashed.getState().selectRun(run.id);
    }
  };

  const pick = preview?.res.pick;
  const reasons = pick?.reasons ?? {};
  const name = agent?.name ?? 'the agent';

  return (
    <AttachDrop attach={attach} className="composer" ref={composerRef} onKeyDown={trapTab}>
      <div className="composer__head">
        <AgentAvatar agent={agent} size={40} />
        <div className="composer__titles">
          <h2>New session with {agent?.name ?? 'an agent'}</h2>
          {agent?.role ? <p>{agent.role}</p> : null}
        </div>
        <IconButton icon={X} label="Close" onClick={onClose} />
      </div>

      <form
        id={formId}
        className="composer__body"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <Field label={`What should ${name} do?`}>
          <textarea
            className="textarea"
            autoFocus
            rows={4}
            value={prompt}
            maxLength={20_000}
            placeholder="Describe the outcome you want in a sentence or two."
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void start();
              }
            }}
          />
        </Field>

        <div className="attach-row">
          <div className="attach-row__bar">
            <AttachButton attach={attach} />
            <span>{attach.chips.length ? 'Attached to this session' : 'Attach files, or drop them here'}</span>
          </div>
          <AttachChips attach={attach} />
        </div>

        <div className="composer__grid">
          <Field label="Task (optional)">
            <Select
              value={taskId}
              onChange={(id) => {
                setTaskId(id);
                const t = tasks.find((x) => x.id === id);
                if (t && !prompt.trim()) setPrompt(taskPrompt(t));
                if (t?.folder && !folder.trim()) setFolder(t.folder);
              }}
              searchPlaceholder="Search tasks"
              options={[{ value: '', label: 'No task' }, ...openTasks.map((t) => ({ value: t.id, label: t.title, hint: t.status ? String(t.status) : undefined }))]}
            />
          </Field>
          <Field label="Folder (optional)" hint={agent?.folder ? `Empty uses ${agent.name}'s folder.` : 'Empty uses the first agent folder in Settings.'}>
            <Suggest className="input mono" value={folder} spellCheck={false} placeholder={agent?.folder ?? examplePath()} suggestions={roots ?? []} onChange={setFolder} />
          </Field>
        </div>

        <div className="ss-keep">
          <div className="ss-keep__text">
            <span className="ss-keep__label" id={keepId}>
              Keep working until I end it
            </span>
            <p className="ss-keep__help">It keeps going, parks if it hits a usage limit, and resumes by itself. End it from the session.</p>
          </div>
          <Toggle checked={keepWorking} onChange={setKeepWorking} label="Keep working until I end it" />
        </div>
        {keepWorking ? (
          <Field label="Goal (optional)" hint="What it works toward. Empty uses what you asked above.">
            <input
              className="input"
              value={goal}
              maxLength={2000}
              placeholder={prompt.trim() ? prompt.trim().slice(0, 80) : 'The outcome that means it is finished'}
              onChange={(e) => setGoal(e.target.value)}
            />
          </Field>
        ) : null}

        <section className="route" aria-live="polite" aria-label="Skills and MCP servers for this run">
          <div className="route__head">
            <Puzzle aria-hidden />
            <span className="route__title">Skills and MCP servers for this run</span>
            <span className="route__status">
              {picking ? (
                <Thinking>Picking</Thinking>
              ) : edited ? (
                <Pill>Chosen by you</Pill>
              ) : pick ? (
                <Pill tone="accent">{METHOD_LABEL[pick.method] ?? 'Picked'}</Pill>
              ) : null}
            </span>
          </div>
          {previewError ? <p className="route__problem">{previewError}</p> : null}
          {pick || edited ? (
            <>
              <ChipRow
                label="Skills"
                noun="skill"
                items={skills}
                reasons={reasons}
                load={loadSkillOptions}
                onRemove={(id) => edit(() => setSkills((l) => l.filter((x) => x !== id)))}
                onAdd={(id) => edit(() => setSkills((l) => [...l, id]))}
              />
              <ChipRow
                label="MCP servers"
                noun="server"
                items={mcp}
                reasons={reasons}
                load={loadMcpOptions}
                onRemove={(id) => edit(() => setMcp((l) => l.filter((x) => x !== id)))}
                onAdd={(id) => edit(() => setMcp((l) => [...l, id]))}
              />
              {preview?.res.willUseWorktree ? (
                <p className="route__note">
                  <GitBranch aria-hidden /> {name} works on a private copy of the repository. You approve one set of changes at the end, and nothing is pushed.
                </p>
              ) : null}
              {preview?.res.needsApprovalToStart ? <p className="route__note route__note--warn">This run asks you before it starts.</p> : null}
            </>
          ) : !picking ? (
            <p className="route__hint">Describe the task and the Skill Router shows what this run will use. You can remove or add any of them before you start.</p>
          ) : null}
        </section>
      </form>

      <div className="composer__foot">
        <span className="composer__keys" aria-hidden>
          <Kbd>Ctrl</Kbd>
          <Kbd>Enter</Kbd>
          <span>to start</span>
        </span>
        <Button variant="ghost" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button
          ref={startBtn}
          variant="accent"
          icon={Play}
          type="submit"
          form={formId}
          loading={starting}
          disabled={!canStart}
          title={attach.busy ? BUSY_TITLE : undefined}
        >
          Start
        </Button>
      </div>
    </AttachDrop>
  );
}

export default function RunComposer() {
  const composer = useDashed((s) => s.runComposer);
  const openRunComposer = useDashed((s) => s.openRunComposer);
  const close = useCallback(() => openRunComposer(undefined), [openRunComposer]);
  return (
    <Modal open={!!composer} onClose={close} label="New session">
      {composer ? <Composer key={`${composer.agentId}|${composer.taskId ?? ''}`} init={composer} onClose={close} /> : null}
    </Modal>
  );
}
