// Schedules: repeating work for an agent (a daily report, a weekly check, a month-end summary). One scheduler tick: the
// orchestrator's minute timer (server/orchestrator.ts) calls tick() here after its own morning-briefing check, so the
// briefing and these share one clock. The built-in "Morning briefing" is the same schedule the Settings page edits (its time
// and work days are settings.triageTime and settings.workDays) and is run by the orchestrator, not here.
//
// The rules (the owner's ruling F-06, kept):
// - Autopilot is the master switch. While it is off no schedule runs by itself.
// - Switching Autopilot or one schedule on, or changing when it runs, never runs anything at once: a run that was due before
//   that moment is never caught up. "Run now" is the separate button.
// - A run missed while the computer slept or Dashed was stopped runs once on return, only for a schedule that was already on and
//   a run less than six hours old. Older ones are skipped and noted.
// - A run that a limit holds back (canStart, server/limits.ts) is held, not dropped: it shows in Needs you and starts when the limit allows,
//   or at once with "Start anyway".
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { AuditKind } from './audit.ts';
import { currentActor } from './audit.ts';
import type { BaseDeps, Registry, Runner, Tasks } from './contracts.ts';
import { HttpError } from './http.ts';
import { heldAdvice, type StartCheck } from '../shared/limits.ts';
import { checkCadence, cadenceWords, latestSlot, nextSlot, parseTime, slotsBetween, systemZone, type Cadence } from '../shared/cadence.ts';
import type { ScheduleInput } from '../shared/api.ts';
import { AUTOPILOT_PAUSED, findOptionByRef, hasDoneRole } from '../shared/tasks.ts';
import type { RunOrigin, Schedule, ScheduleStatus, ScheduleView, Settings } from '../shared/types.ts';
import { isOpenRun } from '../shared/types.ts';

export const SCHEDULE_STORE = 'schedules';
/** A missed run older than this is skipped, not caught up. */
export const CATCH_UP_MS = 6 * 3600_000;
export const BRIEFING_ID = 'briefing';
export const MAX_SCHEDULES = 100;
const MAX_PROMPT = 20_000;

/** Do the limits (server/limits.ts) allow a start now? An automated start that is refused is held; a manual one is asked about. */
export type { StartCheck };
export type CanStart = (origin: RunOrigin, agentId: string) => StartCheck;
export const allowEveryStart: CanStart = () => ({ ok: true });

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** This copy of Dashed. The lock names it by a random id, not only the process number, which Windows reuses. */
export const INSTANCE_ID = randomBytes(8).toString('hex');
/** A lock nobody refreshed for this long is stale however alive its process number looks: the holder refreshes it every tick. */
export const LOCK_STALE_MS = 3 * 60_000;

