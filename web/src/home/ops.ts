// Home, the operations room: every figure on Home comes from these pure selectors over
// the data Dashed already has (runs, agents, needs, requests, jobs). Nothing here reads the clock or the DOM by itself,
// so each one is unit-tested (tests/ops-home.test.ts). Day and hour boundaries are the browser's local clock, which on
// The owner's computer is local; the four o'clock check and the snooze use local explicitly (shared/snooze.ts).
import type { AgentDef, DispatchJob, EmployeeRequest, NeedItem, Risk, Run } from '../../../shared/types.ts';
import { isSnoozed, zoneParts } from '../../../shared/snooze.ts';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** Local midnight of the day that holds `ms`. */
export function dayStartMs(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const parse = (iso?: string): number => (iso ? Date.parse(iso) : Number.NaN);

/** When a run finished: its end time, or its start plus its duration. NaN while it is open. */
export function finishedAt(r: Pick<Run, 'endedAt' | 'createdAt' | 'startedAt' | 'durationMs'>): number {
  const end = parse(r.endedAt);
  if (Number.isFinite(end)) return end;
  const start = parse(r.startedAt ?? r.createdAt);
  return typeof r.durationMs === 'number' && Number.isFinite(start) ? start + r.durationMs : Number.NaN;
}

const FAILED = new Set<Run['status']>(['failed', 'interrupted']);
const isDone = (r: Pick<Run, 'status'>) => r.status === 'done';
const isFailed = (r: Pick<Run, 'status'>) => FAILED.has(r.status);
const BUSY = new Set<Run['status']>(['queued', 'starting', 'working', 'waiting']);

// ---------------------------------------------------------------- the hero

export interface Headline {
  /** Runs that finished cleanly today, so far. */
  doneToday: number;
  /** Runs that finished cleanly yesterday by this time of day. */
  doneYesterdaySoFar: number;
  /** All of yesterday's clean finishes (the goal bar's "yesterday" marker). */
  doneYesterday: number;
  failedToday: number;
  /** Agents with something running right now. */
  workingNow: number;
  /** Time agents spent on work today, finished runs plus the running part of open ones (ms). */
  agentMsToday: number;
  /** Estimated spend today (API-equivalent), or null when no run today reported a cost. */
  costToday: number | null;
  /** Clean finishes over all finishes today, 0 to 1, or null when nothing finished. */
  successToday: number | null;
}

export function headline(runs: readonly Run[], now: number): Headline {
  const today = dayStartMs(now);
  const yStart = dayStartMs(today - 1);
  const cutoff = yStart + (now - today);
  let doneToday = 0;
  let doneYesterdaySoFar = 0;
  let doneYesterday = 0;
  let failedToday = 0;
  let agentMsToday = 0;
  let cost = 0;
  let costed = 0;
  const working = new Set<string>();
  for (const r of runs) {
    if (BUSY.has(r.status) && r.status !== 'queued') working.add(r.agentId);
    const end = finishedAt(r);
    const start = parse(r.startedAt ?? r.createdAt);
    if (Number.isFinite(end)) {
      if (end >= today && end <= now) {
        if (isDone(r)) doneToday += 1;
        else if (isFailed(r)) failedToday += 1;
        if (Number.isFinite(start)) agentMsToday += Math.max(0, end - Math.max(start, today));
      } else if (end >= yStart && end < today && isDone(r)) {
        doneYesterday += 1;
        if (end <= cutoff) doneYesterdaySoFar += 1;
      }
    } else if (BUSY.has(r.status) && r.status !== 'queued' && Number.isFinite(start)) {
      agentMsToday += Math.max(0, now - Math.max(start, today));
    }
    const created = parse(r.createdAt);
    if (created >= today && created <= now && typeof r.costUsd === 'number' && Number.isFinite(r.costUsd)) {
      cost += r.costUsd;
      costed += 1;
    }
  }
  const finished = doneToday + failedToday;
  return {
    doneToday,
    doneYesterdaySoFar,
    doneYesterday,
    failedToday,
    workingNow: working.size,
    agentMsToday,
    costToday: costed ? cost : null,
    successToday: finished ? doneToday / finished : null,
  };
}

/** Clean finishes per hour of the day, today and yesterday (24 buckets each). Today's buckets after now stay null. */
export function hourly(runs: readonly Pick<Run, 'status' | 'endedAt' | 'createdAt' | 'startedAt' | 'durationMs'>[], now: number): { today: (number | null)[]; yesterday: number[]; hourNow: number } {
  const today = dayStartMs(now);
  const yStart = dayStartMs(today - 1);
  const hourNow = new Date(now).getHours();
  const t: (number | null)[] = Array.from({ length: 24 }, (_, h) => (h <= hourNow ? 0 : null));
  const y: number[] = Array.from({ length: 24 }, () => 0);
  for (const r of runs) {
    if (!isDone(r)) continue;
    const end = finishedAt(r);
    if (!Number.isFinite(end)) continue;
    if (end >= today && end <= now) {
      const h = new Date(end).getHours();
      t[h] = (t[h] ?? 0) + 1;
    } else if (end >= yStart && end < today) {
      y[new Date(end).getHours()] += 1;
    }
  }
  return { today: t, yesterday: y, hourNow };
}

/** Home's one summary row: finished today, the same time yesterday, failures, the clean share and the slim hour bars. */
export interface HomeSummary {
  done: number;
  yesterdaySoFar: number;
  failed: number;
  /** Clean finishes over all finishes today, or null when nothing finished. */
  clean: number | null;
  hours: { today: (number | null)[]; yesterday: number[]; hourNow: number };
}

export function homeSummary(runs: readonly Run[], now: number): HomeSummary {
  const h = headline(runs, now);
  return { done: h.doneToday, yesterdaySoFar: h.doneYesterdaySoFar, failed: h.failedToday, clean: h.successToday, hours: hourly(runs, now) };
}

/** One piece of the summary sentence: plain words are dim, figures are bright, and a figure may carry a state tone. */
export interface SentencePart {
  text: string;
  strong?: boolean;
  tone?: 'accent' | 'good' | 'bad' | 'needs';
  /** Where the faces of the agents who need you go (after "need you"). */
  faces?: boolean;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Home's summary as one plain sentence: what finished today against this time yesterday,
 * what failed, who is working and what needs the owner. Figures are marked strong so the page can set them bright.
 */
export function summarySentence(s: Pick<HomeSummary, 'done' | 'yesterdaySoFar' | 'failed'>, working: number, needs: number): SentencePart[] {
  const out: SentencePart[] = [];
  if (s.done === 0 && s.yesterdaySoFar === 0) out.push({ text: 'Quiet so far today' });
  else {
    out.push({ text: plural(s.done, 'run', 'runs'), strong: true, tone: 'accent' }, { text: ' finished today, ' });
    const d = s.done - s.yesterdaySoFar;
    if (d > 0) out.push({ text: `${d} more`, strong: true }, { text: ' than this time yesterday' });
    else if (d < 0) out.push({ text: `${-d} fewer`, strong: true }, { text: ' than this time yesterday' });
    else out.push({ text: 'as many as this time yesterday' });
  }
  if (s.failed) out.push({ text: ', ' }, { text: `${s.failed} failed`, strong: true, tone: 'bad' });
  // Who is working only when someone is (the studio below already shows a quiet team), and what needs the owner last, so its
  // faces end the line instead of a full stop floating after them.
  const tail: SentencePart[] = [];
  if (working) tail.push({ text: plural(working, 'agent', 'agents'), strong: true }, { text: ' working' });
  if (needs) {
    if (tail.length) tail.push({ text: ', ' });
    tail.push({ text: `${needs} ${needs === 1 ? 'needs' : 'need'} you`, strong: true, tone: 'needs', faces: true });
  }
  out.push({ text: tail.length ? '. ' : '.' }, ...tail);
  if (tail.length && !needs) out.push({ text: '.' });
  return out;
}

/** The newest run that finished cleanly by `now` (the agent behind the hero's "+1"), or undefined. */
export function newestDone<R extends Pick<Run, 'status' | 'endedAt' | 'createdAt' | 'startedAt' | 'durationMs' | 'agentId'>>(runs: readonly R[], now: number): R | undefined {
  let best: R | undefined;
  let at = -Infinity;
  for (const r of runs) {
    if (!isDone(r)) continue;
    const end = finishedAt(r);
    if (Number.isFinite(end) && end <= now && end > at) {
      at = end;
      best = r;
    }
  }
  return best;
}

/**
 * How a chart bar grows when its value changes, by transform only: the bar is redrawn at its new height and starts
 * scaled to its old height, then eases to 1. Returns the starting scale, or undefined when there is nothing to grow
 * from (first paint, no change, or no old bar).
 */
export function growFrom(before: number | undefined, after: number): number | undefined {
  if (before === undefined || !(after > 0) || !(before > 0) || Math.abs(before - after) < 1e-6) return undefined;
  return before / after;
}

/** Clean finishes per day for the last `days` days, oldest first (today last), with each day's start. */
export function daily(runs: readonly Pick<Run, 'status' | 'endedAt' | 'createdAt' | 'startedAt' | 'durationMs'>[], now: number, days = 7): { start: number; count: number }[] {
  const out = Array.from({ length: days }, (_, i) => {
    const d = new Date(dayStartMs(now));
    d.setDate(d.getDate() - (days - 1 - i));
    return { start: d.getTime(), count: 0 };
  });
  const first = out[0].start;
  for (const r of runs) {
    if (!isDone(r)) continue;
    const end = finishedAt(r);
    if (!Number.isFinite(end) || end < first || end > now) continue;
    const day = dayStartMs(end);
    const slot = out.find((o) => o.start === day);
    if (slot) slot.count += 1;
  }
  return out;
}

/** Where the goal bar's markers sit: yesterday's total and the goal, on a scale that fits all three. */
export function goalScale(done: number, goal: number, yesterday: number): { max: number; donePct: number; goalPct: number; yesterdayPct: number | null } {
  const max = Math.max(1, goal, done, yesterday);
  const pct = (n: number) => Math.min(100, (n / max) * 100);
  return { max, donePct: pct(done), goalPct: pct(goal), yesterdayPct: yesterday > 0 ? pct(yesterday) : null };
}

// ---------------------------------------------------------------- by agent

export interface AgentRow {
  agentId: string;
  name: string;
  color: string;
  icon?: string;
  runs: number;
  done: number;
  failed: number;
  /** Clean finishes over all finishes, or null when nothing finished. */
  success: number | null;
  avgMs: number | null;
  costUsd: number | null;
}

/** Runs of the last seven days (today included) per agent, busiest first; agents with no runs come last, by name. */
export function byAgent(runs: readonly Run[], agents: readonly Pick<AgentDef, 'id' | 'name' | 'color' | 'icon'>[], now: number, days = 7): AgentRow[] {
  const from = dayStartMs(now) - (days - 1) * DAY_MS;
  const rows = new Map<string, AgentRow & { timed: number; timeSum: number; costed: number }>();
  for (const a of agents) rows.set(a.id, { agentId: a.id, name: a.name, color: a.color, icon: a.icon, runs: 0, done: 0, failed: 0, success: null, avgMs: null, costUsd: null, timed: 0, timeSum: 0, costed: 0 });
  for (const r of runs) {
    const row = rows.get(r.agentId);
    const t = parse(r.createdAt);
    if (!row || !Number.isFinite(t) || t < from || t > now) continue;
    row.runs += 1;
    if (isDone(r)) row.done += 1;
    else if (isFailed(r)) row.failed += 1;
    if (r.endedAt && typeof r.durationMs === 'number') {
      row.timed += 1;
      row.timeSum += r.durationMs;
    }
    if (typeof r.costUsd === 'number' && Number.isFinite(r.costUsd)) {
      row.costed += 1;
      row.costUsd = (row.costUsd ?? 0) + r.costUsd;
    }
  }
  return [...rows.values()]
    .map(({ timed, timeSum, costed: _c, ...row }) => ({
      ...row,
      success: row.done + row.failed ? row.done / (row.done + row.failed) : null,
      avgMs: timed ? timeSum / timed : null,
    }))
    .sort((a, b) => b.runs - a.runs || b.done - a.done || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- the live feed

export type FeedKind = 'started' | 'finished' | 'failed' | 'stopped' | 'need' | 'decided' | 'request' | 'assigned';

export interface FeedItem {
  key: string;
  kind: FeedKind;
  at: number;
  agentId?: string;
  runId?: string;
  needId?: string;
  requestId?: number;
  /** The short text, plain words: "Booking flow: past dates roll to next year". */
  text: string;
  /** A second short line: the result, the reason, the person. */
  sub?: string;
}

const firstLine = (s?: string): string => (s ?? '').split(/\r?\n/)[0].replace(/\s+/g, ' ').trim().slice(0, 140);

/** Recent events, newest first: runs started and finished, items raised and decided, requests in, jobs handed out. */
export function feed(input: { runs: readonly Run[]; needs: readonly NeedItem[]; requests: readonly EmployeeRequest[]; jobs: readonly DispatchJob[]; now: number; limit?: number }): FeedItem[] {
  const { runs, needs, requests, jobs, now, limit = 40 } = input;
  const from = now - 2 * DAY_MS;
  const out: FeedItem[] = [];
  const push = (f: FeedItem) => {
    if (Number.isFinite(f.at) && f.at >= from && f.at <= now + 60_000) out.push(f);
  };
  for (const r of runs) {
    push({ key: `${r.id}:s`, kind: 'started', at: parse(r.startedAt ?? r.createdAt), agentId: r.agentId, runId: r.id, text: r.title });
    const end = finishedAt(r);
    if (Number.isFinite(end)) {
      const kind: FeedKind = isDone(r) ? 'finished' : isFailed(r) ? 'failed' : r.status === 'stopped' ? 'stopped' : 'finished';
      push({ key: `${r.id}:e`, kind, at: end, agentId: r.agentId, runId: r.id, text: r.title, sub: firstLine(kind === 'failed' ? r.error : r.summary) || undefined });
    }
  }
  for (const n of needs) {
    push({ key: `${n.id}:r`, kind: 'need', at: parse(n.createdAt), agentId: n.agentId, runId: n.runId, needId: n.id, text: n.title, sub: firstLine(n.reason) || undefined });
    if (n.decidedAt && n.status !== 'pending') {
      const word = n.status === 'allowed' ? 'Allowed' : n.status === 'denied' ? 'Denied' : n.status === 'expired' ? 'Expired' : 'Dismissed';
      push({ key: `${n.id}:d`, kind: 'decided', at: parse(n.decidedAt), agentId: n.agentId, runId: n.runId, needId: n.id, text: n.title, sub: word });
    }
  }
  for (const q of requests) push({ key: `rq${q.id}`, kind: 'request', at: parse(q.createdAt), agentId: q.agentId, requestId: q.id, text: `${q.ref}: ${q.title}`, sub: q.name ? `From ${q.name.split(' ')[0]}` : undefined });
  for (const j of jobs) push({ key: `${j.id}:a`, kind: 'assigned', at: parse(j.createdAt), agentId: j.agentId, runId: j.runId, text: j.title });
  return out.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key)).slice(0, limit);
}

// ---------------------------------------------------------------- needs you: the list and Next up

const RISK_RANK: Record<Risk, number> = { high: 0, medium: 1, low: 2 };

/** Pending items not snoozed, oldest first (the list order: the one that has waited longest leads). */
export function activeNeeds(needs: readonly NeedItem[], now: number): NeedItem[] {
  return needs.filter((n) => n.status === 'pending' && !isSnoozed(n, now)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** Pending items that are snoozed, soonest back first. */
export function snoozedNeeds(needs: readonly NeedItem[], now: number): NeedItem[] {
  return needs.filter((n) => n.status === 'pending' && isSnoozed(n, now)).sort((a, b) => (a.snoozedUntil ?? '').localeCompare(b.snoozedUntil ?? ''));
}

/**
 * The single most urgent item: one about to expire first (within the hour, soonest first), then by risk (high first),
 * then the one that has waited longest. Undefined when nothing is waiting.
 */
export function nextUp(needs: readonly NeedItem[], now: number): NeedItem | undefined {
  const list = activeNeeds(needs, now);
  const expiring = (n: NeedItem) => {
    const t = parse(n.expiresAt);
    return Number.isFinite(t) && t - now <= HOUR_MS ? t : Number.POSITIVE_INFINITY;
  };
  return [...list].sort((a, b) => expiring(a) - expiring(b) || RISK_RANK[a.risk] - RISK_RANK[b.risk] || a.createdAt.localeCompare(b.createdAt))[0];
}

/** How long an item has waited, in short words: "4 min", "2 h 10 min", "3 days". */
export function waited(iso: string, now: number): string {
  const ms = Math.max(0, now - parse(iso));
  if (!Number.isFinite(ms)) return '';
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day' : `${d} days`;
}

// ---------------------------------------------------------------- the end of the day

/** After four in the afternoon in local time the briefing card turns into the day's summary. */
export function isEndOfDay(now: number): boolean {
  return zoneParts(now).h >= 16;
}

export function endOfDay(runs: readonly Run[], needs: readonly NeedItem[], now: number): { finished: number; failed: number; waiting: number } {
  const h = headline(runs, now);
  return { finished: h.doneToday, failed: h.failedToday, waiting: needs.filter((n) => n.status === 'pending').length };
}

// ---------------------------------------------------------------- the tab title and the favicon badge

/** "(2) Dashed" while items need you, else "Dashed". */
export function tabTitle(count: number): string {
  return count > 0 ? `(${count > 99 ? '99+' : count}) Dashed` : 'Dashed';
}

/** The Dashed mark as an SVG favicon, with an orange count badge in the corner while items need you. */
export function faviconSvg(count: number): string {
  const mark =
    '<rect x="4" y="4" width="56" height="56" rx="15" fill="#0d0c0a"/>' +
    '<path d="M18 20h14a12 12 0 0 1 0 24H18z" fill="none" stroke="#ffffff" stroke-width="6" stroke-linejoin="round"/>';
  if (count <= 0) return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${mark}<circle cx="44" cy="20" r="4" fill="#fd6029"/></svg>`;
  const label = count > 9 ? '9+' : String(count);
  const size = label.length > 1 ? 28 : 32;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${mark}` +
    `<circle cx="46" cy="18" r="18" fill="#fd6029" stroke="#ffffff" stroke-width="3"/>` +
    `<text x="46" y="18" dy="0.36em" text-anchor="middle" font-family="Arial, sans-serif" font-weight="700" font-size="${size}" fill="#0d0c0a">${label}</text></svg>`
  );
}

/** A finished or failed run the owner asked to hear about (Settings: desktop notifications). New since the last look only. */
export function runAlerts(prev: ReadonlyMap<string, Run['status']> | null, runs: readonly Pick<Run, 'id' | 'status' | 'title'>[]): { id: string; kind: 'finished' | 'failed'; title: string }[] {
  if (!prev) return [];
  const out: { id: string; kind: 'finished' | 'failed'; title: string }[] = [];
  for (const r of runs) {
    const before = prev.get(r.id);
    if (before === undefined || before === r.status) continue;
    if (r.status === 'done' && before !== 'done') out.push({ id: r.id, kind: 'finished', title: r.title });
    else if (isFailed(r) && !FAILED.has(before)) out.push({ id: r.id, kind: 'failed', title: r.title });
  }
  return out;
}

// ---------------------------------------------------------------- formatting

/** "3 h 12 min", "45 min", "0 min" for an amount of agent time. */
export function fmtHours(ms: number): { value: string; unit: string; rest?: string } {
  const min = Math.round(ms / 60_000);
  if (min < 60) return { value: String(min), unit: 'min' };
  const h = Math.floor(min / 60);
  const m = min % 60;
  return { value: String(h), unit: 'h', rest: m ? `${m} min` : undefined };
}

// ---------------------------------------------------------------- the Today strip

type WorkRun = Pick<Run, 'agentId' | 'status' | 'createdAt' | 'startedAt' | 'endedAt' | 'durationMs' | 'turnStartedAt' | 'tokens' | 'costUsd'>;

const LIVE = new Set<Run['status']>(['starting', 'working']);

/**
 * Agent time today, counting up live. A finished turn counts what Claude Code reported (durationMs, every turn of the
 * run), clipped to today when the run began before midnight; a turn still running adds the time since it started
 * (turnStartedAt, or the run's start for runs from before Dashed kept the turn clock). Runs that did nothing today add
 * nothing. Per agent too, for the breakdown.
 */
export function workToday(runs: readonly WorkRun[], now: number): { ms: number; live: number; byAgent: { agentId: string; ms: number }[] } {
  const today = dayStartMs(now);
  const per = new Map<string, number>();
  let live = 0;
  for (const r of runs) {
    let ms = 0;
    const started = parse(r.startedAt ?? r.createdAt);
    const ended = parse(r.endedAt);
    const turn = parse(r.turnStartedAt);
    const touchedToday = (Number.isFinite(started) && started >= today) || (Number.isFinite(ended) && ended >= today) || Number.isFinite(turn) || LIVE.has(r.status);
    if (!touchedToday) continue;
    // The turns already reported.
    const reported = typeof r.durationMs === 'number' && Number.isFinite(r.durationMs) ? Math.max(0, r.durationMs) : 0;
    if (reported) {
      const end = Number.isFinite(ended) ? Math.min(ended, now) : Number.isFinite(turn) ? turn : now;
      // The part of the reported time that falls today, at most (a run that began yesterday keeps only today's share).
      ms += Number.isFinite(started) && started < today ? Math.min(reported, Math.max(0, end - today)) : reported;
    } else if (Number.isFinite(ended) && Number.isFinite(started) && !Number.isFinite(turn)) {
      ms += Math.max(0, Math.min(ended, now) - Math.max(started, today));
    }
    // The turn running now.
    if (Number.isFinite(turn)) {
      ms += Math.max(0, now - Math.max(turn, today));
      live += 1;
    } else if (LIVE.has(r.status) && !reported && Number.isFinite(started)) {
      ms += Math.max(0, now - Math.max(started, today));
      live += 1;
    }
    if (ms > 0) per.set(r.agentId, (per.get(r.agentId) ?? 0) + ms);
  }
  const byAgent = [...per].map(([agentId, ms]) => ({ agentId, ms })).sort((a, b) => b.ms - a.ms);
  return { ms: byAgent.reduce((s, a) => s + a.ms, 0), live, byAgent };
}

export interface TokenDay {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  /** Estimated spend (API-equivalent, not a bill), or null when no run today reported a cost. */
  cost: number | null;
  /** Runs counted. */
  runs: number;
  /** Tokens per agent today, most first. */
  byAgent: { agentId: string; total: number }[];
}

/** How many runs each agent started today, most first. Real counts from the run list, for the plan card when no limits apply. */
export function runsToday(runs: readonly WorkRun[], now: number): { agentId: string; runs: number }[] {
  const today = dayStartMs(now);
  const per = new Map<string, number>();
  for (const r of runs) {
    const started = parse(r.startedAt ?? r.createdAt);
    if (Number.isFinite(started) && started >= today && started <= now) per.set(r.agentId, (per.get(r.agentId) ?? 0) + 1);
  }
  return [...per].map(([agentId, n]) => ({ agentId, runs: n })).sort((a, b) => b.runs - a.runs);
}

/** Tokens of the runs that worked today (started, ended or running today), as Claude Code reported them. */
export function tokensToday(runs: readonly WorkRun[], now: number): TokenDay {
  const today = dayStartMs(now);
  const out: TokenDay = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: null, runs: 0, byAgent: [] };
  const per = new Map<string, number>();
  for (const r of runs) {
    const started = parse(r.startedAt ?? r.createdAt);
    const ended = parse(r.endedAt);
    const today_ = (Number.isFinite(started) && started >= today && started <= now) || (Number.isFinite(ended) && ended >= today) || !!r.turnStartedAt || LIVE.has(r.status);
    if (!today_) continue;
    const t = r.tokens;
    if (t) {
      out.input += t.input;
      out.output += t.output;
      out.cacheRead += t.cacheRead;
      out.cacheWrite += t.cacheWrite;
      out.runs += 1;
      const sum = t.input + t.output + t.cacheRead + t.cacheWrite;
      if (sum > 0) per.set(r.agentId, (per.get(r.agentId) ?? 0) + sum);
    }
    if (typeof r.costUsd === 'number' && Number.isFinite(r.costUsd)) out.cost = (out.cost ?? 0) + r.costUsd;
  }
  out.total = out.input + out.output + out.cacheRead + out.cacheWrite;
  out.byAgent = [...per].map(([agentId, total]) => ({ agentId, total })).sort((a, b) => b.total - a.total);
  return out;
}

/** 1,234 / 12.3k / 4.56M: a token count short enough for the strip. */
export function fmtTokens(n: number): { value: number; text: string; unit: string } {
  if (n < 10_000) return { value: n, text: Math.round(n).toLocaleString(), unit: '' };
  if (n < 1_000_000) return { value: n, text: (n / 1000).toFixed(n < 100_000 ? 1 : 0), unit: 'k' };
  return { value: n, text: (n / 1_000_000).toFixed(2), unit: 'M' };
}

export type LimitTone = 'ok' | 'near' | 'at' | 'unknown';
export interface LimitBar {
  key: string;
  label: string;
  /** Percent used, when Claude Code reported it. */
  pct?: number;
  tone: LimitTone;
  /** Plain words: what is known, and when it resets. */
  text: string;
  resetsAt?: number;
  /** How old the reading is (ms), so a stale one says so. */
  age?: number;
  /** "Resets 3:00 pm", or why there is no reset time; empty when nothing is known. */
  resetText?: string;
  /** A per-model weekly window: shown small, under the two main bars. */
  extra?: boolean;
}

const WINDOW_LABEL: Record<string, string> = { five_hour: '5-hour session', seven_day: 'Weekly', seven_day_opus: 'Weekly, Opus', seven_day_sonnet: 'Weekly, Sonnet', overage: 'Extra usage' };

/** Amber from this percent (or a warning from Claude Code), red at 100 or when Claude Code refused. */
export const LIMIT_NEAR_PCT = 80;

type LimitInput = {
  rateLimit?: { status: string; resetsAt?: string };
  limits?: Partial<Record<string, { status: string; utilization?: number; resetsAt?: string; at: string }>>;
  usage?: { available?: boolean; models?: { name: string; utilization: number; resetsAt?: string }[] };
};

/**
 * The plan's limit windows, honestly: a percent only when a source gave one (Claude Code's usage data, or a
 * rate_limit_event during a run), the state otherwise (allowed, close, reached), and the reset time. Amber from 80
 * percent or a warning, red at the limit. Always the 5-hour and weekly rows ("Not reported yet" until known); the
 * per-model weekly windows only when present, marked `extra`.
 */
/** Said once when the sign-in has no plan limits (an API key, for example). */
export const NO_PLAN_LIMITS = 'Your Claude plan limits do not apply to this sign-in, so there is nothing to track here.';

export function limitBars(claude: LimitInput | undefined, now: number, clock: (iso: string) => string): LimitBar[] {
  // A sign-in the plan limits do not apply to has no percent to show, whatever a run once reported: never both.
  const noLimits = claude?.usage?.available === false;
  // ...and it says so once, in one calm sentence, instead of repeating it on every row.
  if (noLimits) return [{ key: 'plan', label: 'Claude plan', tone: 'unknown', text: NO_PLAN_LIMITS, resetText: '' }];
  const limits = noLimits ? {} : (claude?.limits ?? {});
  const keys = ['five_hour', 'seven_day', ...Object.keys(limits).filter((k) => k !== 'five_hour' && k !== 'seven_day' && limits[k])];
  const bars = keys.map((key): LimitBar => {
    const l = limits[key];
    const label = WINDOW_LABEL[key] ?? key.replace(/_/g, ' ');
    const extra = key !== 'five_hour' && key !== 'seven_day';
    if (!l) {
      // Older Dashed state: only the overall status is known.
      const r = key === 'five_hour' && !noLimits ? claude?.rateLimit : undefined;
      if (r?.status === 'rejected') {
        const resetText = r.resetsAt ? `Resets ${clock(r.resetsAt)}` : '';
        return { key, label, tone: 'at', pct: 100, text: ['Limit reached', resetText].filter(Boolean).join('. '), resetText, ...(r.resetsAt ? { resetsAt: Date.parse(r.resetsAt) } : {}) };
      }
      const why = claude?.usage?.available === false ? 'Plan limits do not apply to this sign-in' : 'Not reported yet';
      return { key, label, tone: 'unknown', text: `${why}.`, resetText: '' };
    }
    const reset = l.resetsAt ? Date.parse(l.resetsAt) : Number.NaN;
    const passed = Number.isFinite(reset) && reset <= now;
    // A window whose reset time has passed starts again from nothing: show 0% and when it reset, not a blank bar.
    const pct = passed ? 0 : l.utilization;
    const tone: LimitTone = passed ? 'ok' : l.status === 'rejected' || (pct ?? 0) >= 100 ? 'at' : l.status === 'allowed_warning' || (pct ?? 0) >= LIMIT_NEAR_PCT ? 'near' : 'ok';
    const when = Number.isFinite(reset) && !passed ? `Resets ${clock(l.resetsAt!)}` : '';
    const resetAt = passed ? `Reset at ${clock(l.resetsAt!)}. Updates on the next reading` : '';
    const word = passed ? '0% used' : tone === 'at' ? 'Limit reached' : tone === 'near' && pct === undefined ? 'Close to the limit' : pct === undefined ? 'Within the limit' : `${Math.round(pct)}% used`;
    return {
      key,
      label,
      tone,
      ...(tone === 'at' && pct === undefined ? { pct: 100 } : pct !== undefined ? { pct } : {}),
      text: [word, passed ? resetAt : when].filter(Boolean).join('. '),
      resetText: passed ? resetAt : when,
      ...(Number.isFinite(reset) ? { resetsAt: reset } : {}),
      age: Math.max(0, now - Date.parse(l.at)),
      ...(extra ? { extra } : {}),
    };
  });
  // Per-model weekly windows Claude Code named (for example a model family), with a percent only.
  for (const m of claude?.usage?.models ?? []) {
    const reset = m.resetsAt ? Date.parse(m.resetsAt) : Number.NaN;
    if (Number.isFinite(reset) && reset <= now) continue;
    const label = `Weekly, ${m.name}`;
    if (bars.some((b) => b.label.toLowerCase() === label.toLowerCase())) continue;
    const tone: LimitTone = m.utilization >= 100 ? 'at' : m.utilization >= LIMIT_NEAR_PCT ? 'near' : 'ok';
    const when = Number.isFinite(reset) ? `Resets ${clock(m.resetsAt!)}` : '';
    bars.push({ key: `model:${m.name}`, label, tone, pct: m.utilization, text: [`${Math.round(m.utilization)}% used`, when].filter(Boolean).join('. '), resetText: when, ...(Number.isFinite(reset) ? { resetsAt: reset } : {}), extra: true });
  }
  return bars;
}

/** "Updated just now", "updated 4 min ago", "updated 3 h ago": how old the card's reading is. */
export function updatedAgo(iso: string | undefined, now: number): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(t)) return '';
  const min = Math.floor(Math.max(0, now - t) / 60_000);
  if (min < 1) return 'Updated just now';
  if (min < 60) return `Updated ${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `Updated ${h} h ago`;
  return `Updated ${Math.floor(h / 24)} days ago`;
}
