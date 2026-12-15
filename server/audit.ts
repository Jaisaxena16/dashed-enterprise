// The audit trail: an append-only record of what happened in Dashed, one JSON line per event, in
// DATA_DIR/audit/YYYY-MM.jsonl. Nothing here ever deletes or rewrites a line, and nothing prunes the files.
// Text goes through redactSecrets (keys and tokens only), so the trail keeps names and addresses the owner needs to read.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './redact.ts';

export const AUDIT_KINDS = [
  'run.started',
  'run.finished',
  'approval.decided',
  'task.created',
  'task.updated',
  'task.deleted',
  'agent.created',
  'agent.updated',
  'agent.deleted',
  'settings.changed',
  'requestdesk.link-changed',
  'request.received',
  'backup.created',
  'data.recovered',
  'data.restored',
  'schedule.created',
  'schedule.updated',
  'schedule.deleted',
  'schedule.ran',
  'result.accepted',
  'result.sent-back',
  'limit.held',
  'limit.dropped',
  'limit.overridden',
  'alerts.changed',
  'alert.failed',
  'alert.test',
  'report.made',
  'project.created',
  'project.updated',
  'project.restored',
  'memory.kept',
  'memory.discarded',
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export interface AuditEvent {
  ts: string;
  kind: AuditKind;
  /** "you", an agent id, "request desk", "autopilot" or "system". */
  actor: string;
  /** One plain sentence. */
  summary: string;
  /** The things the event is about, for example { run: "r-12", agent: "fixer" }. */
  ids?: Record<string, string | number>;
  /** Extra small facts (the fields changed, a status, a cost). */
  data?: Record<string, unknown>;
}

export interface AuditQuery {
  /** YYYY-MM-DD or a full timestamp. Events from this moment on. */
  from?: string;
  /** YYYY-MM-DD (the whole day counts) or a full timestamp. Events up to this moment. */
  to?: string;
  kind?: string;
  limit?: number;
  /** Every matching event, no limit (the download uses it, so an export is never cut short). */
  all?: boolean;
}

export const AUDIT_DEFAULT_LIMIT = 200;
export const AUDIT_MAX_LIMIT = 10_000;

/** Who is acting right now. Routes run as "you"; a timer or an agent tool sets its own; anything else is "autopilot". */
const actorScope = new AsyncLocalStorage<string>();
export const runAs = <T>(actor: string, fn: () => T): T => actorScope.run(actor, fn);
export const currentActor = (fallback = 'autopilot'): string => actorScope.getStore() ?? fallback;

function scrub(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactSecrets(value.length > 500 ? `${value.slice(0, 499)}…` : value);
  if (depth > 3) return undefined;
  if (Array.isArray(value)) return value.slice(0, 40).map((v) => scrub(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) out[k] = scrub(v, depth + 1);
    return out;
  }
  return value;
}

/** A start or end bound as a time. A bare date at the end of a range means the end of that day. */
function bound(text: string | undefined, end: boolean): number | undefined {
  if (!text) return undefined;
  const t = String(text).trim();
  if (!t) return undefined;
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : t);
  return Number.isNaN(ms) ? undefined : ms;
}

export interface Audit {
  /** Appends one event. Never throws: an audit failure must not stop the work it describes. */
  record(kind: AuditKind, actor: string, summary: string, ids?: AuditEvent['ids'], data?: AuditEvent['data']): void;
  /** Newest first. */
  read(query?: AuditQuery): Promise<AuditEvent[]>;
  /** Resolves when every line recorded so far is on disk. */
  flush(): Promise<void>;
  /** The month files, oldest first. */
  files(): string[];
  readonly dir: string;
}

