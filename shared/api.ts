// Dashed HTTP API and live event stream: the single contract between server and web app.
import type { Cadence } from './cadence.ts';
import type { ProjectSummary } from './projects.ts';
import type {
  AgentDef,
  Brief,
  EmployeeRequest,
  RequestStatus,
  ChainDef,
  ChainRun,
  Decision,
  DispatchJob,
  Grant,
  JobChain,
  IntegrationStatus,
  McpServerInfo,
  NeedItem,
  RoutePick,
  Run,
  RunStep,
  ScheduleView,
  SessionInfo,
  Settings,
  SkillInfo,
  StatusRole,
  Task,
  TaskOption,
  TaskStatus,
  TaskStatusDef,
  NotionProps,
  VsFolder,
} from './types.ts';

// ---------------------------------------------------------------- security

/** Every state-changing request carries this header with value "1" (browsers cannot forge it cross-site). */
export const CSRF_HEADER = 'x-dashed';
/** Session hooks from Claude Code send the hook token in this header. */
export const HOOK_HEADER = 'x-dashed-hook';
/** HttpOnly cookie set when the launch link /?k=<token> is opened. */
export const SESSION_COOKIE = 'dashed_session';
/** The default port. */
export const PORT_DEFAULT = 4650;
/** The request desk (the form other people use to send you requests) defaults to this port. If PORT is overridden it sits on PORT + 1. */
export const REQUEST_DESK_PORT_DEFAULT = 4651;
/** 4650, or DASHED_PORT (1024 to 65535) on the server so a second copy can run beside the first. The web app never reads it. */
export const PORT = (() => {
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.DASHED_PORT;
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : PORT_DEFAULT;
})();
/** The request desk port for a given main port: 4651 on the default port, otherwise PORT + 1. */
export function requestDeskPortFor(port: number): number {
  return port === PORT_DEFAULT ? REQUEST_DESK_PORT_DEFAULT : port + 1;
}

// ---------------------------------------------------------------- snapshot and events

/** A message Dashed keeps in front of the owner until they dismiss it (for example, that a damaged file was recovered). */
export interface AppNotice {
  id: string;
  kind: 'recovered' | 'empty' | 'locked' | 'info';
  text: string;
  at: string;
}

/** One line of the audit trail (server/audit.ts), as the Activity log shows it. */
export interface AuditItem {
  ts: string;
  kind: string;
  actor: string;
  summary: string;
  ids?: Record<string, string | number>;
  data?: Record<string, unknown>;
}

export interface BackupItem {
  name: string;
  created: string;
  version: string;
  files: number;
  bytes: number;
}

export interface Snapshot {
  bootId: string;
  seq: number;
  agents: AgentDef[];
  runs: Run[]; // newest first, last 150, plus any older run that is still open (idle or parked sessions)
  needs: NeedItem[]; // pending first, then the last 50 decided
  tasks: Task[];
  brief?: Brief;
  status: IntegrationStatus;
  settings: Settings;
  sessions: SessionInfo[]; // newest first, last 60
  chains: ChainDef[];
  chainRuns: ChainRun[];
  requests: EmployeeRequest[]; // newest first, last 100
  /** The Chief of Staff's dispatch jobs: every open one, plus the newest 100 finished. */
  jobs: DispatchJob[];
  /** Chains built on Home: drafts, open ones and the newest finished. */
  jobChains: JobChain[];
  /** Every schedule, the built-in morning briefing first, each with its next run. */
  schedules?: ScheduleView[];
  /** Every project (no notes: they are fetched one at a time). */
  projects?: ProjectSummary[];
  stats: { skills: number; mcpServers: number; sessionsOutsideToday: number; runsToday: number };
  /** Devices waiting to be let in with "Add a device". Never the code or the secret. */
  pairing?: PairingInfo[];
  /** Notices the owner has not dismissed yet. */
  notices?: AppNotice[];
}

