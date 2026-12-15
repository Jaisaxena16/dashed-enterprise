// "Coming up" on Home: what runs next over the next seven days, across every schedule that is on, one line per schedule
// ("Morning briefing: Tomorrow and Thursday at 08:30"). While Autopilot is off nothing runs by itself, so the card says that
// instead of listing times that will not happen.
import { useMemo } from 'react';
import { CalendarClock } from 'lucide-react';
import { comingUp } from '../../../shared/cadence.ts';
import { useDashed } from '../store.ts';
import { useNow } from '../hooks.ts';
import { groupWords } from '../panels/scheduleForm.ts';

const MAX_LINES = 5;
const MAX_DAYS_PER_LINE = 3;

export default function ComingUp() {
  const schedules = useDashed((s) => s.schedules);
  const autopilot = useDashed((s) => s.settings?.autopilot ?? false);
  const agents = useDashed((s) => s.agents);
  const now = useNow(60_000);
  const nowDate = new Date(now);
  const list = useMemo(() => {
    // The briefing has no next run while Autopilot is paused for want of a finished status.
    const on = schedules.filter((s) => s.enabled && (!s.builtin || s.nextRun));
    // Worked out in the server's time zone, so a phone in another zone shows the runs the server will actually start.
    const zone = schedules.find((s) => s.zone)?.zone;
    const runs = comingUp(on, new Date(now), 7, 40, zone);
    const lines: { id: string; name: string; at: string[]; agent?: string }[] = [];
    for (const u of runs) {
      let line = lines.find((l) => l.id === u.id);
      if (!line) {
        const s = on.find((x) => x.id === u.id);
        line = { id: u.id, name: u.name, at: [], agent: s && !s.builtin ? agents.find((a) => a.id === s.agentId)?.name : undefined };
        lines.push(line);
      }
      if (line.at.length < MAX_DAYS_PER_LINE) line.at.push(u.at.toISOString());
    }
    return lines.slice(0, MAX_LINES);
  }, [schedules, agents, now]);
  return (
    <section className="ops-card cu" aria-labelledby="cu-title">
      <div className="ops-card__head">
        <h2 className="ops-title" id="cu-title">
          <CalendarClock className="cu__icon" aria-hidden />
          Coming up
        </h2>
        <button type="button" className="cu__link" onClick={() => useDashed.getState().openAgentEditor({ mode: 'schedules' })}>
          Schedules
        </button>
      </div>
      {!autopilot ? (
        <p className="ops-empty">Autopilot is off, so nothing runs by itself. Turn it on in Settings to use your schedules.</p>
      ) : !list.length ? (
        <p className="ops-empty">Nothing is scheduled in the next seven days.</p>
      ) : (
        <ol className="cu__list">
          {list.map((u) => (
            <li key={u.id} className="cu__row">
              <span className="cu__name">{u.name}</span>
              <span className="cu__when mono">{groupWords(u.at, nowDate)}</span>
              {u.agent ? <span className="cu__agent">{u.agent}</span> : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
