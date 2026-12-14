// OPS-13: with CLAUDE_CONFIG_DIR set, skill and plugin discovery stays inside it. The desktop app's own plugin copies
// under AppData (a fallback for a default Claude Code setup) must not be read then.
// Run: npx tsx --test tests/catalogue-config-dir.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalogueWith } from '../server/skills/catalogue.ts';

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-cfg-'));
  const w = (rel: string, text: string) => {
    const f = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  w('claude/skills/mine/SKILL.md', '---\nname: mine\ndescription: My own skill\n---\nBody\n');
  // The desktop app's plugin copy, which a default setup may fall back to.
  const plugin = 'localapp/Claude-Data/claude_x/rpm/a/b/plugin_big';
  w(`${plugin}/.claude-plugin/plugin.json`, JSON.stringify({ name: 'big' }));
  w(`${plugin}/skills/outside/SKILL.md`, '---\nname: outside\ndescription: Lives outside the config folder\n---\nBody\n');
  return { tmp, dirs: { claudeDir: path.join(tmp, 'claude'), claudeJson: path.join(tmp, 'claude.json'), localAppData: path.join(tmp, 'localapp'), dataDir: path.join(tmp, 'data') } };
}

async function skillNames(env: NodeJS.ProcessEnv, fx: ReturnType<typeof fixture>): Promise<string[]> {
  fs.mkdirSync(fx.dirs.dataDir, { recursive: true });
  const cat = await createCatalogueWith({ log: quiet, ...fx.dirs, workFolders: () => [], env, probe: false });
  return cat.skills().map((s) => s.name);
}

test('default setup: the desktop fallback is still read', async () => {
  const fx = fixture();
  try {
    const names = await skillNames({}, fx);
    assert.ok(names.includes('mine'));
    assert.ok(names.includes('outside'), names.join(','));
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test('OPS-13: with CLAUDE_CONFIG_DIR set, nothing outside that folder is read', async () => {
  const fx = fixture();
  try {
    const names = await skillNames({ CLAUDE_CONFIG_DIR: fx.dirs.claudeDir }, fx);
    assert.ok(names.includes('mine'));
    assert.ok(!names.includes('outside'), names.join(','));
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
});
