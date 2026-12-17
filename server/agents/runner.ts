// The runner: the queue, every Claude Agent SDK run, the "Needs you" approvals broker, change
// diffs, structured one-shot calls, and recovery after a restart.
//
// Each agent run is one query() on the person's own Claude Code login with: settingSources from decideTrust (user,
// project and local settings for a folder they trusted in Claude Code, user settings alone otherwise) and settings
// { disableAllHooks: true } (their skills, plugins and CLAUDE.md, none of their hooks), permissionMode 'default', the
// in-process dashed server (plus their own MCP servers, or only the agent's and the catalogue's picks when Settings turns
// "Use all my MCP servers" off or the run was started from a request, a tracker task, a chain step or a proposal), the
// claude_code preset prompt plus the Dashed append, a PreToolUse hook that asks the
// policy about EVERY tool call (onFailure 'block'), canUseTool for the asks (which wait for the person), and the cleaned
// environment from claudeEnv() (sdk-env.ts: the sign-in variables pass, every other secret is stripped).
//
// FakeRunner: with DASHED_FAKE_RUNNER=1 query() is replaced by a scripted generator that emits
// SDK-shaped messages and calls the real hook and canUseTool. Everything else is the real code.
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { CanUseTool, HookCallback, McpServerConfig, Options, PermissionResult, SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import type { AgentDef, ClaudeLimitWindow, Decision, IntegrationStatus, NeedItem, NeedStatus, ParkReason, RoutePick, Run, RunAttachment, RunOrigin, RunStatus, RunStep, RunTokens, StepKind } from '../../shared/types.ts';
import { OPEN_RUN_STATUSES, SLOT_RUN_STATUSES, UNTRUSTED_ORIGINS } from '../../shared/types.ts';
import { checkSnooze } from '../../shared/snooze.ts';
import { scriptedRunner } from '../test-mode.ts';
import { AUTOMATED_ORIGINS } from '../../shared/limits.ts';
import type { CreateRunner, KeepTiming, PolicyVerdict, QueryFn, RunAllow, Runner, RunnerDeps, SessionReport, StartRunInput, StructuredRequest, ToolContext } from '../contracts.ts';
import { INPUTS_DIR, attachmentBlock, uniqueName } from '../attachments.ts';
import { HttpError } from '../http.ts';
import { decideTrust, unreadableNote, UNTRUSTED_NOTE, type TrustDecision } from './trust.ts';
import { CLAUDE_DIR, CLAUDE_JSON, OUTPUTS_DIR, PROJECT_DIR, canonical, dataPath, ensureDir, exists, insideAny, shortFolder } from '../paths.ts';
import { redact, truncate } from '../redact.ts';
import { REMEMBER_TOOL } from '../../shared/projects.ts';
import { ROLE_TOOLS, SESSION_REPORT_TOOL, stopDashedToolProcesses } from './dashed-tools.ts';
import { isClaudeImageName, killTree, ownProcessGroup, processImageName, processStartMs } from '../platform.ts';
import { grantFor } from './policy.ts';
import { agentSystemAppend } from './rules.ts';
import { claudeEnv, REFUSE_API_KEY, refusesApiKey, sdkEnv } from './sdk-env.ts';
import { mergeLimitEvent, mergeUsageReading, noteFor, usageCallOn } from '../claude-usage.ts';
import type { UsageCall, UsageReading } from '../claude-usage.ts';
import { applyWorktree, branchDiff, createWorktree, diff as worktreeDiff, discardWorktree, isGitRepo, removeWorktreeFolder } from './worktree.ts';

type Json = Record<string, unknown>;
type AskVerdict = Extract<PolicyVerdict, { decision: 'ask' }>;

const MAX_RUNS = 400;
const MAX_DECIDED_NEEDS = 500;
const ROUTER_TIMEOUT_MS = 25_000;
const STRUCTURED_TIMEOUT_MS = 120_000;
const DIFF_DETAIL_MAX = 60_000;
const ACTIVE_STATUSES: RunStatus[] = ['queued', 'starting', 'working', 'waiting'];
/** A leftover process is only killed at recovery when it started within this long of the recorded spawn. */
const PID_START_TOLERANCE_MS = 10_000;
const DETAIL_MAX = 6000;
const ACTION_MAX = 400;

// ---------------------------------------------------------------- keep-working sessions

/** Origins where you started the work yourself: only these may keep working (Autopilot, chief, chains and dispatch never do). */
const OWNER_ORIGINS: readonly RunOrigin[] = ['manual', 'command', 'drag', 'session'];
/**
 * Sessions of one agent that count against settings.perAgentSessions: starting, working or waiting for an approval (a
 * queued later turn of a session counts too). Resting and parked sessions do not, so the agent takes new work meanwhile.
 */
const SESSION_HOLD_STATUSES: readonly RunStatus[] = ['starting', 'working', 'waiting'];
export const KEEP_NUDGE =
  'Carry on toward the goal. When it is fully done, call session_report with status done and a summary. If you need the owner, call it with status needs_owner and your question.';
export const KEEP_LIMIT_PROMPT = 'Carry on where you left off; your usage limit has reset.';
export const KEEP_RESTART_PROMPT = 'Dashed restarted. Check what was already finished before carrying on.';
export const KEEP_ERROR_PROMPT = 'Dashed started this turn again after an error. Check what was already finished before carrying on.';
const KEEP_LABELS: Record<Exclude<SegmentKind, 'owner'>, string> = {
  auto: 'Dashed: carry on toward the goal',
  limit: 'Dashed: carry on after the usage limit reset',
  restart: 'Dashed: carry on after a restart',
  error: 'Dashed: try again after an error',
};
/** Loop guard: this many Dashed-started turns in a row without any real tool use, and the session waits for you. */
const KEEP_IDLE_TURNS = 3;
const MESSAGE_MAX = 20_000;
const DEFAULT_TIMING: KeepTiming = {
  restartDelayMs: 10_000,
  unknownLimitMs: 15 * 60_000,
  staggerMs: 20_000,
  errorRetryMs: [30_000, 2 * 60_000, 10 * 60_000],
  minLimitMs: 60_000,
  limitBackoffMs: 15 * 60_000,
};
const BUDGET_DONE = 'Waiting for you: reached the spending limit since your last message';
const FOLDER_GONE = 'Waiting for you: its folder is no longer allowed in Settings';
/** Error text that means a subscription usage limit, not a crash. */
const USAGE_LIMIT_RE = /usage limit|weekly limit|5[- ]hour limit|five[- ]hour limit|hit your limit|limit (?:will )?resets?/i;

/** The kind of turn: your message, an auto-continue, or a resume after a usage limit, a restart or an error. */
type SegmentKind = 'owner' | 'auto' | 'limit' | 'restart' | 'error';
interface SegmentPlan {
  kind: SegmentKind;
  messages?: string[]; // owner turns: your messages, oldest first
}

/** What a keep-working session needs between turns and across a restart (persisted in keep-sessions.json). */
interface KeepState {
  inbox: string[]; // your messages for its next turn
  next?: SegmentPlan; // the turn it starts when it leaves parked or queued
  first?: { input: StartRunInput; internal: Internal }; // its first turn, while still queued
  extraContext?: string;
  errors: number; // crashes in a row
  idleTurns: number; // Dashed-started turns in a row with no real tool use
  costMark?: number; // run.costUsd when you last wrote: the spending limit counts from here
  limitParks?: number; // usage-limit parks in a row with no work done (backs off after 5)
  ownerSpoke?: boolean; // the latest message from a person in this session is the owner's own (dispatch_jobs reads it)
}

const RESULT_ERRORS: Record<string, string> = {
  error_max_turns: 'It used all of its turns before it finished.',
  error_max_budget_usd: 'It reached its spending limit before it finished.',
  error_during_execution: 'Claude Code hit an error while working.',
  error_max_structured_output_retries: 'It could not produce a valid structured answer.',
};

// ---------------------------------------------------------------- small helpers

const isRecord = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

// ---------------------------------------------------------------- token counting (the Today strip on Home)

export const NO_TOKENS: RunTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
export const addTokens = (a: RunTokens, b: RunTokens): RunTokens => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });
const whole = (v: unknown): number => Math.max(0, Math.round(num(v) ?? 0));
const anyTokens = (t: RunTokens): boolean => t.input + t.output + t.cacheRead + t.cacheWrite > 0;

/** One Messages API usage object (an assistant message while a turn runs). */
export function tokensFromUsage(u: unknown): RunTokens | undefined {
  if (!u || typeof u !== 'object' || Array.isArray(u)) return undefined;
  const r = u as Record<string, unknown>;
  const t = { input: whole(r.input_tokens), output: whole(r.output_tokens), cacheRead: whole(r.cache_read_input_tokens), cacheWrite: whole(r.cache_creation_input_tokens) };
  return anyTokens(t) ? t : undefined;
}

/** A result's modelUsage (every model, subagents and compaction included), summed. Falls back to its main-loop usage. */
export function tokensFromResult(m: Record<string, unknown>): RunTokens | undefined {
  const mu = m.modelUsage;
  if (mu && typeof mu === 'object' && !Array.isArray(mu)) {
    let sum = NO_TOKENS;
    for (const v of Object.values(mu as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const r = v as Record<string, unknown>;
      sum = addTokens(sum, { input: whole(r.inputTokens), output: whole(r.outputTokens), cacheRead: whole(r.cacheReadInputTokens), cacheWrite: whole(r.cacheCreationInputTokens) });
    }
    if (anyTokens(sum)) return sum;
  }
  return tokensFromUsage(m.usage);
}

const LIMIT_WINDOWS: readonly ClaudeLimitWindow[] = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'overage'];
/** Claude Code's utilization as a percent: a fraction (0 to 1) is scaled up, a percent kept; anything else is dropped. */
export function limitPercent(v: unknown): number | undefined {
  const n = num(v);
  if (n === undefined || n < 0) return undefined;
  const pct = n <= 1 ? n * 100 : n;
  return pct > 100.5 ? undefined : Math.min(100, Math.round(pct * 10) / 10);
}
const nowIso = (): string => new Date().toISOString();
const errText = (err: unknown): string => String((err as Error)?.message ?? err);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.());

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

function firstLine(text: string, max: number): string {
  const line = text.trim().split(/\r?\n/).find((l) => l.trim()) ?? '';
  return truncate(line.trim(), max);
}

function lowerFirst(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** sha256 of the tool name and its exact input: an approval is for exactly this call. */
export function hashToolInput(toolName: string, input: unknown): string {
  return createHash('sha256').update(`${toolName}\n${stableStringify(input)}`).digest('hex');
}

function toIso(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === 'string' && v && !Number.isNaN(Date.parse(v))) return new Date(Date.parse(v)).toISOString();
  return undefined;
}

function localTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  } catch {
    return new Date(ms).toISOString();
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback()), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback());
      },
    );
  });
}

/** Text of a tool_result block's content (string or text blocks). */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (isRecord(b) && b.type === 'text' ? str(b.text) : isRecord(b) && b.type === 'image' ? '[image]' : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function shortPath(p: string, run: Run): string {
  if (!p) return '';
  for (const base of [run.worktree, run.folder, run.outputDir]) {
    if (!base) continue;
    const rel = path.relative(base, p);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.replace(/\\/g, '/');
  }
  return shortFolder(p);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return truncate(url, 60);
  }
}

/** Plain-English label for a tool call, shown in the step timeline and the figure's bubble. */
export function describeTool(name: string, input: Json, run: Run): string {
  const p = (k: string) => shortPath(str(input[k]), run);
  switch (name) {
    case 'Read':
      return `Reading ${p('file_path')}`;
    case 'Grep':
      return `Searching for "${truncate(str(input.pattern), 60)}"`;
    case 'Glob':
      return `Looking for files matching ${truncate(str(input.pattern), 60)}`;
    case 'LS':
      return `Listing ${p('path') || 'the folder'}`;
    case 'Write':
      return `Writing ${p('file_path')}`;
    case 'Edit':
    case 'MultiEdit':
      return `Editing ${p('file_path')}`;
    case 'NotebookEdit':
      return `Editing ${p('notebook_path')}`;
    case 'Bash':
    case 'PowerShell':
      return `Running ${truncate(firstLine(str(input.command), 120), 80)}`;
    case 'WebSearch':
      return `Searching the web for "${truncate(str(input.query), 60)}"`;
    case 'WebFetch':
      return `Reading ${hostOf(str(input.url))}`;
    case 'Skill':
      return `Using skill ${str(input.skill) || str(input.command) || 'a skill'}`;
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return 'Updating its plan';
    case 'TaskStop':
      return 'Stopping a background command';
    case 'ToolSearch':
      return 'Looking up tools';
    default:
      break;
  }
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (m) {
    const [, server, tool] = m;
    const words = tool.replace(/_/g, ' ');
    if (server === 'dashed') {
      if (tool === 'session_report') return str(input.status) === 'done' ? 'Reporting the goal is done' : 'Asking you something';
      if (tool.startsWith('notion_')) return `Notion: ${words.slice(7)}`;
      if (tool.startsWith('git_')) return `Checking git ${words.slice(4)}`;
      if (tool === 'run_tests') return `Running npm ${str(input.script) === 'test' ? 'test' : `run ${str(input.script) || 'test'}`}`;
      if (tool === 'sessions_recent') return 'Checking recent Claude Code sessions';
      return `Dashed: ${words}`;
    }
    if (/playwright/i.test(server) && tool === 'browser_navigate') return `Opening ${hostOf(str(input.url))}`;
    if (/playwright/i.test(server)) return `Browser: ${words.replace(/^browser /, '')}`;
    return `${server}: ${words}`;
  }
  return `Using ${name}`;
}

/** Short detail for a tool step. */
function inputSummary(name: string, input: Json): string {
  if (name === 'Bash' || name === 'PowerShell') return str(input.command);
  if (name === 'Write' || name === 'Edit' || name === 'MultiEdit' || name === 'Read') return str(input.file_path);
  if (name === 'NotebookEdit') return str(input.notebook_path);
  try {
    return JSON.stringify(input);
  } catch {
    return '';
  }
}

/** Full detail for an approval card (redacted and truncated by the caller). */
function describeInput(name: string, input: Json): string {
  if (name === 'Write') return `File: ${str(input.file_path)}\n\n${str(input.content)}`;
  if (name === 'Edit') return `File: ${str(input.file_path)}\n\nReplace:\n${str(input.old_string)}\n\nWith:\n${str(input.new_string)}`;
  if (name === 'Bash' || name === 'PowerShell') {
    return `${str(input.command)}${str(input.description) ? `\n\nThe agent says: ${str(input.description)}` : ''}`;
  }
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- the fake SDK (tests and demos)

function fakeValue(schema: unknown): unknown {
  if (!isRecord(schema)) return null;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  switch (schema.type) {
    case 'object': {
      const out: Json = {};
      const props = isRecord(schema.properties) ? schema.properties : {};
      for (const [k, v] of Object.entries(props)) out[k] = fakeValue(v);
      return out;
    }
    case 'array':
      return [];
    case 'string':
      return 'Fake answer from the Dashed fake runner.';
    case 'number':
    case 'integer':
      return 0;
    case 'boolean':
      return false;
    default:
      return null;
  }
}

export async function fakePermission(options: Options, name: string, input: Json, id: string, sessionId: string, cwd: string): Promise<{ allowed: boolean; message: string }> {
  const signal = options.abortController?.signal ?? new AbortController().signal;
  let decision = '';
  let reason = '';
  for (const matcher of options.hooks?.PreToolUse ?? []) {
    for (const hook of matcher.hooks) {
      try {
        const out: unknown = await hook(
          { hook_event_name: 'PreToolUse', session_id: sessionId, transcript_path: '', cwd, tool_name: name, tool_input: input, tool_use_id: id },
          id,
          { signal },
        );
        const hso = isRecord(out) && isRecord(out.hookSpecificOutput) ? out.hookSpecificOutput : undefined;
        if (hso && typeof hso.permissionDecision === 'string') {
          decision = hso.permissionDecision;
          reason = str(hso.permissionDecisionReason);
        }
      } catch (err) {
        if (matcher.onFailure === 'block') return { allowed: false, message: `A hook failed: ${errText(err)}` };
      }
      if (decision === 'deny') return { allowed: false, message: reason || 'Refused by a hook.' };
    }
  }
  if (decision === 'allow') return { allowed: true, message: '' };
  if (!options.canUseTool) return { allowed: false, message: 'Nobody could approve this.' };
  const r = await options.canUseTool(name, input, { signal, toolUseID: id, requestId: `req_${id}`, ...(reason ? { decisionReason: reason } : {}) });
  if (r && r.behavior === 'allow') return { allowed: true, message: '' };
  return { allowed: false, message: r && r.behavior === 'deny' ? r.message : 'Not allowed.' };
}

/** The scripted run calls the real in-process remember_for_project tool, so the whole proposal path is exercised. */
async function fakeRemember(options: Options, input: Json): Promise<string> {
  type Registered = { handler?: (args: unknown, extra: unknown) => Promise<{ content?: { text?: string }[] }> };
  const cfg = options.mcpServers?.dashed as { instance?: { _registeredTools?: Record<string, Registered> } } | undefined;
  const tool = cfg?.instance?._registeredTools?.remember_for_project;
  if (!tool?.handler) return 'That tool is not available in this run.';
  const out = await tool.handler(input, {});
  return (out.content ?? []).map((c) => c.text ?? '').join('\n') || 'Done.';
}

function fakeRunTool(name: string, input: Json): string {
  switch (name) {
    case 'Read':
      return `Fake contents of ${path.basename(str(input.file_path))}.`;
    case 'Write': {
      const file = str(input.file_path);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, str(input.content), 'utf8');
      return `File written: ${file}`;
    }
    case 'Skill':
      return `Loaded skill ${str(input.skill)}.`;
    default:
      return 'Done.';
  }
}

/**
 * Scripted stand-in for query(): init, a rate-limit event, some text, a Skill, a Read, a Write
 * outside the output folder (the real policy decides; an ask goes to the real canUseTool), a
 * Write into the output folder, then a result. "[fake:error]" in the prompt ends with an error;
 * "[fake:api-key]" reports an ANTHROPIC_API_KEY login, which the runner must refuse;
 * "[fake:rate-limit]" reports a rejected rate limit that resets in about two seconds.
 */
