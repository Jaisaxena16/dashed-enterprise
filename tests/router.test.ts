// Skill Router tests with a stub catalogue and a stub structured(): scoring, the model path,
// validation of its answer, every fallback, the cache, and suggestions for the agent editor.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentDef, McpServerInfo, SkillCategory, SkillInfo } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import type { SkillCatalogue, StructuredFn, StructuredRequest } from '../server/contracts.ts';
import { SkillIndex, createRouterWith, namedIn, tokenize } from '../server/skills/router.ts';

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

function skill(id: string, category: SkillCategory, description: string, extra: Partial<SkillInfo> = {}): SkillInfo {
  return { id, name: id.includes(':') ? id.split(':')[1] : id, description, source: id.includes(':') ? id.split(':')[0] : 'user', category, autoPick: true, ...extra };
}

const SKILLS: SkillInfo[] = [
  skill('nemesis', 'fixing', 'Elite full-stack developer for robust builds and hard bugs.'),
  skill('superpowers:systematic-debugging', 'fixing', 'Find the root cause of any bug or test failure before proposing fixes.'),
  skill('e2e-testing', 'testing', 'Playwright end-to-end testing patterns for browser tests of a user flow.'),
  skill('superpowers:test-driven-development', 'testing', 'Write the failing test first, then the code that makes it pass.'),
  skill('code-review', 'review', 'Review local uncommitted changes or a pull request.'),
  skill('frontend-design', 'design', 'Distinctive, production-grade frontend interfaces and landing pages.'),
  skill('ui-ux-pro-max', 'design', 'UI and UX design intelligence: colour, typography, layout and accessibility.'),
  skill('deep-research', 'research', 'Multi-source research with citations on any market or competitor question.'),
  skill('company-research', 'research', 'Research a company: overview, news and competitors.'),
  skill('bug-hunter', 'fixing', 'Find the bug behind a failing check and fix it.'),
  skill('human-writing', 'writing', 'Write plain, human prose without AI tells.'),
  skill('linkedin-marketing', 'marketing', 'Draft LinkedIn posts and comments in your voice.'),
  skill('roadmap-planning', 'planning', 'Plan a roadmap and prioritise the backlog.'),
  skill('error-handling', 'robustness', 'Robust error handling, retries and circuit breakers.'),
  skill('plan', 'planning', 'Restate requirements and create a step-by-step plan.'),
  skill('instantly', 'marketing', 'Send cold email campaigns with Instantly.', { autoPick: false, blockReason: 'It sends email.' }),
  skill('stripe', 'finance', 'Stripe payment links and test failing payments.', { autoPick: false, blockReason: 'It works with payments.' }),
];

const SERVERS: McpServerInfo[] = [
  { name: 'dashed', scope: 'dashed', transport: 'sdk', auth: 'none', risk: 'write', usable: true, autoPick: false },
  { name: 'playwright', scope: 'user', transport: 'stdio', auth: 'none', risk: 'external', usable: true, autoPick: true, note: 'Drives a private browser.' },
  { name: 'markitdown', scope: 'user', transport: 'stdio', auth: 'none', risk: 'read', usable: true, autoPick: true, note: 'Reads documents.' },
  { name: 'docs-mcp', scope: 'project', transport: 'stdio', auth: 'none', risk: 'read', usable: true, autoPick: false, note: 'Product docs.' },
  { name: 'crm-ops', scope: 'user', transport: 'http', auth: 'oauth', risk: 'write', usable: false, autoPick: false },
  { name: 'aimlapi', scope: 'user', transport: 'http', auth: 'env', risk: 'spend', usable: true, autoPick: false },
];

function catalogue(skills = SKILLS, servers = SERVERS, overrides: Partial<SkillCatalogue> = {}): SkillCatalogue {
  const byId = new Map(skills.map((s) => [s.id, s]));
  return {
    skills: () => skills,
    skill: (id) => byId.get(id),
    mcpServers: () => servers,
    mcpConfigs: () => ({ configs: {}, skipped: [] }),
    skillRoots: () => [],
    refresh: async () => undefined,
    ...overrides,
  };
}

