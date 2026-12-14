// "Coming up" on Home: the next five scheduled runs over the next seven days, across every schedule that is on. While
// Autopilot is off nothing runs by itself, so the card says that instead of listing times that will not happen.
import { useMemo } from 'react';
import { CalendarClock } from 'lucide-react';
import { comingUp } from '../../../shared/cadence.ts';
import { useDashed } from '../store.ts';
import { useNow } from '../hooks.ts';
import { whenWords } from '../panels/scheduleForm.ts';

export default function ComingUp() {
  const schedules = useDashed((s) => s.schedules);
  const autopilot = useDashed((s) => s.settings?.autopilot ?? false);
  const agents = useDashed((s) => s.agents);
  const now = useNow(60_000);
  const list = useMemo(() => {
    const on = schedules.filter((s) => s.enabled);
    const nowDate = new Date(now);
    return comingUp(on, nowDate, 7, 5).map((u) => {
      const s = on.find((x) => x.id === u.id);
      return { key: `${u.id}-${u.at.getTime()}`, name: u.name, at: u.at.toISOString(), agent: s && !s.builtin ? agents.find((a) => a.id === s.agentId)?.name : undefined };
    });
  }, [schedules, agents, now]);
  const nowDate = new Date(now);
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
            <li key={u.key} className="cu__row">
              <span className="cu__name">{u.name}</span>
              <span className="cu__when mono">{whenWords(u.at, nowDate)}</span>
              {u.agent ? <span className="cu__agent">{u.agent}</span> : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
