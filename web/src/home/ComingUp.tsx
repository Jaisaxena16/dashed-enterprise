// "Coming up" on Home: what runs next over the next seven days, across every schedule that is on, one line per schedule
// ("Morning briefing: Tomorrow and Thursday at 08:30"). While Autopilot is off nothing runs by itself, so the card says that
// instead of listing times that will not happen.
import { useMemo } from 'react';
import { CalendarClock } from 'lucide-react';
import { useDashed } from '../store.ts';
import { useNow } from '../hooks.ts';
import { comingLines, groupWords } from '../panels/scheduleForm.ts';

export default function ComingUp() {
  const schedules = useDashed((s) => s.schedules);
  const autopilot = useDashed((s) => s.settings?.autopilot ?? false);
  const agents = useDashed((s) => s.agents);
  const now = useNow(60_000);
  const nowDate = new Date(now);
  const list = useMemo(() => {
    // Worked out in the server's time zone, so a phone in another zone shows the runs the server will actually start.
    const zone = schedules.find((s) => s.zone)?.zone;
    return comingLines(schedules, new Date(now), zone).map((l) => ({ ...l, agent: l.agentId ? agents.find((a) => a.id === l.agentId)?.name : undefined }));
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
              <span className="cu__when mono">{u.words ?? groupWords(u.at, nowDate)}</span>
              {u.agent ? <span className="cu__agent">{u.agent}</span> : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