function agent(extra: Partial<AgentDef> = {}): AgentDef {
  return {
    id: 'fixer',
    name: 'Fixer',
    role: 'Finds the root cause of a bug and fixes it with the smallest safe change.',
    instructions: '',
    color: '#4C7CF0',
    icon: 'wrench',
    model: 'claude-sonnet-5-5',
    level: 'change',
    allowWeb: false,
    allowShell: false,
    coreSkills: ['nemesis', 'missing-skill'],
    skillMode: 'auto',
    mcpServers: [],
    dashedTools: ['git', 'tests'],
    useWorktree: true,
    maxTurns: 80,
    autoStart: false,
    source: 'builtin',
    runtime: 'claude-agent-sdk',
    builtin: true,
    createdAt: '2026-11-16T00:00:00.000Z',
    updatedAt: '2026-11-16T00:00:00.000Z',
    ...extra,
  };
}

function structuredStub(answer: (req: StructuredRequest) => unknown): { fn: StructuredFn; calls: StructuredRequest[] } {
  const calls: StructuredRequest[] = [];
  const fn = (async (req: StructuredRequest) => {
    calls.push(req);
    const value = answer(req);
    if (value instanceof Error) throw value;
    return { value };
  }) as StructuredFn;
  return { fn, calls };
}

function router(structured: StructuredFn, cat = catalogue(), opts: { timeoutMs?: number; now?: () => number } = {}) {
  return createRouterWith({ log: quiet, catalogue: cat, structured, settings: () => ({ ...DEFAULT_SETTINGS }) }, opts);
}

const TASK = 'The checkout test is failing in Playwright after the last change. Find the bug and fix it.';

describe('text and scoring', () => {
  test('tokenises without stop words and with light stemming', () => {
    assert.deepEqual(tokenize('Testing the failing tests and debugging'), ['test', 'fail', 'test', 'debug']);
    assert.deepEqual(tokenize('UI review for the booking workflows'), ['ui', 'review', 'book', 'workflow']);
  });

  test('a skill counts as named only on purpose', () => {
    assert.equal(namedIn('nemesis', 'please use nemesis for this'), true);
    assert.equal(namedIn('plan', 'plan the migration'), false);
    assert.equal(namedIn('plan', 'run /plan first'), true);
    assert.equal(namedIn('code-review', 'do a code-review of it'), true);
  });

  test('ranks the skills that fit the task and never scores blocked ones', () => {
    const index = new SkillIndex(SKILLS);
    const originals = new Map<string, string>();
    const query = new Map(tokenize(TASK, originals).map((t) => [t, 1]));
    const ranked = index.score(query, originals, { fit: new Set<SkillCategory>(['fixing', 'testing']) });
    const ids = ranked.map((r) => r.skill.id);
    assert.ok(ids.indexOf('e2e-testing') < 3, `e2e-testing ranked ${ids.indexOf('e2e-testing')}`);
    assert.ok(ids.includes('superpowers:systematic-debugging'));
    assert.ok(!ids.includes('stripe') && !ids.includes('instantly'));
    assert.ok(ranked[0].terms.length > 0);
  });
});

