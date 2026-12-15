// The weekly report: what the agents did in a week, worked out from the audit log and the run records. A pure function, so the
// numbers can be proved from a fixture log, and the server and the web app (the Markdown download) share one description.
// Everything here is a count, a duration or an estimate: no task titles, no request text, nothing a person typed.
import { systemZone } from './cadence.ts';
import { usd } from './limits.ts';
import { findStatusByRef } from './tasks.ts';
import type { TaskStatusDef } from './types.ts';

export interface ReportAgentRow {
  agentId: string;
  name: string;
  runs: number;
  clean: number;
  failed: number;
  /** Time the agent spent working, in milliseconds. */
  ms: number;
  costUsd: number;
}
export interface WeeklyReport {
  id: string;
  /** The week covered: from (included) to (excluded). */
  from: string;
  to: string;
  madeAt: string;
  /** 'weekly' made on its day; 'manual' from the Make the report now button. */
  kind: 'weekly' | 'manual';
  runs: number;
  clean: number;
  failed: number;
  /** Runs that were stopped or interrupted. */
  other: number;
  agentMs: number;
  tokens: number;
  /** API-equivalent estimate in dollars (not a bill). */
  costUsd: number;
  /** 'ledger' when the cost is the Spending card's own numbers over whole days. */
  costBasis?: 'ledger';
  byAgent: ReportAgentRow[];
  tasksFinished: number;
  accepted: number;
  sentBack: number;
  approvalsGiven: number;
  held: number;
}

export interface ReportEvent {
  ts: string;
  kind: string;
  actor?: string;
  ids?: Record<string, string | number>;
  data?: Record<string, unknown>;
}
export interface ReportInput {
  events: readonly ReportEvent[];
  /** The run records, for token counts (the audit log has no tokens). */
  runs: readonly { id: string; tokens?: { input: number; output: number; cacheRead: number; cacheWrite?: number } }[];
  agents: readonly { id: string; name: string }[];
  statuses: readonly TaskStatusDef[];
  from: Date;
  to: Date;
  kind: 'weekly' | 'manual';
  madeAt?: Date;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The week's numbers. Events outside [from, to) are ignored. */
export function buildReport(i: ReportInput): WeeklyReport {
  const from = i.from.getTime();
  const to = i.to.getTime();
  const names = new Map(i.agents.map((a) => [a.id, a.name]));
  const rows = new Map<string, ReportAgentRow>();
  const row = (id: string): ReportAgentRow => {
    let r = rows.get(id);
    if (!r) {
      r = { agentId: id, name: names.get(id) ?? id, runs: 0, clean: 0, failed: 0, ms: 0, costUsd: 0 };
      rows.set(id, r);
    }
    return r;
  };
  const out: WeeklyReport = {
    id: `rep-${to}`,
    from: i.from.toISOString(),
    to: i.to.toISOString(),
    madeAt: (i.madeAt ?? new Date()).toISOString(),
    kind: i.kind,
    runs: 0,
    clean: 0,
    failed: 0,
    other: 0,
    agentMs: 0,
    tokens: 0,
    costUsd: 0,
    byAgent: [],
    tasksFinished: 0,
    accepted: 0,
    sentBack: 0,
    approvalsGiven: 0,
    held: 0,
  };
  const finishedRuns = new Set<string>();
  const heldKeys = new Set<string>();
  const tokenFromAudit = new Set<string>();
  const doneTasks = new Set<string>();
  for (const e of i.events) {
    const t = Date.parse(e.ts);
    if (!Number.isFinite(t) || t < from || t >= to) continue;
    const d = e.data ?? {};
    switch (e.kind) {
      case 'run.finished': {
        const run = e.ids?.run !== undefined ? String(e.ids.run) : undefined;
        if (run) {
          if (finishedRuns.has(run)) break;
          finishedRuns.add(run);
        }
        const r = row(String(e.ids?.agent ?? e.actor ?? 'unknown'));
        r.runs++;
        out.runs++;
        if (d.status === 'done') (r.clean++, out.clean++);
        else if (d.status === 'failed') (r.failed++, out.failed++);
        else out.other++;
        if (run && num(d.tokens)) {
          out.tokens += num(d.tokens); // from the audit trail: the list of runs is pruned, the trail is not
          tokenFromAudit.add(run);
        }
        r.ms += num(d.durationMs);
        r.costUsd += num(d.costUsd);
        out.agentMs += num(d.durationMs);
        out.costUsd += num(d.costUsd);
        break;
      }
      case 'task.updated': {
        const s = typeof d.status === 'string' ? findStatusByRef(i.statuses, d.status) : undefined;
        if (s && s.role === 'done' && e.ids?.task !== undefined) doneTasks.add(String(e.ids.task));
        break;
      }
      case 'result.accepted':
        out.accepted++;
        break;
      case 'result.sent-back':
        out.sentBack++;
        break;
      case 'approval.decided':
        if (d.decision === 'allowed' && d.kind !== 'review' && d.kind !== 'held') out.approvalsGiven++;
        break;
      case 'limit.held': {
        // One run (or one schedule) held again and again is one hold.
        const key = e.ids?.run !== undefined ? `run:${e.ids.run}` : e.ids?.schedule !== undefined ? `schedule:${e.ids.schedule}:${e.ts.slice(0, 10)}` : `at:${e.ts}`;
        if (!heldKeys.has(key)) {
          heldKeys.add(key);
          out.held++;
        }
        break;
      }
    }
  }
  out.tasksFinished = doneTasks.size;
  for (const r of i.runs) {
    if (!finishedRuns.has(r.id) || !r.tokens || tokenFromAudit.has(r.id)) continue;
    out.tokens += num(r.tokens.input) + num(r.tokens.output) + num(r.tokens.cacheRead) + num(r.tokens.cacheWrite);
  }
  out.costUsd = Math.round(out.costUsd * 100) / 100;
  out.byAgent = [...rows.values()].map((r) => ({ ...r, costUsd: Math.round(r.costUsd * 100) / 100 })).sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name));
  return out;
}

