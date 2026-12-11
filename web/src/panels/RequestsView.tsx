// Requests: what staff send from the request form. The Service Desk agent reads each one,
// picks an agent and writes its brief; this page shows every request, who it is from (first name only), what the
// Service Desk decided and which runs it started, and lets the owner close, decline, reopen or re-read one.
// Everything staff typed is untrusted text: it is only ever rendered as plain text, never as HTML or Markdown.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { Check, Inbox, MessageSquarePlus, RotateCcw, ScanSearch, TriangleAlert, X } from 'lucide-react';
import { ROUTES, type RequestUpdateRequest } from '../../../shared/api.ts';
import { REQUEST_STATUSES, type AgentDef, type EmployeeRequest, type RequestStatus, type Run } from '../../../shared/types.ts';
import { AgentAvatar, Button, Drawer, NumberTicker, TimeAgo, cx } from '../ui/kit.tsx';
import { BulkBar, DayStrip, DeltaPill, Pop, SelectBox, TrendEmpty } from '../ui/insightKit.tsx';
import { coverageFloor, deltaInfo, makeTrend, pruneSelected, requestFacts, spanParts, toggleSelected, vsYesterday } from '../ui/insight.ts';
import { api, path } from '../api.ts';
import { RUN_STATUS_LABEL, errorText, useAgentMap, useLastDefined, useNow } from '../hooks.ts';
import { Select } from '../ui/Select.tsx';
import { RequestLinkCard } from './RequestLink.tsx';
import { useDashed } from '../store.ts';
import { motionReduced } from '../fx/prefs.ts';
import { SNAP } from '../fx/motion.ts';
import {
  KIND_LABEL,
  REQUEST_FILTERS,
  URGENCY_LABEL,
  answerRows,
  attentionCount,
  countByStatus,
  filterRequests,
  firstName,
  isClosedRequest,
  linkedRunIds,
  openCount,
  toolLabel,
  type RequestFilter,
} from '../requests.ts';
import { Badge, PageHero, type BadgeTone } from './vwKit.tsx';
import './views.css';
import './requests.css';

export const STATUS_TONE: Record<RequestStatus, BadgeTone> = {
  New: 'info',
  Triaged: 'neutral',
  'In progress': 'info',
  'Waiting on you': 'warning',
  Done: 'success',
  "Won't do": 'neutral',
};
/** Dots mark the states that are live or wait for somebody. */
const STATUS_DOT: ReadonlySet<RequestStatus> = new Set<RequestStatus>(['New', 'In progress', 'Waiting on you']);

export function StatusBadge({ status }: { status: RequestStatus }) {
  return (
    <Badge tone={STATUS_TONE[status]} dot={STATUS_DOT.has(status)}>
      {status}
    </Badge>
  );
}

const SEVERITY_TONE = { high: 'danger', medium: 'warning', low: 'neutral' } as const;
const SEVERITY_WORD = { high: 'High severity', medium: 'Medium severity', low: 'Low severity' } as const;
const CATEGORY_WORD = { bug: 'A fault', change: 'A change', idea: 'An idea', question: 'A question', unclear: 'Not clear yet' } as const;

// The filter survives switching views for the rest of this visit.
const memory: { filter: RequestFilter } = { filter: 'all' };

