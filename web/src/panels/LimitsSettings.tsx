// Settings, "Limits": how much the agents may spend in a day and a month, when to stop starting new work because your Claude
// plan is nearly used up, quiet hours, and the weekly report. Every rule comes from shared/limits.ts, the same code the server
// uses, so a problem is shown here before it is saved. The panel keeps its own draft and its own Save button.
import { useEffect, useState, type ReactNode } from 'react';
import { FileText, Gauge } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { checkLimits, limitsForSave, type LimitsSettings } from '../../../shared/limits.ts';
import type { WeeklyReport } from '../../../shared/reports.ts';
import { WEEKDAY_NAMES } from '../../../shared/cadence.ts';
import { api, path } from '../api.ts';
import { errorText, saveSettings } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { Button, Toggle, cx } from '../ui/kit.tsx';
import { Select } from '../ui/Select.tsx';
import { PanelHead } from './vwKit.tsx';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const DAY_BUTTONS = WEEKDAY_NAMES.map((long, i) => ({ n: i + 1, long, short: long.slice(0, 3) }));

/** What the form holds: the two amounts as text, so a half-typed number is not lost. */
interface Draft {
  daily: string;
  monthly: string;
  planOn: boolean;
  planPct: string;
  quiet: LimitsSettings['quiet'];
  report: LimitsSettings['report'];
}
const toDraft = (l: LimitsSettings): Draft => ({
  daily: l.dailyUsd !== undefined ? String(l.dailyUsd) : '',
  monthly: l.monthlyUsd !== undefined ? String(l.monthlyUsd) : '',
  planOn: l.planGuard.on,
  planPct: String(l.planGuard.pct),
  quiet: { ...l.quiet, days: [...l.quiet.days] },
  report: { ...l.report },
});
const toInput = (d: Draft) => ({
  dailyUsd: d.daily.trim() ? d.daily.trim() : null,
  monthlyUsd: d.monthly.trim() ? d.monthly.trim() : null,
  planGuard: { on: d.planOn, pct: d.planPct.trim() === '' ? NaN : Number(d.planPct) },
  quiet: d.quiet,
  report: d.report,
});

function Row({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="vw-set rs-row">
      <div className="vw-set__text">
        {htmlFor ? (
          <label className="vw-set__label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="vw-set__label">{label}</span>
        )}
        {hint ? <span className="vw-set__hint">{hint}</span> : null}
      </div>
      <div className="vw-set__control rs-control">{children}</div>
    </div>
  );
}

