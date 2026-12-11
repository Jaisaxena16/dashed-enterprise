// Claude Code sessions: the sessions on this computer (desktop app, VS Code, terminal and Dashed) with the ones
// waiting for you first, recent VS Code folders, and the hook that connects sessions to Dashed.
import { useDeferredValue, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AppWindow,
  Copy,
  FolderOpen,
  GitBranch,
  LayoutDashboard,
  MessageSquare,
  Monitor,
  Play,
  Plug,
  RefreshCw,
  Search,
  SquareCode,
  SquareTerminal,
  Unplug,
  type LucideIcon,
} from 'lucide-react';
import { ROUTES, type FoldersResponse } from '../../../shared/api.ts';
import type { AgentDef, IntegrationStatus, Run, SessionApp, SessionInfo } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { RISE, STAGGER, copyText, errorText, fmtInt, openFolder, rememberRun } from '../hooks.ts';
import { resumeCommandText, terminalName } from '../platform.ts';
import { useDashed } from '../store.ts';
import { Button, IconButton, NumberTicker, SPRING, Segmented, Spinner, TimeAgo, cx, shortPath } from '../ui/kit.tsx';
import { useApiGet } from './SkillPicker.tsx';
import { Badge, LeadStat, PageHero, PanelHead } from './vwKit.tsx';
import { Select } from '../ui/Select.tsx';
import { AgentMark } from '../ui/kit.tsx';
import './views.css';

const APP_LABEL: Record<SessionApp, string> = { desktop: 'Desktop', vscode: 'VS Code', terminal: 'Terminal', dashed: 'Dashed', other: 'Other' };
const APP_ICON: Record<SessionApp, LucideIcon> = {
  desktop: Monitor,
  vscode: SquareCode,
  terminal: SquareTerminal,
  dashed: LayoutDashboard,
  other: AppWindow,
};
const APP_ORDER: SessionApp[] = ['desktop', 'vscode', 'terminal', 'dashed', 'other'];

type AppFilter = 'all' | SessionApp;

// Filters survive switching views for the rest of this visit.
const memory: { app: AppFilter; q: string } = { app: 'all', q: '' };

/** A resume command that pastes safely into your terminal: the path is single-quoted, so nothing in it expands. */
const resumeCommand = (s: SessionInfo): string => resumeCommandText(s.folder, s.id);

const stateRank = (s: SessionInfo) => (s.state === 'waiting' ? 0 : s.state === 'active' ? 1 : 2);

/** Sessions with the same title in the same app fold into one row ("x6"); the most recent leads. */
interface SessionGroup {
  key: string;
  lead: SessionInfo;
  rest: SessionInfo[];
}
const titleKey = (s: SessionInfo) => `${s.app}|${(s.title || 'Untitled session').trim().replace(/\s+/g, ' ').toLowerCase()}`;

