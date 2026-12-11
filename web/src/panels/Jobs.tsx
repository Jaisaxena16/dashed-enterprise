// The Chief of Staff's dispatch jobs.
// - JobsBoard: a compact board in the Chief's run drawer. Five lanes (Queued, Waiting on, Running, Done,
//   Failed); a card glides to its new lane when its state changes.
// - JobQueues: per-agent queue counts for Home (At work) and the Runs view.
import { useMemo } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { ListOrdered } from 'lucide-react';
import type { AgentDef, DispatchJob, JobState } from '../../../shared/types.ts';
import { useDashed } from '../store.ts';
import { fmtClock, useAgentMap, useNow } from '../hooks.ts';
import { GLIDE, SNAP } from '../fx/motion.ts';
import { AgentAvatar, NumberTicker, cx } from '../ui/kit.tsx';
import './jobs.css';

type Lane = 'queued' | 'waiting' | 'running' | 'done' | 'failed';

const LANES: { id: Lane; label: string; states: JobState[] }[] = [
  { id: 'queued', label: 'Queued', states: ['queued'] },
  { id: 'waiting', label: 'Waiting on', states: ['waiting', 'proposed', 'held'] },
  { id: 'running', label: 'Running', states: ['running'] },
  { id: 'done', label: 'Done', states: ['done'] },
  { id: 'failed', label: 'Failed', states: ['failed', 'cancelled'] },
];

const laneOf = (s: JobState): Lane => LANES.find((l) => l.states.includes(s))?.id ?? 'queued';

/** A short word for states that share a lane. */
function tag(job: DispatchJob): { text: string; tone: string } | null {
  if (job.state === 'proposed' || job.state === 'held') return { text: 'Needs you', tone: 'amber' };
  if (job.state === 'cancelled') return { text: 'Dismissed', tone: 'neutral' };
  return null;
}

/** How long a running job has been going, rolling mm:ss with the odometer, one tick a second. */
function JobTimer({ startedAt }: { startedAt: string }) {
  const now = useNow(1000);
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  return (
    <span className="job__timer">
      <NumberTicker value={Math.max(0, Math.floor((now - start) / 1000))} format={(n) => fmtClock(n * 1000)} />
    </span>
  );
}

function JobCard({ job, agent, onOpen }: { job: DispatchJob; agent?: AgentDef; onOpen?: () => void }) {
  const t = tag(job);
  const body = (
    <>
      <span className="job__who">
        <AgentAvatar agent={agent ?? { name: job.agentId, color: '#8e8e95', icon: 'bot' }} size={18} />
        <span className="job__agent">{agent?.name ?? job.agentId}</span>
        {t ? <span className={cx('job__tag', `job__tag--${t.tone}`)}>{t.text}</span> : null}
        {job.state === 'running' && job.startedAt ? <JobTimer startedAt={job.startedAt} /> : null}
      </span>
      <span className="job__title">{job.title}</span>
      {job.why && job.state !== 'done' && job.state !== 'running' ? <span className="job__why">{job.why}</span> : null}
    </>
  );
  return (
    <motion.li layout layoutId={`job-${job.id}`} className={cx('job', `job--${job.state}`)} initial={{ opacity: 0, scale: 0.94, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96 }} transition={GLIDE}>
      {onOpen ? (
        <button type="button" className="job__btn" onClick={onOpen} aria-label={`Open the run: ${job.title}`}>
          {body}
        </button>
      ) : (
        <div className="job__btn">{body}</div>
      )}
    </motion.li>
  );
}

