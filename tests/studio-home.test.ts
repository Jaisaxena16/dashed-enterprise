/// <reference lib="dom" />
// Dashed Studio: the palette helpers, the top bar's state words, the agent tile summary
// and the At work session rows. Pure logic only; stylesheets are stubbed so the .tsx modules load.
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { AGENT_COLORS, AGENT_TONE, BRAND, STATE_COLORS, agentHue, contrast, glyphOn, onColor, studioColor } from '../shared/palette.ts';
import type { NeedItem, Run } from '../shared/types.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
// Variables on purpose: the server type-check includes this file and must not follow these into JSX.
const dockPath = '../web/src/panels/AgentDock.tsx';
const topPath = '../web/src/panels/TopBar.tsx';
const todayPath = '../web/src/panels/TodayColumn.tsx';
type TileState = { open: number; needsYou: boolean; working: number; line: string };
const { tileState } = (await import(dockPath)) as { tileState: (runs: Run[], needs: NeedItem[], figure: unknown, now?: number) => TileState };
const { stateLinks } = (await import(topPath)) as {
  stateLinks: (status: unknown, taskCount: number, live: string) => { key: string; word: string; tone: string; view: string }[];
};
const { sessionBadge, sessionStep } = (await import(todayPath)) as {
  sessionBadge: (run: Partial<Run>) => { word: string; tone: string; live: boolean };
  sessionStep: (run: Run, now: number, ending?: 'done' | 'failed') => string;
};

const NOW = Date.parse('2026-11-18T03:00:00.000Z');
const run = (over: Partial<Run>): Run => ({ id: 'r1', agentId: 'researcher', title: 'Check rates', status: 'working', createdAt: '2026-11-18T02:00:00.000Z', ...over }) as Run;

// ---------------------------------------------------------------- palette

test('onColor picks white or ink so text on a fill reaches 4.5:1 whenever either can', () => {
  for (const fill of [...AGENT_COLORS, BRAND.accent, BRAND.badge, '#FFFFFF', '#F6F6F4']) {
    const fg = onColor(fill);
    assert.ok(fg === '#FFFFFF' || fg === BRAND.ink, `${fill} -> ${fg}`);
    const best = Math.max(contrast(fill, '#FFFFFF'), contrast(fill, BRAND.ink));
    if (best >= 4.5) assert.ok(contrast(fill, fg) >= 4.5, `${fill}: ${fg} is ${contrast(fill, fg).toFixed(2)}:1`);
  }
  assert.equal(onColor('#191919'), '#FFFFFF');
  assert.equal(onColor('#F5B400'), BRAND.ink, 'yellow takes ink');
});

test('every agent tile glyph clears 3:1, white on all but the light fills', () => {
  assert.equal(AGENT_COLORS.length, 14);
  assert.equal(new Set(AGENT_COLORS.map((c) => c.toLowerCase())).size, AGENT_COLORS.length, 'no two agents share a colour');
  for (const c of AGENT_COLORS) assert.ok(contrast(c, glyphOn(c)) >= 3, `${c} glyph ${glyphOn(c)}`);
  assert.equal(glyphOn('#FF4F8B'), '#FFFFFF', 'pink keeps a white glyph, as on wabi');
  assert.equal(glyphOn('#F5B400'), BRAND.ink, 'yellow takes a dark glyph');
  assert.equal(glyphOn('#84CC16'), BRAND.ink, 'lime takes a dark glyph');
});

test('agentHue maps a saved Dashed City colour to its Studio twin; studioColor paints every agent the near-black', () => {
  assert.equal(agentHue('#EF6099'), '#FF4F8B');
  assert.equal(agentHue('#3c74b8'), '#2F6BFF');
  assert.equal(agentHue('#123456'), '#123456');
  // The card colour mix: no agent paints its own hue in the interface.
  for (const c of [...AGENT_COLORS, '#EF6099', '#123456']) assert.equal(studioColor(c), AGENT_TONE);
  assert.equal(studioColor(undefined), STATE_COLORS.idle);
});

test('Studio text colours on white and the badge count clear 4.5:1', () => {
  for (const [fg, bg] of [
    ['#6B6B66', '#FFFFFF'],
    ['#4A4A46', '#FFFFFF'],
    ['#FFFFFF', BRAND.badge],
    ['#FFFFFF', BRAND.accent],
  ]) {
    assert.ok(contrast(fg, bg) >= 4.5, `${fg} on ${bg}: ${contrast(fg, bg).toFixed(2)}`);
  }
});

