// Spending limits, the plan guard and quiet hours, applied before any run starts.
//
// Work the person starts (the run composer, a task's Run button, Send back, a follow-up, a session) asks first: over a limit the
// server answers 409 with the question ("This goes over your daily limit of $25. Start anyway?") and the detail "over-limit";
// the page asks, and a "Start anyway" is sent again with startAnyway: true and written to the audit log.
// Work Dashed starts on its own (Autopilot, chains, the Chief of Staff and the request desk, and every schedule) is HELD: it
// stays queued, a "Held" item appears in Needs you, and it starts by itself the moment the limit allows (the day or month
// rolls over, quiet hours end, the plan window resets, or the limit is raised). "Start anyway" on the item starts it at once.
import fs from 'node:fs';
import path from 'node:path';
import { currentActor } from './audit.ts';
import type { AuditKind } from './audit.ts';
import type { BaseDeps, Registry, Runner, StartRunInput } from './contracts.ts';
import { HttpError } from './http.ts';
import { addCost, evaluateStart, heldAdvice, heldTitle, ledgerFromRuns, ledgerReadable, ledgerSummary, ledgerRange, readLedger, startKind, type SpendLedger, type SpendSummary, type StartCheck } from '../shared/limits.ts';
import { systemZone } from '../shared/cadence.ts';
import type { NeedItem, RunOrigin } from '../shared/types.ts';

export interface LimitsDeps extends BaseDeps {
  runner: Pick<Runner, 'list' | 'claudeStatus' | 'raiseNeed' | 'needs' | 'decide' | 'onNeedDecided' | 'startAnyway' | 'get'> & { kick?: () => void };
  registry: Pick<Registry, 'get'>;
  audit: { record(kind: AuditKind, actor: string, summary: string, ids?: Record<string, string | number>, data?: Record<string, unknown>): void };
  /** "Start anyway" on a held schedule. */
  startHeldSchedule: (scheduleId: string) => Promise<boolean>;
  now?: () => Date;
  tz?: string;
  /** For tests: how long after a change the ledger is saved, and the pauses before a failed save is tried again. */
  saveMs?: number;
  retryMs?: number[];
}

export interface Limits {
  /** May this start go ahead now? `origin` decides whether it is held (Dashed's own starts) or asked about (the person's). */
  check(origin: RunOrigin, agentId?: string): StartCheck;
  /** For the runner: the same question for a queued first turn. */
  gate(input: StartRunInput): StartCheck;
  /** Work the person starts. Throws 409 "over-limit" when a limit is in the way and startAnyway is not true; audits a "Start anyway". */
  gateOwner(agentId: string | undefined, startAnyway: unknown): void;
  /** Today and this month, for the spend meter and for tests. */
  spend(): SpendSummary;
  /** The same ledger over whole local days from the day of `from` to the day before `to` (the weekly report's cost). */
  spendBetween(from: Date, to: Date): { total: number; byAgent: Record<string, number> };
  /** Dollars left of the daily and monthly allowance (and the agent's own daily limit) before one run starts; undefined when none is set. */
  allowance(agentId?: string): number | undefined;
  /** The runner held a run. */
  onHold(run: { id: string; agentId: string; title: string }, check: Extract<StartCheck, { ok: false }>): void;
  /** The runner let a held run go. */
  onRelease(run: { id: string }): void;
  /** A schedule's due run is held, or let go. */
  holdSchedule(s: { id: string; name: string; agentId: string }, check: Extract<StartCheck, { ok: false }>): void;
  releaseSchedule(scheduleId: string): void;
  /** A held run was dropped at start because its agent no longer exists: its Needs you item is settled and the audit trail says so. */
  onDrop(run: { id: string; agentId: string; title: string }): void;
  /** Once a minute: held work is looked at again (a day or a quiet period may have ended). */
  tick(): void;
  /** Writes the spending ledger now (shutdown). */
  stop(): Promise<void>;
}

