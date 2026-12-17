// Schedules: when a repeating piece of work is due. Pure functions, shared by the server (the scheduler) and the web app
// (the Schedules dialog and the Home "Coming up" card). Every time here is wall-clock time in one time zone (the computer's
// own by default; the tests pass Australia/Melbourne and America/New_York to prove the daylight saving rules).
//
// Rules for the two odd days of the year, so nothing runs twice and nothing is lost:
// - A time that does not exist (the clocks jump forward over it) runs at the same moment shifted by the jump, so
//   02:30 on a day when 02:00 becomes 03:00 runs at 03:30.
// - A time that happens twice (the clocks go back) runs the first time it happens.
// - "Every N hours" counts wall-clock hours from the start time, so a day with a clock change still has the same slots.
// - A monthly day that a short month does not have (the 31st in April) runs on the last day of that month.
import type { Checked } from './tasks.ts';

export type Cadence =
  | { kind: 'daily'; time: string; days: number[] }
  | { kind: 'weekly'; time: string; day: number }
  | { kind: 'monthly'; time: string; day: number | 'last' }
  | { kind: 'hours'; every: number; from: string; to: string; days: number[] };

export const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

const MIN = 60_000;
const DAY = 86_400_000;
/** Longest search for a slot: a monthly schedule is never more than 31 days apart, a weekly one 7. */
const HORIZON_DAYS = 70;

// ---------------------------------------------------------------- time zones

export const systemZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const formats = new Map<string, Intl.DateTimeFormat>();
function formatFor(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formats.set(tz, f);
  }
  return f;
}

export interface ZonedParts {
  y: number;
  m: number; // 1 to 12
  d: number;
  h: number;
  mi: number;
  s: number;
  /** 1 = Monday ... 7 = Sunday. */
  weekday: number;
}

export const isoWeekday = (y: number, m: number, d: number): number => {
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
};

export function zonedParts(ms: number, tz: string = systemZone()): ZonedParts {
  const out: Record<string, number> = {};
  for (const p of formatFor(tz).formatToParts(new Date(ms))) if (p.type !== 'literal') out[p.type] = Number(p.value);
  const h = out.hour === 24 ? 0 : out.hour;
  return { y: out.year, m: out.month, d: out.day, h, mi: out.minute, s: out.second, weekday: isoWeekday(out.year, out.month, out.day) };
}

/** Local time minus UTC, in milliseconds, at an instant. */
function offsetAt(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock time happens in a zone, by the gap and repeat rules at the top of this file. */
export function localToUtc(y: number, m: number, d: number, minutes: number, tz: string = systemZone()): number {
  const naive = Date.UTC(y, m - 1, d, 0, minutes);
  const before = offsetAt(naive - DAY, tz);
  const after = offsetAt(naive + DAY, tz);
  const valid: number[] = [];
  for (const off of new Set([before, after])) {
    const candidate = naive - off;
    if (offsetAt(candidate, tz) === off) valid.push(candidate);
  }
  if (valid.length) return Math.min(...valid); // twice: the first time
  return naive - before; // never: shifted by the jump
}

function addDays(y: number, m: number, d: number, n: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

// ---------------------------------------------------------------- reading and checking

/** "08:30" or "8:30" to minutes after midnight, or undefined. */
export function parseTime(v: unknown): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim());
  if (!m) return undefined;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h <= 23 && mi <= 59 ? h * 60 + mi : undefined;
}
export const fmtTime = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function checkDays(v: unknown, required = true): Checked<number[]> {
  if (!Array.isArray(v)) return fail('Pick the days this runs on.');
  const days = [...new Set(v.map((d) => (Number(d) === 0 ? 7 : Number(d))))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b);
  if (required && !days.length) return fail('Pick at least one day.');
  return { ok: true, value: days };
}