interface LockOpts {
  pid?: number;
  alive?: (pid: number) => boolean;
  now?: number;
  staleMs?: number;
}
const readLock = (file: string): { id: string; pid: number } | undefined => {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as { id?: unknown; pid?: unknown };
    return typeof o.id === 'string' ? { id: o.id, pid: Number(o.pid) } : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Two Dashed copies on one data folder must not both fire every schedule. The scheduler belongs to the copy whose id is in the
 * lock file, and that copy refreshes the file every tick (so each call by the owner is a heartbeat). A lock is stale when its
 * process has gone OR nobody has refreshed it for LOCK_STALE_MS, which also covers a process number reused by something else.
 * Taking a stale lock over writes a temp file and renames it over, then reads the lock back: only the copy named in it keeps it.
 */
export function claimSchedulerLock(file: string, self: string = INSTANCE_ID, opts: LockOpts = {}): boolean {
  const pid = opts.pid ?? process.pid;
  const alive = opts.alive ?? pidAlive;
  const now = opts.now ?? Date.now();
  const body = JSON.stringify({ id: self, pid });
  try {
    fs.writeFileSync(file, body, { flag: 'wx' });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return true; // cannot lock here: do not stop the schedules for it
  }
  try {
    const owner = readLock(file);
    if (owner?.id === self) {
      fs.writeFileSync(file, body); // heartbeat
      return true;
    }
    if (owner) {
      const age = now - fs.statSync(file).mtimeMs;
      if (Number.isInteger(owner.pid) && owner.pid > 0 && alive(owner.pid) && age <= (opts.staleMs ?? LOCK_STALE_MS)) return false;
    }
    const tmp = `${file}.${self}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
    return readLock(file)?.id === self;
  } catch {
    return true;
  }
}

/** Gives the lock up on a clean exit, when the file still names this copy. */
export function releaseSchedulerLock(file: string, self: string = INSTANCE_ID): void {
  try {
    if (readLock(file)?.id === self) fs.unlinkSync(file);
  } catch {
    /* nothing to release */
  }
}

// ---------------------------------------------------------------- the due-time decision (pure)

export type SlotDecision =
  | { action: 'none' }
  /** Due before the schedule or Autopilot was switched on: never caught up. Marked as dealt with, no note. */
  | { action: 'ignore'; slot: Date }
  | { action: 'skip'; slot: Date; why: string }
  | { action: 'run'; slot: Date };

export interface SlotInput {
  cadence: Cadence;
  now: Date;
  /** When the schedule was switched on or last changed. */
  since?: string;
  handledSlot?: string;
  autopilotOnAt?: string;
  /** A limit is holding a run: it starts whenever the limit allows, however old the slot is. */
  held?: boolean;
  tz?: string;
}

const ms = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : -Infinity;
};

/** Is a run due right now, and if so what to do with it. */
export function slotDecision(i: SlotInput): SlotDecision {
  const nowMs = i.now.getTime();
  // A time written while the clock was wrong and ahead would freeze the schedule until real time caught up. A "handled" time in
  // the future counts for nothing; a "since" in the future counts as now.
  const handled = ms(i.handledSlot) > nowMs ? -Infinity : ms(i.handledSlot);
  const slot = latestSlot(i.cadence, i.now, i.tz);
  if (!slot) return { action: 'none' };
  if (slot.getTime() <= handled && !i.held) return { action: 'none' };
  const floor = Math.max(Math.min(ms(i.since), nowMs), Math.min(ms(i.autopilotOnAt), nowMs));
  if (slot.getTime() < floor) return { action: 'ignore', slot };
  if (!i.held && nowMs - slot.getTime() > CATCH_UP_MS) {
    // Every run missed since the last one, not only the latest.
    const from = Math.max(handled, floor);
    const missed = slotsBetween(i.cadence, new Date(Number.isFinite(from) ? from : slot.getTime() - 30 * 86_400_000), slot, i.tz, 500).length;
    const why = 'it was due while Dashed was stopped or the computer was asleep, and more than 6 hours have passed.';
    return { action: 'skip', slot, why: missed > 1 ? `Skipped ${missed} runs: they were ${why.replace('it was due', 'due')}`.replace('they were due while', 'they were due while') : `Skipped: ${why}` };
  }
  return { action: 'run', slot };
}

// ---------------------------------------------------------------- the service

export interface SchedulesDeps extends BaseDeps {
  runner: Pick<Runner, 'start' | 'get' | 'onFinished'>;
  registry: Pick<Registry, 'get'>;
  tasks: Pick<Tasks, 'get' | 'create'>;
  audit: { record(kind: AuditKind, actor: string, summary: string, ids?: Record<string, string | number>, data?: Record<string, unknown>): void };
  /** Saves part of Settings (the built-in briefing's time and days). */
  updateSettings: (patch: Partial<Settings>) => Promise<Settings>;
  /** Run the morning briefing once (the same call as the Run triage button). */
  runBriefing: () => Promise<unknown>;
  /** When the last briefing finished. */
  briefingAt: () => string | undefined;
  now?: () => Date;
  tz?: string;
  canStart?: CanStart;
  /** The scheduler lock file (claimSchedulerLock). Without one the schedules always run. */
  lockFile?: string;
  /** Told when a due run is first held, and when it is let go (it started, was switched off or deleted). */
  holds?: {
    held(s: { id: string; name: string; agentId: string }, check: Extract<StartCheck, { ok: false }>): void;
    released(id: string): void;
  };
}

export interface Schedules {
  list(): ScheduleView[];
  create(input: unknown): Promise<ScheduleView>;
  update(id: string, input: unknown): Promise<ScheduleView>;
  remove(id: string): Promise<void>;
  /**
   * Run once, now, whether or not Autopilot is on. A limit asks first: without `startAnyway` it refuses with 409 and the
   * question ("This goes over your daily limit of $25."), with the detail "over-limit".
   */
  runNow(id: string, opts?: { startAnyway?: boolean }): Promise<ScheduleView>;
  /** "Start anyway" on a held run: begins the due run now, whatever the limit says. False when nothing is held. */
  startHeld(id: string): Promise<boolean>;
  /** One scheduler check. The orchestrator's timer calls this every minute. */
  tick(): Promise<void>;
}

const newScheduleId = (): string => `sch-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
const bad = (m: string): HttpError => new HttpError(400, m);
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function createSchedules(deps: SchedulesDeps): Schedules {
  const clock = deps.now ?? (() => new Date());
  const tz = deps.tz ?? systemZone();
  const canStart = deps.canStart ?? allowEveryStart;
  const { store, bus, log, audit } = deps;
  let items: Schedule[] = [];
  let ticking = false;

  {
    const raw = store.read<{ items?: unknown } | null>(SCHEDULE_STORE, null);
    for (const r of Array.isArray(raw?.items) ? (raw.items as unknown[]) : []) {
      if (!plain(r) || typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.agentId !== 'string') continue;
      const c = checkCadence(r.cadence);
      const t = r.target;
      const target = plain(t) && t.kind === 'task' && typeof t.taskId === 'string' ? { kind: 'task' as const, taskId: t.taskId } : plain(t) && t.kind === 'prompt' && typeof t.prompt === 'string' ? { kind: 'prompt' as const, prompt: t.prompt } : undefined;
      if (!c.ok || !target) continue;
      items.push({ ...(r as unknown as Schedule), cadence: c.value, target });
    }
  }

  /** A scheduled run ended: the schedule shows how it went. */
  const settle = (s: Schedule, run: { status: string; error?: string }): void => {
    if (run.status === 'done') {
      s.lastStatus = 'done';
      delete s.lastNote;
    } else {
      s.lastStatus = 'failed';
      s.lastNote = run.status === 'stopped' ? 'The run was stopped.' : run.status === 'interrupted' ? 'Dashed restarted while this was running.' : run.error ? `The run did not finish: ${run.error}` : 'The run did not finish.';
    }
  };
  // A run cut by a restart never reported back: look again at what became of the last run of every schedule that still says started.
  let reconciled = false;
  for (const s of items) {
    const r = s.lastStatus === 'started' && s.lastRunId ? deps.runner.get(s.lastRunId) : undefined;
    if (r && !isOpenRun(r)) {
      settle(s, r);
      reconciled = true;
    }
  }

  const save = async (): Promise<void> => {
    try {
      await store.write(SCHEDULE_STORE, { version: 1, items });
    } catch (err) {
      log.warn('Could not save the schedules', err);
      throw new HttpError(503, 'Dashed could not save the schedules. Check that the data folder can be written to, then try again.');
    }
  };
  const publish = (): void => bus.emit({ t: 'schedules', schedules: list() });
  const saveQuietly = (): void => {
    save().then(publish, () => undefined);
  };
  // A crash between writing the slot down and starting the run: the slot was handled but nothing started. Within the 6-hour rule
  // it starts now (the tick finds it due again); older, it is noted as missed.
  for (const s of items) {
    if (!s.startingSlot) continue;
    const at = Date.parse(s.startingSlot);
    delete s.startingSlot;
    reconciled = true;
    if (Number.isFinite(at) && clock().getTime() - at <= CATCH_UP_MS) delete s.handledSlot;
    else {
      s.lastStatus = 'skipped';
      s.lastNote = 'Skipped: Dashed stopped just as this run was starting, and more than 6 hours have passed.';
    }
  }
  if (reconciled) saveQuietly();
  let haveLock = !deps.lockFile;
  let lockWarned = false;
  if (deps.lockFile) process.once('exit', () => releaseSchedulerLock(deps.lockFile as string));

  // ---------------------------------------------------------------- views

  function briefingView(): ScheduleView {
    const st = deps.settings();
    const days = [...new Set((st.workDays ?? []).map((d) => (Number(d) === 0 ? 7 : Number(d))))].sort((a, b) => a - b);
    const c = checkCadence({ kind: 'daily', time: st.triageTime, days });
    // No work days chosen: the briefing never runs (scheduleDecision says "not a work day" every day), so it shows as off,
    // with the saved time and no days, rather than a weekday fallback with a next run that never comes.
    const noDays = !days.some((d) => Number.isInteger(d) && d >= 1 && d <= 7);
    const cadence: Cadence = c.ok ? c.value : noDays ? { kind: 'daily', time: parseTime(st.triageTime) === undefined ? '08:30' : st.triageTime, days: [] } : { kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5] };
    const last = deps.briefingAt();
    const next = noDays ? null : nextSlot(cadence, clock(), tz);
    return {
      id: BRIEFING_ID,
      name: 'Morning briefing',
      agentId: 'chief-of-staff',
      target: { kind: 'prompt', prompt: 'Review every open task and write the day\'s briefing.' },
      cadence,
      enabled: !noDays,
      createdAt: '2026-01-01T00:00:00.000Z',
      since: st.autopilotOnAt ?? '2026-01-01T00:00:00.000Z',
      ...(last ? { lastRun: last, lastStatus: 'done' as const } : {}),
      // While Autopilot is off, or paused for want of a finished status, no briefing is coming.
      ...(next && !schedulesPausedReason(st) ? { nextRun: next.toISOString() } : {}),
      zone: tz,
      builtin: BRIEFING_ID,
    };
  }

  function viewOf(s: Schedule): ScheduleView {
    const next = s.enabled ? nextSlot(s.cadence, clock(), tz) : null;
    return { ...s, ...(next ? { nextRun: next.toISOString() } : {}), zone: tz };
  }

  function list(): ScheduleView[] {
    return [briefingView(), ...items.map(viewOf)];
  }

  const find = (id: string): Schedule => {
    const s = items.find((x) => x.id === id);
    if (!s) throw new HttpError(404, 'There is no such schedule. It may have been deleted.');
    return s;
  };

  // ---------------------------------------------------------------- checking input

  function checkInput(input: unknown, mode: 'create' | 'update'): Partial<Schedule> & { clearBudget?: boolean; clearHold?: boolean } {
    if (!plain(input)) throw bad('Send the schedule as a JSON object.');
    const o = input as ScheduleInput & Record<string, unknown>;
    const out: Partial<Schedule> & { clearBudget?: boolean; clearHold?: boolean } = {};
    const has = (k: string) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

    if (mode === 'create' || has('name')) {
      const name = typeof o.name === 'string' ? o.name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
      if (!name) throw bad('Give the schedule a name.');
      if (name.length > 80) throw bad('Keep the name under 80 characters.');
      out.name = name;
    }
    if (mode === 'create' || has('agentId')) {
      const id = typeof o.agentId === 'string' ? o.agentId.trim() : '';
      if (!id || !deps.registry.get(id)) throw bad('Pick an agent that exists.');
      out.agentId = id;
    }
    if (mode === 'create' || has('prompt') || has('taskId')) {
      const prompt = typeof o.prompt === 'string' ? o.prompt.trim() : '';
      const taskId = typeof o.taskId === 'string' ? o.taskId.trim() : '';
      if (prompt && taskId) throw bad('Choose either the words to give the agent or a task to run, not both.');
      if (taskId) {
        if (!deps.tasks.get(taskId)) throw bad('That task does not exist. Pick one from the task list.');
        out.target = { kind: 'task', taskId };
      } else {
        if (!prompt) throw bad('Say what the agent should do each time, or pick a task to run.');
        if (prompt.length > MAX_PROMPT) throw bad(`Keep the instructions under ${MAX_PROMPT.toLocaleString('en-AU')} characters.`);
        out.target = { kind: 'prompt', prompt };
      }
    }
    if (mode === 'create' || has('cadence')) {
      const c = checkCadence(o.cadence);
      if (!c.ok) throw bad(c.error);
      out.cadence = c.value;
    }
    if (has('enabled')) {
      if (typeof o.enabled !== 'boolean') throw bad('Enabled must be true or false.');
      out.enabled = o.enabled;
    }
    if (has('budgetUsd') || (mode === 'update' && o.budgetUsd === null)) {
      if (o.budgetUsd === null) out.clearBudget = true;
      else {
        const n = Number(o.budgetUsd);
        if (!Number.isFinite(n) || n < 0.01 || n > 1000) throw bad('Keep the spending limit for one run between $0.01 and $1,000.');
        out.budgetUsd = Math.round(n * 100) / 100;
      }
    }
    if (has('holdTask') || (mode === 'update' && o.holdTask === null)) {
      if (o.holdTask === null) out.clearHold = true;
      else if (!plain(o.holdTask)) throw bad('Say which category and assignee the task gets, or turn it off.');
      else {
        const hold: { category?: string; assignee?: string } = {};
        const cat = typeof o.holdTask.category === 'string' ? o.holdTask.category.trim() : '';
        if (cat) {
          const opt = findOptionByRef(deps.settings().taskCategories, cat);
          if (!opt) throw bad('That category is not in your category list.');
          hold.category = opt.id;
        }
        const who = typeof o.holdTask.assignee === 'string' ? o.holdTask.assignee.replace(/\s+/g, ' ').trim() : '';
        if (who) {
          if (who.length > 60) throw bad('Keep the assignee name under 60 characters.');
          hold.assignee = who;
        }
        out.holdTask = hold;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- the built-in briefing

  async function updateBriefing(input: unknown): Promise<ScheduleView> {
    if (!plain(input)) throw bad('Send the schedule as a JSON object.');
    const keys = Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined);
    if (keys.some((k) => k !== 'cadence')) throw bad('The morning briefing is built in. You can change its time and days; to pause it, turn Autopilot off.');
    const c = checkCadence((input as Record<string, unknown>).cadence);
    if (!c.ok) throw bad(c.error);
    if (c.value.kind !== 'daily') throw bad('The morning briefing runs daily. Choose its time and the days it runs on.');
    // Sunday is stored the way the Settings page stores it, as 0 (its save drops a 7), so a later save in Settings keeps it.
    await deps.updateSettings({ triageTime: c.value.time, workDays: [...new Set(c.value.days.map((d) => (d === 7 ? 0 : d)))].sort((a, b) => a - b) });
    audit.record('schedule.updated', currentActor(), `Changed the morning briefing to ${cadenceWords(c.value).toLowerCase()}.`, { schedule: BRIEFING_ID }, { fields: ['cadence'] });
    publish();
    return briefingView();
  }

  // ---------------------------------------------------------------- start a run

  const dayLabel = (d: Date): string => d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: tz });

  /** Schedules being started right now: a tick and a "Start anyway" in the same moment must not start the same slot twice. */
  const starting = new Set<string>();
  async function begin(s: Schedule, why: 'due' | 'now', slot?: Date, limit?: 'override' | 'checked'): Promise<void> {
    if (starting.has(s.id)) {
      if (why === 'now') throw new HttpError(409, 'This schedule is starting right now. Give it a moment.');
      return;
    }
    starting.add(s.id);
    try {
      await beginOnce(s, why, slot, limit);
    } finally {
      starting.delete(s.id);
    }
  }
  async function beginOnce(s: Schedule, why: 'due' | 'now', slot?: Date, limit?: 'override' | 'checked'): Promise<void> {
    const now = clock();
    // Recorded before the run starts, so a crash or a failed write cannot start the same slot again after a restart.
    if (slot) {
      s.handledSlot = slot.toISOString();
      s.startingSlot = slot.toISOString(); // settled by mark() once the start is answered, or at the next start-up after a crash
      await save().catch(() => undefined);
    }
    const mark = (status: ScheduleStatus, note?: string, runId?: string): void => {
      s.lastRun = now.toISOString();
      s.lastStatus = status;
      if (note) s.lastNote = note;
      else delete s.lastNote;
      if (runId) s.lastRunId = runId;
      delete s.heldSlot;
      delete s.startingSlot;
      if (slot) s.handledSlot = slot.toISOString();
    };
    try {
      const agent = deps.registry.get(s.agentId);
      if (!agent) throw new Error('The agent for this schedule no longer exists. Pick another agent.');
      let prompt: string;
      let title = s.name;
      let taskId: string | undefined;
      if (s.target.kind === 'task') {
        const t = deps.tasks.get(s.target.taskId);
        if (!t) throw new Error('The task this schedule runs no longer exists.');
        prompt = [t.title, t.description].filter(Boolean).join('\n\n');
        title = t.title;
        taskId = t.id;
      } else {
        prompt = s.target.prompt;
        if (s.holdTask) {
          const made = await deps.tasks.create({
            title: `${s.name} (${dayLabel(now)})`,
            description: `Made by the schedule "${s.name}". The result comes back here.`,
            ...(s.holdTask.category ? { category: s.holdTask.category } : {}),
            ...(s.holdTask.assignee ? { assignees: [s.holdTask.assignee] } : {}),
            agentId: s.agentId,
          });
          taskId = made.id;
        }
      }
      const run = await deps.runner.start({
        agentId: s.agentId,
        prompt,
        title,
        // Text the owner wrote into a schedule is still handled as a run Dashed started on its own: the origin sets the trust rules.
        origin: 'autopilot',
        ...(taskId ? { taskId } : {}),
        ...(s.budgetUsd ? { maxBudgetUsd: s.budgetUsd } : {}),
        // The owner said "Start anyway" or "Run now": the runner must not hold this run for the limit again.
        ...(limit === 'override' ? { overrideLimit: true } : limit === 'checked' ? { limitChecked: true } : {}),
      });
      mark('started', undefined, run.id);
      audit.record('schedule.ran', currentActor(), `Schedule "${s.name}" ran${why === 'now' ? ' (Run now)' : ''}.`, { schedule: s.id, run: run.id, agent: s.agentId, ...(taskId ? { task: taskId } : {}) }, { why, status: 'started' });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      mark('failed', `Could not start: ${reason}`);
      audit.record('schedule.ran', currentActor(), `Schedule "${s.name}" could not start.`, { schedule: s.id }, { why, status: 'failed', reason });
      bus.emit({ t: 'toast', level: 'warn', text: `The schedule "${s.name}" could not start. ${reason}` });
      log.warn(`Schedule "${s.name}" could not start`, reason);
      if (why === 'now') {
        await save().catch(() => undefined);
        publish();
        throw err instanceof HttpError ? err : new HttpError(409, reason);
      }
    }
    await save().catch(() => undefined);
    publish();
  }

  // ---------------------------------------------------------------- the tick

  async function tick(): Promise<void> {
    if (ticking) return;
    const st = deps.settings();
    if (!st.autopilot || !hasDoneRole(st.taskStatuses)) return;
    if (deps.lockFile) {
      haveLock = claimSchedulerLock(deps.lockFile); // every tick: the owner's call refreshes the lock
      if (!haveLock) {
        if (!lockWarned) log.warn('Another Dashed on this data folder runs the schedules, so this one does not.');
        lockWarned = true;
        return;
      }
      lockWarned = false;
    }
    ticking = true;
    try {
      const now = clock();
      let changed = false;
      for (const s of [...items]) {
        if (!s.enabled) continue;
        // A time written while the clock was ahead is put right, so the schedule does not wait for real time to catch up.
        if (ms(s.since) > now.getTime()) (s.since = now.toISOString()), (changed = true);
        if (ms(s.handledSlot) > now.getTime()) delete s.handledSlot;
        const d = slotDecision({ cadence: s.cadence, now, since: s.since, handledSlot: s.handledSlot, autopilotOnAt: st.autopilotOnAt, held: !!s.heldSlot, tz });
        if (d.action === 'none') continue;
        if (d.action === 'ignore') {
          s.handledSlot = d.slot.toISOString();
          if (s.heldSlot) {
            // Held, then Autopilot was switched off and on again: switching on catches nothing up, so the held run is let go
            // (and its Held item with it). Without this the slot stays held and is ignored again on every tick.
            delete s.heldSlot;
            s.lastStatus = 'skipped';
            s.lastNote = 'Skipped: Autopilot was switched off and on again while this run was held, so it was let go.';
            deps.holds?.released(s.id);
            audit.record('schedule.ran', 'autopilot', `Schedule "${s.name}" was skipped: Autopilot was switched off and on again while it was held.`, { schedule: s.id }, { status: 'skipped', slot: d.slot.toISOString() });
          }
          changed = true;
          continue;
        }
        if (d.action === 'skip') {
          s.handledSlot = d.slot.toISOString();
          s.lastStatus = 'skipped';
          s.lastNote = d.why;
          changed = true;
          audit.record('schedule.ran', 'autopilot', `Schedule "${s.name}" was skipped: it was due too long ago.`, { schedule: s.id }, { status: 'skipped', slot: d.slot.toISOString() });
          continue;
        }
        // Still working on the last run: never start a second one on top of it.
        const last = s.lastRunId ? deps.runner.get(s.lastRunId) : undefined;
        if (last && isOpenRun(last)) {
          s.handledSlot = d.slot.toISOString();
          s.lastStatus = 'skipped';
          s.lastNote = 'Skipped: the last run was still going.';
          changed = true;
          continue;
        }
        // The task's last result is waiting for your review: a new run would replace it unseen (server/results.ts).
        if (s.target.kind === 'task' && deps.tasks.get(s.target.taskId)?.result?.state === 'ready') {
          s.handledSlot = d.slot.toISOString();
          s.lastStatus = 'skipped';
          s.lastNote = 'Skipped: the last result for this task is waiting for your review.';
          changed = true;
          continue;
        }
        const check = canStart('autopilot', s.agentId);
        if (!check.ok) {
          const first = !s.heldSlot;
          if (first) {
            audit.record('schedule.ran', 'autopilot', `Schedule "${s.name}" is held: ${check.reason}.`, { schedule: s.id }, { status: 'held' });
          }
          s.heldSlot = d.slot.toISOString();
          s.lastStatus = 'held';
          s.lastNote = `Held: ${check.reason}. ${heldAdvice(check)}`;
          changed = true;
          if (first) deps.holds?.held({ id: s.id, name: s.name, agentId: s.agentId }, check);
          continue;
        }
        deps.holds?.released(s.id);
        await begin(s, 'due', d.slot);
        changed = false; // begin() saved and published
      }
      if (changed) saveQuietly();
    } finally {
      ticking = false;
    }
  }

  // ---------------------------------------------------------------- when a scheduled run ends

  deps.runner.onFinished((run) => {
    const s = items.find((x) => x.lastRunId === run.id);
    if (!s) return;
    // A keep-working session that has reported its goal done is resting, not finished: it counts as done.
    if (run.status === 'idle' && run.goalDoneAt) settle(s, { status: 'done' });
    else if (['done', 'failed', 'stopped', 'interrupted'].includes(run.status)) settle(s, run);
    else return;
    saveQuietly();
  });

  // ---------------------------------------------------------------- public

  return {
    list,

    async create(input) {
      if (items.length >= MAX_SCHEDULES) throw bad(`You can have at most ${MAX_SCHEDULES} schedules. Delete one you no longer use first.`);
      const f = checkInput(input, 'create');
      const now = clock().toISOString();
      const s: Schedule = {
        id: newScheduleId(),
        name: f.name as string,
        agentId: f.agentId as string,
        target: f.target as Schedule['target'],
        cadence: f.cadence as Cadence,
        enabled: f.enabled ?? true,
        ...(f.budgetUsd ? { budgetUsd: f.budgetUsd } : {}),
        ...(f.holdTask ? { holdTask: f.holdTask } : {}),
        createdAt: now,
        since: now,
      };
      const before = items;
      items = [...items, s];
      try {
        await save();
      } catch (err) {
        items = before;
        throw err;
      }
      audit.record('schedule.created', currentActor(), `Created schedule "${s.name}": ${cadenceWords(s.cadence).toLowerCase()}.`, { schedule: s.id, agent: s.agentId });
      publish();
      return viewOf(s);
    },

    async update(id, input) {
      if (id === BRIEFING_ID) return updateBriefing(input);
      const s = find(id);
      const f = checkInput(input, 'update');
      const before = JSON.stringify(items);
      const wasOn = s.enabled;
      const fields: string[] = [];
      if (f.name !== undefined && f.name !== s.name) (s.name = f.name), fields.push('name');
      if (f.agentId !== undefined && f.agentId !== s.agentId) (s.agentId = f.agentId), fields.push('agent');
      if (f.target !== undefined) (s.target = f.target), fields.push('what to do');
      if (f.cadence !== undefined && JSON.stringify(f.cadence) !== JSON.stringify(s.cadence)) {
        s.cadence = f.cadence;
        fields.push('when');
      }
      if (f.enabled !== undefined && f.enabled !== s.enabled) (s.enabled = f.enabled), fields.push(f.enabled ? 'switched on' : 'switched off');
      if (f.clearBudget) {
        delete s.budgetUsd;
        fields.push('spending limit');
      } else if (f.budgetUsd !== undefined && f.budgetUsd !== s.budgetUsd) (s.budgetUsd = f.budgetUsd), fields.push('spending limit');
      if (f.clearHold) {
        delete s.holdTask;
        fields.push('task for the result');
      } else if (f.holdTask !== undefined) (s.holdTask = f.holdTask), fields.push('task for the result');
      // Switching on, or changing when it runs, never runs anything at once: nothing due before now is caught up.
      if ((s.enabled && !wasOn) || fields.includes('when')) {
        s.since = clock().toISOString();
        delete s.heldSlot;
      }
      if (!s.enabled || fields.includes('when')) deps.holds?.released(s.id);
      if (!s.enabled) delete s.heldSlot;
      try {
        await save();
      } catch (err) {
        items = (JSON.parse(before) as Schedule[]).map((x) => ({ ...x }));
        throw err;
      }
      if (fields.length) audit.record('schedule.updated', currentActor(), `Changed schedule "${s.name}" (${fields.join(', ')}).`, { schedule: s.id }, { fields });
      publish();
      return viewOf(s);
    },

    async remove(id) {
      if (id === BRIEFING_ID) throw new HttpError(409, 'The morning briefing is built in and cannot be deleted. Turn Autopilot off to pause it.');
      const s = find(id);
      deps.holds?.released(id);
      const before = items;
      items = items.filter((x) => x.id !== id);
      try {
        await save();
      } catch (err) {
        items = before;
        throw err;
      }
      audit.record('schedule.deleted', currentActor(), `Deleted schedule "${s.name}".`, { schedule: s.id });
      publish();
    },

    async runNow(id, opts) {
      if (id === BRIEFING_ID) {
        await deps.runBriefing();
        audit.record('schedule.ran', currentActor(), 'The morning briefing ran (Run now).', { schedule: BRIEFING_ID }, { why: 'now', status: 'done' });
        publish();
        return briefingView();
      }
      const s = find(id);
      const last = s.lastRunId ? deps.runner.get(s.lastRunId) : undefined;
      if (last && isOpenRun(last)) throw new HttpError(409, 'The last run of this schedule is still going. Wait for it to finish first.');
      const check = canStart('manual', s.agentId);
      if (!check.ok) {
        if (!opts?.startAnyway) throw new HttpError(409, `${check.ask} Start anyway?`, 'over-limit');
        audit.record('limit.overridden', currentActor(), `Started "${s.name}" anyway: ${check.reason}.`, { schedule: s.id, agent: s.agentId }, { kind: check.kind });
      }
      // Over a limit and told to go on: no limit applies. Otherwise the check above was the one that counts, so the runner does not ask again as "automated" work (quiet hours).
      await begin(s, 'now', undefined, !check.ok ? 'override' : 'checked');
      return viewOf(s);
    },

    async startHeld(id) {
      const s = items.find((x) => x.id === id);
      if (!s || !s.heldSlot) return false;
      const slot = new Date(s.heldSlot);
      const last = s.lastRunId ? deps.runner.get(s.lastRunId) : undefined;
      if (last && isOpenRun(last)) return false;
      audit.record('limit.overridden', currentActor(), `Started the held schedule "${s.name}" anyway.`, { schedule: s.id, agent: s.agentId });
      deps.holds?.released(id);
      await begin(s, 'due', slot, 'override');
      return true;
    },

    tick,
  };
}

/** Why scheduled work is not running by itself, in a sentence, or undefined when it is. */
export function schedulesPausedReason(st: Pick<Settings, 'autopilot' | 'taskStatuses'>): string | undefined {
  if (!st.autopilot) return 'Autopilot is off, so no schedule runs by itself. Switch it on in Settings.';
  if (!hasDoneRole(st.taskStatuses)) return AUTOPILOT_PAUSED;
  return undefined;
}
