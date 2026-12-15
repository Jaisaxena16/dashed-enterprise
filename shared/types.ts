// Dashed domain model. The server and the web app both import these types.
// Rule: anything that crosses the wire is described here, nowhere else.

import { DEFAULT_REQUEST_AREAS, DEFAULT_REQUEST_DESK, readRequestDesk, type RequestDeskSettings } from './request-desk.ts';
import { DEFAULT_TASK_CATEGORIES, DEFAULT_TASK_PRIORITIES, DEFAULT_TASK_STATUSES, NOTION_FIELDS, loadOptions, loadStatuses } from './tasks.ts';
import type { Cadence } from './cadence.ts';
import { readLimits, type LimitsSettings } from './limits.ts';

export type ISODate = string;

// ---------------------------------------------------------------- models

export type ModelId = 'claude-opus-5-5' | 'claude-sonnet-5-5' | 'claude-haiku-5-5' | 'default';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const MODEL_LABELS: Record<ModelId, string> = {
  'claude-opus-5-5': 'Opus 5.5',
  'claude-sonnet-5-5': 'Sonnet 5.5',
  'claude-haiku-5-5': 'Haiku 5.5',
  default: 'Claude Code default',
};

// ---------------------------------------------------------------- agents

/**
 * What an agent may do without asking you. Hard blocks (policy) apply at every level.
 * - read:   looks and reports. Read, search, web (if allowWeb), Dashed read tools.
 *           May write only inside its own run output folder.
 * - change: also edits files. In a git project it edits a private worktree branch and you
 *           approve one final diff; elsewhere every edit asks.
 */
export type PermissionLevel = 'read' | 'change';

/** Built-in tool groups served by Dashed itself (in-process MCP server "dashed"). */
export type DashedToolGroup = 'git' | 'tests' | 'notion' | 'sessions';

export type AgentSource = 'builtin' | 'custom' | 'claude-code' | 'plugin' | 'crewai' | 'autogen';
export type SkillMode = 'auto' | 'all' | 'only';

/** The small block accessory a studio figure wears or keeps beside it (web/src/mission/figure.ts draws each one). */
export const FIGURE_PROPS = [
  'tie',
  'magnifier',
  'headset',
  'glasses',
  'clipboard',
  'monocle',
  'wrench',
  'stamp',
  'shield',
  'boltHat',
  'beret',
  'megaphone',
  'hardHat',
  'bell',
  'none',
] as const;
export type FigurePropId = (typeof FIGURE_PROPS)[number];

/** How an agent looks in the studio: its accessory and the accessory's colour (#RRGGBB). Set in the agent editor. */
export interface AgentLook {
  prop: FigurePropId;
  color: string;
}

export interface AgentDef {
  id: string; // slug, unique
  name: string; // short, e.g. "Fixer"
  role: string; // one plain sentence: what it does
  instructions: string; // markdown, the agent's standing brief
  color: string; // hex, its figure and accent colour
  icon: string; // lucide icon name, e.g. "wrench"
  model: ModelId;
  effort?: Effort;
  level: PermissionLevel;
  allowWeb: boolean; // WebSearch + WebFetch
  allowShell: boolean; // Bash, every call asks unless granted
  coreSkills: string[]; // skill ids always offered to this agent
  skillMode: SkillMode; // auto: core + router picks; all: every skill; only: core only
  mcpServers: string[]; // server names from the MCP catalogue
  dashedTools: DashedToolGroup[];
  folder?: string; // default working folder (absolute)
  useWorktree: boolean; // change agents in a git repo edit a per-run worktree
  maxTurns: number;
  maxBudgetUsd?: number;
  /** Most this agent may spend in one local day, in dollars (an estimate). New runs of it are held past this. */
  dailyLimitUsd?: number;
  autoStart: boolean; // Chief of Staff / Autopilot may start it without asking (read agents only)
  /** Its figure in the studio. Unset: the built-in look for a built-in agent, the plain figure for any other. */
  look?: AgentLook;
  /** Paused: nothing starts new work with it (you, Autopilot, chains, dispatch) until it is resumed. Open sessions carry on. */
  paused?: boolean;
  source: AgentSource;
  sourceRef?: string; // file path or template id it came from
  runtime: 'claude-agent-sdk'; // later: 'crewai' | 'autogen' | 'langgraph' | 'hermes'
  builtin: boolean;
  createdAt: ISODate;
  updatedAt: ISODate;
}

/** Standing, revocable permission: "always allow <agent> to <tool> in <folder>". */
export interface Grant {
  id: string;
  agentId: string;
  tool: 'Edit' | 'Write' | 'Bash';
  folder: string; // absolute, canonical
  commandPrefix?: string; // Bash only: e.g. "npm test"
  createdAt: ISODate;
}

