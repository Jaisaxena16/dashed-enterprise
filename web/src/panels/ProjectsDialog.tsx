// Projects: notes your agents read before they start. A project covers some task categories and work folders; every run
// for one of them gets its notes. The list shows each project; the editor is a calm Markdown page with a preview that
// uses the safe renderer, and a list of earlier versions with Restore. Dashed never writes into your work folders.
import { useId, useState } from 'react';
import { FolderKanban, Pencil, Plus, RotateCcw, X } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { BLANK_NOTES, MAX_NAME, MAX_NOTES, NOTES_PROMPT_MAX, type Project, type ProjectVersion } from '../../../shared/projects.ts';
import { ApiError, api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { useTaskLists } from '../taskLists.ts';
import { Button, Empty, IconButton, Modal, cx } from '../ui/kit.tsx';
import { Markdown } from '../ui/Markdown.tsx';
import { FocusScope } from './SkillPicker.tsx';

type Full = Project & { versions: ProjectVersion[] };
interface Form {
  name: string;
  categories: string;
  folders: string;
  notes: string;
}

const HELP = 'Dashed never writes into your work folders, and Claude Code still reads CLAUDE.md there.';
const blank = (): Form => ({ name: '', categories: '', folders: '', notes: BLANK_NOTES });
const formOf = (p: Project): Form => ({ name: p.name, categories: p.categories.join(', '), folders: p.folders.join('\n'), notes: p.notes });
const lines = (s: string): string[] => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
const commas = (s: string): string[] => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};

