// When the next morning briefing will run, for the Settings page. The server decides for real (server/orchestrator.ts
// scheduleDecision); this reads the same rules, in the computer's local time, so the page can say when without asking it.
// No imports: the tests load this file as it is.

export interface ScheduleView {
  autopilot: boolean;
  triageTime: string;
  workDays: readonly number[];
  autopilotOnAt?: string;
}

const minutesOf = (hhmm: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? '').trim());
  if (m && Number(m[1]) <= 23 && Number(m[2]) <= 59) return Number(m[1]) * 60 + Number(m[2]);
  return 8 * 60 + 30;
};
const dayKey = (d: Date): string => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const minuteOfDay = (d: Date): number => d.getHours() * 60 + d.getMinutes();
const isoWeekday = (d: Date): number => (d.getDay() === 0 ? 7 : d.getDay());

/**
 * The next time the scheduler will run the briefing, or null when Autopilot is off or no work day is chosen.
 * Today counts while its slot is still ahead, or while it is behind but was missed with Autopilot already on and no briefing
 * has run today (the scheduler catches that up within a minute). A slot that had already passed when Autopilot was switched on
 * is never caught up, so the next run is the next work day.
 */
export function nextTriage(now: Date, s: ScheduleView, lastTriageAt?: string): Date | null {
  if (!s.autopilot) return null;
  const days = new Set(s.workDays.map((d) => (Number(d) === 0 ? 7 : Number(d))));
  if (!days.size) return null;
  const slot = minutesOf(s.triageTime);
  const on = s.autopilotOnAt ? new Date(s.autopilotOnAt) : undefined;
  const last = lastTriageAt ? new Date(lastTriageAt) : undefined;
  for (let i = 0; i < 8; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, Math.floor(slot / 60), slot % 60, 0, 0);
    if (!days.has(isoWeekday(day))) continue;
    if (i === 0) {
      if (minuteOfDay(now) < slot) return day;
      const ranToday = !!last && Number.isFinite(last.getTime()) && dayKey(last) === dayKey(now);
      const switchedOnLate = !!on && Number.isFinite(on.getTime()) && dayKey(on) === dayKey(now) && minuteOfDay(on) >= slot;
      if (!ranToday && !switchedOnLate) return now; // caught up on the next minute tick
      continue;
    }
    return day;
  }
  return null;
}

/** "Tomorrow at 08:30", "Monday at 08:30", "within a minute" and so on. */
export function nextTriageText(next: Date | null, now: Date, s: Pick<ScheduleView, 'autopilot'>): string {
  if (!s.autopilot) return 'Autopilot is off, so no briefing runs by itself.';
  if (!next) return 'No work day is chosen, so no briefing is scheduled.';
  if (next.getTime() <= now.getTime()) return 'The next briefing runs within a minute.';
  const hh = `${String(next.getHours()).padStart(2, '0')}:${String(next.getMinutes()).padStart(2, '0')}`;
  const sameDay = dayKey(next) === dayKey(now);
  const tomorrow = dayKey(next) === dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const when = sameDay ? 'today' : tomorrow ? 'tomorrow' : `on ${next.toLocaleDateString(undefined, { weekday: 'long' })}`;
  return `The next briefing runs ${when} at ${hh}.`;
}
