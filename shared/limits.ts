// Spending limits, plan guard and quiet hours: the rules for "may a run start now?". Pure functions, shared by the server (which
// holds or refuses the start) and the web app (the Settings page checks a value before it is saved, and Home's spend meter
// is drawn from the same sums), so what the page shows is never different from what the server decides.
//
// All money here is the API-equivalent estimate the runs report (an estimate, not a bill), in dollars. "Today" is the
// computer's local day; "this month" is the local calendar month. Both start from nothing at local midnight and on the 1st.
import { fmtTime, localToUtc, parseTime, systemZone, zonedParts } from './cadence.ts';
import type { Checked } from './tasks.ts';
import type { RunOrigin } from './types.ts';

// ---------------------------------------------------------------- the settings

export interface QuietHours {
  on: boolean;
  /** HH:MM local time the quiet period starts. */
  from: string;
  /** HH:MM local time it ends (the next morning when this is not later than `from`). */
  to: string;
  /** The days (1 = Monday ... 7 = Sunday) a quiet period starts on. */
  days: number[];
}
export interface PlanGuard {
  on: boolean;
  /** Pause new runs at or above this percent of the 5-hour or the weekly limit. */
  pct: number;
}
export interface ReportSettings {
  on: boolean;
  /** 1 = Monday ... 7 = Sunday. */
  day: number;
  time: string;
}
export interface LimitsSettings {
  /** Most to spend in one local day, in dollars. Absent for no limit. */
  dailyUsd?: number;
  /** Most to spend in one local month. Absent for no limit. */
  monthlyUsd?: number;
  planGuard: PlanGuard;
  quiet: QuietHours;
  report: ReportSettings;
}

export const DEFAULT_LIMITS: LimitsSettings = {
  planGuard: { on: true, pct: 90 },
  quiet: { on: false, from: '18:00', to: '08:00', days: [1, 2, 3, 4, 5, 6, 7] },
  report: { on: true, day: 1, time: '08:00' },
};
export const MAX_LIMIT_USD = 100_000;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function days(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((d) => (Number(d) === 0 ? 7 : Number(d))))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b);
}
function money(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= MAX_LIMIT_USD ? Math.round(n * 100) / 100 : undefined;
}

/** What is on disk, made safe: a missing or damaged part falls back to its default, so a bad file never blocks the app. */
export function readLimits(saved: unknown): LimitsSettings {
  const o = plain(saved) ? saved : {};
  const out: LimitsSettings = { planGuard: { ...DEFAULT_LIMITS.planGuard }, quiet: { ...DEFAULT_LIMITS.quiet, days: [...DEFAULT_LIMITS.quiet.days] }, report: { ...DEFAULT_LIMITS.report } };
  const d = money(o.dailyUsd);
  if (d !== undefined) out.dailyUsd = d;
  const m = money(o.monthlyUsd);
  if (m !== undefined) out.monthlyUsd = m;
  if (plain(o.planGuard)) {
    if (typeof o.planGuard.on === 'boolean') out.planGuard.on = o.planGuard.on;
    const pct = Math.round(Number(o.planGuard.pct));
    if (Number.isFinite(pct) && pct >= 50 && pct <= 100) out.planGuard.pct = pct;
  }
  if (plain(o.quiet)) {
    if (typeof o.quiet.on === 'boolean') out.quiet.on = o.quiet.on;
    const f = parseTime(o.quiet.from);
    const t = parseTime(o.quiet.to);
    if (f !== undefined) out.quiet.from = fmtTime(f);
    if (t !== undefined) out.quiet.to = fmtTime(t);
    const dd = days(o.quiet.days);
    if (dd.length) out.quiet.days = dd;
    if (out.quiet.from === out.quiet.to) out.quiet.to = DEFAULT_LIMITS.quiet.to;
  }
  if (plain(o.report)) {
    if (typeof o.report.on === 'boolean') out.report.on = o.report.on;
    const day = Number(o.report.day);
    if (Number.isInteger(day) && day >= 1 && day <= 7) out.report.day = day;
    const t = parseTime(o.report.time);
    if (t !== undefined) out.report.time = fmtTime(t);
  }
  return out;
}

/**
 * The limits from a client, checked as a whole against the ones now in force. A field that is absent keeps its value; a
 * limit sent as null or an empty string is cleared. Errors are plain sentences, the first problem found.
 */
