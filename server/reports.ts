// The weekly report (F4): what the agents did in the last seven days, worked out from the audit log and the run records.
// Made every Monday at 8:00 by default (editable in Settings > Limits), or at once with "Make the report now". The last 52 are kept.
// A report made on schedule is never made at the moment the feature is first switched on, and a week that was missed while
// Dashed was closed is caught up only when it ended in the last seven days.
import type { Audit, AuditKind } from './audit.ts';
import { currentActor } from './audit.ts';
import type { BaseDeps, Registry, Runner } from './contracts.ts';
import { HttpError } from './http.ts';
import { latestSlot, systemZone, type Cadence } from '../shared/cadence.ts';
import { dayKey } from '../shared/limits.ts';
import { buildReport, reportNumbers, type WeeklyReport } from '../shared/reports.ts';
import type { AlertFact, AlertEvent } from '../shared/alerts.ts';

const STORE = 'reports';
export const KEEP_REPORTS = 52;
/** On-request copies are kept apart from the weekly ones, so they never push weekly history out. A second one on the same day replaces the first. */
export const KEEP_MANUAL = 5;
const WEEK_MS = 7 * 24 * 3_600_000;

interface State {
  version: 1;
  items: WeeklyReport[];
  /** The newest weekly slot that has been dealt with (made, or too old to make). */
  handledSlot?: string;
}

export interface ReportsDeps extends BaseDeps {
  audit: Pick<Audit, 'read'> & { record(kind: AuditKind, actor: string, summary: string, ids?: Record<string, string | number>, data?: Record<string, unknown>): void };
  runner: Pick<Runner, 'list'>;
  registry: Pick<Registry, 'list'>;
  /** The weekly report is sent through the alerts (F3) when that event is on: numbers only. */
  alerts?: { notify(event: AlertEvent, fact?: AlertFact): Promise<void> };
  /** The spending ledger over whole days: the report's cost comes from here so it always agrees with the Spending card. */
  spendBetween?: (from: Date, to: Date) => { total: number; byAgent: Record<string, number> };
  now?: () => Date;
  tz?: string;
}

export interface Reports {
  list(): WeeklyReport[];
  /** "Make the report now": the seven days up to this moment. */
  make(): Promise<WeeklyReport>;
  /** Once a minute: makes the Monday report when its time has come. */
  tick(): Promise<void>;
}

export function createReports(deps: ReportsDeps): Reports {
  const { store, log, audit } = deps;
  const clock = deps.now ?? (() => new Date());
  const tz = deps.tz ?? systemZone();
  const raw = store.read<Partial<State> | null>(STORE, null);
  let state: State = {
    version: 1,
    items: Array.isArray(raw?.items) ? (raw.items as WeeklyReport[]).filter((r) => r && typeof r.id === 'string' && typeof r.to === 'string').slice(0, KEEP_REPORTS) : [],
    ...(typeof raw?.handledSlot === 'string' ? { handledSlot: raw.handledSlot } : {}),
  };
  let busy: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = busy.then(fn, fn);
    busy = p.catch(() => undefined);
    return p;
  };

  const save = async (next: State): Promise<void> => {
    const prev = state;
    state = next;
    try {
      await store.write(STORE, state);
    } catch (err) {
      state = prev;
      throw err;
    }
  };

  const cadence = (): Cadence => {
    const r = deps.settings().limits.report;
    return { kind: 'weekly', time: r.time, day: r.day };
  };

  async function build(from: Date, to: Date, kind: 'weekly' | 'manual'): Promise<WeeklyReport> {
    const events = await audit.read({ from: from.toISOString(), to: to.toISOString(), all: true });
    const report = buildReport({
      events,
      runs: deps.runner.list(),
      agents: deps.registry.list(),
      statuses: deps.settings().taskStatuses,
      from,
      to,
      kind,
      madeAt: clock(),
    });
    if (deps.spendBetween) {
      const led = deps.spendBetween(from, to);
      report.costUsd = Math.round(led.total * 100) / 100;
      for (const row of report.byAgent) row.costUsd = Math.round((led.byAgent[row.agentId] ?? 0) * 100) / 100;
      report.costBasis = 'ledger';
    }
    const sameDay = (r: WeeklyReport): boolean => r.kind === 'manual' && dayKey(new Date(r.to), tz) === dayKey(to, tz);
    const rest = state.items.filter((r) => r.id !== report.id && !(kind === 'manual' && sameDay(r)));
    const byNewest = (a: WeeklyReport, b: WeeklyReport): number => b.to.localeCompare(a.to) || b.madeAt.localeCompare(a.madeAt);
    const all = [report, ...rest];
    const items = [...all.filter((r) => r.kind !== 'manual').sort(byNewest).slice(0, KEEP_REPORTS), ...all.filter((r) => r.kind === 'manual').sort(byNewest).slice(0, KEEP_MANUAL)].sort(byNewest);
    await save({ ...state, items });
    audit.record('report.made', kind === 'weekly' ? 'system' : currentActor('you'), `Made the ${kind === 'weekly' ? 'weekly' : 'on-request'} report: ${report.runs} runs.`, { report: report.id }, { kind, runs: report.runs });
    if (deps.alerts) {
      try {
        await deps.alerts.notify('report', { event: 'report', numbers: reportNumbers(report) });
      } catch (err) {
        log.warn('The report alert could not be sent', err instanceof Error ? err.message : String(err));
      }
    }
    return report;
  }

  return {
    list: () => state.items,

    make: () =>
      exclusive(async () => {
        const to = clock();
        return build(new Date(to.getTime() - WEEK_MS), to, 'manual').catch((err) => {
          throw err instanceof HttpError ? err : new HttpError(500, 'The report could not be saved. Try again in a moment.');
        });
      }),

    tick: () =>
      exclusive(async () => {
        if (!deps.settings().limits.report.on) return;
        const now = clock();
        const c = cadence();
        const slot = latestSlot(c, now, tz);
        if (!slot) return;
        const iso = slot.toISOString();
        if (!state.handledSlot) {
          // First time: never report on a week that ended before the feature was switched on.
          await save({ ...state, handledSlot: iso });
          return;
        }
        if (iso <= state.handledSlot) return;
        const recent = now.getTime() - slot.getTime() <= WEEK_MS;
        await save({ ...state, handledSlot: iso });
        if (recent) {
          const from = latestSlot(c, new Date(slot.getTime() - 1), tz) ?? new Date(slot.getTime() - WEEK_MS);
          await build(from, slot, 'weekly');
        }
      }).catch((err) => log.warn('The weekly report could not be made', err instanceof Error ? err.message : String(err))),
  };
}
