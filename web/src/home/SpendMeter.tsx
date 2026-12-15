// "Spending" on Home: what the agents have spent today and this month, against the limits set in Settings. The figures are the
// API-equivalent estimate Dashed already shows on every run, so it is an estimate of cost, not a bill. With no limit set the card
// shows the amounts alone and points to Settings. Meters are real meters for a screen reader.
import { useCallback, useEffect, useState } from 'react';
import { Wallet } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { usd } from '../../../shared/limits.ts';
import { api, path } from '../api.ts';
import { useDashed } from '../store.ts';
import { cx } from '../ui/kit.tsx';

interface Spend {
  today: number;
  month: number;
}

/** "62% of the daily limit" and the tone: calm below 80, amber near, red at or over. */
export function meterState(spent: number, limit: number | undefined): { pct: number; tone: 'ok' | 'near' | 'at' } | undefined {
  if (limit === undefined || !(limit > 0)) return undefined;
  const pct = (spent / limit) * 100;
  return { pct, tone: pct >= 100 ? 'at' : pct >= 80 ? 'near' : 'ok' };
}

function Meter({ label, spent, limit, word }: { label: string; spent: number; limit?: number; word: string }) {
  const m = meterState(spent, limit);
  const text = m ? `${usd(spent)} of ${usd(limit!)}` : `${usd(spent)} so far`;
  return (
    <div className={cx('sp-row', m && `is-${m.tone}`)} data-spend={word}>
      <span className="sp-row__head">
        <span className="sp-row__name">{label}</span>
        <span className="sp-row__amount mono">{text}</span>
      </span>
      {m ? (
        <span
          className="sp-bar"
          role="meter"
          aria-label={`Spent ${word}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, Math.round(m.pct))}
          aria-valuetext={`${usd(spent)} of the ${usd(limit!)} ${word} limit, ${Math.round(m.pct)} percent`}
        >
          <span style={{ transform: `scaleX(${Math.min(100, m.pct) / 100})` }} />
        </span>
      ) : null}
      <span className="sp-row__note">{m ? (m.tone === 'at' ? `The ${word} limit is reached. New work Dashed starts on its own waits.` : (m.pct < 1 ? `Under 1% of the ${word} limit` : `${Math.round(m.pct)}% of the ${word} limit`)) : `No ${word} limit is set.`}</span>
    </div>
  );
}

export default function SpendMeter() {
  const limits = useDashed((s) => s.settings?.limits);
  const runCount = useDashed((s) => s.runs.length);
  const done = useDashed((s) => s.runs.filter((r) => r.status === 'done' || r.status === 'failed').length);
  const [spend, setSpend] = useState<Spend | undefined>();
  const load = useCallback(async () => {
    try {
      setSpend(await api.get<Spend>(path(ROUTES.spend)));
    } catch {
      /* the card keeps what it had */
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, runCount, done, limits?.dailyUsd, limits?.monthlyUsd]);
  useEffect(() => {
    const id = setInterval(() => void load(), 60_000);
    return () => clearInterval(id);
  }, [load]);

  return (
    <section className="ops-card sp" aria-labelledby="sp-title">
      <div className="ops-card__head">
        <h2 className="ops-title" id="sp-title">
          <Wallet className="cu__icon" aria-hidden />
          Spending
        </h2>
        <button type="button" className="cu__link" onClick={() => useDashed.getState().openAgentEditor({ mode: 'reports' })}>
          Reports
        </button>
      </div>
      {spend ? (
        <>
          <Meter label="Today" spent={spend.today} limit={limits?.dailyUsd} word="daily" />
          <Meter label="This month" spent={spend.month} limit={limits?.monthlyUsd} word="monthly" />
          <p className="sp-foot">An estimate of what the work would cost, not a bill. Set limits in Settings.</p>
        </>
      ) : (
        <p className="ops-empty">Reading today&apos;s spending.</p>
      )}
    </section>
  );
}
