// Results come back to the task. When a run that belongs to a task finishes, the task keeps what the run came back with: the
// agent's final answer, the files it wrote, the run and the time. The task moves only to a status the person's own list calls
// for review (a "waiting" status with review in its name; the lists have no separate review role), otherwise it stays where it
// is and the page says "Ready for review". A "Review: <task>" item appears in Needs you and goes when the person accepts the
// result, sends it back, deletes the task or finishes it some other way.
//   Accept     the task moves to the first status with the done role.
//   Send back  a note is required; the same run's session carries on with the note, and the task shows Sent back until the next
//              result arrives.
//   Try again  a failed run: the task starts again from the same words.
// A run started from the command bar has no task: "Save as task" makes one and attaches the result.
import { currentActor } from './audit.ts';
import type { AuditKind } from './audit.ts';
import type { BaseDeps, Runner, Tasks } from './contracts.ts';
import { HttpError } from './http.ts';
import { redact } from './redact.ts';
import { firstWithRole } from '../shared/tasks.ts';
import { isOpenRun } from '../shared/types.ts';
import type { Decision, NeedItem, Run, Task, TaskResult, TaskStatusDef } from '../shared/types.ts';

export const RESULTS_STORE = 'results';
/** The most of an answer kept on the task. The page shows the start of it and "Show all" for the rest. */
export const RESULT_SUMMARY_CAP = 8000;
const MAX_NOTE = 2000;
const MAX_LINKS = 200;

/** The status a finished result moves a task to: a "waiting" status whose name says review, if the person has one. */
export function reviewStatus(statuses: readonly TaskStatusDef[]): TaskStatusDef | undefined {
  return statuses.find((s) => s.role === 'waiting' && /review/i.test(s.label));
}

export interface ResultsDeps extends BaseDeps {
  runner: Pick<Runner, 'get' | 'onFinished' | 'followUp' | 'send' | 'start' | 'raiseNeed' | 'decide' | 'needs'>;
  tasks: Pick<Tasks, 'get' | 'update' | 'setResult' | 'create' | 'linkRun'>;
  audit: { record(kind: AuditKind, actor: string, summary: string, ids?: Record<string, string | number>, data?: Record<string, unknown>): void };
}

export interface Results {
  accept(taskId: string): Promise<Task>;
  /** `check` runs before anything changes, with the agent that will start: the limits ask here (a 409 "over-limit" stops it). */
  sendBack(taskId: string, note: unknown, check?: (agentId: string) => void): Promise<Task>;
  retry(taskId: string, check?: (agentId: string) => void): Promise<Task>;
  saveAsTask(runId: string): Promise<Task>;
  /**
   * The person answers the Review item itself (the Needs you list). Allow accepts, Deny sends back (a note is required),
   * Dismiss only clears the item. Returns undefined for an item that is not a review, so the caller decides it as usual.
   */
  decideNeed(needId: string, decision: Decision, note?: unknown): Promise<NeedItem | undefined>;
  /** The task was deleted: its Review item goes. */
  onTaskRemoved(taskId: string): Promise<void>;
  /** The task was changed: a Review item for a task that is now finished goes. */
  onTaskChanged(taskId: string): Promise<void>;
}

const bad = (m: string): HttpError => new HttpError(400, m);
const conflict = (m: string): HttpError => new HttpError(409, m);
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

