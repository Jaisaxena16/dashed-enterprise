// The task dialog. TaskFormHost shows it while store.taskForm is set: "New task" with a preset, or "Edit task" for the
// task named by taskId, with every field a task has (title, status, priority, category, description, notes, what is
// outstanding, progress, due date, who it is for, and its files). Edits send only what changed. When Notion is
// connected the same fields are written to the Notion source; anything it has no field for stays on this computer.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ListTodo, Pencil, Plus, X } from 'lucide-react';
import { ROUTES, type CreateTaskRequest, type UpdateTaskRequest } from '../../../shared/api.ts';
import { projectForCategory } from '../../../shared/projects.ts';
import { LIMITS, findOption, findStatus, firstWithRole } from '../../../shared/tasks.ts';
import type { Run, Task, Upload } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText, rememberRun } from '../hooks.ts';
import { examplePath, isAbsolutePath } from '../platform.ts';
import { useDashed } from '../store.ts';
import { announce, focusKey, useNotionLinked, useTaskLists } from '../taskLists.ts';
import { revealRow } from '../ui/useWindow.ts';
import { AgentMark, Button, IconButton, Modal, cx } from '../ui/kit.tsx';
import { Select, Suggest } from '../ui/Select.tsx';
import { ResultBlock } from './ResultBlock.tsx';
import { AttachButton, AttachChips, AttachDrop, useAttach } from '../ui/Attach.tsx';
import { BUSY_TITLE, chipsFromIds, taskFilesPatch, type LoadState } from '../ui/attachLogic.ts';
import { FocusScope } from './SkillPicker.tsx';
import { fx } from '../fx/bus.ts';
import { markSourceEl } from './fxTasks.tsx';

interface Values {
  title: string;
  description: string;
  notes: string;
  outstanding: string;
  statusId: string;
  priorityId: string;
  categoryId: string;
  /** 0 to 100 as typed; empty means not set. */
  progress: string;
  due: string;
  assignees: string[];
  agentId: string;
  folder: string;
  /** A project id, or empty to let the category and folder choose (server/projects.ts). */
  projectId: string;
  start: boolean;
}

const NO_ROOTS: string[] = [];
const NOT_IN_LIST = 'Not in your list';

function dateOnly(s: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s.trim());
  return m ? m[1] : '';
}

const percent = (p: number | undefined): string => (typeof p === 'number' ? String(Math.round(p * 100)) : '');

function validate(v: Values): Partial<Record<keyof Values, string>> {
  const e: Partial<Record<keyof Values, string>> = {};
  if (!v.title.trim()) e.title = 'Give the task a title.';
  else if (v.title.trim().length > LIMITS.title) e.title = `Keep the title under ${LIMITS.title} characters.`;
  if (v.description.length > LIMITS.description) e.description = 'The description is too long.';
  if (v.notes.length > LIMITS.notes) e.notes = 'The notes are too long.';
  if (v.outstanding.length > LIMITS.outstanding) e.outstanding = 'That is too long.';
  if (v.progress.trim() && !(Number.isFinite(Number(v.progress)) && Number(v.progress) >= 0 && Number(v.progress) <= 100)) e.progress = 'Use a number from 0 to 100.';
  if (v.folder.trim() && !(isAbsolutePath(v.folder) || /^~[\\/]/.test(v.folder.trim()))) e.folder = `Use a full folder path, such as ${examplePath()}.`;
  return e;
}

