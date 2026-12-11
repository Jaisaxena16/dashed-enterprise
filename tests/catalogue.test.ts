// Catalogue tests on fixture folders in a temp dir: discovery, front matter, autoPick rules,
// the probe, the cache, MCP usability and mcpConfigs (env expansion).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NOT_LOADED,
  autoPickRule,
  categorize,
  createCatalogueWith,
  expandVars,
  parseFrontMatter,
  reconcileWithProbe,
} from '../server/skills/catalogue.ts';
import type { ProbeResult, RawSkill } from '../server/skills/catalogue.ts';
import { canonical } from '../server/paths.ts';

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const BUCKET = 'acct_org';
const FAKE_INSTANTLY = 'sk-fake-instantly-0123456789';
const FAKE_GH = 'gh-fake-token-0123456789abcdef';
const LITERAL_DOCS = 'literal-docs-token-value-000';

let tmp = '';
let claudeDir = '';
let dataDir = '';
let env: NodeJS.ProcessEnv = {};

function write(rel: string, text: string): string {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
  return file;
}

function skillMd(name: string | null, description: string, extra = ''): string {
  return `---\n${name ? `name: ${name}\n` : ''}description: ${description}\n${extra}---\n\n# Body\n\nDetails.\n`;
}

function opts(extra: Record<string, unknown> = {}) {
  return {
    log: quiet,
    claudeDir,
    claudeJson: path.join(tmp, 'claude.json'),
    workFolders: () => [path.join(tmp, 'projects')],
    localAppData: path.join(tmp, 'appdata'),
    dataDir,
    env,
    probe: false as const,
    ...extra,
  };
}