export default function RequestsView() {
  const requests = useDashed((s) => s.requests);
  const ready = useDashed((s) => s.ready);
  const connected = useDashed((s) => s.connected);
  const status = useDashed((s) => s.status?.requests);
  const agents = useAgentMap();
  const areas = useDashed((s) => s.settings?.requestDesk.areas);
  const selectRequest = useDashed((s) => s.selectRequest);
  const [filter, setFilterState] = useState<RequestFilter>(memory.filter);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  // Rows that arrive after the page opened slide in once; opening the page never replays that.
  const [seenAtOpen] = useState(() => new Set(requests.map((r) => r.id)));
  const [first, setFirst] = useState(true);
  useEffect(() => {
    const id = requestAnimationFrame(() => setFirst(false));
    return () => cancelAnimationFrame(id);
  }, []);

  const setFilter = (v: RequestFilter) => {
    memory.filter = v;
    setFilterState(v);
  };
  const counts = useMemo(() => countByStatus(requests), [requests]);
  // A request that leaves the list (closed by someone else, or aged out) also leaves the selection.
  const selected = useMemo(() => pruneSelected(picked, new Set(requests.map((r) => String(r.id)))), [picked, requests]);
  const toggle = useCallback((id: number) => setPicked((cur) => toggleSelected(cur, String(id))), []);
  const clearPicked = useCallback(() => setPicked(new Set()), []);
  const rows = useMemo(() => filterRequests(requests, filter), [requests, filter]);
  const open = openCount(requests);

  const loading = !ready && requests.length === 0;
  const failed = status?.state === 'error';

  const sub = !requests.length
    ? 'Requests sent through your link appear here as soon as they arrive.'
    : `${open} open, ${requests.length} in all. The Service Desk reads each request first and picks the agent to look at it.`;

  return (
    <div className="vw vw-requests">
      <header className="vw-head">
        <div className="vw-head__text">
          <h1>Requests</h1>
          <p className="vw-sub">{sub}</p>
        </div>
      </header>

      <RequestLinkCard />

      {failed ? (
        <div className="vw-banner vw-banner--coral" role="status">
          <TriangleAlert aria-hidden />
          <div className="vw-banner__body">
            <div className="vw-banner__title">The request list did not answer</div>
            <p className="vw-banner__text">
              {(status?.detail ?? 'The last check failed.').trim()}
              {requests.length ? ' The list below is from the last good check.' : ''}
            </p>
          </div>
        </div>
      ) : null}

      {requests.length ? <RequestsBento requests={requests} /> : null}

      <div className="rq-pills" role="group" aria-label="Filter requests by status">
        {REQUEST_FILTERS.map((f) => (
          <button key={f.value} type="button" className="rq-pill" aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
            {f.label}
            <Pop k={counts[f.value]} className="rq-pill__n">
              <NumberTicker value={counts[f.value]} />
            </Pop>
          </button>
        ))}
        <span className="vw-filterbar__count" aria-live="polite">
          {connected ? '' : 'Reconnecting to Dashed.'}
        </span>
      </div>

      {loading ? (
        <div className="rq-skel" aria-busy="true" aria-label="Loading requests">
          {[0, 1, 2].map((i) => (
            <span key={i} className="vw-skel" style={{ height: 68, borderRadius: 16 }} />
          ))}
        </div>
      ) : !requests.length ? (
        <div className="vw-empty-panel">
          <div className="empty">
            <span className="empty__icon">
              <Inbox width={20} height={20} aria-hidden />
            </span>
            <div className="empty__title" style={{ maxWidth: 460 }}>
              No requests yet. Share your link and they will appear here.
            </div>
          </div>
        </div>
      ) : !rows.length ? (
        <div className="vw-empty-panel">
          <div className="empty">
            <span className="empty__icon">
              <Inbox width={20} height={20} aria-hidden />
            </span>
            <div className="empty__title">Nothing here</div>
            <div style={{ maxWidth: 420, fontSize: 'var(--fs-15)' }}>No request has the status {filter === 'all' ? 'you picked' : filter}. Pick another status to see the rest.</div>
            <Button variant="quiet" onClick={() => setFilter('all')}>
              Show all
            </Button>
          </div>
        </div>
      ) : (
        <ul className={cx('rq-list', selected.size > 0 && 'has-selection')} aria-label="Requests, newest first">
          {rows.map((r) => (
            <RequestRow
              key={r.id}
              request={r}
              agent={agents[r.agentId ?? r.triage?.agentId ?? '']}
              areas={areas}
              fresh={!first && !seenAtOpen.has(r.id)}
              selected={selected.has(String(r.id))}
              onToggle={toggle}
              onOpen={() => selectRequest(r.id)}
            />
          ))}
        </ul>
      )}

      <RequestsBulk selected={selected} requests={requests} onClear={clearPicked} />
      <RequestDrawer />
    </div>
  );
}

// ---------------------------------------------------------------- the bento header