// ---------------------------------------------------------------- top bar state words

test('the top line says each problem in plain words and links to the page that fixes it', () => {
  const links = stateLinks(
    { notion: { state: 'not_shared' }, claude: { state: 'ok' } },
    0,
    'connected',
  );
  const by = Object.fromEntries(links.map((l) => [l.key, l]));
  assert.deepEqual([by.notion.word, by.notion.view, by.notion.tone], ['Notion not shared', 'tasks', 'warn']);
  assert.deepEqual([by.claude.word, by.claude.tone], ['Claude ready', 'ok']);
  assert.ok(links.every((l) => !l.word.includes('—')), 'no em dashes');
});

test('a reached subscription limit replaces Claude ready, and a dropped connection says Reconnecting first', () => {
  const links = stateLinks({ notion: { state: 'ok' }, claude: { state: 'ok', rateLimit: { status: 'rejected' } } }, 3, 'reconnecting');
  assert.equal(links[0].word, 'Reconnecting');
  const claude = links.find((l) => l.key === 'claude')!;
  assert.equal(claude.tone, 'error');
  assert.match(claude.word, /^Claude limit/);
});

// ---------------------------------------------------------------- agent tiles

test('a tile counts open sessions, turns red when one needs you, and says nothing when idle', () => {
  assert.deepEqual(tileState([], [], undefined, NOW), { open: 0, needsYou: false, working: 0, line: '' });
  const two = tileState([run({}), run({ id: 'r2', status: 'idle' })], [], undefined, NOW);
  assert.deepEqual(two, { open: 2, needsYou: false, working: 1, line: '1 working' });
  const asking = tileState([run({ status: 'idle', waitingForOwner: 'Which rate?' })], [], undefined, NOW);
  assert.equal(asking.needsYou, true);
  assert.equal(asking.line, 'Needs you');
  const need = tileState([], [{ id: 'n', kind: 'tool', status: 'pending' } as NeedItem], undefined, NOW);
  assert.equal(need.needsYou, true, 'a pending approval counts even before a run shows');
  const resting = tileState([run({ status: 'idle' })], [], undefined, NOW);
  assert.deepEqual([resting.open, resting.line], [1, ''], 'a resting session shows its badge but no state line');
});

test('a parked agent says when it resumes', () => {
  const parked = tileState([run({ status: 'parked', parkedUntil: new Date(NOW + 3_600_000).toISOString() })], [], undefined, NOW);
  assert.match(parked.line, /^Resumes /);
  assert.ok(!parked.line.includes(':00'), 'a whole hour reads "3 pm", not "3:00 pm"');
});

// ---------------------------------------------------------------- At work rows

test('session badges: live dot only for working and needs-you states', () => {
  assert.deepEqual(sessionBadge({ status: 'working' }), { word: 'Working', tone: 'info', live: true });
  assert.deepEqual(sessionBadge({ status: 'waiting' }), { word: 'Needs you', tone: 'warning', live: true });
  assert.deepEqual(sessionBadge({ status: 'idle', waitingForOwner: 'Q' }), { word: 'Asked you', tone: 'warning', live: true });
  assert.deepEqual(sessionBadge({ status: 'idle' }), { word: 'Resting', tone: 'neutral', live: false });
  assert.deepEqual(sessionBadge({ status: 'parked' }), { word: 'Parked', tone: 'warning', live: false });
  assert.deepEqual(sessionBadge({ status: 'queued' }), { word: 'Queued', tone: 'neutral', live: false });
});

test('session step lines: the current step, the question, the goal, the resume time', () => {
  assert.equal(sessionStep(run({ currentStep: 'Reading the tracker' }), NOW), 'Reading the tracker');
  assert.equal(sessionStep(run({ status: 'idle', waitingForOwner: 'Which lender?' }), NOW), 'Asks: Which lender?');
  assert.equal(sessionStep(run({ status: 'idle', goalDoneAt: '2026-11-18T02:30:00.000Z' }), NOW), 'Reported done by the agent. Waiting for you.');
  assert.equal(sessionStep(run({ status: 'idle', pendingMessages: 2 }), NOW), '2 messages queued for its next turn');
  assert.match(sessionStep(run({ status: 'parked', parkedUntil: new Date(NOW + 3_600_000).toISOString() }), NOW), /^Resumes at /);
  assert.equal(sessionStep(run({}), NOW, 'done'), 'Finished');
});