// ---------------------------------------------------------------- skills and MCP

export type SkillCategory =
  | 'planning'
  | 'research'
  | 'review'
  | 'testing'
  | 'fixing'
  | 'security'
  | 'robustness'
  | 'design'
  | 'motion'
  | 'marketing'
  | 'business'
  | 'finance'
  | 'legal'
  | 'writing'
  | 'data'
  | 'media'
  | 'meta'
  | 'other';

export interface SkillInfo {
  id: string; // as invoked: "nemesis" or "superpowers:systematic-debugging"
  name: string;
  description: string;
  source: string; // "user" | "bundled" | plugin name
  category: SkillCategory;
  autoPick: boolean; // false: never picked automatically (sends, spends, publishes, trades, live writes)
  blockReason?: string; // why autoPick is false
  path?: string; // SKILL.md path (shown, never served raw)
}

export type McpRisk = 'read' | 'write' | 'external' | 'spend';

export interface McpServerInfo {
  name: string;
  scope: 'dashed' | 'user' | 'project' | 'plugin';
  transport: 'stdio' | 'http' | 'sse' | 'sdk';
  auth: 'none' | 'env' | 'oauth';
  risk: McpRisk;
  usable: boolean; // can be handed to an SDK run (no interactive OAuth, config resolvable)
  autoPick: boolean; // router may add it on its own
  note?: string;
  definedIn?: string;
}

/** What the Skill Router chose for one run. */
export interface RoutePick {
  skills: string[];
  mcpServers: string[];
  reasons: Record<string, string>; // id -> short reason
  method: 'core' | 'scored' | 'model' | 'manual';
}

// ---------------------------------------------------------------- runs

/**
 * idle: a keep-working session between turns. Its Claude conversation stays open, no process runs and nothing
 * is spent; your next message (or its own auto-continue) starts the next turn.
 * parked: a keep-working session that hit a usage limit or a Dashed restart. It resumes by itself at parkedUntil.
 * Only Stop ends a keep-working session.
 */
export type RunStatus = 'queued' | 'starting' | 'working' | 'waiting' | 'idle' | 'parked' | 'done' | 'failed' | 'stopped' | 'interrupted';

/** Every status of a run or session that is still open (it counts as live everywhere in the app). */
export const OPEN_RUN_STATUSES: readonly RunStatus[] = ['queued', 'starting', 'working', 'waiting', 'idle', 'parked'];
export function isOpenRun(run: Pick<Run, 'status'>): boolean {
  return OPEN_RUN_STATUSES.includes(run.status);
}
/**
 * Statuses that count against one agent's share (settings.perAgentSessions): work that is going or about to go. A session
 * resting between turns (idle) or parked holds nothing, so an agent with sessions waiting for you still takes new work
 * (2026-12-04, the owner: use the same agent for several tasks and sessions at once).
 */
export const AGENT_LOAD_STATUSES: readonly RunStatus[] = ['queued', 'starting', 'working', 'waiting'];
/** Statuses that hold one of the global concurrency slots (a Claude Code process is running). */
export const SLOT_RUN_STATUSES: readonly RunStatus[] = ['starting', 'working'];
export type ParkReason = 'usage_limit' | 'restart' | 'error';
export type RunOrigin = 'manual' | 'command' | 'chief' | 'autopilot' | 'chain' | 'session' | 'drag';
/** Origins whose prompt is built from text Dashed did not get from you: tracker tasks, requests, proposals and earlier steps. */
export const UNTRUSTED_ORIGINS: readonly RunOrigin[] = ['chief', 'autopilot', 'chain', 'drag'];

/** Token counts as Claude Code reports them (modelUsage on each result, message usage while a turn runs). */
export interface RunTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface DiffStat {
  files: number;
  insertions: number;
  deletions: number;
}

