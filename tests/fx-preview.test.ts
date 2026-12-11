/// <reference lib="dom" />
// The Preview showcase (web/src/fx/preview.ts): timeline order, preview-only ids, cleanup.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fx, type FxEnvelope } from '../web/src/fx/bus.ts';
import {
  PREVIEW_MS,
  busyAgentIds,
  PREVIEW_NO_AGENT,
  getPreviewCard,
  getPreviewFigures,
  isPreviewActive,
  pickPreviewAgents,
  startPreview,
  stopPreview,
} from '../web/src/fx/preview.ts';
import { useDashed } from '../web/src/store.ts';
import type { AgentDef, NeedItem, Run } from '../shared/types.ts';

const agent = (id: string) => ({ id, name: id }) as unknown as AgentDef;
const seen: FxEnvelope[] = [];
let off: () => void = () => {};

beforeEach(() => {
  fx._reset();
  seen.length = 0;
  off = fx.on((e) => seen.push(e));
  useDashed.setState({ agents: ['chief-of-staff', 'researcher', 'reviewer', 'tester', 'fixer'].map(agent), runs: [], needs: [], tasks: [] });
  mock.timers.enable({ apis: ['setTimeout'] });
});

afterEach(() => {
  stopPreview();
  mock.timers.reset();
  off();
  fx._reset();
});

const EXPECTED = [
  'task.created',
  'task.moved',
  'task.assigned',
  'run.started',
  'run.step',
  'run.started',
  'run.step',
  'run.started',
  'run.step',
  'need.raised',
  'need.decided',
  'run.step',
  'run.step',
  'run.step',
  'run.done',
  'need.raised',
  'run.done',
  'need.decided',
  'run.failed',
  'needs.cleared',
  'triage.started',
  'triage.done',
];

test('the timeline plays the choreography in order, once, over 30 seconds', () => {
  startPreview();
  assert.equal(isPreviewActive(), true);
  assert.equal(seen.length, 0, 'nothing is emitted until its time');
  mock.timers.tick(PREVIEW_MS - 1);
  assert.deepEqual(seen.map((e) => e.event.type), EXPECTED);
  assert.equal(isPreviewActive(), true, 'still playing a moment before the end');
  mock.timers.tick(1);
  assert.equal(isPreviewActive(), false, 'it ends by itself at 30 seconds');
  mock.timers.tick(60_000);
  assert.equal(seen.length, EXPECTED.length, 'nothing more after the end');
});

test('the order follows MOTION.md: created, assigned, started, step, need raised, allowed, done, failed, cleared, triage', () => {
  startPreview();
  mock.timers.tick(PREVIEW_MS);
  const t: string[] = seen.map((e) => e.event.type);
  const at = (type: string, from = 0) => t.indexOf(type, from);
  assert.ok(at('task.created') < at('task.assigned'));
  assert.ok(at('task.assigned') < at('run.started'));
  assert.ok(at('run.started') < at('run.step'));
  assert.ok(at('run.step') < at('need.raised'));
  assert.ok(at('need.raised') < at('need.decided'));
  assert.ok(at('need.decided') < at('run.done'));
  assert.ok(at('run.done') < at('run.failed'));
  assert.ok(at('run.failed') < at('needs.cleared'));
  assert.ok(at('needs.cleared') < at('triage.started'));
  assert.ok(at('triage.started') < at('triage.done'));
  const allowed = seen.find((e) => e.event.type === 'need.decided' && e.event.outcome === 'allowed');
  assert.ok(allowed, 'one need is allowed');
});

test('every envelope is flagged as preview and every invented id starts with "preview:"', () => {
  startPreview();
  mock.timers.tick(PREVIEW_MS);
  assert.ok(seen.length > 0);
  for (const { event, preview } of seen) {
    assert.equal(preview, true);
    const ids = event as unknown as { taskId?: string; runId?: string; needId?: string };
    for (const id of [ids.taskId, ids.runId, ids.needId]) if (id !== undefined) assert.ok(id.startsWith('preview:'), `${event.type} id ${id}`);
  }
  assert.ok(seen.some((e) => e.event.type === 'run.started'));
});

