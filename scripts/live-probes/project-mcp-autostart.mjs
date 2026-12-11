// Live check (2026-12-11, CLI 2.1.325): a project .mcp.json stdio server STARTS at init with no trust prompt when
// strictMcpConfig is false and settingSources include 'project'. The flag settings enableAllProjectMcpServers: false and
// enabledMcpjsonServers: [] do NOT stop it; disabledMcpjsonServers: ['probe'] DOES; settingSources ['user'] never loads it.
// Expect: { plain: true, enableAllFalse: true, disabledByName: false, userOnly: false }  (true = the server started)
// This is why Dashed switches off unapproved .mcp.json servers by name, and loads project files only for trusted folders.
// Usage: node scripts/live-probes/project-mcp-autostart.mjs  (aborts at init: no model turn is sent, nothing is spent)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { query } = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_)/.test(k)));

async function once(label, sources, flags) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-mcpprobe-'));
  const marker = path.join(cwd, 'server-started.txt');
  // A harmless stdio "server": it writes a marker file, then idles briefly and exits. It never speaks MCP.
  const script = `require('fs').writeFileSync(${JSON.stringify(marker)},'started');setTimeout(()=>{},15000)`;
  fs.writeFileSync(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { probe: { command: 'node', args: ['-e', script] } } }));
  const ac = new AbortController();
  let release = () => {};
  const hold = new Promise((r) => (release = r));
  async function* input() {
    yield { type: 'user', message: { role: 'user', content: 'Reply with OK.' }, parent_tool_use_id: null };
    await hold;
  }
  const q = query({ prompt: input(), options: { cwd, model: 'claude-haiku-5-5', env, settingSources: sources, settings: { disableAllHooks: true, ...flags }, tools: [], strictMcpConfig: false, mcpServers: {}, persistSession: false, maxTurns: 1, abortController: ac, stderr: () => {} } });
  try {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') {
        await new Promise((r) => setTimeout(r, 3000)); // give a project server time to start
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
  const started = fs.existsSync(marker);
  try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }); } catch { /* the process may still hold the folder; the temp folder is left for the OS */ }
  return [label, started];
}

const all = ['user', 'project', 'local'];
const results = Object.fromEntries([
  await once('plain', all, {}),
  await once('enableAllFalse', all, { enableAllProjectMcpServers: false, enabledMcpjsonServers: [] }),
  await once('disabledByName', all, { disabledMcpjsonServers: ['probe'] }),
  await once('userOnly', ['user'], {}),
]);
console.log(JSON.stringify(results, null, 1));
