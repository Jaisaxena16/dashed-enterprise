// The Claude plan usage card's source: the 5-hour and weekly windows with exact
// percentages, read from Claude Code's own /usage data instead of waiting for a rate_limit_event during a run.
//
// How: the SDK's experimental usage control call (Query.usage_EXPERIMENTAL_...). Claude Code answers it through its own
// sign-in, so Dashed never touches a token: from the claude.ai usage endpoint, or, when that endpoint is busy (it often
// answers "too many requests"), from the rate-limit headers of the process's latest model response. Two ways to ask:
// - a live run's own Claude Code process, once its turn has had a model answer (exact figures from that answer's
//   headers, no extra process and no extra model request);
// - otherwise a short-lived probe process whose prompt stream never yields, so no turn and no model request ever
//   starts (measured: session cost 0, API time 0, no model used); it is closed and its PID watched until it exits.
// The call is experimental, so every answer is checked: anything unexpected falls back to the readings runs already
// reported, with a note saying so.
//
// Refresh: on start, every 5 minutes while a browser is connected, every 15 minutes otherwise, during a run's turn
// (once it has a model answer, at most once a minute), after a run's turn ends (skipped when a reading is under a minute
// old; after a "busy" answer, not again for 5 minutes), and from the card's button (once per 30 s). Never two at once,
// and each gives up after 20 s.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { Options, SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeLimitState, ClaudeLimitWindow, ClaudeUsageInfo } from '../shared/types.ts';
import type { Logger } from './contracts.ts';
import { claudeEnv } from './agents/sdk-env.ts';

// ---------------------------------------------------------------- parsing (pure)

/** The windows Dashed keeps from the usage answer (the same keys rate_limit_event uses). */
export const USAGE_WINDOWS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'] as const satisfies readonly ClaudeLimitWindow[];
type UsageWindowKey = (typeof USAGE_WINDOWS)[number];

export interface UsageWindowReading {
  utilization: number;
  resetsAt?: string;
}

