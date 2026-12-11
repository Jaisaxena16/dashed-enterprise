// B4: the environment each kind of child process gets, the Connection probe's answer, and the new Settings keys.
// No Claude Code process is started: the probe is a fake. Run: npx tsx --test tests/connect.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeEnv, REFUSE_API_KEY, refusesApiKey, sdkEnv } from '../server/agents/sdk-env.ts';
import { createConnection, describeConnection, NOT_SIGNED_IN, probeOptions, reportsAccount, type ConnectionProbe } from '../server/connection.ts';
import { DEFAULT_SETTINGS, migrateSettings, type Settings } from '../shared/types.ts';
import { fx } from './helpers/paths.ts';

const SOURCE = {
  Path: fx('Windows'),
  CLAUDE_CONFIG_DIR: fx('cfg'),
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-value',
  ANTHROPIC_API_KEY: 'key-value',
  ANTHROPIC_BASE_URL: 'https://example.invalid',
  NOTION_TOKEN: 'n',
  GITHUB_PAT: 'g',
  STRIPE_SECRET: 's',
  HARMLESS: 'ok',
};

test('sdkEnv (git, npm, tools) never carries the OAuth token, the API key or the config dir', () => {
  const env = sdkEnv(SOURCE);
  for (const k of ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'NOTION_TOKEN', 'GITHUB_PAT', 'STRIPE_SECRET']) {
    assert.equal(env[k], undefined, k);
  }
  assert.equal(env.HARMLESS, 'ok');
  assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
});

