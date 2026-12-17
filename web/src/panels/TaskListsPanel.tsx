// Settings: "Task lists" (the statuses, priorities and categories tasks use, with what each status means) and the
// optional Notion connection (choose a source, check the field mapping, update or disconnect). Both save as you go,
// each change on its own, because a list change may move tasks and needs its own confirmation.
import { useId, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDown, ArrowUp, Link2, ListChecks, Plus, RefreshCw, Trash2, Unplug } from 'lucide-react';
import { ROUTES, type NotionConnectRequest, type NotionInspectResponse, type NotionSource, type TaskListsRequest, type TaskListsResponse } from '../../../shared/api.ts';
import { LIMITS, NOTION_FIELDS, NOTION_FIELD_LABEL, NOTION_FIELD_TYPES, ROLE_HINT, ROLE_LABEL, STATUS_ROLES, guessRoles, missingRoles, newId } from '../../../shared/tasks.ts';
import type { NotionField, NotionProps, Settings, StatusRole, Task, TaskOption, TaskStatusDef } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { ROLE_COLOR, useTaskLists } from '../taskLists.ts';
import { Button, IconButton, Spinner, TimeAgo, cx } from '../ui/kit.tsx';
import { Select } from '../ui/Select.tsx';
import { PanelHead } from './vwKit.tsx';

