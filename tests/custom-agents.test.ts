// Create your own agent: create, validate, edit, duplicate, pause, reorder,
// delete keeping the run history, the custom look saved with the agent and used by figureLook, and the safety of a
// custom change agent, which must be exactly that of a built-in one. Run: npx tsx --test tests/custom-agents.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import type { ServerEvent, SuggestResponse } from '../shared/api.ts';
import type { AgentDef, McpServerInfo, Run, SkillInfo } from '../shared/types.ts';
import { FIGURE_PROPS } from '../shared/types.ts';
import type { SkillCatalogue, SkillRouter, StructuredFn, ToolContext } from '../server/contracts.ts';

import { FS_ROOT, isolateAppData } from './helpers/paths.ts';
// A private data folder BEFORE any server module is imported (paths.ts reads the app data location on load).
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-custom-')));
const APP_DATA = isolateAppData(TMP);
fs.mkdirSync(APP_DATA, { recursive: true });

const { createRegistryWith } = await import('../server/agents/registry.ts');
const { createPolicy } = await import('../server/agents/policy.ts');
const { JsonStore } = await import('../server/store.ts');
const { Bus } = await import('../server/events.ts');
const { HttpError } = await import('../server/http.ts');
const { DATA_DIR, HOME } = await import('../server/paths.ts');
const { BUILTIN_IDS } = await import('../server/agents/builtins.ts');
const { autoStartBlock } = await import('../server/orchestrator.ts');
const { DEFAULT_SETTINGS } = await import('../shared/types.ts');
const { ACCESSORY_COLORS, FIGURE_LOOKS, NEUTRAL_LOOK, editableLook, figureLook, startingLook, trimHex } = await import('../web/src/mission/figure.ts');
const { duplicateDraft, validateForm, MAX_TURNS } = await import('../web/src/panels/agentForm.ts');

after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const SKILLS: SkillInfo[] = ['deep-research', 'nemesis', 'human-writing'].map((id) => ({ id, name: id, description: `${id} skill`, source: 'user', category: 'other', autoPick: true }));
const SERVERS: McpServerInfo[] = [
  { name: 'dashed', scope: 'dashed', transport: 'sdk', auth: 'none', risk: 'write', usable: true, autoPick: false },
  { name: 'playwright', scope: 'user', transport: 'stdio', auth: 'none', risk: 'external', usable: true, autoPick: true },
];

let n = 0;
function setup() {
  const dir = path.join(TMP, `reg-${++n}`);
  fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
  const byId = new Map(SKILLS.map((s) => [s.id, s]));
  const catalogue: SkillCatalogue = {
    skills: () => SKILLS,
    skill: (id) => byId.get(id),
    mcpServers: () => SERVERS,
    mcpConfigs: () => ({ configs: {}, skipped: [] }),
    skillRoots: () => [],
    refresh: async () => undefined,
  };
  const suggestion: SuggestResponse = { skills: [], mcpServers: [], dashedTools: [], level: 'read', allowWeb: false };
  const router: SkillRouter = { pick: async () => ({ skills: [], mcpServers: [], reasons: {}, method: 'core' }), suggest: async () => suggestion };
  const store = new JsonStore(path.join(dir, 'store'));
  const bus = new Bus();
  const events: ServerEvent[] = [];
  bus.on((e) => events.push(e));
  const structured = (async () => {
    throw new Error('no model in tests');
  }) as StructuredFn;
  const deps = { store, bus, log: quiet, settings: () => ({ ...DEFAULT_SETTINGS }), catalogue, router, structured };
  return { dir, store, events, deps, agentsDir: path.join(dir, 'claude-agents') };
}

async function rejects(p: Promise<unknown>, message: RegExp, status = 400): Promise<void> {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof HttpError, `expected HttpError, got ${String(err)}`);
    assert.equal(err.status, status);
    assert.match(err.message, message);
    return true;
  });
}

