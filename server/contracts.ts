// Internal contracts between server modules. Each module exports exactly the factory named here,
// with exactly this signature; server/index.ts wires them together. Change a contract only by
// editing this file (and say so in your report).
import type { McpServerConfig, McpSdkServerConfigWithInstance, Options } from '@anthropic-ai/claude-agent-sdk';
import type { UsageCall, UsageReading } from './claude-usage.ts';
import type { Uploads } from './uploads.ts';
import type { Projects } from './projects.ts';
import type {
  CommandResponse,
  CreateTaskRequest,
  DraftAgentRequest,
  DraftAgentResponse,
  ImportRequest,
  ImportResponse,
  ImportSource,
  SessionHookEvent,
  SuggestRequest,
  SuggestResponse,
  TriageRequest,
  UpdateTaskRequest,
  AgentInput,
} from '../shared/api.ts';
import type {
  AgentDef,
  AgentSource,
  Brief,
  ChainDef,
  ChainRun,
  DashedToolGroup,
  Decision,
  DispatchJob,
  JobChain,
  Effort,
  Grant,
  IntegrationStatus,
  McpServerInfo,
  ModelId,
  NeedItem,
  Risk,
  RoutePick,
  Run,
  RunOrigin,
  RunStep,
  SessionInfo,
  Settings,
  SkillInfo,
  Task,
  TaskResult,
  TaskStatus,
  TaskUpdate,
  VsFolder,
} from '../shared/types.ts';
import type { StartCheck } from '../shared/limits.ts';
import type { Bus } from './events.ts';
import type { JsonStore } from './store.ts';

// ---------------------------------------------------------------- shared deps