test('the figures use real agents from the store, prefer the four named agents, and follow the lifecycle', () => {
  startPreview();
  mock.timers.tick(3_900);
  assert.equal(getPreviewFigures().get('researcher')?.state, 'working');
  assert.equal(getPreviewCard()?.stage, 'working');
  mock.timers.tick(2_400); // 6.3 s: the helper is working alongside
  assert.equal(getPreviewFigures().get('tester')?.state, 'working');
  mock.timers.tick(4_400); // 10.7 s: the first need is raised
  assert.equal(getPreviewFigures().get('researcher')?.state, 'needs_you');
  assert.equal(getPreviewCard()?.stage, 'needs_you');
  mock.timers.tick(7_000); // 17.7 s: the helper is done
  assert.equal(getPreviewFigures().get('tester')?.state, 'done');
  mock.timers.tick(2_200); // 19.9 s: the sample task is done
  assert.equal(getPreviewFigures().get('researcher')?.state, 'done');
  mock.timers.tick(2_400); // 22.3 s: the third agent failed
  assert.equal(getPreviewFigures().get('reviewer')?.state, 'error');
  mock.timers.tick(5_400); // 27.7 s: triage is over
  assert.equal(getPreviewFigures().get('chief-of-staff')?.state, 'idle');
  for (const id of getPreviewFigures().keys()) assert.ok(useDashed.getState().agents.some((a) => a.id === id), `${id} is a real agent`);
  for (const v of getPreviewFigures().values()) assert.ok(Array.isArray(v.sessions), 'every preview figure carries a sessions list');
});

test('stopPreview clears the figures and the card, cancels the timers, and nothing more is emitted', () => {
  startPreview();
  mock.timers.tick(8_000);
  assert.ok(getPreviewFigures().size > 0);
  assert.ok(getPreviewCard() !== null);
  const emitted = seen.length;
  stopPreview();
  assert.equal(isPreviewActive(), false);
  assert.equal(getPreviewFigures().size, 0);
  assert.equal(getPreviewCard(), null);
  mock.timers.tick(PREVIEW_MS * 2);
  assert.equal(seen.length, emitted, 'a stopped Preview stays stopped');
  stopPreview(); // harmless twice
});

test('starting again cancels the earlier run first, so nothing plays twice', () => {
  startPreview();
  mock.timers.tick(4_500);
  assert.ok(seen.length > 0);
  seen.length = 0;
  startPreview();
  assert.equal(getPreviewFigures().size, 0, 'a restart begins from a clean floor');
  mock.timers.tick(PREVIEW_MS);
  assert.deepEqual(seen.map((e) => e.event.type), EXPECTED);
});

test('the Preview never writes to the store', () => {
  const before = useDashed.getState();
  const { tasks, runs, needs, agents, toasts } = before;
  startPreview();
  mock.timers.tick(PREVIEW_MS);
  const after = useDashed.getState();
  assert.equal(after.tasks, tasks);
  assert.equal(after.runs, runs);
  assert.equal(after.needs, needs);
  assert.equal(after.agents, agents);
  assert.equal(after.toasts, toasts);
});