export function createAudit(opts: { dir: string; log?: { warn: (m: string, e?: unknown) => void }; now?: () => Date }): Audit {
  const { dir } = opts;
  const now = opts.now ?? (() => new Date());
  let chain: Promise<void> = Promise.resolve();

  const fileFor = (d: Date) => path.join(dir, `${d.toISOString().slice(0, 7)}.jsonl`);
  const files = (): string[] => {
    try {
      return fs
        .readdirSync(dir)
        .filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n))
        .sort();
    } catch {
      return [];
    }
  };

  return {
    dir,
    record(kind, actor, summary, ids, data) {
      const at = now();
      const event: AuditEvent = {
        ts: at.toISOString(),
        kind,
        actor: String(scrub(actor)).slice(0, 80),
        summary: String(scrub(summary)).slice(0, 300),
        ...(ids && Object.keys(ids).length ? { ids: scrub(ids) as AuditEvent['ids'] } : {}),
        ...(data && Object.keys(data).length ? { data: scrub(data) as AuditEvent['data'] } : {}),
      };
      const line = `${JSON.stringify(event)}\n`;
      const file = fileFor(at);
      chain = chain
        .then(async () => {
          await fs.promises.mkdir(dir, { recursive: true });
          await fs.promises.appendFile(file, line, 'utf8');
        })
        .catch((err) => opts.log?.warn('Could not write the audit trail', err));
    },
    async flush() {
      await chain;
    },
    files,
    async read(query = {}) {
      await chain;
      const limit = query.all ? Infinity : Math.min(AUDIT_MAX_LIMIT, Math.max(1, Math.floor(Number(query.limit)) || AUDIT_DEFAULT_LIMIT));
      const from = bound(query.from, false);
      const to = bound(query.to, true);
      const kind = query.kind && query.kind !== 'all' ? String(query.kind) : undefined;
      const out: AuditEvent[] = [];
      for (const name of files().reverse()) {
        // A month file entirely outside the range is skipped without being read.
        const monthStart = Date.parse(`${name.slice(0, 7)}-01T00:00:00.000Z`);
        const monthEnd = Date.UTC(Number(name.slice(0, 4)), Number(name.slice(5, 7)), 1) - 1;
        if ((to !== undefined && monthStart > to) || (from !== undefined && monthEnd < from)) continue;
        let text = '';
        try {
          text = await fs.promises.readFile(path.join(dir, name), 'utf8');
        } catch {
          continue;
        }
        const lines = text.split('\n');
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i].trim();
          if (!line) continue;
          let e: AuditEvent;
          try {
            e = JSON.parse(line) as AuditEvent;
          } catch {
            continue; // a half line from a crash
          }
          const at = Date.parse(e.ts);
          if (from !== undefined && at < from) continue;
          if (to !== undefined && at > to) continue;
          if (kind && e.kind !== kind) continue;
          out.push(e);
          if (out.length >= limit) return out;
        }
      }
      return out;
    },
  };
}

const csvCell = (v: unknown): string => {
  const s = v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  // A cell that starts with =, +, - or @ would run as a formula in a spreadsheet, so it is prefixed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The events as CSV: ts, kind, actor, summary, ids, data. */
export function auditToCsv(events: AuditEvent[]): string {
  const rows = [['ts', 'kind', 'actor', 'summary', 'ids', 'data'].join(',')];
  for (const e of events) rows.push([e.ts, e.kind, e.actor, e.summary, e.ids ?? '', e.data ?? ''].map(csvCell).join(','));
  return `${rows.join('\r\n')}\r\n`;
}

/** The events as JSON lines, oldest first. */
export function auditToJsonl(events: AuditEvent[]): string {
  return [...events].reverse().map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '');
}

const SECRET_KEY = /token|secret|password|passwd|credential|api[_-]?key|private|webhook|cookie|slug/i;

/**
 * Which settings changed between two versions, for the trail: the key names always, and the new value only for a short plain
 * value under a name that does not look secret. A list or an object is described, never copied.
 */
export function settingsDiff(prev: object, next: object): { keys: string[]; changes: Record<string, unknown> } {
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  const keys: string[] = [];
  const changes: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    keys.push(k);
    const v = b[k];
    if (SECRET_KEY.test(k)) changes[k] = '[hidden]';
    else if (typeof v === 'string') changes[k] = v.length > 60 ? `${v.slice(0, 59)}…` : v;
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) changes[k] = v;
    else if (Array.isArray(v)) changes[k] = `${v.length} items`;
    else changes[k] = v === undefined ? 'removed' : 'changed';
  }
  return { keys: keys.sort(), changes };
}
