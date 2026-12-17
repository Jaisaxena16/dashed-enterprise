// Requests sent through the request desk (server/request-desk.ts), kept in your own data folder as the JsonStore key
// "requests". Nothing leaves this computer.
//
// - Refs run REQ-0001 upward and never repeat: the next number is stored with the list, so deleting a request frees nothing.
// - Each request has a status token. Only its SHA-256 is stored, and it is compared in constant time.
// - The timeline is what the person sees on their status page. It is safe by construction: an entry is either one of the
//   fixed sentences below (written when the status changes) or a note you typed for the person. Text an agent wrote is
//   never put there, not even by a bug in a caller, because `update` has no way to take timeline text.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  EmployeeRequest,
  IntegrationStatus,
  RequestAnswers,
  RequestKind,
  RequestStatus,
  RequestTimelineEntry,
  RequestTriage,
  RequestUrgency,
} from '../../shared/types.ts';
import { REQUEST_STATUSES } from '../../shared/types.ts';
import type { BaseDeps } from '../contracts.ts';
import { HttpError } from '../http.ts';
import { redactSecrets, truncate } from '../redact.ts';

export const KEEP = 100;
/** The file holds more than the list shows; once it passes this, the oldest closed requests are dropped. */
const MAX_STORED = 1000;
const MAX_TIMELINE = 200;
const MAX_ANSWER = 2000;
const MAX_NOTE = 1500;
const RETRY_EVERY_MS = 60_000;

const KINDS: readonly RequestKind[] = ['broke', 'change', 'idea'];
const URGENCIES: readonly RequestUrgency[] = ['blocking', 'week', 'whenever'];

/** The fields Dashed changes on a request. runIds is the list of runs an agent started for it. */
export interface RequestPatch {
  status?: RequestStatus;
  agentId?: string;
  latestUpdate?: string;
  runIds?: string[];
}

/** What the request form sends, already checked by the desk. The store still trims every field to its limit. */
export interface NewRequest {
  name: string;
  email: string;
  area: string;
  kind: RequestKind;
  urgency: RequestUrgency;
  title: string;
  details: RequestAnswers;
}

/** What the person's status page shows. No email, no agent, no run. */
export interface PublicStatus {
  ref: string;
  title: string;
  status: RequestStatus;
  timeline: RequestTimelineEntry[];
}

export interface Requests {
  /** The newest KEEP requests, newest first. */
  list(): EmployeeRequest[];
  get(id: number): EmployeeRequest | undefined;
  /**
   * False while the request file is held read-only because another program kept it locked at start: the list shown is the
   * older .bak copy (or nothing), so a request missing from it is unknown, not deleted.
   */
  known(): boolean;
  status(): IntegrationStatus['requests'];
  /** Starts handing untriaged requests to onPending, now and then once a minute (a failed read is tried again). */
  start(): void;
  stop(): void;
  /** Hands the untriaged requests to onPending now. Answers the list. */
  refresh(): Promise<EmployeeRequest[]>;
  /** Stores a new request, tells the web app once, and gives the person their status token (it is never stored in the clear). */
  create(input: NewRequest): { request: EmployeeRequest; statusToken: string };
  /** Changes a request. A new status adds one fixed sentence to the timeline. */
  update(id: number, patch: RequestPatch): Promise<EmployeeRequest>;
  /** Adds a note you typed for the person to the timeline. */
  addUpdate(ref: string, text: string): EmployeeRequest;
  /** Stores the Service Desk's reading of a request. */
  setTriage(id: number, triage: RequestTriage): EmployeeRequest | undefined;
  /** Called with the requests still waiting for triage (status New, no triage yet). */
  onPending(fn: (rows: EmployeeRequest[]) => void): void;
  /** The status page's data when the ref and token match, otherwise undefined. The token check is constant time. */
  statusFor(ref: string, token: string): PublicStatus | undefined;
  /** Removes a request for good. Its number is never used again. */
  remove(id: number): boolean;
  /** How many requests nobody has read yet (status New, not triaged), counting the whole file. */
  untriagedCount(): number;
  /** Resolves once the request list is on disk, and rejects if that write failed. The desk waits for this before it tells a person their request arrived. */
  flush(): Promise<void>;
}

// ---------------------------------------------------------------- what the person reads

