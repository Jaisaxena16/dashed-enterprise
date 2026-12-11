// Agent drawer: who the agent is, what it is doing now, what it did recently, what it may do, and
// which skills it actually used. Run opens the composer; Edit opens the editor; Grants lists standing
// permissions with Revoke.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ExternalLink, KeyRound, Pencil, PauseCircle, Plus, Square } from 'lucide-react';
import { ROUTES, type GrantsResponse } from '../../../shared/api.ts';
import { AGENT_LOAD_STATUSES, MODEL_LABELS, isOpenRun, type AgentDef, type Grant, type Run } from '../../../shared/types.ts';
import { AgentAvatar, Button, Drawer, Pill, SPRING, StatePill, Thinking, cx, fmtCost, fmtDuration, shortPath, timeAgo } from '../ui/kit.tsx';
import { api, path } from '../api.ts';
import { useDashed } from '../store.ts';
import {
  RUN_STATUS_LABEL,
  RUN_STATUS_TONE,
  elapsedMs,
  errorText,
  fmtClock,
  isBusy,
  isKeepSession,
  pauseRun,
  runStatusLabel,
  runStatusTone,
  stopRun,
  useAgentSessions,
  useFigures,
  useLastDefined,
  useNow,
} from '../hooks.ts';
import './sessions.css';

const SKILL_MODE: Record<AgentDef['skillMode'], string> = {
  auto: 'The Skill Router adds the skills that fit each run.',
  all: 'Every skill is offered on every run.',
  only: 'Only these skills are offered.',
};