const DAY_CAPTION = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  } catch {
    return null;
  }
})();
const dayCaption = (ms: number): string => (DAY_CAPTION ? DAY_CAPTION.format(ms) : new Date(ms).toDateString());

/** Three small cards and a strip of days: what is open, how fast the Service Desk reads, how often the answer is no. */
function RequestsBento({ requests }: { requests: EmployeeRequest[] }) {
  const facts = useMemo(() => requestFacts(requests), [requests]);
  const now = useNow(60_000);
  const attention = attentionCount(requests);
  const { trend, compare } = useMemo(() => {
    const times = requests.map((r) => Date.parse(r.createdAt));
    // The page holds the newest 100 requests, so an older day may be missing and is left out, never drawn as quiet.
    const floor = coverageFloor(times, 100);
    return { trend: makeTrend(times.map((t) => ({ t })), 14, now, floor), compare: vsYesterday(times, now, floor) };
  }, [requests, now]);
  const delta = compare ? deltaInfo(compare.today, compare.yesterday) : null;
  const read = facts.medianTriageMs === null ? null : spanParts(facts.medianTriageMs);
  const wont = facts.wontDoShare === null ? null : Math.round(facts.wontDoShare * 100);
  return (
    <section className="rq-bento" aria-label="Requests at a glance">
      <PageHero
        className="rq-card rq-card--hero"
        label="Open requests"
        value={facts.open}
        delta={delta && delta.dir !== 'flat' ? <DeltaPill delta={delta} /> : null}
        note={
          <>
            {attention ? `${attention} ${attention === 1 ? 'needs' : 'need'} a look from you` : 'Nothing is waiting on you'}
            {compare ? `. ${compare.today} sent today, ${compare.yesterday} by this time yesterday` : ''}
          </>
        }
      />
      <article className="rq-card">
        <span className="rq-card__label">Time to be read</span>
        {read ? <NumberTicker value={read.value} unit={read.unit} className="rq-card__value" /> : <span className="rq-card__none">Not read yet</span>}
        <span className="rq-card__sub">{read ? `Typical wait for the Service Desk, from ${facts.triaged} ${facts.triaged === 1 ? 'request' : 'requests'}` : 'It shows once the Service Desk has read one'}</span>
      </article>
      <article className="rq-card">
        <span className="rq-card__label">Closed as won't do</span>
        {wont !== null ? <NumberTicker value={wont} unit="%" className="rq-card__value" /> : <span className="rq-card__none">Nothing closed yet</span>}
        <span className="rq-card__sub">{wont !== null ? `Of ${facts.closed} closed ${facts.closed === 1 ? 'request' : 'requests'}` : 'It shows once a request is done or declined'}</span>
      </article>
      <article className="rq-card rq-card--wide tone-black">
        <span className="rq-card__label">{trend.ready ? `Sent, last ${trend.buckets.length} days` : 'Sent each day'}</span>
        {trend.ready ? (
          <DayStrip values={trend.buckets.map((b) => b.count)} labels={trend.buckets.map((b) => dayCaption(b.start))} noun="request" label={`Requests sent each day, last ${trend.buckets.length} days`} />
        ) : (
          <TrendEmpty>A picture of the days appears once requests have come in on two different days.</TrendEmpty>
        )}
      </article>
    </section>
  );
}

// ---------------------------------------------------------------- the bulk bar

type BulkKind = 'Done' | "Won't do";

/**
 * Close the selected requests. Closing is final here, so the bar asks once, says how many requests will close, and
 * offers no undo afterwards.
 */