test('claudeEnv: the sign-in variables pass, the API key only under API key billing, every other secret stays stripped', () => {
  const plan = claudeEnv(SOURCE, { billing: 'subscription', claudeAiConnectors: true });
  assert.equal(plan.CLAUDE_CONFIG_DIR, fx('cfg'));
  assert.equal(plan.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-value');
  assert.equal(plan.ANTHROPIC_API_KEY, undefined);
  assert.equal(plan.ANTHROPIC_BASE_URL, undefined, 'other Anthropic variables stay out');
  for (const k of ['NOTION_TOKEN', 'GITHUB_PAT', 'STRIPE_SECRET']) assert.equal(plan[k], undefined, k);
  const key = claudeEnv(SOURCE, { billing: 'apiKey', claudeAiConnectors: true });
  assert.equal(key.ANTHROPIC_API_KEY, 'key-value');
  assert.equal(key.NOTION_TOKEN, undefined);
  // The default is the safest one: plan billing, connectors forced off.
  const bare = claudeEnv(SOURCE);
  assert.equal(bare.ANTHROPIC_API_KEY, undefined);
  assert.equal(bare.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
});

test('claudeEnv: connectors on keep the person\'s own ENABLE_CLAUDEAI_MCP_SERVERS, off forces false; names match without case; source untouched', () => {
  const copy = { ...SOURCE };
  assert.equal(claudeEnv(copy, { claudeAiConnectors: true }).ENABLE_CLAUDEAI_MCP_SERVERS, undefined);
  assert.equal(claudeEnv({ ...copy, ENABLE_CLAUDEAI_MCP_SERVERS: 'true' }, { claudeAiConnectors: true }).ENABLE_CLAUDEAI_MCP_SERVERS, 'true');
  assert.equal(claudeEnv({ ...copy, ENABLE_CLAUDEAI_MCP_SERVERS: 'true' }, { claudeAiConnectors: false }).ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
  assert.equal(claudeEnv({ claude_config_dir: 'x' }).claude_config_dir, 'x');
  assert.deepEqual(copy, SOURCE);
});

test('refusesApiKey: only the ANTHROPIC_API_KEY source, only under plan billing', () => {
  assert.equal(refusesApiKey('ANTHROPIC_API_KEY', 'subscription'), true);
  assert.equal(refusesApiKey('ANTHROPIC_API_KEY', undefined), true);
  assert.equal(refusesApiKey('ANTHROPIC_API_KEY', 'apiKey'), false);
  assert.equal(refusesApiKey('none', 'subscription'), false);
  assert.equal(refusesApiKey('apiKeyHelper', 'subscription'), true, 'a helper-supplied key is an API key too');
  assert.equal(refusesApiKey('/login managed key', 'subscription'), true);
  assert.equal(refusesApiKey('apiKeyHelper', 'apiKey'), false);
  assert.equal(refusesApiKey(undefined, 'subscription'), false);
  assert.doesNotMatch(REFUSE_API_KEY, /owner|\u2014|!/i);
  assert.match(REFUSE_API_KEY, /find Your Claude Code, and set Billing to API key/, 'names the card heading and the setting as the UI shows them');
});

test('Settings: the request form is off on a fresh install, and a saved choice is kept either way', () => {
  assert.equal(DEFAULT_SETTINGS.requestDesk.enabled, false);
  assert.equal(migrateSettings({}).requestDesk.enabled, false);
  assert.equal(migrateSettings({ requestDesk: { enabled: true } } as unknown as Partial<Settings>).requestDesk.enabled, true);
  assert.equal(migrateSettings({ requestDesk: { enabled: false } } as unknown as Partial<Settings>).requestDesk.enabled, false);
});

test('Settings: the three new keys default on, on, plan; saved settings without them migrate; bad values reset', () => {
  assert.equal(DEFAULT_SETTINGS.useAllMcpServers, true);
  assert.equal(DEFAULT_SETTINGS.claudeAiConnectors, true);
  assert.equal(DEFAULT_SETTINGS.billing, 'subscription');
  const old = migrateSettings({ concurrency: 3, perAgentSessions: 3 });
  assert.equal(old.useAllMcpServers, true);
  assert.equal(old.billing, 'subscription');
  const kept = migrateSettings({ useAllMcpServers: false, claudeAiConnectors: false, billing: 'apiKey' });
  assert.deepEqual([kept.useAllMcpServers, kept.claudeAiConnectors, kept.billing], [false, false, 'apiKey']);
  const bad = migrateSettings({ useAllMcpServers: 'yes', billing: 'free' } as unknown as Partial<Settings>);
  assert.equal(bad.useAllMcpServers, true);
  assert.equal(bad.billing, 'subscription');
});

const SIGNED_IN: ConnectionProbe = { cliVersion: '2.1.325', apiKeySource: 'none', hasAccount: true, plan: 'max', skills: 12, mcpServers: 3, plugins: 2 };

test('describeConnection: plain labels, counts, no secrets; not signed in shows the fix; an API key under plan billing is flagged', () => {
  const ok = describeConnection(SIGNED_IN, 'subscription');
  assert.deepEqual(ok, { state: 'ok', signedIn: true, authSource: 'Your Claude Code sign-in', cliVersion: '2.1.325', skills: 12, mcpServers: 3, plugins: 2, plan: 'max' });
  const out = describeConnection({ ...SIGNED_IN, hasAccount: false, apiKeySource: 'none', plan: undefined }, 'subscription');
  assert.equal(out.signedIn, false);
  assert.equal(out.detail, 'Open a terminal, run claude, and sign in. Then press Refresh.');
  assert.equal(out.detail, NOT_SIGNED_IN);
  assert.equal(out.authSource, undefined);
  const key = describeConnection({ ...SIGNED_IN, apiKeySource: 'ANTHROPIC_API_KEY', hasAccount: false }, 'apiKey');
  assert.equal(key.authSource, 'API key');
  assert.equal(key.state, 'ok');
  assert.equal(key.plan, undefined);
  const refused = describeConnection({ ...SIGNED_IN, apiKeySource: 'ANTHROPIC_API_KEY' }, 'subscription');
  assert.equal(refused.state, 'error');
  assert.equal(refused.detail, REFUSE_API_KEY);
  assert.doesNotMatch(JSON.stringify([ok, out, key, refused]), /@|oauth|sk-ant/i, 'no emails or tokens');
  for (const r of [ok, out, key, refused]) assert.deepEqual(Object.keys(r).filter((k) => /token|email|account|org/i.test(k)), [], 'no such fields');
});

function service(over: { probe?: () => Promise<ConnectionProbe>; settings?: Partial<Settings> } = {}) {
  let calls = 0;
  let clock = 1_000_000;
  const hook = { installed: false };
  const settings: Settings = { ...DEFAULT_SETTINGS, ...over.settings };
  const warns: string[] = [];
  const svc = createConnection({
    log: { info: () => {}, warn: (m) => warns.push(m), error: () => {} },
    settings: () => settings,
    hookInstalled: () => hook.installed,
    probe: async () => {
      calls++;
      return over.probe ? over.probe() : SIGNED_IN;
    },
    now: () => clock,
  });
  return { svc, hook, settings, warns, calls: () => calls, tick: (ms: number) => (clock += ms) };
}

test('connection: cached for 60 seconds, Refresh asks again, the hook state is always live, concurrent calls share one probe', async () => {
  const t = service();
  const [a, b] = await Promise.all([t.svc.get(), t.svc.get()]);
  assert.equal(t.calls(), 1, 'one probe for two callers');
  assert.equal(a.sessionHookInstalled, false);
  assert.equal(b.cliVersion, '2.1.325');
  t.hook.installed = true;
  t.tick(59_000);
  const again = await t.svc.get();
  assert.equal(t.calls(), 1, 'still cached');
  assert.equal(again.sessionHookInstalled, true, 'hook state is read live, not from the cache');
  t.tick(2_000);
  await t.svc.get();
  assert.equal(t.calls(), 2, 'asked again after 60 seconds');
  t.tick(5_000);
  await t.svc.refresh();
  assert.equal(t.calls(), 2, 'a refresh within 30 seconds of the last answer returns it');
  t.tick(26_000);
  await t.svc.refresh();
  assert.equal(t.calls(), 3, 'a refresh after 30 seconds asks again');
});

test('connection: changing billing or connectors makes the cached answer stale; a failed probe says how to fix it', async () => {
  const t = service();
  await t.svc.get();
  t.settings.billing = 'apiKey';
  await t.svc.get();
  assert.equal(t.calls(), 2);
  const bad = service({
    probe: async () => {
      throw new Error('spawn failed');
    },
  });
  const info = await bad.svc.get();
  assert.equal(info.state, 'error');
  assert.equal(info.signedIn, false);
  assert.match(info.detail ?? '', /sign in\. Then press Refresh\./);
  assert.equal(bad.warns.length, 1);
  assert.deepEqual(Object.keys(info).filter((k) => /token|email|account|org/i.test(k)), []);
});

test('connection probe options: your user settings only (no ancestor .mcp.json can start a server), hooks off, no tools, no model turn allowed past init, key only under API billing', () => {
  const names = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] as const;
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  process.env.ANTHROPIC_API_KEY = 'k';
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 't';
  try {
    const plan = probeOptions({ ...DEFAULT_SETTINGS }, fx('x'), new AbortController());
    assert.deepEqual(plan.settingSources, ['user']);
    assert.deepEqual(plan.settings, { disableAllHooks: true });
    assert.deepEqual(plan.tools, []);
    assert.equal(plan.persistSession, false);
    assert.equal(plan.strictMcpConfig, false, 'counts what your own Claude Code would load');
    assert.equal(plan.env?.CLAUDE_CODE_OAUTH_TOKEN, 't');
    assert.equal(plan.env?.ANTHROPIC_API_KEY, undefined);
    const key = probeOptions({ ...DEFAULT_SETTINGS, billing: 'apiKey', useAllMcpServers: false }, fx('x'), new AbortController());
    assert.equal(key.env?.ANTHROPIC_API_KEY, 'k');
    assert.equal(key.strictMcpConfig, true);
  } finally {
    for (const n of names) {
      const v = saved[n];
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
  }
});

test('connection: an answer for settings that changed meanwhile does not overwrite the cache; a timeout is described as slow, not missing', async () => {
  let release: (p: ConnectionProbe) => void = () => undefined;
  let n = 0;
  const settings: Settings = { ...DEFAULT_SETTINGS };
  const svc = createConnection({
    log: { info: () => {}, warn: () => {}, error: () => {} },
    settings: () => settings,
    hookInstalled: () => false,
    probe: () => {
      n++;
      return n === 1 ? new Promise<ConnectionProbe>((r) => (release = r)) : Promise.resolve({ ...SIGNED_IN, skills: 99 });
    },
  });
  const slow = svc.get(); // asked under plan billing
  settings.billing = 'apiKey';
  const fresh = await svc.get(); // asked again under API key billing
  assert.equal(fresh.skills, 99);
  release({ ...SIGNED_IN, skills: 1 });
  await slow;
  assert.equal((await svc.get()).skills, 99, 'the stale answer was not cached over the newer one');
  assert.equal(n, 2);
});

test('connection: a probe that is aborted by the timeout says Claude Code was slow', async () => {
  const svc = createConnection({
    log: { info: () => {}, warn: () => {}, error: () => {} },
    settings: () => ({ ...DEFAULT_SETTINGS }),
    hookInstalled: () => false,
    probe: (_s, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
  });
  const timers = globalThis.setTimeout;
  (globalThis as { setTimeout: typeof setTimeout }).setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => timers(fn, ms && ms >= 20_000 ? 5 : ms, ...rest)) as typeof setTimeout;
  try {
    const info = await svc.get();
    assert.equal(info.state, 'error');
    assert.equal(info.detail, 'Claude Code took too long to answer. A slow MCP server can cause this. Press Refresh to try again.');
  } finally {
    globalThis.setTimeout = timers;
  }
});

test('connection: Refresh after an error or while not signed in always asks again; after a good answer it is held for 30 seconds', async () => {
  let t = 1_000_000;
  let n = 0;
  let next: ConnectionProbe | Error = { ...SIGNED_IN, hasAccount: false };
  const svc = createConnection({
    log: { info: () => {}, warn: () => {}, error: () => {} },
    settings: () => ({ ...DEFAULT_SETTINGS }),
    hookInstalled: () => false,
    now: () => t,
    probe: async () => {
      n++;
      if (next instanceof Error) throw next;
      return next;
    },
  });
  await svc.refresh();
  t += 2_000;
  next = SIGNED_IN;
  const after = await svc.refresh();
  assert.equal(n, 2, 'not signed in is never held back, so a refresh straight after signing in re-asks');
  assert.equal(after.signedIn, true);
  t += 2_000;
  await svc.refresh();
  assert.equal(n, 2, 'a good answer is held for 30 seconds');
  t += 31_000;
  next = new Error('boom');
  assert.equal((await svc.refresh()).state, 'error');
  t += 1_000;
  next = SIGNED_IN;
  assert.equal((await svc.refresh()).state, 'ok');
  assert.equal(n, 4, 'an error answer is never held back either');
});

test('an account that only says tokenSource none is not signed in (B9: the welcome showed Connected for a scratch config)', () => {
  assert.equal(reportsAccount(undefined), false);
  assert.equal(reportsAccount({}), false);
  assert.equal(reportsAccount({ tokenSource: 'none', apiProvider: 'firstParty' }), false);
  assert.equal(reportsAccount({ tokenSource: ' none ' }), false);
  assert.equal(reportsAccount({ tokenSource: 'claude.ai', apiProvider: 'firstParty' }), true);
  assert.equal(reportsAccount({ tokenSource: 'none', subscriptionType: 'max' }), true);
  assert.equal(reportsAccount({ tokenSource: 'none', email: 'a@example.invalid' }), true);
  assert.equal(reportsAccount({ tokenSource: 'none', apiProvider: 'bedrock' }), true);
});

test('a good answer lists the settings files that were read; a failure does not', async () => {
  const mk = (probe: ConnectionProbe) => createConnection({ log: { info: () => {}, warn: () => {}, error: () => {} }, settings: () => ({ ...DEFAULT_SETTINGS }), hookInstalled: () => false, probe: async () => probe });
  const good = await mk(SIGNED_IN).get();
  assert.deepEqual(good.settingSources, ['user']);
  const bad = await mk({ ...SIGNED_IN, hasAccount: false, apiKeySource: 'none' }).get();
  assert.equal(bad.settingSources, undefined);
});