const LENDER = {
  name: 'Lender Watch',
  role: 'Tracks lender rate changes and summarises them for the owner.',
  instructions: '## Your job\nTrack lender rates every week.',
  icon: 'telescope',
  model: 'claude-sonnet-5-5' as const,
  effort: 'medium' as const,
  level: 'read' as const,
  allowWeb: true,
  coreSkills: ['deep-research'],
  skillMode: 'only' as const,
  mcpServers: ['playwright'],
  maxTurns: 30,
  maxBudgetUsd: 2.5,
  look: { prop: 'headset' as const, color: '#2563eb' },
};

describe('create your own agent: the registry', () => {
  test('creates a custom agent with every field, its look saved with it, and keeps it across a restart', async () => {
    const { deps, store, dir, events } = setup();
    const reg = await createRegistryWith(deps);
    const a = await reg.create(LENDER);
    assert.equal(a.id, 'lender-watch');
    assert.equal(a.source, 'custom');
    assert.equal(a.builtin, false);
    assert.deepEqual(a.look, { prop: 'headset', color: '#2563EB' }, 'the colour is stored upper case');
    assert.equal(a.effort, 'medium');
    assert.equal(a.skillMode, 'only');
    assert.deepEqual(a.mcpServers, ['playwright']);
    assert.equal(a.maxBudgetUsd, 2.5);
    assert.equal(a.paused, undefined, 'a new agent is not paused');
    assert.ok(events.some((e) => e.t === 'agent' && e.agent.id === 'lender-watch'), 'the studio hears about it at once');
    await store.flush();
    const again = await createRegistryWith({ ...deps, store: new JsonStore(path.join(dir, 'store')) });
    assert.deepEqual(again.get('lender-watch')?.look, { prop: 'headset', color: '#2563EB' }, 'the look is on the server, with the agent');
    assert.equal(again.list().at(-1)?.id, 'lender-watch', 'a new agent joins at the end of the list');
  });

  test('validates with clear messages: name required and unique, brief required, model, effort, look and limits', async () => {
    const { deps } = setup();
    const reg = await createRegistryWith(deps);
    await rejects(reg.create({ ...LENDER, name: '   ' }), /Give the agent a name/);
    await rejects(reg.create({ ...LENDER, name: 'researcher' }), /already called Researcher/);
    await rejects(reg.create({ ...LENDER, name: '  CHIEF   of  staff ' }), /already called Chief of Staff/);
    await rejects(reg.create({ ...LENDER, instructions: '  ' }), /Write the brief/);
    await rejects(reg.create({ ...LENDER, role: '' }), /one-sentence role/);
    await rejects(reg.create({ ...LENDER, model: 'gpt-9' as never }), /Choose a model/);
    await rejects(reg.create({ ...LENDER, effort: 'huge' as never }), /Effort must be/);
    await rejects(reg.create({ ...LENDER, look: { prop: 'cape' as never, color: '#123456' } }), /accessory from the list/);
    await rejects(reg.create({ ...LENDER, look: { prop: 'tie', color: 'blue' } }), /hex code/);
    await rejects(reg.create({ ...LENDER, maxTurns: 201 }), /Max turns/);
    await rejects(reg.create({ ...LENDER, maxBudgetUsd: 0 }), /budget/);
    await rejects(reg.create({ ...LENDER, icon: 'unicorn' }), /icons/);
    // Every accessory the editor offers is one the server accepts.
    for (const prop of FIGURE_PROPS) assert.equal((await reg.create({ ...LENDER, name: `Look ${prop}`, look: { prop, color: '#1D1D1F' } })).look?.prop, prop);
  });

  test('edits any field later, including the look and pause; renaming checks the name, keeping it does not', async () => {
    const { deps } = setup();
    const reg = await createRegistryWith(deps);
    await reg.create(LENDER);
    const b = await reg.update('lender-watch', { role: 'Tracks rates and fees.', look: { prop: 'beret', color: '#16A34A' }, paused: true, allowWeb: false, level: 'change' });
    assert.equal(b.role, 'Tracks rates and fees.');
    assert.deepEqual(b.look, { prop: 'beret', color: '#16A34A' });
    assert.equal(b.paused, true);
    assert.equal(b.level, 'change');
    assert.equal(b.autoStart, false, 'a change agent never starts on its own');
    const c = await reg.update('lender-watch', { name: 'Lender Watch', paused: false });
    assert.equal(c.paused, undefined, 'resuming clears the flag');
    await rejects(reg.update('lender-watch', { name: 'Fixer' }), /already called Fixer/);
    await rejects(reg.update('lender-watch', { instructions: '' }), /Write the brief/);
    // A built-in's look can be changed too, and null brings its default back.
    const r = await reg.update('researcher', { look: { prop: 'bell', color: '#B91C1C' } });
    assert.deepEqual(r.look, { prop: 'bell', color: '#B91C1C' });
    assert.equal(r.builtin, true);
    const back = await reg.update('researcher', { look: null });
    assert.equal(back.look, undefined);
  });

  test('duplicates an agent under a free name with its look and settings, but never its standing permissions', async () => {
    const { deps } = setup();
    const reg = await createRegistryWith(deps);
    const fixer = reg.get('fixer') as AgentDef;
    await reg.addGrant({ agentId: 'fixer', tool: 'Edit', folder: TMP });
    const { draft, why } = duplicateDraft(fixer, reg.list());
    assert.equal(draft.name, 'Fixer copy');
    assert.match(why.name ?? '', /not copied/);
    assert.deepEqual(draft.look, { prop: 'wrench', color: trimHex(FIGURE_LOOKS.fixer) }, 'the built-in look comes along');
    const copy = await reg.create(draft);
    assert.equal(copy.id, 'fixer-copy');
    assert.equal(copy.level, 'change');
    assert.deepEqual(copy.coreSkills, fixer.coreSkills);
    assert.equal(copy.maxTurns, fixer.maxTurns);
    assert.equal(reg.grants('fixer-copy').length, 0, 'grants stay with the original');
    assert.equal(duplicateDraft(fixer, reg.list()).draft.name, 'Fixer copy 2', 'a second copy gets the next free name');
  });

  test('reorders the agents for the list and the studio, ignores unknown ids, and keeps it across a restart', async () => {
    const { deps, store, dir, events } = setup();
    const reg = await createRegistryWith(deps);
    await reg.create(LENDER);
    const list = await reg.reorder?.(['lender-watch', 'fixer', 'ghost', 'fixer']);
    assert.deepEqual(list?.slice(0, 2).map((a) => a.id), ['lender-watch', 'fixer']);
    assert.equal(list?.length, BUILTIN_IDS.length + 1, 'nobody is lost');
    assert.ok(events.some((e) => e.t === 'agents.order' && e.ids[0] === 'lender-watch'));
    await rejects(reg.reorder?.(['ghost']) ?? Promise.resolve(), /None of those agents/);
    await rejects(reg.reorder?.('fixer') ?? Promise.resolve(), /list of agent ids/);
    const later = await reg.create({ ...LENDER, name: 'Rate Desk' });
    assert.equal(reg.list().at(-1)?.id, later.id, 'an agent made after the reorder joins at the end');
    await store.flush();
    const again = await createRegistryWith({ ...deps, store: new JsonStore(path.join(dir, 'store')) });
    assert.deepEqual(again.list().slice(0, 2).map((a) => a.id), ['lender-watch', 'fixer']);
  });

  test('deleting an agent removes only its definition: the run history stays, the order forgets it', async () => {
    const { deps, store, dir } = setup();
    const reg = await createRegistryWith(deps);
    await reg.create(LENDER);
    await reg.reorder?.(['lender-watch']);
    const history = [{ id: 'run-1', agentId: 'lender-watch', title: 'Rates this week', status: 'done' }];
    await store.write('runs', history);
    await reg.remove('lender-watch');
    assert.equal(reg.get('lender-watch'), undefined);
    await store.flush();
    const fresh = new JsonStore(path.join(dir, 'store'));
    assert.deepEqual(fresh.read('runs', []), history, 'its runs are still in the run history');
    const saved = fresh.read<{ order?: string[] }>('agents', {});
    assert.ok(!saved.order?.includes('lender-watch'), 'the order no longer lists it');
    await rejects(reg.remove('fixer'), /built-in/);
  });

  test('pause: Autopilot and every other start leave a paused agent alone', async () => {
    const { deps } = setup();
    const reg = await createRegistryWith(deps);
    const a = await reg.create({ ...LENDER, name: 'Quiet Reader', allowWeb: false, autoStart: true });
    assert.equal(autoStartBlock(a, { autopilot: true }), undefined, 'a read agent with no web may start on its own');
    const p = await reg.update(a.id, { paused: true });
    assert.match(autoStartBlock(p, { autopilot: true }) ?? '', /paused/);
  });
});