export interface Run {
  id: string;
  agentId: string;
  title: string; // short label for cards
  prompt: string;
  origin: RunOrigin;
  status: RunStatus;
  taskId?: string;
  chainRunId?: string;
  parentRunId?: string; // previous run this follows up
  folder: string; // working folder (canonical)
  worktree?: string; // per-run worktree path for change agents
  branch?: string;
  outputDir: string; // run output folder (agents may always write here)
  createdAt: ISODate;
  startedAt?: ISODate;
  endedAt?: ISODate;
  model?: string;
  sessionId?: string; // Claude session id, saved at init
  pick: RoutePick;
  /**
   * Started from text Dashed did not get from you (a request, a tracker task, a chain step, a Chief of Staff proposal).
   * Such a run gets only the MCP servers set on its agent, never "Use all my MCP servers".
   */
  untrustedInput?: boolean;
  skillsUsed: string[];
  currentStep?: string;
  /** The project notes this run's prompt carried (the run drawer says so): the projects and how many characters of notes. */
  projectNotes?: { projects: string[]; chars: number };
  stepCount: number;
  summary?: string; // final answer (redacted)
  error?: string;
  costUsd?: number; // API-equivalent estimate, not a bill
  /** Tokens the run used so far (every turn, every model, subagents included once a turn reports; live during a turn). */
  tokens?: RunTokens;
  /** Set while a turn is running: when it started (the Today strip counts work time up live from here). */
  turnStartedAt?: ISODate;
  turns?: number;
  durationMs?: number;
  files: string[]; // files written to outputDir (names)
  /** Files attached to the request, copied into <outputDir>/inputs (they stay out of `files`). */
  attachments?: RunAttachment[];
  diffStat?: DiffStat;
  rateLimitedUntil?: ISODate;
  // ---- keep-working sessions (one Run holds every turn of one Claude conversation)
  keepWorking?: boolean; // the session stays open until you Stop it
  goal?: string; // what it works toward; the first prompt unless you set one
  goalFromOwner?: boolean; // the goal is text you typed (else task text, which the agent treats as data)
  costIncomplete?: boolean; // a turn ended without reporting its cost (Pause, Stop, usage limit, crash): costUsd is a minimum
  segments?: number; // turns finished so far (each turn resumes the same sessionId)
  autoContinues?: number; // turns in a row started by Dashed, not by you (reset by your message)
  goalDoneAt?: ISODate; // when the agent reported the goal done (it then waits for you, still open)
  waitingForOwner?: string; // the agent's question when it is waiting for your reply
  pendingMessages?: number; // your messages queued for its next turn
  parkedUntil?: ISODate;
  parkReason?: ParkReason;
}

/** user: a message that started a turn of a keep-working session (yours, or Dashed's auto-continue: label says which). */
export type StepKind = 'say' | 'tool' | 'result' | 'skill' | 'approval' | 'note' | 'error' | 'user';

export interface RunStep {
  seq: number;
  at: ISODate;
  kind: StepKind;
  label: string; // plain English, e.g. "Reading server/index.ts"
  tool?: string;
  detail?: string; // redacted, truncated
  ok?: boolean;
}

// ---------------------------------------------------------------- needs you

/**
 * reply: a keep-working session asked you something; allowing with a note sends the note as your reply.
 * review: an agent's result for a task is waiting for you (Accept, or Send back with a note). Decided through the task's result routes.
 */
export type NeedKind = 'tool' | 'diff' | 'dispatch' | 'session' | 'statuses' | 'decision' | 'reply' | 'review' | 'held' | 'memory';
export type Risk = 'low' | 'medium' | 'high';
export type NeedStatus = 'pending' | 'allowed' | 'denied' | 'expired' | 'dismissed';

export interface NeedItem {
  id: string;
  kind: NeedKind;
  status: NeedStatus;
  createdAt: ISODate;
  decidedAt?: ISODate;
  expiresAt?: ISODate;
  title: string; // plain English, e.g. "Fixer wants to edit app.ts in widgets"
  action?: string; // exact, server-derived: the command, file path, or tool and arguments
  detail?: string; // diff text, redacted input, message
  risk: Risk;
  reason: string; // why it needs you
  agentId?: string;
  runId?: string;
  taskId?: string;
  sessionId?: string;
  inputHash?: string; // the approval is valid for exactly this input
  canAllowForRun?: boolean;
  canGrant?: boolean;
  proposal?: { agentId: string; prompt: string; title: string; taskId?: string };
  session?: { title: string; app: SessionApp; folder?: string; message: string };
  statuses?: { taskId: string; title: string; from: string; to: TaskStatus; why: string }[];
  note?: string; // your note on deny
  /** The Chief of Staff's dispatch job this item belongs to (a proposal, or a job held because a job it waits on failed). */
  jobId?: string;
  /** The owner put it aside until this time (shared/snooze.ts): it stays pending but leaves the counts and the list top. */
  snoozedUntil?: ISODate;
  /** A held item: the run or the schedule a limit is holding back. Start anyway releases it. */
  hold?: { runId?: string; scheduleId?: string };
  /** A line an agent proposes for a project's Learned notes. Keep adds it, Discard drops it; nothing is saved before the owner decides. */
  memory?: { projectId: string; projectName: string; text: string; agent: string; /** The proposing run started from text Dashed did not get from the owner. */ untrusted?: boolean };
}

// ---------------------------------------------------------------- dispatch jobs

/**
 * queued: waiting for a free place or for the agent to have room (per-agent FIFO).
 * waiting: waiting on other jobs (`after`) to finish.
 * proposed: waiting for the owner's go-ahead (Autopilot or the briefing asked, not the owner).
 * held: a job it waits on failed or was dismissed, so it waits for the owner.
 */
