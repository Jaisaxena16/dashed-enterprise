// By agent: the last seven days per agent, busiest first, with rank, runs and an inline
// bar, clean share and average time. It lived on Home; it is now on the Agents page under the lead figures.
import { useMemo } from 'react';
import { motion } from 'motion/react';
import { AgentMark } from '../ui/kit.tsx';
import { useDashed } from '../store.ts';
import { useAgentMap, useNow } from '../hooks.ts';
import { GLIDE } from '../fx/motion.ts';
import { byAgent } from './ops.ts';
import { cx } from '../ui/kit.tsx';
export default function ByAgent() {
  const runs = useDashed((s) => s.runs);
  const agents = useDashed((s) => s.agents);
  const selectAgent = useDashed((s) => s.selectAgent);
  const now = useNow(60_000);
  const rows = useMemo(() => byAgent(runs, agents, now), [runs, agents, now]);
  const agentMap = useAgentMap();
  const top = rows;
  const max = Math.max(1, ...top.map((r) => r.runs));
  const total = rows.reduce((a, r) => a + r.runs, 0);
  return (
    <section className="ops-card ops-board ops-board--page" aria-labelledby="ops-board-title">
      <header className="ops-card__head">
        <h2 className="ops-title" id="ops-board-title">
          By agent
        </h2>
        <span className="ops-card__meta">
          <span className="mono">{total}</span> runs, last 7 days
        </span>
      </header>
      <table className="ops-table">
        <thead>
          <tr>
            <th scope="col">Agent</th>
            <th scope="col" className="is-num">
              Runs
            </th>
            <th scope="col" className="is-num">
              Clean
            </th>
            <th scope="col" className="is-num">
              Avg
            </th>
          </tr>
        </thead>
        <tbody>
          {top.map((r, i) => (
            <tr key={r.agentId}>
              <th scope="row">
                <button type="button" className="ops-agent" onClick={() => selectAgent(r.agentId)}>
                  <span className="ops-rank mono" aria-hidden>
                    {i + 1}
                  </span>
                  <AgentMark agent={agentMap[r.agentId] ?? { name: r.name, color: r.color, icon: r.icon ?? 'bot' }} size={24} lamp={false} />
                  <span className="ops-agent__name">{r.name}</span>
                  <span className="fx-sr">, open details</span>
                </button>
              </th>
              <td className="is-num">
                <span className="ops-bar" aria-hidden>
                  <motion.span className="ops-bar__fill" initial={{ scaleX: 0 }} animate={{ scaleX: r.runs / max }} transition={{ ...GLIDE, delay: 0.1 + i * 0.03 }} />
                </span>
                <span className="mono">{r.runs}</span>
              </td>
              <td className={cx('is-num mono', r.success !== null && r.success < 0.75 && 'is-warn')}>{r.success === null ? '' : `${Math.round(r.success * 100)}%`}</td>
              <td className="is-num mono">{r.avgMs === null ? '' : fmtMinutes(r.avgMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function fmtMinutes(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
