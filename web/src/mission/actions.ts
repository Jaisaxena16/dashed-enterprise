// The wall's hands-on moves. Each one goes through the dispatcher on the server, so the start
// rules, the per-agent limits and Needs you still decide what happens; the board only asks. A refusal comes back as a
// plain sentence and is shown as a toast.
import { ROUTES, type ReassignJobRequest } from '../../../shared/api.ts';
import type { DispatchJob } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';

const nameOf = (id: string): string => useDashed.getState().agents.find((a) => a.id === id)?.name ?? 'that agent';

function applyJob(job: DispatchJob | undefined): void {
  if (job && typeof job === 'object' && 'id' in job) useDashed.getState().apply({ t: 'job', job });
}

export type MoveOutcome = { ok: true; job?: DispatchJob } | { ok: false; why: string };

async function post(route: string, id: string, body?: unknown): Promise<MoveOutcome> {
  try {
    const job = await api.post<DispatchJob>(path(route, { id }), body ?? {});
    applyJob(job);
    return { ok: true, job };
  } catch (err) {
    return { ok: false, why: errorText(err) };
  }
}

/** Move a job that has not started into another agent's lane. */
export async function reassignJob(jobId: string, agentId: string): Promise<MoveOutcome> {
  const body: ReassignJobRequest = { agentId };
  const out = await post(ROUTES.jobReassign, jobId, body);
  const st = useDashed.getState();
  if (!out.ok) st.toast('warn', `It did not move. ${out.why}`);
  else if (out.job?.state === 'proposed') st.toast('info', `${nameOf(agentId)} needs your go-ahead for this one, so it is waiting in Needs you.`);
  return out;
}

/** Move a queued job to the front of its agent's queue. */
export async function promoteJob(jobId: string): Promise<MoveOutcome> {
  const out = await post(ROUTES.jobPromote, jobId);
  if (!out.ok) useDashed.getState().toast('warn', `It did not move. ${out.why}`);
  return out;
}

/** Start a queued job now, when a place is free. When none is, the reason is shown and the job keeps the front of its queue. */
export async function startJobNow(jobId: string): Promise<MoveOutcome> {
  const out = await post(ROUTES.jobStartNow, jobId);
  if (!out.ok) useDashed.getState().toast('info', out.why);
  return out;
}