export async function* fakeQuery(params: { prompt: string; options: Options }): AsyncGenerator<Json, void> {
  const { prompt, options } = params;
  const signal = options.abortController?.signal;
  const sessionId = randomUUID();
  const cwd = options.cwd ?? process.cwd();
  const t0 = Date.now();
  const base = { session_id: sessionId };
  const tick = () => new Promise<void>((r) => setTimeout(r, 5));
  let n = 0;

  yield {
    type: 'system',
    subtype: 'init',
    apiKeySource: prompt.includes('[fake:api-key]') ? 'ANTHROPIC_API_KEY' : 'none',
    claude_code_version: 'fake',
    cwd,
    tools: Array.isArray(options.tools) ? options.tools : [],
    mcp_servers: Object.keys(options.mcpServers ?? {}).map((name) => ({ name, status: 'connected' })),
    model: options.model ?? 'claude-fake',
    permissionMode: options.permissionMode ?? 'default',
    slash_commands: [],
    output_style: 'default',
    skills: Array.isArray(options.skills) ? options.skills : [],
    plugins: [],
    uuid: randomUUID(),
    ...base,
  };
  await tick();

  if (prompt.includes('[fake:hang]')) {
    // Waits until the run or call is aborted, as a slow model call would, then fails as the SDK does.
    await new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      signal?.addEventListener('abort', () => resolve(), { once: true });
    });
    throw new Error('Aborted');
  }

  if (prompt.includes('[fake:orphan]')) {
    // An approval is still waiting when the run's answer arrives, as with a parallel tool call.
    void fakePermission(options, 'Write', { file_path: path.join(cwd, 'dashed-fake-orphan.txt'), content: 'orphan\n' }, 'toolu_fake_orphan', sessionId, cwd).catch(() => undefined);
    await tick();
    await tick();
    yield { type: 'result', subtype: 'success', is_error: false, result: 'Finished with an approval still waiting.', total_cost_usd: 0.001, num_turns: 1, duration_ms: Date.now() - t0, uuid: randomUUID(), ...base };
    return;
  }

  if (options.outputFormat) {
    yield { type: 'result', subtype: 'success', is_error: false, result: '', structured_output: fakeValue(options.outputFormat.schema), total_cost_usd: 0.0001, num_turns: 1, duration_ms: Date.now() - t0, uuid: randomUUID(), ...base };
    return;
  }

  const rateLimit = prompt.includes('[fake:rate-limit]')
    ? { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 2, rateLimitType: 'five_hour', utilization: 1 }
    : { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.42, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 };
  yield { type: 'rate_limit_event', rate_limit_info: rateLimit, uuid: randomUUID(), ...base };
  // The first message reports its usage twice (streamed blocks of one message repeat it): it counts once.
  const usage = { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 5000, cache_creation_input_tokens: 800 };
  yield { type: 'assistant', message: { id: 'msg_fake_1', role: 'assistant', content: [{ type: 'text', text: 'I will look at the project first, then write my notes.' }], usage }, parent_tool_use_id: null, uuid: randomUUID(), ...base };
  yield { type: 'assistant', message: { id: 'msg_fake_1', role: 'assistant', content: [], usage }, parent_tool_use_id: null, uuid: randomUUID(), ...base };

  async function* use(name: string, input: Json): AsyncGenerator<Json, void> {
    if (signal?.aborted) return;
    const id = `toolu_fake_${++n}`;
    yield { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, uuid: randomUUID(), ...base };
    await tick();
    const verdict = await fakePermission(options, name, input, id, sessionId, cwd);
    if (signal?.aborted) return;
    let content = verdict.message;
    let isError = !verdict.allowed;
    if (verdict.allowed) {
      try {
        content = name === REMEMBER_TOOL ? await fakeRemember(options, input) : fakeRunTool(name, input);
      } catch (err) {
        content = errText(err);
        isError = true;
      }
    }
    yield { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, parent_tool_use_id: null, uuid: randomUUID(), ...base };
    await tick();
  }

  yield* use('Skill', { skill: 'karpathy-guidelines' });
  yield* use('Read', { file_path: path.join(cwd, 'README.md') });
  yield* use('Write', { file_path: path.join(cwd, 'dashed-fake-change.txt'), content: prompt.includes('[fake:big]') ? `Written by the Dashed fake runner.\n${'x'.repeat(7000)}\n` : 'Written by the Dashed fake runner.\n' });
  const out = options.additionalDirectories?.[0];
  if (out) yield* use('Write', { file_path: path.join(out, 'report.md'), content: '# Fake report\n\nThe fake runner wrote this.\n' });
  // A keep-working session (its system prompt names the report tool) reports the goal done, so a demo session goes idle.
  const sp = options.systemPrompt;
  const append = isRecord(sp) && sp.type === 'preset' ? str(sp.append) : '';
  if (append.includes(SESSION_REPORT_TOOL) && !prompt.includes('[fake:error]')) yield* use(SESSION_REPORT_TOOL, { status: 'done', message: 'The fake session finished its scripted steps.' });
  // [fake:remember project="Name" text="One sentence"] makes the scripted agent suggest a line for a project.
  const remember = /\[fake:remember project="([^"]+)" text="([^"]+)"\]/.exec(prompt);
  if (remember) yield* use(REMEMBER_TOOL, { project: remember[1], text: remember[2] });
  if (signal?.aborted) return;

  if (prompt.includes('[fake:error]')) {
    yield { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['The fake run was told to fail.'], total_cost_usd: 0.002, num_turns: 3, duration_ms: Date.now() - t0, uuid: randomUUID(), ...base };
    return;
  }
  yield {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result:
      'The fake run finished its scripted steps.\n\nVerification\nChecked: the scripted steps ran through the real policy.\nCould not verify: nothing real was run.\nChanged: dashed-fake-change.txt and report.md',
    total_cost_usd: 0.0123,
    usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 5000, cache_creation_input_tokens: 800 },
    modelUsage: {
      'claude-sonnet-fake': { inputTokens: 4000, outputTokens: 900, cacheReadInputTokens: 20000, cacheCreationInputTokens: 1500, webSearchRequests: 0, costUSD: 0.01, contextWindow: 200000, maxOutputTokens: 32000 },
      'claude-haiku-fake': { inputTokens: 500, outputTokens: 100, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0.0023, contextWindow: 200000, maxOutputTokens: 8000 },
    },
    num_turns: 4,
    duration_ms: Date.now() - t0,
    uuid: randomUUID(),
    ...base,
  };
}

// ---------------------------------------------------------------- runner state types

interface WorktreeMeta {
  runId: string;
  worktree: string;
  branch: string;
  base: string;
  repoTop: string;
  subdir: string;
  applied?: boolean;
  commit?: string;
  removed?: boolean;
  movedTo?: string;
}

interface Internal {
  resume?: string;
  forkSession?: boolean;
  reuseWorktree?: WorktreeMeta;
  startPoint?: string;
  /** Used only if resuming the earlier conversation fails: the earlier answer, as data. */
  fallbackContext?: string;
  /** A later turn of a keep-working session (it resumes run.sessionId, never forked). */
  segment?: SegmentPlan;
  /** A follow-up continues the earlier run's work: its attachments are copied into the new run's inputs too. */
  inheritAttachments?: { items: RunAttachment[]; dir: string };
}

interface Queued {
  input: StartRunInput;
  internal: Internal;
}

interface Active {
  runId: string;
  agent: AgentDef;
  abort: AbortController;
  runAllows: RunAllow[];
  pids: Set<number>;
  stderrTail: string;
  toolUses: Map<string, { name: string; label: string; input?: Json }>;
  stopped: boolean;
  interrupted: boolean;
  stopReason?: string;
  sawInit: boolean;
  /** The SDK Query of the turn running now (for the plan usage card's usage call; unset between turns). */
  query?: unknown;
  /** This turn has had a model answer, so its process holds the plan's figures from the response headers. */
  usageReady?: boolean;
  outcome?: 'done' | 'failed';
  error?: string;
  refused?: string;
  done: Promise<void>;
  // ---- keep-working sessions (reset at the start of every turn unless noted)
  /** Pause: end this turn, the session stays open (idle). Kept for the whole activation. */
  paused?: boolean;
  /** You sent a message after Pause: carry on with it instead of going idle. */
  resumeAfterPause?: boolean;
  /** A subscription usage limit ended this turn; the session parks until then (ms). */
  limitUntil?: number;
  report?: SessionReport;
  /** Tool calls in this turn other than session_report (loop guard). */
  toolCount: number;
  resultSubtype?: string;
  /** Cost, turns, time and tokens of the earlier turns, so each turn adds to them. */
  base: { cost: number; turns: number; duration: number; tokens: RunTokens };
  /** This turn's assistant messages by id, with their usage (live token count until the result reports the total). */
  msgTokens?: Map<string, RunTokens>;
  /** The "You: ..." or "Dashed: ..." steps of this turn, written once Claude Code has really started it (init). */
  pendingUserSteps?: { label: string; detail: string }[];
  /** This turn rests on the owner's own words: their typed request or message is the latest one from a person. */
  ownerAsked?: boolean;
}

type Outcome = { decision: Decision | 'expired' | 'aborted'; note?: string };

interface Waiter {
  runId: string;
  toolName: string;
  input: Json;
  resolve: (o: Outcome) => void;
}

// ---------------------------------------------------------------- the runner

/** The in-process dashed server alone: with your own MCP servers loaded by Claude Code, a catalogue pick would clash by name. */
export function onlyDashed(servers: Record<string, McpServerConfig>): Record<string, McpServerConfig> {
  return Object.hasOwn(servers, 'dashed') ? { dashed: servers.dashed } : {};
}