export function createLimits(deps: LimitsDeps): Limits {
  const { runner, registry, audit, log } = deps;
  const clock = deps.now ?? (() => new Date());
  const tz = deps.tz ?? systemZone();

  // What was spent is kept in its own file, by day: the list of runs is pruned, and a long session that spends today belongs to today.
  const LEDGER = 'spend-ledger';
  const savedLedger = deps.store.read<unknown>(LEDGER, null);
  // A file that parses but is not a ledger is as unusable as one that does not parse (the store has already moved that one aside): the
  // ledger is rebuilt from the runs, and the odd file is kept next to it under a new name, as the store keeps one it cannot read.
  const usable = savedLedger !== null && ledgerReadable(savedLedger);
  if (savedLedger !== null && !usable) keepUnusable();
  const ledger: SpendLedger = usable ? readLedger(savedLedger) : ledgerFromRuns(runner.list(), tz);
  function keepUnusable(): void {
    try {
      const file = path.join(deps.store.dir, `${LEDGER}.json`);
      if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      log.warn('The spending ledger was not readable, so it was rebuilt from the runs. The old file was kept.');
    } catch (err) {
      log.warn('Could not keep the unreadable spending ledger', err instanceof Error ? err.message : String(err));
    }
  }
  // A save is a moment after the change. One that fails is tried again (the whole ledger is written each time, so a retry never
  // rests on a lost change), a little later each time, until it works; shutdown writes it at once.
  const RETRY_MS = deps.retryMs ?? [5_000, 15_000, 60_000];
  const SAVE_MS = deps.saveMs ?? 2000;
  let saveTimer: NodeJS.Timeout | undefined;
  let failures = 0;
  let dirty = false;
  let writing: Promise<void> = Promise.resolve();
  const writeNow = (): Promise<void> => {
    dirty = false;
    writing = writing.then(() =>
      deps.store.write(LEDGER, ledger).then(
        () => void (failures = 0),
        (err) => {
          dirty = true;
          failures++;
          log.warn('Could not save the spending ledger', err instanceof Error ? err.message : String(err));
        },
      ),
    );
    return writing;
  };
  const arm = (ms: number): void => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void writeNow().then(() => {
        if (dirty) arm(RETRY_MS[Math.min(failures - 1, RETRY_MS.length - 1)] ?? 60_000);
      });
    }, ms);
    saveTimer.unref?.();
  };
  const saveLedger = (): void => {
    dirty = true;
    arm(failures ? (RETRY_MS[Math.min(failures - 1, RETRY_MS.length - 1)] ?? 60_000) : SAVE_MS);
  };
  const book = (r: { id: string; agentId: string; costUsd?: number }): void => {
    if (addCost(ledger, r.id, r.agentId, r.costUsd, clock(), tz)) saveLedger();
  };
  if (!savedLedger) saveLedger();

  const spend = (): SpendSummary => {
    for (const r of runner.list()) book(r); // whatever grew since the last look is counted today
    return ledgerSummary(ledger, clock(), tz);
  };

  function check(origin: RunOrigin, agentId?: string): StartCheck {
    const agent = agentId ? registry.get(agentId) : undefined;
    return evaluateStart({
      limits: deps.settings().limits,
      kind: startKind(origin),
      at: clock(),
      tz,
      spend: spend(),
      ...(agentId ? { agentId } : {}),
      ...(agent ? { agentName: agent.name } : {}),
      ...(agent?.dailyLimitUsd !== undefined ? { agentDailyUsd: agent.dailyLimitUsd } : {}),
      plan: runner.claudeStatus(),
    });
  }

  const pendingHeld = (match: (n: NeedItem) => boolean): NeedItem[] => runner.needs().filter((n) => n.kind === 'held' && n.status === 'pending' && match(n));
  const quietly = (p: Promise<unknown>): void => {
    p.catch((err) => log.warn('A held item could not be settled', err instanceof Error ? err.message : String(err)));
  };

  function raise(c: Extract<StartCheck, { ok: false }>, fields: { agentId: string; runId?: string; scheduleId?: string; detail: string }): void {
    runner.raiseNeed({
      kind: 'held',
      title: heldTitle(c),
      reason: heldAdvice(c),
      detail: fields.detail,
      risk: 'low',
      agentId: fields.agentId,
      ...(fields.runId ? { runId: fields.runId } : {}),
      hold: { ...(fields.runId ? { runId: fields.runId } : {}), ...(fields.scheduleId ? { scheduleId: fields.scheduleId } : {}) },
    });
  }

  const dropping = new Set<string>();
  const self: Limits = {
    check,
    gate: (input) => check(input.origin, input.agentId),
    spend,
    spendBetween(from, to) {
      for (const r of runner.list()) book(r);
      return ledgerRange(ledger, from, to, tz);
    },

    allowance(agentId) {
      const l = deps.settings().limits;
      const s = spend();
      const left: number[] = [];
      if (l.dailyUsd !== undefined) left.push(l.dailyUsd - s.today);
      if (l.monthlyUsd !== undefined) left.push(l.monthlyUsd - s.month);
      const a = agentId ? registry.get(agentId)?.dailyLimitUsd : undefined;
      if (a !== undefined && agentId) left.push(a - (s.byAgentToday[agentId] ?? 0));
      return left.length ? Math.max(0, Math.round(Math.min(...left) * 100) / 100) : undefined;
    },

    gateOwner(agentId, startAnyway) {
      const c = check('manual', agentId);
      if (c.ok) return;
      if (startAnyway !== true) throw new HttpError(409, `${c.ask} Start anyway?`, 'over-limit');
      audit.record('limit.overridden', currentActor(), `Started a run anyway: ${c.reason}.`, agentId ? { agent: agentId } : undefined, { kind: c.kind });
    },

    onHold(run, c) {
      if (pendingHeld((n) => n.hold?.runId === run.id).length) return; // after a restart the item is still there
      const name = registry.get(run.agentId)?.name ?? run.agentId;
      raise(c, { agentId: run.agentId, runId: run.id, detail: `The run "${run.title}" by ${name} will start by itself when the limit allows.` });
      audit.record('limit.held', 'system', `A run by ${name} was held: ${c.reason}.`, { run: run.id, agent: run.agentId }, { kind: c.kind });
    },

    onDrop(run) {
      dropping.add(run.id);
      const name = registry.get(run.agentId)?.name ?? run.agentId;
      for (const n of pendingHeld((x) => x.hold?.runId === run.id)) quietly(runner.decide(n.id, 'dismiss', 'The agent was deleted while Dashed was closed, so this run was dropped.'));
      audit.record('limit.dropped', 'system', `A held run "${run.title}" was dropped because its agent (${name}) no longer exists.`, { run: run.id, agent: run.agentId });
    },

    onRelease(run) {
      for (const n of pendingHeld((x) => x.hold?.runId === run.id)) quietly(runner.decide(n.id, 'dismiss', 'It started when the limit allowed.'));
    },

    holdSchedule(s, c) {
      if (pendingHeld((n) => n.hold?.scheduleId === s.id).length) return;
      raise(c, { agentId: s.agentId, scheduleId: s.id, detail: `The schedule "${s.name}" will run by itself when the limit allows. It is held, not skipped.` });
      audit.record('limit.held', 'system', `The schedule "${s.name}" was held: ${c.reason}.`, { schedule: s.id, agent: s.agentId }, { kind: c.kind });
    },

    releaseSchedule(scheduleId) {
      for (const n of pendingHeld((x) => x.hold?.scheduleId === scheduleId)) quietly(runner.decide(n.id, 'dismiss', 'It ran when the limit allowed.'));
    },

    async stop() {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = undefined;
      for (const r of runner.list()) book(r); // the last turns that ended while Dashed was closing
      await writeNow();
      await writing;
    },

    tick() {
      // The runner looks at its queue only when something changes; a day, a month or a quiet period ending is such a change.
      // Held runs count too: a held run whose item was set aside with "Keep waiting" must still start by itself.
      if (pendingHeld(() => true).length || runner.list().some((r) => r.status === 'queued' && r.currentStep?.startsWith('Held: '))) runner.kick?.();
    },
  };

  // A held run that was stopped (or ended some other way) no longer needs its item.
  deps.bus.on((e) => {
    if (e.t === 'run') book(e.run);
    if (e.t !== 'run' || e.run.status === 'queued' || dropping.has(e.run.id)) return;
    for (const n of pendingHeld((x) => x.hold?.runId === e.run.id)) quietly(runner.decide(n.id, 'dismiss', 'The run is no longer waiting.'));
  });

  // "Start anyway" on a held item.
  runner.onNeedDecided(async (need, decision) => {
    if (need.kind !== 'held' || (decision !== 'start' && decision !== 'allow')) return;
    if (need.hold?.runId) {
      if (runner.startAnyway?.(need.hold.runId)) {
        const run = runner.get(need.hold.runId);
        audit.record('limit.overridden', currentActor(), `Started a held run anyway${run ? ` (${run.title})` : ''}.`, { run: need.hold.runId, ...(need.agentId ? { agent: need.agentId } : {}) });
      }
    } else if (need.hold?.scheduleId) {
      await deps.startHeldSchedule(need.hold.scheduleId);
    }
  });

  return self;
}