function RequestsBulk({ selected, requests, onClear }: { selected: ReadonlySet<string>; requests: EmployeeRequest[]; onClear: () => void }) {
  const [confirming, setConfirming] = useState<BulkKind | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = useMemo(() => requests.filter((r) => selected.has(String(r.id))), [requests, selected]);
  const open = chosen.filter((r) => !isClosedRequest(r));
  useEffect(() => {
    if (!selected.size) setConfirming(null);
  }, [selected.size]);
  const run = async (kind: BulkKind) => {
    if (busy) return;
    setBusy(true);
    let ok = 0;
    let failed = 0;
    for (const r of open) {
      try {
        const res = await api.patch<unknown>(path(ROUTES.requestUpdate, { id: String(r.id) }), { status: kind } satisfies RequestUpdateRequest);
        const echoed = res as Partial<EmployeeRequest> | undefined;
        if (echoed && typeof echoed.id === 'number' && typeof echoed.ref === 'string' && typeof echoed.status === 'string') {
          useDashed.getState().apply({ t: 'request', request: echoed as EmployeeRequest });
        }
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    setBusy(false);
    setConfirming(null);
    onClear();
    const word = kind === 'Done' ? 'marked done' : "closed as won't do";
    const toast = useDashed.getState().toast;
    if (failed) toast('error', `${ok} ${ok === 1 ? 'request was' : 'requests were'} ${word}. ${failed} could not be updated.`);
    else toast('success', `${ok} ${ok === 1 ? 'request' : 'requests'} ${word}.`);
  };
  return (
    <BulkBar count={selected.size} onClear={onClear} label="Actions for the selected requests">
      {confirming ? (
        <>
          <span className="bulk__note">
            {open.length} {open.length === 1 ? 'request closes' : 'requests close'} and this cannot be taken back.
          </span>
          <Button variant="primary" size="sm" loading={busy} onClick={() => void run(confirming)}>
            {confirming === 'Done' ? 'Mark done' : "Close as won't do"}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(null)}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <Button variant="secondary" size="sm" icon={Check} disabled={!open.length} onClick={() => setConfirming('Done')}>
            Mark done
          </Button>
          <Button variant="secondary" size="sm" icon={X} disabled={!open.length} onClick={() => setConfirming("Won't do")}>
            Won't do
          </Button>
          {!open.length ? <span className="bulk__note">These are already closed.</span> : null}
        </>
      )}
    </BulkBar>
  );
}

// ---------------------------------------------------------------- one row

function RequestRow({
  request: r,
  agent,
  areas,
  fresh,
  selected,
  onToggle,
  onOpen,
}: {
  request: EmployeeRequest;
  agent?: AgentDef;
  areas?: readonly { id: string; label: string }[];
  fresh: boolean;
  selected: boolean;
  onToggle: (id: number) => void;
  onOpen: () => void;
}) {
  const animate = fresh && !motionReduced();
  return (
    <motion.li
      className={cx('rq-item', fresh && 'is-fresh', selected && 'is-selected')}
      initial={animate ? { opacity: 0, y: -10, scale: 0.985 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SNAP}
    >
      <SelectBox className="sel-check--reveal rq-item__check" checked={selected} onChange={() => onToggle(r.id)} label={`Select ${r.ref}`} />
      <button type="button" className="rq-row" data-kn-row onClick={onOpen} aria-label={`${r.ref}, ${r.title}, ${r.status}. Open details.`}>
        <span className="rq-row__ref num">{r.ref}</span>
        <span className="rq-row__main">
          <span className="rq-row__title">{r.title}</span>
          <span className="rq-row__meta">
            <Badge tone={r.kind === 'broke' ? 'danger' : 'neutral'}>{KIND_LABEL[r.kind] ?? r.kind}</Badge>
            <span className="rq-row__tool">{toolLabel(r.tool, areas)}</span>
          </span>
        </span>
        <span className="rq-row__who">{firstName(r.name)}</span>
        <span className={cx('rq-row__urgency', r.urgency === 'blocking' && 'is-blocking')}>{URGENCY_LABEL[r.urgency] ?? r.urgency}</span>
        <span className="rq-row__status">
          <StatusBadge status={r.status} />
        </span>
        <span className="rq-row__agent" title={agent ? `${agent.name} has this one` : 'No agent yet'}>
          {agent ? <AgentAvatar agent={agent} size={28} /> : <span className="rq-row__noagent" aria-hidden />}
        </span>
        <span className="rq-row__time">
          <TimeAgo iso={r.createdAt} />
        </span>
      </button>
    </motion.li>
  );
}

// ---------------------------------------------------------------- the drawer

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rq-sec">
      <h3 className="rq-sec__title">{title}</h3>
      {children}
    </section>
  );
}