/** The task dialog. Renders while store.taskForm is set. */
export function TaskFormHost() {
  const form = useDashed((s) => s.taskForm);
  const agents = useDashed((s) => s.agents);
  const tasks = useDashed((s) => s.tasks);
  const notion = useDashed((s) => s.status?.notion);
  const linked = useNotionLinked();
  const roots = useDashed((s) => s.settings?.roots ?? NO_ROOTS);
  const projects = useDashed((s) => s.projects);
  const { statuses, priorities, categories } = useTaskLists();
  const uid = useId();
  const open = !!form;

  const [prev, setPrev] = useState<typeof form>(undefined);
  const [values, setValues] = useState<Values>(emptyValues(statuses));
  const [initial, setInitial] = useState<Values>(emptyValues(statuses));
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draftAssignee, setDraftAssignee] = useState('');
  const submitBtn = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const filesRef = useRef<HTMLDivElement>(null);
  const [confirm, setConfirm] = useState(false);
  const attach = useAttach();
  // Editing: the task being changed, and the upload ids it started with.
  const editing = form?.taskId ? tasks.find((t) => t.id === form.taskId) : undefined;
  const [startIds, setStartIds] = useState<string[]>([]);
  const [load, setLoad] = useState<LoadState>('ready');
  const resetAttach = attach.reset;
  const mergeAttach = attach.merge;

  // Opening the dialog starts with no files, or, for a task, with the files it already has as ready chips.
  // An id with no matching upload is dropped quietly.
  useEffect(() => {
    resetAttach();
    // The task's own ids are the starting point whatever the fetch does, so a failed load cannot shrink the list.
    const ids = form?.taskId ? useDashed.getState().tasks.find((t) => t.id === form.taskId)?.attachments : undefined;
    setStartIds(ids ?? []);
    if (!ids?.length) {
      setLoad('ready');
      return;
    }
    setLoad('loading');
    let live = true;
    api.get<{ items: Upload[] }>(path(ROUTES.uploadsList)).then(
      (res) => {
        if (!live) return;
        try {
          mergeAttach(chipsFromIds(ids, res?.items ?? []));
          setLoad('ready');
        } catch {
          setLoad('error');
        }
      },
      () => {
        if (live) setLoad('error');
      },
    );
    return () => {
      live = false;
    };
  }, [form, resetAttach, mergeAttach]);

  // A fresh form every time it opens, filled from the task or the preset.
  if (form !== prev) {
    setPrev(form);
    if (form) {
      const v = form.taskId ? fromTask(tasks.find((t) => t.id === form.taskId), statuses, priorities, categories) : fromPreset(form.preset, statuses, priorities, categories);
      setValues(v);
      setInitial(v);
      setShowErrors(false);
      setSaving(false);
      setConfirm(false);
      setDraftAssignee('');
    }
  }

  // When the dialog closes, focus goes back to the card's menu button or title button it was opened from.
  const returnTo = useRef<{ key: string; taskId?: string } | undefined>(undefined);
  // Read through a ref, so a change to the lists never cancels the pending focus return.
  const statusesRef = useRef(statuses);
  statusesRef.current = statuses;
  useEffect(() => {
    if (form?.returnTo) returnTo.current = { key: form.returnTo, taskId: form.taskId };
    if (!form && returnTo.current) {
      const { key, taskId } = returnTo.current;
      returnTo.current = undefined;
      // A card far down a long column is not drawn: bring it into the drawn range first, then give it focus.
      if (taskId) revealRow(taskId);
      const t = window.setTimeout(() => {
        if (focusKey(key)) return;
        // The card is gone (saved into a folded column, say): the header of its new status, then the New task button.
        const task = taskId ? useDashed.getState().tasks.find((x) => x.id === taskId) : undefined;
        const list = statusesRef.current;
        const col = task ? (list.find((s) => s.id === task.statusId) ?? list.find((s) => s.label === task.status)) : undefined;
        if (col && focusKey(`col:${col.id}`)) return;
        focusKey('new-task');
      }, 60);
      return () => window.clearTimeout(t);
    }
  }, [form]);

  // "Task files" in the card menu opens the dialog at the files.
  useEffect(() => {
    if (open && form?.files) filesRef.current?.scrollIntoView({ block: 'center' });
  }, [open, form]);

  const sortedAgents = useMemo(() => [...agents].sort((a, b) => a.name.localeCompare(b.name)), [agents]);
  const agent = agents.find((a) => a.id === values.agentId);

  const errors = validate(values);
  const shown = (k: keyof Values) => (showErrors ? errors[k] : undefined);
  const filesChanged = !!editing && taskFilesPatch(startIds, load, attach.chips) !== undefined;
  // A name typed but not yet added counts as an edit.
  const typed = draftAssignee.trim() !== '';
  const dirty = typed || (editing ? JSON.stringify(values) !== JSON.stringify(initial) || filesChanged : JSON.stringify(values) !== JSON.stringify(initial) || attach.chips.length > 0);

  const close = () => useDashed.getState().openTaskForm(undefined);
  const requestClose = () => {
    if (saving) return;
    // Escape on the discard question closes the question, not the dialog.
    if (confirm) setConfirm(false);
    else if (dirty) setConfirm(true);
    else close();
  };
  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setConfirm(false);
  };

  // The project follows the category until the person picks one themselves: a new category brings the project that covers it.
  const pickCategory = (id: string) => {
    const label = (cid: string) => categories.find((c) => c.id === cid)?.label;
    const followed = projectForCategory(projects, label(values.categoryId))?.id ?? '';
    const next = values.projectId === followed ? (projectForCategory(projects, label(id))?.id ?? '') : values.projectId;
    setValues((v) => ({ ...v, categoryId: id, projectId: next }));
    setConfirm(false);
  };

  const addAssignee = (raw: string) => {
    const name = raw.trim().replace(/\s+/g, ' ').slice(0, LIMITS.assigneeName);
    if (!name) return;
    setDraftAssignee('');
    if (values.assignees.some((a) => a.toLowerCase() === name.toLowerCase())) return;
    if (values.assignees.length >= LIMITS.assignees) return;
    set('assignees', [...values.assignees, name]);
  };
  const assigneeKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      e.stopPropagation();
      addAssignee(draftAssignee);
    } else if (e.key === 'Backspace' && !draftAssignee && values.assignees.length) {
      set('assignees', values.assignees.slice(0, -1));
    }
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (saving || attach.busy) return;
    setShowErrors(true);
    const first = (['title', 'progress', 'description', 'notes', 'outstanding', 'folder'] as const).find((k) => errors[k]);
    if (first) {
      document.getElementById(`${uid}-${first}`)?.focus();
      return;
    }
    // A name still being typed counts.
    const assignees = draftAssignee.trim() && values.assignees.length < LIMITS.assignees ? [...values.assignees, draftAssignee.trim().slice(0, LIMITS.assigneeName)] : values.assignees;

    if (editing) {
      const body = changes(initial, { ...values, assignees });
      const next = taskFilesPatch(startIds, load, attach.chips);
      if (next) body.attachments = next;
      if (!Object.keys(body).length) {
        if (load !== 'loading') close();
        return;
      }
      setSaving(true);
      const st = useDashed.getState();
      // Show the change at once; the server's answer replaces it, and a refusal puts the old task back.
      const before = editing;
      st.apply({ t: 'task', task: optimistic(editing, body, { statuses, priorities, categories }) });
      try {
        const updated = await api.patch<Task>(path(ROUTES.tasksUpdate, { id: editing.id }), body);
        if (updated?.id) st.apply({ t: 'task', task: updated });
        st.toast('success', 'The task was saved.');
        setSaving(false);
        close();
      } catch (err) {
        setSaving(false);
        const cur = useDashed.getState().tasks.find((t) => t.id === before.id);
        if (cur) useDashed.getState().apply({ t: 'task', task: restoreKeys(cur, before, body) });
        useDashed.getState().toast('error', `The task was not saved. ${errorText(err)}`);
      }
      return;
    }

    const body: CreateTaskRequest = { title: values.title.trim() };
    const status = findStatus(statuses, { id: values.statusId });
    if (status) body.status = status.id;
    if (values.description.trim()) body.description = values.description.trim();
    if (values.notes.trim()) body.notes = values.notes.trim();
    if (values.outstanding.trim()) body.outstanding = values.outstanding.trim();
    if (values.priorityId) body.priority = values.priorityId;
    if (values.categoryId) body.category = values.categoryId;
    if (values.progress.trim()) body.progress = Number(values.progress) / 100;
    if (values.due) body.due = values.due;
    if (assignees.length) body.assignees = assignees;
    if (values.agentId) body.agentId = values.agentId;
    if (values.folder.trim()) body.folder = values.folder.trim();
    if (values.projectId) body.projectId = values.projectId;
    if (attach.field) body.attachments = attach.field;
    // The relay mark made below; dropped again when the request fails, so no orb leaves from a task that was not added.
    const sourceKey = values.agentId && values.start ? `agent:${values.agentId}` : null;
    if (values.agentId && values.start) {
      body.start = true;
      // The relay orb leaves the submit button (or the form when Enter was pressed in a field).
      markSourceEl(`agent:${values.agentId}`, submitBtn.current ?? formRef.current);
    }

    setSaving(true);
    const st = useDashed.getState();
    try {
      const res = await api.post<{ task?: Task; run?: Run; startError?: string }>(path(ROUTES.tasksCreate), body);
      if (res?.task?.id) st.apply({ t: 'task', task: res.task });
      rememberRun(res?.run);
      if (!res?.run && sourceKey) fx.clearSource(sourceKey);
      st.toast(
        res?.startError ? 'warn' : 'success',
        res?.run
          ? `Task added, and ${agent?.name ?? 'the agent'} has started on it.`
          : body.start
            ? res?.startError
              ? `Task added, but the agent did not start: ${res.startError} Start it from the task card.`
              : 'Task added. The agent did not start, so start it from the task card.'
            : 'Task added.',
      );
      setSaving(false);
      close();
    } catch (err) {
      setSaving(false);
      if (sourceKey) fx.clearSource(sourceKey);
      st.toast('error', `The task was not added. ${errorText(err)}`);
    }
  };

  const where = linked && notion?.state === 'ok' ? `Dashed adds it to ${notion.sourceTitle || 'your Notion source'} as well.` : 'Dashed keeps the task on this computer.';
  const title = editing ? 'Edit task' : 'New task';
  const statusOptions = [
    ...(editing && !findStatus(statuses, { id: editing.statusId, label: editing.status }) ? [{ value: '__kept', label: editing.status || 'No status', disabled: true, muted: true, title: NOT_IN_LIST }] : []),
    ...statuses.map((s) => ({ value: s.id, label: s.label })),
  ];
  const legacy = (kept: boolean, text: string | undefined) => (kept ? [{ value: '__kept', label: text || '', disabled: true, muted: true, title: NOT_IN_LIST }] : []);
  const priorityKept = !!editing?.priority && !findOption(priorities, { id: editing.priorityId, label: editing.priority });
  const categoryKept = !!editing?.category && !findOption(categories, { id: editing.categoryId, label: editing.category });

  return (
    <Modal open={open} onClose={requestClose} label={title}>
      <FocusScope active={open}>
        <AttachDrop attach={attach} className="attach-drop--fill">
          <div className="vw-mhead">
            <span className="vw-mhead__icon" aria-hidden>
              {editing ? <Pencil /> : <ListTodo />}
            </span>
            <div className="vw-mhead__text">
              <h2>{title}</h2>
              <p>{editing ? editing.title : where}</p>
            </div>
            <IconButton icon={X} label="Close" className="vw-mhead__close" onClick={requestClose} />
          </div>

          {form?.taskId && !editing ? (
            <div className="vw-mbody">
              <p className="vw-muted">This task is no longer here. Close this and pick another.</p>
            </div>
          ) : (
            <form
              className="vw-mform"
              ref={formRef}
              onSubmit={submit}
              noValidate
              onKeyDown={(e) => {
                // Ctrl+Enter (Cmd+Enter on a Mac) saves from any field, the same as the Add or Save button.
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  formRef.current?.requestSubmit();
                }
              }}
            >
              <div className="vw-mbody">
                {editing?.result ? <ResultBlock task={editing} /> : null}
                <Row id={`${uid}-title`} label="Title" error={shown('title')}>
                  <input
                    id={`${uid}-title`}
                    className="input"
                    value={values.title}
                    autoFocus
                    autoComplete="off"
                    aria-required="true"
                    aria-invalid={!!shown('title')}
                    aria-describedby={`${uid}-title-msg`}
                    placeholder="For example: Fix the pricing page on small phones"
                    onChange={(e) => set('title', e.target.value)}
                  />
                </Row>
                <div className="vw-grid2">
                  <Row id={`${uid}-status`} label="Status">
                    <Select id={`${uid}-status`} value={values.statusId} onChange={(v) => set('statusId', v)} searchable={false} options={statusOptions} />
                  </Row>
                  <Row id={`${uid}-priority`} label="Priority">
                    <Select id={`${uid}-priority`} value={values.priorityId} onChange={(v) => set('priorityId', v)} searchable={false} options={[{ value: '', label: 'No priority' }, ...legacy(priorityKept, editing?.priority), ...priorities.map((p) => ({ value: p.id, label: p.label }))]} />
                  </Row>
                  <Row id={`${uid}-category`} label="Category">
                    <Select id={`${uid}-category`} value={values.categoryId} onChange={pickCategory} options={[{ value: '', label: 'No category' }, ...legacy(categoryKept, editing?.category), ...categories.map((c) => ({ value: c.id, label: c.label }))]} />
                  </Row>
                  <Row id={`${uid}-due`} label="Due date">
                    <input id={`${uid}-due`} className="input" type="date" value={values.due} onChange={(e) => set('due', e.target.value)} />
                  </Row>
                </div>
                {projects.length ? (
                  <Row id={`${uid}-project`} label="Project" hint="Its notes go into every run for this task. Automatic picks by category and folder.">
                    <Select id={`${uid}-project`} value={values.projectId} onChange={(v) => set('projectId', v)} searchable={false} options={[{ value: '', label: 'Automatic' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
                  </Row>
                ) : null}
                <Row id={`${uid}-description`} label="Description" hint="What done looks like. The agent reads this together with the title." error={shown('description')}>
                  <textarea
                    id={`${uid}-description`}
                    className="textarea"
                    rows={3}
                    value={values.description}
                    aria-describedby={`${uid}-description-msg`}
                    onChange={(e) => set('description', e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                        e.preventDefault();
                        void submit();
                      }
                    }}
                  />
                </Row>
                <Row id={`${uid}-notes`} label="Notes" error={shown('notes')}>
                  <textarea id={`${uid}-notes`} className="textarea" rows={3} value={values.notes} aria-describedby={`${uid}-notes-msg`} onChange={(e) => set('notes', e.target.value)} />
                </Row>
                <Row id={`${uid}-outstanding`} label="Still to do" hint="What is left before this is finished." error={shown('outstanding')}>
                  <textarea id={`${uid}-outstanding`} className="textarea" rows={2} value={values.outstanding} aria-describedby={`${uid}-outstanding-msg`} onChange={(e) => set('outstanding', e.target.value)} />
                </Row>
                <Row id={`${uid}-progress`} label="Progress" error={shown('progress')}>
                  <div className="vw-progress-edit">
                    <input
                      className="vw-range"
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={values.progress.trim() && Number.isFinite(Number(values.progress)) ? Number(values.progress) : 0}
                      aria-label="Progress, from 0 to 100 percent"
                      style={{ ['--p' as string]: `${values.progress.trim() ? Math.min(100, Math.max(0, Number(values.progress) || 0)) : 0}%` }}
                      onChange={(e) => set('progress', e.target.value)}
                    />
                    <span className="vw-progress-edit__num">
                      <input
                        id={`${uid}-progress`}
                        className="input"
                        inputMode="numeric"
                        placeholder="Not set"
                        value={values.progress}
                        aria-invalid={!!shown('progress')}
                        aria-describedby={`${uid}-progress-msg`}
                        onChange={(e) => set('progress', e.target.value.replace(/[^0-9.]/g, '').slice(0, 5))}
                      />
                      <span aria-hidden>%</span>
                    </span>
                  </div>
                </Row>
                <Row id={`${uid}-assignees`} label="People" hint={`Names of the people it is for. Press Enter after each name. Up to ${LIMITS.assignees}.`}>
                  <div className="vw-chips-edit">
                    {values.assignees.map((a) => (
                      <span key={a} className="vw-chip-edit">
                        {a}
                        <button type="button" aria-label={`Remove ${a}`} onClick={() => set('assignees', values.assignees.filter((x) => x !== a))}>
                          <X aria-hidden />
                        </button>
                      </span>
                    ))}
                    <input
                      id={`${uid}-assignees`}
                      className="vw-chips-edit__input"
                      value={draftAssignee}
                      autoComplete="off"
                      disabled={values.assignees.length >= LIMITS.assignees}
                      placeholder={values.assignees.length ? 'Add another' : 'Add a name'}
                      aria-describedby={`${uid}-assignees-msg`}
                      onChange={(e) => setDraftAssignee(e.target.value.slice(0, LIMITS.assigneeName))}
                      onKeyDown={assigneeKey}
                      onBlur={() => addAssignee(draftAssignee)}
                    />
                    <IconButton icon={Plus} label="Add this name" className="vw-chips-edit__add" disabled={!draftAssignee.trim()} onClick={() => addAssignee(draftAssignee)} />
                  </div>
                </Row>
                <Row id={`${uid}-agent`} label="Agent" hint={agent ? agent.role : 'Optional. You can assign or change the agent later from the task card.'}>
                  <Select
                    id={`${uid}-agent`}
                    value={values.agentId}
                    aria-describedby={`${uid}-agent-msg`}
                    onChange={(v) => {
                      set('agentId', v);
                      if (!v) set('start', false);
                    }}
                    searchPlaceholder="Search agents"
                    options={[{ value: '', label: 'No agent yet' }, ...sortedAgents.map((a) => ({ value: a.id, label: a.name, hint: a.role, keywords: a.role, icon: <AgentMark agent={a} size={24} lamp={false} /> }))]}
                  />
                </Row>
                <Row id={`${uid}-folder`} label="Folder" hint="Where the agent works on this task. Leave it empty to use the agent's own folder." error={shown('folder')}>
                  <Suggest
                    id={`${uid}-folder`}
                    className="input mono"
                    suggestions={roots}
                    value={values.folder}
                    spellCheck={false}
                    aria-invalid={!!shown('folder')}
                    aria-describedby={`${uid}-folder-msg`}
                    placeholder={roots[0] ?? examplePath()}
                    onChange={(v) => set('folder', v)}
                  />
                </Row>
                {!editing ? (
                  <label className={cx('vw-check', 'vw-check--boxed', !values.agentId && 'vw-check--locked')}>
                    <input type="checkbox" checked={values.start && !!values.agentId} disabled={!values.agentId} onChange={(e) => set('start', e.target.checked)} />
                    <span className="vw-check__body">
                      <span className="vw-check__title">Start the agent now</span>
                      <span className="vw-check__hint">
                        {!values.agentId
                          ? 'Choose an agent first.'
                          : agent?.level === 'change'
                            ? `${agent.name} starts as soon as the task is added. It changes files only with your approval.`
                            : `${agent?.name ?? 'The agent'} starts as soon as the task is added.`}
                      </span>
                    </span>
                  </label>
                ) : null}
                <div ref={filesRef}>
                  <Row id={`${uid}-files`} label="Task files" hint="These stay with the task, and an agent started on it gets copies. Removing a file here does not delete it.">
                    <div className={cx('attach-row', load === 'error' && 'attach-row--off')} inert={load === 'error' || undefined}>
                      <div className="attach-row__bar">
                        <AttachButton attach={attach} />
                        <span>{attach.chips.length ? 'Attached to this task' : 'Attach files, or drop them here'}</span>
                      </div>
                      {load === 'loading' ? (
                        <p className="attach-chips__note" role="status">
                          Loading the task files.
                        </p>
                      ) : null}
                      {load === 'error' ? (
                        <p className="attach-chips__note" role="alert">
                          The task files could not be loaded, so they cannot be changed right now. Everything else can still be saved.
                        </p>
                      ) : null}
                      <AttachChips attach={attach} />
                    </div>
                  </Row>
                </div>
              </div>

              <div className="vw-mfoot">
                {confirm ? (
                  <div className="vw-confirm" role="alertdialog" aria-labelledby={`${uid}-discard`}>
                    <span className="vw-confirm__text" id={`${uid}-discard`}>
                      {editing ? 'Discard these changes? Nothing has been saved yet.' : 'Discard this task? Nothing has been added yet.'}
                    </span>
                    <Button type="button" variant="ghost" onClick={() => setConfirm(false)}>
                      Keep editing
                    </Button>
                    <Button type="button" variant="danger" onClick={close}>
                      Discard
                    </Button>
                  </div>
                ) : (
                  <>
                    <span className="vw-spacer" />
                    <Button type="button" variant="ghost" onClick={requestClose}>
                      Cancel
                    </Button>
                    <Button ref={submitBtn} type="submit" variant="primary" loading={saving} disabled={attach.busy || (!!editing && load === 'loading')} title={attach.busy ? BUSY_TITLE : undefined}>
                      {editing ? 'Save' : values.agentId && values.start ? 'Add task and start' : 'Add task'}
                    </Button>
                  </>
                )}
              </div>
            </form>
          )}
        </AttachDrop>
      </FocusScope>
    </Modal>
  );
}

