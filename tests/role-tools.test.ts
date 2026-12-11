// Role tools in the in-process dashed server (server/agents/dashed-tools.ts): the Chief of Staff alone gets
// dispatch_jobs and dispatch_status, and dispatch_jobs passes on whether the owner's own message asked for the work.
// The dispatcher is a stub.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import type { AgentDef, DispatchJob } from '../shared/types.ts';
import type { DashedToolContext, Dispatcher, JobInput, Sessions, Tasks } from '../server/contracts.ts';
import { createDashedTools, type DashedToolDefs } from '../server/agents/dashed-tools.ts';

function agent(id: string): AgentDef {
  return {
    id,
    name: id,
    role: '',
    instructions: '',
    color: '#2B94BB',
    icon: 'bot',
    model: 'default',
    level: 'read',
    allowWeb: false,
    allowShell: false,
    coreSkills: [],
    skillMode: 'auto',
    mcpServers: [],
    dashedTools: [],
    useWorktree: false,
    maxTurns: 30,
    autoStart: false,
    source: 'builtin',
    runtime: 'claude-agent-sdk',
    builtin: true,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
}

const submits: { chiefRunId?: string; ownerAsked: boolean; jobs: JobInput[] }[] = [];
const dispatcher = {
  submit(input: { chiefRunId?: string; ownerAsked: boolean; jobs: JobInput[] }) {
    submits.push(input);
    const jobs = input.jobs.map(
      (j, i) => ({ id: `job-${i}`, key: j.key, batchId: 'b', seq: i, agentId: j.agentId, title: j.title ?? j.prompt, prompt: j.prompt, after: [], afterKeys: j.after ?? [], state: 'queued', ownerAsked: input.ownerAsked, createdAt: '' }) as DispatchJob,
    );
    return { jobs, rejected: [] };
  },
  forRun: () => [],
} as unknown as Dispatcher;

const tools = createDashedTools({
  log: { info() {}, warn() {}, error() {} },
  tasks: {} as Tasks,
  sessions: {} as Sessions,
  dispatcher: () => dispatcher,
}) as DashedToolDefs;

const ctxFor = (id: string, ownerAsked?: boolean): DashedToolContext => ({
  runId: `run-${id}`,
  folder: os.tmpdir(),
  agent: agent(id),
  ...(ownerAsked === undefined ? {} : { ownerAsked: () => ownerAsked }),
});
const names = (id: string) => tools.tools([], ctxFor(id)).map((t) => t.name);
type Handler = (args: unknown, extra: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;
const handler = (id: string, name: string, ownerAsked?: boolean): Handler => {
  const t = tools.tools([], ctxFor(id, ownerAsked)).find((x) => x.name === name);
  assert.ok(t, name);
  return t.handler as unknown as Handler;
};

describe('role tools', () => {
  test('only the Chief of Staff gets dispatch', () => {
    assert.deepEqual(names('chief-of-staff'), ['dispatch_jobs', 'dispatch_status']);
    assert.deepEqual(names('fixer'), []);
    assert.deepEqual(names('builder'), []);
  });

  test("dispatch_jobs tells the dispatcher whether the owner's own message asked, and which Chief run it is", async () => {
    submits.length = 0;
    const jobs = [{ key: 'a', agentId: 'fixer', prompt: 'Fix it.' }];
    const yes = await handler('chief-of-staff', 'dispatch_jobs', true)({ jobs }, {});
    const no = await handler('chief-of-staff', 'dispatch_jobs', false)({ jobs }, {});
    const unknown = await handler('chief-of-staff', 'dispatch_jobs')({ jobs }, {});
    assert.deepEqual(
      submits.map((s) => [s.chiefRunId, s.ownerAsked]),
      [
        ['run-chief-of-staff', true],
        ['run-chief-of-staff', false],
        ['run-chief-of-staff', false],
      ],
    );
    assert.match(yes.content[0].text, /every job starts/);
    assert.match(no.content[0].text, /the rest wait for them/);
    assert.match(unknown.content[0].text, /<data/);
  });
});
