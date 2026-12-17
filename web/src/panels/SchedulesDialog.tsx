// Schedules: work an agent does again and again. The list shows each schedule in words ("Weekdays at 8:30"), when it runs
// next and how the last run went; the form builds a cadence without any jargon. The morning briefing is the first row:
// built in, so only its time and days can change. Autopilot is the master switch, and the dialog says so when it is off.
import { useMemo, useState } from 'react';
import { CalendarClock, Pencil, Play, Plus, Trash2, X } from 'lucide-react';
import { ROUTES, type SchedulesResponse } from '../../../shared/api.ts';
import { WEEKDAY_NAMES, cadenceWords } from '../../../shared/cadence.ts';
import { isDone } from '../../../shared/tasks.ts';
import type { ScheduleStatus, ScheduleView } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useTaskLists } from '../taskLists.ts';
import { useDashed } from '../store.ts';
import { AgentAvatar, Button, Empty, IconButton, Modal, Toggle, cx, type Tone } from '../ui/kit.tsx';
import { Select } from '../ui/Select.tsx';
import { Badge } from './vwKit.tsx';
import { FocusScope } from './SkillPicker.tsx';
import { blankForm, formFrom, formToInput, whenWords, type FormErrors, type ScheduleForm } from './scheduleForm.ts';