describe('pick', () => {
  test('skillMode only returns the core skills that exist and the agent servers, without asking the model', async () => {
    const s = structuredStub(() => ({ skills: [], mcpServers: [], reasons: {} }));
    const pick = await router(s.fn).pick(agent({ skillMode: 'only', mcpServers: ['playwright', 'crm-ops', 'dashed'] }), TASK);
    assert.equal(pick.method, 'core');
    assert.deepEqual(pick.skills, ['nemesis']);
    assert.deepEqual(pick.mcpServers, ['playwright']);
    assert.equal(s.calls.length, 0);
  });

  test('the model chooses from the candidates; invalid ids and servers are dropped', async () => {
    const s = structuredStub(() => ({
      skills: ['e2e-testing', 'not-a-candidate', 'instantly'],
      mcpServers: ['playwright', 'aimlapi'],
      reasons: { 'e2e-testing': 'The failing test is a Playwright browser test.', playwright: 'Reproduce it in a browser.' },
    }));
    const pick = await router(s.fn).pick(agent(), TASK);
    assert.equal(pick.method, 'model');
    assert.deepEqual(pick.skills, ['nemesis', 'e2e-testing']);
    assert.deepEqual(pick.mcpServers, ['playwright']);
    assert.equal(pick.reasons['e2e-testing'], 'The failing test is a Playwright browser test.');
    assert.equal(pick.reasons.nemesis, 'Core skill for this agent.');
    const req = s.calls[0];
    assert.equal(req.model, DEFAULT_SETTINGS.routerModel);
    assert.match(req.prompt, /<task>[\s\S]*checkout test[\s\S]*<\/task>/);
    const props = req.schema.properties as Record<string, { items: { enum?: string[] }; maxItems?: number }>;
    assert.ok(props.skills.items.enum?.includes('e2e-testing'));
    assert.ok(!props.skills.items.enum?.includes('nemesis'), 'core skills are not candidates');
    assert.ok(!props.skills.items.enum?.includes('instantly'), 'blocked skills are never candidates');
    assert.equal(props.skills.maxItems, 8);
    assert.deepEqual(props.mcpServers.items.enum?.sort(), ['markitdown', 'playwright']);
  });

  test('falls back to core plus the top 4 when the model only returns invalid ids', async () => {
    const s = structuredStub(() => ({ skills: ['made-up', 'also-made-up'], mcpServers: [], reasons: {} }));
    const pick = await router(s.fn).pick(agent(), TASK);
    assert.equal(pick.method, 'scored');
    assert.equal(pick.skills[0], 'nemesis');
    assert.equal(pick.skills.length, 5);
    assert.ok(pick.skills.includes('e2e-testing'));
    assert.ok(pick.mcpServers.includes('playwright'), 'the fallback adds Playwright for browser work');
  });

  test('falls back when the model call fails', async () => {
    const s = structuredStub(() => new Error('rate limited'));
    const pick = await router(s.fn).pick(agent(), TASK);
    assert.equal(pick.method, 'scored');
    assert.equal(pick.skills.length, 5);
  });

  test('falls back when the model takes too long', async () => {
    const never = (() => new Promise(() => undefined)) as StructuredFn;
    const started = Date.now();
    const pick = await router(never, catalogue(), { timeoutMs: 60 }).pick(agent(), TASK);
    assert.equal(pick.method, 'scored');
    assert.ok(Date.now() - started < 5_000);
  });

  test('caches a pick for ten minutes per agent and text', async () => {
    let now = 1_000_000;
    const s = structuredStub(() => ({ skills: ['e2e-testing'], mcpServers: [], reasons: {} }));
    const r = router(s.fn, catalogue(), { now: () => now });
    const a = await r.pick(agent(), TASK);
    const b = await r.pick(agent(), TASK);
    assert.deepEqual(a, b);
    assert.equal(s.calls.length, 1);
    await r.pick(agent(), `${TASK} Also check the cart.`);
    assert.equal(s.calls.length, 2);
    await r.pick(agent({ updatedAt: '2026-11-17T00:00:00.000Z' }), TASK);
    assert.equal(s.calls.length, 3, 'editing the agent invalidates its cached picks');
    now += 11 * 60_000;
    await r.pick(agent(), TASK);
    assert.equal(s.calls.length, 4);
  });

  test('a cached pick is not reused once a skill or an MCP server it may hold has gone', async () => {
    let skills = SKILLS;
    let servers = SERVERS;
    const cat = catalogue(SKILLS, SERVERS, { skills: () => skills, skill: (id) => skills.find((x) => x.id === id), mcpServers: () => servers });
    // The stub picks e2e-testing and playwright whenever they are on offer.
    const s = structuredStub((req) => ({
      skills: req.prompt.includes('- e2e-testing:') ? ['e2e-testing'] : [],
      mcpServers: req.prompt.includes('- playwright:') ? ['playwright'] : [],
      reasons: {},
    }));
    const r = router(s.fn, cat);
    const first = await r.pick(agent(), TASK);
    assert.ok(first.skills.includes('e2e-testing'));
    assert.ok(first.mcpServers.includes('playwright'));
    // One skill removed and another added: the same number of skills.
    skills = [...SKILLS.filter((x) => x.id !== 'e2e-testing'), skill('cypress-testing', 'testing', 'Cypress tests for a browser flow.')];
    const second = await r.pick(agent(), TASK);
    assert.equal(s.calls.length, 2, 'a new catalogue is a new pick');
    assert.ok(!second.skills.includes('e2e-testing'));
    // The browser server signed out (still listed, no longer usable).
    servers = SERVERS.map((m) => (m.name === 'playwright' ? { ...m, usable: false } : m));
    const third = await r.pick(agent(), TASK);
    assert.equal(s.calls.length, 3);
    assert.ok(!third.mcpServers.includes('playwright'));
    // Nothing changed: the cache answers.
    await r.pick(agent(), TASK);
    assert.equal(s.calls.length, 3);
  });

  test('never throws, even when the catalogue does', async () => {
    const broken = catalogue(SKILLS, SERVERS, {
      skills: () => {
        throw new Error('disk gone');
      },
    });
    const s = structuredStub(() => ({ skills: [], mcpServers: [], reasons: {} }));
    const pick = await router(s.fn, broken).pick(agent(), TASK);
    assert.equal(pick.method, 'core');
    assert.deepEqual(pick.skills, ['nemesis']);
  });

  test('a named skill is boosted into the candidates', async () => {
    const s = structuredStub((req) => {
      const props = req.schema.properties as Record<string, { items: { enum?: string[] } }>;
      return { skills: props.skills.items.enum?.includes('human-writing') ? ['human-writing'] : [], mcpServers: [], reasons: {} };
    });
    const pick = await router(s.fn).pick(agent(), 'Tidy the error message copy, use human-writing for the wording.');
    assert.ok(pick.skills.includes('human-writing'));
  });
});

