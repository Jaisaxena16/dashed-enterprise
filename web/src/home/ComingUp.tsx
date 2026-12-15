// "Coming up" on Home: what runs next over the next seven days, across every schedule that is on, one line per schedule
// ("Morning briefing: Tomorrow and Thursday at 08:30"). While Autopilot is off nothing runs by itself, so the card says that
// instead of listing times that will not happen.
import { useMemo } from 'react';
import { CalendarClock } from 'lucide-react';
import { useDashed } from '../store.ts';
import { useNow } from '../hooks.ts';
import { comingLines, whenWords } from '../panels/scheduleForm.ts';

/** Home shows the next three schedules only; the full list is in the Schedules dialog. */
const SHOWN = 3;

export default function ComingUp() {
  const schedules = useDashed((s) => s.schedules);
  const autopilot = useDashed((s) => s.settings?.autopilot ?? false);
  const agents = useDashed((s) => s.agents);
  const now = useNow(60_000);
    const list = useMemo(() => {
    // Worked out in the server's time zone, so a phone in another zone shows the runs the server will actually start.
    const zone = schedules.find((s) => s.zone)?.zone;
    return comingLines(schedules, new Date(now), zone, 50, 1).map((l) => ({ ...l, agent: l.agentId ? agents.find((a) => a.id === l.agentId)?.name : undefined }));
  }, [schedules, agents, now]);
  return (
    <section className="ops-card cu" aria-labelledby="cu-title">
      <div className="ops-card__head">
        <h2 className="ops-title" id="cu-title">
          <CalendarClock className="cu__icon" aria-hidden />
          Coming up
        </h2>
        <button type="button" className="cu__link" onClick={() => useDashed.getState().openAgentEditor({ mode: 'schedules' })}>
          {autopilot && list.length > SHOWN ? `See all ${list.length}` : 'Schedules'}
        </button>
      </div>
      {!autopilot ? (
        <p className="ops-empty">Autopilot is off, so nothing runs by itself. Turn it on in Settings to use your schedules.</p>
      ) : !list.length ? (
        <p className="ops-empty">Nothing is scheduled in the next seven days.</p>
      ) : (
        <ol className="cu__list">
          {list.slice(0, SHOWN).map((u) => (
            <li key={u.id} className="cu__row" title={u.agent ? `${u.name}, ${u.agent}` : u.name}>
              <span className="cu__name">{u.name}</span>
              <span className="cu__when mono">{whenWords(u.at[0], new Date(now)).replace(' at ', ', ')}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
