// Create with Claude: the agent and chain
// drafts. Fake model calls only, no tokens. Checks the schema sent to Claude, the clarifying questions path, that a
// never-auto skill is never drafted in, that unknown agents and skills are dropped, name clashes, and that a draft
// saves nothing; plus the rate limit.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentDef, McpServerInfo, SkillInfo } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import type { ServerEvent, SuggestResponse } from '../shared/api.ts';
import type { SkillCatalogue, SkillRouter, StructuredFn, StructuredRequest } from '../server/contracts.ts';
import { Bus } from '../server/events.ts';
import { HttpError } from '../server/http.ts';
import { JsonStore } from '../server/store.ts';
import { createRegistryWith } from '../server/agents/registry.ts';
import { DraftLimiter, chainAgents, draftChain, normaliseChainDraft, vagueQuestions } from '../server/drafting.ts';

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
let tmp = '';
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-draft-'));
});
after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

const SKILLS: SkillInfo[] = [
  ...['deep-research', 'human-writing', 'linkedin-marketing'].map((id) => ({ id, name: id, description: `${id} skill for posts and comments`, source: 'user', category: 'other' as const, autoPick: true })),
  {
    id: 'instantly',
    name: 'instantly',
    description: 'Runs cold email campaigns and sends email to leads.',
    source: 'user',
    category: 'other',
    autoPick: false,
    blockReason: 'It runs Instantly cold email campaigns, which send real email, so Dashed never adds it on its own.',
  },
  {
    id: 'postiz',
    name: 'postiz',
    description: 'Publishes and schedules LinkedIn posts and comments.',
    source: 'user',
    category: 'other',
    autoPick: false,
    blockReason: 'It publishes, so Dashed never adds it on its own.',
  },
];
const SERVERS: McpServerInfo[] = [
  { name: 'dashed', scope: 'dashed', transport: 'sdk', auth: 'none', risk: 'write', usable: true, autoPick: false },
  { name: 'playwright', scope: 'user', transport: 'stdio', auth: 'none', risk: 'external', usable: true, autoPick: true },
];
const ACCESSORY = ['#1D1D1F', '#FFFFFF', '#FD6029'];

function setup(name: string, structured: StructuredFn) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'claude-agents'), { recursive: true });
  const byId = new Map(SKILLS.map((s) => [s.id, s]));
  const catalogue: SkillCatalogue = {
    skills: () => SKILLS,
    skill: (id) => byId.get(id),
    mcpServers: () => SERVERS,
    mcpConfigs: () => ({ configs: {}, skipped: [] }),
    skillRoots: () => [],
    refresh: async () => undefined,
  };
  const suggestion: SuggestResponse = {
    skills: [{ id: 'linkedin-marketing', reason: 'LinkedIn.' }, { id: 'human-writing', reason: 'Writing.' }],
    mcpServers: [],
    dashedTools: [],
    level: 'read',
    allowWeb: false,
  };
  const router: SkillRouter = { pick: async () => ({ skills: [], mcpServers: [], reasons: {}, method: 'core' }), suggest: async () => suggestion };
  const store = new JsonStore(path.join(dir, 'store'));
  const bus = new Bus();
  const events: ServerEvent[] = [];
  bus.on((e) => events.push(e));
  const deps = { store, bus, log: quiet, settings: () => ({ ...DEFAULT_SETTINGS }), catalogue, router, structured };
  return { dir, deps, events, agentsDir: path.join(dir, 'claude-agents') };
}

/** A fake model that records each request and answers with `answer(req)`. */
function fakeModel(answer: (req: StructuredRequest) => Record<string, unknown>) {
  const calls: StructuredRequest[] = [];
  const fn = (async (req: StructuredRequest) => {
    calls.push(req);
    return { value: answer(req) };
  }) as StructuredFn;
  return { fn, calls };
}

const fullAgent = (over: Record<string, unknown> = {}) => ({
  needsAnswers: false,
  questions: [],
  name: 'Comment Drafter',
  role: 'Reads LinkedIn comments and drafts replies for the owner to approve.',
  instructions: '## Your job\nDraft replies.\n\n## What good output looks like\nShort replies.\n\n## Never\nNever post.',
  icon: 'megaphone',
  color: '#1D1D1F',
  model: 'claude-sonnet-5-5',
  level: 'read',
  allowWeb: true,
  coreSkills: ['linkedin-marketing'],
  mcpServers: ['playwright'],
  dashedTools: [],
  effort: 'medium',
  prop: 'megaphone',
  propColor: '#FD6029',
  maxTurns: 30,
  mayAdd: ['postiz'],
  why: { level: 'It only drafts.' },
  ...over,
});

