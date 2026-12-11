// Employee request portal: the small pure helpers the store, the Requests page, Home, the rail
// and the arrival animation share. No DOM and no React here, so it is unit-tested on its own (tests/requests-ui.test.ts).
import {
  REQUEST_STATUSES,
  REQUEST_TOOLS,
  type EmployeeRequest,
  type RequestKind,
  type RequestStatus,
  type RequestUrgency,
} from '../../shared/types.ts';

/** The built-in agent that reads every request first. */
export const SERVICE_DESK_ID = 'service-desk';

export const KIND_LABEL: Record<RequestKind, string> = { broke: 'Something broke', change: 'Change', idea: 'Idea' };
export const URGENCY_LABEL: Record<RequestUrgency, string> = { blocking: 'Blocking', week: 'This week', whenever: 'Whenever' };
export const URGENCY_SENTENCE: Record<RequestUrgency, string> = {
  blocking: 'It is blocking their work.',
  week: 'They would like it this week.',
  whenever: 'There is no rush.',
};

/** Statuses that still need somebody: everything except Done and Won't do. */
export const OPEN_STATUSES: readonly RequestStatus[] = ['New', 'Triaged', 'In progress', 'Waiting on you'];
/** The two statuses that wait on the owner or have not been read yet: the rail badge counts these. */
export const ATTENTION_STATUSES: readonly RequestStatus[] = ['New', 'Waiting on you'];

export const isOpenRequest = (r: Pick<EmployeeRequest, 'status'>): boolean => OPEN_STATUSES.includes(r.status);
export const needsAttention = (r: Pick<EmployeeRequest, 'status'>): boolean => ATTENTION_STATUSES.includes(r.status);
export const isClosedRequest = (r: Pick<EmployeeRequest, 'status'>): boolean => r.status === 'Done' || r.status === "Won't do";

export const attentionCount = (list: readonly Pick<EmployeeRequest, 'status'>[]): number => list.filter(needsAttention).length;
export const openCount = (list: readonly Pick<EmployeeRequest, 'status'>[]): number => list.filter(isOpenRequest).length;

/** The area's label from your Settings (the starting list when none is given); free text is shown as typed (it is only ever rendered as plain text). */
export function toolLabel(tool: string | undefined, areas: readonly { id: string; label: string }[] = REQUEST_TOOLS): string {
  if (!tool) return 'Something else';
  return areas.find((t) => t.id === tool)?.label ?? tool;
}

/** Only the first name leaves the data: "Alex Chen" is "Alex". Long or empty names are trimmed or replaced. */
export function firstName(name: string | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  const clean = first.replace(/[<>]/g, '').slice(0, 24);
  return clean || 'a colleague';
}

/** "REQ-0002" sorts by its number, so ids from the data table are the order. Newest first, ties by id. */
export function sortRequests(list: readonly EmployeeRequest[]): EmployeeRequest[] {
  return [...list].sort((a, b) => {
    const t = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (Number.isFinite(t) && t !== 0) return t;
    return b.id - a.id;
  });
}

/** Replace the request with the same id or add it, then keep newest first. Returns a new list. */
export function upsertRequest(list: readonly EmployeeRequest[], req: EmployeeRequest): EmployeeRequest[] {
  const i = list.findIndex((r) => r.id === req.id);
  const next = list.slice();
  if (i === -1) next.push(req);
  else next[i] = req;
  return sortRequests(next);
}

export interface RequestArrival {
  /** Increments on every live arrival, so a listener can tell a new one from a re-render. */
  seq: number;
  id: number;
  ref: string;
  name: string;
  agentId: string;
}

/** The toast when a request lands: "New request REQ-0002 from Alex." */
export function arrivalToast(a: Pick<RequestArrival, 'ref' | 'name'>): string {
  return `New request ${a.ref} from ${firstName(a.name)}.`;
}

/**
 * A live arrival is celebrated once: not during the quiet window after a reconnect (replayed events are history),
 * and never twice for the same request id.
 */
export function shouldCelebrate(nowMs: number, quietUntil: number, seen: ReadonlySet<number>, id: number): boolean {
  if (nowMs < quietUntil) return false;
  return !seen.has(id);
}

/** The pills on the Requests page, in order. */
export type RequestFilter = 'all' | RequestStatus;
export const REQUEST_FILTERS: readonly { value: RequestFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  ...REQUEST_STATUSES.map((s) => ({ value: s as RequestFilter, label: s })),
];

export function filterRequests(list: readonly EmployeeRequest[], filter: RequestFilter): EmployeeRequest[] {
  return filter === 'all' ? [...list] : list.filter((r) => r.status === filter);
}

export function countByStatus(list: readonly Pick<EmployeeRequest, 'status'>[]): Record<RequestFilter, number> {
  const out = { all: list.length } as Record<RequestFilter, number>;
  for (const s of REQUEST_STATUSES) out[s] = 0;
  for (const r of list) out[r.status] += 1;
  return out;
}

/** The linked run ids, newest last as stored, without blanks or repeats. */
export function linkedRunIds(r: Pick<EmployeeRequest, 'runIds'>): string[] {
  return [...new Set((r.runIds ?? []).map((x) => String(x).trim()).filter(Boolean))];
}

/** The answers worth showing for this kind, in question order, as plain text (never HTML). */
export function answerRows(r: Pick<EmployeeRequest, 'kind' | 'answers'>): { label: string; text: string }[] {
  const a = r.answers ?? {};
  const rows =
    r.kind === 'broke'
      ? [
          { label: 'What they were trying to do', text: a.doing },
          { label: 'What happened instead', text: a.happened },
          { label: 'When it happened', text: a.when },
        ]
      : [
          { label: 'What should change', text: a.change },
          { label: 'Why it matters', text: a.why },
        ];
  return rows.filter((x): x is { label: string; text: string } => typeof x.text === 'string' && x.text.trim().length > 0);
}