// ---------------------------------------------------------------- values

type Lists = { statuses: ReturnType<typeof useTaskLists>['statuses']; priorities: ReturnType<typeof useTaskLists>['priorities']; categories: ReturnType<typeof useTaskLists>['categories'] };

function emptyValues(statuses: Lists['statuses']): Values {
  return {
    title: '',
    description: '',
    notes: '',
    outstanding: '',
    statusId: firstWithRole(statuses, 'todo')?.id ?? statuses[0]?.id ?? '',
    priorityId: '',
    categoryId: '',
    progress: '',
    due: '',
    assignees: [],
    agentId: '',
    folder: '',
    projectId: '',
    start: false,
  };
}

function fromPreset(p: Record<string, unknown> | undefined, statuses: Lists['statuses'], priorities: Lists['priorities'], categories: Lists['categories']): Values {
  const base = emptyValues(statuses);
  const str = (k: string) => (typeof p?.[k] === 'string' ? (p[k] as string) : '');
  const status = findStatus(statuses, { id: str('status'), label: str('status') });
  return {
    ...base,
    title: str('title'),
    description: str('description'),
    statusId: status?.id ?? base.statusId,
    priorityId: findOption(priorities, { id: str('priority'), label: str('priority') })?.id ?? '',
    categoryId: findOption(categories, { id: str('category'), label: str('category') })?.id ?? '',
    due: dateOnly(str('due')),
    agentId: str('agentId'),
    folder: str('folder'),
    projectId: str('projectId'),
    start: p?.start === true,
  };
}

