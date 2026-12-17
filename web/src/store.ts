// One client store, fed by the snapshot and the live event stream.
import { create } from 'zustand';
import type { AppNotice, PairingInfo, ServerEvent, Snapshot } from '../../shared/api.ts';
import type {
  AgentDef,
  Brief,
  ChainDef,
  ChainRun,
  DispatchJob,
  JobChain,
  EmployeeRequest,
  IntegrationStatus,
  NeedItem,
  Run,
  RunStep,
  SessionInfo,
  ScheduleView,
  Settings,
  Task,
} from '../../shared/types.ts';
import type { ProjectSummary } from '../../shared/projects.ts';
import type { ViewId } from '../../shared/views.ts';
import { SERVICE_DESK_ID, sortRequests, upsertRequest, type RequestArrival } from './requests.ts';

/** The page names; the list itself lives in shared/views.ts. */
export type View = ViewId;

/** A button on a toast, such as Undo. It is offered only for changes that truly reverse (ui/insight.ts). */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: string;
  level: 'info' | 'success' | 'warn' | 'error';
  text: string;
  at: number;
  action?: ToastAction;
}

export interface Handover {
  id: string;
  from: string;
  to: string;
  runId: string;
  at: number;
}

export interface DashedState {
  // connection
  ready: boolean;
  locked: boolean;
  connected: boolean;
  bootId?: string;
  /** Increments on every snapshot applied, so effects can treat it as a new baseline (fx/detect.ts). */
  snapshotSeq: number;
  // data
  agents: AgentDef[];
  runs: Run[];
  needs: NeedItem[];
  tasks: Task[];
  brief?: Brief;
  status?: IntegrationStatus;
  settings?: Settings;
  sessions: SessionInfo[];
  chains: ChainDef[];
  chainRuns: ChainRun[];
  stats?: Snapshot['stats'];
  /** Employee requests, newest first. */
  requests: EmployeeRequest[];
  /** The last request that arrived live (never set by a snapshot or a replay of the list). The FX driver reads it. */
  requestArrival?: RequestArrival;
  steps: Record<string, RunStep[]>;
  /** The Chief of Staff's dispatch jobs: open ones plus recent finished ones. */
  jobs: DispatchJob[];
  /** Chains built on Home: drafts, open ones and the newest finished. */
  jobChains: JobChain[];
  /** Repeating work, with the built-in morning briefing first (server/schedules.ts). */
  schedules: ScheduleView[];
  /** The projects whose notes go into runs (server/projects.ts). Notes are fetched one at a time. */
  projects: ProjectSummary[];
  handovers: Handover[];
  toasts: Toast[];
  /** Devices waiting to sign in with "Add a device", oldest first. */
  pairing: PairingInfo[];
  /** Messages from Dashed the owner has not dismissed (for example that tasks were restored from the last good copy). */
  notices: AppNotice[];
  // ui
  /** The "Add a device" dialog (panels/AddDevice.tsx). */
  addDeviceOpen: boolean;
  view: View;
  selectedAgentId?: string;
  selectedRunId?: string;
  selectedTaskId?: string;
  /** The request open in the Requests drawer (the data table row id). */
  selectedRequestId?: number;
  commandOpen: boolean;
  agentEditor?: { mode: 'new' | 'edit' | 'wizard' | 'import' | 'chains' | 'reorder' | 'schedules' | 'reports' | 'projects'; agentId?: string; draft?: unknown };
  taskForm?: { preset?: Record<string, unknown>; /** Edit this task (all its fields) instead of adding a new one. */ taskId?: string; /** Open the editor scrolled to the task files. */ files?: boolean; /** Where focus goes back to when the dialog closes (a data-focus-key on the card). */ returnTo?: string };
  /** fromText: the prompt was filled in from a task or an earlier run, so the run gets only its agent's MCP servers. */
  runComposer?: { agentId: string; taskId?: string; prompt?: string; folder?: string; keepWorking?: boolean; goal?: string; fromText?: boolean };

  apply: (e: ServerEvent) => void;
  setConnected: (v: boolean) => void;
  setLocked: (v: boolean) => void;
  setView: (v: View) => void;
  selectAgent: (id?: string) => void;
  selectRun: (id?: string) => void;
  selectTask: (id?: string) => void;
  selectRequest: (id?: number) => void;
  setCommandOpen: (v: boolean) => void;
  openAgentEditor: (v?: DashedState['agentEditor']) => void;
  openTaskForm: (v?: DashedState['taskForm']) => void;
  openRunComposer: (v?: DashedState['runComposer']) => void;
  toast: (level: Toast['level'], text: string, action?: ToastAction) => void;
  dismissToast: (id: string) => void;
  setSteps: (runId: string, steps: RunStep[]) => void;
  setAddDeviceOpen: (v: boolean) => void;
}