export default function SessionsView() {
  const sessions = useDashed((s) => s.sessions);
  const agents = useDashed((s) => s.agents);
  const hook = useDashed((s) => s.status?.sessionsHook);
  const outsideToday = useDashed((s) => s.stats?.sessionsOutsideToday ?? 0);
  const [app, setAppState] = useState<AppFilter>(memory.app);
  const [query, setQueryState] = useState(memory.q);
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useDeferredValue(query.trim().toLowerCase());

  const setApp = (v: AppFilter) => {
    memory.app = v;
    setAppState(v);
  };
  const setQuery = (v: string) => {
    memory.q = v;
    setQueryState(v);
  };

  const counts = useMemo(() => {
    const m = new Map<SessionApp, number>();
    for (const s of sessions) m.set(s.app, (m.get(s.app) ?? 0) + 1);
    return m;
  }, [sessions]);
  const activeApp: AppFilter = app !== 'all' && !counts.get(app) ? 'all' : app;

  const list = useMemo(
    () =>
      sessions
        .filter((s) => (activeApp === 'all' || s.app === activeApp) && (!q || `${s.title} ${s.folder ?? ''} ${s.branch ?? ''}`.toLowerCase().includes(q)))
        .sort((a, b) => stateRank(a) - stateRank(b) || b.lastActivity.localeCompare(a.lastActivity)),
    [sessions, activeApp, q],
  );

  const groups = useMemo<SessionGroup[]>(() => {
    const byKey = new Map<string, SessionInfo[]>();
    for (const s of list) {
      const k = titleKey(s);
      const g = byKey.get(k);
      if (g) g.push(s);
      else byKey.set(k, [s]);
    }
    const out: SessionGroup[] = [];
    const seen = new Set<string>();
    for (const s of list) {
      const k = titleKey(s);
      if (seen.has(k)) continue;
      seen.add(k);
      const members = byKey.get(k) ?? [s];
      out.push({ key: k, lead: members[0] as SessionInfo, rest: members.slice(1) });
    }
    return out;
  }, [list]);

  const waiting = sessions.filter((s) => s.state === 'waiting').length;
  const active = sessions.filter((s) => s.state === 'active').length;

  const appOptions: { value: AppFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    ...APP_ORDER.filter((a) => counts.get(a)).map((a) => ({ value: a as AppFilter, label: APP_LABEL[a] })),
  ];

  return (
    <div className="vw vw-sessions">
      <header className="vw-head">
        <div className="vw-head__text">
          <h1>Claude Code sessions</h1>
          <p className="vw-sub">
            Sessions on this computer from the desktop app, VS Code and the terminal, newest first.
            {waiting ? ` ${waiting} ${waiting === 1 ? 'is' : 'are'} waiting for you.` : ' None are waiting for you.'}
          </p>
        </div>
        <div className="vw-tools">
          <label className="vw-search">
            <Search aria-hidden />
            <input className="input" type="search" placeholder="Search sessions" aria-label="Search sessions" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          {appOptions.length > 2 ? <Segmented label="Which app" value={activeApp} options={appOptions} onChange={setApp} /> : null}
        </div>
      </header>

      <section className="vw-lead" aria-label="Sessions at a glance">
        <PageHero
          label="Open sessions"
          value={sessions.length}
          format={fmtInt}
          note={sessions.length ? `${active} working, ${waiting} waiting for you, ${sessions.length - active - waiting} idle` : 'None open on this computer right now'}
        />
        <LeadStat label="Waiting for you" value={waiting} tone={waiting ? 'amber' : undefined} note={waiting ? 'Each waits on an answer or an approval' : 'Nothing to answer'} />
        <LeadStat label="Working now" value={active} note="Reading or writing as you look" card="black" />
        <LeadStat label="Started outside Dashed today" value={outsideToday} format={fmtInt} note="Desktop app, VS Code and the terminal" />
      </section>

      <motion.div className="vw-split vw-split--sessions" variants={STAGGER} initial="hidden" animate="show">
        <motion.div variants={RISE}>
          <section className="vw-panel" aria-label="Claude Code sessions">
            <PanelHead title="Sessions" count={list.length} />
            {!sessions.length ? (
              <div className="empty">
                <span className="empty__icon">
                  <SquareTerminal width={20} height={20} aria-hidden />
                </span>
                <div className="empty__title">No Claude Code sessions found</div>
                <div style={{ maxWidth: 380, fontSize: 'var(--fs-15)' }}>
                  Sessions from the desktop app, VS Code and the terminal appear here as soon as Dashed reads them.
                </div>
              </div>
            ) : !list.length ? (
              <div className="empty">
                <span className="empty__icon">
                  <Search width={20} height={20} aria-hidden />
                </span>
                <div className="empty__title">No sessions match</div>
                <div style={{ maxWidth: 380, fontSize: 'var(--fs-15)' }}>Try a different word, or show sessions from every app.</div>
              </div>
            ) : (
              <ul className="vw-list">
                {groups.map((g) => (
                  <SessionRow key={g.lead.id} g={g} agents={agents} open={openId === g.lead.id} onToggle={() => setOpenId((cur) => (cur === g.lead.id ? null : g.lead.id))} />
                ))}
              </ul>
            )}
          </section>
        </motion.div>

        <motion.div className="vw-stack" variants={RISE}>
          <HookCard hook={hook} />
          <VsFolders />
        </motion.div>
      </motion.div>

    </div>
  );
}

