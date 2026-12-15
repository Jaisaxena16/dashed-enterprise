// Settings: the Activity log (what happened in Dashed, newest first, with a filter and a Download) and Backups (a button
// that copies your data into a timestamped folder). Both read the server's own records, never the browser's.
import { useCallback, useEffect, useState } from 'react';
import { Download, History, RefreshCw, Save } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import type { AuditItem, BackupItem } from '../../../shared/api.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { Button, Spinner, TimeAgo } from '../ui/kit.tsx';
import { Select } from '../ui/Select.tsx';
import { PanelHead } from './vwKit.tsx';
import { ACTIVITY_KINDS, ALL_KINDS, actorLabel, auditPath, bytesText, kindLabel, readableTimes } from './activityLogic.ts';

const FILTERS = [{ value: ALL_KINDS, label: 'All activity' }, ...ACTIVITY_KINDS];

export function ActivityPanel() {
  const [kind, setKind] = useState<string>(ALL_KINDS);
  const [items, setItems] = useState<AuditItem[] | undefined>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (k: string) => {
    setLoading(true);
    setError(undefined);
    try {
      const out = await api.get<{ items: AuditItem[] }>(auditPath({ kind: k, limit: 100 }));
      setItems(out.items);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(kind);
  }, [kind, load]);

  return (
    <section className="vw-panel" aria-label="Activity log" data-activity-panel>
      <PanelHead title="Activity log" icon={History} />
      <p className="vw-panel__lead">
        Dashed keeps a line for every run, approval, task, agent and settings change, and every request that arrives. The log is only ever added to, and nothing in it is
        deleted. It never holds passwords or keys. The list shows the newest 100 lines; the download has every line.
      </p>
      <div className="act-bar">
        <label className="act-bar__label" htmlFor="act-kind">
          Show
        </label>
        <Select<string> id="act-kind" wrapClassName="sel--auto" value={kind} onChange={setKind} menuMinWidth={240} options={FILTERS} />
        <Button variant="quiet" icon={RefreshCw} onClick={() => void load(kind)} disabled={loading} data-activity-refresh>
          Refresh
        </Button>
        <span className="act-bar__spacer" />
        <a className="btn btn--quiet" href={auditPath({ kind, format: 'csv' })} download data-activity-download-csv>
          <Download aria-hidden />
          Download
        </a>
        <a className="btn btn--ghost" href={auditPath({ kind, format: 'jsonl' })} download data-activity-download-jsonl>
          JSON lines
        </a>
      </div>
      {error ? (
        <p className="vw-field__error" role="alert">
          {error}
        </p>
      ) : null}
      {!items && !error ? <Spinner /> : null}
      {items && items.length === 0 ? <p className="vw-muted act-empty">Nothing has been recorded for this filter yet.</p> : null}
      {items && items.length ? (
        <ol className="vw-list act-list" data-activity-list aria-live="polite" tabIndex={0} aria-label="Recent activity">
          {items.map((e, i) => (
            <li key={`${e.ts}-${i}`} className="act-row">
              <span className="act-row__kind">{kindLabel(e.kind)}</span>
              <span className="act-row__summary">{readableTimes(e.summary)}</span>
              <span className="act-row__meta">
                {actorLabel(e.actor)} <TimeAgo iso={e.ts} />
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

export function BackupsPanel() {
  const [items, setItems] = useState<BackupItem[] | undefined>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setItems((await api.get<{ items: BackupItem[] }>(path(ROUTES.backups))).items);
    } catch {
      setItems([]);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const backUp = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const made = await api.post<BackupItem>(path(ROUTES.backupNow));
      useDashed.getState().toast('success', `Backup made: ${made.files} files, ${bytesText(made.bytes)}.`);
      await load();
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const last = items?.[0];
  return (
    <section className="vw-panel" aria-label="Backups" data-backups-panel>
      <PanelHead title="Backups" icon={Save} />
      <p className="vw-panel__lead">
        A backup is a copy of your tasks, agents, settings, runs and activity log in a timestamped folder inside your data folder. Dashed makes one by itself once a day and keeps
        the newest 10. Sign-in keys, logs and the request form&apos;s secret link are left out on purpose. To restore one, stop Dashed and run npm run restore with the folder.
      </p>
      <div className="act-bar">
        <Button variant="quiet" icon={Save} loading={busy} onClick={() => void backUp()} data-backup-now>
          Back up now
        </Button>
        <span className="vw-muted" data-backup-last>
          {items === undefined ? (
            ''
          ) : last ? (
            <>
              Last backup <TimeAgo iso={last.created} />, {last.files} files, {bytesText(last.bytes)}.{' '}
              {items.length === 1 ? 'One backup is kept.' : `${items.length} backups are kept.`}
            </>
          ) : (
            'No backup has been made yet.'
          )}
        </span>
      </div>
    </section>
  );
}
