// Agents page: "Skill routing". How much the Skill Router handed an average run in the last 7 days, out of every
// skill and MCP server installed on this computer, and which skills it picked most. Each agent keeps its own core skills
// and a run gets only what its job needs, so no run loads them all (shared/routing.ts has the arithmetic).
import { useMemo } from 'react';
import { routingWeek } from '../../../shared/routing.ts';
import { useNow } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { NumberTicker, Pill } from '../ui/kit.tsx';

const fmt = (n: number) => n.toLocaleString();

export default function RoutingCard() {
  const runs = useDashed((s) => s.runs);
  const agents = useDashed((s) => s.agents);
  const stats = useDashed((s) => s.stats);
  const now = useNow(60_000);
  const skills = stats?.skills ?? 0;
  const servers = stats?.mcpServers ?? 0;
  const week = useMemo(() => {
    const modes = new Map(agents.map((a) => [a.id, a.skillMode]));
    return routingWeek(runs, { skills, mcpServers: servers }, (id) => modes.get(id), now);
  }, [runs, agents, skills, servers, now]);
  const coreAvg = agents.length ? Math.round(agents.reduce((a, x) => a + (x.coreSkills?.length ?? 0), 0) / agents.length) : 0;
  if (!skills && !servers && !week.runs) return null;
  const total = skills + servers;
  return (
    <section className="ops-card ops-board--page vw-route" aria-labelledby="vw-route-title">
      <header className="ops-card__head">
        <h2 className="ops-title" id="vw-route-title">
          Skill routing
        </h2>
        <span className="ops-card__meta">
          <span className="mono">{week.runs}</span> {week.runs === 1 ? 'run' : 'runs'}, last 7 days
        </span>
      </header>
      <div className="vw-route__body">
        <div className="vw-route__fig">
          {week.runs ? (
            <>
              <div className="vw-route__num">
                <NumberTicker value={Math.round(week.avgLoaded * 10) / 10} format={(n) => n.toFixed(1)} />
                {total ? <span className="vw-route__of">of {fmt(total)}</span> : null}
              </div>
              <div className="vw-route__cap">skills and MCP servers handed to an average run</div>
              {total ? (
                <span className="vw-route__bar" aria-hidden>
                  <span style={{ width: `${Math.max(0.6, week.avgShare * 100)}%` }} />
                </span>
              ) : null}
            </>
          ) : (
            <div className="vw-route__cap">No runs in the last 7 days yet.</div>
          )}
          <p className="vw-route__note">
            {total ? `${fmt(skills)} ${skills === 1 ? 'skill' : 'skills'} and ${fmt(servers)} MCP ${servers === 1 ? 'server is' : 'servers are'} installed on this computer. ` : ''}
            Each agent keeps its own core skills{coreAvg ? ` (about ${coreAvg} each)` : ''}, and the Skill Router adds only what a task needs, so no run loads them all.
          </p>
        </div>
        {week.top.length ? (
          <div className="vw-route__top">
            <div className="vw-route__label">Picked most</div>
            <div className="chips">
              {week.top.map((t) => (
                <span key={t.id} title={`Picked for ${t.runs} ${t.runs === 1 ? 'run' : 'runs'} in the last 7 days`}>
                  <Pill tone="neutral">
                    {t.id} <span className="mono">{t.runs}</span>
                  </Pill>
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