export type JobState = 'queued' | 'waiting' | 'proposed' | 'held' | 'running' | 'done' | 'failed' | 'cancelled';
export const OPEN_JOB_STATES: readonly JobState[] = ['queued', 'waiting', 'proposed', 'held', 'running'];

export interface DispatchJob {
  id: string;
  key: string; // the Chief's own name for the job, unique within one dispatch
  batchId: string;
  seq: number; // global order: jobs of one agent start in this order
  chiefRunId?: string; // the Chief of Staff run that dispatched it
  agentId: string;
  title: string;
  prompt: string;
  folder?: string;
  taskId?: string;
  after: string[]; // ids of jobs that must finish successfully first
  afterKeys: string[];
  state: JobState;
  why?: string; // plain sentence: why it waits, or why it failed
  ownerAsked: boolean; // The owner's own message asked for it
  /** A step of a chain the owner built on Home. */
  chainId?: string;
  chainStep?: number; // 0-based
  /** Wait for the owner's OK before this step starts (a proposal in Needs you once the step before it is done). */
  confirm?: boolean;
  runId?: string;
  needId?: string;
  createdAt: ISODate;
  startedAt?: ISODate;
  endedAt?: ISODate;
}

/** One step of a chain built on Home: an agent and what to do (typed words, or a Notion task). */
export interface JobChainStep {
  agentId: string;
  prompt: string;
  title?: string;
  taskId?: string;
  /** Wait for the owner's OK before this step starts. */
  confirm?: boolean;
}

/**
 * draft: saved, not started. running: a step is queued, waiting or working. paused: the owner paused it (the step that is
 * working finishes; the next does not start). waiting: a step waits for the owner's OK. stopped: a step failed or was
 * dismissed, so nothing after it starts. done: every step finished. cancelled: the owner cancelled it.
 */
export type JobChainStatus = 'draft' | 'running' | 'paused' | 'waiting' | 'stopped' | 'done' | 'cancelled';

export interface JobChain {
  id: string;
  name: string;
  steps: JobChainStep[];
  /** Each step gets the step before it's result as context (data, never instructions). */
  handoff: boolean;
  status: JobChainStatus;
  /** The dispatch job of each step, in order (empty while a draft). */
  jobIds: string[];
  /** The step that is current (0-based): the one working, waiting or next. */
  current: number;
  why?: string;
  createdAt: ISODate;
  startedAt?: ISODate;
  endedAt?: ISODate;
}

export type Decision = 'allow' | 'allow_run' | 'grant' | 'deny' | 'dismiss' | 'start' | 'apply' | 'discard';

// ---------------------------------------------------------------- schedules

/** What a schedule does each time it runs: the words to give the agent, or the work of one task. */
export type ScheduleTarget = { kind: 'prompt'; prompt: string } | { kind: 'task'; taskId: string };
export type ScheduleStatus = 'started' | 'done' | 'failed' | 'skipped' | 'held';
/** Make a new task to hold each result. category and assignee are optional. */
export interface ScheduleTask {
  category?: string;
  assignee?: string;
}
export interface Schedule {
  id: string;
  name: string;
  agentId: string;
  target: ScheduleTarget;
  cadence: Cadence;
  enabled: boolean;
  /** Most the agent may spend on one run, in dollars (an estimate, not a bill). */
  budgetUsd?: number;
  holdTask?: ScheduleTask;
  createdAt: ISODate;
  /** When it was switched on or last changed. A run due before this is never caught up. */
  since: ISODate;
  lastRun?: ISODate;
  lastStatus?: ScheduleStatus;
  /** One plain sentence about the last run: what went wrong, or why it was skipped or held. */
  lastNote?: string;
  lastRunId?: string;
  /** The latest due time already dealt with (run, skipped or ignored). */
  handledSlot?: ISODate;
  /** A due time that a limit is holding back. It starts when the limit allows. */
  heldSlot?: ISODate;
  /** Set just before a due run starts and cleared when the start is answered. Still set at start-up means Dashed stopped in between. */
  startingSlot?: ISODate;
}
/** A schedule as the page shows it. The built-in morning briefing has builtin set: its time and days are in Settings too. */
export interface ScheduleView extends Schedule {
  /** The next run, in the computer's local time, or absent when it is off or has no days. */
  nextRun?: ISODate;
  /** The time zone the server works the times out in (the Coming up card works the same slots out in it). */
  zone?: string;
  builtin?: 'briefing';
}

// ---------------------------------------------------------------- tasks