export interface Logger {
  info(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  error(msg: string, extra?: unknown): void;
}

export interface BaseDeps {
  store: JsonStore;
  bus: Bus;
  log: Logger;
  settings: () => Settings;
}

/**
 * One-shot structured Claude call (no tools, JSON schema output, validated). Used by the Skill
 * Router, the agent wizard, triage and the command bar. If `asAgent` is given, the call is
 * recorded as a Run of that agent so its figure animates.
 */
export interface StructuredRequest {
  model: ModelId;
  effort?: Effort;
  system: string;
  prompt: string;
  schema: Record<string, unknown>; // JSON Schema, type object
  asAgent?: string;
  title?: string;
  origin?: RunOrigin;
  taskId?: string;
  timeoutMs?: number;
  /** The limit check was already made, or the person asked for this one (a pressed button): it is not held. */
  limitChecked?: boolean;
}
/** What a structured call throws when a spending, plan or quiet-hours limit holds work Dashed starts on its own. */
export const isHeldError = (err: unknown): err is Error & { held: true } => !!err && typeof err === 'object' && (err as { held?: unknown }).held === true;
export type StructuredFn = <T>(req: StructuredRequest) => Promise<{ value: T; run?: Run }>;

// ---------------------------------------------------------------- policy (server/agents/policy.ts)

export interface RunAllow {
  tool: string;
  key: string; // from Policy.allowKey: e.g. "Edit|c:\\...\\widgets" or "Bash|npm test"
}

export interface ToolContext {
  agent: AgentDef;
  run: Run;
  roots: string[]; // canonical folders agents may work in
  readRoots: string[]; // extra read-only folders (skill folders, plugin folders)
  grants: Grant[];
  runAllows: RunAllow[];
  /** "Use all my MCP servers" is on: any MCP server Claude Code loaded for this run may be used, not only the picked ones. */
  allowUnpickedMcp?: boolean;
}

export type PolicyVerdict =
  | { decision: 'allow'; why: string }
  | {
      decision: 'ask';
      risk: Risk;
      title: string; // plain English, server-derived
      action: string; // exact command / path / tool + args (redacted)
      reason: string;
      canAllowForRun: boolean;
      canGrant: boolean;
    }
  | { decision: 'deny'; reason: string };

export interface Policy {
  /** Runs in the SDK PreToolUse hook for EVERY tool call. Unknown tools are denied. */
  check(toolName: string, input: Record<string, unknown>, ctx: ToolContext): PolicyVerdict;
  /** Key remembered by "allow for this run" and grants; null when the call must never be remembered. */
  allowKey(toolName: string, input: Record<string, unknown>, ctx: ToolContext): string | null;
  /** Extra SDK disallowedTools rules for this agent (belt and braces with check()). */
  disallowedTools(agent: AgentDef): string[];
  /** Built-in tool names this agent gets (the SDK `tools` option). */
  builtinTools(agent: AgentDef): string[];
}
export type CreatePolicy = () => Policy;

// ---------------------------------------------------------------- runner (server/agents/runner.ts)

export interface StartRunInput {
  agentId: string;
  prompt: string;
  title?: string;
  origin: RunOrigin;
  taskId?: string;
  folder?: string;
  skills?: string[]; // manual override of the router
  mcpServers?: string[];
  chainRunId?: string;
  parentRunId?: string;
  resumeSessionId?: string; // continue a Claude Code session (always forked)
  extraContext?: string; // appended to the system prompt (e.g. chain input, diff)
  keepWorking?: boolean; // a keep-working session (only owner-started origins; Autopilot, chains and dispatch never)
  goal?: string;
  /** The goal is text you typed yourself (run composer, command bar), so the agent is told it is your words. Never for drags. */
  goalFromOwner?: boolean;
  /** The prompt carries text from a request, a tracker task or another agent: only the MCP servers set on the agent, never "Use all my MCP servers". */
  untrustedInput?: boolean;
  /** Upload ids to copy into the run's inputs folder. Merged after the task's own attachments, when it has a task: task files first, deduped by id, 20 at most. */
  attachments?: string[];
  /** Most this one run may spend, in dollars (a schedule's own limit). The smaller of this and the agent's limit applies. */
  maxBudgetUsd?: number;
  /** The person chose "Start anyway": the spending, plan and quiet-hours checks (server/limits.ts) are skipped for this run. */
  overrideLimit?: boolean;
  /** The limit check was already made for this start (a schedule's "Run now"): the runner does not hold it again, but the allowance still caps its spend. */
  limitChecked?: boolean;
}

export interface Runner {
  /** Start any queued work the current settings now allow (called after Settings change). */
  kick?(): void;
  start(input: StartRunInput): Promise<Run>;
  stop(runId: string, reason?: string): Promise<void>;
  /** Ends a resting keep-working session as finished (done, not stopped): used when its result is accepted. Returns whether it did. */
  finishResting?(runId: string, note: string): boolean;
  followUp(runId: string, text: string, attachments?: string[]): Promise<Run>;
  /** Let a run that a limit is holding go ahead now ("Start anyway"). False when it is not waiting. */
  startAnyway?(runId: string): boolean;
  /** Your message into a keep-working session (see ROUTES.runMessage). */
  send(runId: string, text: string, attachments?: string[]): Promise<Run>;
  /** End the current turn of a keep-working session; it stays open (idle). */
  pause(runId: string): Promise<void>;
  /** Decide a pending NeedItem of kind tool | diff | dispatch | session | statuses. */
  decide(needId: string, decision: Decision, note?: string): Promise<NeedItem>;
  /** Put a pending item aside until an ISO time, or bring it back (null). Checked with shared/snooze.ts checkSnooze. */
  snooze(needId: string, until: unknown): NeedItem;
  get(runId: string): Run | undefined;
  list(): Run[]; // newest first
  needs(): NeedItem[];
  /** Add a NeedItem raised by another module (dispatch proposals, session waits, status batches). */
  raiseNeed(need: Omit<NeedItem, 'id' | 'createdAt' | 'status'>): NeedItem;
  /**
   * Register what happens when a non-tool need is decided (dispatch, statuses, session). A handler that throws on
   * Start of a proposal (a dispatch item with no job) means nothing started: the item stays pending and decide() throws.
   */
  onNeedDecided(fn: (need: NeedItem, decision: Decision) => void | Promise<void>): void;
  steps(runId: string): Promise<RunStep[]>;
  diff(runId: string): Promise<string>;
  onFinished(fn: (run: Run) => void): void;
  structured: StructuredFn;
  /** Sign-in source, CLI version and the latest subscription rate-limit state seen by any run. */
  claudeStatus(): IntegrationStatus['claude'];
  /** The plan usage card's reading (server/claude-usage.ts): merged into the limits, newest per window, and saved. */
  applyUsage?(reading: UsageReading): void;
  /** The usage call on a live run's own Claude Code process, when one is running a turn. */
  liveUsageCall?(): UsageCall | undefined;
  /** Called after any run's turn ends. */
  onTurnEnded?(fn: () => void): void;
  /** Called once per turn, at its first model answer, with the usage call on that live Claude Code process. */
  onLiveUsage?(fn: (call: UsageCall) => void): void;
  /** Mark runs left running by a previous process as interrupted and expire their approvals. */
  recover(): Promise<void>;
  shutdown(): Promise<void>;
}

/** The SDK query() shape the runner calls (injectable for tests). */
export type QueryFn = (params: { prompt: string; options: Options }) => AsyncIterable<unknown>;

/** Waits used by keep-working sessions. Production uses the defaults; tests shorten them. */
export interface KeepTiming {
  /** After a Dashed restart, a working session resumes this long after start-up (default 10 s). */
  restartDelayMs: number;
  /** A usage limit with no reset time in it parks the session this long (default 15 minutes). */
  unknownLimitMs: number;
  /** Parked sessions that would resume at the same moment are spread out by this much (default 20 s). */
  staggerMs: number;
  /** Retries after a crash: the wait before each one (default 30 s, 2 min, 10 min). */
  errorRetryMs: number[];
  /** A usage-limit park lasts at least this long, also when the reset time is already past (default 60 s). */
  minLimitMs: number;
  /** After five usage-limit parks in a row with no work done, the next one lasts at least this long (default 15 minutes). */
  limitBackoffMs: number;
}

export interface RunnerDeps extends BaseDeps {
  registry: Registry;
  policy: Policy;
  catalogue: SkillCatalogue;
  router: SkillRouter;
  dashedTools: DashedTools;
  tasks: Tasks;
  /** The uploaded files store; without it attachments are ignored. Injected so tests can use a temp-dir store. */
  uploads?: Pick<Uploads, 'get' | 'filePath' | 'readablePath'>;
  /** Replaces the SDK query() (tests). Default: the real SDK, or the fake one with DASHED_FAKE_RUNNER=1. */
  query?: QueryFn;
  timing?: Partial<KeepTiming>;
  /** The parsed ~/.claude.json (the person's per-folder trust). Replaced in tests. */
  claudeJson?: () => unknown;
  /** The person's ~/.claude folder (user settings). Replaced in tests. */
  claudeDir?: string;
  /**
   * May this first turn start now? Asked each time the queue is looked at, only for work Dashed starts on its own. A run it
   * refuses stays queued (held) and starts by itself when the answer changes.
   */
  startGate?: (input: StartRunInput) => StartCheck;
  /** Dollars left of the daily and monthly allowance for this agent, or undefined when no limit is set. Caps what one run may spend. */
  allowanceUsd?: (agentId: string) => number | undefined;
  /** A run was just held, with the reason. Called once per hold. */
  onHold?: (run: Run, check: Extract<StartCheck, { ok: false }>) => void;
  /** A held run was let go, by the limit lifting or by "Start anyway". */
  onRelease?: (run: Run) => void;
  /** A held run was dropped at start because its agent no longer exists. Called before the run's own event. */
  onDropHeld?: (run: Run) => void;
  /** Start was pressed on a proposal but nothing started; the item is back in Needs you. `reason` is what the person is told. */
  onProposalNotStarted?: (need: NeedItem, reason: string) => void;
  /** Project memory (server/projects.ts): the notes a run gets, and whether remember_for_project is offered. Late-bound like the tools. */
  projects?: () => (Pick<Projects, 'notesFor' | 'count'> & Partial<Pick<Projects, 'matchesFor'>>) | undefined;
}
export type CreateRunner = (deps: RunnerDeps) => Runner;

// ---------------------------------------------------------------- in-process tools (server/agents/dashed-tools.ts)

/** What a keep-working session reports with mcp__dashed__session_report. */
export interface SessionReport {
  status: 'done' | 'needs_owner';
  message: string;
}

export interface DashedToolContext {
  runId: string;
  folder: string; // canonical working folder (worktree for change agents)
  agent: AgentDef;
  /** Keep-working sessions only: adds the session_report tool, which calls this. */
  sessionReport?: (report: SessionReport) => void;
  /** The run started from text Dashed did not get from the owner (see UNTRUSTED_ORIGINS in the runner). */
  untrusted?: () => boolean;
  /**
   * True while the run's latest message from a person is the owner's own words (the composer, the command bar,
   * a follow-up or a message into the session). Text from Notion, files, web pages and Dashed's own
   * carry-on nudges never counts. The Chief's dispatch_jobs reads it.
   */
  ownerAsked?: () => boolean;
}
export interface DashedTools {
  /** An in-process MCP server named "dashed" with the requested tool groups, bound to one run. */
  server(groups: DashedToolGroup[], ctx: DashedToolContext): McpSdkServerConfigWithInstance;
  /** Tool names (mcp__dashed__…) that are read-only, so the policy can auto-allow them. */
  readOnlyToolNames(): string[];
}
export interface DashedToolsDeps {
  log: Logger;
  tasks: Tasks;
  sessions: Sessions;
  /** The Chief of Staff's dispatcher (late-bound: it needs the runner, which needs these tools). */
  dispatcher?: () => Dispatcher | undefined;
  /** Project memory (late-bound): remember_for_project only asks the owner, through this. */
  projects?: () => Pick<Projects, 'propose' | 'count'> | undefined;
  /** Runs `fn` as this actor in the audit trail (an agent id), so a change an agent makes is recorded under its name. */
  runAs?: <T>(actor: string, fn: () => T) => T;
}

// ---------------------------------------------------------------- dispatch

export interface JobInput {
  key: string;
  agentId: string;
  title?: string;
  prompt: string;
  folder?: string;
  taskId?: string;
  after?: string[];
}

/** The answer to moving a queued job: the job as it now stands, or a plain sentence saying why not. */
export type JobMove = { ok: true; job: DispatchJob } | { ok: false; why: string };
/** The answer to a chain action from Home: the chain as it now stands, or a plain sentence saying why not. */
export type ChainMove = { ok: true; chain: JobChain } | { ok: false; why: string };

export interface Dispatcher {
  /** The owner drags a queued job into another agent's lane: it joins the end of that queue, and the start rules are checked again for the new agent. */
  reassign(jobId: string, agentId: string): JobMove;
  /** A queued job goes to the front of its agent's queue. */
  promote(jobId: string): JobMove;
  /** Front of the queue, and started now when a place is free; otherwise refused with the reason (it stays at the front). */
  startNow(jobId: string): JobMove;
  /**
   * The Chief hands over jobs. ownerAsked: the owner's own latest message asked for this, so every job starts
   * (queued as needed). Otherwise read agents start only as Autopilot would, and the rest become proposals.
   */
  submit(input: { chiefRunId?: string; ownerAsked: boolean; jobs: JobInput[] }): { jobs: DispatchJob[]; rejected: { key: string; why: string }[] };
  list(): DispatchJob[];
  forRun(chiefRunId: string): DispatchJob[];
  /** Chains from Home: steps in order, each a job after the one before. */
  createChain(input: { name?: string; steps?: unknown[]; handoff?: boolean; draft?: boolean }): ChainMove;
  /** Start a saved draft. */
  startChain(id: string): ChainMove;
  /** Pause (the step at work finishes, the next waits) or carry on. */
  pauseChain(id: string, paused: boolean): ChainMove;
  /** Cancel: every step not finished is cancelled, a step at work is stopped. A draft is deleted. */
  cancelChain(id: string): Promise<ChainMove>;
  /** One more step at the end (a task dropped on the chain). */
  appendStep(id: string, step: unknown): ChainMove;
  chains(): JobChain[];
  /** Start whatever may start now (called after runs end and settings change). */
  pump(): void;
  /** Reconcile jobs with the runner after a restart, then start the pump. */
  start(): void;
  stop(): void;
}

export type CreateDashedTools = (deps: DashedToolsDeps) => DashedTools;

// ---------------------------------------------------------------- skills (server/skills/*)

export interface SkillCatalogue {
  skills(): SkillInfo[];
  skill(id: string): SkillInfo | undefined;
  mcpServers(): McpServerInfo[];
  /** SDK configs for named servers. Secrets resolved from env in memory only. Unusable names skipped. */
  mcpConfigs(names: string[]): { configs: Record<string, McpServerConfig>; skipped: string[] };
  /** Folders agents may read for skills (SKILL.md and references). */
  skillRoots(): string[];
  refresh(): Promise<void>;
}
export type CreateCatalogue = (deps: { log: Logger; workFolders?: () => string[] }) => Promise<SkillCatalogue>;

export interface SkillRouter {
  /** Skills and MCP servers for one run of `agent` on `text`. Never throws: falls back to core skills. */
  pick(agent: AgentDef, text: string): Promise<RoutePick>;
  suggest(req: SuggestRequest): Promise<SuggestResponse>;
}
export type CreateRouter = (deps: { log: Logger; catalogue: SkillCatalogue; structured: StructuredFn; settings: () => Settings }) => SkillRouter;

// ---------------------------------------------------------------- registry (server/agents/registry.ts)

export interface Registry {
  list(): AgentDef[];
  get(id: string): AgentDef | undefined;
  create(input: AgentInput, source?: AgentSource, sourceRef?: string): Promise<AgentDef>;
  update(id: string, patch: Partial<AgentInput>): Promise<AgentDef>;
  remove(id: string): Promise<void>; // built-ins cannot be removed (reset instead)
  /** Put the agents in a new order (Agents page, studio). Optional so test doubles need not implement it. */
  reorder?(ids: unknown): Promise<AgentDef[]>;
  grants(agentId?: string): Grant[];
  addGrant(g: Omit<Grant, 'id' | 'createdAt'>): Promise<Grant>;
  revokeGrant(id: string): Promise<void>;
  importSources(): Promise<ImportSource[]>;
  import(req: ImportRequest): Promise<ImportResponse>;
  draft(req: DraftAgentRequest): Promise<DraftAgentResponse>;
  chains(): ChainDef[];
}
export type CreateRegistry = (deps: BaseDeps & { catalogue: SkillCatalogue; router: SkillRouter; structured: StructuredFn }) => Promise<Registry>;

// ---------------------------------------------------------------- integrations (server/integrations/*)

export interface Tasks {
  list(): Task[];
  get(id: string): Task | undefined;
  refresh(): Promise<void>;
  status(): IntegrationStatus['notion'];
  create(req: CreateTaskRequest): Promise<Task>;
  update(id: string, req: UpdateTaskRequest): Promise<Task>;
  /**
   * Delete a task the owner chose to delete. A Dashed-only task is removed; a Notion task is moved to Notion's trash (restorable
   * there for 30 days), never deleted for good. Either way its Dashed fields (agent, folder, update) go too.
   */
  remove(id: string): Promise<{ id: string; where: 'local' | 'notion' }>;
  setUpdate(id: string, update: TaskUpdate): Promise<Task>;
  /** Post the latest update as a comment on the Notion page. */
  postUpdate(id: string): Promise<Task>;
  /** Post an arbitrary comment on the Notion page (redacted). */
  addComment(id: string, text: string): Promise<Task>;
  applyStatuses(items: { taskId: string; to: TaskStatus }[]): Promise<{ ok: number; failed: string[] }>;
  linkRun(taskId: string, runId: string): Promise<void>;
  /** What the last run for a task came back with (server/results.ts). undefined clears it. */
  setResult(id: string, result: TaskResult | undefined): Promise<Task>;
  /** Start polling (every 2 minutes) and do a first refresh. */
  start(): void;
  stop(): void;
}
export type CreateTasks = (deps: BaseDeps) => Tasks;

export interface Sessions {
  list(): SessionInfo[];
  refresh(): Promise<void>;
  /** From the Claude Code session hook (Notification / Stop). Raises or clears "Needs you" items. */
  onHook(evt: SessionHookEvent): void;
  hookStatus(): IntegrationStatus['sessionsHook'];
  installHook(): Promise<void>; // backs up ~/.claude/settings.json first
  uninstallHook(): Promise<void>;
  startedOutsideToday(): number;
  /** Recent session titles and last activity for a folder (Chief of Staff evidence). */
  folderActivity(folder: string): { lastActivity?: string; titles: string[] };
  start(): void;
  stop(): void;
}
export type CreateSessions = (
  deps: BaseDeps & {
    raiseNeed: Runner['raiseNeed'];
    /** Dismiss a session's own pending need when the owner answers in that session. */
    decideNeed?: (needId: string, decision: Decision) => Promise<unknown>;
    /** The saved needs: after a restart, a session's pending need is found here again. */
    needs?: Runner['needs'];
    hookToken: string;
  },
) => Sessions;

export interface VsCode {
  folders(): Promise<VsFolder[]>;
  /** Opens an existing folder inside an allowed root in a new VS Code window. No shell. */
  open(folder: string): Promise<void>;
}
export type CreateVsCode = (deps: { log: Logger; settings: () => Settings }) => VsCode;

// ---------------------------------------------------------------- orchestrator (server/orchestrator.ts)

export interface Orchestrator {
  brief(): Brief | undefined;
  triage(req: TriageRequest): Promise<Brief>;
  /** attachments: upload ids carried by every run the command starts (or by the task it creates). Other answers ignore them. */
  command(text: string, attachments?: string[], startAnyway?: boolean): Promise<CommandResponse>;
  startChain(chainId: string, input: { taskId?: string; prompt?: string; folder?: string; attachments?: string[] }): Promise<ChainRun>;
  chainRuns(): ChainRun[];
  /** Map of task id -> project folder guesses (editable on the task). */
  folderFor(task: Task): string | undefined;
  start(): void; // scheduler (daily triage at settings.triageTime on work days when Autopilot is on)
  stop(): void;
  /** Run something on every scheduler tick (once a minute), after the briefing check. Schedules (server/schedules.ts) use it, so there is one clock. */
  onTick(fn: () => void | Promise<void>): void;
}
export type CreateOrchestrator = (
  deps: BaseDeps & {
    runner: Runner;
    registry: Registry;
    tasks: Tasks;
    sessions: Sessions;
    structured: StructuredFn;
    /** Asks the spending, plan and quiet-hours limits for work the person starts once its agent is known (throws 409 "over-limit"). */
    gateOwner?: (agentId: string, startAnyway: unknown) => void;
    /** Would work Dashed starts on its own (the morning briefing) be held right now? */
    held?: (origin: RunOrigin) => boolean;
  },
) => Orchestrator;