export function LimitsSettingsPanel() {
  const settings = useDashed((s) => s.settings);
  const saved = settings?.limits;
  const [draft, setDraft] = useState<Draft | undefined>(saved ? toDraft(saved) : undefined);
  const [saving, setSaving] = useState(false);
  const [making, setMaking] = useState(false);
  const dirty = !!draft && !!saved && !same(draft, toDraft(saved));

  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    if (saved && !dirty) setDraft(toDraft(saved));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  if (!settings || !draft || !saved) return null;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d));
  const checked = checkLimits(toInput(draft), saved);
  const problem = checked.ok ? '' : checked.error;

  const save = async () => {
    if (!dirty || !checked.ok || saving) return;
    setSaving(true);
    // A cleared amount goes as null so the server removes it (shared/limits.ts limitsForSave).
    const next = await saveSettings({ limits: limitsForSave(checked.value) as unknown as LimitsSettings });
    setSaving(false);
    if (next) {
      setDraft(toDraft(next.limits));
      useDashed.getState().toast('success', 'Limits saved.');
    }
  };

  const makeNow = async () => {
    if (making) return;
    setMaking(true);
    try {
      await api.post<WeeklyReport>(path(ROUTES.reportMake), {});
      useDashed.getState().openAgentEditor({ mode: 'reports' });
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setMaking(false);
    }
  };

  const toggleQuietDay = (n: number) => {
    const days = draft.quiet.days.includes(n) ? draft.quiet.days.filter((d) => d !== n) : [...draft.quiet.days, n].sort((a, b) => a - b);
    set('quiet', { ...draft.quiet, days });
  };

  return (
    <section className="vw-panel" id="settings-limits" aria-label="Limits">
      <PanelHead title="Limits" icon={Gauge} />
      <p className="vw-panel__lead">
        Amounts are the API-equivalent estimate Dashed already shows on every run, in US dollars. It is an estimate of what the work would cost, not a bill. When a limit is reached, work Dashed starts on its own is held, not lost, and starts by itself when the limit allows. Limits save on their own with Save limits below; the rest of Settings saves with Save settings.
      </p>

      <Row label="Daily limit" htmlFor="ls-daily" hint="The most the agents may spend in one day. A day starts at midnight on this computer. Leave it empty for no limit.">
        <span className="ls-money">
          <span aria-hidden>$</span>
          <input id="ls-daily" className="input num ls-amount" inputMode="decimal" value={draft.daily} placeholder="No limit" onChange={(e) => set('daily', e.target.value)} />
        </span>
      </Row>

      <Row label="Monthly limit" htmlFor="ls-monthly" hint="The most the agents may spend in one month. A month starts on the 1st. Leave it empty for no limit.">
        <span className="ls-money">
          <span aria-hidden>$</span>
          <input id="ls-monthly" className="input num ls-amount" inputMode="decimal" value={draft.monthly} placeholder="No limit" onChange={(e) => set('monthly', e.target.value)} />
        </span>
      </Row>

      <Row
        label="Pause new runs when my Claude plan is nearly used up"
        hint="Stops starting new work when your Claude plan is above this share of its 5-hour or weekly limit. It does not apply to a sign-in without plan limits."
      >
        <span className="ls-inline">
          <Toggle checked={draft.planOn} onChange={(v) => set('planOn', v)} label="Pause new runs when my Claude plan is nearly used up" />
          <label className="ls-pct">
            <span className="ls-pct__label">Above</span>
            <input
              className="input num ls-pct__input"
              inputMode="numeric"
              value={draft.planPct}
              disabled={!draft.planOn}
              aria-label="Percent of the plan limit"
              onChange={(e) => set('planPct', e.target.value)}
            />
            <span aria-hidden>%</span>
          </label>
        </span>
      </Row>

      <Row label="Quiet hours" hint="Dashed starts no work on its own during these hours, and holds alerts to send one summary at the end. You can still start work yourself.">
        <span className="ls-stack">
          <span className="ls-inline">
            <Toggle checked={draft.quiet.on} onChange={(v) => set('quiet', { ...draft.quiet, on: v })} label="Quiet hours" />
            <label className="ls-time">
              <span className="ls-pct__label">From</span>
              <input className="input vw-input-time" type="time" value={draft.quiet.from} disabled={!draft.quiet.on} onChange={(e) => set('quiet', { ...draft.quiet, from: e.target.value })} />
            </label>
            <label className="ls-time">
              <span className="ls-pct__label">To</span>
              <input className="input vw-input-time" type="time" value={draft.quiet.to} disabled={!draft.quiet.on} onChange={(e) => set('quiet', { ...draft.quiet, to: e.target.value })} />
            </label>
          </span>
          <span className="vw-days-pick" role="group" aria-label="Quiet hours start on these days">
            {DAY_BUTTONS.map((d) => (
              <button key={d.n} type="button" className="vw-day" aria-pressed={draft.quiet.days.includes(d.n)} title={d.long} disabled={!draft.quiet.on} onClick={() => toggleQuietDay(d.n)}>
                {d.short}
              </button>
            ))}
          </span>
        </span>
      </Row>

      <Row label="Weekly report" hint="The numbers for the last seven days, made from your audit log and kept for 52 weeks. It can also be sent to you as an alert.">
        <span className="ls-stack">
          <span className="ls-inline">
            <Toggle checked={draft.report.on} onChange={(v) => set('report', { ...draft.report, on: v })} label="Weekly report" />
            <label className="ls-time">
              <span className="ls-pct__label">Every</span>
              <span className="ls-day">
                <Select value={String(draft.report.day)} disabled={!draft.report.on} aria-label="Day of the week for the report" onChange={(v) => set('report', { ...draft.report, day: Number(v) })} options={DAY_BUTTONS.map((d) => ({ value: String(d.n), label: d.long }))} />
              </span>
            </label>
            <label className="ls-time">
              <span className="ls-pct__label">at</span>
              <input className="input vw-input-time" type="time" value={draft.report.time} disabled={!draft.report.on} aria-label="Time of day for the report" onChange={(e) => set('report', { ...draft.report, time: e.target.value })} />
            </label>
          </span>
          <span className="ls-inline">
            <Button variant="secondary" icon={FileText} loading={making} onClick={() => void makeNow()}>
              Make the report now
            </Button>
            <Button variant="quiet" onClick={() => useDashed.getState().openAgentEditor({ mode: 'reports' })}>
              See past reports
            </Button>
          </span>
        </span>
      </Row>

      <div className="rs-save">
        <span className={cx('rs-save__text', problem && 'ls-problem')} aria-live="polite" role={problem ? 'alert' : undefined}>
          {problem || (dirty ? 'You have changes that are not saved yet.' : 'Everything here is saved.')}
        </span>
        <Button variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(toDraft(saved))}>
          Discard
        </Button>
        <Button variant="primary" loading={saving} disabled={!dirty || !checked.ok} onClick={() => void save()}>
          Save limits
        </Button>
      </div>
    </section>
  );
}
