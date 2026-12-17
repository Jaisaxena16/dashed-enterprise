// Connects the audit trail (server/audit.ts) to the rest of Dashed without changing the modules it watches:
// the task list and the agent list are wrapped so every change that worked is recorded, the event bus is listened to for
// runs, approvals and arriving requests, and the backup service makes, lists and prunes the backups in DATA_DIR/backups.
import type { BackupItem, ServerEvent } from '../shared/api.ts';
import type { AgentDef, NeedItem, Run, Task } from '../shared/types.ts';
import type { Registry, Tasks } from './contracts.ts';
import { currentActor } from './audit.ts';
import type { Audit } from './audit.ts';
import { BACKUPS_DIRNAME, BACKUP_KEEP, createBackup, listBackups, pruneBackups } from './backup.ts';
import path from 'node:path';

type AnyFn = (...args: any[]) => any;

/** The same object with some methods wrapped. Every method runs with `this` as the original, so private fields keep working. */
function wrapMethods<T extends object>(target: T, wrappers: Record<string, (orig: AnyFn, args: any[]) => any>): T {
  return new Proxy(target, {
    get(t, prop) {
      const value = Reflect.get(t, prop, t);
      if (typeof value !== 'function') return value;
      const bound = value.bind(t) as AnyFn;
      const wrap = typeof prop === 'string' ? wrappers[prop] : undefined;
      return wrap ? (...args: any[]) => wrap(bound, args) : bound;
    },
  });
}

const fieldNames = (req: unknown): string[] => (req && typeof req === 'object' ? Object.keys(req as object).filter((k) => (req as Record<string, unknown>)[k] !== undefined).sort() : []);

export function auditTasks<T extends Tasks>(tasks: T, audit: Audit): T {
  return wrapMethods(tasks, {
    async create(orig, [req]) {
      const task = (await orig(req)) as Task;
      audit.record('task.created', currentActor(), `Created task "${task.title}".`, { task: task.id });
      return task;
    },
    async update(orig, [id, req]) {
      const result = (await orig(id, req)) as Task;
      const fields = fieldNames(req);
      const status = (req as { status?: unknown } | undefined)?.status;
      audit.record(
        'task.updated',
        currentActor(),
        `Updated task "${result?.title ?? id}"${fields.length ? ` (${fields.join(', ')})` : ''}.`,
        { task: String(id) },
        { fields, ...(typeof status === 'string' ? { status } : {}) },
      );
      return result;
    },
    // A status batch (the Chief of Staff's Apply) is recorded per task that really moved, the same as a single update, so
    // the trail and the weekly report count tasks finished that way.
    async applyStatuses(orig, [items]) {
      const key = (t: Task | undefined): string | undefined => (t ? `${t.statusId ?? ''}|${t.status}` : undefined);
      const before = new Map<string, string | undefined>();
      for (const item of Array.isArray(items) ? items : []) {
        const id = (item as { taskId?: unknown } | undefined)?.taskId;
        if (typeof id === 'string' && !before.has(id)) before.set(id, key(tasks.get(id)));
      }
      const result = await orig(items);
      for (const [id, was] of before) {
        const task = tasks.get(id);
        if (!task || key(task) === was) continue;
        audit.record('task.updated', currentActor(), `Updated task "${task.title}" (status).`, { task: id }, { fields: ['status'], status: task.status });
      }
      return result;
    },
    async remove(orig, [id]) {
      const title = tasks.get(id)?.title;
      const result = await orig(id);
      audit.record('task.deleted', currentActor(), `Deleted task "${title ?? id}".`, { task: String(id) }, { where: (result as { where?: string })?.where });
      return result;
    },
  });
}

export function auditAgents<T extends Registry>(registry: T, audit: Audit): T {
  return wrapMethods(registry, {
    async create(orig, args) {
      const agent = (await orig(...args)) as AgentDef;
      audit.record('agent.created', currentActor(), `Created agent "${agent.name}".`, { agent: agent.id });
      return agent;
    },
    async update(orig, [id, patch]) {
      const agent = (await orig(id, patch)) as AgentDef;
      const fields = fieldNames(patch);
      audit.record('agent.updated', currentActor(), `Updated agent "${agent?.name ?? id}"${fields.length ? ` (${fields.join(', ')})` : ''}.`, { agent: String(id) }, { fields });
      return agent;
    },
    async remove(orig, [id]) {
      const name = registry.get(id)?.name;
      await orig(id);
      audit.record('agent.deleted', currentActor(), `Deleted agent "${name ?? id}".`, { agent: String(id) });
    },
  });
}

const CLOSED_RUN = new Set(['done', 'failed', 'stopped', 'interrupted']);

/**
 * Start was pressed on a proposal, but nothing started (server/agents/runner.ts puts the item back in Needs you). The trail
 * says so, with the reason, and never records it as an approval: the weekly report counts only "allowed".
 */