/** "a", "a and b", "a, b and c". */
const joinRoles = (words: string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

type Kind = 'statuses' | 'priorities' | 'categories';

/** List edits go one at a time, each built from the lists as the one before left them. */
let sendQueue: Promise<void> = Promise.resolve();

const KIND_TEXT: Record<Kind, { title: string; noun: string; plural: string; cap: number; lead: string }> = {
  statuses: { title: 'Statuses', noun: 'status', plural: 'statuses', cap: LIMITS.statuses, lead: 'The columns on your board, in this order.' },
  priorities: { title: 'Priorities', noun: 'priority', plural: 'priorities', cap: LIMITS.priorities, lead: 'How urgent a task is.' },
  categories: { title: 'Categories', noun: 'category', plural: 'categories', cap: LIMITS.categories, lead: 'The kind of work a task is.' },
};

const sameWord = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** How many tasks use each value of a list, by id. */
function useUsage(): Record<Kind, Map<string, number>> {
  const tasks = useDashed((s) => s.tasks);
  return useMemo(() => {
    const out = { statuses: new Map<string, number>(), priorities: new Map<string, number>(), categories: new Map<string, number>() };
    const bump = (m: Map<string, number>, id?: string) => {
      if (id) m.set(id, (m.get(id) ?? 0) + 1);
    };
    for (const t of tasks) {
      bump(out.statuses, t.statusId);
      bump(out.priorities, t.priorityId);
      bump(out.categories, t.categoryId);
    }
    return out;
  }, [tasks]);
}

export function TaskListsPanel() {
  const lists = useTaskLists();
  const notion = useDashed((s) => s.settings?.notion);
  const usage = useUsage();
  const missing = missingRoles(lists.statuses);
  const [announce, setAnnounce] = useState('');
  const fromNotion = (kind: Kind) => !!notion && (kind === 'statuses' || !!notion.props[kind === 'priorities' ? 'priority' : 'category']);

  /** Sends the new lists, and says what happened. Answers whether it worked. */
  const send = (build: () => TaskListsRequest | undefined, okText: string): Promise<boolean> => {
    const run = sendQueue.then(() => sendNow(build, okText));
    sendQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const sendNow = async (build: () => TaskListsRequest | undefined, okText: string): Promise<boolean> => {
    const st = useDashed.getState();
    // Built now, after any earlier edit has answered, so a quick second edit starts from the lists the first one made.
    const req = build();
    if (!req) return false;
    try {
      const res = await api.put<TaskListsResponse>(path(ROUTES.taskLists), { rev: st.settings?.taskListsRev ?? 0, ...req });
      if (res?.settings) st.apply({ t: 'settings', settings: res.settings });
      // Tasks that moved come back through the live feed; ask once so the board is right at once.
      if (res?.moved) {
        try {
          const r = await api.get<{ items?: Task[] }>(path(ROUTES.tasksList));
          if (Array.isArray(r?.items)) st.apply({ t: 'tasks', tasks: r.items });
        } catch {
          /* the live feed catches up */
        }
      }
      st.toast('success', res?.moved ? `${okText} ${res.moved} ${res.moved === 1 ? 'task was' : 'tasks were'} moved.` : okText);
      setAnnounce(okText);
      return true;
    } catch (err) {
      st.toast('error', errorText(err));
      return false;
    }
  };

  return (
    <section className="vw-panel" aria-label="Task lists">
      <PanelHead title="Task lists" icon={ListChecks} />
      <p className="vw-panel__lead">
        The words your tasks use. Each status has a role, so Dashed still knows what finished or waiting means after you rename it. Changes here save as you make them.
      </p>
      {missing.length ? (
        <p className="tl-warn" role="status">
          Your statuses need one that means {joinRoles(missing.map((r) => ROLE_LABEL[r].toLowerCase()))}. Change what one of them means below.
          {missing.includes('done') ? ' Autopilot waits until one means done.' : ''}
        </p>
      ) : null}
      {notion ? (
        <p className="tl-note" role="note">
          These lists come from {notion.title}. Change the names in Notion, then choose Update from Notion below. You can still change what each status means.
        </p>
      ) : null}
      <div className="tl-groups">
        <ListGroup
          kind="statuses"
          items={lists.statuses}
          usage={usage.statuses}
          locked={fromNotion('statuses')}
          others={{ statuses: lists.statuses, priorities: lists.priorities, categories: lists.categories }}
          send={send}
        />
        <ListGroup kind="priorities" items={lists.priorities} usage={usage.priorities} locked={fromNotion('priorities')} others={{ statuses: lists.statuses, priorities: lists.priorities, categories: lists.categories }} send={send} />
        <ListGroup kind="categories" items={lists.categories} usage={usage.categories} locked={fromNotion('categories')} others={{ statuses: lists.statuses, priorities: lists.priorities, categories: lists.categories }} send={send} />
      </div>
      <div className="vw-sr" role="status" aria-live="polite">
        {announce}
      </div>
    </section>
  );
}

type Lists = { statuses: TaskStatusDef[]; priorities: TaskOption[]; categories: TaskOption[] };
type Item = TaskStatusDef | TaskOption;
const roleOf = (i: Item): StatusRole | undefined => (i as TaskStatusDef).role;

function ListGroup({
  kind,
  items,
  usage,
  locked,
  others,
  send,
}: {
  kind: Kind;
  items: readonly Item[];
  usage: Map<string, number>;
  locked: boolean;
  others: Lists;
  send: (build: () => TaskListsRequest | undefined, okText: string) => Promise<boolean>;
}) {
  const text = KIND_TEXT[kind];
  const uid = useId();
  const [draft, setDraft] = useState('');
  const [draftRole, setDraftRole] = useState<StatusRole>('todo');
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | undefined>();
  const [moveTo, setMoveTo] = useState('');
  const [busy, setBusy] = useState(false);

  const check = (label: string, exceptId?: string): string => {
    const t = label.trim();
    if (!t) return `Give the ${text.noun} a name.`;
    if (t.length > LIMITS.label) return `Keep the name under ${LIMITS.label} characters.`;
    if (items.some((i) => i.id !== exceptId && sameWord(i.label, t))) return `You already have a ${text.noun} called "${t}".`;
    return '';
  };

  const withList = (next: Item[]): TaskListsRequest => ({ [kind]: next }) as TaskListsRequest;
  /** The list as it is right now, so an edit queued behind another starts from what that one saved. */
  const live = (): Item[] => {
    const st = useDashed.getState().settings;
    const list = kind === 'statuses' ? st?.taskStatuses : kind === 'priorities' ? st?.taskPriorities : st?.taskCategories;
    return [...(list ?? items)];
  };

  const add = async () => {
    const msg = check(draft);
    if (msg) return setError(msg);
    if (items.length >= text.cap) return setError(`You can have up to ${text.cap} ${text.plural}.`);
    setError('');
    const id = newId(draft, new Set(items.map((i) => i.id)));
    const entry: Item = kind === 'statuses' ? { id, label: draft.trim(), role: draftRole } : { id, label: draft.trim() };
    setBusy(true);
    const ok = await send(() => withList([...live(), entry]), `Added the ${text.noun} "${draft.trim()}".`);
    setBusy(false);
    if (ok) setDraft('');
  };

  const rename = async (item: Item, label: string) => {
    if (label.trim() === item.label) return setError('');
    const msg = check(label, item.id);
    if (msg) return setError(msg);
    setError('');
    await send(() => withList(live().map((i) => (i.id === item.id ? { ...i, label: label.trim() } : i))), `Renamed to "${label.trim()}".`);
  };

  const setRole = async (item: Item, role: StatusRole) => {
    await send(() => withList(live().map((i) => (i.id === item.id ? { ...i, role } : i))), `"${item.label}" now means ${ROLE_LABEL[role].toLowerCase()}.`);
  };

  const shift = async (index: number, by: -1 | 1) => {
    const moved = items[index];
    await send(() => {
      const next = live();
      const at = next.findIndex((i) => i.id === moved.id);
      if (at < 0 || at + by < 0 || at + by >= next.length) return undefined;
      next.splice(at, 1);
      next.splice(at + by, 0, moved);
      return withList(next);
    }, `Moved "${moved.label}" ${by === -1 ? 'up' : 'down'}.`);
  };

  const remaining = (item: Item) => items.filter((i) => i.id !== item.id);
  /** A status list must keep a status that means to do, one that means active and one that means done. */
  const lastOfRole = (item: Item) => {
    const role = roleOf(item);
    return kind === 'statuses' && !!role && (role === 'todo' || role === 'active' || role === 'done') && !remaining(item).some((i) => roleOf(i) === role);
  };

  const askRemove = (item: Item) => {
    setError('');
    setRemoving(item.id);
    const first = remaining(item)[0];
    setMoveTo(kind === 'statuses' ? (first?.id ?? '') : '');
  };

  const remove = async (item: Item) => {
    const n = usage.get(item.id) ?? 0;
    setBusy(true);
    const ok = await send(() => {
      const req: TaskListsRequest = withList(live().filter((i) => i.id !== item.id));
      if (n) {
        const target = kind === 'statuses' ? moveTo : moveTo || null;
        req.moveTo = { [kind]: { [item.id]: target } } as TaskListsRequest['moveTo'];
      }
      return req;
    }, `Removed "${item.label}".`);
    setBusy(false);
    if (ok) setRemoving(undefined);
  };

  const moveOptions = (item: Item) => [
    ...(kind === 'statuses' ? [] : [{ value: '', label: `No ${text.noun}` }]),
    ...remaining(item).map((i) => ({ value: i.id, label: i.label })),
  ];

  return (
    <div className="tl-group">
      <div className="tl-group__head">
        <h3>{text.title}</h3>
        <span className="tl-group__count num">
          {items.length} of {text.cap}
        </span>
      </div>
      <p className="tl-group__lead">{text.lead}</p>
      <ul className="tl-list">
        <AnimatePresence initial={false}>
          {items.map((item, index) => {
            const n = usage.get(item.id) ?? 0;
            const role = roleOf(item);
            const open = removing === item.id;
            return (
              <motion.li
                key={item.id}
                layout="position"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ type: 'spring', stiffness: 380, damping: 34 }}
                className={cx('tl-row', open && 'is-removing')}
              >
                <div className="tl-row__line">
                  {role ? <span className="tl-dot" style={{ background: ROLE_COLOR[role] }} aria-hidden /> : null}
                  <input
                    className="tl-row__name"
                    defaultValue={item.label}
                    key={item.label}
                    maxLength={LIMITS.label + 20}
                    disabled={locked}
                    aria-label={`Name of the ${text.noun} ${item.label}`}
                    onBlur={(e) => void rename(item, e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') {
                        e.currentTarget.value = item.label;
                        e.currentTarget.blur();
                      }
                    }}
                  />
                  {role ? (
                    <Select<StatusRole>
                      variant="inline"
                      wrapClassName="tl-row__role"
                      aria-label={`What ${item.label} means`}
                      value={role}
                      searchable={false}
                      menuMinWidth={260}
                      onChange={(v) => void setRole(item, v)}
                      options={STATUS_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r], hint: ROLE_HINT[r] }))}
                    />
                  ) : null}
                  <span className="tl-row__use num">{n ? `${n} ${n === 1 ? 'task' : 'tasks'}` : 'Not used'}</span>
                  {kind === 'statuses' && !locked ? (
                    <span className="tl-row__order">
                      <IconButton icon={ArrowUp} label={`Move ${item.label} up`} size="sm" disabled={index === 0} onClick={() => void shift(index, -1)} />
                      <IconButton icon={ArrowDown} label={`Move ${item.label} down`} size="sm" disabled={index === items.length - 1} onClick={() => void shift(index, 1)} />
                    </span>
                  ) : null}
                  {!locked ? (
                    <IconButton
                      icon={Trash2}
                      label={`Remove ${item.label}`}
                      size="sm"
                      disabled={lastOfRole(item) || (kind === 'statuses' && items.length <= 1)}
                      title={lastOfRole(item) ? `Keep at least one status that means ${role ? ROLE_LABEL[role].toLowerCase() : ''}.` : `Remove ${item.label}`}
                      onClick={() => (n ? askRemove(item) : void remove(item))}
                    />
                  ) : null}
                </div>
                <AnimatePresence initial={false}>
                  {open ? (
                    <motion.div
                      className="tl-move"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ type: 'spring', stiffness: 380, damping: 36 }}
                      role="alertdialog"
                      aria-label={`Remove ${item.label}`}
                    >
                      <p>
                        {n} {n === 1 ? 'task uses' : 'tasks use'} "{item.label}". Choose where to move {n === 1 ? 'it' : 'them'}, then remove it.
                      </p>
                      <div className="tl-move__row">
                        <label htmlFor={`${uid}-${item.id}`}>
                          {n === 1 ? 'Move that task to' : `Move those ${n} tasks to`}
                        </label>
                        <Select id={`${uid}-${item.id}`} value={moveTo} searchable={false} onChange={setMoveTo} options={moveOptions(item)} />
                        <Button variant="danger" icon={Trash2} loading={busy} disabled={kind === 'statuses' && !moveTo} autoFocus onClick={() => void remove(item)}>
                          Move and remove
                        </Button>
                        <Button variant="ghost" disabled={busy} onClick={() => setRemoving(undefined)}>
                          Cancel
                        </Button>
                      </div>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
      {!items.length ? <p className="tl-empty">Nothing here yet. Tasks can still be saved without a {text.noun}.</p> : null}
      {error ? (
        <p className="tl-error" role="alert">
          {error}
        </p>
      ) : null}
      {!locked ? (
        <form
          className="tl-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input
            className="input"
            value={draft}
            placeholder={`Add a ${text.noun}`}
            aria-label={`New ${text.noun} name`}
            disabled={items.length >= text.cap}
            maxLength={LIMITS.label + 20}
            onChange={(e) => {
              setDraft(e.target.value);
              setError('');
            }}
          />
          {kind === 'statuses' ? (
            <Select<StatusRole>
              wrapClassName="tl-row__role"
              aria-label="What the new status means"
              value={draftRole}
              searchable={false}
              menuMinWidth={260}
              onChange={setDraftRole}
              options={STATUS_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r], hint: ROLE_HINT[r] }))}
            />
          ) : null}
          <Button type="submit" variant="quiet" icon={Plus} loading={busy && !removing} disabled={!draft.trim() || items.length >= text.cap}>
            Add
          </Button>
        </form>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Notion