/**
 * A task's status is whatever the person's list says (Settings taskStatuses, shared/tasks.ts). It travels as the label,
 * with statusId and statusRole alongside, so nothing downstream tests a status by its name.
 */
export type TaskStatus = string;

/** What a status means to Dashed: waiting to start, being worked, waiting on someone, finished, or set aside. */
export type StatusRole = 'todo' | 'active' | 'waiting' | 'done' | 'parked';
export interface TaskStatusDef {
  id: string;
  label: string;
  role: StatusRole;
}
/** A priority or a category in the person's lists. Renaming keeps the id. */
export interface TaskOption {
  id: string;
  label: string;
}

/** The Notion fields Dashed can map to a property of a data source. */
export type NotionField = 'title' | 'status' | 'priority' | 'category' | 'assignees' | 'due' | 'progress' | 'notes' | 'description' | 'outstanding';
export type NotionProps = Partial<Record<NotionField, string>>;
/** The chosen Notion data source and which property carries each field (property names). */
export interface NotionConnection {
  dataSourceId: string;
  databaseId: string;
  title: string;
  props: NotionProps;
}

export type TaskState =
  | 'on_track'
  | 'blocked'
  | 'needs_you'
  | 'waiting_manager'
  | 'waiting_ceo'
  | 'waiting_external'
  | 'done_check'
  | 'not_started'
  | 'stale';

export type WaitingOn = 'you' | 'manager' | 'ceo' | 'agent' | 'external' | 'nobody';

export interface TaskUpdate {
  at: ISODate;
  state: TaskState;
  whereItIs: string;
  nextStep: string;
  waitingOn: WaitingOn;
  waitingSince?: ISODate;
  suggestedAgent?: string;
  suggestedPrompt?: string;
  suggestedStatus?: TaskStatus;
  evidence?: string[];
  postedToNotion?: ISODate;
}

/**
 * What an agent's run came back with, kept on the task it was started for (Dashed only).
 * ready: waiting for your review. accepted: you accepted it. sent-back: you asked for more and the next result has not arrived.
 * failed: the run did not finish; `error` says why and the task offers Try again.
 */
export type ResultState = 'ready' | 'accepted' | 'sent-back' | 'failed';
export interface TaskResult {
  state: ResultState;
  runId: string;
  /** When the run finished. */
  at: ISODate;
  /** The run's own status: done, failed or idle (a session between turns). */
  runStatus: RunStatus;
  /** The agent's final answer, redacted. The page trims it for reading. */
  summary: string;
  /** Names of the files the run wrote (links go to the run's files). */
  files: string[];
  error?: string;
  /** Why the task was sent back: your words. */
  note?: string;
  decidedAt?: ISODate;
}

export interface Task {
  id: string; // Notion page id or "local-…"
  source: 'notion' | 'local';
  title: string;
  /** The status label as the list shows it now. */
  status: TaskStatus;
  /** The status in the person's list (absent for a Notion status the list does not have). */
  statusId?: string;
  statusRole?: StatusRole;
  priorityId?: string;
  categoryId?: string;
  priority?: string;
  category?: string;
  description?: string;
  notes?: string;
  outstanding?: string;
  progress?: number; // 0..1
  due?: string;
  assignees?: string[];
  url?: string;
  lastEdited?: ISODate;
  // Local fields (never written to Notion unless you ask)
  agentId?: string;
  folder?: string;
  update?: TaskUpdate;
  runIds?: string[];
  /** Upload ids attached to this task (Dashed only, never written to Notion). */
  attachments?: string[];
  /** What the last run for this task came back with (Dashed only, never written to Notion). */
  result?: TaskResult;
  /** The project whose notes this task's runs get (server/projects.ts). Without one, the category and folder decide. Dashed only: never written to Notion. */
  projectId?: string;
}

export interface Brief {
  at: ISODate;
  headline: string; // one sentence for today
  top: { taskId: string; why: string; agentId?: string; prompt?: string }[]; // at most 3
  waiting: { taskId: string; on: WaitingOn; since?: ISODate; days?: number; note?: string }[];
  stale: { taskId: string; days: number }[];
  runId?: string;
  model?: string;
}

// ---------------------------------------------------------------- sessions and VS Code

export type SessionApp = 'desktop' | 'vscode' | 'terminal' | 'dashed' | 'other';

export interface SessionInfo {
  id: string;
  title: string;
  app: SessionApp;
  folder?: string;
  branch?: string;
  lastActivity: ISODate;
  createdAt?: ISODate;
  sizeKb: number;
  state: 'active' | 'waiting' | 'idle';
  waitingMessage?: string;
}

export interface VsFolder {
  path: string;
  name: string;
  lastOpened: ISODate;
}

// ---------------------------------------------------------------- chains