export function auditNotStarted(audit: Audit, need: Pick<NeedItem, 'id' | 'title' | 'kind' | 'agentId' | 'runId'>, reason: string): void {
  audit.record(
    'approval.decided',
    currentActor('you'),
    `Start pressed, but nothing started: ${need.title}. ${reason}`,
    { need: need.id, ...(need.runId ? { run: need.runId } : {}), ...(need.agentId ? { agent: need.agentId } : {}) },
    { decision: 'not started', kind: need.kind },
  );
}
const OWNER_ORIGINS = new Set(['manual', 'drag', 'session', 'command']);

/**
 * Listens to the event bus. `seed` is what already exists at start, so a run that finished before this start is not
 * recorded again, and one that was open and is then marked interrupted by recovery is.
 */
export function auditBus(bus: { on(fn: (e: ServerEvent) => void): () => void }, audit: Audit, seed: { runs: Pick<Run, 'id' | 'status'>[]; needs: Pick<NeedItem, 'id' | 'status'>[] }): () => void {
  const started = new Set<string>();
  const finished = new Set<string>();
  for (const r of seed.runs) {
    if (r.status !== 'queued') started.add(r.id);
    if (CLOSED_RUN.has(r.status)) finished.add(r.id);
  }
  const needs = new Map<string, string>(seed.needs.map((n) => [n.id, n.status]));
  const arrived = new Set<string>();
  return bus.on((e) => {
    if (e.t === 'run') {
      const r = e.run;
      if (!started.has(r.id) && r.status !== 'queued') {
        started.add(r.id);
        audit.record('run.started', OWNER_ORIGINS.has(r.origin) ? 'you' : 'autopilot', `Run started: "${r.title}" with ${r.agentId}.`, { run: r.id, agent: r.agentId, ...(r.taskId ? { task: r.taskId } : {}) }, { origin: r.origin });
      }
      if (CLOSED_RUN.has(r.status) && !finished.has(r.id)) {
        finished.add(r.id);
        started.add(r.id);
        audit.record(
          'run.finished',
          r.agentId,
          `Run ${r.status}: "${r.title}".`,
          { run: r.id, agent: r.agentId, ...(r.taskId ? { task: r.taskId } : {}) },
          { status: r.status, ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}), ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}), ...(r.tokens ? { tokens: r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite } : {}) },
        );
      }
    } else if (e.t === 'need') {
      const n = e.need;
      const prev = needs.get(n.id);
      needs.set(n.id, n.status);
      if (prev === 'pending' && n.status !== 'pending') {
        audit.record(
          'approval.decided',
          n.status === 'expired' ? 'system' : currentActor('you'),
          `Approval ${n.status}: ${n.title}`,
          { need: n.id, ...(n.runId ? { run: n.runId } : {}), ...(n.agentId ? { agent: n.agentId } : {}) },
          { decision: n.status, kind: n.kind },
        );
      }
    } else if (e.t === 'request' && e.arrived) {
      const ref = e.request.ref;
      if (arrived.has(ref)) return;
      arrived.add(ref);
      // The title only: the sender's name and address stay in the request, not in the trail.
      audit.record('request.received', 'request desk', `Request ${ref} received: "${e.request.title}".`, { request: ref });
    }
  });
}

export interface BackupService {
  list(): BackupItem[];
  makeNow(actor: string): Promise<BackupItem>;
  /** Makes a backup when there is none or the newest is over 24 hours old. Resolves true when it made one. */
  autoIfDue(): Promise<boolean>;
}

const DAY_MS = 24 * 3600_000;

export function createBackupService(opts: { dataDir: string; version: string; audit: Audit; now?: () => Date; log?: { warn(m: string, e?: unknown): void } }): BackupService {
  const parent = path.join(opts.dataDir, BACKUPS_DIRNAME);
  const now = opts.now ?? (() => new Date());
  let inFlight: Promise<BackupItem> | undefined;

  const list = (): BackupItem[] => listBackups(parent);

  function makeNow(actor: string): Promise<BackupItem> {
    // Two clicks at once share one backup.
    inFlight ??= (async () => {
      try {
        const made = await createBackup(opts.dataDir, parent, { version: opts.version, now: now() });
        pruneBackups(parent, BACKUP_KEEP);
        opts.audit.record('backup.created', actor, `Backup made: ${made.manifest.files.length} files.`, { backup: made.name }, { files: made.manifest.files.length, bytes: made.bytes });
        return { name: made.name, created: made.manifest.created, version: made.manifest.version, files: made.manifest.files.length, bytes: made.bytes };
      } finally {
        inFlight = undefined;
      }
    })();
    return inFlight;
  }

  return {
    list,
    makeNow,
    async autoIfDue() {
      const newest = list()[0];
      if (newest && now().getTime() - Date.parse(newest.created) <= DAY_MS) return false;
      try {
        await makeNow('system');
        return true;
      } catch (err) {
        opts.log?.warn('The daily backup did not work', err);
        return false;
      }
    },
  };
}

