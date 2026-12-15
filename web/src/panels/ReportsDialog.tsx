// Reports: the weekly report of what the agents did, made every Monday (or on request) from the audit log and the run records.
// Kept for 52 weeks, downloadable as Markdown. Opened from Home and the command bar.
import { useCallback, useEffect, useState } from 'react';
import { Download, FileText, RefreshCw } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { usd } from '../../../shared/limits.ts';
import { hoursText, reportMarkdown, tokensText, weekWords, type WeeklyReport } from '../../../shared/reports.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { Button, Modal, Spinner, cx } from '../ui/kit.tsx';

/** The file name for a download: dashed-weekly-report-2026-11-16.md, the local day the week ended. */
export function reportFileName(r: Pick<WeeklyReport, 'to'>): string {
  const d = new Date(Date.parse(r.to));
  const two = (n: number) => String(n).padStart(2, '0');
  return `dashed-weekly-report-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.md`;
}

function download(r: WeeklyReport): void {
  const blob = new Blob([reportMarkdown(r)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = reportFileName(r);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReportsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [items, setItems] = useState<WeeklyReport[] | undefined>();
  const [pick, setPick] = useState<string | undefined>();
  const [error, setError] = useState('');
  const [making, setMaking] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ items: WeeklyReport[] }>(path(ROUTES.reports));
      setItems(res.items);
      setPick((p) => (p && res.items.some((r) => r.id === p) ? p : res.items[0]?.id));
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const make = async () => {
    if (making) return;
    setMaking(true);
    try {
      const r = await api.post<WeeklyReport>(path(ROUTES.reportMake), {});
      await load();
      setPick(r.id);
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setMaking(false);
    }
  };

  const current = items?.find((r) => r.id === pick);
  return (
    <Modal open={open} onClose={onClose} label="Weekly reports" size="full">
      <div className="rp">
        <header className="rp-head">
          <div>
            <h2 className="modal__title title-serif">Weekly reports</h2>
            <p className="rp-lead">What your agents did in a week. Made every Monday morning, or whenever you ask. Dashed keeps the last 52.</p>
          </div>
          <div className="rp-head__actions">
            <Button variant="secondary" icon={RefreshCw} loading={making} onClick={() => void make()}>
              Make the report now
            </Button>
            <Button variant="quiet" onClick={onClose}>
              Close
            </Button>
          </div>
        </header>

        {error ? (
          <p className="tl-error" role="alert">
            {error}
          </p>
        ) : null}
        {!items && !error ? <Spinner /> : null}
        {items && !items.length ? (
          <div className="rp-empty">
            <FileText aria-hidden />
            <p>No report yet. The first one is made on Monday at 8:00, or you can make one now.</p>
          </div>
        ) : null}

        {items?.length ? (
          <div className="rp-body">
            <nav className="rp-list" aria-label="Reports">
              <ul>
                {items.map((r) => (
                  <li key={r.id}>
                    <button type="button" className={cx('rp-item', r.id === pick && 'rp-item--on')} aria-current={r.id === pick ? 'true' : undefined} onClick={() => setPick(r.id)}>
                      <span className="rp-item__week">{weekWords(r)}</span>
                      <span className="rp-item__meta">
                        {r.runs} {r.runs === 1 ? 'run' : 'runs'}, {usd(r.costUsd)}
                        {r.kind === 'manual' ? `, made on request at ${new Date(r.madeAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
            {current ? <ReportView report={current} /> : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function ReportView({ report: r }: { report: WeeklyReport }) {
  const tiles: [string, string, string?][] = [
    ['Agent time', hoursText(r.agentMs)],
    ['Tokens', r.tokens ? tokensText(r.tokens) : 'Not recorded'],
    ['Estimated cost', usd(r.costUsd), r.costBasis ? 'An estimate, not a bill. Counted by whole days, as the Spending card does' : 'An estimate, not a bill'],
    ['Runs', String(r.runs), `${r.clean} clean, ${r.failed} failed${r.other ? `, ${r.other} stopped` : ''}`],
    ['Tasks moved to done', String(r.tasksFinished)],
    ['Results accepted', String(r.accepted)],
    ['Results sent back', String(r.sentBack)],
    ['Approvals given', String(r.approvalsGiven)],
    ['Runs held by a limit', String(r.held)],
  ];
  return (
    <article className="rp-view" aria-label={`Report for ${weekWords(r)}`}>
      <div className="rp-view__head">
        <h3 className="rp-view__title">Week of {weekWords(r)}</h3>
        <Button variant="secondary" icon={Download} onClick={() => download(r)}>
          Download as Markdown
        </Button>
      </div>
      <dl className="rp-tiles">
        {tiles.map(([label, value, note]) => (
          <div key={label} className="rp-tile">
            <dt>{label}</dt>
            <dd>
              <span className="num">{value}</span>
              {note ? <span className="rp-tile__note">{note}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      <h4 className="rp-sub">Runs by agent</h4>
      {r.byAgent.length ? (
        <div className="rp-tablewrap" role="region" aria-label="Runs by agent" tabIndex={0}>
          <table className="rp-table">
            <caption className="fx-sr">Runs by agent for the week of {weekWords(r)}</caption>
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Runs</th>
                <th scope="col">Clean</th>
                <th scope="col">Failed</th>
                <th scope="col">Time</th>
                <th scope="col">Estimated cost</th>
              </tr>
            </thead>
            <tbody>
              {r.byAgent.map((a) => (
                <tr key={a.agentId}>
                  <th scope="row">{a.name}</th>
                  <td className="num">{a.runs}</td>
                  <td className="num">{a.clean}</td>
                  <td className="num">{a.failed}</td>
                  <td className="num">{hoursText(a.ms)}</td>
                  <td className="num">{usd(a.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rp-none">No agent finished a run this week.</p>
      )}
    </article>
  );
}