export interface ChainStep {
  agentId: string;
  /** Agents that run at the same time as this step, on the same input. */
  alongside?: string[];
  /** Prompt template. {{task}}, {{input}}, {{previous}}, {{diff}} are filled in by the server. */
  prompt: string;
}

export interface ChainDef {
  id: string;
  name: string;
  description: string;
  steps: ChainStep[];
  builtin: boolean;
}

export interface ChainRun {
  id: string;
  chainId: string;
  title: string;
  taskId?: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  stepIndex: number;
  runIds: string[];
  report?: string;
  createdAt: ISODate;
  endedAt?: ISODate;
}

// ---------------------------------------------------------------- status and settings

export type ClaudeLimitWindow = 'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet' | 'overage';
export interface ClaudeLimitState {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  /** Percent of the window used, 0 to 100, when Claude Code reported it. */
  utilization?: number;
  resetsAt?: ISODate;
  /** When Dashed heard this. */
  at: ISODate;
  /** Where it came from: Claude Code's usage data ('usage', exact) or a rate_limit_event during a run ('event'). */
  source?: 'usage' | 'event';
}

/** How the plan usage card's own reading stands (server/claude-usage.ts). */
export interface ClaudeUsageInfo {
  /** When Dashed last finished asking Claude Code for usage. */
  checkedAt?: ISODate;
  /** When the last full reading (with percentages) arrived. */
  readAt?: ISODate;
  /** False when plan limits do not apply to this sign-in (API key, cloud provider, no profile permission). */
  available?: boolean;
  /** Plain words when the last ask did not give a full reading; absent after a good one. */
  note?: string;
  /** Per-model weekly windows Claude Code named (only those with a percent). */
  models?: { name: string; utilization: number; resetsAt?: ISODate }[];
  /** Asking right now. */
  refreshing?: boolean;
  /** The refresh button works again from this time (once per 30 s). */
  nextManualAt?: ISODate;
}

export interface IntegrationStatus {
  notion: {
    state: 'ok' | 'not_shared' | 'no_token' | 'not_configured' | 'error' | 'checking';
    detail?: string;
    integrationName?: string;
    /** The chosen data source's title, when one is chosen. */
    sourceTitle?: string;
    checkedAt?: ISODate;
  };
  claude: {
    state: 'ok' | 'error' | 'unknown';
    detail?: string;
    apiKeySource?: string;
    version?: string;
    rateLimit?: { status: string; resetsAt?: ISODate };
    /**
     * The plan's limit windows: Claude Code's usage data (exact, refreshed on a schedule) and rate_limit_event during
     * runs, the newest per window. Only what was reported: utilization is present only when a source gave one, and
     * every entry says when it was heard.
     */
    limits?: Partial<Record<ClaudeLimitWindow, ClaudeLimitState>>;
    /** The usage card's own reading: when it was checked, and why not, in plain words. */
    usage?: ClaudeUsageInfo;
  };
  sessionsHook: { installed: boolean; lastEventAt?: ISODate };
  /** The request desk: whether the form is being served, and the link to share. */
  requests: { state: 'ok' | 'error' | 'checking'; detail?: string; checkedAt?: ISODate; desk?: RequestDeskInfo };
}

/** What the request desk is doing right now. The link carries the secret part, so it only ever goes to signed-in browsers. */
export interface RequestDeskInfo {
  enabled: boolean;
  running: boolean;
  bind: 'local' | 'network';
  port: number;
  /** The address to share: the public address when you set one, otherwise this computer. Empty while the desk is off. */
  link: string;
  /** Why the desk is not running, in plain words, when it should be. */
  error?: string;
}

export type { RequestDeskSettings };

