// The mission control wall's model: a pure function from the lane model (model.ts) and the
// run steps to one monitor card per agent, plus the Chief of Staff's inbox. It draws nothing and touches no store, so
// what each card says (its state, the line typing in, the files it touched, how far along it is, what waits behind it)
// and the order of the wall are tested on their own (tests/mission-wall.test.ts).
import type { Run, RunStep } from '../../../shared/types.ts';
import { STOP_IDS, STOP_LABEL, type Board, type Capsule, type Lane, type StopId } from './model.ts';

/** needs: something waits for the owner. working: running now. stopped: failed in the last few minutes. queued: work waits, nothing runs. idle: nothing. */
export type CardState = 'needs' | 'working' | 'stopped' | 'queued' | 'idle';

export interface WallCard {
  agentId: string;
  name: string;
  color: string;
  state: CardState;
  /** Busy cards are large and come first; idle cards are compact at the end. */
  size: 'large' | 'compact';
  /** The piece of work on the monitor: a question for the owner first, then running work, then a failure, then the front of the queue. */
  primary?: Capsule;
  /** Other running pieces of work in the same agent. */
  more: number;
  /** The other pieces of work this agent is doing at the same time (one copy of the figure each on the board). */
  also: { key: string; title: string }[];
  /** Work waiting behind it, front first (queued, waiting on another job, or held for the owner). */
  queue: Capsule[];
  /** Stops passed so far (0 to 5) and the stop it is at. */
  litCount: number;
  stop?: StopId;
  /** The live line: the step the run is on now, in plain words. */
  line: string;
  /** File names the run has read or written, newest last, at most three. */
  files: string[];
  /** When the work on the monitor started (ms), for the elapsed clock. */
  startedAt?: number;
  /** Open sessions resting between turns. */
  resting: number;
  /** The newest piece of work this agent finished today (real run summary), shown on idle cards. */
  last?: { title: string; result: string; at: number };
}

/** One finished piece of work, for the recent completions panel. */
export interface RecentDone {
  key: string;
  runId?: string;
  agentId: string;
  name: string;
  color: string;
  title: string;
  result: string;
  at: number;
}

export interface Wall {
  /** The Chief of Staff's lane, shown as the inbox the work comes from (undefined when there is no Chief). */
  inbox?: { lane: Lane; primary?: Capsule; line: string };
  /** The Chief of Staff as a card too, so the studio can draw it as a figure like everyone else. */
  chief?: WallCard;
  cards: WallCard[];
  /** The newest finished work today, newest first (at most eight). */
  recent: RecentDone[];
  doneToday: number;
  working: number;
  waiting: number;
  needs: number;
}