/** The fixed sentences. Nothing else is written to a timeline except a note you typed. */
export const TIMELINE_SENTENCES = {
  received: 'We have your request.',
  looking: 'Work on this has started.',
  waiting: 'This is with the team and waiting on a decision. You do not need to do anything, and we will add a note here when there is news.',
  done: 'This is done.',
  closed: 'This will not go ahead.',
  reopened: 'This has been opened again.',
} as const;

const isClosed = (s: RequestStatus): boolean => s === 'Done' || s === "Won't do";

/** The sentence for moving from one status to another, or undefined when the person has nothing new to read. */
export function sentenceFor(from: RequestStatus, to: RequestStatus): string | undefined {
  if (from === to) return undefined;
  switch (to) {
    case 'In progress':
      return TIMELINE_SENTENCES.looking;
    case 'Waiting on you':
      return TIMELINE_SENTENCES.waiting;
    case 'Done':
      return TIMELINE_SENTENCES.done;
    case "Won't do":
      return TIMELINE_SENTENCES.closed;
    case 'New':
    case 'Triaged':
      return isClosed(from) ? TIMELINE_SENTENCES.reopened : undefined;
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------- stored shape

interface Stored {
  ref: string;
  name: string;
  email: string;
  area: string;
  kind: RequestKind;
  urgency: RequestUrgency;
  title: string;
  details: RequestAnswers;
  createdAt: string;
  updatedAt: string;
  status: RequestStatus;
  /** True once the Service Desk has read it. */
  triaged: boolean;
  timeline: RequestTimelineEntry[];
  /** SHA-256 (hex) of the 128-bit status token. */
  statusTokenHash: string;
  agentId?: string;
  latestUpdate?: string;
  runIds?: string[];
  triage?: RequestTriage;
}

interface StoreFile {
  version: 1;
  /** The number the next request gets. Only ever goes up. */
  next: number;
  items: Stored[];
}

const pad = (n: number): string => String(n).padStart(4, '0');
export const refFor = (n: number): string => `REQ-${pad(n)}`;
const numberOf = (ref: string): number => Number(/^REQ-(\d+)$/.exec(ref)?.[1] ?? NaN);
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
// Control characters and the ones that hide or reorder text (direction overrides, zero-width).
const CLEAN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\u061c\ufeff]/g;
const clean = (v: unknown, max: number): string => truncate(typeof v === 'string' ? v.replace(CLEAN, '').trim() : '', max);

function cleanAnswers(raw: RequestAnswers): RequestAnswers {
  const out: RequestAnswers = {};
  for (const k of ['doing', 'happened', 'when', 'change', 'why'] as const) {
    const t = clean(raw?.[k], MAX_ANSWER);
    if (t) out[k] = t;
  }
  return out;
}

function toRequest(s: Stored): EmployeeRequest {
  const out: EmployeeRequest = {
    id: numberOf(s.ref),
    ref: s.ref,
    kind: s.kind,
    tool: s.area,
    urgency: s.urgency,
    title: s.title,
    answers: { ...s.details },
    name: s.name,
    email: s.email,
    status: s.status,
    runIds: [...(s.runIds ?? [])],
    timeline: s.timeline.map((e) => ({ ...e })),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
  if (s.agentId) out.agentId = s.agentId;
  if (s.latestUpdate) out.latestUpdate = s.latestUpdate;
  if (s.triage) out.triage = { ...s.triage };
  return out;
}

/** A row read from the file, or undefined when it is not usable. A damaged field gets a safe value instead of failing the file. */
function readStored(raw: unknown): Stored | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const ref = typeof r.ref === 'string' ? r.ref : '';
  if (!Number.isInteger(numberOf(ref))) return undefined;
  const kind = KINDS.includes(r.kind as RequestKind) ? (r.kind as RequestKind) : 'idea';
  const urgency = URGENCIES.includes(r.urgency as RequestUrgency) ? (r.urgency as RequestUrgency) : 'whenever';
  const status = (REQUEST_STATUSES as readonly string[]).includes(String(r.status)) ? (r.status as RequestStatus) : 'New';
  const created = typeof r.createdAt === 'string' ? r.createdAt : new Date(0).toISOString();
  const timeline = Array.isArray(r.timeline)
    ? r.timeline
        .filter((e): e is RequestTimelineEntry => !!e && typeof (e as RequestTimelineEntry).at === 'string' && typeof (e as RequestTimelineEntry).text === 'string')
        .map((e) => ({ at: e.at, text: e.text }))
    : [];
  const out: Stored = {
    ref,
    name: clean(r.name, 120),
    email: clean(r.email, 200),
    area: clean(r.area, 60) || 'other',
    kind,
    urgency,
    title: clean(r.title, 200) || '(no title)',
    details: cleanAnswers((r.details ?? {}) as RequestAnswers),
    createdAt: created,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : created,
    status,
    triaged: r.triaged === true || (!!r.triage && typeof r.triage === 'object'),
    timeline,
    statusTokenHash: typeof r.statusTokenHash === 'string' ? r.statusTokenHash : '',
  };
  if (typeof r.agentId === 'string' && r.agentId) out.agentId = r.agentId;
  if (typeof r.latestUpdate === 'string' && r.latestUpdate) out.latestUpdate = r.latestUpdate;
  if (Array.isArray(r.runIds)) out.runIds = r.runIds.filter((x): x is string => typeof x === 'string');
  if (r.triage && typeof r.triage === 'object') out.triage = r.triage as RequestTriage;
  return out;
}

function loadFile(raw: unknown): StoreFile {
  const o = (raw ?? {}) as Record<string, unknown>;
  const items = Array.isArray(o.items) ? o.items.map(readStored).filter((x): x is Stored => !!x) : [];
  const top = items.reduce((m, s) => Math.max(m, numberOf(s.ref)), 0);
  const next = typeof o.next === 'number' && Number.isInteger(o.next) && o.next > top ? o.next : top + 1;
  return { version: 1, next, items };
}

// ---------------------------------------------------------------- the store

export function createRequests(deps: BaseDeps): Requests {
  const { store, bus, log } = deps;
  const file = loadFile(store.read<unknown>('requests', {}));
  const pending: ((rows: EmployeeRequest[]) => void)[] = [];
  let timer: NodeJS.Timeout | undefined;

  /** New requests whose first write has not finished yet: never announced or handed to the Service Desk until it does. */
  const unsaved = new Set<Stored>();
  const find = (id: number): Stored | undefined => file.items.find((s) => numberOf(s.ref) === id);

  // The newest save of the request list. Unlike store.flush(), it rejects when that write failed, and it never waits on other files.
  let lastSave: Promise<void> = Promise.resolve();
  function save(): void {
    lastSave = store.write('requests', file);
    lastSave.catch((err) => log.warn('Could not save the request list', err));
  }

  function prune(): void {
    if (file.items.length <= MAX_STORED) return;
    const closed = file.items.filter((s) => isClosed(s.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const s of closed) {
      if (file.items.length <= MAX_STORED) break;
      file.items.splice(file.items.indexOf(s), 1);
    }
  }

  function note(s: Stored, text: string, at: string): void {
    s.timeline.push({ at, text });
    if (s.timeline.length > MAX_TIMELINE) s.timeline.splice(1, s.timeline.length - MAX_TIMELINE);
  }

  function announce(s: Stored, arrived = false): EmployeeRequest {
    const request = toRequest(s);
    bus.emit(arrived ? { t: 'request', request, arrived: true } : { t: 'request', request });
    return request;
  }

  const shown = (): EmployeeRequest[] => [...file.items].sort((a, b) => numberOf(b.ref) - numberOf(a.ref)).slice(0, KEEP).map(toRequest);

  const waiting = (): EmployeeRequest[] => file.items.filter((s) => s.status === 'New' && !s.triaged && !unsaved.has(s)).map(toRequest);

  function deliver(): void {
    const rows = waiting();
    if (!rows.length) return;
    for (const fn of pending) {
      try {
        fn(rows);
      } catch (err) {
        log.warn('A request handler failed', err);
      }
    }
  }

  return {
    list: shown,
    get: (id) => {
      const s = find(id);
      return s ? toRequest(s) : undefined;
    },
    known: () => !store.isHeld('requests'),
    status: () => ({ state: 'ok', checkedAt: new Date().toISOString() }),
    start() {
      if (timer) return;
      // A restart hands over what is still unread. A request the Service Desk already read is never handed over again.
      setTimeout(deliver, 0).unref();
      timer = setInterval(deliver, RETRY_EVERY_MS);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    async refresh() {
      deliver();
      return shown();
    },
    create(input) {
      const now = new Date().toISOString();
      const kind = KINDS.includes(input.kind) ? input.kind : 'idea';
      const token = randomBytes(16).toString('base64url');
      const s: Stored = {
        ref: refFor(file.next),
        name: clean(input.name, 120),
        email: clean(input.email, 200),
        area: clean(input.area, 60) || 'other',
        kind,
        urgency: URGENCIES.includes(input.urgency) ? input.urgency : 'whenever',
        title: clean(input.title, 200) || '(no title)',
        details: cleanAnswers(input.details),
        createdAt: now,
        updatedAt: now,
        status: 'New',
        triaged: false,
        timeline: [{ at: now, text: TIMELINE_SENTENCES.received }],
        statusTokenHash: sha256(token),
      };
      file.next += 1; // kept even if the write fails, so a number is never used twice
      file.items.push(s);
      unsaved.add(s);
      prune();
      save();
      // Announced and handed to the Service Desk only once it is on disk. A failed write forgets it: the person was told it
      // could not be saved, so it must never be triaged, started on or written later by someone else's save.
      lastSave.then(
        () => {
          unsaved.delete(s);
          if (!file.items.includes(s)) return;
          announce(s, true);
          deliver();
        },
        () => {
          unsaved.delete(s);
          const i = file.items.indexOf(s);
          if (i >= 0) {
            file.items.splice(i, 1);
            save(); // a later save may already have carried it to disk: write the list again without it
          }
        },
      );
      return { request: toRequest(s), statusToken: token };
    },
    async update(id, patch) {
      const s = find(id);
      if (!s) throw new HttpError(404, 'No such request');
      const now = new Date().toISOString();
      if (patch.status !== undefined) {
        if (!(REQUEST_STATUSES as readonly string[]).includes(patch.status)) throw new HttpError(400, 'Not a request status');
        const line = sentenceFor(s.status, patch.status);
        if (line) note(s, line, now);
        s.status = patch.status;
      }
      if (patch.agentId !== undefined) s.agentId = patch.agentId || undefined;
      if (patch.latestUpdate !== undefined) s.latestUpdate = patch.latestUpdate || undefined;
      if (patch.runIds) s.runIds = [...patch.runIds];
      s.updatedAt = now;
      save();
      return announce(s);
    },
    addUpdate(ref, text) {
      const s = file.items.find((x) => x.ref === ref);
      if (!s) throw new HttpError(404, 'No such request');
      // The owner wrote this note for the person who asked: keys are hidden, a phone number the owner typed stays.
      const line = truncate(redactSecrets(clean(text, MAX_NOTE)), MAX_NOTE);
      if (!line) throw new HttpError(400, 'Write a note first');
      const now = new Date().toISOString();
      note(s, line, now);
      s.updatedAt = now;
      save();
      return announce(s);
    },
    setTriage(id, triage) {
      const s = find(id);
      if (!s) return undefined;
      s.triage = triage;
      s.triaged = true;
      s.updatedAt = new Date().toISOString();
      save();
      return announce(s);
    },
    onPending(fn) {
      pending.push(fn);
    },
    statusFor(ref, token) {
      const s = file.items.find((x) => x.ref === ref);
      // Hash and compare even when the ref is unknown, so a wrong ref and a wrong token take the same time.
      const given = Buffer.from(sha256(typeof token === 'string' ? token : ''), 'hex');
      const stored = Buffer.from(s?.statusTokenHash || sha256('no such request'), 'hex');
      const same = given.length === stored.length && timingSafeEqual(given, stored);
      if (!s || !s.statusTokenHash || !same) return undefined;
      return { ref: s.ref, title: s.title, status: s.status, timeline: s.timeline.map((e) => ({ ...e })) };
    },
    untriagedCount: () => waiting().length + unsaved.size,
    flush: () => lastSave,
    remove(id) {
      const i = file.items.findIndex((s) => numberOf(s.ref) === id);
      if (i < 0) return false;
      file.items.splice(i, 1);
      save();
      bus.emit({ t: 'requests', requests: shown() });
      return true;
    },
  };
}
