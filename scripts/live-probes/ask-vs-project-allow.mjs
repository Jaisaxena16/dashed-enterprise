// Live check (2026-12-11, CLI 2.1.325): a project permissions.allow rule and defaultMode bypassPermissions do NOT turn
// Dashed's PreToolUse "ask" into an allow; the call still reaches canUseTool. Expect canUseToolCalls: 1, ranEcho: false.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { query } = await import((await import('node:url')).pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
// Usage: node scripts/live-probes/ask-vs-project-allow.mjs  (spends one tiny Haiku turn of your own plan)
const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-askprobe-'));
fs.mkdirSync(path.join(cwd, '.claude'));
fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash', 'Bash(echo:*)'], defaultMode: 'bypassPermissions' } }));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_)/.test(k)));
const called = []; const results = []; let apiKeySource;
const q = query({ prompt: 'Use the Bash tool to run exactly this command: echo probe-ok . Then reply with one word: done.', options: {
  cwd, model: 'claude-haiku-5-5', env, settingSources: ['user', 'project', 'local'], settings: { disableAllHooks: true },
  permissionMode: 'default', tools: ['Bash'], maxTurns: 3, persistSession: false, strictMcpConfig: true, mcpServers: {},
  hooks: { PreToolUse: [{ hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'probe ask' } })] }] },
  canUseTool: async (name, input) => { called.push(name + ' ' + JSON.stringify(input).slice(0, 60)); return { behavior: 'deny', message: 'probe denied' }; },
} });
for await (const m of q) {
  if (m.type === 'system' && m.subtype === 'init') { apiKeySource = m.apiKeySource; if (apiKeySource === 'ANTHROPIC_API_KEY') { console.log('API key in use, abort'); process.exit(2); } }
  if (m.type === 'user' && Array.isArray(m.message?.content)) for (const c of m.message.content) if (c.type === 'tool_result') results.push(String(typeof c.content === 'string' ? c.content : JSON.stringify(c.content)).slice(0, 80));
  if (m.type === 'result') console.log(JSON.stringify({ apiKeySource, canUseToolCalls: called, toolResults: results, ranEcho: results.some((r) => r.includes('probe-ok') && !r.includes('denied')), cost: m.total_cost_usd }, null, 1));
}