export type ServerEvent =
  | { t: 'snapshot'; snapshot: Snapshot }
  | { t: 'agent'; agent: AgentDef }
  | { t: 'agent.removed'; id: string }
  | { t: 'agents.order'; ids: string[] }
  | { t: 'run'; run: Run }
  | { t: 'step'; runId: string; step: RunStep }
  | { t: 'need'; need: NeedItem }
  | { t: 'tasks'; tasks: Task[] }
  | { t: 'task'; task: Task }
  | { t: 'brief'; brief: Brief }
  | { t: 'status'; status: IntegrationStatus }
  | { t: 'settings'; settings: Settings }
  | { t: 'sessions'; sessions: SessionInfo[] }
  | { t: 'chainRun'; chainRun: ChainRun }
  | { t: 'handover'; from: string; to: string; runId: string }
  | { t: 'job'; job: DispatchJob }
  | { t: 'jobChain'; chain: JobChain }
  | { t: 'jobChain.removed'; id: string }
  | { t: 'schedules'; schedules: ScheduleView[] }
  | { t: 'projects'; projects: ProjectSummary[] }
  | { t: 'requests'; requests: EmployeeRequest[] }
  | { t: 'request'; request: EmployeeRequest; arrived?: boolean }
  | { t: 'pairing'; pairing: PairingInfo[] }
  | { t: 'notices'; notices: AppNotice[] }
  | { t: 'toast'; level: 'info' | 'success' | 'warn' | 'error'; text: string };

/** SSE frames carry `id: <bootId>:<seq>` and `data: <ServerEvent JSON>`. On reconnect the client
 * sends Last-Event-ID; the server replays from its ring buffer or sends a fresh snapshot. */
export interface EventFrame {
  id: string;
  event: ServerEvent;
}

// ---------------------------------------------------------------- request and response shapes

export interface ApiError {
  error: string;
  detail?: string;
}

export interface AgentInput {
  name: string;
  role: string;
  instructions: string;
  color?: string;
  icon?: string;
  model?: AgentDef['model'];
  effort?: AgentDef['effort'];
  level?: AgentDef['level'];
  allowWeb?: boolean;
  allowShell?: boolean;
  coreSkills?: string[];
  skillMode?: AgentDef['skillMode'];
  mcpServers?: string[];
  dashedTools?: AgentDef['dashedTools'];
  folder?: string;
  useWorktree?: boolean;
  maxTurns?: number;
  maxBudgetUsd?: number;
  /** Most this agent may spend in a local day. null on an update clears it. */
  dailyLimitUsd?: number | null;
  autoStart?: boolean;
  /** Its figure in the studio. null on an update goes back to the default look. */
  look?: AgentDef['look'] | null;
  paused?: boolean;
  /** Also write it as ~/.claude/agents/<id>.md so normal Claude Code sessions can use it. */
  saveAsClaudeAgent?: boolean;
}

/** PUT /api/agents/order: the agents in their new order (the Agents page and the studio follow it). */
export interface AgentOrderRequest {
  ids: string[];
}

/** One clarifying question Claude asked, and the owner's answer (Create with Claude). */
export interface DraftAnswer {
  question: string;
  answer: string;
}

/** POST /api/agents/draft: Claude drafts a whole agent from one sentence. */
export interface DraftAgentRequest {
  description: string;
  /** Create with Claude: Claude may ask up to 3 short questions first when the description is too vague. */
  mayAsk?: boolean;
  /** Answers to those questions. Once there are answers, Claude drafts and asks nothing more. */
  answers?: DraftAnswer[];
  /** The accessory colours the editor offers (hex). The drafted look takes one of them. */
  lookColors?: string[];
}
export interface DraftAgentResponse {
  draft: AgentInput;
  why: Record<string, string>; // field -> reason
  /** 'questions': the description was too vague, `questions` holds up to 3 and `draft` is empty. Absent means a draft. */
  kind?: 'draft' | 'questions';
  questions?: string[];
  /** Skills that are never picked automatically (sending, spending, trading, live CRM writes, paid keys) but may fit:
   * listed for the owner to add by hand. They are never in draft.coreSkills. */
  mayAdd?: { id: string; reason: string }[];
  /** Said when the name Claude chose is taken and the draft carries another one. */
  nameNote?: string;
  /** True when Claude could not be reached and the draft came from the skill suggestions alone. */
  fallback?: boolean;
}