/** A cadence from a client: every field checked, times written as 24-hour HH:MM. Errors are plain sentences. */
export function checkCadence(input: unknown): Checked<Cadence> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('Say when this runs.');
  const o = input as Record<string, unknown>;
  const time = (v: unknown, what: string): Checked<number> => {
    const t = parseTime(v);
    return t === undefined ? fail(`Give ${what} as a time like 08:30.`) : { ok: true, value: t };
  };
  switch (o.kind) {
    case 'daily': {
      const t = time(o.time, 'the time');
      if (!t.ok) return t;
      const d = checkDays(o.days);
      if (!d.ok) return d;
      return { ok: true, value: { kind: 'daily', time: fmtTime(t.value), days: d.value } };
    }
    case 'weekly': {
      const t = time(o.time, 'the time');
      if (!t.ok) return t;
      const day = Number(o.day) === 0 ? 7 : Number(o.day);
      if (!Number.isInteger(day) || day < 1 || day > 7) return fail('Pick the day of the week.');
      return { ok: true, value: { kind: 'weekly', time: fmtTime(t.value), day } };
    }
    case 'monthly': {
      const t = time(o.time, 'the time');
      if (!t.ok) return t;
      if (o.day === 'last') return { ok: true, value: { kind: 'monthly', time: fmtTime(t.value), day: 'last' } };
      const day = Number(o.day);
      if (!Number.isInteger(day) || day < 1 || day > 31) return fail('Pick a day of the month from 1 to 31, or the last day.');
      return { ok: true, value: { kind: 'monthly', time: fmtTime(t.value), day } };
    }
    case 'hours': {
      const every = Number(o.every);
      if (!Number.isInteger(every) || every < 1 || every > 12) return fail('Choose how many hours apart the runs are, from 1 to 12.');
      const from = time(o.from, 'the start time');
      if (!from.ok) return from;
      const to = time(o.to, 'the end time');
      if (!to.ok) return to;
      if (to.value < from.value) return fail('The end time must not be before the start time.');
      const d = checkDays(o.days ?? ALL_DAYS);
      if (!d.ok) return d;
      return { ok: true, value: { kind: 'hours', every, from: fmtTime(from.value), to: fmtTime(to.value), days: d.value } };
    }
    default:
      return fail('Choose how often this runs: daily, weekly, monthly or every few hours.');
  }
}

// ---------------------------------------------------------------- slots

/** The minutes after midnight this cadence runs at on one calendar day (empty when it does not run that day). */
export function slotsOnDay(c: Cadence, y: number, m: number, d: number): number[] {
  const wd = isoWeekday(y, m, d);
  switch (c.kind) {
    case 'daily':
      return c.days.includes(wd) ? [parseTime(c.time) ?? 0] : [];
    case 'weekly':
      return wd === c.day ? [parseTime(c.time) ?? 0] : [];
    case 'monthly': {
      const last = daysInMonth(y, m);
      const want = c.day === 'last' ? last : Math.min(c.day, last);
      return d === want ? [parseTime(c.time) ?? 0] : [];
    }
    case 'hours': {
      if (!c.days.includes(wd)) return [];
      const from = parseTime(c.from) ?? 0;
      const to = parseTime(c.to) ?? 0;
      const out: number[] = [];
      for (let t = from; t <= to; t += c.every * 60) out.push(t);
      return out;
    }
  }
}

/** The first run strictly after a moment, or null when the cadence never runs (no days chosen). */
export function nextSlot(c: Cadence, after: Date, tz: string = systemZone()): Date | null {
  const t0 = after.getTime();
  const p = zonedParts(t0, tz);
  for (let i = 0; i <= HORIZON_DAYS; i++) {
    const day = addDays(p.y, p.m, p.d, i);
    for (const mins of slotsOnDay(c, day.y, day.m, day.d)) {
      const at = localToUtc(day.y, day.m, day.d, mins, tz);
      if (at > t0) return new Date(at);
    }
  }
  return null;
}

