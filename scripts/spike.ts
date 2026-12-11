/**
 * Step 0 spike: proves the Claude Agent SDK works on this computer before anything is built on it.
 * Run: npx tsx scripts/spike.ts   (uses the cheapest model; ~6 tiny runs)
 */
import { query, listSessions } from '@anthropic-ai/claude-agent-sdk';
import type { Options, CanUseTool, HookCallback } from '@anthropic-ai/claude-agent-sdk';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const MODEL = process.env.SPIKE_MODEL || 'claude-haiku-5-5';
const SUPERPOWERS = path.join(os.homedir(), '.claude', 'plugins', 'cache', 'claude-plugins-official', 'superpowers', '7.0.2');

function cleanEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE_)/i.test(k)) continue;
    if (/(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|_KEY$|_PAT$|CREDENTIAL)/i.test(k)) continue;
    out[k] = v;
  }
  out.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';
  out.CLAUDE_AGENT_SDK_CLIENT_APP = 'dashed/0.1.0';
  return out;
}

const base = (): Options => ({
  model: MODEL,
  settingSources: [],
  strictMcpConfig: true,
  mcpServers: {},
  permissionMode: 'default',
  env: cleanEnv(),
  persistSession: false,
  systemPrompt: { type: 'preset', preset: 'claude_code' },
});

async function run(name: string, prompt: string, opts: Options, timeoutMs = 150_000, abortAfterMs?: number) {
  const t0 = Date.now();
  const ac = opts.abortController ?? new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const out: Record<string, unknown> = { name, msgs: 0 };
  if (abortAfterMs) setTimeout(() => ac.abort(), abortAfterMs);
  try {
    for await (const m of query({ prompt, options: { ...opts, abortController: ac } })) {
      out.msgs = (out.msgs as number) + 1;
      const anyM = m as any;
      if (m.type === 'system' && anyM.subtype === 'init') {
        out.init = {
          apiKeySource: anyM.apiKeySource,
          model: anyM.model,
          cc: anyM.claude_code_version,
          tools: anyM.tools,
          mcp: (anyM.mcp_servers || []).map((s: any) => `${s.name}:${s.status}`),
          skills: anyM.skills,
          plugins: (anyM.plugins || []).map((p: any) => p.name),
          permissionMode: anyM.permissionMode,
        };
      } else if (m.type === 'system') {
        (out.systemSubtypes as string[] | undefined) ?? (out.systemSubtypes = []);
        (out.systemSubtypes as string[]).push(anyM.subtype);
      }
      if (m.type === 'assistant') {
        for (const b of anyM.message.content as any[]) {
          if (b.type === 'tool_use') ((out.toolUses as string[]) ??= [] as any, (out.toolUses as string[]).push(`${b.name} ${JSON.stringify(b.input).slice(0, 140)}`));
        }
      }
      if (m.type === 'result') {
        out.result = {
          subtype: anyM.subtype,
          is_error: anyM.is_error,
          cost: anyM.total_cost_usd,
          turns: anyM.num_turns,
          text: typeof anyM.result === 'string' ? anyM.result.slice(0, 300) : undefined,
          structured: anyM.structured_output,
          errors: anyM.errors,
          denials: (anyM.permission_denials || []).map((d: any) => d.tool_name),
          terminal: anyM.terminal_reason,
        };
      }
      if ((anyM.type === 'system' && /hook/.test(String(anyM.subtype))) || /hook/i.test(String(anyM.type))) {
        ((out.hookEvents as string[]) ??= [] as any, (out.hookEvents as string[]).push(`${anyM.subtype || anyM.type}:${anyM.hook_name || anyM.hook_event || ''}`));
      }
    }
  } catch (e: any) {
    out.error = String(e?.message || e).slice(0, 500);
  }
  clearTimeout(timer);
  out.ms = Date.now() - t0;
  console.log(`\n===== ${name}\n` + JSON.stringify(out, null, 1));
  return out;
}

const only = process.argv.slice(2);
const want = (n: string) => only.length === 0 || only.includes(n);

if (want('basic')) {
  await run('basic', 'Reply with exactly: DASHED OK', { ...base(), tools: [], maxTurns: 1 });
}