/** POST /api/chains/draft: Claude drafts a whole chain (Home's chain builder) from a description. */
export interface DraftChainRequest {
  description: string;
  answers?: DraftAnswer[];
}
export interface DraftChainStep {
  /** An existing agent's id, or '' when no agent fits (see missingAgent). */
  agentId: string;
  prompt: string;
  /** Wait for the owner's OK before this step starts (steps 2 and later). */
  confirm: boolean;
  /** When no agent fits: what an agent for this step would do (a one-click start for Create with Claude). */
  missingAgent?: string;
  why?: string;
}
export interface DraftChainResponse {
  kind: 'draft' | 'questions';
  questions?: string[];
  name: string;
  /** Give each step the result of the step before it. */
  handoff: boolean;
  steps: DraftChainStep[];
  why?: string;
}

/** POST /api/agents/suggest: live suggestions while editing an agent. */
export interface SuggestRequest {
  name?: string;
  role?: string;
  instructions?: string;
}
export interface SuggestResponse {
  skills: { id: string; reason: string }[];
  mcpServers: { name: string; reason: string }[];
  dashedTools: AgentDef['dashedTools'];
  level: AgentDef['level'];
  allowWeb: boolean;
}

export interface ImportSource {
  kind: 'claude-code' | 'plugin';
  id: string; // file path
  name: string;
  description: string;
  plugin?: string;
  alreadyImported: boolean;
}
export type ImportRequest =
  | { kind: 'claude-code' | 'plugin'; path: string }
  | { kind: 'crewai'; yaml: string }
  | { kind: 'autogen'; json: string };
export interface ImportResponse {
  agents: AgentDef[];
  warnings: string[];
}

export interface StartRunRequest {
  agentId: string;
  prompt: string;
  title?: string;
  taskId?: string;
  folder?: string;
  /** Override the Skill Router: exact skills and MCP servers for this run. */
  skills?: string[];
  mcpServers?: string[];
  origin?: Run['origin'];
  /** Keep the session open and working until you Stop it. Defaults to settings.keepWorkingDefault for runs you start. */
  keepWorking?: boolean;
  goal?: string;
  /** Set by the run composer when you typed the request yourself. Drags and suggestions leave it off, so their text is treated as data. */
  goalFromOwner?: boolean;
  /** The prompt carries text from a request, a tracker task or another agent: the run gets only the MCP servers set on its agent. It can only be turned on, never off. */
  untrustedInput?: boolean;
  /** Upload ids (at most 20) to attach. A run for a task also gets the task's own attachments: the task's files first, then these, deduped by id, 20 at most. */
  attachments?: string[];
  /** The person answered "Start anyway" to a spending, plan or quiet-hours question (409 with detail "over-limit"). */
  startAnyway?: boolean;
}
/** POST /api/job-chains */
export interface CreateJobChainRequest {
  name?: string;
  steps: { agentId: string; prompt: string; title?: string; taskId?: string; confirm?: boolean }[];
  /** Each step gets the step before it's result as context (default true). */
  handoff?: boolean;
  /** Save without starting. */
  draft?: boolean;
}

/** POST /api/jobs/:id/reassign */
export interface ReassignJobRequest {
  agentId: string;
}
/** POST /api/jobs/:id/reassign */
export interface ReassignJobRequest {
  agentId: string;
}
export interface RunMessageRequest {
  text: string;
  startAnyway?: boolean;
  /** Upload ids (at most 20) to attach to this message. */
  attachments?: string[];
}
/** POST /api/runs/:id/follow-up */
export interface RunFollowUpRequest {
  text: string;
  startAnyway?: boolean;
  /** Upload ids (at most 20) to attach to the follow-up. */
  attachments?: string[];
}
export interface PreviewRunResponse {
  pick: RoutePick;
  folder: string;
  willUseWorktree: boolean;
  needsApprovalToStart: boolean;
}