type Draft = { inspect: NotionInspectResponse; props: NotionProps; roles: Record<string, StatusRole> };

/** The Notion connection: one quiet row without a token, a source picker and field mapping with one. */
export function NotionPanel() {
  const status = useDashed((s) => s.status?.notion);
  const settings = useDashed((s) => s.settings);
  const linked = settings?.notion;
  const [sources, setSources] = useState<NotionSource[] | undefined>();
  const [loading, setLoading] = useState<'sources' | 'inspect' | 'connect' | 'update' | 'disconnect' | 'check' | undefined>();
  const [chosen, setChosen] = useState('');
  const [draft, setDraft] = useState<Draft | undefined>();
  const [error, setError] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);
  const hasToken = status?.state !== undefined && status.state !== 'no_token';

  const fail = (err: unknown) => setError(errorText(err));

  const loadSources = async () => {
    setLoading('sources');
    setError('');
    try {
      const res = await api.get<{ items: NotionSource[] }>(path(ROUTES.notionSources));
      setSources(res?.items ?? []);
    } catch (err) {
      fail(err);
    } finally {
      setLoading(undefined);
    }
  };

  const inspect = async (dataSourceId: string) => {
    setLoading('inspect');
    setError('');
    try {
      const res = await api.post<NotionInspectResponse>(path(ROUTES.notionInspect), { dataSourceId });
      const statusProp = res.props.status ? res.properties.find((p) => p.name === res.props.status) : undefined;
      const names = statusProp?.options?.map((o) => o.name) ?? [];
      const guessed = guessRoles(names);
      const roles: Record<string, StatusRole> = {};
      statusProp?.options?.forEach((o, i) => {
        roles[o.id] = res.roles?.[o.id] ?? guessed[i] ?? 'todo';
      });
      setDraft({ inspect: res, props: res.props, roles });
    } catch (err) {
      fail(err);
    } finally {
      setLoading(undefined);
    }
  };

  const connect = async () => {
    if (!draft) return;
    setLoading('connect');
    setError('');
    try {
      const body: NotionConnectRequest = { dataSourceId: draft.inspect.dataSourceId, props: draft.props, roles: draft.roles };
      const next = await api.post<Settings>(path(ROUTES.notionConnect), body);
      const st = useDashed.getState();
      if (next?.taskStatuses) st.apply({ t: 'settings', settings: next });
      setDraft(undefined);
      setChosen('');
      st.toast('success', `Connected to ${draft.inspect.title}. Your lists now come from there.`);
      try {
        const r = await api.post<{ items?: Task[] }>(path(ROUTES.tasksRefresh));
        if (Array.isArray(r?.items)) st.apply({ t: 'tasks', tasks: r.items });
      } catch {
        /* the live feed catches up */
      }
    } catch (err) {
      fail(err);
    } finally {
      setLoading(undefined);
    }
  };

  const check = async () => {
    setLoading('check');
    const st = useDashed.getState();
    try {
      const res = await api.post<{ items?: Task[] }>(path(ROUTES.tasksRefresh));
      if (Array.isArray(res?.items)) st.apply({ t: 'tasks', tasks: res.items });
      st.toast('success', 'Checked Notion again.');
    } catch (err) {
      st.toast('error', `Notion did not answer. ${errorText(err)}`);
    } finally {
      setLoading(undefined);
    }
  };

  const disconnect = async () => {
    setLoading('disconnect');
    try {
      const next = await api.del<Settings>(path(ROUTES.notionDisconnect));
      const st = useDashed.getState();
      if (next?.taskStatuses) st.apply({ t: 'settings', settings: next });
      setConfirmOff(false);
      st.toast('success', 'Notion is disconnected. Your tasks and lists stay here.');
    } catch (err) {
      fail(err);
    } finally {
      setLoading(undefined);
    }
  };

  // No token: one quiet row. Notion is optional and the page never nags.
  if (!hasToken) {
    return (
      <section className="vw-panel" aria-label="Notion">
        <PanelHead title="Notion" icon={Link2} />
        <div className="tl-quiet">
          <div className="tl-quiet__text">
            <strong>Connect Notion</strong>
            <p>
              Optional. Dashed works fully on its own. To read and write the tasks in a Notion database as well, {status?.detail?.trim() || 'set NOTION_TOKEN to your Notion integration token in the environment Dashed starts from, then restart Dashed.'}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const word =
    status?.state === 'ok'
      ? { text: 'Connected', cls: 'vw-state--mint' }
      : status?.state === 'not_shared'
        ? { text: 'Not shared with Dashed', cls: 'vw-state--amber' }
        : status?.state === 'error'
          ? { text: 'Not answering', cls: 'vw-state--coral' }
          : status?.state === 'not_configured'
            ? { text: 'No source chosen', cls: 'vw-state--amber' }
            : { text: 'Checking', cls: '' };

  const editing = !!draft;
  const showPicker = !linked || editing || sources !== undefined;

  return (
    <section className="vw-panel" aria-label="Notion">
      <PanelHead title="Notion" icon={Link2} />
      <div className="tl-notion">
        <div className="tl-notion__line">
          <span className={cx('tl-notion__name', !linked && 'tl-notion__name--empty')}>{linked ? linked.title : 'No source chosen yet'}</span>
          <span className={cx('vw-state', word.cls)}>{word.text}</span>
        </div>
        <p className="vw-conn__detail">
          {linked
            ? status?.state === 'ok'
              ? `Tasks are read from ${linked.title} and your changes are written back to it.${status.integrationName ? ` Connected as ${status.integrationName}.` : ''}${status.detail ? ` ${status.detail}` : ''}`
              : status?.detail || ''
            : 'Choose the Notion source that holds your tasks. Dashed matches its columns to the task fields for you, and you can change any match.'}
        </p>
        {status?.checkedAt && linked ? (
          <p className="vw-conn__when">
            Checked <TimeAgo iso={status.checkedAt} />
          </p>
        ) : null}

        {linked && !editing ? (
          <div className="tl-actions">
            <Button variant="quiet" icon={RefreshCw} loading={loading === 'check'} onClick={() => void check()}>
              Check again
            </Button>
            <Button variant="quiet" icon={RefreshCw} loading={loading === 'update'} onClick={() => { setLoading('update'); void inspect(linked.dataSourceId).finally(() => undefined); }}>
              Update from Notion
            </Button>
            <Button variant="ghost" onClick={() => void loadSources()} loading={loading === 'sources'}>
              Use another source
            </Button>
            {confirmOff ? (
              <span className="tl-confirm" role="alertdialog" aria-label="Disconnect Notion">
                Stop reading Notion? Your tasks and lists stay here.
                <Button variant="danger" icon={Unplug} loading={loading === 'disconnect'} onClick={() => void disconnect()}>
                  Disconnect
                </Button>
                <Button variant="ghost" onClick={() => setConfirmOff(false)}>
                  Keep it
                </Button>
              </span>
            ) : (
              <Button variant="ghost" icon={Unplug} onClick={() => setConfirmOff(true)}>
                Disconnect
              </Button>
            )}
          </div>
        ) : null}

        {!linked && sources === undefined && !editing ? (
          <div className="tl-actions">
            <Button variant="primary" icon={Link2} loading={loading === 'sources'} onClick={() => void loadSources()}>
              Find my Notion sources
            </Button>
          </div>
        ) : null}

        <AnimatePresence initial={false}>
          {showPicker && sources !== undefined && !editing ? (
            <motion.div key="pick" className="tl-pick" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 34 }}>
              {sources.length ? (
                <>
                  <label className="field__label" htmlFor="tl-source">
                    Notion source
                  </label>
                  <Select
                    id="tl-source"
                    value={chosen}
                    placeholder="Choose a source"
                    onChange={setChosen}
                    options={sources.map((s) => ({ value: s.id, label: s.title }))}
                    menuMinWidth={320}
                  />
                  <p className="field__hint">Only sources shared with your Dashed integration show up here.</p>
                  <div className="tl-actions">
                    <Button variant="primary" loading={loading === 'inspect'} disabled={!chosen} onClick={() => void inspect(chosen)}>
                      Review the match
                    </Button>
                    <Button variant="ghost" onClick={() => { setSources(undefined); setChosen(''); }}>
                      Cancel
                    </Button>
                  </div>
                </>
              ) : (
                <p className="vw-muted">
                  Dashed cannot see any Notion source yet. In Notion, open the source, choose the ••• menu, then Connections, and add your Dashed integration. Then find your sources again.
                  <Button variant="quiet" icon={RefreshCw} loading={loading === 'sources'} onClick={() => void loadSources()}>
                    Find again
                  </Button>
                </p>
              )}
            </motion.div>
          ) : null}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {draft ? (
            <motion.div key="map" className="tl-map" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 34 }}>
              <MappingEditor draft={draft} onChange={setDraft} />
              <div className="tl-actions">
                <Button variant="primary" loading={loading === 'connect'} disabled={!draft.props.title} onClick={() => void connect()}>
                  {linked && linked.dataSourceId === draft.inspect.dataSourceId ? 'Save and update' : 'Connect'}
                </Button>
                <Button variant="ghost" disabled={loading === 'connect'} onClick={() => { setDraft(undefined); setLoading(undefined); }}>
                  Cancel
                </Button>
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>

        {loading === 'inspect' || loading === 'update' ? <Spinner /> : null}
        {error ? (
          <p className="tl-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function MappingEditor({ draft, onChange }: { draft: Draft; onChange: (d: Draft) => void }) {
  const { inspect, props, roles } = draft;
  const uid = useId();
  const statusProp = props.status ? inspect.properties.find((p) => p.name === props.status) : undefined;

  const setField = (field: NotionField, name: string) => {
    const next: NotionProps = { ...props };
    if (name) next[field] = name;
    else delete next[field];
    // Changing the status column starts its roles from a fresh guess.
    let nextRoles = roles;
    if (field === 'status') {
      const p = name ? inspect.properties.find((x) => x.name === name) : undefined;
      const names = p?.options?.map((o) => o.name) ?? [];
      const guessed = guessRoles(names);
      nextRoles = {};
      p?.options?.forEach((o, i) => {
        nextRoles[o.id] = guessed[i] ?? 'todo';
      });
    }
    onChange({ ...draft, props: next, roles: nextRoles });
  };

  return (
    <div className="tl-mapping">
      <h3>Match {inspect.title} to your task fields</h3>
      <p className="tl-group__lead">Each field below reads from, and writes to, the column you pick. A field with no column stays on this computer.</p>
      <div className="tl-mapping__grid">
        {NOTION_FIELDS.map((field) => {
          const usedElsewhere = new Set(Object.entries(props).filter(([f]) => f !== field).map(([, v]) => v));
          const choices = inspect.properties.filter((p) => NOTION_FIELD_TYPES[field].includes(p.type) && !usedElsewhere.has(p.name));
          return (
            <div className="field" key={field}>
              <label className="field__label" htmlFor={`${uid}-${field}`}>
                {NOTION_FIELD_LABEL[field]}
                {field === 'title' ? ' (required)' : ''}
              </label>
              <Select
                id={`${uid}-${field}`}
                value={props[field] ?? ''}
                searchable={choices.length > 8}
                onChange={(v) => setField(field, v)}
                options={[...(field === 'title' ? [] : [{ value: '', label: 'Not used' }]), ...choices.map((p) => ({ value: p.name, label: p.name, hint: p.type.replace('_', ' ') }))]}
              />
              {field === 'assignees' && inspect.properties.find((p) => p.name === props.assignees)?.type === 'people' ? (
                <span className="field__hint">Names come from Notion. Edits stay in Dashed.</span>
              ) : null}
            </div>
          );
        })}
      </div>
      {statusProp?.options?.length ? (
        <div className="tl-roles">
          <h3>What each status means</h3>
          <p className="tl-group__lead">Dashed guessed from the names. Change any that are wrong.</p>
          {statusProp.options.map((o) => (
            <div className="tl-roles__row" key={o.id}>
              <span>{o.name}</span>
              <Select<StatusRole>
                aria-label={`What ${o.name} means`}
                value={roles[o.id] ?? 'todo'}
                searchable={false}
                menuMinWidth={260}
                onChange={(v) => onChange({ ...draft, roles: { ...roles, [o.id]: v } })}
                options={STATUS_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r], hint: ROLE_HINT[r] }))}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