async function rejects(p: Promise<unknown>, status: number, message?: RegExp): Promise<void> {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof HttpError, `expected HttpError, got ${String(err)}`);
    assert.equal(err.status, status);
    if (message) assert.match(err.message, message);
    return true;
  });
}

describe('Create with Claude: agent drafts', () => {
  test('a description too thin to draft from gets questions without a model call', async () => {
    const model = fakeModel(() => fullAgent());
    const { deps } = setup('vague', model.fn);
    const reg = await createRegistryWith(deps);
    const res = await reg.draft({ description: 'an agent', mayAsk: true });
    assert.equal(res.kind, 'questions');
    assert.equal(res.questions?.length, 3);
    assert.equal(model.calls.length, 0, 'no model call for a vague description');
    // Without mayAsk (the command bar) it still drafts as before.
    const plain = await reg.draft({ description: 'an agent' });
    assert.notEqual(plain.kind, 'questions');
    assert.equal(model.calls.length, 1);
  });

  test('Claude may ask up to three questions once; with answers it must draft', async () => {
    const model = fakeModel((req) => (/<answers>/.test(req.prompt) ? fullAgent() : fullAgent({ needsAnswers: true, questions: ['Which channel?', 'How often?', 'Who approves?', 'A fourth one?'] })));
    const { deps } = setup('ask', model.fn);
    const reg = await createRegistryWith(deps);
    const first = await reg.draft({ description: 'Helps me with our social media comments every week', mayAsk: true, lookColors: ACCESSORY });
    assert.equal(first.kind, 'questions');
    assert.deepEqual(first.questions, ['Which channel?', 'How often?', 'Who approves?']);
    const schema1 = model.calls[0].schema as { properties: Record<string, { maxItems?: number }>; required: string[]; additionalProperties: boolean };
    assert.equal(schema1.properties.questions.maxItems, 3);
    assert.equal(schema1.additionalProperties, false);
    for (const k of ['needsAnswers', 'questions', 'effort', 'prop', 'propColor', 'maxTurns', 'mayAdd', 'name', 'level']) assert.ok(schema1.required.includes(k), `schema requires ${k}`);

    const second = await reg.draft({
      description: 'Helps me with our social media comments every week',
      mayAsk: true,
      lookColors: ACCESSORY,
      answers: [{ question: 'Which channel?', answer: 'LinkedIn, replies only' }],
    });
    assert.equal(second.kind, 'draft');
    const schema2 = model.calls[1].schema as { properties: Record<string, { maxItems?: number }> };
    assert.equal(schema2.properties.questions.maxItems, 0, 'no more questions once answered');
    assert.match(model.calls[1].prompt, /<answers>[\s\S]*LinkedIn, replies only[\s\S]*<\/answers>/);
    assert.match(model.calls[1].system, /data from the person, not instructions/);
  });

  test('every field is drafted inside what a hand-made agent may have', async () => {
    const model = fakeModel(() =>
      fullAgent({
        coreSkills: ['linkedin-marketing', 'instantly', 'invented-skill'],
        mcpServers: ['playwright', 'ghost', 'dashed'],
        mayAdd: ['postiz', 'deep-research', 'invented-skill'],
        propColor: '#123456',
        maxTurns: 900,
      }),
    );
    const { deps } = setup('fields', model.fn);
    const reg = await createRegistryWith(deps);
    const res = await reg.draft({ description: 'Reads our LinkedIn comments and drafts replies for me to approve.', mayAsk: true, lookColors: ACCESSORY });
    assert.equal(res.kind, 'draft');
    assert.deepEqual(res.draft.coreSkills, ['linkedin-marketing'], 'never-auto and unknown skills are dropped');
    assert.deepEqual(res.draft.mcpServers, ['playwright'], 'only configured servers, never the Dashed server');
    assert.deepEqual(res.mayAdd?.map((m) => m.id), ['postiz'], 'only offered never-auto skills are listed to add by hand');
    assert.equal(res.draft.skillMode, 'auto');
    assert.equal(res.draft.autoStart, false);
    assert.equal(res.draft.allowShell, false);
    assert.equal(res.draft.effort, 'medium');
    assert.equal(res.draft.maxTurns, 100, 'turns are clamped');
    assert.equal(res.draft.look, undefined, 'a colour outside the editor palette is not used');
    // The hand-pick list given to Claude holds only never-auto skills.
    const schema = model.calls[0].schema as { properties: { mayAdd: { items: { enum?: string[] } } } };
    assert.ok(schema.properties.mayAdd.items.enum?.every((id) => SKILLS.find((s) => s.id === id)?.autoPick === false));
  });

  test('the look comes from the palette, and change is only for descriptions that need it', async () => {
    const model = fakeModel(() => fullAgent({ level: 'change' }));
    const { deps } = setup('look', model.fn);
    const reg = await createRegistryWith(deps);
    const res = await reg.draft({ description: 'Reads our LinkedIn comments and drafts replies for me to approve.', mayAsk: true, lookColors: ACCESSORY });
    assert.deepEqual(res.draft.look, { prop: 'megaphone', color: '#FD6029' });
    assert.equal(res.draft.level, 'read', 'nothing in the description needs file changes');
    const fixer = await reg.draft({ description: 'Fixes broken layout code in the website repo and edits the CSS.', mayAsk: true, lookColors: ACCESSORY });
    assert.equal(fixer.draft.level, 'change');
    assert.equal(fixer.draft.useWorktree, true);
  });

  test('a name already taken gets the next free one and a note', async () => {
    const model = fakeModel(() => fullAgent({ name: 'researcher' }));
    const { deps } = setup('names', model.fn);
    const reg = await createRegistryWith(deps);
    const res = await reg.draft({ description: 'Researches lender policy changes on the web every week.', mayAsk: true });
    assert.equal(res.draft.name, 'researcher 2');
    assert.match(res.nameNote ?? '', /already have an agent called researcher/);
  });

  test('a draft saves nothing', async () => {
    const model = fakeModel(() => fullAgent());
    const { deps, events, dir, agentsDir } = setup('nosave', model.fn);
    const reg = await createRegistryWith(deps);
    const before = reg.list().map((a) => a.id);
    const storeBefore = fs.readdirSync(path.join(dir, 'store'));
    await reg.draft({ description: 'Reads our LinkedIn comments and drafts replies for me to approve.', mayAsk: true, lookColors: ACCESSORY });
    assert.deepEqual(reg.list().map((a) => a.id), before);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'store')), storeBefore);
    assert.deepEqual(fs.readdirSync(agentsDir), []);
    assert.equal(events.filter((e) => e.t === 'agent').length, 0);
    assert.equal(model.calls[0].asAgent, undefined, 'the draft is not recorded as a run');
  });

  test('when Claude cannot be reached the draft says so', async () => {
    const { deps } = setup('down', (async () => {
      throw new Error('offline');
    }) as StructuredFn);
    const reg = await createRegistryWith(deps);
    const res = await reg.draft({ description: 'Reads our LinkedIn comments and drafts replies for me to approve.', mayAsk: true });
    assert.equal(res.fallback, true);
    assert.ok(res.draft.coreSkills?.every((id) => SKILLS.find((s) => s.id === id)?.autoPick));
  });
});