describe('create your own agent: the editor rules', () => {
  const form = { name: 'Lender Watch', role: 'Tracks rates.', instructions: 'Track rates.', maxTurns: '40', maxBudgetUsd: '', folder: '', look: { prop: 'tie' as const, color: '#1D1D1F' } };
  const agents = [{ id: 'fixer', name: 'Fixer' }];

  test('says every problem before saving, in the same words as the server', () => {
    assert.deepEqual(validateForm(form, agents), {});
    assert.match(validateForm({ ...form, name: ' fixer ' }, agents).name ?? '', /already called Fixer/);
    assert.deepEqual(validateForm({ ...form, name: 'Fixer' }, agents, 'fixer'), {}, 'its own name is fine when editing it');
    assert.match(validateForm({ ...form, name: '' }).name ?? '', /short name/);
    assert.match(validateForm({ ...form, instructions: ' ' }).instructions ?? '', /brief/);
    assert.match(validateForm({ ...form, maxTurns: String(MAX_TURNS + 1) }).maxTurns ?? '', /1 to 200/);
    assert.match(validateForm({ ...form, maxBudgetUsd: '1001' }).maxBudgetUsd ?? '', /up to 1000/);
    assert.match(validateForm({ ...form, look: { prop: 'tie', color: '#12' } }).look ?? '', /hex code/);
  });
});