export interface DecideRequest {
  decision: Decision;
  note?: string;
  /** A memory item only: the line as the owner edited it before keeping it. */
  text?: string;
}

/** Status, priority and category are sent as the id from the person's list (a label is accepted too). */
export interface CreateTaskRequest {
  title: string;
  description?: string;
  notes?: string;
  outstanding?: string;
  status?: TaskStatus;
  priority?: string;
  category?: string;
  /** 0 to 1. */
  progress?: number;
  due?: string;
  /** Free-text names, at most 10. */
  assignees?: string[];
  agentId?: string;
  folder?: string;
  /** Start the assigned agent right away. */
  start?: boolean;
  /** Upload ids (at most 20) kept with the task. */
  attachments?: string[];
  /** The project whose notes the task's runs get (an id from GET /api/projects). */
  projectId?: string;
}
/** Every field is optional; a field that is absent is left alone. null clears priority, category, progress and due. */
export interface UpdateTaskRequest {
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: string | null;
  category?: string | null;
  /** 0 to 1. */
  progress?: number | null;
  due?: string | null;
  notes?: string | null;
  outstanding?: string | null;
  assignees?: string[];
  agentId?: string | null;
  folder?: string | null;
  /** null or an empty string goes back to choosing by category and folder. */
  projectId?: string | null;
  /** Replaces the task's upload ids (at most 20). An empty list clears them. */
  attachments?: string[];
}

/** PUT /api/task-lists. Lists that are absent stay as they are. moveTo says where the tasks of each removed value go. */
export interface TaskListsRequest {
  /** The settings.taskListsRev these edits were made against. A different value is refused with 409. */
  rev?: number;
  statuses?: TaskStatusDef[];
  priorities?: TaskOption[];
  categories?: TaskOption[];
  moveTo?: {
    statuses?: Record<string, string>;
    priorities?: Record<string, string | null>;
    categories?: Record<string, string | null>;
  };
}
export interface TaskListsResponse {
  settings: Settings;
  /** How many tasks changed value. */
  moved: number;
}

export interface NotionSource {
  id: string;
  title: string;
  databaseId?: string;
}
export interface NotionSourcesResponse {
  items: NotionSource[];
}
export interface NotionPropertyInfo {
  name: string;
  type: string;
  options?: { id: string; name: string }[];
}
export interface NotionInspectResponse {
  dataSourceId: string;
  databaseId: string;
  title: string;
  properties: NotionPropertyInfo[];
  /** The mapping Dashed would use: the saved one when this source is already connected, else its guess. */
  props: NotionProps;
  /** Saved roles by option id, when connected already. */
  roles?: Record<string, StatusRole>;
}
export interface NotionConnectRequest {
  dataSourceId: string;
  props: NotionProps;
  /** A role for each status option, by option id. A missing one is guessed from its name. */
  roles?: Record<string, StatusRole>;
}

/** POST /api/command: the Ctrl+K bar. */
export interface CommandRequest {
  text: string;
  /** Upload ids (at most 20) for every run the command starts, or for the task it creates. */
  attachments?: string[];
}
export interface CommandResponse {
  kind: 'run' | 'agent-draft' | 'task' | 'chain' | 'navigate' | 'answer';
  message: string;
  runId?: string;
  taskId?: string;
  chainRunId?: string;
  draft?: DraftAgentResponse;
  navigate?: string;
}

/**
 * POST /api/schedules and PATCH /api/schedules/:id. Every field is checked on the server. On a patch a field that is absent is left alone.
 * holdTask: null (on a patch) stops making a task for each result.
 */
export interface ScheduleInput {
  name?: string;
  agentId?: string;
  /** The words to give the agent. Send this or taskId. */
  prompt?: string;
  /** Run this task each time. Send this or prompt. */
  taskId?: string;
  cadence?: Cadence;
  enabled?: boolean;
  /** Dollars. null clears it. */
  budgetUsd?: number | null;
  holdTask?: { category?: string; assignee?: string } | null;
}
export interface SchedulesResponse {
  items: ScheduleView[];
  /** Autopilot is the master switch: while it is off nothing runs by itself. */
  autopilot: boolean;
}

