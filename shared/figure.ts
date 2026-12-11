// One function decides what each agent's figure is doing. The Floor, the roster and the tests
// all use it, so the 3D scene can never disagree with the lists.
import { isOpenRun, type AgentDef, type NeedItem, type Run } from './types.ts';

export type FigureState = 'idle' | 'queued' | 'working' | 'needs_you' | 'done' | 'error';

/** One open run or session of an agent, for the session badges on the dock, the drawer and the floor. */
export interface FigureSession {
  runId: string;
  state: 'queued' | 'working' | 'needs_you' | 'resting' | 'parked'; // resting: a keep-working session between turns
  label?: string;
  keepWorking: boolean;
}

export interface FigureView {
  agentId: string;
  state: FigureState;
  runId?: string;
  label?: string; // the bubble text: current step, or why it needs you
  since?: string; // ISO time the state began
  /** Every open run or session of this agent, loudest first (needs you, working, queued, resting, parked). */
  sessions: FigureSession[];
}

/** How long a finished run keeps its figure in the "done" pose. */
export const DONE_HOLD_MS = 8_000;
/** How long a failed run keeps its figure in the "error" pose unless you open it. */
export const ERROR_HOLD_MS = 10 * 60_000;

export function figureFor(agent: AgentDef, runs: Run[], needs: NeedItem[], now = Date.now()): FigureView {
  const mine = runs.filter((r) => r.agentId === agent.id);
  const pendingNeeds = needs.filter(
    (n) => n.status === 'pending' && n.agentId === agent.id && (n.kind === 'tool' || n.kind === 'diff' || n.kind === 'reply'),
  );
  const needRuns = new Map<string, NeedItem>();
  for (const n of pendingNeeds) if (n.runId && !needRuns.has(n.runId)) needRuns.set(n.runId, n);
  const sessions = sessionsFor(mine, needRuns);

  const pendingNeed = pendingNeeds.find((n) => n.kind === 'tool' || n.kind === 'diff') ?? pendingNeeds[0];
  if (pendingNeed) {
    return { agentId: agent.id, state: 'needs_you', runId: pendingNeed.runId, label: pendingNeed.title, since: pendingNeed.createdAt, sessions };
  }
  const top = sessions[0];
  if (top?.state === 'working') {
    const run = mine.find((r) => r.id === top.runId);
    return { agentId: agent.id, state: 'working', runId: top.runId, label: run?.currentStep ?? 'Starting', since: run?.startedAt ?? run?.createdAt, sessions };
  }
  if (top?.state === 'queued') {
    const run = mine.find((r) => r.id === top.runId);
    return { agentId: agent.id, state: 'queued', runId: top.runId, label: 'Queued', since: run?.createdAt, sessions };
  }

  // Only idle or parked sessions (or none): calm, but a recent finish or failure still holds its pose.
  const last = mine
    .filter((r) => !isOpenRun(r))
    .sort((a, b) => (b.endedAt ?? b.createdAt).localeCompare(a.endedAt ?? a.createdAt))[0];
  if (last?.endedAt) {
    const age = now - Date.parse(last.endedAt);
    if (last.status === 'done' && age < DONE_HOLD_MS) return { agentId: agent.id, state: 'done', runId: last.id, label: 'Done', since: last.endedAt, sessions };
    if ((last.status === 'failed' || last.status === 'interrupted') && age < ERROR_HOLD_MS) {
      return { agentId: agent.id, state: 'error', runId: last.id, label: last.error ? short(last.error) : 'Stopped with an error', since: last.endedAt, sessions };
    }
  }
  return { agentId: agent.id, state: 'idle', sessions };
}

const SESSION_ORDER: Record<FigureSession['state'], number> = { needs_you: 0, working: 1, queued: 2, resting: 3, parked: 4 };

/** Every open run of one agent as a session, loudest first; equally loud sessions keep their start order. */
function sessionsFor(mine: Run[], needRuns: ReadonlyMap<string, NeedItem>): FigureSession[] {
  const created = new Map(mine.map((r) => [r.id, r.createdAt] as const));
  return mine
    .filter(isOpenRun)
    .map((r): FigureSession => {
      const need = needRuns.get(r.id);
      const state: FigureSession['state'] = need
        ? 'needs_you'
        : r.status === 'idle'
          ? 'resting'
          : r.status === 'parked'
            ? 'parked'
            : r.status === 'queued'
              ? 'queued'
              : 'working';
      return { runId: r.id, state, label: r.waitingForOwner ?? r.currentStep ?? (need ? need.title : undefined), keepWorking: !!r.keepWorking };
    })
    .sort((a, b) => SESSION_ORDER[a.state] - SESSION_ORDER[b.state] || (created.get(a.runId) ?? '').localeCompare(created.get(b.runId) ?? ''));
}

function short(s: string): string {
  return s.length > 64 ? s.slice(0, 61) + '...' : s;
}