/** The latest run at or before a moment, or null. */
export function latestSlot(c: Cadence, atOrBefore: Date, tz: string = systemZone()): Date | null {
  const t0 = atOrBefore.getTime();
  const p = zonedParts(t0, tz);
  for (let i = 0; i <= HORIZON_DAYS; i++) {
    const day = addDays(p.y, p.m, p.d, -i);
    const list = slotsOnDay(c, day.y, day.m, day.d)
      .map((mins) => localToUtc(day.y, day.m, day.d, mins, tz))
      .sort((a, b) => b - a);
    for (const at of list) if (at <= t0) return new Date(at);
  }
  return null;
}

/** Every run in the window (from, until], oldest first, at most `limit`. */
export function slotsBetween(c: Cadence, from: Date, until: Date, tz: string = systemZone(), limit = 500): Date[] {
  const out: Date[] = [];
  let cursor = from;
  while (out.length < limit) {
    const next = nextSlot(c, cursor, tz);
    if (!next || next.getTime() > until.getTime()) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

// ---------------------------------------------------------------- words

const dayList = (days: readonly number[]): string => {
  const d = [...days].sort((a, b) => a - b);
  const key = d.join(',');
  if (key === '1,2,3,4,5,6,7') return 'Every day';
  if (key === '1,2,3,4,5') return 'Weekdays';
  if (key === '6,7') return 'Weekends';
  const names = d.map((n) => WEEKDAY_NAMES[n - 1]);
  return names.length === 1 ? `Every ${names[0]}` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};
const shortTime = (hhmm: string): string => {
  const t = parseTime(hhmm);
  return t === undefined ? hhmm : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
const ordinal = (n: number): string => {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
};

/** "Weekdays at 8:30", "Every Monday at 9:00", "The last day of each month at 17:00", "Every 2 hours from 9:00 to 17:00 on weekdays". */
export function cadenceWords(c: Cadence): string {
  switch (c.kind) {
    case 'daily':
      // Only the built-in briefing can have no days (none chosen in Settings): checkCadence never lets a schedule be saved so.
      if (!c.days.length) return 'No work days chosen';
      return `${dayList(c.days)} at ${shortTime(c.time)}`;
    case 'weekly':
      return `Every ${WEEKDAY_NAMES[c.day - 1]} at ${shortTime(c.time)}`;
    case 'monthly':
      return c.day === 'last' ? `The last day of each month at ${shortTime(c.time)}` : `The ${ordinal(c.day)} of each month at ${shortTime(c.time)}`;
    case 'hours': {
      const every = c.every === 1 ? 'Every hour' : `Every ${c.every} hours`;
      const days = dayList(c.days);
      const on = days === 'Every day' ? 'every day' : days === 'Weekdays' ? 'on weekdays' : days === 'Weekends' ? 'at weekends' : `on ${days.replace(/^Every /, '')}`;
      return `${every} from ${shortTime(c.from)} to ${shortTime(c.to)} ${on}`;
    }
  }
}

// ---------------------------------------------------------------- coming up

export interface Upcoming {
  id: string;
  name: string;
  at: Date;
}

/** The next runs across several schedules, soonest first: at most `limit`, none later than `days` days from now. */
export function comingUp(
  items: readonly { id: string; name: string; cadence: Cadence }[],
  now: Date,
  days = 7,
  limit = 5,
  tz: string = systemZone(),
): Upcoming[] {
  const until = new Date(now.getTime() + days * DAY);
  const out: Upcoming[] = [];
  for (const s of items) for (const at of slotsBetween(s.cadence, now, until, tz, limit)) out.push({ id: s.id, name: s.name, at });
  return out.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, limit);
}

/** The whole minutes between two moments (never negative), for "in 12 minutes". */
export const minutesUntil = (to: Date, from: Date): number => Math.max(0, Math.round((to.getTime() - from.getTime()) / MIN));