/** POST /api/tasks/:id/result/send-back */
export interface SendBackRequest {
  note: string;
}

export interface TriageRequest {
  /** First run proposes a status for every project (bulk accept into Notion). */
  full?: boolean;
}

export interface SessionHookEvent {
  hook_event_name: 'Notification' | 'Stop' | 'SessionStart' | 'SessionEnd' | 'UserPromptSubmit';
  session_id: string;
  cwd?: string;
  transcript_path?: string;
  message?: string;
}

// ---------------------------------------------------------------- route table

export const ROUTES = {
  snapshot: 'GET /api/snapshot',
  events: 'GET /api/events',
  status: 'GET /api/status',

  agentsList: 'GET /api/agents',
  agentsCreate: 'POST /api/agents',
  /** Registered before agentsUpdate, so "order" is never read as an agent id. */
  agentsOrder: 'PUT /api/agents/order',
  agentsUpdate: 'PUT /api/agents/:id',
  agentsRemove: 'DELETE /api/agents/:id',
  agentsDraft: 'POST /api/agents/draft',
  agentsSuggest: 'POST /api/agents/suggest',
  agentsImportSources: 'GET /api/agents/import-sources',
  agentsImport: 'POST /api/agents/import',
  agentGrants: 'GET /api/agents/:id/grants',
  grantRevoke: 'DELETE /api/grants/:id',

  skills: 'GET /api/skills',
  mcp: 'GET /api/mcp',

  runGet: 'GET /api/runs/:id',
  runStart: 'POST /api/runs',
  runPreview: 'POST /api/runs/preview',
  runStop: 'POST /api/runs/:id/stop',
  runFollowUp: 'POST /api/runs/:id/follow-up',
  /** Send a message into a keep-working session: starts its next turn now if idle or parked, else queues it for the next turn. */
  runMessage: 'POST /api/runs/:id/message',
  /** End the current turn of a keep-working session; the session stays open (idle). Stop ends the session. */
  runPause: 'POST /api/runs/:id/pause',

  requestsList: 'GET /api/requests',
  requestUpdate: 'PATCH /api/requests/:id', // body RequestUpdateRequest; the owner closes or reopens a request
  requestTriage: 'POST /api/requests/:id/triage', // run the Service Desk again
  /** Replace the secret part of the request form link. The old link stops working at once. Answers the new RequestDeskInfo. */
  requestDeskLink: 'POST /api/requests/desk/link',
  runSteps: 'GET /api/runs/:id/steps',
  runDiff: 'GET /api/runs/:id/diff',
  runFile: 'GET /api/runs/:id/files/:name',
  /** Show one output file in the file manager (Explorer, Finder). Only files directly inside the run's output folder. */
  runFileReveal: 'POST /api/runs/:id/files/:name/reveal',

  /** Uploads: the body of the create call is the raw file bytes (application/octet-stream) with header x-file-name (URI-encoded). */
  uploadsList: 'GET /api/uploads',
  uploadsCreate: 'POST /api/uploads',
  uploadsRemove: 'DELETE /api/uploads/:id',
  uploadsRaw: 'GET /api/uploads/:id/raw',

  needDecide: 'POST /api/needs/:id',
  /** Put a pending item aside until a time (shared/snooze.ts), or bring it back with until null. Body SnoozeNeedRequest. */
  needSnooze: 'POST /api/needs/:id/snooze',

  tasksList: 'GET /api/tasks',
  tasksCreate: 'POST /api/tasks',
  tasksUpdate: 'PATCH /api/tasks/:id',
  tasksRemove: 'DELETE /api/tasks/:id',
  tasksPostUpdate: 'POST /api/tasks/:id/post-update',
  tasksRefresh: 'POST /api/tasks/refresh',
  /** Replace the status, priority and category lists in one go. Body TaskListsRequest. Answers TaskListsResponse. */
  taskLists: 'PUT /api/task-lists',
  /** The Notion data sources the integration can see (needs NOTION_TOKEN). Answers NotionSourcesResponse. */
  notionSources: 'GET /api/notion/sources',
  /** Read one data source's properties and guess the mapping. Body {dataSourceId}. Answers NotionInspectResponse. */
  notionInspect: 'POST /api/notion/inspect',
  /** Choose the data source and the mapping. Body NotionConnectRequest. Answers the new Settings. */
  notionConnect: 'POST /api/notion/connect',
  /** Stop reading Notion. Local tasks stay. Answers the new Settings. */
  notionDisconnect: 'DELETE /api/notion',

  /** Schedules (shared/cadence.ts for the cadence). Body ScheduleInput. */
  schedules: 'GET /api/schedules',
  scheduleCreate: 'POST /api/schedules',
  scheduleUpdate: 'PATCH /api/schedules/:id',
  scheduleRemove: 'DELETE /api/schedules/:id',
  /** Run it once now, whether or not Autopilot is on. Answers the schedule. */
  scheduleRunNow: 'POST /api/schedules/:id/run',
  /** Project memory (shared/projects.ts). Notes live in DATA_DIR/projects/<id>.md and the last 20 versions are kept. */
  projects: 'GET /api/projects',
  projectGet: 'GET /api/projects/:id',
  projectCreate: 'POST /api/projects',
  projectUpdate: 'PATCH /api/projects/:id',
  projectVersions: 'GET /api/projects/:id/versions',
  projectVersion: 'GET /api/projects/:id/versions/:version',
  /** Body { version }. The page as it is now is kept first, so a restore can be undone. */
  projectRestore: 'POST /api/projects/:id/restore',
  alerts: 'GET /api/alerts',
  alertsUpdate: 'PUT /api/alerts',
  alertChannelAdd: 'POST /api/alerts/channels',
  alertChannelUpdate: 'PATCH /api/alerts/channels/:id',
  alertChannelRemove: 'DELETE /api/alerts/channels/:id',
  alertChannelTest: 'POST /api/alerts/channels/:id/test',
  reports: 'GET /api/reports',
  reportMake: 'POST /api/reports/make',
  spend: 'GET /api/spend',

  /** Results come back to the task. Accept moves it to the first finished status. */
  resultAccept: 'POST /api/tasks/:id/result/accept',
  /** Body SendBackRequest: a note is required. Continues the same run with the note. */
  resultSendBack: 'POST /api/tasks/:id/result/send-back',
  /** A failed run: start the task again. */
  resultRetry: 'POST /api/tasks/:id/result/retry',
  /** A run with no task: make a task that holds its result. Answers the Task. */
  runSaveAsTask: 'POST /api/runs/:id/save-as-task',

  triage: 'POST /api/triage',
  command: 'POST /api/command',
  chainStart: 'POST /api/chains/:id/start',

  jobs: 'GET /api/jobs',
  /** The Switchboard: move a job that has not started to another agent. Body ReassignJobRequest. */
  jobReassign: 'POST /api/jobs/:id/reassign',
  /** Move a queued job to the front of its agent's queue. */
  jobPromote: 'POST /api/jobs/:id/promote',
  /** Front of the queue, started now when a place is free (409 with the reason otherwise). */
  jobStartNow: 'POST /api/jobs/:id/start-now',
  /** Chains from Home. Body CreateJobChainRequest. */
  jobChains: 'GET /api/job-chains',
  jobChainCreate: 'POST /api/job-chains',
  /** Create with Claude: a drafted chain for the builder. Saves nothing. Body DraftChainRequest. */
  chainsDraft: 'POST /api/chains/draft',
  /** Start a saved draft. */
  jobChainStart: 'POST /api/job-chains/:id/start',
  /** Body { paused: boolean }: pause, or carry on. */
  jobChainPause: 'POST /api/job-chains/:id/pause',
  /** Cancel every step not finished (a step at work is stopped); a draft is deleted. */
  jobChainCancel: 'POST /api/job-chains/:id/cancel',
  /** Body JobChainStep: one more step at the end. */
  jobChainAppend: 'POST /api/job-chains/:id/steps',

  sessions: 'GET /api/sessions',
  sessionContinue: 'POST /api/sessions/:id/continue',
  sessionsHook: 'POST /api/sessions/hook', // { install: boolean }
  vscodeFolders: 'GET /api/vscode/folders',
  openFolder: 'POST /api/open-folder',

  settingsGet: 'GET /api/settings',
  settingsUpdate: 'PUT /api/settings',

  /** The audit trail, newest first. Query: from, to (YYYY-MM-DD), kind, limit. With format=csv or format=jsonl it downloads the file instead. */
  audit: 'GET /api/audit',
  /** Hide a notice. */
  noticeDismiss: 'POST /api/notices/:id/dismiss',
  /** The finished backups in DATA_DIR/backups, newest first. */
  backups: 'GET /api/backups',
  /** Make a backup now (the last 10 are kept). Answers the BackupItem. */
  backupNow: 'POST /api/backup',

  /** The plan usage card's refresh button. No body. Returns IntegrationStatus['claude'] after asking; once per 30 s (429 with the wait). */
  claudeUsageRefresh: 'POST /api/claude/usage/refresh',

  /** What your own Claude Code reports (CLI version, sign-in, counts, session hook). Returns ConnectionInfo; cached for 60 seconds. */
  connection: 'GET /api/connection',
  /** Asks Claude Code again now. No body. Returns ConnectionInfo. */
  connectionRefresh: 'POST /api/connection/refresh',

  hookSession: 'POST /api/hooks/session',

  // "Add a device". The first three need no sign-in: a new device uses them to ask, to wait and to
  // claim its cookie. They still need the allowed host, the x-dashed header, a same-origin Origin and a JSON body.
  /** No body. Returns PairStartResponse. */
  pairStart: 'POST /api/pair/start',
  /** Body { id }. Returns PairStatusResponse; an unknown id looks the same as an expired one. */
  pairStatus: 'POST /api/pair/status',
  /** Body { id, secret }. Sets the session cookie once the request is approved; one claim only. */
  pairClaim: 'POST /api/pair/claim',
  /** Signed in: the devices waiting. */
  pairList: 'GET /api/pair/requests',
  /** Signed in. Body { id, code }: the code typed from the new device's screen. */
  pairApprove: 'POST /api/pair/approve',
  /** Signed in. Body { id }. */
  pairDeny: 'POST /api/pair/deny',
  /** Signed in. Body { confirm: true }: new key, this browser stays signed in, every other one is signed out. */
  sessionRotate: 'POST /api/session/rotate',
} as const;

