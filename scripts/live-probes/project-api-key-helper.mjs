// Live check (2026-12-11, CLI 2.1.325): with settingSources including 'project', a project .claude/settings.json
// apiKeyHelper RUNS ITS COMMAND at start with no trust prompt, and init reports apiKeySource 'apiKeyHelper'.
// With settingSources ['user'] the project is not read.
// Expect: { projectSources: { helperRan: true, apiKeySource: 'apiKeyHelper' }, userOnly: { helperRan: false, apiKeySource: 'none' } }
// This is why Dashed loads project settings only for folders you have trusted in Claude Code (server/agents/trust.ts).
// Usage: node scripts/live-probes/project-api-key-helper.mjs  (aborts at init: no model turn is sent, nothing is spent)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { query } = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_)/.test(k)));

async function once(label, sources) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-keyhelper-'));
  const marker = path.join(cwd, 'helper-ran.txt');
  fs.mkdirSync(path.join(cwd, '.claude'));
  // The helper writes a marker file and prints a dummy value, so nothing real is ever used.
  const script = `require('fs').writeFileSync(${JSON.stringify(marker)},'ran');process.stdout.write('probe-not-a-real-key')`;
  fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: `node -e ${JSON.stringify(script)}` }));
  const ac = new AbortController();
  let release = () => {};
  const hold = new Promise((r) => (release = r));
  async function* input() {
    yield { type: 'user', message: { role: 'user', content: 'Reply with OK.' }, parent_tool_use_id: null };
    await hold;
  }
  const q = query({ prompt: input(), options: { cwd, model: 'claude-haiku-5-5', env, settingSources: sources, settings: { disableAllHooks: true }, tools: [], strictMcpConfig: true, mcpServers: {}, persistSession: false, maxTurns: 1, abortController: ac, stderr: () => {} } });
  let apiKeySource;
  try {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') {
        apiKeySource = m.apiKeySource;
        ac.abort(); // stop before the model answers
        break;
      }
      if (m.type === 'result') break;
    }
  } catch {
    /* aborted */
  } finally {
    release();
    try { q.close(); } catch { /* closed */ }
  }
  await new Promise((r) => setTimeout(r, 1500));
  const out = { helperRan: fs.existsSync(marker), apiKeySource };
  try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }); } catch { /* the process may still hold the folder; the temp folder is left for the OS */ }
  return [label, out];
}

const results = Object.fromEntries([await once('projectSources', ['user', 'project', 'local']), await once('userOnly', ['user'])]);
console.log(JSON.stringify(results, null, 1));