export function createResults(deps: ResultsDeps): Results {
  const { runner, tasks, audit, log } = deps;
  // Follow-up runs that belong to a task although the run they continue never had one (a saved command-bar run).
  const saved = deps.store.read<{ links?: Record<string, string> }>(RESULTS_STORE, {});
  const links: Record<string, string> = saved.links && typeof saved.links === 'object' ? { ...saved.links } : {};

  async function saveLinks(): Promise<void> {
    const keys = Object.keys(links);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_LINKS))) delete links[k];
    try {
      await deps.store.write(RESULTS_STORE, { version: 1, links });
    } catch (err) {
      log.warn('The result links could not be saved', err instanceof Error ? err.message : String(err));
    }
  }

  const statuses = (): TaskStatusDef[] => deps.settings().taskStatuses;
  const mustTask = (id: string): Task => {
    const t = tasks.get(id);
    if (!t) throw new HttpError(404, 'No such task. Refresh the tasks and try again.');
    return t;
  };

  function build(run: Run, state: TaskResult['state']): TaskResult {
    const out: TaskResult = {
      state,
      runId: run.id,
      at: run.endedAt ?? new Date().toISOString(),
      runStatus: run.status,
      summary: cut(redact(run.summary ?? ''), RESULT_SUMMARY_CAP),
      files: [...(run.files ?? [])],
    };
    if (state === 'failed') out.error = redact(run.error ?? 'The run did not finish.');
    return out;
  }

  const pendingReviews = (taskId: string): NeedItem[] => runner.needs().filter((n) => n.kind === 'review' && n.status === 'pending' && n.taskId === taskId);

  async function settleNeeds(taskId: string, decision: Decision, note?: string): Promise<void> {
    for (const n of pendingReviews(taskId)) {
      try {
        await runner.decide(n.id, decision, note);
      } catch (err) {
        log.warn('A review item could not be settled', err instanceof Error ? err.message : String(err));
      }
    }
  }

  // ---------------------------------------------------------------- a run finishes

  /** A run that came back with something: done, failed, or a keep-working session that reported its goal done and is resting. */
  const settled = (run: Run): 'done' | 'failed' | undefined => (run.status === 'failed' ? 'failed' : run.status === 'done' || (run.status === 'idle' && run.goalDoneAt) ? 'done' : undefined);

  async function attach(run: Run): Promise<void> {
    const outcome = settled(run);
    if (!outcome) return;
    const taskId = run.taskId ?? links[run.id];
    if (!taskId) return;
    const task = tasks.get(taskId);
    if (!task) return;
    // Whatever was waiting for review is out of date now.
    await settleNeeds(taskId, 'dismiss');
    if (outcome === 'failed') {
      await tasks.setResult(taskId, build(run, 'failed'));
      return;
    }
    await tasks.setResult(taskId, build(run, 'ready'));
    const review = reviewStatus(statuses());
    const fresh = tasks.get(taskId) ?? task;
    const finished = fresh.statusRole === 'done';
    if (review && !finished && fresh.statusId !== review.id) {
      try {
        await tasks.update(taskId, { status: review.id });
      } catch (err) {
        log.warn('The task could not be moved to its review status', err instanceof Error ? err.message : String(err));
      }
    }
    if (!finished) {
      runner.raiseNeed({
        kind: 'review',
        title: `Review: ${task.title}`,
        risk: 'low',
        reason: 'An agent finished work for this task. Look at the result, then accept it or send it back.',
        agentId: run.agentId,
        runId: run.id,
        taskId,
        ...(run.summary ? { detail: cut(redact(run.summary), 400) } : {}),
      });
    }
  }
  runner.onFinished((run) => {
    attach(run).catch((err) => log.warn('A result could not be attached to its task', err instanceof Error ? err.message : String(err)));
  });

  // ---------------------------------------------------------------- the person's answers

  const results: Results = {
    async accept(taskId) {
      const task = mustTask(taskId);
      const r = task.result;
      if (!r || r.state !== 'ready') throw conflict('There is no result waiting for review on this task.');
      const done = firstWithRole(statuses(), 'done');
      if (!done) throw conflict('This task list has no finished status yet. Add one in Settings, then accept the result.');
      if (task.statusRole !== 'done') await tasks.update(taskId, { status: done.id });
      const updated = await tasks.setResult(taskId, { ...r, state: 'accepted', decidedAt: new Date().toISOString() });
      await settleNeeds(taskId, 'allow');
      audit.record('result.accepted', currentActor(), `Accepted the result for "${task.title}".`, { task: taskId, run: r.runId });
      return updated;
    },

    async sendBack(taskId, noteIn, check) {
      const task = mustTask(taskId);
      if (typeof noteIn !== 'string' || !noteIn.trim()) throw bad('Write a note saying what to change, so the agent knows what to do next.');
      const note = noteIn.trim();
      if (note.length > MAX_NOTE) throw bad(`Keep the note under ${MAX_NOTE} characters.`);
      const r = task.result;
      if (!r || r.state !== 'ready') throw conflict('There is no result waiting for review on this task.');
      const parentRun = runner.get(r.runId);
      if (check && parentRun) check(parentRun.agentId);
      // Sent back first, so a quick follow-up cannot finish before it and be overwritten.
      await tasks.setResult(taskId, { ...r, state: 'sent-back', note, decidedAt: new Date().toISOString() });
      let child: Run;
      try {
        // A keep-working session is still open and resting: the note is its next message. A finished run starts a follow-up.
        const parent = runner.get(r.runId);
        child = parent && isOpenRun(parent) ? await runner.send(r.runId, note) : await runner.followUp(r.runId, note);
      } catch (err) {
        await tasks.setResult(taskId, r);
        throw err;
      }
      if (!child.taskId) {
        links[child.id] = taskId;
        await saveLinks();
      }
      const review = reviewStatus(statuses());
      const active = firstWithRole(statuses(), 'active');
      let updated = tasks.get(taskId) ?? task;
      if (review && active && updated.statusId === review.id) updated = await tasks.update(taskId, { status: active.id });
      await settleNeeds(taskId, 'deny', note);
      audit.record('result.sent-back', currentActor(), `Sent the result for "${task.title}" back to the agent.`, { task: taskId, run: r.runId });
      return tasks.get(taskId) ?? updated;
    },

    async retry(taskId, check) {
      const task = mustTask(taskId);
      const r = task.result;
      if (!r || r.state !== 'failed') throw conflict('Only a run that failed can be tried again.');
      const run = runner.get(r.runId);
      if (!run) throw new HttpError(404, 'The earlier run is no longer here, so there is nothing to try again.');
      check?.(run.agentId);
      await runner.start({
        agentId: run.agentId,
        prompt: run.prompt,
        title: run.title,
        origin: 'manual',
        taskId,
        folder: run.folder,
        ...(run.untrustedInput ? { untrustedInput: true } : {}),
      });
      return tasks.setResult(taskId, undefined);
    },

    async saveAsTask(runId) {
      const run = runner.get(runId);
      if (!run) throw new HttpError(404, 'No such run');
      if (run.taskId || links[run.id]) throw conflict('This run already belongs to a task.');
      const outcome = settled(run);
      if (!outcome) throw conflict('Wait for the run to finish, then save it as a task.');
      const created = await tasks.create({ title: cut(run.title || 'Saved run', 200), description: cut(redact(run.prompt ?? ''), 1500) });
      await tasks.linkRun(created.id, run.id);
      links[run.id] = created.id;
      await saveLinks();
      return tasks.setResult(created.id, build(run, outcome === 'failed' ? 'failed' : 'ready'));
    },

    async decideNeed(needId, decision, note) {
      const need = runner.needs().find((n) => n.id === needId);
      if (!need || need.kind !== 'review') return undefined;
      if (need.status !== 'pending') return need;
      const taskId = need.taskId;
      if (decision === 'dismiss') return runner.decide(needId, 'dismiss');
      if (!taskId || !tasks.get(taskId)) {
        await runner.decide(needId, 'dismiss');
        throw new HttpError(404, 'That task is gone, so the item was cleared.');
      }
      if (decision === 'allow') await results.accept(taskId);
      else if (decision === 'deny' || decision === 'discard') await results.sendBack(taskId, note);
      else throw bad('Choose Accept, Send back or dismiss.');
      return runner.needs().find((n) => n.id === needId);
    },

    async onTaskRemoved(taskId) {
      await settleNeeds(taskId, 'dismiss');
      for (const [k, v] of Object.entries(links)) if (v === taskId) delete links[k];
      await saveLinks();
    },

    async onTaskChanged(taskId) {
      const task = tasks.get(taskId);
      if (!task || task.statusRole === 'done') await settleNeeds(taskId, 'dismiss');
    },
  };
  return results;
}