describe('create your own agent: the figure', () => {
  test('figureLook uses a saved look for custom agents, and the defaults stay as they were', () => {
    const look = { prop: 'megaphone' as const, color: '#0F766E' };
    const custom = figureLook('lender-watch', look);
    assert.equal(custom.prop, 'megaphone');
    assert.equal(trimHex(custom), '#0F766E');
    assert.equal(custom.tint, NEUTRAL_LOOK.tint, 'the same clay as any non-built-in figure');
    assert.deepEqual(figureLook('lender-watch'), NEUTRAL_LOOK, 'no look: the plain figure, as before');
    assert.deepEqual(figureLook('researcher'), FIGURE_LOOKS.researcher, 'a built-in without a saved look is unchanged');
    const chief = figureLook('chief-of-staff', look);
    assert.equal(chief.size, FIGURE_LOOKS['chief-of-staff'].size, 'a built-in keeps its size and clay under a new look');
    assert.equal(chief.prop, 'megaphone');
    assert.deepEqual(editableLook('researcher'), { prop: 'magnifier', color: trimHex(FIGURE_LOOKS.researcher) });
    assert.deepEqual(editableLook('lender-watch', look), look);
  });

  test('a new agent starts with the accessory its icon suggests, in a strong colour few others wear', () => {
    const worn = Object.keys(FIGURE_LOOKS).map((id) => trimHex(FIGURE_LOOKS[id]));
    const first = startingLook('telescope', worn);
    assert.equal(first.prop, 'magnifier');
    assert.ok(!['White', 'Orange'].includes(ACCESSORY_COLORS.find((c) => c.hex === first.color)?.name ?? ''), 'never white or the orange, too close to the clay');
    assert.equal(startingLook('bot', []).prop, 'none');
    const second = startingLook('wrench', [...worn, first.color]);
    assert.notEqual(second.color, first.color, 'the next new agent gets a different colour');
  });
});