/** What one ask produced, in Dashed's words. `at` is when the answer arrived. */
export type UsageReading =
  | { kind: 'reading'; at: string; windows: Partial<Record<UsageWindowKey, UsageWindowReading>>; models: { name: string; utilization: number; resetsAt?: string }[]; subscription?: string }
  /** Plan limits do not apply to this sign-in (API key, cloud provider, or a sign-in without the profile permission). */
  | { kind: 'not_available'; at: string; subscription?: string }
  /** Plan limits apply, but the usage service gave no numbers this time (usually busy: it answers "too many requests"). */
  | { kind: 'no_data'; at: string }
  /** The answer was not in the shape Dashed knows (the call is experimental). */
  | { kind: 'unknown_shape'; at: string; detail: string }
  /** Asking failed (timeout, Claude Code would not start, the call is gone). */
  | { kind: 'failed'; at: string; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function isoOrUndefined(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

function percent(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.min(100, Math.max(0, v));
}

/**
 * Turn the SDK's usage answer into a reading. Windows that are null, or have a null percent, are left out (unknown,
 * not zero). A window of an unexpected shape makes the whole answer `unknown_shape`, so nothing half-read is shown.
 */
export function parseUsageResponse(raw: unknown, at: string): UsageReading {
  if (!isObj(raw)) return { kind: 'unknown_shape', at, detail: 'the answer was not an object' };
  if (typeof raw.rate_limits_available !== 'boolean') return { kind: 'unknown_shape', at, detail: 'rate_limits_available is missing' };
  const subscription = typeof raw.subscription_type === 'string' && raw.subscription_type ? raw.subscription_type : undefined;
  if (!raw.rate_limits_available) return { kind: 'not_available', at, ...(subscription ? { subscription } : {}) };
  const rl = raw.rate_limits;
  if (rl === null || rl === undefined) return { kind: 'no_data', at };
  if (!isObj(rl)) return { kind: 'unknown_shape', at, detail: 'rate_limits is not an object' };
  const windows: Partial<Record<UsageWindowKey, UsageWindowReading>> = {};
  for (const key of USAGE_WINDOWS) {
    const w = rl[key];
    if (w === null || w === undefined) continue;
    if (!isObj(w) || !('utilization' in w)) return { kind: 'unknown_shape', at, detail: `${key} is not a usage window` };
    if (w.utilization === null) continue;
    const pct = percent(w.utilization);
    if (pct === undefined) return { kind: 'unknown_shape', at, detail: `${key} has no numeric percent` };
    const resetsAt = isoOrUndefined(w.resets_at);
    windows[key] = { utilization: pct, ...(resetsAt ? { resetsAt } : {}) };
  }
  const models: { name: string; utilization: number; resetsAt?: string }[] = [];
  if (Array.isArray(rl.model_scoped)) {
    for (const m of rl.model_scoped) {
      if (!isObj(m) || typeof m.display_name !== 'string' || !m.display_name.trim()) continue;
      const pct = percent(m.utilization);
      if (pct === undefined) continue;
      const resetsAt = isoOrUndefined(m.resets_at);
      models.push({ name: m.display_name.trim().slice(0, 40), utilization: pct, ...(resetsAt ? { resetsAt } : {}) });
    }
  }
  if (!windows.five_hour && !windows.seven_day) return { kind: 'no_data', at };
  return { kind: 'reading', at, windows, models: models.slice(0, 6), ...(subscription ? { subscription } : {}) };
}

// ---------------------------------------------------------------- merging (pure)

type Limits = Partial<Record<ClaudeLimitWindow, ClaudeLimitState>>;

const statusFor = (pct: number): ClaudeLimitState['status'] => (pct >= 100 ? 'rejected' : 'allowed');

/** A usage reading merged into the limits: per window, the newer of the two wins. Windows it did not report stay. */
export function mergeUsageReading(limits: Limits | undefined, reading: Extract<UsageReading, { kind: 'reading' }>): Limits {
  const out: Limits = { ...(limits ?? {}) };
  const at = Date.parse(reading.at);
  for (const key of USAGE_WINDOWS) {
    const w = reading.windows[key];
    if (!w) continue;
    const prev = out[key];
    if (prev && Date.parse(prev.at) > at) continue; // a newer rate_limit_event already
    out[key] = { status: statusFor(w.utilization), utilization: w.utilization, ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}), at: reading.at, source: 'usage' };
  }
  return out;
}

/**
 * A rate_limit_event merged in (the newest wins). Claude Code sends a percent only near the threshold, so an event
 * without one keeps the percent already known for the same window (same reset time): it says nothing new about it.
 */
export function mergeLimitEvent(limits: Limits | undefined, type: ClaudeLimitWindow, ev: { status: ClaudeLimitState['status']; utilization?: number; resetsAt?: string; at: string }): Limits {
  const prev = limits?.[type];
  if (prev && Date.parse(prev.at) > Date.parse(ev.at)) return { ...(limits ?? {}) };
  const keepPct = ev.utilization === undefined && prev?.utilization !== undefined && !!prev.resetsAt && prev.resetsAt === ev.resetsAt && ev.status !== 'rejected';
  const utilization = ev.utilization ?? (keepPct ? prev!.utilization : undefined);
  return {
    ...(limits ?? {}),
    [type]: { status: ev.status, ...(utilization !== undefined ? { utilization } : {}), ...(ev.resetsAt ? { resetsAt: ev.resetsAt } : {}), at: ev.at, source: 'event' },
  };
}