function RequestDrawer() {
  const selectedId = useDashed((s) => s.selectedRequestId);
  const requests = useDashed((s) => s.requests);
  const selectRequest = useDashed((s) => s.selectRequest);
  const current = selectedId === undefined ? undefined : requests.find((r) => r.id === selectedId);
  const request = useLastDefined(current);
  const open = selectedId !== undefined;
  const close = () => selectRequest(undefined);
  return (
    <Drawer
      open={open}
      onClose={close}
      width={640}
      title={
        <span className="dtitle">
          <span className="dtitle__name">{request?.title ?? 'Request'}</span>
          <span className="dtitle__sub">{request ? `${request.ref} · ${firstName(request.name)}` : ''}</span>
        </span>
      }
      actions={request ? <StatusBadge status={request.status} /> : null}
      footer={request ? <RequestActions key={request.id} request={request} onClosed={close} /> : undefined}
    >
      {request ? <RequestBody request={request} stale={open && !current} /> : null}
    </Drawer>
  );
}

function RequestBody({ request: r, stale }: { request: EmployeeRequest; stale: boolean }) {
  const agents = useAgentMap();
  const runs = useDashed((s) => s.runs);
  const selectRun = useDashed((s) => s.selectRun);
  const selectRequest = useDashed((s) => s.selectRequest);
  const areas = useDashed((s) => s.settings?.requestDesk.areas);
  const answers = answerRows(r);
  const t = r.triage;
  const chosen = agents[t?.agentId ?? r.agentId ?? ''];
  const runIds = linkedRunIds(r);
  const runById = useMemo(() => new Map(runs.map((x) => [x.id, x])), [runs]);
  const openRun = (id: string) => {
    selectRequest(undefined);
    selectRun(id);
  };
  return (
    <div className="rq-body">
      {stale ? <p className="vw-notice">This request has left the recent list, so what you see here may be out of date.</p> : null}
      <dl className="rq-spec">
        <div>
          <dt>Kind</dt>
          <dd>{KIND_LABEL[r.kind] ?? r.kind}</dd>
        </div>
        <div>
          <dt>Area</dt>
          <dd>{toolLabel(r.tool, areas)}</dd>
        </div>
        <div>
          <dt>How soon</dt>
          <dd className={cx(r.urgency === 'blocking' && 'is-blocking')}>{URGENCY_LABEL[r.urgency] ?? r.urgency}</dd>
        </div>
        <div>
          <dt>Sent</dt>
          <dd>
            <TimeAgo iso={r.createdAt} />
          </dd>
        </div>
      </dl>

      <Section title={`What ${firstName(r.name)} wrote`}>
        {answers.length ? (
          <dl className="rq-answers">
            {answers.map((a) => (
              <div key={a.label}>
                <dt>{a.label}</dt>
                <dd className="rq-text">{a.text}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="vw-muted">No details were written.</p>
        )}
      </Section>

      <PersonSection request={r} />

      {r.latestUpdate?.trim() ? (
        <Section title="Latest update">
          <p className="rq-text">{r.latestUpdate}</p>
        </Section>
      ) : null}

      <Section title="Service Desk">
        {t ? (
          <div className="rq-triage">
            <p className="rq-text rq-triage__summary">{t.summary}</p>
            <div className="rq-triage__chips">
              <Badge tone={SEVERITY_TONE[t.severity] ?? 'neutral'}>{SEVERITY_WORD[t.severity] ?? t.severity}</Badge>
              <Badge tone="neutral">{CATEGORY_WORD[t.category] ?? t.category}</Badge>
              <Badge tone={t.autoStarted ? 'info' : 'warning'}>{t.autoStarted ? 'Started straight away' : 'Waiting for you'}</Badge>
            </div>
            <div className="rq-triage__agent">
              {chosen ? <AgentAvatar agent={chosen} size={32} /> : null}
              <span>
                <span className="rq-triage__label">Chosen agent</span>
                <span className="rq-triage__name">{chosen?.name ?? t.agentId}</span>
              </span>
            </div>
            <details className="rq-brief">
              <summary>The brief the agent was given</summary>
              <pre className="rq-text rq-brief__text">{t.prompt}</pre>
            </details>
          </div>
        ) : (
          <p className="vw-muted">The Service Desk has not read this request yet. It reads new ones within a minute or so.</p>
        )}
      </Section>

      <Section title="Runs">
        {runIds.length ? (
          <ul className="rq-runs">
            {runIds.map((id) => (
              <RunLink key={id} id={id} run={runById.get(id)} agent={runById.get(id) ? agents[runById.get(id)!.agentId] : undefined} onOpen={openRun} />
            ))}
          </ul>
        ) : (
          <p className="vw-muted">No agent has started on this yet.</p>
        )}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------- what the person sees

/** Sends one change to a request and shows the answer at once (the live feed sends it too). */
async function sendUpdate(r: EmployeeRequest, body: RequestUpdateRequest, ok: string): Promise<boolean> {
  const st = useDashed.getState();
  try {
    const res = await api.patch<unknown>(path(ROUTES.requestUpdate, { id: String(r.id) }), body);
    const echoed = res as Partial<EmployeeRequest> | undefined;
    if (echoed && typeof echoed.id === 'number' && typeof echoed.ref === 'string' && typeof echoed.status === 'string') st.apply({ t: 'request', request: echoed as EmployeeRequest });
    st.toast('success', ok);
    return true;
  } catch (err) {
    st.toast('error', `${r.ref} was not updated. ${errorText(err)}`);
    return false;
  }
}

/**
 * The status page for this request: the lines the person can read, a status picker and a box for a note to them. Only
 * fixed sentences and notes you type are ever added, so nothing an agent wrote can reach them.
 */
function PersonSection({ request: r }: { request: EmployeeRequest }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'note' | 'status' | undefined>();
  const trimmed = note.trim();
  const timeline = r.timeline ?? [];
  return (
    <Section title="What the person sees">
      <p className="vw-muted">{firstName(r.name)} can open a private status page for this request. It shows only the lines below, never what they wrote to you, their email or anything an agent did.</p>
      {timeline.length ? (
        <ol className="rq-timeline" aria-label="Lines on the status page, newest first">
          {[...timeline].reverse().map((e, i) => (
            <li key={i}>
              <span className="rq-timeline__when">
                <TimeAgo iso={e.at} />
              </span>
              <span className="rq-timeline__text rq-text">{e.text}</span>
            </li>
          ))}
        </ol>
      ) : null}
      <div className="rq-person">
        <div className="field">
          <span className="field__label">Status</span>
          <Select<RequestStatus>
            aria-label="Status"
            value={r.status}
            searchable={false}
            disabled={!!busy}
            onChange={async (v) => {
              setBusy('status');
              await sendUpdate(r, { status: v }, `${r.ref} is now ${v}.`);
              setBusy(undefined);
            }}
            options={REQUEST_STATUSES.map((s) => ({ value: s, label: s }))}
          />
          <span className="field__hint">Changing the status adds one short line to the status page.</span>
        </div>
        <label className="field">
          <span className="field__label">Add a note for the person who asked</span>
          <textarea
            className="textarea"
            rows={3}
            maxLength={1500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="A sentence they will understand."
          />
          <span className="field__hint">They will see this note exactly as you type it. Leave out anything private.</span>
        </label>
        <div className="rq-actions__row">
          <Button
            variant="secondary"
            icon={MessageSquarePlus}
            loading={busy === 'note'}
            disabled={!trimmed || !!busy}
            onClick={async () => {
              setBusy('note');
              const ok = await sendUpdate(r, { note: trimmed }, 'The note was added to the status page.');
              setBusy(undefined);
              if (ok) setNote('');
            }}
          >
            Add note
          </Button>
        </div>
      </div>
    </Section>
  );
}

function RunLink({ id, run, agent, onOpen }: { id: string; run?: Run; agent?: AgentDef; onOpen: (id: string) => void }) {
  if (!run) {
    return (
      <li className="rq-run is-missing">
        <span className="rq-run__title">This run is no longer in the recent list.</span>
        <span className="rq-run__id num">{id}</span>
      </li>
    );
  }
  return (
    <li>
      <button type="button" className="rq-run" onClick={() => onOpen(id)}>
        {agent ? <AgentAvatar agent={agent} size={28} /> : null}
        <span className="rq-run__main">
          <span className="rq-run__title">{run.title || 'Untitled run'}</span>
          <span className="rq-run__sub">{agent?.name ?? run.agentId}</span>
        </span>
        <Badge tone="neutral">{RUN_STATUS_LABEL[run.status] ?? run.status}</Badge>
      </button>
    </li>
  );
}

// ---------------------------------------------------------------- actions

type Busy = 'done' | 'wontdo' | 'reopen' | 'triage' | undefined;

function RequestActions({ request: r, onClosed }: { request: EmployeeRequest; onClosed: () => void }) {
  const [busy, setBusy] = useState<Busy>();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState('');
  const toast = useDashed((s) => s.toast);
  const closed = isClosedRequest(r);

  const update = async (kind: Exclude<Busy, 'triage' | undefined>, body: RequestUpdateRequest, ok: string, closeAfter: boolean) => {
    if (busy) return;
    setBusy(kind);
    try {
      const res = await api.patch<unknown>(path(ROUTES.requestUpdate, { id: String(r.id) }), body);
      const echoed = res as Partial<EmployeeRequest> | undefined;
      // The server also sends a live event; when the reply carries the request itself, show it at once.
      if (echoed && typeof echoed === 'object' && typeof echoed.id === 'number' && typeof echoed.ref === 'string' && typeof echoed.status === 'string') {
        useDashed.getState().apply({ t: 'request', request: echoed as EmployeeRequest });
      }
      toast('success', ok);
      setDeclining(false);
      setNote('');
      if (closeAfter) onClosed();
    } catch (err) {
      toast('error', `${r.ref} was not updated. ${errorText(err)}`);
    } finally {
      setBusy(undefined);
    }
  };

  const triageAgain = async () => {
    if (busy) return;
    setBusy('triage');
    try {
      await api.post<unknown>(path(ROUTES.requestTriage, { id: String(r.id) }), {});
      toast('info', `The Service Desk is reading ${r.ref} again.`);
    } catch (err) {
      toast('error', `The Service Desk could not read ${r.ref} again. ${errorText(err)}`);
    } finally {
      setBusy(undefined);
    }
  };

  const trimmed = note.trim();
  return (
    <div className="rq-actions">
      {declining ? (
        <div className="rq-decline">
          <label className="field">
            <span className="field__label">Why will this not be done? (optional)</span>
            <textarea
              className="textarea"
              rows={3}
              maxLength={1500}
              value={note}
              autoFocus
              onChange={(e) => setNote(e.target.value)}
              placeholder="A sentence the person will understand."
            />
            <span className="field__hint">The person will see this note on their status page. Leave out anything private.</span>
          </label>
          <div className="rq-actions__row">
            <Button variant="primary" icon={X} loading={busy === 'wontdo'} disabled={!!busy} onClick={() => void update('wontdo', { status: "Won't do", ...(trimmed ? { note: trimmed } : {}) }, `${r.ref} closed as won't do.`, true)}>
              Close as won't do
            </Button>
            <Button variant="ghost" disabled={!!busy} onClick={() => setDeclining(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="rq-actions__row">
          {closed ? (
            <Button variant="primary" icon={RotateCcw} loading={busy === 'reopen'} disabled={!!busy} onClick={() => void update('reopen', { status: r.triage ? 'Triaged' : 'New' }, `${r.ref} reopened.`, false)}>
              Reopen
            </Button>
          ) : (
            <>
              <Button variant="primary" icon={Check} loading={busy === 'done'} disabled={!!busy} onClick={() => void update('done', { status: 'Done' }, `${r.ref} marked done.`, true)}>
                Mark done
              </Button>
              <Button variant="quiet" icon={X} disabled={!!busy} onClick={() => setDeclining(true)}>
                Won't do
              </Button>
            </>
          )}
          <Button variant="quiet" icon={ScanSearch} loading={busy === 'triage'} disabled={!!busy} onClick={() => void triageAgain()}>
            Run Service Desk again
          </Button>
        </div>
      )}
    </div>
  );
}