// ---------------------------------------------------------------- words

/** "45 min" under an hour, otherwise "12.5 h". */
export function hoursText(ms: number): string {
  if (ms < 60_000) return ms > 0 ? 'under a minute' : '0 min';
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${(Math.round(ms / 360_000) / 10).toString()} h`;
}
export function tokensText(n: number): string {
  if (n < 10_000) return n.toLocaleString('en-AU');
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The week as words: "8 Dec to 15 Dec 2026". The end day is the last day included. */
export function weekWords(r: Pick<WeeklyReport, 'from' | 'to'>, tz: string = systemZone()): string {
  const f = new Date(r.from);
  const last = new Date(Date.parse(r.to) - 1);
  const day = (d: Date, year: boolean) => d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: tz });
  return `${day(f, false)} to ${day(last, true)}`;
}

/** The headline numbers, for an alert: numbers only. */
export function reportNumbers(r: WeeklyReport): string {
  const parts = [plural(r.runs, 'run') + (r.failed ? ` (${r.failed} failed)` : ''), `about ${usd(r.costUsd)}`, plural(r.tasksFinished, 'task') + ' moved to done'];
  return `This week: ${parts.join(', ')}.`;
}

/** The report as a Markdown page, for the download. */
export function reportMarkdown(r: WeeklyReport, tz: string = systemZone()): string {
  const lines = [
    `# Dashed weekly report`,
    '',
    `Week of ${weekWords(r, tz)}.`,
    '',
    '| What | This week |',
    '| --- | --- |',
    `| Agent time | ${hoursText(r.agentMs)} |`,
    `| Tokens | ${r.tokens ? tokensText(r.tokens) : 'Not recorded'} |`,
    `| Estimated cost | ${usd(r.costUsd)} (an estimate, not a bill${r.costBasis ? ', counted by whole days like the Spending card' : ''}) |`,
    `| Runs | ${r.runs} (${r.clean} clean, ${r.failed} failed${r.other ? `, ${r.other} stopped` : ''}) |`,
    `| Tasks moved to done in Dashed | ${r.tasksFinished} |`,
    `| Results accepted | ${r.accepted} |`,
    `| Results sent back | ${r.sentBack} |`,
    `| Approvals given | ${r.approvalsGiven} |`,
    `| Runs held by a limit | ${r.held} |`,
    '',
    '## Runs by agent',
    '',
  ];
  if (!r.byAgent.length) lines.push('No agent finished a run this week.');
  else {
    lines.push('| Agent | Runs | Clean | Failed | Time | Estimated cost |', '| --- | --- | --- | --- | --- | --- |');
    for (const a of r.byAgent) lines.push(`| ${a.name.replace(/\|/g, '/')} | ${a.runs} | ${a.clean} | ${a.failed} | ${hoursText(a.ms)} | ${usd(a.costUsd)} |`);
  }
  lines.push('', `Made on ${new Date(r.madeAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz })}.`, '');
  return lines.join('\n');
}