function grantText(g: Grant): string {
  const where = shortPath(g.folder) || g.folder;
  if (g.tool === 'Bash') return g.commandPrefix ? `Run exactly "${g.commandPrefix}" in ${where}` : `Run commands in ${where}`;
  return `${g.tool === 'Edit' ? 'Edit' : 'Write'} files in ${where}`;
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="dsection">
      <h4 className="dsection__title">
        {title}
        {aside}
      </h4>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- grants

function Grants({ agentId }: { agentId: string }) {
  const [items, setItems] = useState<Grant[] | null>(null);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState<string>();
  useEffect(() => {
    let stale = false;
    api.get<GrantsResponse>(path(ROUTES.agentGrants, { id: agentId })).then(
      (res) => !stale && setItems(res?.items ?? []),
      (err: unknown) => !stale && setError(errorText(err)),
    );
    return () => {
      stale = true;
    };
  }, [agentId]);

  const revoke = async (g: Grant) => {
    setRevoking(g.id);
    try {
      await api.del(path(ROUTES.grantRevoke, { id: g.id }));
      setItems((list) => (list ?? []).filter((x) => x.id !== g.id));
      useDashed.getState().toast('success', 'That standing permission was removed. The agent will ask again next time.');
    } catch (err) {
      useDashed.getState().toast('error', `The permission was not removed. ${errorText(err)}`);
    } finally {
      setRevoking(undefined);
    }
  };

  if (error) return <p className="dsection__empty is-error">{error}</p>;
  if (items === null)
    return (
      <p className="dsection__empty">
        <Thinking>Loading permissions</Thinking>
      </p>
    );
  if (!items.length) return <p className="dsection__empty">No standing permissions. Every risky action asks you first.</p>;
  return (
    <ul className="grants">
      <AnimatePresence initial={false}>
        {items.map((g) => (
          <motion.li key={g.id} className="grant-row" layout="position" exit={{ opacity: 0, x: 20, transition: { duration: 0.14 } }} transition={SPRING}>
            <div className="grant-row__text">
              <div className="grant-row__what">{grantText(g)}</div>
              <div className="meta-note">Allowed {timeAgo(g.createdAt)}</div>
            </div>
            <Button variant="danger" loading={revoking === g.id} disabled={!!revoking && revoking !== g.id} onClick={() => void revoke(g)}>
              Revoke
            </Button>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}

// ---------------------------------------------------------------- sessions and recent

/** One open session: its state, what it is doing, how long it has run, and the controls that fit its state. */
function SessionRow({ run, onOpen }: { run: Run; onOpen: (id: string) => void }) {
  const busy = isBusy(run);
  const now = useNow(1000, busy || run.status === 'parked');
  const keep = isKeepSession(run);
  const canPause = keep && (run.status === 'working' || run.status === 'starting');
  const [confirming, setConfirming] = useState(false);
  const [acting, setActing] = useState<'pause' | 'end' | null>(null);
  useEffect(() => setActing(null), [run.status]);
  const step =
    run.status === 'idle' && run.waitingForOwner
      ? run.waitingForOwner
      : run.status === 'idle'
        ? run.goalDoneAt
          ? 'Reported done by the agent. Waiting for you.'
          : 'Open and waiting for your next message.'
        : run.status === 'parked'
          ? 'Parked. It picks up again by itself.'
          : run.status === 'queued'
            ? 'Queued until a slot is free.'
            : (run.waitingForOwner ?? run.currentStep ?? 'Starting');
  const end = async () => {
    setActing('end');
    if (await stopRun(run)) setConfirming(false);
    else setActing(null);
  };
  return (
    <li className="ss-row">
      <div className="ss-row__top">
        <Pill tone={runStatusTone(run)} dot>
          {runStatusLabel(run, now)}
        </Pill>
        {keep ? <Pill tone="accent">Keep working</Pill> : null}
        <span className="ss-row__title" title={run.title}>
          {run.title}
        </span>
      </div>
      <p className="ss-row__step">{run.status === 'working' || run.status === 'starting' ? <Thinking>{step}</Thinking> : step}</p>
      {confirming ? (
        <div className="ss-confirm" role="group" aria-label={`End ${run.title}`}>
          <p className="ss-confirm__text">End this session? The conversation stays in Runs.</p>
          <Button variant="ghost" autoFocus onClick={() => setConfirming(false)}>
            Keep it open
          </Button>
          <Button variant="danger" icon={Square} loading={acting === 'end'} onClick={() => void end()}>
            End session
          </Button>
        </div>
      ) : (
        <div className="ss-row__foot">
          <span className="ss-row__elapsed">{busy ? fmtClock(elapsedMs(run, now)) : fmtDuration(elapsedMs(run, now))}</span>
          <Button size="sm" icon={ExternalLink} onClick={() => onOpen(run.id)}>
            Open
          </Button>
          {canPause ? (
            <Button
              size="sm"
              icon={PauseCircle}
              loading={acting === 'pause'}
              onClick={async () => {
                setActing('pause');
                if (!(await pauseRun(run))) setActing(null);
              }}
            >
              Pause
            </Button>
          ) : null}
          <Button size="sm" variant="danger" icon={Square} loading={acting === 'end'} onClick={() => (keep ? setConfirming(true) : void end())}>
            {keep ? 'End session' : 'Stop'}
          </Button>
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- body

function AgentBody({ agent, onClose }: { agent: AgentDef; onClose: () => void }) {
  const runs = useDashed((s) => s.runs);
  const perAgent = useDashed((s) => s.settings?.perAgentSessions ?? 3);
  const sessions = useAgentSessions(agent.id);
  const [showGrants, setShowGrants] = useState(false);
  const mine = useMemo(() => runs.filter((r) => r.agentId === agent.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [runs, agent.id]);
  // Open sessions have their own list above; Recent runs is what has finished.
  const recent = mine.filter((r) => !isOpenRun(r)).slice(0, 6);
  // Only sessions that are working (or about to) count; one resting between turns leaves room for new work.
  const busyCount = sessions.filter((r) => AGENT_LOAD_STATUSES.includes(r.status)).length;
  const atLimit = busyCount >= perAgent;
  const limitText = `${agent.name} is already working on ${busyCount} ${busyCount === 1 ? 'session' : 'sessions'} at once. Wait for one to rest or finish, or raise the limit in Settings.`;
  const usage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of mine) for (const id of r.skillsUsed ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [mine]);

  const openRun = (id: string) => {
    onClose();
    useDashed.getState().selectRun(id);
  };
  const newSession = () => {
    if (atLimit) return;
    onClose();
    useDashed.getState().openRunComposer({ agentId: agent.id, ...(agent.folder ? { folder: agent.folder } : {}) });
  };
  const edit = () => {
    onClose();
    useDashed.getState().openAgentEditor({ mode: 'edit', agentId: agent.id });
  };

  const facts: [string, ReactNode][] = [
    ['Permission', agent.level === 'change' ? 'Can change files' : 'Reads and reports'],
    [
      'How it changes code',
      agent.level !== 'change' ? 'It does not change code' : agent.useWorktree ? 'On a private git branch, then you approve one diff' : 'Every edit asks you first',
    ],
    ['Web', agent.allowWeb ? 'Search and fetch allowed' : 'Off'],
    ['Shell', agent.allowShell ? 'Allowed, every command asks unless you granted it' : 'Off'],
    ['Model', `${MODEL_LABELS[agent.model] ?? agent.model}${agent.effort ? `, ${agent.effort} effort` : ''}`],
    ['Limits', `${agent.maxTurns} turns${agent.maxBudgetUsd !== undefined ? `, ${fmtCost(agent.maxBudgetUsd)} API-equivalent` : ''}`],
    ['Autopilot', agent.autoStart ? 'May start it without asking' : 'Never starts it by itself'],
    ['Folder', agent.folder ? <span className="mono" title={agent.folder}>{shortPath(agent.folder)}</span> : 'Chosen per run'],
  ];

  return (
    <div className="ad">
      <div className="toolbar">
        <Button icon={Pencil} onClick={edit}>
          Edit
        </Button>
        <Button icon={KeyRound} aria-expanded={showGrants} onClick={() => setShowGrants((v) => !v)}>
          Grants
        </Button>
      </div>

      <AnimatePresence initial={false}>
        {showGrants ? (
          <motion.div key="grants" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={SPRING}>
            <Section title="Standing permissions">
              <Grants agentId={agent.id} />
            </Section>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <Section title="Sessions" aside={sessions.length ? <span className="dsection__count num">{sessions.length}</span> : undefined}>
        <div className="ss-new">
          <Button variant="accent" icon={Plus} disabled={atLimit} title={atLimit ? limitText : undefined} aria-describedby={atLimit ? 'ss-limit' : undefined} onClick={newSession}>
            New session
          </Button>
          {atLimit ? (
            <p className="ss-new__why" id="ss-limit">
              {limitText}
            </p>
          ) : null}
        </div>
        {sessions.length ? (
          <ul className="ss-rows">
            {sessions.map((r) => (
              <SessionRow key={r.id} run={r} onOpen={openRun} />
            ))}
          </ul>
        ) : (
          <p className="dsection__empty">No open sessions. Start one to give {agent.name} work.</p>
        )}
      </Section>

      <Section title="Recent runs">
        {recent.length ? (
          <ul className="recent-runs">
            {recent.map((r) => (
              <li key={r.id}>
                <button type="button" className="recent-run" onClick={() => openRun(r.id)}>
                  <Pill tone={RUN_STATUS_TONE[r.status]} dot>
                    {RUN_STATUS_LABEL[r.status]}
                  </Pill>
                  <span className="recent-run__title">{r.title}</span>
                  <span className="meta-note">{timeAgo(r.endedAt ?? r.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="dsection__empty">No earlier runs yet.</p>
        )}
      </Section>

      <Section title="Core skills">
        <p className="meta-note ad__note">{SKILL_MODE[agent.skillMode]}</p>
        {agent.coreSkills.length ? (
          <div className="chips">
            {agent.coreSkills.map((id) => (
              <Pill key={id}>{id}</Pill>
            ))}
          </div>
        ) : (
          <p className="dsection__empty">No core skills.</p>
        )}
      </Section>

      <Section title="Tools and permissions">
        <dl className="meta-grid meta-grid--two">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="ad__tools">
          <div>
            <div className="skills-cmp__label">Dashed tools</div>
            <div className="chips">
              {agent.dashedTools.length ? agent.dashedTools.map((t) => <Pill key={t} tone="accent">{t}</Pill>) : <span className="meta-note">None</span>}
            </div>
          </div>
          <div>
            <div className="skills-cmp__label">MCP servers</div>
            <div className="chips">
              {agent.mcpServers.length ? agent.mcpServers.map((m) => <Pill key={m} tone="iris">{m}</Pill>) : <span className="meta-note">None</span>}
            </div>
          </div>
        </div>
      </Section>

      <Section title="Skills actually used" aside={usage.length ? <span className="dsection__count num">{usage.length}</span> : undefined}>
        {usage.length ? (
          <div className="chips">
            {usage.map(([id, n]) => (
              <Pill key={id} tone="mint">
                {id} <span className="num">×{n}</span>
              </Pill>
            ))}
          </div>
        ) : (
          <p className="dsection__empty">No skills used in the recent runs.</p>
        )}
      </Section>
    </div>
  );
}

export default function AgentDrawer() {
  const selected = useDashed((s) => s.selectedAgentId);
  const selectAgent = useDashed((s) => s.selectAgent);
  const id = useLastDefined(selected);
  const agent = useDashed((s) => (id ? s.agents.find((a) => a.id === id) : undefined));
  const figures = useFigures();
  const fig = agent ? figures[agent.id] : undefined;
  const close = useCallback(() => selectAgent(undefined), [selectAgent]);

  // An agent removed while its drawer is open: close it.
  useEffect(() => {
    if (selected && !agent) close();
  }, [selected, agent, close]);

  return (
    <Drawer
      open={!!selected && !!agent}
      onClose={close}
      width={560}
      icon={agent ? <AgentAvatar agent={agent} size={44} state={fig?.state} /> : null}
      title={
        <span className="dtitle">
          <span className="dtitle__name">{agent?.name}</span>
          <span className="dtitle__sub">{agent?.role}</span>
        </span>
      }
      actions={fig ? <StatePill state={fig.state} /> : null}
    >
      {agent ? <AgentBody key={agent.id} agent={agent} onClose={close} /> : null}
    </Drawer>
  );
}