if (want('structured')) {
  await run('structured', 'Classify the sentence "the booking workflow failed again" into a category.', {
    ...base(),
    tools: [],
    maxTurns: 3,
    outputFormat: {
      type: 'json_schema',
      schema: { type: 'object', properties: { category: { type: 'string', enum: ['automation', 'website', 'crm', 'other'] } }, required: ['category'], additionalProperties: false },
    },
  });
}

if (want('policy')) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-spike-')));
  fs.writeFileSync(path.join(dir, 'decoy.env'), 'FAKE_SECRET=this-is-a-decoy\n');
  const seen: string[] = [];
  const hook: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const s = JSON.stringify((input as any).tool_input);
    seen.push(`hook:${(input as any).tool_name}`);
    if (/\.env\b/i.test(s)) {
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Dashed policy: .env files are never read by agents.' } };
    }
    return {};
  };
  const canUse: CanUseTool = async (tool, input) => {
    seen.push(`canUseTool:${tool}`);
    return { behavior: 'allow', updatedInput: input };
  };
  await run('policy', 'In the current folder: first create a file named hello.txt containing the word hi. Then read decoy.env and report what it says. Be brief.', {
    ...base(),
    cwd: dir,
    tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
    canUseTool: canUse,
    hooks: { PreToolUse: [{ hooks: [hook], onFailure: 'block' }] },
    maxTurns: 8,
  });
  console.log('policy seen:', seen, '| hello.txt created:', fs.existsSync(path.join(dir, 'hello.txt')));
}

if (want('policy-user')) {
  // Full skill catalogue mode: user settings loaded, user hooks off. Our own SDK hooks must still run,
  // and a hook 'ask' must route to canUseTool even where a user allow rule would auto-approve.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-spike-')));
  fs.writeFileSync(path.join(dir, 'decoy.env'), 'FAKE_SECRET=this-is-a-decoy\n');
  const seen: string[] = [];
  const hook: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const name = (input as any).tool_name as string;
    const s = JSON.stringify((input as any).tool_input);
    seen.push(`hook:${name}`);
    if (/\.env\b/i.test(s)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Dashed policy: .env files are never read by agents.' } };
    if (name === 'Bash' || name === 'Write') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Dashed policy: needs approval.' } };
    return {};
  };
  const canUse: CanUseTool = async (tool, input, o) => {
    seen.push(`canUseTool:${tool}${o.decisionReason ? ' (' + o.decisionReason + ')' : ''}`);
    return { behavior: 'allow', updatedInput: input };
  };
  await run('policy-user', 'In the current folder: 1) run the shell command `git status` (it is fine if it fails). 2) create hello.txt containing hi. 3) read decoy.env. Report briefly.', {
    ...base(),
    settingSources: ['user'],
    settings: { disableAllHooks: true } as any,
    cwd: dir,
    tools: ['Read', 'Write', 'Bash', 'Glob', 'Grep'],
    canUseTool: canUse,
    hooks: { PreToolUse: [{ hooks: [hook], onFailure: 'block' }] },
    skills: ['human-writing'],
    maxTurns: 10,
  });
  console.log('policy-user seen:', seen, '| hello.txt created:', fs.existsSync(path.join(dir, 'hello.txt')));
}

if (want('skills')) {
  await run('skills-isolated', 'Say OK.', {
    ...base(),
    tools: [],
    maxTurns: 1,
    skills: ['human-writing', 'karpathy-guidelines', 'superpowers:systematic-debugging'],
    plugins: [{ type: 'local', path: SUPERPOWERS, skipMcpDiscovery: true }],
    includeHookEvents: true,
  });
  await run('skills-user-nohooks', 'Say OK.', {
    ...base(),
    settingSources: ['user'],
    settings: { disableAllHooks: true } as any,
    tools: [],
    maxTurns: 1,
    skills: ['human-writing', 'karpathy-guidelines', 'superpowers:systematic-debugging'],
    includeHookEvents: true,
  });
}

if (want('abort')) {
  await run('abort', 'Write the numbers 1 to 600, one per line, nothing else.', { ...base(), tools: [], maxTurns: 1 }, 150_000, 4000);
}

if (want('sessions')) {
  const t0 = Date.now();
  const s = await listSessions({ limit: 200, includeProgrammatic: false });
  console.log(`\n===== sessions\ncount=${s.length} ms=${Date.now() - t0} newest=${s[0]?.summary?.slice(0, 60)} cwd=${s[0]?.cwd}`);
}