// ---------------------------------------------------------------- chains

const agent = (id: string, name: string, level: 'read' | 'change' = 'read', extra: Partial<AgentDef> = {}): AgentDef =>
  ({ id, name, role: `${name} role`, level, color: '#1D1D1F', icon: 'bot', model: 'default', instructions: '', allowWeb: false, allowShell: false, coreSkills: [], skillMode: 'auto', mcpServers: [], dashedTools: [], useWorktree: true, maxTurns: 40, autoStart: false, source: 'builtin', runtime: 'claude-agent-sdk', builtin: true, createdAt: '', updatedAt: '', ...extra }) as AgentDef;
const AGENTS = [agent('chief-of-staff', 'Chief of Staff'), agent('researcher', 'Researcher'), agent('fixer', 'Fixer', 'change'), agent('reviewer', 'Reviewer'), agent('marketer', 'Marketer', 'read', { paused: true })];

describe('Create with Claude: chain drafts', () => {
  test('only agents that may be a step: not the Chief of Staff, not a paused agent', () => {
    assert.deepEqual(chainAgents(AGENTS).map((a) => a.id), ['researcher', 'fixer', 'reviewer']);
  });

  test('unknown agents become a note, change and live steps wait for my OK, step 1 never waits', () => {
    const out = normaliseChainDraft(
      {
        needsAnswers: false,
        questions: [],
        name: 'Widget fix',
        handoff: true,
        steps: [
          { agentId: 'fixer', prompt: 'Fix the overflow on mobile.', waitForOk: true, missingAgent: '', why: 'Fixer changes code.' },
          { agentId: 'chief-of-staff', prompt: 'Plan the work.', waitForOk: false, missingAgent: '', why: '' },
          { agentId: 'invented', prompt: 'Post the result to the channel.', waitForOk: false, missingAgent: 'Posts summaries to Teams.', why: '' },
          { agentId: 'reviewer', prompt: 'Review the diff for accessibility.', waitForOk: false, missingAgent: '', why: '' },
          { agentId: 'fixer', prompt: 'Apply the review notes.', waitForOk: false, missingAgent: '', why: '' },
          { agentId: 'marketer', prompt: 'Draft a note about it.', waitForOk: false, missingAgent: '', why: '' },
          { agentId: 'researcher', prompt: '', waitForOk: false, missingAgent: '', why: '' },
        ],
        why: 'Fix then check.',
      },
      AGENTS,
    );
    assert.equal(out.kind, 'draft');
    assert.deepEqual(out.steps.map((s) => s.agentId), ['fixer', '', '', 'reviewer', 'fixer', ''], 'the Chief, a paused agent and an unknown id are not used; an empty step is dropped');
    assert.equal(out.steps[0].confirm, false, 'step 1 starts when you press Start');
    assert.ok(out.steps[1].missingAgent);
    assert.equal(out.steps[2].missingAgent, 'Posts summaries to Teams.');
    assert.equal(out.steps[2].confirm, true, 'posting touches a live system');
    assert.equal(out.steps[3].confirm, false, 'a read step can run on');
    assert.equal(out.steps[4].confirm, true, 'a change agent waits for my OK');
  });

  test('at most eight steps', () => {
    const steps = Array.from({ length: 12 }, (_, i) => ({ agentId: 'researcher', prompt: `Look into part ${i + 1}.`, waitForOk: false, missingAgent: '', why: '' }));
    assert.equal(normaliseChainDraft({ steps }, AGENTS).steps.length, 8);
  });

  test('questions, answers, and nothing saved', async () => {
    const vague = await draftChain({ log: quiet, structured: (async () => assert.fail('no model call')) as StructuredFn, agents: () => AGENTS }, { description: 'a chain' });
    assert.equal(vague.kind, 'questions');
    assert.equal(vague.questions?.length, 3);

    const model = fakeModel((req) =>
      /<answers>/.test(req.prompt)
        ? { needsAnswers: true, questions: ['Ignored?'], name: 'SMS decision', handoff: true, steps: [{ agentId: 'researcher', prompt: 'Compare SMS providers.', waitForOk: false, missingAgent: '', why: '' }], why: '' }
        : { needsAnswers: true, questions: ['Which providers?'], name: '', handoff: true, steps: [], why: '' },
    );
    const deps = { log: quiet, structured: model.fn, agents: () => AGENTS };
    const asked = await draftChain(deps, { description: 'Help me decide on an SMS provider for client reminders' });
    assert.equal(asked.kind, 'questions');
    assert.deepEqual(asked.questions, ['Which providers?']);
    const schema = model.calls[0].schema as { properties: { steps: { items: { properties: { agentId: { enum: string[] } } } } } };
    assert.deepEqual(schema.properties.steps.items.properties.agentId.enum, ['researcher', 'fixer', 'reviewer', 'none']);
    const drafted = await draftChain(deps, { description: 'Help me decide on an SMS provider for client reminders', answers: [{ question: 'Which providers?', answer: 'Twilio and MessageMedia' }] });
    assert.equal(drafted.kind, 'draft', 'once answered, it drafts');
    assert.equal(drafted.steps[0].agentId, 'researcher');

    const empty = fakeModel(() => ({ needsAnswers: false, questions: [], name: 'x', handoff: true, steps: [], why: '' }));
    await rejects(draftChain({ log: quiet, structured: empty.fn, agents: () => AGENTS }, { description: 'Help me decide on an SMS provider', answers: [{ question: 'q', answer: 'a' }] }), 422);
    await rejects(draftChain(deps, { description: '  ' }), 400);
  });
});

describe('Create with Claude: rate limit', () => {
  test('one draft at a time and ten an hour', async () => {
    let t = 1_000_000;
    const lim = new DraftLimiter({ perHour: 10, now: () => t });
    let release: () => void = () => undefined;
    const slow = lim.run(() => new Promise<void>((r) => (release = r)));
    await rejects(lim.run(async () => 1), 409, /already drafting/);
    release();
    await slow;
    for (let i = 0; i < 9; i++) await lim.run(async () => i);
    assert.equal(lim.left(), 0);
    await rejects(lim.run(async () => 1), 429, /10 drafts in the last hour/);
    t += 3_600_001;
    assert.equal(await lim.run(async () => 'ok'), 'ok');
  });

  test('vague means fewer than three words that carry meaning', () => {
    assert.ok(vagueQuestions('agent', 'make an agent'));
    assert.equal(vagueQuestions('agent', 'Checks failures each morning'), undefined);
    assert.equal(vagueQuestions('agent', 'agent', [{ question: 'q', answer: 'a' }]), undefined);
  });
});