function fromTask(t: Task | undefined, statuses: Lists['statuses'], priorities: Lists['priorities'], categories: Lists['categories']): Values {
  const base = emptyValues(statuses);
  if (!t) return base;
  return {
    title: t.title,
    description: t.description ?? '',
    notes: t.notes ?? '',
    outstanding: t.outstanding ?? '',
    statusId: findStatus(statuses, { id: t.statusId, label: t.status })?.id ?? '__kept',
    priorityId: findOption(priorities, { id: t.priorityId, label: t.priority })?.id ?? (t.priority ? '__kept' : ''),
    categoryId: findOption(categories, { id: t.categoryId, label: t.category })?.id ?? (t.category ? '__kept' : ''),
    progress: percent(t.progress),
    due: dateOnly(t.due ?? ''),
    assignees: t.assignees ?? [],
    agentId: t.agentId ?? '',
    folder: t.folder ?? '',
    projectId: t.projectId ?? '',
    start: false,
  };
}

/** The fields that differ from where the dialog started, as an update. Cleared fields go as null. */
function changes(from: Values, to: Values): UpdateTaskRequest {
  const out: UpdateTaskRequest = {};
  if (to.title.trim() !== from.title.trim()) out.title = to.title.trim();
  if (to.statusId !== from.statusId && to.statusId !== '__kept') out.status = to.statusId;
  if (to.priorityId !== from.priorityId && to.priorityId !== '__kept') out.priority = to.priorityId || null;
  if (to.categoryId !== from.categoryId && to.categoryId !== '__kept') out.category = to.categoryId || null;
  if (to.description.trim() !== from.description.trim()) out.description = to.description.trim() || null;
  if (to.notes.trim() !== from.notes.trim()) out.notes = to.notes.trim() || null;
  if (to.outstanding.trim() !== from.outstanding.trim()) out.outstanding = to.outstanding.trim() || null;
  if (to.progress.trim() !== from.progress.trim()) out.progress = to.progress.trim() ? Number(to.progress) / 100 : null;
  if (to.due !== from.due) out.due = to.due || null;
  if (JSON.stringify(to.assignees) !== JSON.stringify(from.assignees)) out.assignees = to.assignees;
  if (to.agentId !== from.agentId) out.agentId = to.agentId || null;
  if (to.folder.trim() !== from.folder.trim()) out.folder = to.folder.trim() || null;
  if (to.projectId !== from.projectId) out.projectId = to.projectId || null;
  return out;
}