const STATUS_TONE: Record<ScheduleStatus, Tone> = { started: 'accent', done: 'mint', failed: 'coral', skipped: 'neutral', held: 'amber' };
const STATUS_LABEL: Record<ScheduleStatus, string> = { started: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped', held: 'Held' };
const SHORT_DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const KIND_OPTIONS = [
  { value: 'daily', label: 'Every day, on days I choose' },
  { value: 'weekly', label: 'Once a week' },
  { value: 'monthly', label: 'Once a month' },
  { value: 'hours', label: 'Every few hours' },
];

/** Puts a changed schedule list into the store from an answer, so the dialog updates before the live event arrives. */
async function refresh(): Promise<void> {
  try {
    const res = await api.get<SchedulesResponse>(path(ROUTES.schedules));
    if (res?.items) useDashed.getState().apply({ t: 'schedules', schedules: res.items });
  } catch {
    /* the live stream will catch up */
  }
}

export function SchedulesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const schedules = useDashed((s) => s.schedules);
  const autopilot = useDashed((s) => s.settings?.autopilot ?? false);
  const agents = useDashed((s) => s.agents);
  const [editing, setEditing] = useState<{ id: string | null; builtin: boolean } | null>(null);
  const [form, setForm] = useState<ScheduleForm>(() => blankForm());
  const [errors, setErrors] = useState<FormErrors>({});
  // Once a save has been tried, every change is checked at once, so an error goes the moment its field is right.
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setEditing(null);
      setErrors({});
      setTouched(false);
      setBusy(null);
      setConfirmDelete(null);
      void refresh();
    }
  }

  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const now = new Date();

  const begin = (s?: ScheduleView) => {
    setErrors({});
    setTouched(false);
    setEditing({ id: s?.id ?? null, builtin: !!s?.builtin });
    setForm(s ? formFrom(s) : blankForm(agents.find((a) => !a.id.startsWith('chief'))?.id ?? agents[0]?.id ?? ''));
  };
  const recheck = (f: ScheduleForm) => {
    if (!editing || editing.builtin) return;
    const r = formToInput(f, editing.id ? 'edit' : 'new');
    setErrors('errors' in r ? r.errors : {});
  };
  const set = <K extends keyof ScheduleForm>(k: K, v: ScheduleForm[K]) => {
    const next = { ...form, [k]: v };
    setForm(next);
    if (touched) recheck(next);
    else if (editing?.builtin) setErrors({});
  };

  const save = async () => {
    if (!editing) return;
    const st = useDashed.getState();
    setTouched(true);
    setBusy('save');
    try {
      if (editing.builtin) {
        // The morning briefing: only its time and days.
        const r = formToInput({ ...form, name: 'Morning briefing', agentId: 'x', prompt: 'x' }, 'edit');
        if ('errors' in r) {
          setErrors({ cadence: r.errors.cadence });
          return;
        }
        // Only the time and days: whether it runs follows Autopilot, so nothing else is sent.
        await api.patch(path(ROUTES.scheduleUpdate, { id: editing.id ?? 'briefing' }), { cadence: r.input.cadence });
      } else {
        const r = formToInput(form, editing.id ? 'edit' : 'new');
        if ('errors' in r) {
          setErrors(r.errors);
          return;
        }
        if (editing.id) await api.patch(path(ROUTES.scheduleUpdate, { id: editing.id }), r.input);
        else await api.post(path(ROUTES.scheduleCreate), r.input);
      }
      await refresh();
      st.toast('success', editing.id ? 'The schedule was saved.' : 'The schedule was added. Nothing runs until its first time comes round.');
      setEditing(null);
    } catch (err) {
      st.toast('error', errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (s: ScheduleView, on: boolean) => {
    setBusy(s.id);
    try {
      await api.patch(path(ROUTES.scheduleUpdate, { id: s.id }), { enabled: on });
      await refresh();
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const runNow = async (s: ScheduleView) => {
    setBusy(`run-${s.id}`);
    try {
      await api.post(path(ROUTES.scheduleRunNow, { id: s.id }));
      await refresh();
      useDashed.getState().toast('success', `${s.name} has started. It runs once now; its usual times do not change.`);
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (s: ScheduleView) => {
    setBusy(s.id);
    try {
      await api.del(path(ROUTES.scheduleRemove, { id: s.id }));
      await refresh();
      setConfirmDelete(null);
      useDashed.getState().toast('info', `${s.name} was deleted.`);
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const title = editing ? (editing.builtin ? 'Morning briefing' : editing.id ? 'Edit schedule' : 'New schedule') : 'Schedules';

  return (
    <Modal open={open} onClose={onClose} label="Schedules">
      <FocusScope active={open}>
        <div className="vw-mhead">
          <span className="vw-mhead__icon" aria-hidden>
            <CalendarClock />
          </span>
          <div className="vw-mhead__text">
            <h2>{title}</h2>
            <p>
              {editing
                ? 'Times are in this computer’s time zone. Switching a schedule on never runs it straight away.'
                : 'Work an agent repeats by itself, at times you choose. Each schedule shows when it runs next and how the last run went.'}
            </p>
          </div>
          <IconButton icon={X} label="Close" className="vw-mhead__close" onClick={onClose} />
        </div>

        {editing ? (
          <form
            className="vw-mform"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="vw-mbody sch-form">
              <ScheduleFields form={form} set={set} errors={errors} builtin={editing.builtin} />
            </div>
            <div className="vw-mfoot">
              <Button type="submit" variant="accent" loading={busy === 'save'}>
                Save schedule
              </Button>
              <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="vw-mbody">
              {!autopilot ? (
                <p className="sch-banner" role="status">
                  Autopilot is off, so no schedule runs by itself. Turn it on in Settings. Run now still works.
                </p>
              ) : null}
              {!schedules.length ? (
                <Empty icon={CalendarClock} title="No schedules yet">
                  Add one and an agent repeats its work at the times you choose.
                </Empty>
              ) : (
                <ul className="vw-list sch-list" aria-label="Schedules">
                  {schedules.map((s) => {
                    const agent = byId.get(s.agentId);
                    const paused = !autopilot && s.enabled;
                    return (
                      <li key={s.id} className="sch-row">
                        <div className="sch-row__main">
                          <div className="sch-row__title">
                            {s.builtin ? <span className="sch-built">Built in</span> : <AgentAvatar agent={agent} size={28} />}
                            <h3>{s.name}</h3>
                          </div>
                          <p className="sch-row__words">
                            {cadenceWords(s.cadence)}
                            {!s.builtin && agent ? <span className="vw-muted"> {'·'} {agent.name}</span> : null}
                          </p>
                          <p className="sch-row__meta vw-muted">
                            {!s.enabled ? (s.builtin ? 'Off: no work days are chosen' : 'Switched off') : paused ? 'Paused while Autopilot is off' : `Next: ${whenWords(s.nextRun, now)}`}
                          </p>
                          {s.lastStatus ? (
                            <p className="sch-row__last">
                              <Badge tone={STATUS_TONE[s.lastStatus]} dot>
                                {STATUS_LABEL[s.lastStatus]}
                              </Badge>{' '}
                              <span className="vw-muted">{s.lastNote ?? (s.lastRun ? `Last run ${whenWords(s.lastRun, now).toLowerCase()}` : '')}</span>
                            </p>
                          ) : (
                            <p className="sch-row__last vw-muted">Has not run yet.</p>
                          )}
                        </div>
                        <div className="sch-row__acts">
                          {s.builtin ? (
                            <span className="sch-follow vw-muted">Follows Autopilot</span>
                          ) : (
                            <Toggle checked={s.enabled} onChange={(v) => void toggle(s, v)} label={`${s.name} on or off`} />
                          )}
                          <Button variant="quiet" icon={Play} loading={busy === `run-${s.id}`} onClick={() => void runNow(s)} aria-label={`Run now: ${s.name}`}>
                            Run now
                          </Button>
                          <IconButton icon={Pencil} label={`Edit ${s.name}`} onClick={() => begin(s)} />
                          {!s.builtin ? (
                            confirmDelete === s.id ? (
                              <>
                                <Button variant="quiet" onClick={() => void remove(s)} loading={busy === s.id}>
                                  Delete it
                                </Button>
                                <Button variant="ghost" onClick={() => setConfirmDelete(null)}>
                                  Keep it
                                </Button>
                              </>
                            ) : (
                              <IconButton icon={Trash2} label={`Delete ${s.name}`} onClick={() => setConfirmDelete(s.id)} />
                            )
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className="vw-mfoot">
              <Button variant="accent" icon={Plus} onClick={() => begin()}>
                New schedule
              </Button>
            </div>
          </>
        )}
      </FocusScope>
    </Modal>
  );
}

function DayPicker({ days, onChange, label, error }: { days: number[]; onChange: (d: number[]) => void; label: string; error?: string }) {
  return (
    <div className="field">
      <span className="field__label" id={`sch-${label}`}>
        {label}
      </span>
      <div className="sch-days" role="group" aria-labelledby={`sch-${label}`}>
        {SHORT_DAY.map((d, i) => {
          const n = i + 1;
          const on = days.includes(n);
          return (
            <button
              key={d}
              type="button"
              className={cx('sch-day', on && 'is-on')}
              aria-pressed={on}
              title={WEEKDAY_NAMES[i]}
              onClick={() => onChange(on ? days.filter((x) => x !== n) : [...days, n].sort((a, b) => a - b))}
            >
              {d}
              <span className="fx-sr">{WEEKDAY_NAMES[i].slice(3)}</span>
            </button>
          );
        })}
      </div>
      {error ? (
        <span className="vw-field__error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function ScheduleFields({ form, set, errors, builtin }: { form: ScheduleForm; set: <K extends keyof ScheduleForm>(k: K, v: ScheduleForm[K]) => void; errors: FormErrors; builtin: boolean }) {
  const agents = useDashed((s) => s.agents);
  const tasks = useDashed((s) => s.tasks);
  const { categories } = useTaskLists();
  const openTasks = useMemo(() => tasks.filter((t) => !isDone(t)).sort((a, b) => a.title.localeCompare(b.title)), [tasks]);
  const kind = builtin ? 'daily' : form.kind;
  return (
    <>
      {!builtin ? (
        <>
          <div className={cx('field', errors.name && 'vw-field--error')}>
            <label className="field__label" htmlFor="sch-name">
              Name
            </label>
            <input id="sch-name" className="input" value={form.name} aria-invalid={!!errors.name} placeholder="For example: Morning check of the failing runs" onChange={(e) => set('name', e.target.value)} />
            {errors.name ? (
              <span className="vw-field__error" role="alert">
                {errors.name}
              </span>
            ) : null}
          </div>
          <div className={cx('field', errors.agentId && 'vw-field--error')}>
            <label className="field__label" htmlFor="sch-agent">
              Agent
            </label>
            <Select
              id="sch-agent"
              value={form.agentId}
              onChange={(v) => set('agentId', v)}
              placeholder="Choose an agent"
              options={agents.filter((a) => !a.id.startsWith('chief')).map((a) => ({ value: a.id, label: a.name, hint: a.role }))}
            />
            {errors.agentId ? (
              <span className="vw-field__error" role="alert">
                {errors.agentId}
              </span>
            ) : null}
          </div>
          <div className="field">
            <span className="field__label" id="sch-what">
              What should it do?
            </span>
            <div className="sch-kinds" role="radiogroup" aria-labelledby="sch-what">
              {(['prompt', 'task'] as const).map((k) => (
                <label key={k} className={cx('sch-kind', form.targetKind === k && 'is-on')}>
                  <input type="radio" name="sch-target" checked={form.targetKind === k} onChange={() => set('targetKind', k)} />
                  {k === 'prompt' ? 'Follow these words' : 'Work on a task'}
                </label>
              ))}
            </div>
          </div>
          {form.targetKind === 'prompt' ? (
            <div className={cx('field', errors.prompt && 'vw-field--error')}>
              <label className="field__label" htmlFor="sch-prompt">
                Words for the agent
              </label>
              <textarea id="sch-prompt" className="textarea" rows={3} value={form.prompt} aria-invalid={!!errors.prompt} onChange={(e) => set('prompt', e.target.value)} />
              {errors.prompt ? (
                <span className="vw-field__error" role="alert">
                  {errors.prompt}
                </span>
              ) : null}
            </div>
          ) : (
            <div className={cx('field', errors.taskId && 'vw-field--error')}>
              <label className="field__label" htmlFor="sch-task">
                Task
              </label>
              <Select id="sch-task" value={form.taskId} onChange={(v) => set('taskId', v)} placeholder="Choose a task" searchPlaceholder="Search tasks" options={openTasks.map((t) => ({ value: t.id, label: t.title }))} />
              {errors.taskId ? (
                <span className="vw-field__error" role="alert">
                  {errors.taskId}
                </span>
              ) : null}
            </div>
          )}
        </>
      ) : null}

      {/* The built-in briefing always runs daily: it has no kind to choose, so only its time and days are shown. */}
      {!builtin ? (
        <div className={cx('field', errors.cadence && 'vw-field--error')}>
          <label className="field__label" htmlFor="sch-kind">
            When
          </label>
          <Select id="sch-kind" value={form.kind} onChange={(v) => set('kind', v as ScheduleForm['kind'])} options={KIND_OPTIONS} />
        </div>
      ) : null}

      {kind === 'hours' ? (
        <div className="sch-grid">
          <div className="field">
            <label className="field__label" htmlFor="sch-every">
              Every (hours)
            </label>
            <input id="sch-every" className="input" type="number" min={1} max={12} value={form.every} onChange={(e) => set('every', e.target.value)} />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="sch-from">
              From
            </label>
            <input id="sch-from" className="input" type="time" value={form.from} onChange={(e) => set('from', e.target.value)} />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="sch-to">
              Until
            </label>
            <input id="sch-to" className="input" type="time" value={form.to} onChange={(e) => set('to', e.target.value)} />
          </div>
        </div>
      ) : (
        <div className="sch-grid">
          <div className="field">
            <label className="field__label" htmlFor="sch-time">
              At
            </label>
            <input id="sch-time" className="input" type="time" value={form.time} onChange={(e) => set('time', e.target.value)} />
          </div>
          {kind === 'weekly' ? (
            <div className="field">
              <label className="field__label" htmlFor="sch-weekday">
                On
              </label>
              <Select id="sch-weekday" value={String(form.weekday)} onChange={(v) => set('weekday', Number(v))} options={WEEKDAY_NAMES.map((n, i) => ({ value: String(i + 1), label: n }))} />
            </div>
          ) : null}
          {kind === 'monthly' ? (
            <div className="field">
              <label className="field__label" htmlFor="sch-monthday">
                On day
              </label>
              <Select
                id="sch-monthday"
                value={form.monthDay}
                onChange={(v) => set('monthDay', v)}
                options={[...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })), { value: 'last', label: 'The last day of the month' }]}
              />
            </div>
          ) : null}
        </div>
      )}
      {kind === 'daily' || kind === 'hours' ? <DayPicker days={form.days} onChange={(d) => set('days', d)} label="Days" error={errors.cadence} /> : errors.cadence ? (
        <span className="vw-field__error" role="alert">
          {errors.cadence}
        </span>
      ) : null}

      {!builtin ? (
        <>
          <div className={cx('field', errors.budget && 'vw-field--error')}>
            <label className="field__label" htmlFor="sch-budget">
              Most one run may spend (optional, in dollars)
            </label>
            <input id="sch-budget" className="input" inputMode="decimal" value={form.budget} aria-invalid={!!errors.budget} placeholder="No limit" onChange={(e) => set('budget', e.target.value)} />
            {errors.budget ? (
              <span className="vw-field__error" role="alert">
                {errors.budget}
              </span>
            ) : (
              <span className="field__hint">An estimate, not a bill. The run stops when it reaches this.</span>
            )}
          </div>
          {form.targetKind === 'prompt' ? (
          <label className="sch-check">
            <input type="checkbox" checked={form.holdTask} onChange={(e) => set('holdTask', e.target.checked)} />
            Create a task to hold each result
          </label>
          ) : null}
          {form.holdTask && form.targetKind === 'prompt' ? (
            <div className="sch-grid">
              <div className="field">
                <label className="field__label" htmlFor="sch-cat">
                  Category (optional)
                </label>
                <Select id="sch-cat" value={form.category} onChange={(v) => set('category', v)} options={[{ value: '', label: 'No category' }, ...categories.map((c) => ({ value: c.label, label: c.label }))]} />
              </div>
              <div className="field">
                <label className="field__label" htmlFor="sch-who">
                  Assigned to (optional)
                </label>
                <input id="sch-who" className="input" value={form.assignee} onChange={(e) => set('assignee', e.target.value)} />
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}