export type ListResponse<T> = { items: T[] };
export type SkillsResponse = ListResponse<SkillInfo>;
export type McpResponse = ListResponse<McpServerInfo>;
export type GrantsResponse = ListResponse<Grant>;
export type FoldersResponse = ListResponse<VsFolder>;

/** POST /api/needs/:id/snooze: an ISO time within two days, or null to bring the item back now. */
export interface SnoozeNeedRequest {
  until: string | null;
}

/**
 * PATCH /api/requests/:id. A status change records one fixed sentence on the person's status page. A note is shown to the
 * person on that page as typed, so write it for them (the Requests view says so).
 */
export interface RequestUpdateRequest {
  status?: RequestStatus;
  note?: string;
}

// ---------------------------------------------------------------- Add a device

/** A device waiting to sign in, as signed-in browsers see it. The code and the secret are never in it. */
export interface PairingInfo {
  id: string;
  /** From the browser's User-Agent, for example "iPhone, Safari" or "Windows, Edge". */
  label: string;
  createdAt: string;
  expiresAt: string;
}

export type PairState = 'pending' | 'approved' | 'denied' | 'expired';

/** POST /api/pair/start. The secret stays in that browser's memory only; the code is shown big on its screen. */
export interface PairStartResponse {
  id: string;
  code: string;
  secret: string;
  /** Milliseconds until the request expires (a duration, so the two clocks need not agree). */
  expiresIn: number;
}

/** POST /api/pair/status. Unknown, used and expired requests all read { state: 'expired' }. */
export interface PairStatusResponse {
  state: PairState;
  expiresIn?: number;
}