const upsert = <T extends { id: string }>(list: T[], item: T, front = true): T[] => {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return front ? [item, ...list] : [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
};

/**
 * Puts a chain run in the list, newest state winning. The answer to "start" and the live stream can arrive in either order
 * (a quick chain is already done on the stream before the answer lands), so a run that has ended is never taken back to
 * "running", and a running one never goes back to an earlier step.
 */
export function upsertChainRun(list: ChainRun[], incoming: ChainRun): ChainRun[] {
  const cur = list.find((x) => x.id === incoming.id);
  if (cur) {
    if (cur.status !== 'running' && incoming.status === 'running') return list;
    if (cur.status === 'running' && incoming.status === 'running' && (incoming.stepIndex < cur.stepIndex || incoming.runIds.length < cur.runIds.length)) return list;
  }
  return upsert(list, incoming);
}

let toastSeq = 0;

/** Tasks deleted here. A late 'task' event (or an update's echo) for one is ignored until a full list has it again. */
const goneTasks = new Set<string>();

/** Marks a task as deleted, so nothing but a full task list can put it back on the board. */
export function forgetTask(id: string): void {
  goneTasks.add(id);
}

/** A full list is the truth: a deleted task in it was restored (in Notion, say), so it takes events again. */
function seeTasks(tasks: readonly { id: string }[]): void {
  if (goneTasks.size) for (const t of tasks) goneTasks.delete(t.id);
}

/** Steps for runs that are no longer in the (capped) run list are dropped, so a long day does not hold them all. Returns the same object when nothing goes. */
export function pruneSteps(steps: Record<string, RunStep[]>, runs: readonly { id: string }[]): Record<string, RunStep[]> {
  const keep = new Set(runs.map((r) => r.id));
  let drop = false;
  for (const id in steps) {
    if (!keep.has(id)) {
      drop = true;
      break;
    }
  }
  if (!drop) return steps;
  const next: Record<string, RunStep[]> = {};
  for (const id in steps) if (keep.has(id)) next[id] = steps[id];
  return next;
}

export const useDashed = create<DashedState>((set, get) => ({
  ready: false,
  locked: false,
  connected: false,
  agents: [],
  runs: [],
  needs: [],
  tasks: [],
  sessions: [],
  chains: [],
  chainRuns: [],
  requests: [],
  steps: {},
  jobs: [],
  jobChains: [],
  schedules: [],
  projects: [],
  handovers: [],
  toasts: [],
  pairing: [],
  notices: [],
  addDeviceOpen: false,
  view: 'home',
  commandOpen: false,
  snapshotSeq: 0,

  apply: (e) => {
    switch (e.t) {
      case 'snapshot': {
        const s = e.snapshot;
        seeTasks(s.tasks ?? []);
        set({
          snapshotSeq: get().snapshotSeq + 1,
          ready: true,
          locked: false,
          bootId: s.bootId,
          agents: s.agents,
          runs: s.runs,
          steps: pruneSteps(get().steps, s.runs),
          needs: s.needs,
          tasks: s.tasks,
          brief: s.brief,
          status: s.status,
          settings: s.settings,
          sessions: s.sessions,
          chains: s.chains,
          chainRuns: s.chainRuns,
          stats: s.stats,
          requests: sortRequests(s.requests ?? []),
          jobs: s.jobs ?? [],
          jobChains: s.jobChains ?? [],
          schedules: s.schedules ?? [],
          projects: s.projects ?? [],
          pairing: s.pairing ?? [],
          notices: s.notices ?? [],
        });
        return;
      }
      case 'pairing':
        set({ pairing: e.pairing ?? [] });
        return;
      case 'notices':
        set({ notices: e.notices ?? [] });
        return;
      case 'jobChain': {
        const rest = get().jobChains.filter((c) => c.id !== e.chain.id);
        set({ jobChains: [e.chain, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 80) });
        return;
      }
      case 'schedules':
        set({ schedules: e.schedules ?? [] });
        return;
      case 'projects':
        set({ projects: e.projects ?? [] });
        return;
      case 'jobChain.removed':
        set({ jobChains: get().jobChains.filter((c) => c.id !== e.id) });
        return;
      case 'job': {
        const rest = get().jobs.filter((j) => j.id !== e.job.id);
        set({ jobs: [e.job, ...rest].sort((a, b) => b.seq - a.seq).slice(0, 400) });
        return;
      }
      case 'agent':
        set({ agents: upsert(get().agents, e.agent, false) });
        return;
      case 'agent.removed':
        set({ agents: get().agents.filter((a) => a.id !== e.id) });
        return;
      case 'agents.order': {
        // The order chosen on the Agents page: listed ids first, anything else keeps its place after them.
        const pos = new Map(e.ids.map((id, i) => [id, i]));
        const list = get().agents;
        set({ agents: list.map((a, i) => ({ a, r: pos.get(a.id) ?? e.ids.length + i })).sort((x, y) => x.r - y.r).map((x) => x.a) });
        return;
      }
      case 'run': {
        const runs = upsert(get().runs, e.run).slice(0, 300);
        set({ runs, steps: pruneSteps(get().steps, runs) });
        return;
      }
      case 'step': {
        const cur = get().steps[e.runId] ?? [];
        if (cur.some((s) => s.seq === e.step.seq)) return;
        set({ steps: { ...get().steps, [e.runId]: [...cur, e.step].slice(-400) } });
        return;
      }
      case 'need':
        set({ needs: upsert(get().needs, e.need) });
        return;
      case 'tasks':
        seeTasks(e.tasks);
        set({ tasks: e.tasks });
        return;
      case 'task':
        if (goneTasks.has(e.task.id)) return;
        set({ tasks: upsert(get().tasks, e.task, false) });
        return;
      case 'brief':
        set({ brief: e.brief });
        return;
      case 'status':
        set({ status: e.status });
        return;
      case 'settings':
        set({ settings: e.settings });
        return;
      case 'sessions':
        set({ sessions: e.sessions });
        return;
      case 'chainRun':
        set({ chainRuns: upsertChainRun(get().chainRuns, e.chainRun) });
        return;
      case 'requests':
        set({ requests: sortRequests(e.requests ?? []) });
        return;
      case 'request': {
        const requests = upsertRequest(get().requests, e.request);
        if (e.arrived) {
          const prev = get().requestArrival?.seq ?? 0;
          set({
            requests,
            requestArrival: { seq: prev + 1, id: e.request.id, ref: e.request.ref, name: e.request.name, agentId: SERVICE_DESK_ID },
          });
        } else set({ requests });
        return;
      }
      case 'handover': {
        const h: Handover = { id: `${e.runId}-${Date.now()}`, from: e.from, to: e.to, runId: e.runId, at: Date.now() };
        set({ handovers: [...get().handovers.filter((x) => Date.now() - x.at < 10_000), h] });
        return;
      }
      case 'toast':
        get().toast(e.level, e.text);
        return;
    }
  },
  setConnected: (v) => set({ connected: v }),
  setLocked: (v) => set({ locked: v }),
  setView: (v) => set({ view: v }),
  selectAgent: (id) => set({ selectedAgentId: id }),
  selectRun: (id) => set({ selectedRunId: id }),
  selectTask: (id) => set({ selectedTaskId: id }),
  selectRequest: (id) => set({ selectedRequestId: id }),
  setCommandOpen: (v) => set({ commandOpen: v }),
  openAgentEditor: (v) => set({ agentEditor: v }),
  openTaskForm: (v) => set({ taskForm: v }),
  openRunComposer: (v) => set({ runComposer: v }),
  toast: (level, text, action) => {
    const t: Toast = { id: `t${++toastSeq}`, level, text, at: Date.now(), ...(action ? { action } : {}) };
    set({ toasts: [...get().toasts, t].slice(-5) });
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  setSteps: (runId, steps) => set({ steps: { ...get().steps, [runId]: steps } }),
  setAddDeviceOpen: (v) => set({ addDeviceOpen: v }),
}));

// ---------------------------------------------------------------- selectors

export const agentById = (s: DashedState, id?: string) => (id ? s.agents.find((a) => a.id === id) : undefined);
export const runById = (s: DashedState, id?: string) => (id ? s.runs.find((r) => r.id === id) : undefined);
export const taskById = (s: DashedState, id?: string) => (id ? s.tasks.find((t) => t.id === id) : undefined);
