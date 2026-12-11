// Snoozing a Needs you item. "Until 8:30 tomorrow" is 8:30 in the computer's own time zone, or in the zone passed in. Pure, shared by the server (which
// checks the time it is given) and the web app (which offers the choices). Tested in tests/ops-home.test.ts.

export const HOUR_MS = 3_600_000;
/** The furthest a snooze may reach: two days. Anything later is refused, so an item can never vanish for good. */
export const MAX_SNOOZE_MS = 48 * HOUR_MS;

export type SnoozeChoice = '1h' | 'tomorrow';

export interface ZoneParts {
  y: number;
  m: number; // 1 to 12
  d: number;
  h: number; // 0 to 23
  mi: number;
  s: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
/** Without a zone the system time zone is used, read fresh each time so a changed TZ is honoured. */
function fmt(tz?: string): Intl.DateTimeFormat {
  let f = tz ? formatters.get(tz) : undefined;
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    if (tz) formatters.set(tz, f);
  }
  return f;
}

/** The wall-clock reading in a time zone at an instant. */
export function zoneParts(ms: number, tz?: string): ZoneParts {
  const p: Record<string, string> = {};
  for (const part of fmt(tz).formatToParts(ms)) p[part.type] = part.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

/** How far the zone is ahead of UTC at an instant, in ms (local: 10 or 11 hours). */
export function zoneOffsetMs(ms: number, tz?: string): number {
  const p = zoneParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock time happens in a zone (daylight saving handled by settling the offset twice). */
export function zonedInstant(y: number, m: number, d: number, h: number, mi: number, tz?: string): number {
  const wall = Date.UTC(y, m - 1, d, h, mi);
  let t = wall;
  for (let i = 0; i < 3; i++) t = wall - zoneOffsetMs(t, tz);
  return t;
}

/** When a snooze ends: in one hour, or at 8:30 tomorrow (local). */
export function snoozeUntil(choice: SnoozeChoice, now: number, tz?: string): number {
  if (choice === '1h') return now + HOUR_MS;
  const p = zoneParts(now, tz);
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
  return zonedInstant(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 8, 30, tz);
}

/**
 * The server's check on a snooze it is asked for. Null clears the snooze. Returns the ISO time to store, or an error
 * sentence for a time that is not a date, is already past, or reaches further than two days.
 */
export function checkSnooze(until: unknown, now: number): { ok: true; until: string | null } | { ok: false; error: string } {
  if (until === null || until === undefined || until === '') return { ok: true, until: null };
  if (typeof until !== 'string') return { ok: false, error: 'until must be an ISO date or null' };
  const t = Date.parse(until);
  if (!Number.isFinite(t)) return { ok: false, error: 'until is not a date' };
  if (t <= now) return { ok: false, error: 'until is already past' };
  if (t - now > MAX_SNOOZE_MS) return { ok: false, error: 'A snooze can reach two days at most' };
  return { ok: true, until: new Date(t).toISOString() };
}

/** True while a snooze holds the item back. */
export function isSnoozed(item: { snoozedUntil?: string }, now: number): boolean {
  if (!item.snoozedUntil) return false;
  const t = Date.parse(item.snoozedUntil);
  return Number.isFinite(t) && t > now;
}