/** The note the card shows for an answer that was not a full reading. Plain words, never a guess. */
export function noteFor(reading: UsageReading): string | undefined {
  switch (reading.kind) {
    case 'reading':
      return undefined;
    case 'not_available':
      return 'Plan limits do not apply to the way Claude Code is signed in here (an API key, a cloud provider, or a sign-in without the profile permission). Sign in to Claude Code with your Claude subscription to see them.';
    case 'no_data':
      return "Claude's usage service is busy and did not give numbers just now, so these are from the last reading. They refresh during every agent run.";
    case 'unknown_shape':
      return 'Claude Code answered in a form Dashed does not know yet. Showing what runs reported.';
    case 'failed':
      return `Could not ask Claude Code for usage (${reading.error}). Showing the last reading.`;
  }
}

// ---------------------------------------------------------------- fetching (real SDK)

/** Asks one Claude Code process for its /usage data. Resolves with the raw answer. */
export type UsageCall = () => Promise<unknown>;
export type UsageFetcher = (signal: AbortSignal) => Promise<{ raw: unknown; via: 'live-run' | 'probe' }>;

const USAGE_METHOD = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET';

/** The usage call on a live SDK Query, when it has one (the method is experimental and may disappear). */
export function usageCallOn(q: unknown): UsageCall | undefined {
  if (!q || typeof q !== 'object') return undefined;
  const fn = (q as Record<string, unknown>)[USAGE_METHOD];
  if (typeof fn !== 'function') return undefined;
  return () => (fn as (o: { skipBehaviors: boolean }) => Promise<unknown>).call(q, { skipBehaviors: true });
}

/**
 * The real fetcher: a live run's own Claude Code process first (no new process, and it can answer from the run's
 * latest response headers when the usage service is busy), else a probe process that never receives a message.
 */