export const createRunner: CreateRunner = (deps: RunnerDeps): Runner => {
  const { store, bus, log, settings, registry, policy, catalogue, router, dashedTools, tasks, uploads } = deps;
  const SCRIPTED = scriptedRunner();
  const FAKE = SCRIPTED || !!deps.query;
  const queryFn: QueryFn = deps.query ?? (SCRIPTED ? fakeQuery : (p) => query(p));
  const readClaudeJson: () => unknown =
    deps.claudeJson ??
    (() => {
      try {
        return JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf8'));
      } catch {
        return undefined;
      }
    });
  const timing: KeepTiming = { ...DEFAULT_TIMING, ...(deps.timing ?? {}) };

  const runs = new Map<string, Run>();
  for (const r of store.read<Run[]>('runs', [])) if (r && typeof r.id === 'string') {
    delete r.turnStartedAt; // no turn survives a restart
    runs.set(r.id, r);
  }
  const needs = new Map<string, NeedItem>();
  for (const n of store.read<NeedItem[]>('needs', [])) if (n && typeof n.id === 'string') needs.set(n.id, n);
  let pidStore: Record<string, number[]> = { ...store.read<Record<string, number[]>>('pids', {}) };
  const wtMeta: Record<string, WorktreeMeta> = { ...store.read<Record<string, WorktreeMeta>>('worktree-meta', {}) };
  /** When each recorded process was spawned (ms since the epoch), keyed by PID. Without it, nothing is killed at recovery. */
  let pidStarts: Record<string, number> = { ...store.read<Record<string, number>>('pid-starts', {}) };
  /** Runs whose approval was just answered and are about to carry on: they count as using a slot. */
  const resuming = new Map<string, number>();
  /** Abort controllers of Chief of Staff style structured runs, so Stop reaches the model call. */
  const structuredAborts = new Map<string, AbortController>();

  const queue: string[] = [];
  const queued = new Map<string, Queued>();
  /** Runs a limit is holding back right now, by run id, with the reason last given. */
  const held = new Map<string, string>();
  /** One-off runs a limit was holding when Dashed last stopped (held-runs.json): they are queued again at start, so a restart never loses them. */
  const heldSaved = store.read<Record<string, { input: StartRunInput; internal: Internal }>>('held-runs', {});
  /**
   * What each run let go from a hold may still spend: its cap, and its cost when it started. A held run is only let go while the
   * allowance, less what the others let go are still entitled to, has room, so ten runs waiting for midnight never share more
   * than one allowance. A reservation is settled when its turn ends (its cost is then in the spending ledger).
   */
  const reserved = new Map<string, { cap: number; base: number }>();

  const active = new Map<string, Active>();
  const waiters = new Map<string, Waiter>();
  const deciding = new Set<string>();
  const finishedHandlers: ((run: Run) => void)[] = [];
  const needHandlers: ((need: NeedItem, decision: Decision) => void | Promise<void>)[] = [];
  const claude: IntegrationStatus['claude'] = { state: 'unknown' };
  // The plan's limit windows survive a restart (what Claude Code last said, with when it said it).
  {
    const saved = store.read<IntegrationStatus['claude']['limits'] | null>('claude-limits', null);
    if (saved && typeof saved === 'object') claude.limits = saved;
  }
  function saveLimits(): void {
    store.write('claude-limits', claude.limits ?? {}).catch(() => undefined);
  }
  // The usage card's own reading (server/claude-usage.ts): when it was checked and the per-model windows.
  {
    const saved = store.read<IntegrationStatus['claude']['usage'] | null>('claude-usage', null);
    if (saved && typeof saved === 'object') {
      const { refreshing: _r, nextManualAt: _n, ...kept } = saved;
      claude.usage = kept;
    }
  }
  /** Called after any run's turn ends: the usage card refreshes then. */
  const turnEndedHandlers: (() => void)[] = [];
  /** Called once per turn, at its first model answer, with the usage call on that live process. */
  const liveUsageHandlers: ((call: UsageCall) => void)[] = [];
  let pausedUntil = 0;
  let pauseTimer: NodeJS.Timeout | undefined;
  let lastWarningToast = 0;
  let shuttingDown = false;
  /** Keep-working sessions: inbox, the next turn, crash and loop-guard counters (persisted). */
  const keep = new Map<string, KeepState>();
  for (const [id, k] of Object.entries(store.read<Record<string, KeepState>>('keep-sessions', {}))) {
    if (k && typeof k === 'object') keep.set(id, { inbox: Array.isArray(k.inbox) ? k.inbox.filter((m) => typeof m === 'string') : [], errors: Number(k.errors) || 0, idleTurns: Number(k.idleTurns) || 0, ...(typeof k.costMark === 'number' ? { costMark: k.costMark } : {}), ...(typeof k.limitParks === 'number' ? { limitParks: k.limitParks } : {}), ...(typeof k.ownerSpoke === 'boolean' ? { ownerSpoke: k.ownerSpoke } : {}), ...(k.next ? { next: k.next } : {}), ...(k.first ? { first: k.first } : {}), ...(k.extraContext ? { extraContext: k.extraContext } : {}) });
  }
  /** Timers that resume parked sessions. */
  const parkTimers = new Map<string, NodeJS.Timeout>();
  /** recover() queues and parks several sessions, then starts work once. */
  let holdPump = false;
  /** Runs whose private copy is being applied or discarded right now: no turn of theirs starts meanwhile. */
  const applying = new Set<string>();

  // ---------------------------------------------------------------- persistence and events

  let runsTimer: NodeJS.Timeout | undefined;
  function sortedRuns(): Run[] {
    return [...runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  /** Remove what an old run left on disk: its step log, output folder and worktree details. */
  function removeRunFiles(id: string): void {
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return;
    const targets = [path.join(store.dir, 'runs', `${id}.jsonl`), path.join(OUTPUTS_DIR, id)];
    for (const target of targets) {
      void fs.promises.rm(target, { recursive: true, force: true }).catch((err) => log.warn(`Could not remove old run files for ${id}`, errText(err)));
    }
    if (wtMeta[id]) {
      delete wtMeta[id];
      saveMeta();
    }
  }
  /** A run past the keep limit can go unless it is still in use, has a diff waiting, or holds a private copy nobody has settled. */
  function prunable(run: Run): boolean {
    if (active.has(run.id) || queued.has(run.id) || structuredAborts.has(run.id)) return false;
    if (OPEN_RUN_STATUSES.includes(run.status)) return false; // an open session (idle or parked) is never dropped
    if (hasPendingNeed(run.id, 'diff')) return false;
    const meta = wtMeta[run.id];
    if (meta && !meta.removed && !meta.applied && !meta.movedTo) return false;
    return true;
  }
  function writeRuns(): Promise<void> {
    const list = sortedRuns();
    const dropped = new Set<string>();
    for (const old of list.slice(MAX_RUNS)) {
      if (!prunable(old)) continue;
      dropped.add(old.id);
      runs.delete(old.id);
      removeRunFiles(old.id);
    }
    return store.write('runs', list.filter((r) => !dropped.has(r.id))).catch((err) => log.error('Could not save runs', err));
  }
  function saveRuns(now = false): void {
    if (now) {
      if (runsTimer) clearTimeout(runsTimer);
      runsTimer = undefined;
      void writeRuns();
      return;
    }
    if (runsTimer) return;
    runsTimer = setTimeout(() => {
      runsTimer = undefined;
      void writeRuns();
    }, 300);
    runsTimer.unref?.();
  }
  const runEmitTimers = new Map<string, NodeJS.Timeout>();
  function emitRun(run: Run): void {
    const pending = runEmitTimers.get(run.id);
    if (pending) {
      clearTimeout(pending);
      runEmitTimers.delete(run.id);
    }
    bus.emit({ t: 'run', run: { ...run } });
  }
  /** Step bursts change stepCount many times a second: emit the run once per burst. */
  function emitRunSoon(run: Run): void {
    if (runEmitTimers.has(run.id)) return;
    const timer = setTimeout(() => {
      runEmitTimers.delete(run.id);
      emitRun(run);
    }, 150);
    timer.unref?.();
    runEmitTimers.set(run.id, timer);
  }
  function touch(run: Run, saveNow = false): void {
    emitRun(run);
    saveRuns(saveNow);
  }

  function writeNeeds(): Promise<void> {
    const all = [...needs.values()];
    const pending = all.filter((n) => n.status === 'pending');
    const decided = all
      .filter((n) => n.status !== 'pending')
      .sort((a, b) => (b.decidedAt ?? b.createdAt).localeCompare(a.decidedAt ?? a.createdAt))
      .slice(0, MAX_DECIDED_NEEDS);
    const keep = new Set([...pending, ...decided].map((n) => n.id));
    for (const id of [...needs.keys()]) if (!keep.has(id)) needs.delete(id);
    return store.write('needs', [...pending, ...decided]).catch((err) => log.error('Could not save needs', err));
  }
  function saveNeeds(): void {
    void writeNeeds();
  }
  function emitNeed(need: NeedItem): void {
    bus.emit({ t: 'need', need: { ...need } });
  }

  function savePids(): Promise<void> {
    return Promise.all([store.write('pids', pidStore), store.write('pid-starts', pidStarts)]).then(
      () => undefined,
      (err) => log.warn('Could not save process ids', err),
    );
  }
  function recordPid(runId: string, pid: number): void {
    pidStore[runId] = [...new Set([...(pidStore[runId] ?? []), pid])];
    pidStarts[String(pid)] = Date.now();
    void savePids();
  }
  function unrecordPid(runId: string, pid: number): void {
    const left = (pidStore[runId] ?? []).filter((p) => p !== pid);
    if (left.length) pidStore[runId] = left;
    else delete pidStore[runId];
    delete pidStarts[String(pid)];
    void savePids();
  }
  /** Forget every process recorded for a run (it has ended). */
  function forgetRunPids(runId: string): void {
    for (const pid of pidStore[runId] ?? []) delete pidStarts[String(pid)];
    delete pidStore[runId];
    void savePids();
  }
  function saveMeta(): void {
    void store.write('worktree-meta', wtMeta).catch((err) => log.warn('Could not save worktree details', err));
  }

  function keepOf(runId: string): KeepState {
    let k = keep.get(runId);
    if (!k) {
      k = { inbox: [], errors: 0, idleTurns: 0 };
      keep.set(runId, k);
    }
    return k;
  }
  /** Saved redacted: what survives a restart is what is sent after it. */
  function writeKeep(): Promise<void> {
    const out: Record<string, KeepState> = {};
    for (const [id, k] of keep) {
      const r = runs.get(id);
      if (!r || !r.keepWorking || !OPEN_RUN_STATUSES.includes(r.status)) continue;
      out[id] = {
        inbox: k.inbox.map((m) => redact(m)),
        errors: k.errors,
        idleTurns: k.idleTurns,
        ...(typeof k.costMark === 'number' ? { costMark: k.costMark } : {}),
        ...(typeof k.limitParks === 'number' ? { limitParks: k.limitParks } : {}),
        ...(typeof k.ownerSpoke === 'boolean' ? { ownerSpoke: k.ownerSpoke } : {}),
        ...(k.next ? { next: { ...k.next, ...(k.next.messages ? { messages: k.next.messages.map((m) => redact(m)) } : {}) } } : {}),
        ...(k.first ? { first: { input: redactInput(k.first.input), internal: redactInternal(k.first.internal) } } : {}),
        ...(k.extraContext ? { extraContext: redact(k.extraContext) } : {}),
      };
    }
    return store.write('keep-sessions', out).catch((err) => log.warn('Could not save keep-working sessions', err));
  }
  function saveKeep(): void {
    void writeKeep();
  }
  /** Held one-off runs (keep-working sessions keep their first turn in keep-sessions.json), saved redacted. */
  let heldWrites: Promise<void> = Promise.resolve();
  function writeHeld(): Promise<void> {
    // One save after another, each built from the held runs as they are when its turn comes, so the newest set is always the last one saved.
    heldWrites = heldWrites.then(async () => {
      const out: Record<string, { input: StartRunInput; internal: Internal }> = {};
      for (const id of held.keys()) {
        const r = runs.get(id);
        const q = queued.get(id);
        if (!r || !q || r.keepWorking || r.status !== 'queued') continue;
        out[id] = { input: redactInput(q.input), internal: redactInternal(q.internal) };
      }
      for (const k of Object.keys(heldSaved)) delete heldSaved[k];
      Object.assign(heldSaved, out);
      await store.write('held-runs', out).catch((err) => log.warn('Could not save held runs', err));
    });
    return heldWrites;
  }
  /** Every text field of a saved first turn, redacted (prompt, goal, title, extra context). */
  function redactInput(input: StartRunInput): StartRunInput {
    return {
      ...input,
      prompt: redact(input.prompt),
      ...(input.title ? { title: redact(input.title) } : {}),
      ...(input.goal ? { goal: redact(input.goal) } : {}),
      ...(input.extraContext ? { extraContext: redact(input.extraContext) } : {}),
    };
  }
  function redactInternal(internal: Internal): Internal {
    return { ...internal, ...(internal.fallbackContext ? { fallbackContext: redact(internal.fallbackContext) } : {}) };
  }
  function clearParkTimer(runId: string): void {
    const t = parkTimers.get(runId);
    if (t) clearTimeout(t);
    parkTimers.delete(runId);
  }
  /** A keep session has ended: forget its inbox, timers and counters. */
  function endKeep(run: Run): void {
    clearParkTimer(run.id);
    keep.delete(run.id);
    run.pendingMessages = 0;
    run.waitingForOwner = undefined;
    run.parkedUntil = undefined;
    run.parkReason = undefined;
    dismissReplyNeeds(run.id, 'The session ended.');
    saveKeep();
  }

  function addStep(run: Run, kind: StepKind, label: string, extra: { tool?: string; detail?: string; ok?: boolean } = {}): RunStep {
    const step: RunStep = { seq: run.stepCount + 1, at: nowIso(), kind, label: truncate(redact(label), 200) };
    if (extra.tool) step.tool = extra.tool;
    if (extra.detail) step.detail = truncate(redact(extra.detail), 4000);
    if (extra.ok !== undefined) step.ok = extra.ok;
    run.stepCount = step.seq;
    void store.appendLine(`runs/${run.id}.jsonl`, step).catch((err) => log.warn('Could not save a run step', err));
    bus.emit({ t: 'step', runId: run.id, step });
    emitRunSoon(run);
    saveRuns();
    return step;
  }

  function toast(level: 'info' | 'success' | 'warn' | 'error', text: string): void {
    bus.emit({ t: 'toast', level, text });
  }

  /** Tell every onFinished handler (once per run) that a run reached done, failed or stopped. */
  function notifyFinished(run: Run): void {
    for (const fn of finishedHandlers) {
      try {
        fn({ ...run });
      } catch (err) {
        log.warn('A run-finished handler failed', errText(err));
      }
    }
  }

  // ---------------------------------------------------------------- needs

  function createNeed(fields: Omit<NeedItem, 'id' | 'createdAt' | 'status'>): NeedItem {
    const need: NeedItem = { ...fields, id: newId('need'), createdAt: nowIso(), status: 'pending' };
    needs.set(need.id, need);
    emitNeed(need);
    saveNeeds();
    return need;
  }

  /** `announce` false: changed here only, emitted and saved later by the caller (a Start that must start first). */
  function markNeed(need: NeedItem, status: NeedStatus, note?: string, announce = true): void {
    need.status = status;
    need.decidedAt = nowIso();
    if (note) need.note = truncate(redact(note), 500);
    if (!announce) return;
    emitNeed(need);
    saveNeeds();
  }

  function hasPendingNeed(runId: string, kind: NeedItem['kind']): boolean {
    for (const n of needs.values()) if (n.runId === runId && n.kind === kind && n.status === 'pending') return true;
    return false;
  }

  /** Clear a session's open question (you answered it, or the session moved on or ended). */
  function dismissReplyNeeds(runId: string, note: string): void {
    for (const n of needs.values()) if (n.runId === runId && n.kind === 'reply' && n.status === 'pending') markNeed(n, 'dismissed', note);
  }

  // ---------------------------------------------------------------- context for the policy

  function rootsNow(): string[] {
    return (settings().roots ?? []).filter((r) => typeof r === 'string' && r.trim()).map((r) => canonical(r));
  }
  function readRootsNow(): string[] {
    try {
      return catalogue.skillRoots();
    } catch {
      return [];
    }
  }
  function grantsOf(agentId: string) {
    try {
      return registry.grants(agentId);
    } catch {
      return [];
    }
  }
  function ctxFor(run: Run, a: Active): ToolContext {
    const agent = registry.get(run.agentId) ?? a.agent;
    return { agent, run, roots: rootsNow(), readRoots: readRootsNow(), grants: grantsOf(agent.id), runAllows: a.runAllows, allowUnpickedMcp: useAllFor(run) };
  }

  // ---------------------------------------------------------------- approvals

  function waitFor(need: NeedItem, waiter: Omit<Waiter, 'resolve'>, signal: AbortSignal, ttlMs: number): Promise<Outcome> {
    return new Promise((resolve) => {
      let settled = false;
      const onAbort = () => settle({ decision: 'aborted' });
      const timer = setTimeout(() => settle({ decision: 'expired' }), Math.max(0, ttlMs));
      timer.unref?.();
      const settle = (o: Outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        waiters.delete(need.id);
        resuming.set(waiter.runId, (resuming.get(waiter.runId) ?? 0) + 1); // carries on in the next tick, so it still counts as using a slot
        if (need.status === 'pending') {
          markNeed(need, o.decision === 'expired' || o.decision === 'aborted' ? 'expired' : o.decision === 'deny' ? 'denied' : 'allowed', o.note);
        }
        resolve(o);
      };
      waiters.set(need.id, { ...waiter, resolve: settle });
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function askOwner(run: Run, a: Active, toolName: string, input: Json, v: AskVerdict, signal: AbortSignal): Promise<PermissionResult> {
    const agent = registry.get(run.agentId) ?? a.agent;
    const ttlHours = Number(settings().approvalTtlHours);
    const ttlMs = (Number.isFinite(ttlHours) && ttlHours > 0 ? ttlHours : 8) * 3_600_000;
    // Approving allows the exact full input, so say plainly when the card shows only part of it,
    // and offer no standing permission for something the owner could not read in full.
    const fullDetail = redact(describeInput(toolName, input));
    const detailCut = fullDetail.length > DETAIL_MAX;
    const actionCut = v.action.length >= ACTION_MAX && v.action.endsWith('…');
    const cutNotes: string[] = [];
    if (detailCut) cutNotes.push(`Only the first ${DETAIL_MAX} of ${fullDetail.length} characters are shown here. Approving allows the whole request, not just what you can see.`);
    if (actionCut) cutNotes.push('The one-line summary of this action is shortened. Approving allows the whole request.');
    const shownDetail = detailCut ? `${fullDetail.slice(0, DETAIL_MAX)}…` : fullDetail;
    const need = createNeed({
      kind: 'tool',
      title: v.title,
      action: v.action,
      detail: cutNotes.length ? `${shownDetail}\n\n${cutNotes.join('\n')}` : shownDetail,
      risk: v.risk,
      reason: v.reason,
      agentId: agent.id,
      runId: run.id,
      ...(run.taskId ? { taskId: run.taskId } : {}),
      inputHash: hashToolInput(toolName, input),
      canAllowForRun: v.canAllowForRun && cutNotes.length === 0,
      canGrant: v.canGrant && cutNotes.length === 0,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    });
    const before = run.currentStep;
    addStep(run, 'approval', `Waiting for you: ${v.title}`, { tool: toolName, detail: v.action });
    run.currentStep = `Waiting for you: ${v.title}`;
    if (run.status === 'working' || run.status === 'starting') run.status = 'waiting';
    touch(run, true);
    pump(); // a waiting run does not hold a slot

    const outcome = await waitFor(need, { runId: run.id, toolName, input }, signal, ttlMs);

    const left = (resuming.get(run.id) ?? 1) - 1;
    if (left > 0) resuming.set(run.id, left);
    else resuming.delete(run.id);
    // The run has ended or was stopped while this waited: leave its final state alone.
    if (outcome.decision === 'aborted' || !ACTIVE_STATUSES.includes(run.status)) return { behavior: 'deny', message: 'The run was stopped.' };

    run.currentStep = before;
    if (run.status === 'waiting' && !hasPendingNeed(run.id, 'tool')) run.status = 'working';
    touch(run, true);
    switch (outcome.decision) {
      case 'allow':
      case 'allow_run':
      case 'grant':
      case 'start':
      case 'apply': {
        const how = outcome.decision === 'allow_run' ? 'for the rest of this run' : outcome.decision === 'grant' ? 'here from now on' : 'once';
        addStep(run, 'approval', `You allowed this ${how}`, { tool: toolName, ok: true });
        return { behavior: 'allow', updatedInput: input };
      }
      case 'expired':
        addStep(run, 'approval', 'Nobody answered in time, so this was not done', { tool: toolName, ok: false });
        return { behavior: 'deny', message: 'The person you work for did not answer in time, so this was not done. Carry on without it, or explain in your answer what is still needed.' };
      default:
        addStep(run, 'approval', 'You declined this', { tool: toolName, ok: false, ...(outcome.note ? { detail: outcome.note } : {}) });
        return { behavior: 'deny', message: `The person you work for declined this${outcome.note ? `: ${redact(outcome.note)}` : '.'}` };
    }
  }

  function hookFor(run: Run, a: Active): HookCallback {
    return async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      const v = policy.check(input.tool_name, isRecord(input.tool_input) ? input.tool_input : {}, ctxFor(run, a));
      const permissionDecision = v.decision;
      const permissionDecisionReason = `Dashed policy: ${v.decision === 'allow' ? v.why : v.reason}`;
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } };
    };
  }

  function canUseToolFor(run: Run, a: Active): CanUseTool {
    return async (toolName, toolInput, opts) => {
      try {
        const input = isRecord(toolInput) ? toolInput : {};
        const v = policy.check(toolName, input, ctxFor(run, a));
        if (v.decision === 'allow') return { behavior: 'allow', updatedInput: toolInput };
        if (v.decision === 'deny') return { behavior: 'deny', message: `Dashed policy: ${v.reason}` };
        if (a.stopped || opts.signal.aborted) return { behavior: 'deny', message: 'The run was stopped.' };
        return await askOwner(run, a, toolName, input, v, opts.signal);
      } catch (err) {
        log.error(`Approval check failed in run ${run.id}`, errText(err));
        return { behavior: 'deny', message: 'Dashed could not check this action, so it was not done.' };
      }
    };
  }

  // ---------------------------------------------------------------- rate limits

  /** Hold queued runs until `untilMs`, then start them again. */
  function pauseQueue(untilMs: number): void {
    if (untilMs > pausedUntil) pausedUntil = untilMs;
    if (pauseTimer) clearTimeout(pauseTimer);
    pauseTimer = setTimeout(() => {
      pauseTimer = undefined;
      pump();
    }, Math.max(1000, pausedUntil - Date.now() + 1000));
    pauseTimer.unref?.();
  }

  function onRateLimit(m: Json, run?: Run, a?: Active): void {
    const info = isRecord(m.rate_limit_info) ? m.rate_limit_info : {};
    const status = str(info.status) || 'allowed';
    const resetsAt = toIso(info.resetsAt);
    claude.rateLimit = { status, ...(resetsAt ? { resetsAt } : {}) };
    const type = str(info.rateLimitType) as ClaudeLimitWindow;
    if ((LIMIT_WINDOWS as readonly string[]).includes(type) && (status === 'allowed' || status === 'allowed_warning' || status === 'rejected')) {
      const pct = limitPercent(info.utilization);
      // The newest per window wins against the usage card's own readings (server/claude-usage.ts).
      claude.limits = mergeLimitEvent(claude.limits, type, { status, ...(pct !== undefined ? { utilization: pct } : {}), ...(resetsAt ? { resetsAt } : {}), at: nowIso() });
      saveLimits();
    }
    if (status === 'rejected') {
      const until = resetsAt ? Date.parse(resetsAt) : Date.now() + 5 * 60_000;
      // A keep-working session ends this turn cleanly and parks until the reset, unless extra usage carries the request.
      const overage = info.isUsingOverage === true || info.overageStatus === 'allowed' || info.overageStatus === 'allowed_warning';
      if (run?.keepWorking && a && !overage && !a.stopped && !a.paused && !a.limitUntil) {
        a.limitUntil = resetsAt ? until : Date.now() + timing.unknownLimitMs;
        a.abort.abort();
      }
      const already = pausedUntil >= until;
      pauseQueue(until);
      const when = localTime(until);
      if (run) {
        run.rateLimitedUntil = new Date(until).toISOString();
        addStep(run, 'note', `Claude usage limit reached. Queued work starts again at ${when}.`);
        touch(run);
      }
      if (!already) toast('warn', `Claude usage limit reached. Dashed will start queued work again at ${when}.`);
    } else if (status === 'allowed_warning' && Date.now() - lastWarningToast > 60 * 60_000) {
      lastWarningToast = Date.now();
      toast('info', 'You are close to your Claude usage limit, so Autopilot will not start new work for now.');
    }
  }

  // ---------------------------------------------------------------- SDK messages

  function onInit(run: Run, a: Active, m: Json): void {
    const source = str(m.apiKeySource);
    if (source) claude.apiKeySource = source;
    const version = str(m.claude_code_version);
    if (version) claude.version = version;
    if (refusesApiKey(source, settings().billing)) {
      a.refused = REFUSE_API_KEY;
      claude.state = 'error';
      claude.detail = REFUSE_API_KEY;
      addStep(run, 'error', 'Stopped: Claude Code was about to bill an API key', { detail: REFUSE_API_KEY, ok: false });
      return;
    }
    claude.state = 'ok';
    claude.detail = undefined;
    const first = !a.sawInit;
    a.sawInit = true;
    run.sessionId = str(m.session_id) || run.sessionId;
    run.model = str(m.model) || run.model;
    if (run.status === 'starting') run.status = 'working';
    if (first && !run.segments) {
      const skills = Array.isArray(m.skills) ? m.skills.length : 0;
      addStep(run, 'note', `Started on ${run.model ?? 'the default model'}`, { detail: `Claude Code ${version || 'unknown version'}. Skills available: ${skills}.` });
    }
    if (first && run.keepWorking) {
      // Claude Code has the turn now: its saved copy (first turn setup, your messages) is no longer needed.
      const k = keep.get(run.id);
      if (k && (k.first || k.next)) {
        k.first = undefined;
        k.next = undefined;
        saveKeep();
      }
      for (const s of a.pendingUserSteps ?? []) addStep(run, 'user', s.label, { detail: s.detail });
      a.pendingUserSteps = undefined;
    }
    touch(run, true);
  }

  function onAssistant(run: Run, a: Active, m: Json): void {
    if (typeof m.error === 'string' && m.error) {
      const e = m.error;
      if (e === 'authentication_failed' || e === 'oauth_org_not_allowed' || e === 'billing_error') {
        claude.state = 'error';
        claude.detail = 'Claude Code could not sign in. Open Claude Code on this computer, sign in, then try again.';
      }
      addStep(run, 'error', `Claude reported a problem: ${e.replace(/_/g, ' ')}`, { ok: false });
      if (e === 'rate_limit' && run.keepWorking && !a.stopped && !a.paused && !a.limitUntil) {
        // A subscription limit: park until the reset Dashed last heard about, or a while when it does not know.
        const known = claude.rateLimit?.status === 'rejected' && claude.rateLimit.resetsAt ? Date.parse(claude.rateLimit.resetsAt) : 0;
        a.limitUntil = known > Date.now() ? known : Date.now() + timing.unknownLimitMs;
      }
    }
    const message = isRecord(m.message) ? m.message : {};
    // Live tokens: each assistant message reports its own usage (streamed blocks of one message repeat it, so by id).
    const used = m.parent_tool_use_id ? undefined : tokensFromUsage(message.usage);
    if (used) {
      if (!a.msgTokens) a.msgTokens = new Map();
      a.msgTokens.set(str(message.id) || str(m.uuid) || String(a.msgTokens.size), used);
      let turn = NO_TOKENS;
      for (const t of a.msgTokens.values()) turn = addTokens(turn, t);
      run.tokens = addTokens(a.base.tokens ?? NO_TOKENS, turn);
      touch(run);
    }
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content) {
      if (!isRecord(block)) continue;
      if (block.type === 'text') {
        const text = str(block.text).trim();
        if (text) addStep(run, 'say', firstLine(text, 160), { detail: text });
      } else if (block.type === 'tool_use') {
        const name = str(block.name);
        const input = isRecord(block.input) ? block.input : {};
        const label = describeTool(name, input, run);
        a.toolUses.set(str(block.id), { name, label, ...(name === SESSION_REPORT_TOOL ? { input } : {}) });
        if (name !== SESSION_REPORT_TOOL) a.toolCount++;
        let kind: StepKind = 'tool';
        if (name === 'Skill') {
          kind = 'skill';
          const skill = str(input.skill) || str(input.command);
          if (skill && !run.skillsUsed.includes(skill)) run.skillsUsed.push(skill);
        }
        run.currentStep = label;
        addStep(run, kind, label, { tool: name, detail: inputSummary(name, input) });
        touch(run);
      }
    }
  }

  function onUser(run: Run, a: Active, m: Json): void {
    const message = isRecord(m.message) ? m.message : {};
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content) {
      if (!isRecord(block) || block.type !== 'tool_result') continue;
      const id = str(block.tool_use_id);
      const tu = a.toolUses.get(id);
      a.toolUses.delete(id);
      const text = resultText(block.content);
      const isError = block.is_error === true;
      const blocked = isError && /Dashed policy:|declined this|did not answer in time|The run was stopped/i.test(text);
      const head = isError ? (blocked ? 'Not allowed' : 'Failed') : 'Done';
      addStep(run, 'result', `${head}: ${lowerFirst(tu?.label ?? 'a tool')}`, { ...(tu ? { tool: tu.name } : {}), ok: !isError, detail: truncate(text, 1500) });
      if (tu && !isError && (tu.name === 'Write' || tu.name === 'Edit' || tu.name === 'MultiEdit')) refreshFiles(run);
      if (tu && !isError && tu.name === SESSION_REPORT_TOOL && run.keepWorking) recordReport(a, tu.input);
    }
  }

  function recordReport(a: Active, input: unknown): void {
    if (!isRecord(input)) return;
    const status = str(input.status);
    const message = str(input.message).trim();
    if ((status === 'done' || status === 'needs_owner') && message) a.report = { status, message: truncate(message, MESSAGE_MAX) };
  }

  function onResult(run: Run, a: Active, m: Json): void {
    const subtype = str(m.subtype);
    const isError = m.is_error === true;
    a.resultSubtype = subtype;
    // Within one query the totals are running totals (never summed); each keep-working turn adds to the earlier turns.
    const cost = num(m.total_cost_usd);
    if (cost !== undefined) run.costUsd = a.base.cost + cost;
    const turns = num(m.num_turns);
    if (turns !== undefined) run.turns = a.base.turns + turns;
    const duration = num(m.duration_ms);
    if (duration !== undefined) run.durationMs = a.base.duration + duration;
    // The result's modelUsage is the exact total of this turn (every model); it replaces the live count.
    const tokens = tokensFromResult(m);
    if (tokens) run.tokens = addTokens(a.base.tokens ?? NO_TOKENS, tokens);
    const text = str(m.result).trim();
    if (run.keepWorking && isError && !a.limitUntil && !a.stopped && !a.paused) {
      const errs = Array.isArray(m.errors) ? m.errors.filter((e): e is string => typeof e === 'string').join(' ') : '';
      if (USAGE_LIMIT_RE.test(`${text} ${errs}`)) {
        const known = claude.rateLimit?.status === 'rejected' && claude.rateLimit.resetsAt ? Date.parse(claude.rateLimit.resetsAt) : 0;
        a.limitUntil = known > Date.now() ? known : Date.now() + timing.unknownLimitMs;
      }
    }
    if (subtype === 'success' && !isError) {
      a.outcome = 'done';
      a.error = undefined;
      run.summary = text ? truncate(redact(text), 20_000) : run.summary;
    } else {
      a.outcome = 'failed';
      const errors = Array.isArray(m.errors) ? m.errors.filter((e): e is string => typeof e === 'string' && !!e.trim()) : [];
      a.error = errors.length ? errors.join('; ') : text || RESULT_ERRORS[subtype] || 'The run ended with an error.';
      if (text) run.summary = truncate(redact(text), 20_000);
    }
    touch(run);
  }

  function handleMessage(run: Run, a: Active, m: unknown): void {
    if (!isRecord(m)) return;
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') onInit(run, a, m);
        else if (m.subtype === 'api_retry') addStep(run, 'note', 'Claude is busy, so Claude Code is trying again');
        return;
      case 'assistant':
        onAssistant(run, a, m);
        return;
      case 'user':
        onUser(run, a, m);
        return;
      case 'rate_limit_event':
        onRateLimit(m, run, a);
        return;
      case 'result':
        onResult(run, a, m);
        return;
      default:
        return; // unknown message types are ignored
    }
  }

  // ---------------------------------------------------------------- processes

  function spawnFor(runId: string, a: Active): (o: SpawnOptions) => SpawnedProcess {
    return (o) => {
      if (/\.(cmd|bat)$/i.test(o.command)) throw new Error('Dashed does not start Claude Code through a .cmd or .bat file.');
      let child;
      try {
        // On Mac and Linux each Claude process leads its own process group, so killTree can stop it and everything it started.
        child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, signal: o.signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: ownProcessGroup() });
      } catch (err) {
        log.error(`Could not start Claude Code for run ${runId}`, errText(err));
        throw err;
      }
      child.on('error', (err: Error) => {
        if (err.name !== 'AbortError') log.warn(`Claude Code process error in run ${runId}`, errText(err));
      });
      child.stderr.on('data', (d: Buffer) => {
        a.stderrTail = (a.stderrTail + d.toString('utf8')).slice(-4000);
      });
      child.stderr.on('error', () => undefined);
      const pid = child.pid;
      if (pid) {
        a.pids.add(pid);
        recordPid(runId, pid);
        child.once('exit', () => {
          a.pids.delete(pid);
          unrecordPid(runId, pid);
        });
      }
      return child;
    };
  }

  /**
   * True only for a Claude process (claude.exe, or claude on Mac and Linux) whose start time matches the spawn Dashed
   * recorded, so a reused PID is never killed. Anything that cannot be read or parsed counts as not ours.
   */
  async function isOurLeftoverProcess(pid: number): Promise<boolean> {
    const spawnedAt = pidStarts[String(pid)];
    if (typeof spawnedAt !== 'number') return false; // no recorded start time: do not guess
    if (!isClaudeImageName(await processImageName(pid))) return false;
    const started = await processStartMs(pid);
    return started !== undefined && Math.abs(started - spawnedAt) <= PID_START_TOLERANCE_MS;
  }

  // ---------------------------------------------------------------- output files

  function refreshFiles(run: Run): void {
    try {
      run.files = fs
        .readdirSync(run.outputDir, { withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => d.name)
        .sort();
    } catch {
      /* no output folder yet */
    }
  }

  // ---------------------------------------------------------------- attached files

  /**
   * Copy files into <outputDir>/inputs, de-duplicating names, and record them on the run. `inherited` are an earlier
   * run's attachments (a follow-up continues that work): each is copied from that run's own inputs folder, so it still
   * works after the upload was deleted, and falls back to the upload store. `ids` are uploads; an id already inherited
   * is not copied twice. A file that is gone, or whose name is not a plain file name, is skipped with a step, never a
   * failed run. Returns the block to append to the prompt ('' when nothing was copied). Inputs are not top-level output
   * files, so refreshFiles never lists them.
   */
  async function attachFiles(run: Run, ids: string[], inherited?: { items: RunAttachment[]; dir: string }, phase: 'start' | 'message' = 'start'): Promise<string> {
    if (!uploads) return '';
    const dir = path.join(run.outputDir, INPUTS_DIR);
    const suffixOf = (name: string, readable: string) => (readable.startsWith(name) ? readable.slice(name.length) : '.txt');
    const plain = (n: string) => !!n && path.basename(n) === n && n !== '.' && n !== '..' && insideAny(path.resolve(dir, n), [dir]);
    interface Source { id: string; name: string; size: number; kind: RunAttachment['kind']; file: string; readableFile?: string; suffix: string }
    const sources: (Source | { id: string; missing: string })[] = [];
    const seen = new Set<string>();
    const retry: string[] = [];
    for (const a of inherited?.items ?? []) {
      if (seen.has(a.id) || retry.includes(a.id)) continue;
      const file = path.join(inherited!.dir, a.path);
      const rfile = a.readablePath ? path.join(inherited!.dir, a.readablePath) : undefined;
      const rfileOk = !!rfile && insideAny(rfile, [inherited!.dir]) && exists(rfile);
      if (plain(a.name) && insideAny(file, [inherited!.dir]) && exists(file)) {
        seen.add(a.id);
        sources.push({ id: a.id, name: a.name, size: a.size, kind: a.kind, file, ...(rfileOk ? { readableFile: rfile } : {}), suffix: a.readablePath ? suffixOf(a.name, path.basename(a.readablePath)) : '.txt' });
      } else retry.push(a.id); // the earlier copy is gone: try the upload store
    }
    for (const id of [...retry, ...ids]) {
      if (seen.has(id)) continue;
      seen.add(id);
      let up: ReturnType<typeof uploads.get>;
      let file: string | undefined;
      try {
        up = uploads.get(id);
        file = up ? uploads.filePath(id) : undefined;
      } catch {
        up = undefined;
      }
      if (!up || !file || !exists(file)) {
        sources.push({ id, missing: up?.name ?? inherited?.items.find((a) => a.id === id)?.name ?? 'A file' });
        continue;
      }
      const rp = up.readable ? uploads.readablePath(id) : undefined;
      sources.push({ id, name: up.name, size: up.size, kind: up.kind, file, ...(up.readable && rp && exists(rp) ? { readableFile: rp } : {}), suffix: up.readable ? suffixOf(up.name, up.readable) : '.txt' });
    }
    const added: RunAttachment[] = [];
    const taken = (n: string) => exists(path.join(dir, n)) || (run.attachments ?? []).some((x) => x.path === `${INPUTS_DIR}/${n}`);
    for (const src of sources) {
      if ('missing' in src) {
        addStep(run, 'note', `${src.missing} ${phase === 'message' ? 'was removed before it could be attached.' : 'was removed before the run started.'}`);
        continue;
      }
      if (!plain(src.name)) {
        addStep(run, 'note', `${truncate(src.name, 60)} could not be attached because of its name.`);
        continue;
      }
      try {
        ensureDir(dir);
        const name = uniqueName(src.name, taken);
        await fs.promises.copyFile(src.file, path.join(dir, name));
        const att: RunAttachment = { id: src.id, name, size: src.size, kind: src.kind, path: `${INPUTS_DIR}/${name}` };
        if (src.readableFile) {
          const copyName = uniqueName(`${name}${src.suffix}`, taken);
          if (plain(copyName)) {
            await fs.promises.copyFile(src.readableFile, path.join(dir, copyName));
            att.readablePath = `${INPUTS_DIR}/${copyName}`;
          }
        }
        run.attachments = [...(run.attachments ?? []), att];
        added.push(att);
      } catch (err) {
        log.warn(`Could not copy an attached file into run ${run.id}`, errText(err));
        addStep(run, 'note', `${src.name} could not be copied into the run.`, { detail: errText(err), ok: false });
      }
    }
    if (added.length) touch(run, true);
    return attachmentBlock(dir, added);
  }

  // ---------------------------------------------------------------- the queue

  function slotsUsed(): number {
    let n = 0;
    for (const a of active.values()) {
      const status = runs.get(a.runId)?.status;
      if ((status && SLOT_RUN_STATUSES.includes(status)) || resuming.has(a.runId)) n++;
    }
    return n;
  }

  function concurrencyLimit(): number {
    return Math.min(12, Math.max(1, Math.round(Number(settings().concurrency) || 4)));
  }
  function perAgentLimit(): number {
    return Math.min(8, Math.max(1, Math.round(Number(settings().perAgentSessions) || 3)));
  }

  /** Open keep-working sessions of one agent: starting, working, waiting, idle, parked, and later turns waiting in the queue. */
  function openSessionsOf(agentId: string, exceptId: string): number {
    let n = 0;
    for (const r of runs.values()) {
      if (r.agentId !== agentId || r.id === exceptId || !r.keepWorking) continue;
      if (SESSION_HOLD_STATUSES.includes(r.status) || (r.status === 'queued' && !!queued.get(r.id)?.internal.segment)) n++;
    }
    return n;
  }

  /** What the runs let go from a hold are still entitled to spend, other than `exceptId`. Settled and finished runs drop out. */
  function reservedExcept(exceptId: string): number {
    let sum = 0;
    for (const [id, r] of reserved) {
      const run = runs.get(id);
      if (!run || !ACTIVE_STATUSES.includes(run.status)) {
        reserved.delete(id);
        continue;
      }
      if (id === exceptId) continue;
      sum += Math.max(0, r.cap - ((run.costUsd ?? 0) - r.base));
    }
    return sum;
  }

  /** The most a run may spend when the allowance does not apply to it ("Start anyway", or an allowance of nothing): the smaller of its own budgets, else the smallest money limit that was set aside. Never unlimited while a money limit exists. */
  function ceilingFor(agent: AgentDef, input: StartRunInput): number | undefined {
    const own = [agent.maxBudgetUsd, input.maxBudgetUsd].filter((n): n is number => typeof n === 'number' && n > 0);
    if (own.length) return Math.min(...own);
    const l = settings().limits;
    const set = [l?.dailyUsd, l?.monthlyUsd, agent.dailyLimitUsd].filter((n): n is number => typeof n === 'number' && n > 0);
    return set.length ? Math.min(...set) : undefined;
  }

  /** The limit check for a queued run's first turn. Work the person started, a later turn of a session, and "Start anyway" are never held. */
  function gateFor(q: Queued): ReturnType<NonNullable<RunnerDeps['startGate']>> | undefined {
    if (!deps.startGate || q.input.overrideLimit || q.input.limitChecked) return undefined;
    // A later turn of a session is the person's own (a message, a resume after a limit or a restart), so only a turn Dashed
    // starts by itself ("auto" continue) is held. Every first turn of Dashed's own work is.
    const seg = q.internal.segment;
    if (seg ? seg.kind !== 'auto' : !AUTOMATED_ORIGINS.includes(q.input.origin)) return undefined;
    try {
      return deps.startGate(seg ? { ...q.input, origin: 'autopilot' } : q.input);
    } catch (err) {
      log.warn('The limit check failed, so the run was not held', errText(err));
      return undefined;
    }
  }

  /**
   * Start queued runs while slots are free. The queue is scanned in order, and a run whose agent
   * already has its share of open sessions is skipped (it stays queued), so one busy agent never
   * holds up the others. A later turn of an open session only needs a free slot.
   */
  function pump(): void {
    if (shuttingDown || holdPump) return;
    if (Date.now() < pausedUntil) {
      if (!pauseTimer) pauseQueue(pausedUntil);
      return;
    }
    const limit = concurrencyLimit();
    const perAgent = perAgentLimit();
    let i = 0;
    // Held runs are let go one per pass: each would otherwise be given the whole remaining allowance as its cap, and together overshoot it.
    let releasedHeld = false;
    while (i < queue.length && slotsUsed() < limit) {
      const id = queue[i];
      const run = runs.get(id);
      const q = queued.get(id);
      if (!run || !q || run.status !== 'queued') {
        queue.splice(i, 1);
        if (!run || run.status !== 'queued') { queued.delete(id); held.delete(id); }
        continue;
      }
      if (active.has(id) || applying.has(id)) {
        i++; // never two turns of one session at once, and never while its changes are being applied
        continue;
      }
      const agent = registry.get(run.agentId);
      if (!agent) {
        queue.splice(i, 1);
        queued.delete(id);
        run.status = 'failed';
        run.error = 'This agent no longer exists.';
        run.endedAt = nowIso();
        run.currentStep = undefined;
        if (run.keepWorking) endKeep(run);
        touch(run, true);
        notifyFinished(run);
        continue;
      }
      let gate = gateFor(q);
      // The limit check says yes, but the allowance (rounded to the cent) is nothing, or the runs already let go have it all: held, never started uncapped.
      let room: number | undefined;
      if (gate?.ok && !q.input.overrideLimit) {
        const left = deps.allowanceUsd?.(agent.id);
        if (left !== undefined) {
          room = left - reservedExcept(id);
          if (left <= 1e-6) gate = { ok: false, kind: 'daily', reason: 'there is no allowance left to spend', wait: 'wait until the limit allows', ask: 'There is no allowance left to spend.' };
        }
      }
      if (gate && !gate.ok) {
        // A limit holds this run: it stays queued, says why, and starts by itself when the answer changes.
        const why = `Held: ${gate.reason}`;
        if (run.currentStep !== why) {
          run.currentStep = why;
          touch(run);
        }
        if (!held.has(id)) {
          held.set(id, gate.reason);
          void writeHeld();
          try {
            deps.onHold?.({ ...run }, gate);
          } catch (err) {
            log.warn('Could not record a held run', errText(err));
          }
        } else held.set(id, gate.reason);
        i++;
        continue;
      }
      if (held.has(id) && (releasedHeld || (room !== undefined && room <= 1e-6))) {
        i++; // let go one at a time, and only while the allowance has room beyond what the runs already let go may still spend
        continue;
      }
      if (held.delete(id)) {
        releasedHeld = true;
        if (room !== undefined) reserved.set(id, { cap: Math.min(room, ...[agent.maxBudgetUsd, q.input.maxBudgetUsd].filter((n): n is number => typeof n === 'number' && n > 0)), base: run.costUsd ?? 0 });
        void writeHeld();
        if (run.currentStep?.startsWith('Held: ')) run.currentStep = undefined;
        try {
          deps.onRelease?.({ ...run });
        } catch (err) {
          log.warn('Could not record a released run', errText(err));
        }
      }
      if (!q.internal.segment && q.input.keepWorking) {
        // The cap is on open keep-working sessions; one-off runs (chains, Autopilot, follow-ups) are never held by it.
        const open = openSessionsOf(agent.id, id);
        if (open >= perAgent) {
          const why = `Waiting: ${agent.name} is already working on ${open} session${open === 1 ? '' : 's'}`;
          if (run.currentStep !== why) {
            run.currentStep = why;
            touch(run);
          }
          i++;
          continue;
        }
      }
      queue.splice(i, 1);
      queued.delete(id);
      launch(run, q, agent);
    }
  }

  /** True when a queued run other than `exceptId` would start if a slot were free. */
  function queueHasStartable(exceptId: string): boolean {
    if (Date.now() < pausedUntil) return false;
    const perAgent = perAgentLimit();
    for (const id of queue) {
      if (id === exceptId) continue;
      const run = runs.get(id);
      const q = queued.get(id);
      if (!run || !q || run.status !== 'queued' || active.has(id) || applying.has(id)) continue;
      if (!registry.get(run.agentId)) continue;
      if (gateFor(q)?.ok === false) continue;
      if (!q.internal.segment && q.input.keepWorking && openSessionsOf(run.agentId, id) >= perAgent) continue;
      return true;
    }
    return false;
  }

  /** Give a queued run (or the next turn of a session) its process slot and start it. */
  function launch(run: Run, q: Queued, agent: AgentDef): void {
    const id = run.id;
    if (applying.has(id)) return; // pump never gets here while its changes are applied: belt and braces
    let resolveDone: () => void = () => {};
    const done = new Promise<void>((r) => (resolveDone = r));
    const a: Active = {
      runId: id,
      agent,
      abort: new AbortController(),
      runAllows: [],
      pids: new Set(),
      stderrTail: '',
      toolUses: new Map(),
      stopped: false,
      interrupted: false,
      sawInit: false,
      done,
      toolCount: 0,
      base: { cost: 0, turns: 0, duration: 0, tokens: NO_TOKENS },
    };
    active.set(id, a);
    run.status = 'starting';
    run.startedAt = run.startedAt ?? nowIso();
    run.currentStep = undefined;
    if (run.keepWorking) {
      // k.first and k.next stay saved until Claude Code really starts the turn (onInit), so a restart,
      // crash or pause before then loses neither the first turn's setup nor your messages.
      if (q.internal.segment) {
        // A later turn works in the same private copy again, so an earlier diff is out of date (as with a follow-up).
        for (const n of needs.values()) {
          if (n.runId === id && n.kind === 'diff' && n.status === 'pending') markNeed(n, 'dismissed', 'The session carried on, so its next diff will show all the changes together.');
        }
      }
    }
    touch(run, true);
    void execute(run, q, a)
      .catch(async (err) => {
        log.error(`Run ${id} failed unexpectedly`, errText(err));
        a.error = errText(err);
        if (run.keepWorking && !a.stopped && !a.interrupted && !a.refused && active.get(id) === a) {
          try {
            crashed(run, a, a.error);
          } catch {
            await finalize(run, a).catch(() => undefined);
          }
        } else await finalize(run, a).catch(() => undefined);
      })
      .finally(() => resolveDone());
  }

  // ---------------------------------------------------------------- one run

  /** What this run may load, from the person's own Claude Code trust of the folder the run started on. */
  function trustOf(run: Run, cwd: string): TrustDecision {
    return decideTrust({ folder: run.folder, cwd, claudeJson: readClaudeJson(), useAll: useAllFor(run), claudeDir: deps.claudeDir ?? CLAUDE_DIR });
  }

  /**
   * "Use all my MCP servers" applies only to work you started from your own words. A run started from a request, a tracker
   * task, a chain step or a Chief of Staff proposal gets only the servers set on its agent.
   */
  function useAllFor(run: Run): boolean {
    return settings().useAllMcpServers !== false && run.untrustedInput !== true;
  }

  function buildOptions(run: Run, a: Active, cwd: string, append: string, mcpServers: Record<string, McpServerConfig>, trust: TrustDecision, resume?: string, fork?: boolean, budgetUsd?: number): Options {
    const agent = a.agent;
    const s = settings();
    const useAll = useAllFor(run);
    const o: Options = {
      abortController: a.abort,
      cwd,
      additionalDirectories: [run.outputDir],
      tools: policy.builtinTools(agent),
      disallowedTools: policy.disallowedTools(agent),
      // Your own Claude Code setup: user, project and local settings (CLAUDE.md, skills, plugins, MCP servers, permission rules).
      // disableAllHooks stays true so your own hooks never fire inside a Dashed agent; Dashed's PreToolUse policy hook and
      // canUseTool below still decide every tool call, and permissionMode stays 'default' whatever a settings file asks for.
      // Only for a folder you have trusted in Claude Code; otherwise user settings alone (a project apiKeyHelper or .mcp.json
      // server would run with no prompt). Project .mcp.json servers you have not approved are switched off by name.
      settingSources: trust.sources,
      settings: { disableAllHooks: true, ...(trust.disabledMcpjsonServers.length ? { disabledMcpjsonServers: trust.disabledMcpjsonServers } : {}) },
      permissionMode: 'default',
      // All my MCP servers: Claude Code loads yours itself, so only the in-process dashed server is passed (no name clashes).
      strictMcpConfig: !useAll,
      mcpServers: useAll ? onlyDashed(mcpServers) : mcpServers,
      systemPrompt: { type: 'preset', preset: 'claude_code', append },
      hooks: { PreToolUse: [{ hooks: [hookFor(run, a)], onFailure: 'block' }] },
      canUseTool: canUseToolFor(run, a),
      env: claudeEnv(process.env, { claudeAiConnectors: s.claudeAiConnectors !== false, billing: s.billing }),
      skills: agent.skillMode === 'all' ? 'all' : [...run.pick.skills],
      persistSession: true,
      title: truncate(redact(`Dashed ${agent.name}: ${run.title}`), 120),
    };
    if (agent.model && agent.model !== 'default') o.model = agent.model;
    if (agent.effort) o.effort = agent.effort;
    if (agent.maxTurns > 0) o.maxTurns = agent.maxTurns;
    const budget = budgetUsd ?? agent.maxBudgetUsd;
    if (budget && budget > 0) o.maxBudgetUsd = budget;
    if (resume) {
      o.resume = resume;
      if (fork) o.forkSession = true;
    }
    if (!FAKE) o.spawnClaudeCodeProcess = spawnFor(run.id, a);
    return o;
  }

  async function runQuery(run: Run, a: Active, prompt: string, options: Options): Promise<string | undefined> {
    run.turnStartedAt = nowIso();
    touch(run);
    try {
      const stream = queryFn({ prompt, options });
      a.query = stream; // the usage card can ask this live process instead of starting one
      a.usageReady = false;
      for await (const m of stream) {
        handleMessage(run, a, m);
        if (!a.usageReady && isRecord(m) && (m.type === 'assistant' || m.type === 'rate_limit_event')) {
          // The first model answer of the turn: its headers carry the plan's figures. Ask now, mid-turn (a string-prompt
          // query closes as its result arrives, too soon for an answer).
          a.usageReady = true;
          const call = usageCallOn(stream);
          if (call) {
            for (const fn of liveUsageHandlers) {
              try {
                fn(call);
              } catch {
                /* a listener's problem is not the run's */
              }
            }
          }
        }
        if (a.refused) {
          a.abort.abort();
          break;
        }
      }
      return undefined;
    } catch (err) {
      if (a.stopped || a.refused) return undefined;
      const tail = a.stderrTail.trim();
      return `${errText(err)}${tail ? ` (${truncate(tail.split(/\r?\n/).slice(-3).join(' '), 400)})` : ''}`;
    } finally {
      a.query = undefined;
      a.usageReady = false;
      delete run.turnStartedAt;
      touch(run);
      for (const fn of turnEndedHandlers) {
        try {
          fn();
        } catch {
          /* a listener's problem is not the run's */
        }
      }
    }
  }

  /** Where the Claude Code process works: a private worktree for change agents in a git project (decision 7), else the folder. */
  async function prepareFolder(run: Run, internal: Internal, agent: AgentDef, later: boolean): Promise<{ cwd: string; subdir: string }> {
    try {
      if (later) {
        // A later turn of a keep-working session: the same private copy, or a new one after you applied or discarded it.
        const own = wtMeta[run.id];
        if (own && !own.removed && !own.applied && !own.movedTo && exists(own.worktree)) {
          run.worktree = own.worktree;
          run.branch = own.branch;
          return { cwd: own.worktree, subdir: own.subdir };
        }
        if (own && run.worktree) {
          const wt = await createWorktree(run.folder, `${run.id}-${(run.segments ?? 0) + 1}`, own.applied && own.branch ? own.branch : 'HEAD');
          wtMeta[run.id] = { runId: run.id, ...wt };
          saveMeta();
          run.worktree = wt.worktree;
          run.branch = wt.branch;
          addStep(run, 'note', `Working in a new private copy on branch ${wt.branch}`, { detail: wt.worktree });
          return { cwd: wt.worktree, subdir: wt.subdir };
        }
        return { cwd: run.folder, subdir: '' };
      }
      // Continuing one of the owner's own sessions keeps their folder so the conversation can be found and forked.
      const reuse = internal.reuseWorktree;
      if (reuse && exists(reuse.worktree)) {
        wtMeta[run.id] = { ...reuse, runId: run.id };
        saveMeta();
        run.worktree = reuse.worktree;
        run.branch = reuse.branch;
        addStep(run, 'note', `Continuing in the private copy from the earlier run, on branch ${reuse.branch}`);
        return { cwd: reuse.worktree, subdir: reuse.subdir };
      }
      if (agent.level === 'change' && agent.useWorktree && !internal.forkSession && (await isGitRepo(run.folder))) {
        const wt = await createWorktree(run.folder, run.id, internal.startPoint);
        wtMeta[run.id] = { runId: run.id, ...wt };
        saveMeta();
        run.worktree = wt.worktree;
        run.branch = wt.branch;
        addStep(run, 'note', `Working in a private copy on branch ${wt.branch}`, { detail: wt.worktree });
        return { cwd: wt.worktree, subdir: wt.subdir };
      }
    } catch (err) {
      addStep(run, 'note', 'Could not make a private copy of this project, so each edit will ask you first.', { detail: errText(err), ok: false });
    }
    return { cwd: run.folder, subdir: '' };
  }

  /** MCP servers for one query: the picked ones from the catalogue, plus a fresh in-process dashed server. */
  function mcpFor(run: Run, a: Active, cwd: string): { servers: Record<string, McpServerConfig>; skipped: string[] } {
    const agent = a.agent;
    let servers: Record<string, McpServerConfig> = {};
    let skipped: string[] = [];
    // With "Use all my MCP servers" on, Claude Code loads the person's own servers; only the dashed one is passed.
    if (!useAllFor(run)) {
      const picks = run.pick.mcpServers.filter((s) => s !== 'dashed');
      try {
        const r = catalogue.mcpConfigs(picks);
        servers = { ...r.configs };
        skipped = r.skipped;
      } catch (err) {
        skipped = picks;
        log.warn(`Could not prepare MCP servers for run ${run.id}`, errText(err));
      }
    }
    // Keep-working sessions always get the dashed server, for session_report; so do agents with role tools.
    if (agent.dashedTools?.length || run.keepWorking || Object.hasOwn(ROLE_TOOLS, agent.id) || (deps.projects?.()?.count() ?? 0) > 0) {
      try {
        servers.dashed = dashedTools.server(agent.dashedTools ?? [], {
          runId: run.id,
          folder: cwd,
          agent,
          ownerAsked: () => active.get(run.id)?.ownerAsked === true,
          untrusted: () => run.untrustedInput === true || UNTRUSTED_ORIGINS.includes(run.origin),
          ...(run.keepWorking
            ? {
                sessionReport: (report: SessionReport) => {
                  const cur = active.get(run.id);
                  if (cur) recordReport(cur, report);
                },
              }
            : {}),
        });
      } catch (err) {
        log.warn(`Could not start the Dashed tools for run ${run.id}`, errText(err));
        skipped.push('dashed');
      }
    }
    return { servers, skipped };
  }

  function promptFor(plan: SegmentPlan): string {
    switch (plan.kind) {
      case 'owner':
        return (plan.messages ?? []).join('\n\n');
      case 'limit':
        return KEEP_LIMIT_PROMPT;
      case 'restart':
        return KEEP_RESTART_PROMPT;
      case 'error':
        return KEEP_ERROR_PROMPT;
      default:
        return KEEP_NUDGE;
    }
  }

  /** The owner's project notes for a run (server/projects.ts), already marked and capped. Never stops a run from starting. */
  function notesFor(run: Run): string {
    try {
      const svc = deps.projects?.();
      const text = svc?.notesFor(run) ?? '';
      // Said where the owner can see it (the run drawer), so "were my notes used?" has an answer without reading the prompt.
      const info = text ? { projects: (svc?.matchesFor?.(run) ?? []).map((p) => p.name), chars: text.length } : undefined;
      if (JSON.stringify(info) !== JSON.stringify(run.projectNotes)) {
        if (info) run.projectNotes = info;
        else delete run.projectNotes;
        touch(run);
      }
      return text;
    } catch (err) {
      log.warn('The project notes could not be read, so this run starts without them.', errText(err));
      return '';
    }
  }

  async function execute(run: Run, q: Queued, a: Active): Promise<void> {
    const agent = a.agent;
    let plan: SegmentPlan | undefined = q.internal.segment; // undefined: the first (or only) turn
    // A session whose first turn never reached Claude Code (paused while queued, or a restart before it
    // began) still does that turn's setup now: the fork of your Claude Code session, the private copy.
    const saved = run.keepWorking ? keep.get(run.id)?.first : undefined;
    const firstPending = !!plan && !run.sessionId && !!saved;
    const internal: Internal = firstPending && saved ? { ...saved.internal, segment: plan } : q.internal;
    const firstPrompt = firstPending && saved ? saved.input.prompt : q.input.prompt;
    if (plan && run.keepWorking && !folderAllowed(run)) return goIdle(run, a, FOLDER_GONE);
    const later = !!plan && (!firstPending || !!wtMeta[run.id]);
    const { cwd, subdir } = await prepareFolder(run, internal, agent, later);
    touch(run, true);

    const appendFor = (servers: Record<string, McpServerConfig>, skipped: string[], extra?: string) =>
      agentSystemAppend(agent, run, run.pick, {
        extraContext: [q.input.extraContext, extra].filter((s): s is string => !!s && !!s.trim()).join('\n\n') || undefined,
        cwd,
        subdir,
        mcpServers: Object.keys(servers),
        skippedMcp: skipped,
        dashedTools: agent.dashedTools,
        projectNotes: notesFor(run),
      });

    for (let turn = 0; ; turn++) {
      if (a.stopped || a.interrupted || a.refused) return finalize(run, a);
      if (a.paused) {
        // Paused between turns: go idle, unless you sent a message after pausing.
        if (!run.keepWorking || !a.resumeAfterPause) return goIdle(run, a, 'Paused by you');
        a.paused = false;
        a.resumeAfterPause = false;
        if (plan?.kind !== 'owner') plan = { kind: 'owner', messages: [] };
      }
      if (turn > 0) {
        // A new turn in the same process slot: fresh per-turn state.
        a.abort = new AbortController();
        a.sawInit = false;
        a.outcome = undefined;
        a.error = undefined;
        a.report = undefined;
        a.toolCount = 0;
        a.resultSubtype = undefined;
        a.limitUntil = undefined;
        a.stderrTail = '';
        a.toolUses.clear();
        a.pendingUserSteps = undefined;
        // "Allow for this run" lasts one turn: an automatic turn never inherits what you allowed earlier.
        a.runAllows = [];
        if (run.keepWorking && !folderAllowed(run)) {
          // Your messages taken for this turn never reached Claude Code: they go back to the inbox, not lost.
          const k = keepOf(run.id);
          if (plan?.kind === 'owner' && plan.messages?.length) {
            k.inbox.unshift(...plan.messages);
            run.pendingMessages = k.inbox.length;
          }
          return goIdle(run, a, FOLDER_GONE);
        }
      }

      // Whose words this turn rests on. The first turn: the owner's typed request only (never a drag
      // or task text). Later turns of a session: their latest message, until something else replaces it.
      if (turn === 0 && !plan) {
        const typed = q.input.goalFromOwner === true && (q.input.origin === 'manual' || q.input.origin === 'command' || q.input.origin === 'session');
        a.ownerAsked = run.keepWorking ? run.goalFromOwner === true : typed;
        if (run.keepWorking) keepOf(run.id).ownerSpoke = a.ownerAsked;
      }
      let prompt = firstPrompt;
      let resume = internal.resume;
      let fallback = internal.fallbackContext;
      let fork = internal.forkSession;
      if (plan && run.keepWorking) {
        const k = keepOf(run.id);
        // Your messages always go first: queued ones join your turn, or replace a turn Dashed would start.
        if (k.inbox.length) plan = { kind: 'owner', messages: [...(plan.kind === 'owner' ? (plan.messages ?? []) : []), ...k.inbox.splice(0)] };
        run.pendingMessages = 0;
        const steps: { label: string; detail: string }[] = [];
        if (plan.kind === 'owner') {
          k.ownerSpoke = true;
          run.autoContinues = 0;
          run.goalDoneAt = undefined;
          k.idleTurns = 0;
          k.limitParks = 0;
          k.costMark = run.costUsd ?? 0; // the spending limit counts again from your message
          for (const m of plan.messages ?? []) steps.push({ label: `You: ${m.replace(/\s+/g, ' ').trim()}`, detail: m });
        } else {
          steps.push({ label: KEEP_LABELS[plan.kind], detail: promptFor(plan) });
        }
        // Written when Claude Code starts the turn; until then the turn (and your messages) stay saved.
        a.pendingUserSteps = steps;
        a.ownerAsked = k.ownerSpoke ?? run.goalFromOwner === true;
        k.next = plan;
        run.waitingForOwner = undefined;
        dismissReplyNeeds(run.id, 'The session carried on.');
        for (const n of needs.values()) {
          if (n.runId === run.id && n.kind === 'diff' && n.status === 'pending') markNeed(n, 'dismissed', 'The session carried on, so its next diff will show all the changes together.');
        }
        saveKeep();
        prompt = promptFor(plan);
        if (run.sessionId) {
          resume = run.sessionId;
          fork = false;
        } else if (!firstPending) {
          resume = undefined;
          fork = false;
        }
        fallback = run.summary ? `What this session reported so far:\n${run.summary}` : internal.fallbackContext;
        // Nothing to resume yet (it stopped before Claude Code started): begin again from the goal.
        if (!run.sessionId) prompt = plan.kind === 'owner' && prompt.trim() ? `${firstPrompt}\n\n${prompt}` : firstPrompt;
        run.currentStep = undefined;
        touch(run);
      }

      // A spending limit on the agent counts from your last message, across every turn since.
      let budget: number | undefined;
      if (run.keepWorking && agent.maxBudgetUsd && agent.maxBudgetUsd > 0) {
        const left = agent.maxBudgetUsd - ((run.costUsd ?? 0) - (keepOf(run.id).costMark ?? 0));
        if (left <= 1e-6) return goIdle(run, a, BUDGET_DONE);
        budget = left;
      }
      // One run never spends more than the smallest of: the agent's own limit, a schedule's limit for the run, and what is left
      // of the daily and monthly allowance (unless the person chose "Start anyway").
      const caps: number[] = [];
      if (budget !== undefined) caps.push(budget);
      if (agent.maxBudgetUsd && agent.maxBudgetUsd > 0) caps.push(agent.maxBudgetUsd);
      if (q.input.maxBudgetUsd && q.input.maxBudgetUsd > 0) caps.push(q.input.maxBudgetUsd);
      const overridden = !!q.input.overrideLimit;
      const allowance = overridden ? undefined : deps.allowanceUsd?.(agent.id);
      if (allowance !== undefined && allowance <= 1e-6) {
        // Nothing is left of the allowance. Work Dashed carries on by itself rests until you say go on; a turn you asked for
        // was already checked (and answered "Start anyway") when you sent it, but it is still capped, never unlimited.
        if (plan?.kind === 'auto') return goIdle(run, a, 'Waiting for you: a spending limit is reached');
        const ceiling = ceilingFor(agent, q.input);
        if (ceiling !== undefined) caps.push(ceiling);
      } else if (allowance !== undefined) {
        caps.push(allowance);
        const mine = reserved.get(run.id);
        if (mine) caps.push(mine.cap);
      } else if (overridden && !caps.length) {
        // "Start anyway" drops the allowance for this one turn, not the run's own budget; with no budget it is held to the limit it went past.
        const ceiling = ceilingFor(agent, q.input);
        if (ceiling !== undefined) caps.push(ceiling);
      }
      budget = caps.length ? Math.min(...caps) : undefined;

      const mcp = mcpFor(run, a, cwd);
      // Read once per turn: the note and the options below use the same answer.
      const trust = trustOf(run, cwd);
      if (!trust.trusted && !run.segments && turn === 0) addStep(run, 'note', trust.unreadable ? unreadableNote(trust.unreadable) : UNTRUSTED_NOTE);
      if (mcp.skipped.length && !run.segments && turn === 0) addStep(run, 'note', `Could not connect these MCP servers: ${mcp.skipped.join(', ')}`);
      if (a.stopped || a.interrupted) return finalize(run, a);
      a.base = { cost: run.costUsd ?? 0, turns: run.turns ?? 0, duration: run.durationMs ?? 0, tokens: run.tokens ?? NO_TOKENS };
      a.msgTokens = new Map();
      let failure = await runQuery(run, a, prompt, buildOptions(run, a, cwd, appendFor(mcp.servers, mcp.skipped), mcp.servers, trust, resume, fork, budget));
      if (resume && failure && !a.sawInit && !a.stopped && !a.refused && !a.paused && !a.limitUntil) {
        // The earlier conversation could not be continued (for example it lives under another folder).
        addStep(
          run,
          'note',
          plan
            ? 'Could not continue the conversation, so this turn starts fresh with what the session reported so far as context.'
            : 'Could not continue the earlier conversation, so this run starts fresh with the earlier answer as context.',
          { detail: failure },
        );
        resume = undefined;
        a.stderrTail = '';
        const again = mcpFor(run, a, cwd);
        failure = await runQuery(run, a, prompt, buildOptions(run, a, cwd, appendFor(again.servers, again.skipped, fallback), again.servers, trust, undefined, undefined, budget));
      }
      if (failure && !a.outcome) a.error = failure;
      if (!run.keepWorking) return finalize(run, a);
      // "Start anyway" (and a check already made) covered the turn it was given for. What follows is checked again.
      q.input.overrideLimit = undefined;
      q.input.limitChecked = undefined;
      const next = await afterTurn(run, a, plan, failure);
      if (!next) return;
      plan = next;
      // A turn Dashed starts by itself goes back through the queue's limit check: over a limit it is held there, not run.
      if (plan.kind === 'auto') {
        const gate = gateFor({ input: q.input, internal: { segment: plan } });
        if (gate && !gate.ok) {
          release(run, a);
          enqueueTurn(run, plan);
          return;
        }
      }
    }
  }

  // ---------------------------------------------------------------- keep-working turns

  function autoLimit(): number {
    return Math.min(200, Math.max(5, Math.round(Number(settings().keepAutoContinueLimit) || 40)));
  }

  /** Let go of the process slot (the session itself stays open). */
  function release(run: Run, a: Active): void {
    for (const w of [...waiters.values()]) if (w.runId === run.id) w.resolve({ decision: 'aborted' });
    refreshFiles(run);
    forgetRunPids(run.id);
    reserved.delete(run.id);
    if (active.get(run.id) === a) active.delete(run.id);
  }

  /** The session waits for you: open, no process, nothing spent. */
  function goIdle(run: Run, a: Active | undefined, step: string): void {
    if (a) release(run, a);
    clearParkTimer(run.id);
    restoreOwnerPlan(run);
    run.status = 'idle';
    run.currentStep = step;
    run.parkedUntil = undefined;
    run.parkReason = undefined;
    saveKeep();
    touch(run, true);
    pump();
  }

  /** A turn with your messages that Claude Code never started: the messages go back to the inbox, not lost. */
  function restoreOwnerPlan(run: Run): void {
    const k = keep.get(run.id);
    if (!k) return;
    if (k.next?.kind === 'owner' && k.next.messages?.length) {
      k.inbox.unshift(...k.next.messages);
      run.pendingMessages = k.inbox.length;
    }
    k.next = undefined;
  }

  function folderAllowed(run: Run): boolean {
    return insideAny(run.folder, rootsNow());
  }

  /** Parked sessions that would resume at the same moment are spread out. */
  function staggered(runId: string, target: number): number {
    const others = [...runs.values()]
      .filter((r) => r.id !== runId && r.keepWorking && r.status === 'parked' && r.parkedUntil)
      .map((r) => Date.parse(r.parkedUntil as string))
      .filter((t) => Number.isFinite(t))
      .sort((x, y) => x - y);
    let at = target;
    for (const t of others) if (Math.abs(t - at) < timing.staggerMs) at = t + timing.staggerMs;
    return at;
  }

  function armPark(run: Run): void {
    clearParkTimer(run.id);
    if (shuttingDown) return;
    const ms = Math.max(0, Date.parse(run.parkedUntil ?? '') - Date.now()) || 0;
    const t = setTimeout(
      () => {
        parkTimers.delete(run.id);
        resumeParked(run.id);
      },
      Math.min(ms, 2_000_000_000),
    );
    t.unref?.();
    parkTimers.set(run.id, t);
  }

  /** Park the session until `untilMs` (a usage limit, a restart or a crash); a timer starts its next turn. */
  function park(run: Run, a: Active | undefined, reason: ParkReason, untilMs: number, plan: SegmentPlan): void {
    if (a) release(run, a);
    const at = staggered(run.id, Math.max(untilMs, Date.now()));
    const when = localTime(at);
    run.status = 'parked';
    run.parkReason = reason;
    run.parkedUntil = new Date(at).toISOString();
    run.currentStep =
      reason === 'usage_limit'
        ? `Parked: usage limit reached, carries on at ${when}`
        : reason === 'restart'
          ? `Parked: Dashed restarted, carries on at ${when}`
          : `Parked after an error, tries again at ${when}`;
    const k = keepOf(run.id);
    if (k.next?.kind !== 'owner') k.next = plan; // your messages that never reached Claude Code go first
    saveKeep();
    addStep(run, 'note', run.currentStep);
    touch(run, true);
    armPark(run);
    pump();
  }

  function resumeParked(runId: string): void {
    const run = runs.get(runId);
    if (!run || run.status !== 'parked' || shuttingDown) return;
    enqueueTurn(run, keepOf(runId).next ?? { kind: 'auto' });
  }

  /** Queue the next turn of an open session. It resumes the same conversation and waits only for a free slot. */
  function enqueueTurn(run: Run, plan: SegmentPlan): void {
    if (active.has(run.id) || queued.has(run.id)) return; // never two turns of one session at once
    clearParkTimer(run.id);
    const k = keepOf(run.id);
    k.next = plan;
    run.status = 'queued';
    run.parkedUntil = undefined;
    run.parkReason = undefined;
    run.currentStep = 'Waiting for a free slot';
    const input: StartRunInput = {
      agentId: run.agentId,
      prompt: run.prompt,
      title: run.title,
      origin: run.origin,
      folder: run.folder,
      keepWorking: true,
      ...(run.taskId ? { taskId: run.taskId } : {}),
      ...(k.extraContext ? { extraContext: k.extraContext } : {}),
    };
    queued.set(run.id, { input, internal: { segment: plan } });
    queue.push(run.id);
    saveKeep();
    touch(run, true);
    pump();
  }

  /** A turn crashed: park and try again after 30 s, 2 min and 10 min, then wait for you. Never failed. */
  function crashed(run: Run, a: Active | undefined, error: string): void {
    const k = keepOf(run.id);
    k.errors++;
    addStep(run, 'error', 'This turn stopped with an error', { detail: error, ok: false });
    if (k.errors <= timing.errorRetryMs.length) {
      park(run, a, 'error', Date.now() + timing.errorRetryMs[k.errors - 1], { kind: 'error' });
      return;
    }
    k.errors = 0;
    if (k.inbox.length) {
      // It gave up on its own work, but you have written since: your messages start a new turn.
      const messages = [...(k.next?.kind === 'owner' ? (k.next.messages ?? []) : []), ...k.inbox.splice(0)];
      k.next = undefined;
      run.pendingMessages = 0;
      if (a) release(run, a);
      addStep(run, 'note', 'Stopped retrying after three errors; your message starts a new turn.');
      enqueueTurn(run, { kind: 'owner', messages });
      return;
    }
    goIdle(run, a, `Waiting for you: ${truncate(redact(firstLine(error, 200)), 160)}`);
  }

  /** After a restart: idle stays idle, parked keeps its time, queued is queued again, and anything that was working parks. */
  function recoverKeep(run: Run): void {
    const k = keepOf(run.id);
    if (run.status === 'idle') return;
    if (run.status === 'parked') {
      const min = Date.now() + timing.restartDelayMs;
      if (run.parkReason === 'restart' && (!run.parkedUntil || Date.parse(run.parkedUntil) < min)) run.parkedUntil = new Date(staggered(run.id, min)).toISOString();
      if (!run.parkedUntil || Number.isNaN(Date.parse(run.parkedUntil))) run.parkedUntil = new Date(staggered(run.id, min)).toISOString();
      if (!k.next) k.next = { kind: run.parkReason === 'usage_limit' ? 'limit' : run.parkReason === 'error' ? 'error' : 'restart' };
      if (run.parkReason === 'restart') run.currentStep = `Parked: Dashed restarted, carries on at ${localTime(Date.parse(run.parkedUntil))}`;
      touch(run);
      armPark(run);
      return;
    }
    if (run.status === 'queued' && k.next) {
      enqueueTurn(run, k.next);
      return;
    }
    if (run.status === 'queued' && k.first) {
      queued.set(run.id, { input: k.first.input, internal: k.first.internal });
      queue.push(run.id);
      return;
    }
    // Starting, working or waiting when Dashed stopped (or queued with nothing saved): park, then carry on.
    park(run, undefined, 'restart', Date.now() + timing.restartDelayMs, { kind: 'restart' });
  }

  /** The agent's report: the goal is done (it rests, the diff is offered) or it needs you (a reply need). */
  async function handleReport(run: Run, a: Active, report: SessionReport): Promise<SegmentPlan | undefined> {
    const k = keepOf(run.id);
    const name = registry.get(run.agentId)?.name ?? a.agent.name;
    k.errors = 0;
    if (report.status === 'done') {
      const message = truncate(redact(report.message), 20_000);
      run.goalDoneAt = nowIso();
      run.summary = `${name} reports the goal done: ${message}`;
      addStep(run, 'result', `${name} reports the goal done`, { detail: message, ok: true });
      if (run.worktree) await offerDiff(run, true);
      if (a.stopped || a.interrupted) {
        await finalize(run, a);
        return undefined;
      }
      // A message you sent while the diff was being read starts its turn now instead of waiting.
      if (k.inbox.length && (!a.paused || a.resumeAfterPause)) {
        const messages = k.inbox.splice(0);
        run.pendingMessages = 0;
        saveKeep();
        return { kind: 'owner', messages };
      }
      goIdle(run, a, 'Reported the goal done. Waiting for you');
      notifyFinished(run);
      return undefined;
    }
    const question = truncate(redact(report.message), 2000);
    run.waitingForOwner = question;
    dismissReplyNeeds(run.id, 'Replaced by a newer question.');
    createNeed({
      kind: 'reply',
      title: `${name} is asking you something`,
      detail: question,
      risk: 'low',
      reason:
        'Your reply is sent to the session as a message. It never approves an action: anything the agent then wants to do still asks you. Write your answer as a note and choose Allow to send it. Deny just clears the question; the session stays open.',
      agentId: run.agentId,
      runId: run.id,
      ...(run.taskId ? { taskId: run.taskId } : {}),
    });
    addStep(run, 'note', 'Waiting for your reply', { detail: question });
    goIdle(run, a, 'Waiting for your reply');
    return undefined;
  }

  /** A keep-working turn ended: return the next turn to start now, or leave the session idle, parked or ended. */
  async function afterTurn(run: Run, a: Active, plan: SegmentPlan | undefined, failure: string | undefined): Promise<SegmentPlan | undefined> {
    if (a.sawInit && !a.resultSubtype) {
      // Ended by Pause, Stop, a usage limit or a crash: Claude Code never reported what the turn cost.
      run.costIncomplete = true;
      addStep(run, 'note', "This turn's cost was not reported, so the session's cost shown is a minimum.");
    }
    if (a.stopped || a.interrupted || a.refused) {
      await finalize(run, a);
      return undefined;
    }
    const k = keepOf(run.id);
    run.segments = (run.segments ?? 0) + 1;
    // 1. A report the agent made counts even if the turn then hit a usage limit or crashed (your messages come first).
    if (a.report && !k.inbox.length) return handleReport(run, a, a.report);
    if (a.paused && !a.resumeAfterPause) {
      goIdle(run, a, 'Paused by you');
      return undefined;
    }
    if (a.limitUntil) {
      // Never a reset in the past (no tight park and resume loop), and a long wait after five parks in a row without work done.
      let until = Math.max(a.limitUntil, Date.now() + timing.minLimitMs);
      k.limitParks = a.toolCount === 0 ? (k.limitParks ?? 0) + 1 : 0;
      if (k.limitParks >= 5) until = Math.max(until, Date.now() + timing.limitBackoffMs);
      park(run, a, 'usage_limit', until, { kind: 'limit' });
      return undefined;
    }
    const subtype = a.resultSubtype ?? '';
    const turnLimit = subtype === 'error_max_turns' || subtype === 'error_max_budget_usd';
    if (!a.paused && (!a.outcome || (a.outcome === 'failed' && !turnLimit))) {
      crashed(run, a, a.error ?? failure ?? 'Claude Code ended without an answer.');
      return undefined;
    }
    k.errors = 0;
    k.limitParks = 0;
    k.idleTurns = plan && plan.kind !== 'owner' ? (a.toolCount === 0 ? k.idleTurns + 1 : 0) : 0;

    // 2. Your messages take priority.
    if (k.inbox.length) {
      // A turn Claude Code never started (paused before it began) still holds your earlier messages in k.next: they go first.
      const unsent = !a.sawInit && k.next?.kind === 'owner' ? (k.next.messages ?? []) : [];
      if (unsent.length) k.next = undefined; // now carried by the turn returned here, never sent twice
      const messages = [...unsent, ...k.inbox.splice(0)];
      run.pendingMessages = 0;
      saveKeep();
      return { kind: 'owner', messages };
    }
    if (a.paused) {
      goIdle(run, a, 'Paused by you');
      return undefined;
    }
    if (a.report) return handleReport(run, a, a.report);
    // 3. Limits on the agent wait for you.
    if (subtype === 'error_max_budget_usd') {
      goIdle(run, a, BUDGET_DONE);
      return undefined;
    }
    if (subtype === 'error_max_turns') {
      goIdle(run, a, 'Waiting for you: used all its turns');
      return undefined;
    }
    // 4. Carry on by itself, within the loop guard and the limit on turns in a row.
    if (k.idleTurns >= KEEP_IDLE_TURNS) {
      goIdle(run, a, 'Waiting for you: nothing more to do on its own');
      return undefined;
    }
    const n = run.autoContinues ?? 0;
    if (n >= autoLimit()) {
      goIdle(run, a, `Waiting for you after ${n} turns on its own`);
      return undefined;
    }
    run.autoContinues = n + 1;
    if (queueHasStartable(run.id)) {
      // Other work is waiting for a slot: give this one up and queue the next automatic turn behind it.
      release(run, a);
      enqueueTurn(run, { kind: 'auto' });
      return undefined;
    }
    saveKeep();
    touch(run);
    return { kind: 'auto' };
  }

  async function offerDiff(run: Run, keepCopy = false): Promise<void> {
    const meta = wtMeta[run.id];
    if (!meta || meta.removed || meta.applied || meta.movedTo) return;
    if (hasPendingNeed(run.id, 'diff')) return; // already offered (a keep session that reported its goal done)
    try {
      const d = await worktreeDiff(meta.worktree, meta.base);
      if (d.stat.files === 0) {
        if (keepCopy) return; // an open session may still change files: keep its copy
        await discardWorktree(meta.worktree, meta.branch, meta.repoTop);
        meta.removed = true;
        saveMeta();
        addStep(run, 'note', 'No files were changed, so the private copy was removed.');
        return;
      }
      run.diffStat = d.stat;
      const name = registry.get(run.agentId)?.name ?? 'The agent';
      const n = d.stat.files;
      createNeed({
        kind: 'diff',
        title: `${name} changed ${n} file${n === 1 ? '' : 's'} in ${path.basename(run.folder) || run.folder}`,
        action: meta.branch,
        detail: truncate(redact(d.text), DIFF_DETAIL_MAX),
        risk: 'medium',
        reason: `Apply commits these changes on branch ${meta.branch} in your project, and nothing is pushed. Discard removes the private copy and the branch.`,
        agentId: run.agentId,
        runId: run.id,
        ...(run.taskId ? { taskId: run.taskId } : {}),
        canAllowForRun: false,
        canGrant: false,
      });
      addStep(run, 'note', `Changed ${n} file${n === 1 ? '' : 's'} (+${d.stat.insertions} -${d.stat.deletions}). Waiting for you to apply or discard.`);
    } catch (err) {
      addStep(run, 'error', 'Could not read the changes from the private copy.', { detail: errText(err), ok: false });
    }
  }

  async function finalize(run: Run, a: Active): Promise<void> {
    if (!active.has(run.id) || active.get(run.id) !== a) return;
    if (a.interrupted && run.keepWorking) {
      // Dashed is closing: shutdown() parked this session, and it carries on after the restart.
      release(run, a);
      touch(run, true);
      return;
    }
    // Nobody can be waiting on this run any more: settle its approvals as expired.
    for (const w of [...waiters.values()]) if (w.runId === run.id) w.resolve({ decision: 'aborted' });
    refreshFiles(run);
    let status: RunStatus;
    let error: string | undefined;
    if (a.interrupted) {
      status = 'interrupted';
      error = a.stopReason;
    } else if (a.stopped) {
      status = 'stopped';
      error = a.stopReason ?? 'Stopped';
    } else if (a.refused) {
      status = 'failed';
      error = a.refused;
    } else if (a.outcome === 'done') {
      status = 'done';
    } else {
      status = 'failed';
      error = a.error ?? 'Claude Code ended without an answer.';
    }
    if (run.worktree && !a.interrupted) await offerDiff(run);
    run.status = status;
    run.error = error ? truncate(redact(error), 2000) : undefined;
    run.endedAt = run.endedAt ?? nowIso();
    if (!run.durationMs && run.startedAt) run.durationMs = Date.parse(run.endedAt) - Date.parse(run.startedAt);
    run.currentStep = undefined;
    if (run.keepWorking) endKeep(run);
    touch(run, true);
    forgetRunPids(run.id);
    reserved.delete(run.id);
    active.delete(run.id);
    if (status !== 'interrupted') notifyFinished(run);
    pump();
  }

  // ---------------------------------------------------------------- starting runs

  function corePick(agent: AgentDef): RoutePick {
    const reasons: Record<string, string> = {};
    for (const s of agent.coreSkills) reasons[s] = 'Core skill for this agent';
    for (const s of agent.mcpServers) reasons[s] = 'Server set on this agent';
    return { skills: [...agent.coreSkills], mcpServers: [...agent.mcpServers], reasons, method: 'core' };
  }

  async function startInternal(input: StartRunInput, internal: Internal, presetPick?: RoutePick): Promise<Run> {
    if (shuttingDown) throw new HttpError(503, 'Dashed is shutting down.');
    const agent = registry.get(input.agentId);
    if (!agent) throw new HttpError(404, 'No such agent');
    // A paused agent starts nothing new, whoever asks (you, Autopilot, a chain, dispatch). Open sessions carry on.
    if (agent.paused) throw new HttpError(409, `${agent.name} is paused. Resume it on the Agents page to give it new work.`);
    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) throw new HttpError(400, 'prompt is required');
    const roots = rootsNow();
    const chosen = input.folder || agent.folder || roots[0];
    if (!chosen) throw new HttpError(400, 'There is no work folder yet. Add one in Settings first.');
    const folder = canonical(chosen);
    let isFolder = false;
    try {
      isFolder = fs.statSync(folder).isDirectory();
    } catch {
      isFolder = false;
    }
    if (!isFolder) throw new HttpError(400, 'That folder does not exist.');
    if (!insideAny(folder, roots)) throw new HttpError(400, 'That folder is outside the folders agents may work in. Add it in Settings first.');

    const id = newId('run');
    const outputDir = canonical(ensureDir(path.join(OUTPUTS_DIR, id)));
    const manual = Array.isArray(input.skills) || Array.isArray(input.mcpServers);
    const origin: RunOrigin = input.origin ?? 'manual';
    // Only work you start yourself keeps working; Autopilot, the chief, chains and dispatch never do.
    const keepWorking = OWNER_ORIGINS.includes(origin) ? (typeof input.keepWorking === 'boolean' ? input.keepWorking : settings().keepWorkingDefault !== false) : false;
    const goal = keepWorking ? truncate(redact(String(input.goal ?? '').trim() || prompt), 20_000) : undefined;
    // Only a goal you typed yourself is labelled as your words; task text (a drag, a suggestion) is data.
    const goalFromOwner = keepWorking && origin !== 'drag' && input.goalFromOwner === true;
    // Text from a request, a tracker task, a chain step or a proposal: such a run never gets "Use all my MCP servers".
    const untrustedInput = input.untrustedInput === true || UNTRUSTED_ORIGINS.includes(origin);
    const run: Run = {
      id,
      agentId: agent.id,
      title: truncate(redact(input.title?.trim() || firstLine(prompt, 80)), 120),
      prompt: truncate(redact(prompt), 20_000),
      origin,
      status: 'queued',
      ...(keepWorking ? { keepWorking: true, goal, segments: 0, autoContinues: 0, pendingMessages: 0, ...(goalFromOwner ? { goalFromOwner: true } : {}) } : {}),
      ...(untrustedInput ? { untrustedInput: true } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.chainRunId ? { chainRunId: input.chainRunId } : {}),
      ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
      folder,
      outputDir,
      createdAt: nowIso(),
      pick: presetPick ?? corePick(agent),
      skillsUsed: [],
      stepCount: 0,
      files: [],
    };
    runs.set(id, run);
    touch(run, true);
    // The task's own files, then any attached to this request, deduped by id and capped at 20, are in <outputDir>/inputs before the first query.
    const attachIds = [...new Set([...((input.taskId ? tasks.get(input.taskId)?.attachments : undefined) ?? []), ...(input.attachments ?? [])])].slice(0, 20);
    const attachedBlock = await attachFiles(run, attachIds, internal.inheritAttachments);

    if (manual) {
      const skills = (input.skills ?? agent.coreSkills).filter((s): s is string => typeof s === 'string' && !!s.trim());
      const servers = (input.mcpServers ?? agent.mcpServers).filter((s): s is string => typeof s === 'string' && !!s.trim());
      run.pick = { skills, mcpServers: servers, reasons: {}, method: 'manual' };
    } else if (!presetPick) {
      run.pick = await withTimeout(
        router.pick(agent, `${run.title}\n${prompt}`).then((p) => (p && Array.isArray(p.skills) && Array.isArray(p.mcpServers) ? p : corePick(agent))),
        ROUTER_TIMEOUT_MS,
        () => corePick(agent),
      );
    }
    // Untrusted text never chooses an MCP server: only the servers set on the agent itself stay in the pick.
    if (untrustedInput) run.pick = { ...run.pick, mcpServers: run.pick.mcpServers.filter((s) => agent.mcpServers.includes(s)) };
    touch(run, true);

    if (input.taskId) {
      try {
        await tasks.linkRun(input.taskId, id);
      } catch (err) {
        log.warn(`Could not link run ${id} to task ${input.taskId}`, errText(err));
      }
    }
    if (run.status !== 'queued') return { ...run }; // stopped while the router was choosing
    const full: StartRunInput = { ...input, prompt: `${prompt}${attachedBlock}`, origin, keepWorking };
    queued.set(id, { input: full, internal });
    if (keepWorking) {
      // Remembered so a session still waiting for its first turn is queued again after a restart.
      const k = keepOf(id);
      k.first = { input: full, internal };
      if (input.extraContext) k.extraContext = input.extraContext;
      saveKeep();
    }
    queue.push(id);
    pump();
    return { ...run };
  }

  // ---------------------------------------------------------------- decisions

  async function decideTool(need: NeedItem, decision: Decision, note?: string): Promise<NeedItem> {
    const w = waiters.get(need.id);
    if (!w) {
      markNeed(need, 'expired', 'This approval is no longer waiting.');
      return { ...need };
    }
    const run = runs.get(w.runId);
    const a = active.get(w.runId);
    let d: Decision = decision;
    if (d === 'allow_run' && !need.canAllowForRun) d = 'allow';
    if (d === 'grant' && !need.canGrant) d = 'allow';
    if (d === 'dismiss' || d === 'discard') d = 'deny';
    if (d === 'start' || d === 'apply') d = 'allow';
    if (run && a && d === 'allow_run') {
      const key = policy.allowKey(w.toolName, w.input, ctxFor(run, a));
      if (key) a.runAllows.push({ tool: w.toolName, key });
      else d = 'allow';
    }
    if (run && a && d === 'grant') {
      const g = grantFor(w.toolName, w.input, ctxFor(run, a));
      if (g) {
        try {
          await registry.addGrant(g);
        } catch (err) {
          throw new HttpError(500, 'Dashed could not save that permission.', errText(err));
        }
        // The approval may have expired, been stopped or been answered while the grant was saved.
        if (need.status !== 'pending' || waiters.get(need.id) !== w) return { ...need };
      } else d = 'allow';
    }
    markNeed(need, d === 'deny' ? 'denied' : 'allowed', note);
    w.resolve({ decision: d, ...(note ? { note } : {}) });
    return { ...need };
  }

  async function decideDiff(need: NeedItem, decision: Decision, note?: string): Promise<NeedItem> {
    const run = need.runId ? runs.get(need.runId) : undefined;
    const meta = run ? wtMeta[run.id] : undefined;
    if (!run || !meta || !run.worktree) {
      markNeed(need, 'expired', 'The private copy for these changes is gone.');
      return { ...need };
    }
    if (run.keepWorking && (active.has(run.id) || queued.has(run.id))) {
      // Its next turn is running or about to start in this copy: applying now would change files under it.
      throw new HttpError(409, 'The session is working in this private copy again, or is about to, so this diff is out of date. Its next diff will show all the changes together.');
    }
    if (applying.has(run.id)) throw new HttpError(409, 'Dashed is already applying or discarding these changes.');
    applying.add(run.id);
    try {
      return await settleDiff(run, meta, need, decision, note);
    } finally {
      applying.delete(run.id);
      pump(); // a turn queued while the copy was being settled can start now
    }
  }

  async function settleDiff(run: Run, meta: WorktreeMeta, need: NeedItem, decision: Decision, note?: string): Promise<NeedItem> {
    if (['apply', 'allow', 'start', 'allow_run', 'grant'].includes(decision)) {
      try {
        const r = await applyWorktree(meta.worktree, redact(run.title));
        meta.applied = true;
        meta.commit = r.commit;
        saveMeta();
        try {
          await removeWorktreeFolder(meta.worktree, meta.repoTop);
          meta.removed = true;
          saveMeta();
        } catch (err) {
          log.warn(`Committed run ${run.id} but could not remove its worktree folder`, errText(err));
        }
      } catch (err) {
        throw new HttpError(409, 'Dashed could not commit these changes.', errText(err));
      }
      markNeed(need, 'allowed', note ?? `Committed on branch ${meta.branch}. Nothing was pushed.`);
      addStep(run, 'note', `You applied the changes. They are committed on branch ${meta.branch}, and nothing was pushed.`, { ok: true });
      touch(run, true);
      toast('success', `Changes committed on branch ${meta.branch}. Nothing was pushed.`);
      return { ...need };
    }
    if (['discard', 'deny', 'dismiss'].includes(decision)) {
      try {
        await discardWorktree(meta.worktree, meta.branch, meta.repoTop);
        meta.removed = true;
        saveMeta();
      } catch (err) {
        throw new HttpError(409, 'Dashed could not remove the private copy.', errText(err));
      }
      markNeed(need, 'denied', note ?? 'Discarded.');
      addStep(run, 'note', 'You discarded the changes. The private copy and its branch were removed.', { ok: false });
      touch(run, true);
      return { ...need };
    }
    throw new HttpError(400, 'Choose Apply changes or Discard.');
  }

  /** A session's question: Allow with a note sends the note as your reply; Deny (or Allow with no note) just clears it. */
  async function decideReply(need: NeedItem, decision: Decision, note?: string): Promise<NeedItem> {
    const run = need.runId ? runs.get(need.runId) : undefined;
    const allow = ['allow', 'allow_run', 'grant', 'start', 'apply'].includes(decision);
    const text = typeof note === 'string' ? note.trim() : '';
    if (allow && text && run?.keepWorking && OPEN_RUN_STATUSES.includes(run.status)) {
      if (text.length > MESSAGE_MAX) throw new HttpError(400, `Your reply is too long (at most ${MESSAGE_MAX} characters).`);
      markNeed(need, 'allowed', text);
      await sendMessage(run.id, text);
      return { ...need };
    }
    markNeed(need, allow ? 'allowed' : decision === 'dismiss' ? 'dismissed' : 'denied', typeof note === 'string' ? note : undefined);
    if (run?.waitingForOwner) {
      run.waitingForOwner = undefined;
      if (run.status === 'idle' && run.currentStep === 'Waiting for your reply') run.currentStep = 'Waiting for you';
      touch(run, true);
    }
    return { ...need };
  }

  function keepRun(runId: string): Run {
    const run = runs.get(runId);
    if (!run) throw new HttpError(404, 'No such run');
    if (!run.keepWorking) throw new HttpError(409, 'This run is not a keep-working session. Use a follow-up to ask it something more.');
    if (!OPEN_RUN_STATUSES.includes(run.status)) throw new HttpError(409, 'This session has ended. Use a follow-up, or start a new session.');
    return run;
  }

  /** Your message into an open keep-working session. */
  async function sendMessage(runId: string, rawText: string, attachments?: string[]): Promise<Run> {
    let text = String(rawText ?? '').trim();
    if (!text) throw new HttpError(400, 'text is required');
    if (text.length > MESSAGE_MAX) throw new HttpError(400, `The message is too long (at most ${MESSAGE_MAX} characters).`);
    const run = keepRun(runId);
    // Files sent with a message go into the same inputs folder and are listed under the message.
    if (attachments?.length) text += await attachFiles(run, attachments, undefined, 'message');
    const k = keepOf(run.id);
    if (run.waitingForOwner) run.waitingForOwner = undefined;
    dismissReplyNeeds(run.id, 'You replied.');
    const a = active.get(run.id);
    if (run.status === 'idle' || run.status === 'parked') {
      // Start its next turn now (it may wait in the queue for a free slot, still the same session).
      k.inbox.push(text);
      // A parked session may still hold earlier messages of yours that never reached Claude Code: they go first.
      const messages = [...(k.next?.kind === 'owner' ? (k.next.messages ?? []) : []), ...k.inbox.splice(0)];
      run.pendingMessages = 0;
      run.autoContinues = 0;
      enqueueTurn(run, { kind: 'owner', messages });
      return { ...run };
    }
    // Working, waiting for an approval, or queued: it reads your message at the start of its next turn.
    k.inbox.push(text);
    const q = run.status === 'queued' ? queued.get(run.id) : undefined;
    if (q?.internal.segment?.kind === 'auto') {
      // The queued turn was one Dashed started by itself (a limit may hold it): it becomes your turn, and yours are never held.
      const plan: SegmentPlan = { kind: 'owner', messages: k.inbox.splice(0) };
      q.internal.segment = plan;
      k.next = plan;
      run.pendingMessages = 0;
      run.autoContinues = 0;
      run.currentStep = 'Waiting for a free slot';
      if (held.delete(run.id)) {
        // No longer held by the limit, only waiting for a slot: its Held item is let go now.
        void writeHeld();
        try {
          deps.onRelease?.({ ...run });
        } catch (err) {
          log.warn('Could not record a released run', errText(err));
        }
      }
      saveKeep();
      touch(run, true);
      pump();
      return { ...run };
    }
    run.pendingMessages = k.inbox.length;
    if (a?.paused) a.resumeAfterPause = true; // you paused it, then wrote: carry on with your message
    saveKeep();
    touch(run, true);
    return { ...run };
  }

  /** End the current turn; the session stays open (idle) until your next message or Stop. */
  async function pauseSession(runId: string): Promise<void> {
    const run = keepRun(runId);
    const a = active.get(run.id);
    if (a) {
      if (a.paused || a.stopped) return;
      a.paused = true;
      a.resumeAfterPause = false;
      for (const [needId, w] of [...waiters]) {
        if (w.runId !== run.id) continue;
        const need = needs.get(needId);
        if (need && need.status === 'pending') markNeed(need, 'denied', 'You paused the session.');
        w.resolve({ decision: 'aborted' });
      }
      a.abort.abort();
      stopDashedToolProcesses(run.id);
      await Promise.all([...a.pids].map((pid) => killTree(pid)));
      return;
    }
    if (run.status === 'queued' || run.status === 'parked') {
      const i = queue.indexOf(run.id);
      if (i >= 0) queue.splice(i, 1);
      const q = queued.get(run.id);
      queued.delete(run.id);
      const k = keepOf(run.id);
      // Your messages for that turn stay queued for your next one.
      const pending = q?.internal.segment?.kind === 'owner' ? (q.internal.segment.messages ?? []) : k.next?.kind === 'owner' ? (k.next.messages ?? []) : [];
      if (pending.length) k.inbox.unshift(...pending);
      run.pendingMessages = k.inbox.length;
      k.next = undefined; // k.first stays: a first turn that never started still does its setup later
      addStep(run, 'note', 'Paused by you');
      goIdle(run, undefined, 'Paused by you');
    }
  }

  async function decideOther(need: NeedItem, decision: Decision, note?: string): Promise<NeedItem> {
    const status: NeedStatus = decision === 'dismiss' ? 'dismissed' : decision === 'deny' || decision === 'discard' ? 'denied' : 'allowed';
    const before = { note: need.note, decidedAt: need.decidedAt };
    // Start on a Chief of Staff (or Service Desk) proposal that started nothing: the agent is gone or paused, or
    // there is no work folder. That is not recorded as allowed; the item goes back to Needs you and the person is told why.
    // So Start is announced (and reaches the audit trail as an approval) only once the run has started.
    const startsProposal = need.kind === 'dispatch' && decision === 'start' && !need.jobId;
    markNeed(need, status, note, !startsProposal);
    let notStarted: { err: unknown } | undefined;
    for (const fn of needHandlers) {
      try {
        await fn({ ...need }, decision);
      } catch (err) {
        log.warn(`A handler for a decided ${need.kind} item failed`, errText(err));
        if (startsProposal && !notStarted) notStarted = { err };
      }
    }
    if (notStarted && need.status === status) {
      need.status = 'pending';
      if (before.note === undefined) delete need.note;
      else need.note = before.note;
      if (before.decidedAt === undefined) delete need.decidedAt;
      else need.decidedAt = before.decidedAt;
      emitNeed(need);
      saveNeeds();
      const err = notStarted.err;
      const out = err instanceof HttpError ? err : new HttpError(409, `Nothing was started: ${truncate(redact(errText(err)), 300)}`);
      try {
        deps.onProposalNotStarted?.({ ...need }, out.message);
      } catch (e) {
        log.warn('Could not record a Start that started nothing', errText(e));
      }
      throw out;
    }
    if (startsProposal && !notStarted) {
      emitNeed(need);
      saveNeeds();
    }
    return { ...need };
  }

  // ---------------------------------------------------------------- structured one-shot calls

  async function structuredOnce(
    req: StructuredRequest,
    prompt: string,
    ac: AbortController = new AbortController(),
  ): Promise<{ ok: true; value: unknown; cost?: number } | { ok: false; error: string; fatal?: boolean }> {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, req.timeoutMs && req.timeoutMs > 0 ? req.timeoutMs : STRUCTURED_TIMEOUT_MS);
    timer.unref?.();
    // A timeout or a Stop is final: trying the same call again would only wait out another timeout.
    const abortedError = (): { ok: false; error: string; fatal: true } => ({ ok: false, error: timedOut ? 'it took too long to answer' : 'it was stopped', fatal: true });
    const onlyStructured: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      const ok = input.tool_name === 'StructuredOutput';
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: ok ? 'allow' : 'deny',
          permissionDecisionReason: ok ? 'Dashed: structured answer' : 'Dashed: no tools are available in this call',
        },
      };
    };
    const canUse: CanUseTool = async (toolName, input) =>
      toolName === 'StructuredOutput' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'No tools are available in this call.' };
    const options: Options = {
      abortController: ac,
      cwd: ensureDir(dataPath('scratch')),
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      permissionMode: 'default',
      env: claudeEnv(process.env, { claudeAiConnectors: false, billing: settings().billing }),
      persistSession: false,
      maxTurns: 4,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: req.system },
      outputFormat: { type: 'json_schema', schema: req.schema },
      hooks: { PreToolUse: [{ hooks: [onlyStructured], onFailure: 'block' }] },
      canUseTool: canUse,
    };
    if (req.model && req.model !== 'default') options.model = req.model;
    if (req.effort) options.effort = req.effort;

    let result: Json | undefined;
    let refused = '';
    try {
      for await (const m of queryFn({ prompt, options })) {
        if (!isRecord(m)) continue;
        if (m.type === 'system' && m.subtype === 'init') {
          const source = str(m.apiKeySource);
          if (source) claude.apiKeySource = source;
          if (str(m.claude_code_version)) claude.version = str(m.claude_code_version);
          if (refusesApiKey(source, settings().billing)) {
            refused = REFUSE_API_KEY;
            claude.state = 'error';
            claude.detail = REFUSE_API_KEY;
            ac.abort();
            break;
          }
          claude.state = 'ok';
        } else if (m.type === 'rate_limit_event') onRateLimit(m);
        else if (m.type === 'result') result = m;
      }
    } catch (err) {
      if (!refused) return ac.signal.aborted ? abortedError() : { ok: false, error: errText(err) };
    } finally {
      clearTimeout(timer);
    }
    if (refused) return { ok: false, error: refused, fatal: true };
    if (!result) return ac.signal.aborted ? abortedError() : { ok: false, error: 'no answer came back' };
    if (result.subtype !== 'success' || result.is_error === true) {
      const errors = Array.isArray(result.errors) ? result.errors.filter((e): e is string => typeof e === 'string') : [];
      return { ok: false, error: errors.join('; ') || str(result.result) || RESULT_ERRORS[str(result.subtype)] || 'the call ended with an error' };
    }
    const value = result.structured_output;
    const problem = schemaProblem(req.schema, value);
    if (problem) return { ok: false, error: problem };
    return { ok: true, value, cost: num(result.total_cost_usd) };
  }

  function schemaProblem(schema: Record<string, unknown>, value: unknown): string | null {
    if (value === undefined || value === null) return 'the answer was empty';
    if (schema.type === 'object' || isRecord(schema.properties)) {
      if (!isRecord(value)) return 'the answer was not a JSON object';
      const required = Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string') : [];
      const missing = required.filter((k) => value[k] === undefined || value[k] === null);
      if (missing.length) return `it left out ${missing.join(', ')}`;
    }
    return null;
  }

  function summaryOf(value: unknown): string {
    if (isRecord(value)) {
      for (const k of ['headline', 'summary', 'message', 'answer', 'title', 'reason']) {
        if (typeof value[k] === 'string' && value[k]) return truncate(redact(value[k] as string), 600);
      }
    }
    try {
      return truncate(redact(JSON.stringify(value)), 600);
    } catch {
      return 'Answer ready.';
    }
  }

  function beginStructuredRun(agent: AgentDef, req: StructuredRequest): Run {
    const id = newId('run');
    const run: Run = {
      id,
      agentId: agent.id,
      title: truncate(redact(req.title?.trim() || 'Thinking it through'), 120),
      prompt: truncate(redact(req.prompt), 4000),
      origin: req.origin ?? 'manual',
      // A thinking run for the Chief, the request desk, a chain or a schedule reads text Dashed did not get from you.
      ...(UNTRUSTED_ORIGINS.includes(req.origin ?? 'manual') ? { untrustedInput: true } : {}),
      status: 'working',
      ...(req.taskId ? { taskId: req.taskId } : {}),
      folder: rootsNow()[0] ?? PROJECT_DIR,
      outputDir: path.join(OUTPUTS_DIR, id),
      createdAt: nowIso(),
      startedAt: nowIso(),
      model: req.model,
      pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' },
      skillsUsed: [],
      stepCount: 0,
      files: [],
      currentStep: 'Thinking it through',
    };
    runs.set(id, run);
    touch(run, true);
    addStep(run, 'note', 'Thinking it through');
    return run;
  }

  function endStructuredRun(run: Run, ok: boolean, summary?: string, cost?: number, error?: string): void {
    if (run.status === 'stopped') return; // the owner stopped it: that is the final state
    if (ok) addStep(run, 'result', 'Answer ready', { ok: true, ...(summary ? { detail: summary } : {}) });
    else addStep(run, 'error', 'Could not get a usable answer', { ok: false, ...(error ? { detail: error } : {}) });
    run.status = ok ? 'done' : 'failed';
    run.endedAt = nowIso();
    run.durationMs = Date.parse(run.endedAt) - Date.parse(run.startedAt ?? run.createdAt);
    run.currentStep = undefined;
    if (cost !== undefined) run.costUsd = cost;
    if (summary) run.summary = summary;
    if (error) run.error = truncate(redact(error), 2000);
    touch(run, true);
  }

  // ---------------------------------------------------------------- the Runner

  const runner: Runner = {
    kick(): void {
      pump();
    },
    start(input: StartRunInput): Promise<Run> {
      const internal: Internal = input.resumeSessionId ? { resume: input.resumeSessionId, forkSession: true } : {};
      return startInternal(input, internal);
    },

    finishResting(runId: string, note: string): boolean {
      const run = runs.get(runId);
      if (!run || !run.keepWorking || active.has(runId) || (run.status !== 'idle' && run.status !== 'parked')) return false;
      run.status = 'done';
      run.error = undefined;
      run.endedAt = nowIso();
      if (!run.durationMs && run.startedAt) run.durationMs = Date.parse(run.endedAt) - Date.parse(run.startedAt);
      run.currentStep = undefined;
      endKeep(run);
      addStep(run, 'note', 'Finished', { detail: note });
      touch(run, true);
      pump();
      return true;
    },

    async stop(runId: string, reason?: string): Promise<void> {
      const run = runs.get(runId);
      if (!run) throw new HttpError(404, 'No such run');
      if (!OPEN_RUN_STATUSES.includes(run.status)) return;
      const why = reason?.trim() || 'Stopped';
      const a = active.get(runId);
      if (!a) {
        structuredAborts.get(runId)?.abort(); // a structured run has no queue entry: stop its model call
        const i = queue.indexOf(runId);
        if (i >= 0) queue.splice(i, 1);
        queued.delete(runId);
        if (held.delete(runId)) void writeHeld();
        run.status = 'stopped';
        run.error = truncate(redact(why), 500);
        run.endedAt = nowIso();
        run.currentStep = undefined;
        if (run.keepWorking) {
          // Stop is the only way you end a keep-working session, also when it is idle or parked.
          endKeep(run);
          addStep(run, 'note', 'Stopped', { detail: why });
          if (run.worktree) await offerDiff(run);
        }
        touch(run, true);
        notifyFinished(run);
        pump();
        return;
      }
      a.stopped = true;
      a.stopReason = why;
      if (run.keepWorking) {
        const k = keep.get(runId);
        if (k) k.inbox.length = 0;
        run.pendingMessages = 0;
      }
      for (const [needId, w] of [...waiters]) {
        if (w.runId !== runId) continue;
        const need = needs.get(needId);
        if (need && need.status === 'pending') markNeed(need, 'denied', 'The run was stopped.');
        w.resolve({ decision: 'deny', note: 'The run was stopped.' });
      }
      a.abort.abort();
      stopDashedToolProcesses(runId);
      await Promise.all([...a.pids].map((pid) => killTree(pid)));
      run.status = 'stopped';
      run.error = truncate(redact(why), 500);
      run.endedAt = nowIso();
      run.currentStep = undefined;
      addStep(run, 'note', 'Stopped', { detail: why });
      touch(run, true);
      pump();
    },

    async followUp(runId: string, text: string, attachments?: string[]): Promise<Run> {
      const parent = runs.get(runId);
      if (!parent) throw new HttpError(404, 'No such run');
      if (ACTIVE_STATUSES.includes(parent.status)) {
        throw new HttpError(409, 'That run is still going. Wait for it to finish, or stop it, before you ask a follow-up.');
      }
      if (OPEN_RUN_STATUSES.includes(parent.status)) {
        throw new HttpError(409, 'That session is still open. Send it a message instead of a follow-up.');
      }
      if (!registry.get(parent.agentId)) throw new HttpError(404, 'No such agent');
      const internal: Internal = {};
      if (parent.sessionId) internal.resume = parent.sessionId;
      if (parent.attachments?.length) internal.inheritAttachments = { items: parent.attachments, dir: parent.outputDir };
      if (parent.summary) internal.fallbackContext = `The earlier run's answer:\n${parent.summary}`;
      const meta = wtMeta[parent.id];
      if (meta && !meta.removed && !meta.applied && !meta.movedTo && exists(meta.worktree)) {
        internal.reuseWorktree = { ...meta };
      } else if (meta?.applied && meta.branch) {
        internal.startPoint = meta.branch;
      }
      const child = await startInternal(
        {
          agentId: parent.agentId,
          prompt: text,
          title: truncate(`Follow-up: ${parent.title}`, 120),
          origin: parent.origin === 'session' ? 'session' : 'manual',
          ...(parent.taskId ? { taskId: parent.taskId } : {}),
          folder: parent.folder,
          parentRunId: parent.id,
          keepWorking: false, // a follow-up behaves as before: one answer, then done
          goalFromOwner: true, // you typed the follow-up yourself
          ...(parent.untrustedInput ? { untrustedInput: true } : {}), // the earlier untrusted text is still in the conversation
          ...(attachments ? { attachments } : {}),
        },
        internal,
        { ...parent.pick },
      );
      if (internal.reuseWorktree && meta) {
        meta.movedTo = child.id;
        saveMeta();
        for (const n of needs.values()) {
          if (n.runId === parent.id && n.kind === 'diff' && n.status === 'pending') markNeed(n, 'dismissed', 'Continued in a follow-up run, which will show all the changes together.');
        }
      }
      return child;
    },

    send(runId: string, text: string, attachments?: string[]): Promise<Run> {
      return sendMessage(runId, text, attachments);
    },

    pause(runId: string): Promise<void> {
      return pauseSession(runId);
    },

    startAnyway(runId: string): boolean {
      const q = queued.get(runId);
      const run = runs.get(runId);
      if (!q || !run || run.status !== 'queued') return false;
      q.input.overrideLimit = true;
      pump();
      return true;
    },

    async decide(needId: string, decision: Decision, note?: string): Promise<NeedItem> {
      const need = needs.get(needId);
      if (!need) throw new HttpError(404, 'No such item');
      // Checked first: while a Start waits for its run the item already reads allowed, but nothing else may decide it.
      if (deciding.has(needId)) throw new HttpError(409, 'Dashed is already working on this item.');
      if (need.status !== 'pending') return { ...need };
      if (typeof note !== 'string') note = undefined;
      deciding.add(needId);
      try {
        if (need.kind === 'tool') return await decideTool(need, decision, note);
        if (need.kind === 'diff') return await decideDiff(need, decision, note);
        if (need.kind === 'reply') return await decideReply(need, decision, note);
        return await decideOther(need, decision, note);
      } finally {
        deciding.delete(needId);
      }
    },

    get(runId: string): Run | undefined {
      const run = runs.get(runId);
      return run ? { ...run } : undefined;
    },

    list(): Run[] {
      return sortedRuns().map((r) => ({ ...r }));
    },

    needs(): NeedItem[] {
      return [...needs.values()].map((n) => ({ ...n }));
    },

    snooze(needId: string, until: unknown): NeedItem {
      const need = needs.get(needId);
      if (!need) throw new HttpError(404, 'No such item');
      if (need.status !== 'pending') throw new HttpError(409, 'This item is already decided.');
      const checked = checkSnooze(until, Date.now());
      if (!checked.ok) throw new HttpError(400, checked.error);
      if (checked.until) need.snoozedUntil = checked.until;
      else delete need.snoozedUntil;
      emitNeed(need);
      saveNeeds();
      return { ...need };
    },

    raiseNeed(fields: Omit<NeedItem, 'id' | 'createdAt' | 'status'>): NeedItem {
      return { ...createNeed({ ...fields, title: truncate(redact(fields.title), 300), reason: redact(fields.reason ?? '') }) };
    },

    onNeedDecided(fn: (need: NeedItem, decision: Decision) => void | Promise<void>): void {
      needHandlers.push(fn);
    },

    async steps(runId: string): Promise<RunStep[]> {
      if (!runs.has(runId) || !/^[A-Za-z0-9._-]+$/.test(runId)) return [];
      return store.readLines<RunStep>(`runs/${runId}.jsonl`);
    },

    async diff(runId: string): Promise<string> {
      const run = runs.get(runId);
      if (!run?.worktree) return '';
      const meta = wtMeta[runId];
      try {
        if (exists(run.worktree) && !meta?.removed) return (await worktreeDiff(run.worktree, meta?.base)).text;
        if (meta?.applied && meta.base && meta.repoTop && exists(meta.repoTop)) return (await branchDiff(meta.repoTop, meta.base, meta.branch)).text;
      } catch (err) {
        log.warn(`Could not read the diff of run ${runId}`, errText(err));
      }
      return '';
    },

    onFinished(fn: (run: Run) => void): void {
      finishedHandlers.push(fn);
    },

    async structured<T>(req: StructuredRequest): Promise<{ value: T; run?: Run }> {
      // Work Dashed starts by itself (the morning briefing, the request desk) is held by a limit like any other automated start.
      if (deps.startGate && !req.limitChecked && req.origin && AUTOMATED_ORIGINS.includes(req.origin)) {
        let gate: ReturnType<NonNullable<RunnerDeps['startGate']>> | undefined;
        try {
          gate = deps.startGate({ agentId: req.asAgent ?? '', prompt: '', origin: req.origin });
        } catch (err) {
          log.warn('The limit check failed, so the call was not held', errText(err));
        }
        if (gate && !gate.ok) throw Object.assign(new Error(`Held: ${gate.reason}`), { held: true as const, until: gate.until });
      }
      const agent = req.asAgent ? registry.get(req.asAgent) : undefined;
      const run = agent ? beginStructuredRun(agent, req) : undefined;
      const abort = new AbortController();
      if (run) structuredAborts.set(run.id, abort);
      let lastError = '';
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          if (abort.signal.aborted) {
            lastError = 'it was stopped';
            break;
          }
          const prompt =
            attempt === 0 ? req.prompt : `${req.prompt}\n\nYour previous answer could not be used because ${lastError}. Answer again and follow the JSON schema exactly.`;
          const out = await structuredOnce(req, prompt, abort);
          if (out.ok) {
            if (run) {
              endStructuredRun(run, true, summaryOf(out.value), out.cost);
              structuredAborts.delete(run.id);
            }
            return { value: out.value as T, ...(run ? { run: { ...run } } : {}) };
          }
          lastError = out.error;
          if (out.fatal) break;
        }
      } catch (err) {
        lastError = errText(err);
      }
      if (run) {
        endStructuredRun(run, false, undefined, undefined, lastError);
        structuredAborts.delete(run.id);
      }
      throw new Error(`Claude did not return a usable answer: ${redact(lastError)}`);
    },

    claudeStatus(): IntegrationStatus['claude'] {
      return { ...claude, ...(claude.rateLimit ? { rateLimit: { ...claude.rateLimit } } : {}), ...(claude.usage ? { usage: { ...claude.usage } } : {}) };
    },

    applyUsage(reading: UsageReading): void {
      const prev = claude.usage ?? {};
      const note = noteFor(reading);
      if (reading.kind === 'reading') {
        claude.limits = mergeUsageReading(claude.limits, reading);
        saveLimits();
      }
      claude.usage = {
        checkedAt: reading.at,
        ...(reading.kind === 'reading' ? { readAt: reading.at } : prev.readAt ? { readAt: prev.readAt } : {}),
        available: reading.kind !== 'not_available',
        ...(note ? { note } : {}),
        // Per-model windows: replaced by each full reading, kept (as last seen) otherwise.
        ...(reading.kind === 'reading' ? (reading.models.length ? { models: reading.models } : {}) : prev.models ? { models: prev.models } : {}),
      };
      store.write('claude-usage', claude.usage).catch(() => undefined);
    },

    liveUsageCall(): UsageCall | undefined {
      // Only a turn that has had a model answer: before that, its process knows no more than a fresh probe.
      for (const a of active.values()) {
        if (!a.usageReady || a.stopped || a.interrupted || a.refused) continue;
        const call = usageCallOn(a.query);
        if (call) return call;
      }
      return undefined;
    },

    onTurnEnded(fn: () => void): void {
      turnEndedHandlers.push(fn);
    },

    onLiveUsage(fn: (call: UsageCall) => void): void {
      liveUsageHandlers.push(fn);
    },

    async recover(): Promise<void> {
      const t = nowIso();
      const interrupted = new Set<string>();
      // No turn starts until recovery is over: a parked session that resumed during the leftover-process checks below
      // would be skipped by them, and its own leftover Claude Code process would keep running next to it.
      holdPump = true;
      try {
        for (const run of runs.values()) {
          if (!run.keepWorking || !OPEN_RUN_STATUSES.includes(run.status) || active.has(run.id) || queued.has(run.id)) continue;
          recoverKeep(run);
        }
        for (const run of runs.values()) {
          if (run.keepWorking || !ACTIVE_STATUSES.includes(run.status) || active.has(run.id)) continue;
          const saved = heldSaved[run.id];
          const gone = !!saved && run.status === 'queued' && !registry.get(run.agentId);
          if (saved && run.status === 'queued' && !gone) {
            // A limit was holding this run when Dashed stopped: it waits again, and the Held item (still in Needs you) is reused.
            queued.set(run.id, { input: saved.input, internal: saved.internal });
            held.set(run.id, run.currentStep?.replace(/^Held: /, '') ?? 'a limit applies');
            if (!queue.includes(run.id)) queue.push(run.id);
            continue;
          }
          run.status = 'interrupted';
          run.error = gone ? 'This agent no longer exists, so the held run was dropped.' : 'Dashed restarted while this was running';
          run.endedAt = run.endedAt ?? t;
          run.currentStep = undefined;
          interrupted.add(run.id);
          const i = queue.indexOf(run.id);
          if (i >= 0) queue.splice(i, 1);
          queued.delete(run.id);
          if (gone) {
            // The Held item in Needs you is settled with a note, and the audit trail says what was dropped, before the run's own event goes out.
            try {
              deps.onDropHeld?.({ ...run });
            } catch (err) {
              log.warn('Could not record a dropped held run', errText(err));
            }
          }
          emitRun(run);
          // Whoever was waiting for this run (a task result, a schedule) hears that it ended, so nothing stays on "started".
          notifyFinished(run);
        }
        for (const need of needs.values()) {
          if (need.status !== 'pending') continue;
          const orphanTool = need.kind === 'tool' && !waiters.has(need.id);
          const ofInterrupted = !!need.runId && interrupted.has(need.runId) && (need.kind === 'tool' || need.kind === 'diff');
          if (orphanTool || ofInterrupted) markNeed(need, 'expired', 'Dashed restarted before this was answered.');
        }
        const activePids = new Set([...active.values()].flatMap((a) => [...a.pids]));
        for (const [runId, list] of Object.entries(pidStore)) {
          if (active.has(runId)) continue;
          for (const pid of list) {
            if (activePids.has(pid)) continue;
            if (await isOurLeftoverProcess(pid)) {
              log.warn(`Stopping a Claude Code process left over from run ${runId} (PID ${pid})`);
              await killTree(pid);
            }
          }
          delete pidStore[runId];
        }
        // Everything recorded is now settled; only processes of runs that are active right now stay.
        pidStarts = Object.fromEntries(Object.entries(pidStarts).filter(([pid]) => activePids.has(Number(pid))));
        await savePids();
        await writeRuns();
        await writeNeeds();
        await writeKeep();
      } finally {
        holdPump = false;
      }
      pump();
    },

    async shutdown(): Promise<void> {
      shuttingDown = true;
      if (pauseTimer) clearTimeout(pauseTimer);
      for (const id of [...parkTimers.keys()]) clearParkTimer(id);
      const waits: Promise<void>[] = [];
      for (const a of active.values()) {
        const run = runs.get(a.runId);
        if (run?.keepWorking) {
          // A keep-working session is parked, not interrupted: it carries on after Dashed starts again.
          run.status = 'parked';
          run.parkReason = 'restart';
          run.parkedUntil = new Date(Date.now() + timing.restartDelayMs).toISOString();
          run.currentStep = 'Parked: Dashed was closed, carries on when it starts again';
          const k = keepOf(run.id);
          if (k.next?.kind !== 'owner') k.next = { kind: 'restart' }; // your messages not yet started go first
          emitRun(run);
        }
        a.interrupted = true;
        a.stopped = true;
        a.stopReason = 'Dashed was closed while this was running';
        for (const w of [...waiters.values()]) if (w.runId === a.runId) w.resolve({ decision: 'aborted' });
        a.abort.abort();
        stopDashedToolProcesses(a.runId);
        for (const pid of a.pids) waits.push(killTree(pid));
        waits.push(a.done);
      }
      for (const id of [...queue]) {
        const run = runs.get(id);
        if (run && run.status === 'queued' && !run.keepWorking && !held.has(id)) {
          run.status = 'interrupted';
          run.error = 'Dashed was closed before this started';
          run.endedAt = nowIso();
          emitRun(run);
        }
      }
      await writeHeld(); // before the queue is cleared: held runs wait through the restart
      queue.length = 0;
      queued.clear();
      if (waits.length) await Promise.race([Promise.allSettled(waits), sleep(4000)]);
      if (runsTimer) clearTimeout(runsTimer);
      await writeRuns();
      await writeNeeds();
      await savePids();
      await writeKeep(); // queued keep sessions keep their first or next turn, and are queued again after the restart
    },
  };

  return runner;
};
