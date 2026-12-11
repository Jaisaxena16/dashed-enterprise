// The Connection card's source: what Dashed finds when it asks your own Claude Code, without spending anything.
//
// How: one short Claude Code process with your user settings only (project and local settings are never read here), no tools
// and no model turn. It is stopped the moment its init message arrives, which lists the CLI version, how the credential
// was found, and every skill, MCP server and plugin that loaded. Nothing here ever returns a token, an email or an account id.
// The answer is kept for 60 seconds; Refresh asks again.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { Options, SDKUserMessage, SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import type { ConnectionInfo, Settings } from '../shared/types.ts';
import type { Logger } from './contracts.ts';
import { claudeEnv, REFUSE_API_KEY, refusesApiKey } from './agents/sdk-env.ts';
import { dataPath, ensureDir } from './paths.ts';

export const CONNECTION_TTL_MS = 60_000;
const PROBE_TIMEOUT_MS = 25_000;
export const NOT_SIGNED_IN = 'Open a terminal, run claude, and sign in. Then press Refresh.';

/** What one probe reads from the init message. Nothing here is a secret. */
export interface ConnectionProbe {
  cliVersion?: string;
  /** The init message's apiKeySource: 'none' for a sign-in, otherwise where an API key came from. */
  apiKeySource: string;
  /** True when Claude Code reports an account (a plan or a managed login), without saying which. */
  hasAccount: boolean;
  plan?: string;
  skills: number;
  mcpServers: number;
  plugins: number;
}

export type ProbeFn = (settings: Settings, signal: AbortSignal) => Promise<ConnectionProbe>;

export interface ConnectionDeps {
  log: Logger;
  settings: () => Settings;
  hookInstalled: () => boolean;
  /** Replaced in tests; the default asks the real SDK. */
  probe?: ProbeFn;
  now?: () => number;
  ttlMs?: number;
}

export interface Connection {
  get(): Promise<ConnectionInfo>;
  refresh(): Promise<ConnectionInfo>;
}

type Core = Omit<ConnectionInfo, 'sessionHookInstalled'>;

/** Turns one probe into the card's rows. Pure. */
export function describeConnection(p: ConnectionProbe, billing: Settings['billing']): Omit<Core, 'checkedAt'> {
  const usingKey = p.apiKeySource !== 'none';
  const signedIn = p.hasAccount || usingKey;
  const counts = { cliVersion: p.cliVersion, skills: p.skills, mcpServers: p.mcpServers, plugins: p.plugins };
  if (!signedIn) return { state: 'ok', signedIn: false, detail: NOT_SIGNED_IN, ...counts };
  const out: Omit<Core, 'checkedAt'> = {
    state: 'ok',
    signedIn: true,
    authSource: usingKey ? 'API key' : 'Your Claude Code sign-in',
    ...counts,
    ...(!usingKey && p.plan ? { plan: p.plan } : {}),
  };
  if (refusesApiKey(p.apiKeySource, billing)) {
    out.state = 'error';
    out.detail = REFUSE_API_KEY;
  }
  return out;
}

/** The settings files the check reads: user settings only, so no folder's own file can start a server on a refresh. */
export const PROBE_SOURCES = ['user'] as const;
export const MIN_REFRESH_MS = 30_000;
export const TOO_SLOW = 'Claude Code took too long to answer. A slow MCP server can cause this. Press Refresh to try again.';

export function createConnection(deps: ConnectionDeps): Connection {
  const probe = deps.probe ?? ((s, signal) => sdkConnectionProbe(deps.log, s, signal));
  const now = deps.now ?? (() => Date.now());
  const ttl = deps.ttlMs ?? CONNECTION_TTL_MS;
  let cached: { at: number; key: string; info: Core } | undefined;
  const good = (c: { info: Core } | undefined) => !!c && c.info.state === 'ok' && c.info.signedIn;
  let inflight: Promise<Core> | undefined;
  let inflightKey = '';

  const keyOf = (s: Settings) => `${s.billing}|${s.claudeAiConnectors}|${s.useAllMcpServers}`;
  const withHook = (info: Core): ConnectionInfo => ({ ...info, ...(info.state === 'ok' && info.signedIn ? { settingSources: [...PROBE_SOURCES] } : {}), sessionHookInstalled: deps.hookInstalled() });
  const failure = (detail: string): Core => ({ state: 'error', signedIn: false, detail, skills: 0, mcpServers: 0, plugins: 0, checkedAt: new Date(now()).toISOString() });

  async function ask(key: string): Promise<Core> {
    const s = deps.settings();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
    let info: Core;
    try {
      const p = await probe(s, ac.signal);
      info = { ...describeConnection(p, s.billing), checkedAt: new Date(now()).toISOString() };
    } catch (err) {
      deps.log.warn('Could not ask Claude Code for its connection details', err instanceof Error ? err.message : String(err));
      info = failure(ac.signal.aborted ? TOO_SLOW : `Dashed could not start Claude Code. ${NOT_SIGNED_IN}`);
    } finally {
      clearTimeout(timer);
    }
    // An answer for settings that have since changed must not replace a newer one.
    if (keyOf(deps.settings()) === key && (!cached || cached.at <= now())) cached = { at: now(), key, info };
    return info;
  }

  async function load(force: boolean): Promise<ConnectionInfo> {
    const key = keyOf(deps.settings());
    if (cached && cached.key === key) {
      const age = now() - cached.at;
      // A forced refresh within 30 seconds returns a good answer; after an error or while not signed in it always asks again.
      if (force ? age < MIN_REFRESH_MS && good(cached) : age < ttl) return withHook(cached.info);
    }
    if (!inflight || inflightKey !== key) {
      inflightKey = key;
      const mine = ask(key);
      inflight = mine;
      void mine.finally(() => {
        if (inflight === mine) inflight = undefined;
      });
    }
    return withHook(await inflight);
  }

  return { get: () => load(false), refresh: () => load(true) };
}