export function ProjectsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const projects = useDashed((s) => s.projects);
  const { categories: knownOptions } = useTaskLists();
  const known = knownOptions.map((c) => c.label);
  const [editing, setEditing] = useState<{ id: string | null } | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  /** The version of the page this editor opened (its updatedAt). A save is refused if the page has changed since. */
  const [conflict, setConflict] = useState(false);
  const [baseAt, setBaseAt] = useState<string | undefined>();
  const [wasOpen, setWasOpen] = useState(false);
  const uid = useId();
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setEditing(null);
      setError('');
      setBusy(null);
      setConfirm(null);
    }
  }

  const load = (full: Full) => {
    setForm(formOf(full));
    setVersions(full.versions ?? []);
    setBaseAt(full.updatedAt);
    setConflict(false);
  };
  // The page was changed somewhere else while this editor is open (a line kept from the phone, say): say so before a save is tried.
  const liveAt = editing?.id ? projects.find((p) => p.id === editing.id)?.updatedAt : undefined;
  const changedMeanwhile = !!(editing?.id && busy !== 'save' && baseAt && liveAt && liveAt !== baseAt);
  const reload = async () => {
    if (!editing?.id) return;
    setBusy('reload');
    try {
      load(await api.get<Full>(path(ROUTES.projectGet, { id: editing.id })));
      setError('');
      useDashed.getState().toast('success', 'Loaded the newest version of the notes.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };
  const begin = async (id?: string) => {
    setError('');
    setConflict(false);
    setBaseAt(undefined);
    setTab('write');
    setConfirm(null);
    if (!id) {
      setEditing({ id: null });
      setForm(blank());
      setVersions([]);
      return;
    }
    setBusy(`open-${id}`);
    try {
      load(await api.get<Full>(path(ROUTES.projectGet, { id })));
      setEditing({ id });
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const save = async (overwrite = false) => {
    if (!editing) return;
    if (!form.name.trim()) {
      setError('Give the project a name.');
      return;
    }
    setBusy('save');
    setError('');
    const body = { name: form.name, categories: commas(form.categories), folders: lines(form.folders), notes: form.notes, ...(editing.id && baseAt && !overwrite ? { baseUpdatedAt: baseAt } : {}) };
    try {
      const saved = editing.id
        ? await api.patch<Full>(path(ROUTES.projectUpdate, { id: editing.id }), body)
        : await api.post<Full>(path(ROUTES.projectCreate), body);
      useDashed.getState().toast('success', editing.id ? 'The project was saved.' : 'The project was added. Runs for its categories and folders now get its notes.');
      if (editing.id) {
        load(saved);
      } else {
        setEditing(null);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setConflict(true);
      else setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const restore = async (v: ProjectVersion) => {
    if (!editing?.id) return;
    setBusy(`restore-${v.id}`);
    setError('');
    try {
      load(await api.post<Full>(path(ROUTES.projectRestore, { id: editing.id }), { version: v.id }));
      setConfirm(null);
      useDashed.getState().toast('success', `Brought back the version from ${when(v.at)}. The page it replaced is kept, so you can undo this.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const title = editing ? (editing.id ? 'Edit project' : 'New project') : 'Projects';
  const over = form.notes.length > NOTES_PROMPT_MAX;
  const suggestions = known.filter((c) => !commas(form.categories).some((x) => x.toLowerCase() === c.toLowerCase()));

  return (
    <Modal open={open} onClose={onClose} label="Projects">
      <FocusScope active={open}>
        <div className="vw-mhead">
          <span className="vw-mhead__icon" aria-hidden>
            <FolderKanban />
          </span>
          <div className="vw-mhead__text">
            <h2>{title}</h2>
            <p>{editing ? 'Write what your agents should know before they start.' : 'Notes your agents read before they start work for a category or a folder.'}</p>
          </div>
          <IconButton icon={X} label="Close" className="vw-mhead__close" onClick={onClose} />
        </div>

        {editing ? (
          <form
            className="vw-mform"
            onSubmit={(e) => {
              e.preventDefault();
              void save(false);
            }}
          >
            <div className="vw-mbody prj-form">
              <p className="prj-help">{HELP}</p>
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-name`}>
                  Name
                </label>
                <input id={`${uid}-name`} className="input" value={form.name} maxLength={MAX_NAME} placeholder="For example: Website" onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div className="prj-pair">
                <div className="field">
                  <label className="field__label" htmlFor={`${uid}-cats`}>
                    Task categories
                  </label>
                  <input id={`${uid}-cats`} className="input" value={form.categories} placeholder="Build, Content" onChange={(e) => setForm({ ...form, categories: e.target.value })} />
                  <span className="prj-hint">Separate them with commas. A task in one of these gets the notes.</span>
                  {suggestions.length ? (
                    <span className="prj-chips" role="group" aria-label="Add a category">
                      {suggestions.slice(0, 6).map((c) => (
                        <button key={c} type="button" className="prj-chip" onClick={() => setForm({ ...form, categories: [...commas(form.categories), c].join(', ') })}>
                          <Plus aria-hidden /> {c}
                        </button>
                      ))}
                    </span>
                  ) : null}
                </div>
                <div className="field">
                  <label className="field__label" htmlFor={`${uid}-folders`}>
                    Work folders
                  </label>
                  <textarea id={`${uid}-folders`} className="textarea" rows={3} value={form.folders} placeholder="One full folder path per line" onChange={(e) => setForm({ ...form, folders: e.target.value })} />
                  <span className="prj-hint">A run inside one of these folders gets the notes. Each must be inside your work folders in Settings.</span>
                </div>
              </div>

              <div className="field">
                <div className="prj-notes-head">
                  <label className="field__label" htmlFor={`${uid}-notes`}>
                    Notes
                  </label>
                  <div className="prj-tabs" role="group" aria-label="Notes view">
                    {(['write', 'preview'] as const).map((t) => (
                      <button key={t} type="button" className={cx('prj-tab', tab === t && 'is-on')} aria-pressed={tab === t} onClick={() => setTab(t)}>
                        {t === 'write' ? 'Write' : 'Preview'}
                      </button>
                    ))}
                  </div>
                </div>
                {tab === 'write' ? (
                  <textarea id={`${uid}-notes`} className="textarea prj-editor" rows={14} value={form.notes} maxLength={MAX_NOTES} spellCheck onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                ) : (
                  <div className="prj-preview" role="region" aria-label="Preview of the notes" tabIndex={0}>
                    {form.notes.trim() ? <Markdown text={form.notes} /> : <p className="vw-muted">Nothing here yet.</p>}
                  </div>
                )}
                <span className={cx('prj-hint', over && 'prj-hint--warn')}>
                  {over
                    ? `Agents read up to ${NOTES_PROMPT_MAX.toLocaleString()} characters. The oldest Learned notes are left out first, with a note saying so.`
                    : `Agents read up to ${NOTES_PROMPT_MAX.toLocaleString()} characters. Lines your agents suggest only land in Learned after you choose Keep.`}
                </span>
              </div>

              {conflict || changedMeanwhile ? (
                <div className="prj-conflict" role="alert">
                  <p>
                    These notes changed since you opened them{conflict ? ', so your save was not made' : ''}. A line may have been kept from another screen. Load the newest version to see it, or save yours over it; the version you replace stays under Earlier versions.
                  </p>
                  <span className="prj-version__acts">
                    <Button type="button" variant="quiet" loading={busy === 'reload'} onClick={() => void reload()}>
                      Load the newest
                    </Button>
                    <Button type="button" variant="ghost" loading={busy === 'save'} onClick={() => void save(true)}>
                      Save mine over it
                    </Button>
                  </span>
                </div>
              ) : null}
              {error ? (
                <p className="vw-field__error" role="alert">
                  {error}
                </p>
              ) : null}

              {editing.id ? (
                <section className="prj-versions" aria-labelledby={`${uid}-versions`}>
                  <h3 id={`${uid}-versions`}>Earlier versions</h3>
                  {versions.length ? (
                    <ul className="vw-list">
                      {versions.map((v) => (
                        <li key={v.id} className="prj-version">
                          <span>
                            {when(v.at)} <span className="vw-muted">{'·'} {v.size.toLocaleString()} characters</span>
                          </span>
                          {confirm === v.id ? (
                            <span className="prj-version__acts">
                              <Button type="button" variant="quiet" loading={busy === `restore-${v.id}`} onClick={() => void restore(v)}>
                                Bring it back
                              </Button>
                              <Button type="button" variant="ghost" onClick={() => setConfirm(null)}>
                                Cancel
                              </Button>
                            </span>
                          ) : (
                            <Button type="button" variant="quiet" icon={RotateCcw} aria-label={`Restore the version from ${when(v.at)}`} onClick={() => setConfirm(v.id)}>
                              Restore
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="vw-muted">Each time you save a change, the page as it was is kept here. The last 20 are kept.</p>
                  )}
                </section>
              ) : null}
            </div>
            <div className="vw-mfoot">
              <Button type="submit" variant="accent" loading={busy === 'save'}>
                Save project
              </Button>
              <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                {editing.id ? 'Back to projects' : 'Cancel'}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="vw-mbody">
              <p className="prj-help">{HELP}</p>
              {!projects.length ? (
                <Empty icon={FolderKanban} title="No projects yet">
                  Add one and your agents read its notes before they start work for the categories and folders you choose.
                </Empty>
              ) : (
                <ul className="vw-list prj-list" aria-label="Projects">
                  {projects.map((p) => (
                    <li key={p.id} className="prj-row">
                      <div className="prj-row__main">
                        <h3>{p.name}</h3>
                        <p className="prj-row__meta">
                          {p.categories.length ? `Categories: ${p.categories.join(', ')}` : 'No categories'}
                          {' · '}
                          {p.folders.length ? `${p.folders.length} ${p.folders.length === 1 ? 'folder' : 'folders'}` : 'No folders'}
                        </p>
                        <p className="prj-row__meta vw-muted">Saved {when(p.updatedAt)}</p>
                      </div>
                      <Button variant="quiet" icon={Pencil} loading={busy === `open-${p.id}`} onClick={() => void begin(p.id)} aria-label={`Edit ${p.name}`}>
                        Edit
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="vw-mfoot">
              <Button variant="accent" icon={Plus} onClick={() => void begin()}>
                New project
              </Button>
            </div>
          </>
        )}
      </FocusScope>
    </Modal>
  );
}