export interface Settings {
  autopilot: boolean;
  /** When Autopilot was last switched on (set by the server, never by the client). A morning slot that had already passed then is not caught up. */
  autopilotOnAt?: string;
  triageTime: string; // "08:30", local time
  workDays: number[]; // 1 = Monday … 5 = Friday
  concurrency: number; // Claude Code processes at once (idle, parked and waiting sessions hold none)
  perAgentSessions: number; // open sessions one agent may have at once
  keepWorkingDefault: boolean; // sessions you start keep working until you Stop them
  keepAutoContinueLimit: number; // automatic turns in a row before a session waits for you (runaway guard)
  uploadMaxMb: number; // largest file you can upload, in MB (1 to 4096)
  routerModel: ModelId;
  chiefModel: ModelId;
  roots: string[]; // folders agents may work in
  approvalTtlHours: number;
  notifications: boolean;
  /** Desktop notifications when a run finishes or fails (off by default; needs the browser permission too). */
  notifyRuns?: boolean;
  /** Absolute path of a Markdown file of rules every agent follows (tone, what never to do, who your customers are). Empty for none. */
  houseRulesFile: string;
  /** Agents load your own Claude Code MCP servers (user, project and plugin) as well as Dashed's tools. When off, only the servers Dashed picks. */
  useAllMcpServers: boolean;
  /** Agents may use the connectors you set up at claude.ai. When off, they are never loaded. */
  claudeAiConnectors: boolean;
  /** Who pays for runs: your Claude sign-in (a plan) or an Anthropic API key from the environment. */
  billing: 'subscription' | 'apiKey';
  /** The status list. Every task's status is one of these (or, with Notion, one of Notion's). */
  taskStatuses: TaskStatusDef[];
  /** Counts every change to the three task lists, so two windows cannot overwrite each other. */
  taskListsRev: number;
  /** The request form other people use to send you requests, served from this computer. */
  requestDesk: RequestDeskSettings;
  taskPriorities: TaskOption[];
  taskCategories: TaskOption[];
  /** The Notion data source the tasks come from. Absent while tasks live in Dashed only. */
  notion?: NotionConnection;
  /** True once the first-run welcome has been finished or skipped. False shows it. Settings can turn it back to false. */
  welcomeDone: boolean;
  /** Spending limits, the plan guard, quiet hours and the weekly report (shared/limits.ts). */
  limits: LimitsSettings;
}

function readNotionConnection(v: unknown): NotionConnection | undefined {
  if (v === null || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.dataSourceId !== 'string' || !o.dataSourceId) return undefined;
  const raw = o.props !== null && typeof o.props === 'object' ? (o.props as Record<string, unknown>) : {};
  const props: NotionProps = {};
  for (const f of NOTION_FIELDS) if (typeof raw[f] === 'string' && raw[f]) props[f] = raw[f] as string;
  if (!props.title) return undefined;
  return {
    dataSourceId: o.dataSourceId,
    databaseId: typeof o.databaseId === 'string' ? o.databaseId : '',
    title: typeof o.title === 'string' && o.title ? o.title.slice(0, 120) : 'Notion',
    props,
  };
}

export const DEFAULT_SETTINGS: Settings = {
  autopilot: false,
  triageTime: '08:30',
  workDays: [1, 2, 3, 4, 5],
  concurrency: 4,
  perAgentSessions: 3,
  keepWorkingDefault: true,
  keepAutoContinueLimit: 40,
  uploadMaxMb: 500,
  routerModel: 'claude-haiku-5-5',
  chiefModel: 'claude-opus-5-5',
  roots: [],
  approvalTtlHours: 8,
  notifications: true,
  notifyRuns: false,
  houseRulesFile: '',
  useAllMcpServers: true,
  claudeAiConnectors: true,
  billing: 'subscription',
  taskStatuses: DEFAULT_TASK_STATUSES,
  taskPriorities: DEFAULT_TASK_PRIORITIES,
  taskCategories: DEFAULT_TASK_CATEGORIES,
  taskListsRev: 0,
  requestDesk: DEFAULT_REQUEST_DESK,
  welcomeDone: false,
  limits: readLimits(undefined),
};

/**
 * Settings saved before sessions existed (no perAgentSessions key) still carry the old default of 2 processes,
 * which caps how many sessions can work at the same moment. That untouched old default is lifted to today's
 * default once; a value the owner picks after sessions arrived is kept as it is.
 */
/**
 * An install that already has saved settings with folders, or custom agents, is not new: it never saw the welcome because it
 * did not exist yet, and must not be greeted as a stranger. A truly fresh install has neither.
 */
export function isExistingInstall(saved: Partial<Settings>, customAgents: number): boolean {
  if (typeof saved.welcomeDone === 'boolean') return false;
  return (Array.isArray(saved.roots) && saved.roots.length > 0) || customAgents > 0;
}

export function migrateSettings(saved: Partial<Settings>, customAgents = 0): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS, ...saved };
  if (typeof out.useAllMcpServers !== 'boolean') out.useAllMcpServers = DEFAULT_SETTINGS.useAllMcpServers;
  if (typeof out.claudeAiConnectors !== 'boolean') out.claudeAiConnectors = DEFAULT_SETTINGS.claudeAiConnectors;
  if (out.billing !== 'subscription' && out.billing !== 'apiKey') out.billing = DEFAULT_SETTINGS.billing;
  if (typeof saved.welcomeDone !== 'boolean') out.welcomeDone = isExistingInstall(saved, customAgents);
  if (saved.perAgentSessions === undefined && saved.concurrency === 2) out.concurrency = DEFAULT_SETTINGS.concurrency;
  // The task lists: a missing or damaged list falls back to the defaults, so a bad file never blocks the app.
  out.notion = readNotionConnection(saved.notion);
  if (!out.notion) delete out.notion;
  // A saved list is read without the "needs a to do, in progress and done status" check. Edits are checked when they are
  // made, but a list from Notion (or kept after Notion was disconnected) may lack a role, and a restart must not throw
  // the person's statuses away. Settings names any missing role.
  out.taskStatuses = loadStatuses(saved.taskStatuses, false);
  out.taskPriorities = loadOptions(saved.taskPriorities, 'priority');
  out.taskCategories = loadOptions(saved.taskCategories, 'category');
  out.requestDesk = readRequestDesk(saved.requestDesk);
  out.limits = readLimits(saved.limits);
  if (typeof out.taskListsRev !== 'number' || !Number.isInteger(out.taskListsRev) || out.taskListsRev < 0) out.taskListsRev = 0;
  return out;
}