async function waitForFile(file: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(file)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${file}`);
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-cat-'));
  claudeDir = path.join(tmp, 'claude');
  dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  // Programs on PATH for stdio servers.
  // Programs are .cmd/.exe files found through PATHEXT on Windows, and plain executable files (mode 0755) elsewhere.
  const names = process.platform === 'win32' ? ['npx.cmd', 'uvx.exe', 'node.exe'] : ['npx', 'uvx', 'node'];
  for (const exe of names) {
    write(path.join('bin', exe), '');
    if (process.platform !== 'win32') fs.chmodSync(path.join(tmp, 'bin', exe), 0o755);
  }
  env = {
    PATH: path.join(tmp, 'bin'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    INSTANTLY_API_KEY: FAKE_INSTANTLY,
    GH_TEST_TOKEN: FAKE_GH,
    DOCS_API_KEY: 'docs-fake-key-0123456789',
  };

  write(
    'claude/settings.json',
    JSON.stringify({
      enabledPlugins: { 'toolkit@market': true, 'offplug@market': false },
      env: { CLAUDE_CODE_PLUGIN_DIRS: path.join(tmp, 'dirplug'), SOME_SECRET: 'never-read' },
    }),
  );

  // User skills and commands.
  write('claude/skills/alpha/SKILL.md', skillMd('alpha', 'Plans roadmaps and prioritises the backlog for the quarter.'));
  write('claude/skills/beta/SKILL.md', skillMd('beta-name', 'Reviews code changes for bugs before they ship.'));
  write('claude/skills/gamma/SKILL.md', skillMd('gamma', 'Only the owner can run this one.', 'disable-model-invocation: true\n'));
  write('claude/skills/sloppy/SKILL.md', '---\nname: sloppy\ndescription: Use when: the client asks: about invoices\n---\nBody\n');
  write('claude/skills/nofm/SKILL.md', '# Title\n\nWrites plain English summaries for clients.\n\nMore text.\n');
  write('claude/skills/crlf/SKILL.md', '\uFEFF---\r\nname: crlf\r\ndescription: Handles Windows line endings.\r\n---\r\nBody\r\n');
  write('claude/skills/instantly/SKILL.md', skillMd('instantly', 'Cold email campaigns with Instantly.'));
  write('claude/skills/blender-modeler/SKILL.md', skillMd('blender-modeler', 'Models props in Blender.'));
  write('claude/skills/youtube-search/SKILL.md', skillMd('youtube-search', 'Searches YouTube with TranscriptAPI.'));
  write('claude/skills/yt-script/SKILL.md', skillMd('yt-script', 'Writes YouTube scripts with hooks.'));
  write('claude/skills/references/notes.md', 'not a skill');
  write('claude/commands/cmd-one.md', '---\ndescription: Runs the build fix routine for type errors.\n---\nDo it.\n');
  write('claude/commands/auto-update.md', '---\ndescription: Updates things.\ndisable-model-invocation: true\n---\n');
  write('claude/commands/alpha.md', '---\ndescription: A command with the same name as a skill.\n---\n');
  // A skill folder that is also a plugin.
  write('claude/skills/linkedish/SKILL.md', skillMd('linkedish', 'LinkedIn helper.'));
  write('claude/skills/linkedish/.claude-plugin/plugin.json', JSON.stringify({ name: 'linkedish' }));
  write('claude/skills/linkedish/skills/writer/SKILL.md', skillMd('writer', 'Writes LinkedIn posts.'));
  // claude.ai-synced skills.
  write(`claude/skills/synced/.bucket-${BUCKET}`, '');
  write(`claude/skills/synced/${BUCKET}/docx/SKILL.md`, skillMd('docx', 'Creates and edits Word documents.'));

  // Marketplace plugins.
  write(
    'claude/plugins/installed_plugins.json',
    JSON.stringify({
      version: 2,
      plugins: {
        'toolkit@market': [{ scope: 'user', installPath: path.join(tmp, 'plug', 'toolkit') }],
        'offplug@market': [{ scope: 'user', installPath: path.join(tmp, 'plug', 'offplug') }],
        'single@market': [{ scope: 'user', installPath: path.join(tmp, 'plug', 'single', '1.0.0') }],
        'projonly@market': [{ scope: 'project', installPath: path.join(tmp, 'plug', 'projonly') }],
      },
    }),
  );
  write('plug/toolkit/.claude-plugin/plugin.json', JSON.stringify({ name: 'toolkit', skills: ['./extra'] }));
  write('plug/toolkit/skills/foo/SKILL.md', skillMd('foo-name', 'Writes end-to-end tests with Playwright and fixes flaky tests.'));
  write('plug/toolkit/commands/bar.md', '---\ndescription: Summarises the release notes.\n---\n');
  write('plug/toolkit/extra/nested-one/SKILL.md', skillMd('nested-one', 'A skill found through plugin.json.'));
  write('plug/toolkit/agents/helper-agent.md', '---\nname: helper-agent\ndescription: Helps.\n---\nBody');
  write('plug/toolkit/.mcp.json', JSON.stringify({ mcpServers: { helper: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js'] } } }));
  write('plug/offplug/skills/hidden/SKILL.md', skillMd('hidden', 'Disabled plugin skill.'));
  write('plug/single/1.0.0/SKILL.md', skillMd('single', 'A plugin that is one skill.'));
  write('plug/projonly/skills/proj/SKILL.md', skillMd('proj', 'Project scoped plugin.'));
  // CLAUDE_CODE_PLUGIN_DIRS plugin.
  write('dirplug/.claude-plugin/plugin.json', JSON.stringify({ name: 'dirplug' }));
  write('dirplug/skills/dirskill/SKILL.md', skillMd('dirskill', 'From a plugin dir.'));
  // Synced plugins: the manifest picks generation 2.
  write(`claude/plugins/synced/.bucket-${BUCKET}`, '');
  write(`claude/plugins/synced/${BUCKET}/manifest.json`, JSON.stringify({ plugins: [{ name: 'sales', generation: 2 }] }));
  write(`claude/plugins/synced/${BUCKET}/sales/.claude-plugin/plugin.json`, JSON.stringify({ name: 'sales' }));
  write(`claude/plugins/synced/${BUCKET}/sales/skills/old-skill/SKILL.md`, skillMd('old-skill', 'Old generation.'));
  write(`claude/plugins/synced/${BUCKET}/sales~g2/.claude-plugin/plugin.json`, JSON.stringify({ name: 'sales' }));
  write(`claude/plugins/synced/${BUCKET}/sales~g2/skills/log-activity/SKILL.md`, skillMd('log-activity', 'Logs a call to the CRM.'));
  write(`claude/plugins/synced/${BUCKET}/sales~g2/skills/pipeline-review/SKILL.md`, skillMd('pipeline-review', 'Reviews the sales pipeline.'));
  write(`claude/plugins/synced/${BUCKET}/sales~g2/.mcp.json`, JSON.stringify({ mcpServers: { gmail: { type: 'http', url: 'https://gmail.example.com/mcp' } } }));

  // MCP servers: user scope.
  write(
    'claude.json',
    JSON.stringify({
      mcpServers: {
        playwright: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'] },
        markitdown: { type: 'stdio', command: 'uvx', args: ['markitdown-mcp'] },
        instantly: { command: 'npx', args: ['instantly-mcp'], env: { INSTANTLY_API_KEY: '${INSTANTLY_API_KEY}' } },
        github: { type: 'http', url: 'https://api.example.com/mcp/', headers: { Authorization: 'Bearer ${GH_TEST_TOKEN}' } },
        'crm-ops': { type: 'http', url: 'https://crm.example.com/mcp/abc123/message' },
        missingcmd: { command: 'C:/nope/missing-program.exe' },
        needsvar: { command: 'node', args: ['x.js'], env: { TOKEN: '${NOT_SET_ANYWHERE_123}' } },
      },
      projects: { 'C:/somewhere': { mcpServers: { localonly: { command: 'node' } } } },
    }),
  );
  // Project scope, one and two levels deep (three is too deep).
  write(
    'projects/docs-site/.mcp.json',
    JSON.stringify({
      mcpServers: {
        'product-docs': {
          command: 'npx',
          args: ['product-docs'],
          env: { MCP_MODE: 'stdio', DOCS_API_KEY: '${DOCS_API_KEY}', DOCS_TOKEN: LITERAL_DOCS },
        },
        github: { type: 'http', url: 'https://other.example.com/mcp/' },
      },
    }),
  );
  write('projects/whiteboard/sub/.mcp.json', JSON.stringify({ mcpServers: { deep: { command: 'node', args: ['deep.js'] } } }));
  write('projects/a/b/c/.mcp.json', JSON.stringify({ mcpServers: { toodeep: { command: 'node' } } }));
});

after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* Windows may hold a file briefly */
  }
});

describe('front matter', () => {
  test('parses YAML, CRLF with a BOM, and falls back for sloppy YAML', () => {
    assert.deepEqual(parseFrontMatter('---\nname: a\ndescription: b\n---\nbody').data, { name: 'a', description: 'b' });
    assert.equal(parseFrontMatter('\uFEFF---\r\nname: crlf\r\n---\r\nx').data.name, 'crlf');
    const sloppy = parseFrontMatter('---\nname: s\ndescription: Use when: the client asks: about it\n---\n').data;
    assert.equal(sloppy.name, 's');
    assert.equal(sloppy.description, 'Use when: the client asks: about it');
    const block = parseFrontMatter('---\nname: s\ndescription: >-\n  first line\n  second line\nmetadata:\n  a: 1\n---\n').data;
    assert.equal(block.description, 'first line second line');
    assert.deepEqual(parseFrontMatter('no front matter').data, {});
  });

  test('expands ${VAR} and ${VAR:-default}', () => {
    assert.equal(expandVars('Bearer ${A}', { A: 'x' }), 'Bearer x');
    assert.equal(expandVars('${MISSING:-fallback}/${MISSING}', {}), 'fallback/');
  });
});

describe('discovery', () => {
  test('finds user skills, commands, plugins, synced copies and skips what Claude Code would not load', async () => {
    const cat = await createCatalogueWith(opts());
    const ids = cat.skills().map((s) => s.id);
    for (const id of [
      'alpha',
      'beta-name',
      'sloppy',
      'nofm',
      'crlf',
      'cmd-one',
      'linkedish',
      'linkedish:writer',
      'anthropic-skills:docx',
      'toolkit:foo',
      'toolkit:bar',
      'toolkit:nested-one',
      'single:single',
      'dirplug:dirskill',
      'sales:log-activity',
      'sales:pipeline-review',
    ]) {
      assert.ok(ids.includes(id), `missing ${id}`);
    }
    for (const id of ['gamma', 'auto-update', 'hidden', 'offplug:hidden', 'sales:old-skill', 'projonly:proj', 'references']) {
      assert.ok(!ids.includes(id), `should not include ${id}`);
    }
    // Aliases resolve to the primary id.
    assert.equal(cat.skill('beta')?.id, 'beta-name');
    assert.equal(cat.skill('toolkit:foo-name')?.id, 'toolkit:foo');
    assert.equal(cat.skill('docx')?.id, 'anthropic-skills:docx');
    // A skill wins over a command with the same name.
    assert.equal(cat.skill('alpha')?.description, 'Plans roadmaps and prioritises the backlog for the quarter.');
    // Descriptions from sloppy YAML and from the body.
    assert.equal(cat.skill('sloppy')?.description, 'Use when: the client asks: about invoices');
    assert.equal(cat.skill('nofm')?.description, 'Writes plain English summaries for clients.');
    assert.equal(cat.skill('crlf')?.description, 'Handles Windows line endings.');
    // Before any probe, the bundled skill core lists rely on is offered.
    assert.equal(cat.skill('security-review')?.source, 'bundled');
    // Sources.
    assert.equal(cat.skill('toolkit:foo')?.source, 'toolkit');
    assert.equal(cat.skill('anthropic-skills:docx')?.source, 'anthropic-skills');
    assert.equal(cat.skill('alpha')?.source, 'user');
    // Categories from keywords.
    assert.equal(cat.skill('toolkit:foo')?.category, 'testing');
    assert.equal(cat.skill('alpha')?.category, 'planning');
  });

  test('applies the autoPick rules', async () => {
    const cat = await createCatalogueWith(opts());
    assert.equal(cat.skill('instantly')?.autoPick, false);
    assert.match(cat.skill('instantly')?.blockReason ?? '', /email/);
    assert.equal(cat.skill('youtube-search')?.autoPick, false);
    assert.equal(cat.skill('yt-script')?.autoPick, true);
    assert.equal(cat.skill('sales:log-activity')?.autoPick, false);
    assert.equal(cat.skill('sales:pipeline-review')?.autoPick, true);
    assert.equal(cat.skill('alpha')?.autoPick, true);
  });

  test('lists skill roots, including plugin roots', async () => {
    const cat = await createCatalogueWith(opts());
    const roots = cat.skillRoots().map((r) => r.toLowerCase());
    assert.ok(roots.includes(canonical(path.join(claudeDir, 'skills')).toLowerCase()));
    assert.ok(roots.includes(canonical(path.join(claudeDir, 'commands')).toLowerCase()));
    assert.ok(roots.includes(canonical(path.join(tmp, 'plug', 'toolkit')).toLowerCase()));
    assert.ok(!roots.includes(canonical(path.join(tmp, 'plug', 'offplug')).toLowerCase()));
  });

  test('caches parsed skills by file times and notices edits', async () => {
    const cache = path.join(dataDir, 'catalogue-cache.json');
    const first = await createCatalogueWith(opts());
    await waitForFile(cache);
    const cached = JSON.parse(fs.readFileSync(cache, 'utf8')) as { key: string; skills: unknown[] };
    assert.equal(cached.skills.length, first.skills().filter((s) => s.source !== 'bundled').length);
    const second = await createCatalogueWith(opts());
    assert.deepEqual(second.skills(), first.skills());
    write('claude/skills/alpha/SKILL.md', skillMd('alpha', 'A changed description that is longer than before.'));
    const third = await createCatalogueWith(opts());
    assert.equal(third.skill('alpha')?.description, 'A changed description that is longer than before.');
    write('claude/skills/alpha/SKILL.md', skillMd('alpha', 'Plans roadmaps and prioritises the backlog for the quarter.'));
  });
});

describe('autoPick rules', () => {
  const rule = (id: string, extra: Partial<{ name: string; description: string; plugin: string; source: string }> = {}) =>
    autoPickRule({ id, name: extra.name ?? id, description: extra.description ?? '', plugin: extra.plugin, source: extra.source ?? 'user' });

  test('blocks anything that sends, spends, publishes, trades or writes live data', () => {
    for (const id of [
      'instantly',
      'apollo:prospect',
      'apollo:sequence-load',
      'apollo:enrich-lead',
      'stripe',
      'carta-cap-table:carta-issuance',
      'ruflo-neural-trader:trader-signal',
      'postiz:postiz',
      'zapier:zapier-explore',
      'crm-mcp',
      'slack-by-salesforce:slack-messaging',
      'twilio-developer-kit:twilio-sms-send-message',
      'twilio-developer-kit:twilio-sendgrid-email-send',
      'small-business:pay-the-bills',
      'small-business:invoice-chase',
      'small-business:speed-to-lead',
      'small-business:reactivate',
      'small-business:outreach-composer',
      'runway-api:runway-dev',
      'daloopa:dcf',
      'sp-global:tear-sheet',
      'bigdata-com:bigdata-quick-take',
      'zoominfo:enrich-contact',
      'canva:edit-design',
      'adobe-for-creativity:adobe',
      'figma:figma-use',
      'captions',
      'subtitles',
      'transcript',
      'transcriptapi',
      'video-transcript',
      'youtube-channels',
      'yt',
    ]) {
      const r = rule(id);
      assert.equal(r.autoPick, false, `${id} should never be picked automatically`);
      assert.ok(r.blockReason && r.blockReason.length > 10, `${id} needs a reason`);
    }
  });

  test('keeps safe skills, advisors and drafting skills', () => {
    for (const id of [
      'human-writing',
      'nemesis',
      'superpowers:systematic-debugging',
      'yt-script',
      'twilio-developer-kit:twilio-sendgrid-deliverability-advisor',
      'twilio-developer-kit:twilio-numbers-senders',
      'small-business:monday-brief',
      'small-business:marketing-monday',
      'sales:pipeline-review',
      'qa-review',
    ]) {
      assert.equal(rule(id).autoPick, true, `${id} should stay automatic`);
    }
  });

  test('categorises by keywords with sensible overrides', () => {
    assert.equal(categorize({ id: 'playwright-automation', name: 'playwright-automation', description: 'Write browser tests' }), 'testing');
    assert.equal(categorize({ id: 'searchfit-seo:seo-audit', name: 'seo-audit', description: 'Audit a site' }), 'marketing');
    assert.equal(categorize({ id: 'mattpocock-skills:tdd', name: 'tdd', description: 'Test-driven development loop' }), 'testing');
    assert.equal(categorize({ id: 'nemesis', name: 'nemesis', description: 'Elite full-stack developer' }), 'fixing');
    assert.equal(categorize({ id: 'zzz', name: 'zzz', description: 'Nothing recognisable here' }), 'other');
  });
});

describe('probe', () => {
  const raw = (id: string, aliases: string[] = []): RawSkill => ({ id, aliases, name: id, description: '', source: 'user' });
  const fillers = Array.from({ length: 10 }, (_, i) => `filler-${i}`);

  test('reconciles: renames to the reported spelling, marks unloaded skills and adds bundled ones', () => {
    const probe: ProbeResult = {
      at: new Date().toISOString(),
      skills: ['a', 'b-alt', 'security-review', ...fillers],
      commands: [{ name: 'security-review', description: 'Reviews pending changes for security issues.' }],
      plugins: [],
    };
    const skills = [raw('a'), raw('b', ['b-alt']), raw('c'), ...fillers.map((f) => raw(f))];
    const full = reconcileWithProbe(skills, probe, 'full');
    assert.ok(full.skills.some((s) => s.id === 'b-alt' && s.aliases.includes('b')));
    assert.deepEqual([...full.notLoaded], ['c']);
    const bundled = full.skills.find((s) => s.id === 'security-review');
    assert.equal(bundled?.source, 'bundled');
    assert.equal(bundled?.description, 'Reviews pending changes for security issues.');
    assert.equal(reconcileWithProbe(skills, probe, 'additive').notLoaded.size, 0);
    assert.equal(reconcileWithProbe(skills, { ...probe, skills: ['a'] }, 'full').applied, false);
    // A command Claude Code lists as a slash command counts as loaded, and slash commands never become bundled skills.
    const typed = reconcileWithProbe(skills, { ...probe, slashCommands: ['c', 'compact'] }, 'full');
    assert.equal(typed.notLoaded.size, 0);
    assert.ok(!typed.skills.some((s) => s.id === 'compact'));
  });

  test('a successful probe marks skills Claude Code does not load and is saved', async () => {
    const base = await createCatalogueWith(opts());
    const loaded = base
      .skills()
      .map((s) => s.id)
      .filter((id) => id !== 'cmd-one');
    let calls = 0;
    const cat = await createCatalogueWith(
      opts({
        dataDir: path.join(tmp, 'data-probe'),
        probeDelayMs: 600_000,
        probe: async () => {
          calls++;
          return { at: new Date().toISOString(), skills: [...loaded, 'security-review'], commands: [], plugins: [] };
        },
      }),
    );
    assert.equal(await cat.probeLoadable(), true);
    assert.equal(calls, 1);
    assert.equal(cat.skill('cmd-one')?.autoPick, false);
    assert.equal(cat.skill('cmd-one')?.blockReason, NOT_LOADED);
    assert.equal(cat.skill('security-review')?.source, 'bundled');
    assert.equal(cat.skill('alpha')?.autoPick, true);
    await waitForFile(path.join(tmp, 'data-probe', 'skill-probe.json'));
  });

  test('a failed probe changes nothing', async () => {
    const cat = await createCatalogueWith(opts({ dataDir: path.join(tmp, 'data-fail'), probeDelayMs: 600_000, probe: async () => null }));
    assert.equal(await cat.probeLoadable(), false);
    assert.equal(cat.skill('cmd-one')?.autoPick, true);
    const throwing = await createCatalogueWith(
      opts({
        dataDir: path.join(tmp, 'data-throw'),
        probeDelayMs: 600_000,
        probe: async () => {
          throw new Error('boom');
        },
      }),
    );
    assert.equal(await throwing.probeLoadable(), false);
    assert.ok(throwing.skills().length > 5);
  });
});

describe('MCP servers', () => {
  test('records scope, auth, risk, usability and autoPick without secrets', async () => {
    const cat = await createCatalogueWith(opts());
    const by = new Map(cat.mcpServers().map((m) => [m.name, m]));
    assert.equal(by.get('dashed')?.scope, 'dashed');
    assert.equal(by.get('dashed')?.transport, 'sdk');
    assert.equal(by.get('playwright')?.usable, true);
    assert.equal(by.get('playwright')?.autoPick, true);
    assert.equal(by.get('markitdown')?.risk, 'read');
    assert.equal(by.get('markitdown')?.autoPick, true);
    assert.equal(by.get('instantly')?.auth, 'env');
    assert.equal(by.get('instantly')?.usable, true);
    assert.equal(by.get('instantly')?.autoPick, false);
    assert.equal(by.get('github')?.scope, 'user'); // the user definition wins over the project one
    assert.equal(by.get('github')?.auth, 'env');
    assert.equal(by.get('crm-ops')?.auth, 'oauth');
    assert.equal(by.get('crm-ops')?.usable, false);
    assert.equal(by.get('missingcmd')?.usable, false);
    assert.equal(by.get('needsvar')?.usable, false);
    assert.match(by.get('needsvar')?.note ?? '', /NOT_SET_ANYWHERE_123/);
    assert.equal(by.get('product-docs')?.scope, 'project');
    assert.equal(by.get('product-docs')?.usable, true);
    assert.equal(by.get('product-docs')?.risk, 'read');
    assert.equal(by.get('product-docs')?.autoPick, false);
    assert.equal(by.get('deep')?.scope, 'project');
    assert.equal(by.has('toodeep'), false);
    assert.equal(by.has('localonly'), false);
    assert.equal(by.get('plugin_toolkit_helper')?.scope, 'plugin');
    assert.equal(by.get('plugin_toolkit_helper')?.usable, true);
    assert.equal(by.get('plugin_sales_gmail')?.usable, false);
    const shown = JSON.stringify(cat.mcpServers());
    for (const secret of [FAKE_INSTANTLY, FAKE_GH, LITERAL_DOCS, 'abc123']) assert.ok(!shown.includes(secret), `leaked ${secret}`);
  });

  test('mcpConfigs expands env in memory, isolates Playwright and passes a stdio server its env', async () => {
    const cat = await createCatalogueWith(opts());
    const { configs, skipped } = cat.mcpConfigs(['playwright', 'instantly', 'product-docs', 'github', 'crm-ops', 'missingcmd', 'nope', 'dashed', 'plugin_toolkit_helper']);
    assert.deepEqual(configs.playwright, { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest', '--isolated'] });
    const instantly = configs.instantly;
    assert.ok(instantly && instantly.type === 'stdio');
    assert.equal(instantly.env?.INSTANTLY_API_KEY, FAKE_INSTANTLY);
    const docs = configs['product-docs'];
    assert.ok(docs && docs.type === 'stdio');
    assert.equal(docs.env?.MCP_MODE, 'stdio');
    assert.equal(docs.env?.DOCS_API_KEY, 'docs-fake-key-0123456789');
    const gh = configs.github;
    assert.ok(gh && gh.type === 'http');
    assert.equal(gh.headers?.Authorization, `Bearer ${FAKE_GH}`);
    const helper = configs.plugin_toolkit_helper;
    assert.ok(helper && helper.type === 'stdio');
    assert.equal(helper.args?.[0], `${path.join(tmp, 'plug', 'toolkit')}/server.js`);
    assert.deepEqual(skipped.sort(), ['crm-ops', 'missingcmd', 'nope']);
    assert.equal('dashed' in configs, false);
    // Calling twice never adds --isolated twice.
    assert.deepEqual(cat.mcpConfigs(['playwright']).configs.playwright, configs.playwright);
  });
});
