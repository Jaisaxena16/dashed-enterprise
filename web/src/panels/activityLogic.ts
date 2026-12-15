// Plain rules behind the Activity log and the Backups panel in Settings: what each kind of entry is called, the address
// the Download button opens, and how a size is written. No React here, so tests can run it.
import { ROUTES } from '../../../shared/api.ts';

export interface KindOption {
  value: string;
  label: string;
}

/** Every kind of entry the audit trail holds (server/audit.ts AUDIT_KINDS), in words an owner would use. */
export const ACTIVITY_KINDS: readonly KindOption[] = [
  { value: 'run.started', label: 'Run started' },
  { value: 'run.finished', label: 'Run finished' },
  { value: 'approval.decided', label: 'Approval decided' },
  { value: 'task.created', label: 'Task added' },
  { value: 'task.updated', label: 'Task changed' },
  { value: 'task.deleted', label: 'Task deleted' },
  { value: 'agent.created', label: 'Agent added' },
  { value: 'agent.updated', label: 'Agent changed' },
  { value: 'agent.deleted', label: 'Agent deleted' },
  { value: 'settings.changed', label: 'Settings changed' },
  { value: 'requestdesk.link-changed', label: 'Request link replaced' },
  { value: 'request.received', label: 'Request received' },
  { value: 'backup.created', label: 'Backup made' },
  { value: 'data.recovered', label: 'Data recovered' },
  { value: 'data.restored', label: 'Backup restored' },
  { value: 'schedule.created', label: 'Schedule added' },
  { value: 'schedule.updated', label: 'Schedule changed' },
  { value: 'schedule.deleted', label: 'Schedule deleted' },
  { value: 'schedule.ran', label: 'Schedule ran' },
  { value: 'result.accepted', label: 'Result accepted' },
  { value: 'result.sent-back', label: 'Result sent back' },
  { value: 'limit.held', label: 'Run held by a limit' },
  { value: 'limit.dropped', label: 'Held run dropped' },
  { value: 'limit.overridden', label: 'Started anyway over a limit' },
  { value: 'alerts.changed', label: 'Alert settings changed' },
  { value: 'alert.failed', label: 'Alert could not be sent' },
  { value: 'alert.test', label: 'Test alert sent' },
  { value: 'report.made', label: 'Weekly report made' },
  { value: 'project.created', label: 'Project added' },
  { value: 'project.updated', label: 'Project notes changed' },
  { value: 'project.restored', label: 'Project notes restored' },
  { value: 'memory.kept', label: 'Project memory kept' },
  { value: 'memory.discarded', label: 'Project memory discarded' },
];

export const ALL_KINDS = 'all';

export const kindLabel = (kind: string): string => ACTIVITY_KINDS.find((k) => k.value === kind)?.label ?? kind;

/** "you" reads as "You"; an agent id stays as it is. */
export const actorLabel = (actor: string): string => (actor === 'you' ? 'You' : actor === 'autopilot' ? 'Autopilot' : actor === 'system' ? 'Dashed' : actor === 'request desk' ? 'Request form' : actor);

/** The address for the list (json) or the Download button (csv or jsonl). The same filter applies to both. */
export function auditPath(opts: { kind?: string; format?: 'csv' | 'jsonl'; limit?: number }): string {
  const q = new URLSearchParams();
  if (opts.kind && opts.kind !== ALL_KINDS) q.set('kind', opts.kind);
  if (opts.format) q.set('format', opts.format);
  if (opts.limit) q.set('limit', String(opts.limit));
  const base = ROUTES.audit.split(' ')[1];
  const text = q.toString();
  return text ? `${base}?${text}` : base;
}

export function bytesText(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** A time written as a machine date ("2026-12-15T02:00:40.871Z") in a summary is shown as a local, readable time. */
export function readableTimes(text: string, zone?: string): string {
  return text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', ...(zone ? { timeZone: zone } : {}) });
  });
}