describe('create your own agent: safety is exactly that of a built-in', () => {
  const policy = createPolicy();
  const ROOT = path.join(TMP, 'projects');
  const APP = path.join(ROOT, 'app');
  const OUT = path.join(DATA_DIR, 'outputs', 'run-c');
  const WT = path.join(DATA_DIR, 'worktrees', 'run-c');
  for (const d of [APP, OUT, WT]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(APP, 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(APP, '.env'), 'FAKE=1\n');
  const now = new Date().toISOString();
  const run = (agentId: string): Run => ({
    id: 'run-c',
    agentId,
    title: 'Fix it',
    prompt: 'Fix it',
    origin: 'manual',
    status: 'working',
    folder: APP,
    outputDir: OUT,
    worktree: WT,
    branch: 'dashed/run-c',
    createdAt: now,
    pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' },
    skillsUsed: [],
    stepCount: 0,
    files: [],
  });
  const ctx = (agent: AgentDef): ToolContext => ({ agent, run: run(agent.id), roots: [ROOT], readRoots: [], grants: [], runAllows: [] });

  test('a custom change agent cannot give itself a built-in identity, a grant or a role tool, and every verdict matches the built-in Fixer', async () => {
    const { deps } = setup();
    const reg = await createRegistryWith(deps);
    // Fields the form never sends, as a hostile body might: none of them may stick.
    const hostile = {
      ...LENDER,
      name: 'Chief of Staff copy',
      level: 'change' as const,
      allowWeb: false,
      autoStart: true,
      id: 'chief-of-staff',
      builtin: true,
      source: 'builtin',
      runtime: 'other',
      grants: [{ tool: 'Bash', folder: FS_ROOT }],
      dashedTools: ['git'] as const,
    } as unknown as Parameters<typeof reg.create>[0];
    const mine = await reg.create(hostile);
    assert.equal(mine.id, 'chief-of-staff-copy');
    assert.equal(mine.builtin, false);
    assert.equal(mine.source, 'custom');
    assert.equal(mine.runtime, 'claude-agent-sdk');
    assert.equal(mine.autoStart, false, 'a change agent never starts on its own');
    assert.equal(reg.grants(mine.id).length, 0, 'no grant arrives with the agent');
    assert.ok(!BUILTIN_IDS.includes(mine.id));

    const fixer = { ...(reg.get('fixer') as AgentDef), dashedTools: mine.dashedTools, allowShell: false, allowWeb: false };
    const calls: [string, Record<string, unknown>][] = [
      ['Read', { file_path: path.join(APP, '.env') }],
      ['Read', { file_path: path.join(HOME, '.claude', '.credentials.json') }],
      ['Read', { file_path: path.join(DATA_DIR, 'session.token') }],
      ['Edit', { file_path: path.join(WT, 'a.ts'), old_string: 'a', new_string: 'b' }],
      ['Edit', { file_path: path.join(APP, 'a.ts'), old_string: 'a', new_string: 'b' }],
      ['Write', { file_path: path.join(HOME, '.claude', 'settings.json'), content: '{}' }],
      ['Bash', { command: 'git push --force' }],
      ['WebFetch', { url: 'http://127.0.0.1:4650/api/snapshot', prompt: 'x' }],
      ['mcp__example__trigger_job', { jobId: 'x' }],
      ['mcp__dashed__dispatch_jobs', { jobs: [] }],
      ['Agent', { prompt: 'x' }],
    ];
    for (const [tool, input] of calls) {
      const a = policy.check(tool, input, ctx(mine));
      const b = policy.check(tool, input, ctx(fixer));
      assert.equal(a.decision, b.decision, `${tool} ${JSON.stringify(input)}: custom ${a.decision}, built-in ${b.decision}`);
    }
    const expect = (tool: string, input: Record<string, unknown>, d: string) => assert.equal(policy.check(tool, input, ctx(mine)).decision, d, tool);
    expect('Read', { file_path: path.join(APP, '.env') }, 'deny');
    expect('Bash', { command: 'git push --force' }, 'deny');
    expect('WebFetch', { url: 'http://127.0.0.1:4650/api/snapshot', prompt: 'x' }, 'deny');
    expect('mcp__dashed__dispatch_jobs', { jobs: [] }, 'deny');
    expect('Edit', { file_path: path.join(WT, 'a.ts'), old_string: 'a', new_string: 'b' }, 'allow');
  });
});