test('a listener that throws does not break the Preview', () => {
  fx.on(() => {
    throw new Error('broken effect');
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    startPreview();
    mock.timers.tick(PREVIEW_MS);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(seen.map((e) => e.event.type), EXPECTED);
});

test('agent picking: preferred four first, then the first agents, and a safe fallback with none', () => {
  assert.deepEqual(pickPreviewAgents(['fixer', 'tester', 'reviewer', 'researcher', 'chief-of-staff']), { worker: 'researcher', failing: 'reviewer', helper: 'tester', chief: 'chief-of-staff' });
  assert.deepEqual(pickPreviewAgents(['alpha', 'beta', 'gamma']), { worker: 'beta', failing: 'gamma', helper: 'gamma', chief: 'alpha' });
  assert.deepEqual(pickPreviewAgents(['solo']), { worker: 'solo', failing: 'solo', helper: 'solo', chief: 'solo' });
  const none = pickPreviewAgents([]);
  assert.equal(none.worker, PREVIEW_NO_AGENT);
  assert.equal(none.chief, PREVIEW_NO_AGENT);
});

test('with no agents in the store the Preview still plays and leaves the floor alone', () => {
  useDashed.setState({ agents: [] });
  startPreview();
  mock.timers.tick(PREVIEW_MS);
  assert.deepEqual(seen.map((e) => e.event.type), EXPECTED);
  assert.equal(getPreviewFigures().size, 0);
});

test('stopping in the middle of the triage step closes the scan with a preview triage.done', () => {
  startPreview();
  mock.timers.tick(25_500); // triage.started was emitted at 24.6 s, triage.done is due at 27.6 s
  assert.equal(seen[seen.length - 1].event.type, 'triage.started');
  stopPreview();
  const last = seen[seen.length - 1];
  assert.equal(last.event.type, 'triage.done');
  assert.equal(last.preview, true);
  const count = seen.length;
  mock.timers.tick(PREVIEW_MS * 2);
  assert.equal(seen.length, count, 'nothing more after the stop');
  stopPreview();
  assert.equal(seen.length, count, 'a second stop emits nothing');
});

test('stopping before the triage step, or after it, emits no extra triage.done', () => {
  startPreview();
  mock.timers.tick(10_000);
  stopPreview();
  assert.equal(seen.filter((e) => e.event.type === 'triage.done').length, 0);
  seen.length = 0;
  startPreview();
  mock.timers.tick(PREVIEW_MS);
  assert.equal(seen.filter((e) => e.event.type === 'triage.done').length, 1, 'finishing by itself closes the scan once');
});

test('agent picking prefers agents that are idle on the floor, and falls back to busy ones only when it must', () => {
  const ids = ['chief-of-staff', 'researcher', 'reviewer', 'tester', 'fixer'];
  assert.deepEqual(pickPreviewAgents(ids, new Set(['researcher'])), { worker: 'reviewer', failing: 'tester', helper: 'fixer', chief: 'chief-of-staff' });
  assert.deepEqual(pickPreviewAgents(ids, new Set(['chief-of-staff'])), { worker: 'reviewer', failing: 'tester', helper: 'fixer', chief: 'researcher' });
  // everyone busy: the same picks as with nobody busy, so the Preview still plays
  assert.deepEqual(pickPreviewAgents(ids, new Set(ids)), pickPreviewAgents(ids));
  // three idle, one busy preferred agent: the busy one is the last pick
  const four = ['chief-of-staff', 'researcher', 'reviewer', 'tester'];
  assert.deepEqual(pickPreviewAgents(four, new Set(['tester'])), { worker: 'researcher', failing: 'reviewer', helper: 'tester', chief: 'chief-of-staff' });
  assert.deepEqual(pickPreviewAgents(['solo'], new Set(['solo'])), { worker: 'solo', failing: 'solo', helper: 'solo', chief: 'solo' });
});

test('busyAgentIds uses the floor rule: working, needs you, queued and a fresh result are busy', () => {
  const agents = ['a', 'b', 'c', 'd'].map(agent);
  const runs = [
    { id: 'r1', agentId: 'a', status: 'working', createdAt: new Date().toISOString() },
    { id: 'r2', agentId: 'c', status: 'queued', createdAt: new Date().toISOString() },
  ] as unknown as Run[];
  const needs = [{ id: 'n1', agentId: 'b', status: 'pending', kind: 'tool', title: 'x', createdAt: new Date().toISOString() }] as unknown as NeedItem[];
  assert.deepEqual([...busyAgentIds(agents, runs, needs)].sort(), ['a', 'b', 'c']);
  assert.equal(busyAgentIds(agents, [], []).size, 0);
});

test('the Preview does not script an agent that is really working: it picks the idle ones', () => {
  useDashed.setState({
    runs: [{ id: 'real-1', agentId: 'researcher', status: 'working', createdAt: new Date().toISOString() } as unknown as Run],
  });
  startPreview();
  mock.timers.tick(3_900);
  assert.equal(getPreviewFigures().has('researcher'), false, 'the real Researcher is left alone');
  assert.equal(getPreviewFigures().get('reviewer')?.state, 'working', 'the next idle agent takes the sample task');
});