function SessionRow({ g, agents, open, onToggle }: { g: SessionGroup; agents: AgentDef[]; open: boolean; onToggle: () => void }) {
  const s = g.lead;
  const Icon = APP_ICON[s.app] ?? AppWindow;
  const [showRest, setShowRest] = useState(false);
  const count = g.rest.length + 1;
  const lively = s.state === 'active' || s.state === 'waiting';
  return (
    <li className={cx('vw-sess', s.state === 'waiting' && 'vw-sess--waiting')}>
      <div className="vw-sess__row">
        <span className={cx('vw-sess__icon', `vw-sess__icon--${s.app}`)} aria-hidden>
          <Icon />
        </span>
        <div className="vw-sess__main">
          <span className="vw-sess__titleline">
            <span className="vw-sess__title" title={s.title}>
              {s.title || 'Untitled session'}
            </span>
            {count > 1 ? (
              <button
                type="button"
                className="vw-group-toggle"
                aria-expanded={showRest}
                aria-label={`${count} sessions with this title. ${showRest ? 'Hide' : 'Show'} the others`}
                onClick={() => setShowRest((v) => !v)}
              >
                x{count}
              </button>
            ) : null}
          </span>
          <span className="vw-sess__meta">
            <span>{APP_LABEL[s.app] ?? s.app}</span>
            {s.folder ? (
              <span className="mono" title={s.folder}>
                {shortPath(s.folder)}
              </span>
            ) : null}
            {s.branch ? (
              <span className="vw-sess__branch">
                <GitBranch aria-hidden />
                {s.branch}
              </span>
            ) : null}
            <TimeAgo iso={s.lastActivity} />
          </span>
        </div>
        <div className="vw-sess__state">
          {s.state === 'active' ? (
            <Badge tone="success" filled dot>
              Active
            </Badge>
          ) : s.state === 'waiting' ? (
            <Badge tone="warning" dot>
              Waiting for you
            </Badge>
          ) : (
            <span className="vw-sess__idle">Idle</span>
          )}
        </div>
        <div className="vw-sess__actions">
          <div className={cx('vw-sess__hover', lively && 'is-on')}>
            <Button variant={s.state === 'waiting' ? 'accent' : 'quiet'} size="sm" icon={Play} aria-expanded={open} onClick={onToggle}>
              Continue here
            </Button>
          </div>
          <div className="vw-sess__hover">
            <Button
              variant="ghost"
              size="sm"
              icon={Copy}
              onClick={() => void copyText(resumeCommand(s), `Copied. Paste it into ${terminalName()} to resume this session there.`)}
            >
              Copy command
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={FolderOpen}
              disabled={!s.folder}
              title={s.folder ? `Open ${shortPath(s.folder)} in VS Code` : 'This session has no folder'}
              onClick={() => {
                if (s.folder) void openFolder(s.folder);
              }}
            >
              Open folder
            </Button>
          </div>
        </div>
      </div>
      {s.state === 'waiting' && s.waitingMessage ? (
        <p className="vw-sess__wait">
          <MessageSquare aria-hidden />
          <span>{s.waitingMessage}</span>
        </p>
      ) : null}
      {showRest ? (
        <ul className="vw-sess__members" aria-label="Other sessions with this title">
          {g.rest.map((m) => (
            <li key={m.id}>
              <span>{m.folder ? shortPath(m.folder) : 'No folder'}</span>
              <span>{m.state === 'active' ? 'Active' : m.state === 'waiting' ? 'Waiting for you' : 'Idle'}</span>
              <TimeAgo iso={m.lastActivity} />
              <IconButton icon={Copy} label="Copy the resume command" size="sm" onClick={() => void copyText(resumeCommand(m), `Copied. Paste it into ${terminalName()} to resume this session there.`)} />
            </li>
          ))}
        </ul>
      ) : null}
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
            transition={SPRING}
          >
            <ContinueForm s={s} agents={agents} onDone={onToggle} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}

function ContinueForm({ s, agents, onDone }: { s: SessionInfo; agents: AgentDef[]; onDone: () => void }) {
  const uid = useId();
  const sorted = useMemo(() => [...agents].sort((a, b) => a.name.localeCompare(b.name)), [agents]);
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState(
    () => agents.find((a) => a.id === 'builder')?.id ?? agents.find((a) => a.level === 'change')?.id ?? agents[0]?.id ?? '',
  );
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // set at once, so a double submit before the next render sends one run
  const [error, setError] = useState<string>();
  const agent = agents.find((a) => a.id === agentId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    if (!prompt.trim()) {
      setError('Say what Claude should do next in this session.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    const st = useDashed.getState();
    try {
      const run = await api.post<Run>(path(ROUTES.sessionContinue, { id: s.id }), { prompt: prompt.trim(), ...(agentId ? { agentId } : {}) });
      rememberRun(run);
      st.toast('success', `${agent?.name ?? 'The agent'} is continuing ${s.title || 'the session'}. The original session stays as it was.`);
      onDone();
      if (run?.id) st.selectRun(run.id);
    } catch (err) {
      st.toast('error', `The session did not continue. ${errorText(err)}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <form className="vw-continue" onSubmit={submit}>
      <div className={cx('field', error && 'vw-field--error')}>
        <label className="field__label" htmlFor={`${uid}-prompt`}>
          What should happen next?
        </label>
        <textarea
          id={`${uid}-prompt`}
          className="textarea"
          rows={3}
          autoFocus
          value={prompt}
          aria-invalid={!!error}
          aria-describedby={`${uid}-hint`}
          placeholder={
            s.waitingMessage ? 'Answer the question above, or say what to do next.' : 'For example: finish the tests you started and summarise what changed.'
          }
          onChange={(e) => {
            setPrompt(e.target.value);
            setError(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        {error ? (
          <span className="vw-field__error" id={`${uid}-hint`} role="alert">
            {error}
          </span>
        ) : (
          <span className="field__hint" id={`${uid}-hint`}>
            Dashed starts a copy of the session with everything it knew, so the original stays as it was.
          </span>
        )}
      </div>
      <div className="vw-continue__row">
        <div className="vw-continue__agent">
          <span className="field__label" id={`${uid}-agent`}>
            Agent
          </span>
          <Select
            wrapClassName="sel--auto"
            aria-labelledby={`${uid}-agent`}
            value={agentId}
            onChange={setAgentId}
            searchPlaceholder="Search agents"
            menuMinWidth={260}
            options={sorted.map((a) => ({ value: a.id, label: a.name, hint: a.role, keywords: a.role, icon: <AgentMark agent={a} size={24} lamp={false} /> }))}
          />
        </div>
        <span className="vw-spacer" />
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="accent" icon={Play} loading={busy}>
          Continue
        </Button>
      </div>
    </form>
  );
}


function HookCard({ hook }: { hook?: IntegrationStatus['sessionsHook'] }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const installed = !!hook?.installed;

  const apply = async (install: boolean) => {
    setBusy(true);
    const st = useDashed.getState();
    try {
      const res = await api.post<IntegrationStatus['sessionsHook']>(path(ROUTES.sessionsHook), { install });
      const cur = useDashed.getState().status;
      if (cur && res && typeof res.installed === 'boolean') st.apply({ t: 'status', status: { ...cur, sessionsHook: res } });
      st.toast(
        'success',
        install ? 'Connected. Claude Code sessions that wait for you now appear in Needs you.' : 'Removed. Sessions no longer report to Dashed.',
      );
      setConfirming(false);
    } catch (err) {
      st.toast('error', `${install ? 'The hook was not installed' : 'The hook was not removed'}. ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="vw-panel vw-hook" aria-label="Connect your Claude Code sessions">
      <PanelHead title="Connect your Claude Code sessions" icon={installed ? Plug : Unplug} />
      <p className="vw-hook__text">
        When a session in the desktop app, VS Code or a terminal is waiting for you, it shows up in Needs you on Home. Dashed adds one small hook to your Claude
        Code settings and keeps a backup first. Remove takes it out again.
      </p>
      <div className="vw-hook__state">
        <span className={cx('vw-state-dot', installed ? 'is-on' : 'is-off')} aria-hidden />
        <span className="vw-strong">{installed ? 'Connected' : 'Not connected'}</span>
        {installed ? (
          hook?.lastEventAt ? (
            <span className="vw-muted">
              Last heard from a session <TimeAgo iso={hook.lastEventAt} />
            </span>
          ) : (
            <span className="vw-muted">No session has reported in yet</span>
          )
        ) : null}
      </div>
      {confirming ? (
        <div className="vw-confirm" role="alertdialog" aria-label="Install the session hook">
          <span className="vw-confirm__text">This changes your Claude Code settings file. Dashed saves a backup first.</span>
          <Button variant="ghost" autoFocus onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button variant="accent" loading={busy} onClick={() => apply(true)}>
            Install the hook
          </Button>
        </div>
      ) : (
        <div className="vw-hook__actions">
          {installed ? (
            <Button variant="danger" icon={Unplug} loading={busy} onClick={() => apply(false)}>
              Remove
            </Button>
          ) : (
            <Button variant="accent" icon={Plug} onClick={() => setConfirming(true)}>
              Install
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function VsFolders() {
  const res = useApiGet<FoldersResponse>(path(ROUTES.vscodeFolders));
  const [all, setAll] = useState(false);
  const items = res.data?.items ?? [];
  const shown = all ? items : items.slice(0, 8);
  return (
    <section className="vw-panel" aria-label="VS Code recent folders">
      <PanelHead
        title="VS Code recent folders"
        count={items.length || undefined}
        action={<IconButton icon={RefreshCw} label="Read the recent folders again" onClick={res.reload} disabled={res.loading} />}
      />
      {res.loading && !res.data ? (
        <div className="vw-skills__state">
          <Spinner />
          <span>Reading the recent folders from VS Code.</span>
        </div>
      ) : res.error && !res.data ? (
        <div className="vw-skills__state">
          <span>The recent folders did not load. {res.error}</span>
          <Button size="sm" onClick={res.reload}>
            Try again
          </Button>
        </div>
      ) : !items.length ? (
        <div className="empty">
          <span className="empty__icon">
            <FolderOpen width={20} height={20} aria-hidden />
          </span>
          <div className="empty__title">No recent folders</div>
          <div style={{ maxWidth: 340, fontSize: 'var(--fs-15)' }}>Folders you open in VS Code appear here.</div>
        </div>
      ) : (
        <>
          <ul className="vw-list">
            {shown.map((f) => (
              <li key={f.path} className="vw-folder">
                <div className="vw-folder__main">
                  <span className="vw-strong">{f.name}</span>
                  <span className="vw-folder__path mono" title={f.path}>
                    {shortPath(f.path)}
                  </span>
                </div>
                <span className="vw-folder__when vw-muted">
                  <TimeAgo iso={f.lastOpened} />
                </span>
                <Button variant="quiet" size="sm" icon={FolderOpen} aria-label={`Open ${f.name} in VS Code`} onClick={() => void openFolder(f.path)}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
          {items.length > 8 ? (
            <Button variant="ghost" onClick={() => setAll((v) => !v)}>
              {all ? 'Show fewer' : `Show all ${items.length}`}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