const STATE_ORDER: Record<CardState, number> = { needs: 0, working: 1, stopped: 2, queued: 3, idle: 4 };
const FILE_RE = /(?:^|[\s"'`(])((?:[\w@~.-]+[\\/])*[\w@~-][\w@~.-]*\.[A-Za-z][A-Za-z0-9]{0,5})(?=$|[\s"'`),:;])/g;
const NOT_FILE = /^(?:e\.g|i\.e|etc|vs|rba\.gov\.au|www\..*|.*\.(?:com|au|org|net|io|dev|gov))$/i;

/** File names in step labels ("Editing calculator.ts", "Reading web/src/App.tsx"), base names only, newest last, unique. */
export function filesFromSteps(steps: readonly Pick<RunStep, 'label' | 'kind'>[] | undefined, max = 3): string[] {
  const seen: string[] = [];
  for (const s of steps ?? []) {
    if (s.kind === 'say' || s.kind === 'result' || s.kind === 'user') continue;
    for (const m of (s.label ?? '').matchAll(FILE_RE)) {
      const base = m[1].split(/[\\/]/).pop() ?? m[1];
      if (NOT_FILE.test(base) || NOT_FILE.test(m[1]) || /^\d+(\.\d+)+$/.test(base)) continue;
      const at = seen.indexOf(base);
      if (at >= 0) seen.splice(at, 1);
      seen.push(base);
    }
  }
  return seen.slice(-max);
}

/** The line a card types in: the newest step label, else the run's current step, else what the capsule says. */
export function liveLine(cap: Capsule | undefined, run: Pick<Run, 'currentStep'> | undefined, steps: readonly Pick<RunStep, 'label' | 'kind'>[] | undefined): string {
  if (!cap) return '';
  if (cap.state === 'needs' || cap.state === 'hold' || cap.state === 'failed' || cap.state === 'queued' || cap.state === 'waiting') return cap.blurb;
  const last = [...(steps ?? [])].reverse().find((s) => s.kind !== 'user' && (s.label ?? '').trim());
  const text = (last?.label ?? run?.currentStep ?? cap.blurb ?? '').replace(/\s+/g, ' ').trim();
  return text || 'Starting';
}

/** "Writing, stop 3 of 5" for the step dots, or an empty string before the first stop. */
export function stopCaption(stop: StopId | undefined): string {
  if (!stop) return '';
  return `${STOP_LABEL[stop]}, stop ${STOP_IDS.indexOf(stop) + 1} of ${STOP_IDS.length}`;
}

const ms = (iso: string | undefined): number | undefined => (iso ? Date.parse(iso) || undefined : undefined);

function cardFor(lane: Lane, runs: ReadonlyMap<string, Run>, steps: Readonly<Record<string, readonly RunStep[]>>): WallCard {
  const needsCap = [...lane.active, ...lane.queue].find((c) => c.state === 'needs' || c.state === 'hold');
  const running = lane.active.filter((c) => c.state === 'running' || c.state === 'needs');
  const primary = needsCap ?? running[0] ?? lane.failed[0] ?? lane.queue[0];
  const state: CardState = lane.needs ? 'needs' : running.length ? 'working' : lane.failed.length ? 'stopped' : lane.queue.length ? 'queued' : 'idle';
  const run = primary?.runId ? runs.get(primary.runId) : undefined;
  const runSteps = primary?.runId ? steps[primary.runId] : undefined;
  const queue = lane.queue.filter((c) => c !== primary);
  return {
    agentId: lane.agentId,
    name: lane.name,
    color: lane.color,
    state,
    size: state === 'idle' ? 'compact' : 'large',
    primary,
    more: Math.max(0, running.filter((c) => c !== primary).length),
    also: running.filter((c) => c !== primary).map((c) => ({ key: c.key, title: c.title })),
    queue,
    litCount: primary?.lit.length ?? 0,
    stop: primary?.stop,
    line: liveLine(primary, run, runSteps),
    files: primary?.zone === 'track' ? filesFromSteps(runSteps) : [],
    startedAt: run ? (ms(run.startedAt) ?? ms(run.createdAt)) : undefined,
    resting: lane.resting,
  };
}

/**
 * The wall: the Chief's lane becomes the inbox, every other agent a card. Cards that need the owner come first, then working,
 * stopped, queued, and idle cards last; inside each group the roster order holds, so a card only moves when its state does.
 */
export function buildWall(board: Board, runs: readonly Run[], steps: Readonly<Record<string, readonly RunStep[]>>): Wall {
  const runById = new Map(runs.map((r) => [r.id, r]));
  const chief = board.lanes.find((l) => l.isChief);
  const order = new Map(board.lanes.map((l, i) => [l.agentId, i]));
  const cards = board.lanes
    .filter((l) => !l.isChief)
    .map((l) => cardFor(l, runById, steps))
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (order.get(a.agentId) ?? 0) - (order.get(b.agentId) ?? 0));
  let inbox: Wall['inbox'];
  let chiefCard: WallCard | undefined;
  if (chief) {
    const c = cardFor(chief, runById, steps);
    chiefCard = c;
    inbox = { lane: chief, primary: c.primary, line: c.primary ? c.line : 'Ready for the next request.' };
  }
  const caps = board.capsules.filter((c) => c.zone !== 'today');
  const lastBy = new Map<string, { title: string; result: string; at: number }>();
  for (const c of board.today) if (!lastBy.has(c.agentId)) lastBy.set(c.agentId, { title: c.title, result: firstSentence(c.blurb), at: c.at });
  for (const card of cards) card.last = lastBy.get(card.agentId);
  if (chiefCard) chiefCard.last = lastBy.get(chiefCard.agentId);
  const lane = new Map(board.lanes.map((l) => [l.agentId, l]));
  const recent: RecentDone[] = board.today.slice(0, 8).map((c) => ({
    key: c.key,
    runId: c.runId,
    agentId: c.agentId,
    name: lane.get(c.agentId)?.name ?? 'Agent',
    color: lane.get(c.agentId)?.color ?? '#1D1D1F',
    title: c.title,
    result: firstSentence(c.blurb),
    at: c.at,
  }));
  return {
    inbox,
    chief: chiefCard,
    cards,
    recent,
    doneToday: board.doneToday,
    working: caps.filter((c) => c.state === 'running').length,
    waiting: caps.filter((c) => c.zone === 'queue').length,
    needs: board.lanes.filter((l) => l.needs).length,
  };
}

// ---------------------------------------------------------------- idle or busy

export interface WallSplit {
  /** Full live monitor cards, in wall order. */
  large: WallCard[];
  /** Agents shown as small chips in the one compact row, in wall order. */
  compact: WallCard[];
  /** Nobody needs a full card: the agents sit in the compact row and the Chief's inbox is the hero. */
  idle: boolean;
}

/**
 * Which agents get a full card. A card is large while its agent has something on (working, needs you, queued, or a run
 * that stopped in the last few minutes), and while it is `held` (a just-finished tick or a brief still showing), so a
 * card never shrinks in the middle of its own moment. Everyone else is a chip in the compact row. The wall is idle when
 * no card is large.
 */
export function splitWall(cards: readonly WallCard[], held: ReadonlySet<string> = new Set()): WallSplit {
  const large = cards.filter((c) => c.size === 'large' || held.has(c.agentId));
  const compact = cards.filter((c) => !(c.size === 'large' || held.has(c.agentId)));
  return { large, compact, idle: large.length === 0 };
}

// ---------------------------------------------------------------- what just finished (the settled tick)

export interface DoneEvent {
  key: string;
  agentId: string;
  title: string;
  /** The result line: the run's summary, first sentence. */
  result: string;
}

/**
 * Work that has just finished: a capsule that was on a card (running or waiting for the owner) and is now in Today. Nothing
 * for the first board after load or a reconnect (`live` false), so old work never celebrates.
 */
export function doneEvents(prev: ReadonlyMap<string, Pick<Capsule, 'zone' | 'state'>> | undefined, board: Board, live: boolean): DoneEvent[] {
  if (!live || !prev) return [];
  const out: DoneEvent[] = [];
  for (const c of board.today) {
    const before = prev.get(c.key);
    if (!before || before.zone === 'today') continue;
    out.push({ key: c.key, agentId: c.agentId, title: c.title, result: firstSentence(c.blurb) });
  }
  return out;
}

export function firstSentence(text: string, max = 140): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  const s = m ? m[1] : t;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** mm:ss under an hour, then h:mm:ss. */
export function elapsedText(fromMs: number | undefined, now: number): string {
  if (!fromMs) return '';
  const s = Math.max(0, Math.floor((now - fromMs) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}

// ---------------------------------------------------------------- a free agent's chip

/**
 * A free agent's words: the status under its name in the strip, the label a screen reader hears and the pointer shows,
 * and, when it finished something today, the line for the small done mark on its chip.
 */
export function chipText(card: Pick<WallCard, 'name' | 'resting' | 'last'>): { sub: string; label: string; done?: string } {
  const sub = card.resting ? (card.resting === 1 ? '1 session resting' : `${card.resting} sessions resting`) : 'Idle';
  const done = card.last ? `Finished today: ${card.last.title}` : undefined;
  return { sub, label: `Open ${card.name}. ${sub}.${done ? ` ${done}.` : ''}`, done };
}

// ---------------------------------------------------------------- keyboard: arrow keys across the grid

/** The card an arrow key moves to, given each card's on-screen centre. Returns the same id when there is nowhere to go. */
export function nextCard(items: readonly { id: string; x: number; y: number }[], from: string, dir: 'left' | 'right' | 'up' | 'down'): string {
  const me = items.find((i) => i.id === from);
  if (!me) return items[0]?.id ?? from;
  const sameRow = (i: { y: number }) => Math.abs(i.y - me.y) < 12;
  if (dir === 'left' || dir === 'right') {
    const row = items.filter(sameRow).sort((a, b) => a.x - b.x);
    const at = row.findIndex((i) => i.id === from);
    const next = row[at + (dir === 'left' ? -1 : 1)];
    if (next) return next.id;
    // Off the end of a row: continue in reading order.
    const all = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
    const k = all.findIndex((i) => i.id === from);
    return (all[k + (dir === 'left' ? -1 : 1)] ?? me).id;
  }
  const others = items.filter((i) => (dir === 'up' ? i.y < me.y - 12 : i.y > me.y + 12));
  if (!others.length) return from;
  const rowY = dir === 'up' ? Math.max(...others.map((i) => i.y)) : Math.min(...others.map((i) => i.y));
  const row = others.filter((i) => Math.abs(i.y - rowY) < 12);
  return row.reduce((best, i) => (Math.abs(i.x - me.x) < Math.abs(best.x - me.x) ? i : best), row[0]).id;
}
