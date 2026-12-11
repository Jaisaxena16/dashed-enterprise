// The environment every Claude Code child process gets.
// `options.env` REPLACES the child environment, so this is the whole of what an agent can see:
// a copy of process.env without Anthropic or Claude settings and without anything that looks
// like a secret. Secrets an MCP server needs go only into that server's own config `env`.

/** Keys that are always dropped: they would change who pays for the run or how Claude Code behaves. */
const CLAUDE_KEY = /^(ANTHROPIC_|CLAUDE_)/i;

/** Secret-looking names (kept in step with primeEnvSecrets in server/redact.ts and scripts/spike.ts). */
const SECRET_KEY = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|_KEY$|_PAT(?:$|_)|CREDENTIAL)/i;

/** Windows basics a child process needs; always carried over when present. */
const KEEP = ['PATH', 'SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH'] as const;

export const SDK_CLIENT_APP = 'dashed/1.0.0';

/** How Claude Code's own sign-in and config are found; these two are passed to the Claude Code process and nothing else. */
const CLAUDE_CONFIG_DIR_KEY = /^CLAUDE_CONFIG_DIR$/i;
/** Matches the TOKEN secret filter, so it needs this named exception. Never given to git, npm or any tool process. */
const CLAUDE_OAUTH_TOKEN_KEY = /^CLAUDE_CODE_OAUTH_TOKEN$/i;
const ANTHROPIC_API_KEY_KEY = /^ANTHROPIC_API_KEY$/i;

/** What the person chose in Settings: who pays, and whether claude.ai connectors load. */
export type Billing = 'subscription' | 'apiKey';
export interface ClaudeEnvOptions {
  /** Default false: claude.ai connectors are forced off, as for every other child process. */
  claudeAiConnectors?: boolean;
  /** Default 'subscription': the API key is only passed when this is 'apiKey'. */
  billing?: Billing;
}

/** Dashed's own settings (where its data lives, which port, the scripted runner): an agent has no use for them and they must not steer a tool it starts. */
const DASHED_OWN_KEY = /^DASHED_(DATA_DIR|PORT|FAKE_RUNNER)$/i;

/** True when an environment variable name must never reach an agent. */
export function isHiddenEnvKey(name: string): boolean {
  return CLAUDE_KEY.test(name) || SECRET_KEY.test(name);
}

/**
 * A fresh environment for one Claude Code (or tool) child process.
 * Never mutates `source`. Windows variable names are case-insensitive, so the keep-list is
 * matched without case and keeps the original spelling (for example "Path").
 */
export function sdkEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (isHiddenEnvKey(key) || DASHED_OWN_KEY.test(key)) continue;
    out[key] = value;
  }
  const present = new Set(Object.keys(out).map((k) => k.toLowerCase()));
  for (const key of KEEP) {
    if (present.has(key.toLowerCase())) continue;
    const found = Object.entries(source).find(([k]) => k.toLowerCase() === key.toLowerCase());
    if (found && found[1] !== undefined) {
      out[found[0]] = found[1];
      present.add(key.toLowerCase());
    }
  }
  out.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';
  out.CLAUDE_AGENT_SDK_CLIENT_APP = SDK_CLIENT_APP;
  return out;
}

/**
 * The environment for the Claude Code process itself (agent runs and Dashed's own probes), and only for that process.
 * Everything sdkEnv() gives, plus: CLAUDE_CONFIG_DIR and CLAUDE_CODE_OAUTH_TOKEN, which are how a person's own Claude Code
 * finds its config and sign-in; ANTHROPIC_API_KEY only when billing is 'apiKey'; and ENABLE_CLAUDEAI_MCP_SERVERS is
 * left as the person has it when connectors are on (it is forced to 'false' otherwise). Every other secret stays stripped.
 * Never use this for git or for npm test runs: those use sdkEnv(), which never carries the token or the key.
 */
export function claudeEnv(source: NodeJS.ProcessEnv = process.env, opts: ClaudeEnvOptions = {}): Record<string, string | undefined> {
  const out = sdkEnv(source);
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === '') continue;
    if (CLAUDE_CONFIG_DIR_KEY.test(key) || CLAUDE_OAUTH_TOKEN_KEY.test(key)) out[key] = value;
    else if (opts.billing === 'apiKey' && ANTHROPIC_API_KEY_KEY.test(key)) out[key] = value;
  }
  if (opts.claudeAiConnectors === true) {
    const own = Object.entries(source).find(([k]) => k.toUpperCase() === 'ENABLE_CLAUDEAI_MCP_SERVERS');
    if (own && own[1] !== undefined) out.ENABLE_CLAUDEAI_MCP_SERVERS = own[1];
    else delete out.ENABLE_CLAUDEAI_MCP_SERVERS;
  }
  return out;
}

/** The plain-words refusal when a run would bill an API key although Billing is set to your Claude plan. */
export const REFUSE_API_KEY =
  'Dashed stopped this run because Claude Code was about to use an API key (from ANTHROPIC_API_KEY, an apiKeyHelper or a saved key) instead of your Claude sign-in, which would bill an API account. Remove that key, or open Settings, find Your Claude Code, and set Billing to API key, then start the run again.';

/**
 * True when this Claude Code credential source must be refused under the chosen billing. Under the Claude plan, any source
 * other than 'none' (ANTHROPIC_API_KEY, apiKeyHelper, a login-managed key) is an API key. Bedrock, Vertex and a custom
 * ANTHROPIC_BASE_URL set in your own settings are not detected: Claude Code reports them as 'none'.
 */
export function refusesApiKey(source: string | undefined, billing: Billing | undefined): boolean {
  return !!source && source !== 'none' && billing !== 'apiKey';
}