export function checkLimits(input: unknown, prev: LimitsSettings): Checked<LimitsSettings> {
  if (!plain(input)) return fail('Send the limits as a JSON object.');
  const out: LimitsSettings = { ...readLimits(prev) };
  const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
  for (const [key, label] of [['dailyUsd', 'daily'], ['monthlyUsd', 'monthly']] as const) {
    if (!has(input, key)) continue;
    const v = input[key];
    if (v === null || v === '') delete out[key];
    else {
      const n = money(v);
      if (n === undefined) return fail(`Give the ${label} limit as an amount above zero, up to $${MAX_LIMIT_USD.toLocaleString('en-AU')}, or leave it empty for no limit.`);
      out[key] = n;
    }
  }
  if (out.dailyUsd !== undefined && out.monthlyUsd !== undefined && out.monthlyUsd < out.dailyUsd) return fail('The monthly limit cannot be smaller than the daily limit.');
  if (has(input, 'planGuard')) {
    const g = input.planGuard;
    if (!plain(g)) return fail('Say whether to pause new runs near your plan limit, and at what percent.');
    const pg = { ...out.planGuard };
    if (has(g, 'on')) {
      if (typeof g.on !== 'boolean') return fail('Switch the plan guard on or off.');
      pg.on = g.on;
    }
    if (has(g, 'pct')) {
      const pct = Number(g.pct);
      if (!Number.isInteger(pct) || pct < 50 || pct > 100) return fail('Use a whole percent from 50 to 100 for the plan guard.');
      pg.pct = pct;
    }
    out.planGuard = pg;
  }
  if (has(input, 'quiet')) {
    const q = input.quiet;
    if (!plain(q)) return fail('Say when quiet hours start and end.');
    const qh: QuietHours = { ...out.quiet, days: [...out.quiet.days] };
    if (has(q, 'on')) {
      if (typeof q.on !== 'boolean') return fail('Switch quiet hours on or off.');
      qh.on = q.on;
    }
    for (const k of ['from', 'to'] as const) {
      if (!has(q, k)) continue;
      const t = parseTime(q[k]);
      if (t === undefined) return fail('Give quiet hours as times such as 18:00 and 08:00.');
      qh[k] = fmtTime(t);
    }
    if (has(q, 'days')) {
      const dd = days(q.days);
      if (!dd.length) return fail('Pick at least one day for quiet hours.');
      qh.days = dd;
    }
    if (qh.on && qh.from === qh.to) return fail('Quiet hours cannot start and end at the same time.');
    out.quiet = qh;
  }
  if (has(input, 'report')) {
    const r = input.report;
    if (!plain(r)) return fail('Say when the weekly report is made.');
    const rp = { ...out.report };
    if (has(r, 'on')) {
      if (typeof r.on !== 'boolean') return fail('Switch the weekly report on or off.');
      rp.on = r.on;
    }
    if (has(r, 'day')) {
      const d = Number(r.day);
      if (!Number.isInteger(d) || d < 1 || d > 7) return fail('Pick a day of the week for the report.');
      rp.day = d;
    }
    if (has(r, 'time')) {
      const t = parseTime(r.time);
      if (t === undefined) return fail('Give the report time as a time such as 08:00.');
      rp.time = fmtTime(t);
    }
    out.report = rp;
  }
  return { ok: true, value: out };
}

/** Checked limits as the Settings page sends them. checkLimits leaves a cleared amount out, and the server keeps an amount
 *  that is not sent, so a cleared daily or monthly limit goes as null, which removes it. */
export function limitsForSave(value: LimitsSettings): Omit<LimitsSettings, 'dailyUsd' | 'monthlyUsd'> & { dailyUsd: number | null; monthlyUsd: number | null } {
  return { ...value, dailyUsd: value.dailyUsd ?? null, monthlyUsd: value.monthlyUsd ?? null };
}

// ---------------------------------------------------------------- the clock