describe('suggest', () => {
  const s = structuredStub(() => ({}));
  const r = router(s.fn);

  test('suggests skills, servers, tool groups and a change level for code work', async () => {
    const res = await r.suggest({ name: 'Bug hunter', role: 'Fixes bugs in the website code and adds Playwright tests for each fix.' });
    assert.ok(res.skills.length > 0 && res.skills.length <= 12);
    assert.ok(res.skills.every((x) => x.reason.length > 5));
    assert.ok(res.skills.every((x) => !['instantly', 'stripe'].includes(x.id)));
    assert.ok(res.dashedTools.includes('git'));
    assert.ok(res.dashedTools.includes('tests'));
    assert.ok(res.mcpServers.some((m) => m.name === 'playwright'));
    assert.ok(!res.mcpServers.some((m) => m.name === 'aimlapi'));
    assert.equal(res.level, 'change');
    assert.equal(s.calls.length, 0, 'suggestions never call the model');
  });

  test('reviewing code stays read-only but still gets the git tools', async () => {
    const res = await r.suggest({ name: 'Reviewer', role: 'Reviews code changes for bugs, security holes and needless complexity.' });
    assert.equal(res.level, 'read');
    assert.ok(res.dashedTools.includes('git'));
  });

  test('research is read-only with web access', async () => {
    const res = await r.suggest({ role: 'Researches competitors and market trends for retailers.' });
    assert.equal(res.level, 'read');
    assert.equal(res.allowWeb, true);
    assert.ok(res.skills.some((x) => x.id === 'deep-research' || x.id === 'company-research'));
  });

  test('tracker work maps to the notion tool group', async () => {
    assert.ok((await r.suggest({ role: 'Keeps the project tracker tasks and approvals up to date.' })).dashedTools.includes('notion'));
  });

  test('empty input gives empty suggestions', async () => {
    const res = await r.suggest({});
    assert.deepEqual(res, { skills: [], mcpServers: [], dashedTools: [], level: 'read', allowWeb: false });
  });
});