/** The Jobs board of one Chief of Staff run. Nothing is shown when the run dispatched nothing. */
export function JobsBoard({ runId }: { runId: string }) {
  const all = useDashed((s) => s.jobs);
  const selectRun = useDashed((s) => s.selectRun);
  const agents = useAgentMap();
  const jobs = useMemo(() => all.filter((j) => j.chiefRunId === runId).sort((a, b) => a.seq - b.seq), [all, runId]);
  if (!jobs.length) return null;
  const by = (lane: Lane) => jobs.filter((j) => laneOf(j.state) === lane);
  return (
    <section className="dsection jobs" aria-labelledby={`jobs-${runId}`}>
      <div className="jobs__head">
        <h4 className="dsection__title" id={`jobs-${runId}`}>
          Jobs
        </h4>
        <span className="jobs__sum">
          {jobs.length} handed out · {by('done').length} done
        </span>
      </div>
      <LayoutGroup id={`jobs-${runId}`}>
        <div className="jobs__lanes">
          {LANES.map((lane) => {
            const list = by(lane.id);
            return (
              <div key={lane.id} className={cx('jobs__lane', `jobs__lane--${lane.id}`)} role="group" aria-label={`${lane.label}: ${list.length}`}>
                <div className="jobs__lane-head">
                  <span>{lane.label}</span>
                  <motion.span key={list.length} className="jobs__count num" initial={{ scale: 0.7, opacity: 0.4 }} animate={{ scale: 1, opacity: 1 }} transition={SNAP}>
                    {list.length}
                  </motion.span>
                </div>
                <ul className="jobs__cards">
                  <AnimatePresence initial={false}>
                    {list.map((j) => (
                      <JobCard key={j.id} job={j} agent={agents[j.agentId]} onOpen={j.runId ? () => selectRun(j.runId) : undefined} />
                    ))}
                  </AnimatePresence>
                </ul>
              </div>
            );
          })}
        </div>
      </LayoutGroup>
    </section>
  );
}

export interface AgentQueue {
  agentId: string;
  queued: number;
  waiting: number;
  needsYou: number;
  running: number;
}

/** Per-agent counts of open jobs, busiest queue first (pure: tested). */
export function queueCounts(jobs: DispatchJob[]): AgentQueue[] {
  const by = new Map<string, AgentQueue>();
  for (const j of jobs) {
    if (!['queued', 'waiting', 'proposed', 'held', 'running'].includes(j.state)) continue;
    const q = by.get(j.agentId) ?? { agentId: j.agentId, queued: 0, waiting: 0, needsYou: 0, running: 0 };
    if (j.state === 'queued') q.queued++;
    else if (j.state === 'waiting') q.waiting++;
    else if (j.state === 'running') q.running++;
    else q.needsYou++;
    by.set(j.agentId, q);
  }
  return [...by.values()]
    .filter((q) => q.queued + q.waiting + q.needsYou > 0)
    .sort((a, b) => b.queued + b.waiting - (a.queued + a.waiting) || a.agentId.localeCompare(b.agentId));
}

/** "Queued work": one chip per agent with jobs waiting to start. Nothing when no queue exists. */
export function JobQueues({ className }: { className?: string }) {
  const jobs = useDashed((s) => s.jobs);
  const agents = useAgentMap();
  const queues = useMemo(() => queueCounts(jobs), [jobs]);
  if (!queues.length) return null;
  return (
    <div className={cx('jobq', className)} role="group" aria-label="Queued work by agent">
      <span className="jobq__label">
        <ListOrdered aria-hidden />
        Queued work
      </span>
      <ul className="jobq__list">
        <AnimatePresence initial={false}>
          {queues.map((q) => {
            const agent = agents[q.agentId];
            const parts = [q.queued ? `${q.queued} queued` : '', q.waiting ? `${q.waiting} waiting on others` : '', q.needsYou ? `${q.needsYou} needs you` : ''].filter(Boolean);
            return (
              <motion.li key={q.agentId} layout className="jobq__chip" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }} transition={SNAP}>
                <AgentAvatar agent={agent ?? { name: q.agentId, color: '#8e8e95', icon: 'bot' }} size={20} />
                <span className="jobq__name">{agent?.name ?? q.agentId}</span>
                <span className="jobq__n">{parts.join(' · ')}</span>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
    </div>
  );
}