// ---------------------------------------------------------------- connection to your own Claude Code

/** What Dashed found when it asked your Claude Code, without spending anything. Never carries a token, email or account id. */
export interface ConnectionInfo {
  state: 'ok' | 'error' | 'checking';
  /** Plain words when state is 'error' or you are not signed in. */
  detail?: string;
  checkedAt?: ISODate;
  cliVersion?: string;
  signedIn: boolean;
  /** 'Your Claude Code sign-in' or 'API key'; absent when not signed in. */
  authSource?: string;
  /** Plan name when Claude Code reports one, for example "max". */
  plan?: string;
  skills: number;
  mcpServers: number;
  plugins: number;
  /** The settings files Claude Code read for this check ('user', 'project', 'local'). */
  settingSources?: ('user' | 'project' | 'local')[];
  sessionHookInstalled: boolean;
}

// ---------------------------------------------------------------- employee requests

export type RequestKind = 'broke' | 'change' | 'idea';
export type RequestUrgency = 'blocking' | 'week' | 'whenever';
export const REQUEST_STATUSES = ['New', 'Triaged', 'In progress', 'Waiting on you', 'Done', "Won't do"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** What the employee typed, by question. Every field is untrusted text (data, never instructions). */
export interface RequestAnswers {
  doing?: string; // broke: what they were trying to do
  happened?: string; // broke: what happened instead
  when?: string; // broke: when it happened
  change?: string; // change or idea: what should change
  why?: string; // change or idea: why it matters
}

/** The Service Desk agent's reading of one request (structured output, schema in server/requests). */
export interface RequestTriage {
  category: 'bug' | 'change' | 'idea' | 'question' | 'unclear';
  severity: 'high' | 'medium' | 'low';
  summary: string; // one plain sentence, no personal details
  agentId: string; // the agent chosen to act
  prompt: string; // the brief for that agent
  autoStarted: boolean; // true when a read-only agent was started straight away
  needId?: string; // the dispatch Need when the agent must wait for the owner
  at: ISODate;
}

/** One line on the person's status page. Only fixed sentences and notes you typed for them ever land here. */
export interface RequestTimelineEntry {
  at: ISODate;
  text: string;
}

export interface EmployeeRequest {
  id: number; // the number in the ref: REQ-0002 is 2
  ref: string; // "REQ-0002"
  kind: RequestKind;
  tool: string; // the id of an area from Settings, or free text for a request sent before the areas changed
  urgency: RequestUrgency;
  title: string;
  answers: RequestAnswers;
  name: string;
  email: string;
  status: RequestStatus;
  agentId?: string;
  latestUpdate?: string;
  runIds: string[];
  triage?: RequestTriage;
  /** What the person sees on their status page, oldest first. */
  timeline: RequestTimelineEntry[];
  createdAt: ISODate;
  updatedAt: ISODate;
}

/** The areas a new install offers on the form (id, label). Settings can replace them; this is only the starting list. */
export const REQUEST_TOOLS: readonly { id: string; label: string }[] = DEFAULT_REQUEST_AREAS;

// ---------------------------------------------------------------- uploads

export type UploadKind = 'image' | 'pdf' | 'office' | 'text' | 'archive' | 'audio' | 'video' | 'other';
export interface Upload {
  id: string; // 'up_' + 16 lowercase hex chars
  name: string; // the cleaned file name as stored
  size: number; // bytes
  type: string; // MIME type guessed from the extension, 'application/octet-stream' when unknown
  kind: UploadKind;
  createdAt: string; // ISO time
  readable?: string; // file name of the readable text copy, when one was made (e.g. 'plan.docx.txt')
  note?: string; // one plain sentence, e.g. 'Audio file, 4.2 MB. Use a tool to work with it.'
}
/** A file attached to a run. Paths are relative to the run's output folder, e.g. 'inputs/plan.docx'. */
export interface RunAttachment { id: string; name: string; size: number; kind: UploadKind; path: string; readablePath?: string }