export function createSdkUsageFetcher(deps: { log: Logger; cwd: () => string; live?: () => UsageCall | undefined }): UsageFetcher {
  return async (signal) => {
    const live = deps.live?.();
    if (live) {
      try {
        return { raw: await live(), via: 'live-run' };
      } catch (err) {
        deps.log.info(`Usage from the live run failed, asking a short probe instead: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { raw: await probeUsage(deps.cwd(), signal), via: 'probe' };
  };
}

/** One Claude Code process, Dashed's safe options, no message ever sent: asks for usage, then closes and waits for exit. */
async function probeUsage(cwd: string, signal: AbortSignal): Promise<unknown> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The prompt stream never yields: Claude Code starts, answers control requests, and never begins a turn.
  async function* never(): AsyncGenerator<never> {
    await hold;
  }
  const children: ChildProcess[] = [];
  const options: Options = {
    abortController: ac,
    cwd,
    tools: [],
    settingSources: [],
    settings: { disableAllHooks: true },
    strictMcpConfig: true,
    mcpServers: {},
    permissionMode: 'default',
    env: claudeEnv(),
    persistSession: false,
    maxTurns: 1,
    stderr: () => undefined,
    spawnClaudeCodeProcess: (o: SpawnOptions): SpawnedProcess => {
      if (/\.(cmd|bat)$/i.test(o.command)) throw new Error('Dashed does not start Claude Code through a .cmd or .bat file.');
      const child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, signal: o.signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      child.on('error', () => undefined);
      child.stderr?.on('data', () => undefined);
      child.stderr?.on('error', () => undefined);
      children.push(child);
      return child;
    },
  };
  const q = sdk.query({ prompt: never(), options });
  // Drain the message stream so the SDK never blocks; nothing should arrive but control traffic.
  const drained = (async () => {
    try {
      for await (const m of q) {
        if (m.type === 'assistant' || m.type === 'result') ac.abort(); // a turn must never start here
      }
    } catch {
      /* closed */
    }
  })();
  try {
    const init = await q.initializationResult();
    const source = init?.account?.apiKeySource;
    if (source && source !== 'none') {
      // Not the subscription login: plan limits do not apply, and nothing else is asked of this process.
      return { rate_limits_available: false, rate_limits: null, subscription_type: null };
    }
    const call = usageCallOn(q);
    if (!call) throw new Error('this Claude Code has no usage call');
    return await call();
  } finally {
    signal.removeEventListener('abort', onAbort);
    release();
    try {
      q.close();
    } catch {
      /* already closed */
    }
    await Promise.race([drained, new Promise((r) => setTimeout(r, 2000))]);
    await Promise.all(children.map((c) => waitForExit(c, 3000)));
  }
}

/** Resolves once the process has exited; kills it if it has not after `ms`. */
function waitForExit(child: ChildProcess, ms: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* gone */
      }
      resolve();
    }, ms);
    timer.unref?.();
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// ---------------------------------------------------------------- the refresher (scheduling, no SDK)

export interface UsageTiming {
  /** Between refreshes while a browser is connected (default 5 min). */
  connectedMs: number;
  /** Between refreshes with no browser (default 15 min). */
  idleMs: number;
  /** The refresh button, at most this often (default 30 s). */
  manualMs: number;
  /** A run's end refreshes at most this often (default 60 s). */
  afterRunMs: number;
  /** After a busy (no numbers) or failed answer, automatic refreshes wait this long (default 5 min). */
  backoffMs: number;
  /** Give up on one ask after this long (default 20 s). */
  timeoutMs: number;
  /** How often the schedule is checked (default 30 s). */
  tickMs: number;
}

export const DEFAULT_USAGE_TIMING: UsageTiming = {
  connectedMs: 5 * 60_000,
  idleMs: 15 * 60_000,
  manualMs: 30_000,
  afterRunMs: 60_000,
  backoffMs: 5 * 60_000,
  timeoutMs: 20_000,
  tickMs: 30_000,
};

export type RefreshReason = 'start' | 'schedule' | 'run-ended' | 'live-run' | 'button';
export type ManualResult = { ok: true; reading: UsageReading } | { ok: false; why: string; retryInMs: number };

export interface UsageRefresher {
  start(): void;
  stop(): void;
  /** A run's turn ended: refresh soon (coalesced; skipped when a full reading is under a minute old). */
  runEnded(): void;
  /**
   * A run's turn has had its first model answer, so its Claude Code process holds the plan's figures from that
   * answer's headers: ask that process now (at most once a minute). This is what gives numbers while the usage service
   * is busy (it answers "too many requests").
   */
  liveTurn(call: UsageCall): void;
  /** The card's button: refreshes now, or says when it can. Never starts a second ask while one is running. */
  manual(): Promise<ManualResult>;
  /** For the card: refreshing now, and when the button works again. */
  info(): Pick<ClaudeUsageInfo, 'refreshing' | 'nextManualAt'>;
  /** The schedule check (exported for tests). */
  tick(): void;
}

export interface UsageRefresherDeps {
  fetch: UsageFetcher;
  /** Hand the reading to the runner (merge into claude.limits, persist, broadcast). */
  apply: (reading: UsageReading, via?: 'live-run' | 'probe') => void;
  /** Browsers connected to the event stream right now. */
  clients: () => number;
  log: Logger;
  timing?: Partial<UsageTiming>;
  now?: () => number;
  /** Called when refreshing starts or ends, so the card can show it. */
  onChange?: () => void;
}

export function createUsageRefresher(deps: UsageRefresherDeps): UsageRefresher {
  const t: UsageTiming = { ...DEFAULT_USAGE_TIMING, ...(deps.timing ?? {}) };
  const now = deps.now ?? Date.now;
  let inFlight: Promise<UsageReading> | null = null;
  let lastEnd = 0; // when the last ask finished (0: never)
  let lastGood = Number.NEGATIVE_INFINITY; // when the last full reading arrived
  let lastManual = Number.NEGATIVE_INFINITY;
  let holdUntil = 0; // automatic refreshes wait until then (after a busy or failed answer)
  let pendingAfterRun = false;
  let ticker: NodeJS.Timeout | undefined;
  let running = false;

  function refresh(reason: RefreshReason, fetch: UsageFetcher = deps.fetch): Promise<UsageReading> {
    if (inFlight) return inFlight;
    const ac = new AbortController();
    const started = now();
    const job = (async (): Promise<UsageReading> => {
      let timer: NodeJS.Timeout | undefined;
      let via: 'live-run' | 'probe' | undefined;
      let reading: UsageReading;
      try {
        const res = await Promise.race([
          fetch(ac.signal),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              ac.abort();
              reject(new Error(`no answer in ${Math.round(t.timeoutMs / 1000)} s`));
            }, t.timeoutMs);
            timer.unref?.();
          }),
        ]);
        via = res.via;
        reading = parseUsageResponse(res.raw, new Date(now()).toISOString());
      } catch (err) {
        reading = { kind: 'failed', at: new Date(now()).toISOString(), error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (timer) clearTimeout(timer);
      }
      lastEnd = now();
      holdUntil = reading.kind === 'reading' || reading.kind === 'not_available' ? 0 : lastEnd + t.backoffMs;
      if (reading.kind === 'reading') {
        lastGood = lastEnd;
        pendingAfterRun = false; // fresh numbers: the run-end ask waiting for its minute is not needed
      }
      if (reading.kind !== 'reading') deps.log.info(`Claude usage (${reason}, ${Math.round((lastEnd - started) / 100) / 10} s): ${reading.kind}${reading.kind === 'failed' ? ` (${reading.error})` : ''}`);
      try {
        deps.apply(reading, via);
      } catch (err) {
        deps.log.warn('Could not apply the Claude usage reading', err instanceof Error ? err.message : String(err));
      }
      return reading;
    })().finally(() => {
      inFlight = null;
      deps.onChange?.();
    });
    inFlight = job;
    deps.onChange?.();
    return job;
  }

  function interval(): number {
    return deps.clients() > 0 ? t.connectedMs : t.idleMs;
  }

  function tick(): void {
    if (inFlight) return;
    const n = now();
    if (pendingAfterRun && n - lastEnd >= t.afterRunMs && n >= holdUntil) {
      pendingAfterRun = false;
      void refresh('run-ended');
      return;
    }
    if (lastEnd === 0 || n - lastEnd >= interval()) {
      // The regular schedule runs also after a busy answer: its interval is at least the backoff.
      void refresh('schedule');
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      void refresh('start');
      ticker = setInterval(tick, t.tickMs);
      ticker.unref?.();
    },
    stop() {
      running = false;
      if (ticker) clearInterval(ticker);
      ticker = undefined;
    },
    runEnded() {
      const n = now();
      if (n - lastGood < t.afterRunMs) return; // a full reading under a minute old (often from that very run)
      if (!inFlight && n - lastEnd >= t.afterRunMs && n >= holdUntil) {
        void refresh('run-ended');
        return;
      }
      pendingAfterRun = true; // picked up by the next tick once the minute (or the backoff) has passed
    },
    liveTurn(call: UsageCall) {
      if (inFlight || now() - lastGood < t.afterRunMs) return;
      // Not held back by a busy answer: the run's own process answers from its latest response, not the busy service.
      void refresh('live-run', async (signal) => {
        try {
          return { raw: await call(), via: 'live-run' };
        } catch {
          return deps.fetch(signal); // the turn ended under us: the usual way
        }
      });
    },
    async manual(): Promise<ManualResult> {
      const n = now();
      const wait = lastManual + t.manualMs - n;
      if (wait > 0) return { ok: false, why: `Refreshed a moment ago. Try again in ${Math.ceil(wait / 1000)} s.`, retryInMs: wait };
      lastManual = n;
      deps.onChange?.();
      return { ok: true, reading: await refresh('button') };
    },
    info() {
      const next = lastManual + t.manualMs;
      return { refreshing: !!inFlight, ...(Number.isFinite(next) && next > now() ? { nextManualAt: new Date(next).toISOString() } : {}) };
    },
    tick,
  };
}