/** Puts back only the fields this save changed, so an edit made elsewhere in the meantime is not undone. */
function restoreKeys(cur: Task, before: Task, body: UpdateTaskRequest): Task {
  const keys: Record<string, (keyof Task)[]> = {
    status: ['status', 'statusId', 'statusRole'],
    priority: ['priority', 'priorityId'],
    category: ['category', 'categoryId'],
  };
  const next: Task = { ...cur };
  for (const k of Object.keys(body)) {
    for (const f of keys[k] ?? [k as keyof Task]) {
      if (before[f] === undefined) delete next[f];
      else (next as unknown as Record<string, unknown>)[f] = before[f];
    }
  }
  return next;
}

/** What the card shows while the save is on its way. */
function optimistic(t: Task, body: UpdateTaskRequest, lists: Lists): Task {
  const next: Task = { ...t };
  if (body.title !== undefined) next.title = body.title;
  if (body.status !== undefined) {
    const s = findStatus(lists.statuses, { id: body.status, label: body.status });
    if (s) Object.assign(next, { status: s.label, statusId: s.id, statusRole: s.role });
  }
  if (body.priority !== undefined) {
    const p = body.priority ? findOption(lists.priorities, { id: body.priority, label: body.priority }) : undefined;
    next.priority = p?.label;
    next.priorityId = p?.id;
  }
  if (body.category !== undefined) {
    const c = body.category ? findOption(lists.categories, { id: body.category, label: body.category }) : undefined;
    next.category = c?.label;
    next.categoryId = c?.id;
  }
  if (body.description !== undefined) next.description = body.description ?? undefined;
  if (body.notes !== undefined) next.notes = body.notes ?? undefined;
  if (body.outstanding !== undefined) next.outstanding = body.outstanding ?? undefined;
  if (body.progress !== undefined) next.progress = body.progress ?? undefined;
  if (body.due !== undefined) next.due = body.due ?? undefined;
  if (body.assignees !== undefined) next.assignees = body.assignees;
  if (body.agentId !== undefined) next.agentId = body.agentId ?? undefined;
  if (body.folder !== undefined) next.folder = body.folder ?? undefined;
  if (body.projectId !== undefined) next.projectId = body.projectId || undefined;
  return next;
}

function Row({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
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
        <span className="field__hint" id={`${id}-msg`}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}