// ---------------------------------------------------------------- the real probe (one SDK query, stopped at init)

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

/**
 * True when Claude Code reports an account (a plan or a managed login). Claude Code always sends a tokenSource, and with no
 * sign-in at all it is the word "none", which is not an account.
 */
export function reportsAccount(acct: { email?: string; organization?: string; subscriptionType?: string; tokenSource?: string; apiProvider?: string } | null | undefined): boolean {
  if (!acct) return false;
  const source = typeof acct.tokenSource === 'string' ? acct.tokenSource.trim() : '';
  return !!(acct.email || acct.organization || acct.subscriptionType || (source && source !== 'none') || (acct.apiProvider && acct.apiProvider !== 'firstParty'));
}

/** The options the probe starts Claude Code with. Exported so a test can check them without starting anything. */
export function probeOptions(settings: Settings, cwd: string, ac: AbortController): Options {
  return {
    model: 'claude-haiku-5-5',
    // User settings only: this probe runs in Dashed's own scratch folder, and no ancestor .mcp.json may start a server on Refresh.
    settingSources: [...PROBE_SOURCES],
    settings: { disableAllHooks: true },
    tools: [],
    strictMcpConfig: settings.useAllMcpServers === false,
    mcpServers: {},
    permissionMode: 'default',
    env: claudeEnv(process.env, { claudeAiConnectors: settings.claudeAiConnectors !== false, billing: settings.billing }),
    persistSession: false,
    maxTurns: 1,
    cwd,
    abortController: ac,
    stderr: () => undefined,
  };
}

async function sdkConnectionProbe(log: Logger, settings: Settings, signal: AbortSignal): Promise<ConnectionProbe> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* input(): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content: 'Reply with OK.' }, parent_tool_use_id: null };
    await hold;
  }
  const children: ChildProcess[] = [];
  const options = probeOptions(settings, ensureDir(dataPath('scratch')), ac);
  options.spawnClaudeCodeProcess = (o: SpawnOptions): SpawnedProcess => {
    if (/\.(cmd|bat)$/i.test(o.command)) throw new Error('Dashed does not start Claude Code through a .cmd or .bat file.');
    const child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, signal: o.signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child.on('error', () => undefined);
    child.stderr?.on('data', () => undefined);
    child.stderr?.on('error', () => undefined);
    children.push(child);
    return child;
  };
  let q: ReturnType<typeof sdk.query> | undefined;
  try {
    q = sdk.query({ prompt: input(), options });
    const initResult = q.initializationResult().catch(() => null);
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') {
        ac.abort(); // stop before the model answers: no turn is ever spent
        const res = await Promise.race([initResult, new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
        const acct = res?.account;
        const hasAccount = reportsAccount(acct);
        const plan = str(acct?.subscriptionType);
        return {
          cliVersion: str(m.claude_code_version),
          apiKeySource: str(m.apiKeySource) ?? 'none',
          hasAccount,
          ...(plan ? { plan } : {}),
          skills: Array.isArray(m.skills) ? m.skills.length : 0,
          mcpServers: Array.isArray(m.mcp_servers) ? m.mcp_servers.length : 0,
          plugins: Array.isArray(m.plugins) ? m.plugins.length : 0,
        };
      }
      if (m.type === 'result') break;
    }
    throw new Error('Claude Code ended before it reported its setup');
  } catch (err) {
    log.info(`Connection probe did not finish: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  } finally {
    signal.removeEventListener('abort', onAbort);
    release();
    try {
      q?.close();
    } catch {
      /* already closed */
    }
    await Promise.all(
      children.map(
        (c) =>
          new Promise<void>((resolve) => {
            if (c.exitCode !== null || c.signalCode !== null) return resolve();
            const t = setTimeout(() => {
              try {
                c.kill();
              } catch {
                /* gone */
              }
              resolve();
            }, 3000);
            c.once('exit', () => {
              clearTimeout(t);
              resolve();
            });
          }),
      ),
    );
  }
}