const addDays = (y: number, m: number, d: number, n: number) => {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

/** Local midnight that starts the day `at` falls on. */
export function dayStart(at: Date, tz: string = systemZone()): Date {
  const p = zonedParts(at.getTime(), tz);
  return new Date(localToUtc(p.y, p.m, p.d, 0, tz));
}
export function nextDayStart(at: Date, tz: string = systemZone()): Date {
  const p = zonedParts(at.getTime(), tz);
  const n = addDays(p.y, p.m, p.d, 1);
  return new Date(localToUtc(n.y, n.m, n.d, 0, tz));
}
/** Local midnight on the 1st of the month `at` falls in. */
export function monthStart(at: Date, tz: string = systemZone()): Date {
  const p = zonedParts(at.getTime(), tz);
  return new Date(localToUtc(p.y, p.m, 1, 0, tz));
}
export function nextMonthStart(at: Date, tz: string = systemZone()): Date {
  const p = zonedParts(at.getTime(), tz);
  const n = new Date(Date.UTC(p.y, p.m, 1));
  return new Date(localToUtc(n.getUTCFullYear(), n.getUTCMonth() + 1, 1, 0, tz));
}

// ---------------------------------------------------------------- quiet hours

export interface QuietState {
  quiet: boolean;
  /** When the quiet period now in force ends. */
  until?: Date;
}

/** Is it quiet right now? A period that crosses midnight belongs to the day it started on. */
export function quietState(q: QuietHours, at: Date, tz: string = systemZone()): QuietState {
  if (!q.on) return { quiet: false };
  const from = parseTime(q.from);
  const to = parseTime(q.to);
  if (from === undefined || to === undefined || from === to) return { quiet: false };
  const t = at.getTime();
  const p = zonedParts(t, tz);
  for (const back of [0, 1]) {
    const day = addDays(p.y, p.m, p.d, -back);
    const weekday = ((new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay() + 6) % 7) + 1;
    if (!q.days.includes(weekday)) continue;
    const start = localToUtc(day.y, day.m, day.d, from, tz);
    const endDay = to > from ? day : addDays(day.y, day.m, day.d, 1);
    const end = localToUtc(endDay.y, endDay.m, endDay.d, to, tz);
    if (t >= start && t < end) return { quiet: true, until: new Date(end) };
  }
  return { quiet: false };
}

// ---------------------------------------------------------------- spending

/** The parts of a run the sums need. */
export interface SpendRun {
  agentId: string;
  createdAt: string;
  costUsd?: number;
}
export interface SpendSummary {
  today: number;
  month: number;
  byAgentToday: Record<string, number>;
}

/** What has been spent today and this month, by the day a run was started. Runs with no cost reported count as nothing. */
export function spendSummary(runs: readonly SpendRun[], at: Date, tz: string = systemZone()): SpendSummary {
  const dayFrom = dayStart(at, tz).getTime();
  const monthFrom = monthStart(at, tz).getTime();
  const now = at.getTime();
  const out: SpendSummary = { today: 0, month: 0, byAgentToday: {} };
  for (const r of runs) {
    const c = r.costUsd;
    if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
    const t = Date.parse(r.createdAt);
    if (!Number.isFinite(t) || t < monthFrom || t > now) continue;
    out.month += c;
    if (t >= dayFrom) {
      out.today += c;
      out.byAgentToday[r.agentId] = (out.byAgentToday[r.agentId] ?? 0) + c;
    }
  }
  return out;
}


// ---------------------------------------------------------------- the spending ledger

/**
 * What was spent, by local day, kept apart from the list of runs (which is pruned). Each time a run's cost grows, the growth is
 * added to the day it happened on, so a session opened yesterday that spends today counts toward today.
 */
export interface SpendLedger {
  /** "2026-12-15" -> what was spent that local day. */
  days: Record<string, { total: number; byAgent: Record<string, number> }>;
  /** The cost last counted for each run, so only the growth is added. Oldest first; the newest 3000 are kept. */
  seen: Record<string, number>;
}
export const emptyLedger = (): SpendLedger => ({ days: {}, seen: {} });
const SEEN_KEEP = 3000;
const DAYS_KEEP = 70;

/** The local calendar day, "2026-12-15". */
export function dayKey(at: Date, tz: string = systemZone()): string {
  const p = zonedParts(at.getTime(), tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** Whether what was read from disk has the shape of a ledger at all (a file of the wrong kind is rebuilt from the runs, not read as an empty one). */
export function ledgerReadable(saved: unknown): boolean {
  return plain(saved) && plain(saved.days) && plain(saved.seen);
}

/** What is on disk, made safe. */
export function readLedger(saved: unknown): SpendLedger {
  const out = emptyLedger();
  if (!plain(saved)) return out;
  if (plain(saved.days)) {
    for (const [k, v] of Object.entries(saved.days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !plain(v)) continue;
      const total = Number(v.total);
      if (!Number.isFinite(total) || total < 0) continue;
      const byAgent: Record<string, number> = {};
      if (plain(v.byAgent)) for (const [a, c] of Object.entries(v.byAgent)) if (typeof c === 'number' && Number.isFinite(c) && c > 0) byAgent[a] = c;
      out.days[k] = { total, byAgent };
    }
  }
  if (plain(saved.seen)) for (const [k, v] of Object.entries(saved.seen)) if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out.seen[k] = v;
  return out;
}

/** Counts the growth of a run's cost on the day `at`. Returns true when the ledger changed. A cost that went down is ignored. */
export function addCost(ledger: SpendLedger, runId: string, agentId: string, cost: number | undefined, at: Date, tz: string = systemZone()): boolean {
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost <= 0) return false;
  const before = ledger.seen[runId] ?? 0;
  const delta = cost - before;
  if (delta <= 1e-9) return false;
  delete ledger.seen[runId]; // re-added last, so the order stays oldest first
  ledger.seen[runId] = cost;
  const key = dayKey(at, tz);
  const day = (ledger.days[key] ??= { total: 0, byAgent: {} });
  day.total += delta;
  day.byAgent[agentId] = (day.byAgent[agentId] ?? 0) + delta;
  const ids = Object.keys(ledger.seen);
  if (ids.length > SEEN_KEEP) for (const id of ids.slice(0, ids.length - SEEN_KEEP)) delete ledger.seen[id];
  const keys = Object.keys(ledger.days).sort();
  if (keys.length > DAYS_KEEP) for (const k of keys.slice(0, keys.length - DAYS_KEEP)) delete ledger.days[k];
  return true;
}

/** Today and this month from the ledger. */
export function ledgerSummary(ledger: SpendLedger, at: Date, tz: string = systemZone()): SpendSummary {
  const today = dayKey(at, tz);
  const month = today.slice(0, 7);
  const out: SpendSummary = { today: 0, month: 0, byAgentToday: {} };
  for (const [k, v] of Object.entries(ledger.days)) {
    if (k.slice(0, 7) === month && k <= today) out.month += v.total;
    if (k === today) {
      out.today = v.total;
      out.byAgentToday = { ...v.byAgent };
    }
  }
  return out;
}

/**
 * What the ledger holds for the local days from the day of `from` to the day before `to` (whole days, the same days and the same
 * numbers the Spending card uses). The weekly report takes its cost from here, so the two always agree. The day of `to` is left
 * out: a week from Monday 08:00 to the next Monday 08:00 covers Monday to Sunday (7 days), and the end Monday is counted once,
 * in the next week's report.
 */
export function ledgerRange(ledger: SpendLedger, from: Date, to: Date, tz: string = systemZone()): { total: number; byAgent: Record<string, number> } {
  const a = dayKey(from, tz);
  const b = dayKey(to, tz);
  const out = { total: 0, byAgent: {} as Record<string, number> };
  for (const [k, v] of Object.entries(ledger.days)) {
    if (k < a || k >= b) continue;
    out.total += v.total;
    for (const [id, n] of Object.entries(v.byAgent)) out.byAgent[id] = (out.byAgent[id] ?? 0) + n;
  }
  return out;
}

/** A ledger started from runs that already exist, each booked on the day it was created (the best that is known). */
export function ledgerFromRuns(runs: readonly (SpendRun & { id: string })[], tz: string = systemZone()): SpendLedger {
  const out = emptyLedger();
  for (const r of runs) addCost(out, r.id, r.agentId, r.costUsd, new Date(r.createdAt), tz);
  return out;
}

export function usd(n: number): string {
  const r = Math.round(n * 100) / 100;
  return `$${r.toLocaleString('en-AU', { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

// ---------------------------------------------------------------- the plan guard

export interface PlanReading {
  limits?: Partial<Record<string, { status: string; utilization?: number; resetsAt?: string }>>;
  usage?: { available?: boolean };
}
export interface PlanBlock {
  window: 'five_hour' | 'seven_day';
  pct: number;
  resetsAt?: string;
}
const WINDOW_WORDS = { five_hour: '5-hour', seven_day: 'weekly' } as const;

/**
 * Is the Claude plan at or above the percent on its 5-hour or weekly window? Only a reading that has not reset counts; a
 * sign-in the plan limits do not apply to never blocks anything.
 */
export function planBlock(plan: PlanReading | undefined, pct: number, at: Date): PlanBlock | undefined {
  if (!plan || plan.usage?.available === false) return undefined;
  let worst: PlanBlock | undefined;
  for (const window of ['five_hour', 'seven_day'] as const) {
    const l = plan.limits?.[window];
    if (!l) continue;
    const reset = l.resetsAt ? Date.parse(l.resetsAt) : NaN;
    if (Number.isFinite(reset) && reset <= at.getTime()) continue; // it has started again from nothing
    const used = l.status === 'rejected' ? 100 : l.utilization;
    if (used === undefined || used < pct) continue;
    if (!worst || used > worst.pct) worst = { window, pct: used, ...(l.resetsAt ? { resetsAt: l.resetsAt } : {}) };
  }
  return worst;
}

// ---------------------------------------------------------------- may a run start?

export type LimitKind = 'daily' | 'monthly' | 'agent' | 'plan' | 'quiet';
export type StartCheck =
  | { ok: true }
  | {
      ok: false;
      kind: LimitKind;
      /** A clause that follows "Held:", such as "the daily limit of $25 is reached". */
      reason: string;
      /** What waiting means: "wait until tomorrow". */
      wait: string;
      /** What a manual start is asked: "This goes over your daily limit of $25." */
      ask: string;
      /** The earliest time the answer may change. */
      until?: string;
    };

export type StartKind = 'manual' | 'automated';
/** Runs Dashed starts on its own are held when a limit applies; everything the person starts asks first. */
export const AUTOMATED_ORIGINS: readonly RunOrigin[] = ['autopilot', 'chain', 'chief'];
export const startKind = (origin: RunOrigin): StartKind => (AUTOMATED_ORIGINS.includes(origin) ? 'automated' : 'manual');

export interface StartInput {
  limits: LimitsSettings;
  kind: StartKind;
  at: Date;
  tz?: string;
  spend: SpendSummary;
  agentId?: string;
  agentName?: string;
  agentDailyUsd?: number;
  plan?: PlanReading;
}

/** A limit is reached when what is left rounds to nothing at the cent, the same rounding the runner uses for what one run may spend, so "allowed to start" never means "an allowance of $0.00". */
const spentUp = (limit: number, spent: number): boolean => Math.round((limit - spent) * 100) <= 0;

/** The first rule that stops a start, or ok. Quiet hours hold only starts Dashed makes on its own. */
export function evaluateStart(i: StartInput): StartCheck {
  const tz = i.tz ?? systemZone();
  const { limits } = i;
  if (i.kind === 'automated') {
    const q = quietState(limits.quiet, i.at, tz);
    if (q.quiet && q.until) {
      const end = fmtTime(zonedParts(q.until.getTime(), tz).h * 60 + zonedParts(q.until.getTime(), tz).mi);
      return { ok: false, kind: 'quiet', reason: `it is quiet hours until ${end}`, wait: `wait until quiet hours end at ${end}`, ask: `It is quiet hours until ${end}.`, until: q.until.toISOString() };
    }
  }
  if (limits.dailyUsd !== undefined && spentUp(limits.dailyUsd, i.spend.today)) {
    const n = usd(limits.dailyUsd);
    return { ok: false, kind: 'daily', reason: `the daily limit of ${n} is reached`, wait: 'wait until tomorrow', ask: `This goes over your daily limit of ${n}.`, until: nextDayStart(i.at, tz).toISOString() };
  }
  if (limits.monthlyUsd !== undefined && spentUp(limits.monthlyUsd, i.spend.month)) {
    const n = usd(limits.monthlyUsd);
    return { ok: false, kind: 'monthly', reason: `the monthly limit of ${n} is reached`, wait: 'wait until next month', ask: `This goes over your monthly limit of ${n}.`, until: nextMonthStart(i.at, tz).toISOString() };
  }
  if (i.agentId && i.agentDailyUsd !== undefined && spentUp(i.agentDailyUsd, i.spend.byAgentToday[i.agentId] ?? 0)) {
    const n = usd(i.agentDailyUsd);
    const who = i.agentName || 'This agent';
    return { ok: false, kind: 'agent', reason: `${who}'s daily limit of ${n} is reached`, wait: 'wait until tomorrow', ask: `This goes over ${who}'s daily limit of ${n}.`, until: nextDayStart(i.at, tz).toISOString() };
  }
  if (limits.planGuard.on) {
    const b = planBlock(i.plan, limits.planGuard.pct, i.at);
    if (b) {
      const used = `${Math.round(b.pct)}%`;
      return {
        ok: false,
        kind: 'plan',
        reason: `your Claude plan is at ${used} of its ${WINDOW_WORDS[b.window]} limit`,
        wait: 'wait until it resets',
        ask: `Your Claude plan is at ${used} of its ${WINDOW_WORDS[b.window]} limit.`,
        ...(b.resetsAt ? { until: b.resetsAt } : {}),
      };
    }
  }
  return { ok: true };
}

/** The Needs you words for a held run: the title says why, the reason says what can be done. */
export const heldTitle = (c: Extract<StartCheck, { ok: false }>): string => `Held: ${c.reason}.`;
export const heldAdvice = (c: Extract<StartCheck, { ok: false }>): string => `Start anyway or ${c.wait}.`;

/** Spend against a limit as a fraction from 0 to 1 (capped), or undefined with no limit. */
export const fractionOf = (spent: number, limit: number | undefined): number | undefined => (limit && limit > 0 ? Math.min(1, spent / limit) : undefined);

export const ALL_WEEKDAYS = ALL_DAYS;
