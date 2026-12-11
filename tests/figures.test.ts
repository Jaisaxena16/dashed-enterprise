// The studio on Home: which pose each figure takes for an agent's state or a run's status,
// the numbers each pose blends toward, the line under a figure, where the figures sit at the owner's two screens, and
// Home's summary sentence. Pure functions only; the 3D drawing is checked in the browser (session scratchpad figures/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Run } from '../shared/types.ts';
import { BUILTIN_IDS } from '../server/agents/builtins.ts';
import {
  CLAWD_GRID,
  FAILED_HOLD_MS,
  FIGURE_LOOKS,
  FINISHED_HOLD_MS,
  NEUTRAL_LOOK,
  POSE_TARGET,
  clawdCells,
  ease,
  figureLook,
  figureLine,
  figureLineParts,
  figurePose,
  poseForRun,
  shortClock,
  rowFloors,
  shortStep,
  sizedCell,
  studioLayout,
  type FigurePose,
} from '../web/src/mission/figure.ts';
import { homeSummary, summarySentence } from '../web/src/home/ops.ts';

// ---------------------------------------------------------------- poses

test('a card state maps to one pose: needs you beats working, a fresh finish beats rest, a stop slumps', () => {
  assert.equal(figurePose('needs'), 'needs');
  assert.equal(figurePose('needs', { done: true }), 'needs', 'a question for the owner always shows, even right after a finish');
  assert.equal(figurePose('working'), 'working');
  assert.equal(figurePose('working', { done: true }), 'working', 'new work shows at once, not the old tick');
  assert.equal(figurePose('idle', { done: true }), 'finished');
  assert.equal(figurePose('queued', { done: true }), 'finished');
  assert.equal(figurePose('stopped'), 'failed');
  assert.equal(figurePose('queued'), 'idle');
  assert.equal(figurePose('idle'), 'idle');
});

test('a run status maps to a pose, with finished and failed only while recent', () => {
  assert.equal(poseForRun('working'), 'working');
  assert.equal(poseForRun('starting'), 'working');
  assert.equal(poseForRun('waiting'), 'needs');
  assert.equal(poseForRun('queued'), 'idle');
  assert.equal(poseForRun('idle'), 'idle');
  assert.equal(poseForRun('parked'), 'idle');
  assert.equal(poseForRun('stopped', 1000), 'idle', 'a run the owner stopped is their choice, not a failure');
  assert.equal(poseForRun('done', 1000), 'finished');
  assert.equal(poseForRun('done', FINISHED_HOLD_MS + 1), 'idle');
  assert.equal(poseForRun('done'), 'idle', 'no end time, no hop');
  assert.equal(poseForRun('failed', 60_000), 'failed');
  assert.equal(poseForRun('interrupted', 60_000), 'failed');
  assert.equal(poseForRun('failed', FAILED_HOLD_MS + 1), 'idle');
  assert.equal(poseForRun('done', -5), 'idle', 'a clock skew never hops');
});

test('every pose has every blend target, and each pose reads differently', () => {
  const poses = Object.keys(POSE_TARGET) as FigurePose[];
  assert.deepEqual(poses.sort(), ['failed', 'finished', 'idle', 'needs', 'working']);
  const keys = Object.keys(POSE_TARGET.idle).sort();
  for (const p of poses) assert.deepEqual(Object.keys(POSE_TARGET[p]).sort(), keys, p);
  assert.equal(POSE_TARGET.working.typing, 1);
  assert.equal(POSE_TARGET.working.lid, 1, 'the laptop is open while working');
  assert.equal(POSE_TARGET.idle.lid, 0, 'and shut at rest');
  assert.equal(POSE_TARGET.needs.raiseR, 1, 'a hand up when it needs you');
  assert.equal(POSE_TARGET.needs.rise, 1, 'standing');
  assert.equal(POSE_TARGET.finished.cheer, 1);
  assert.ok(POSE_TARGET.failed.lean > POSE_TARGET.idle.lean, 'the slump leans forward');
  assert.ok(POSE_TARGET.idle.sat < 1 && POSE_TARGET.idle.sat >= 0.7, 'resting figures are a little quieter, never grey');
  for (const p of poses) if (p !== 'working') assert.equal(POSE_TARGET[p].dots, 0, `thinking dots only while working (${p})`);
});

test('only work brings the laptop out open and glowing; rest is calm; a stop slumps with the face still showing', () => {
  for (const p of Object.keys(POSE_TARGET) as FigurePose[]) {
    const t = POSE_TARGET[p];
    if (p === 'working') {
      assert.deepEqual([t.aside, t.lid, t.glow], [0, 1, 1], 'working: the laptop is out, open and glowing');
    } else {
      assert.equal(t.aside, 1, `${p}: no laptop`);
      assert.equal(t.glow, 0, `${p}: nothing glows`);
    }
  }
  assert.equal(POSE_TARGET.idle.calm, 1, 'resting: the slow bob and the look around');
  for (const p of ['working', 'needs', 'finished', 'failed'] as FigurePose[]) assert.equal(POSE_TARGET[p].calm, 0, p);
  assert.equal(POSE_TARGET.failed.grey, 1, 'stopped figures grey');
  assert.ok(POSE_TARGET.failed.eyes >= 0.4 && POSE_TARGET.failed.eyes < 1, 'tired eyes, still open: the face stays readable');
  assert.ok(POSE_TARGET.failed.lean <= 0.15, 'a small slump, not a face-plant');
  assert.ok(POSE_TARGET.failed.squash > 0 && POSE_TARGET.failed.droop > 0);
});

// ---------------------------------------------------------------- who each figure is

const hsl = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
};

test('every built-in agent has its own accessory and a clay shade between terracotta and peach; imported agents are neutral', () => {
  const props = BUILTIN_IDS.map((id) => figureLook(id).prop);
  assert.equal(BUILTIN_IDS.length, 13);
  assert.ok(!props.includes('none'), 'every built-in has an accessory');
  assert.equal(new Set(props).size, props.length, `no two built-ins share an accessory: ${props}`);
  assert.deepEqual(Object.keys(FIGURE_LOOKS).sort(), [...BUILTIN_IDS].sort(), 'the looks cover exactly the built-ins');
  for (const id of BUILTIN_IDS) {
    const { h, s, l } = hsl(figureLook(id).tint);
    assert.ok(h >= 10 && h <= 24, `${id}: hue ${h.toFixed(1)} stays terracotta to peach`);
    assert.ok(s >= 0.5 && l >= 0.55 && l <= 0.7, `${id}: warm clay, never grey (s ${s.toFixed(2)}, l ${l.toFixed(2)})`);
  }
  assert.ok(figureLook('chief-of-staff').size > 1, 'the Chief stands a little larger');
  for (const id of BUILTIN_IDS) if (id !== 'chief-of-staff') assert.equal(figureLook(id).size, 1, id);
  assert.deepEqual(figureLook('imported-helper'), NEUTRAL_LOOK);
  assert.equal(NEUTRAL_LOOK.prop, 'none');
});

test('the character is the Claude Code pixel figure: a 12 by 8 body, vertical eyes, side arms, four legs, symmetric', () => {
  assert.equal(CLAWD_GRID.length, 10);
  for (const line of CLAWD_GRID) assert.equal(line.length, 17);
  const cells = clawdCells();
  const of = (k: string) => cells.filter((c) => c.kind === k);
  const body = [...of('#'), ...of('e')];
  const span = (xs: number[]) => Math.max(...xs) - Math.min(...xs) + 1;
  assert.deepEqual([span(body.map((c) => c.col)), span(body.map((c) => c.row))], [12, 8], 'a wide, squat body');
  assert.equal(body.length, 96, 'the body is solid');
  const eyes = of('e');
  assert.equal(eyes.length, 4);
  const eyeCols = [...new Set(eyes.map((c) => c.col))];
  assert.equal(eyeCols.length, 2, 'two eyes');
  for (const col of eyeCols) assert.equal(eyes.filter((c) => c.col === col).length, 2, 'each eye taller than wide');
  assert.equal(of('L').length, 4);
  assert.equal(of('R').length, 4);
  assert.ok(Math.max(...of('L').map((c) => c.col)) < Math.min(...body.map((c) => c.col)), 'the left arm sticks out of the side');
  const legs = of('F');
  assert.equal(new Set(legs.map((c) => c.col)).size, 4, 'four legs');
  assert.ok(Math.min(...legs.map((c) => c.row)) > Math.max(...body.map((c) => c.row)), 'legs below the body');
  // Mirror symmetric about column 8.5, eyes and legs included.
  for (const c of cells) {
    const twin = cells.find((d) => d.row === c.row && d.col === 17 - c.col);
    assert.ok(twin, `cell ${c.col},${c.row} has a mirror twin`);
    if (c.kind === 'e' || c.kind === 'F') assert.equal(twin?.kind, c.kind);
  }
});

test('ease moves toward the target without overshoot and settles exactly', () => {
  let v = 0;
  for (let i = 0; i < 10; i++) {
    const next = ease(v, 1, 1 / 60);
    assert.ok(next > v && next <= 1);
    v = next;
  }
  for (let i = 0; i < 600; i++) v = ease(v, 1, 1 / 60);
  assert.equal(v, 1, 'it lands on the target, so the canvas can stop drawing');
  assert.equal(ease(0.3, 1, 0), 0.3, 'no time, no move');
  assert.ok(ease(0, 1, 5) < 1, 'a long pause (a hidden tab) never jumps the whole way in one frame');
});

// ---------------------------------------------------------------- the line under a figure

const card = (over: Partial<Parameters<typeof figureLine>[0]> = {}) => ({ state: 'working' as const, line: 'Editing Parse Date', startedAt: 1000, queue: [], last: undefined, primary: undefined, ...over });

test('the line says what a figure does and for how long, and the clock is kept apart from the words', () => {
  assert.equal(figureLine(card(), 'working', 243_000), 'Editing Parse Date · 4:02');
  assert.deepEqual(figureLineParts(card(), 'working', 243_000), { text: 'Editing Parse Date', clock: '4:02' });
  assert.equal(figureLine(card({ state: 'needs' }), 'needs', 66_000), 'Waiting for you · 1:05');
  assert.equal(figureLine(card({ state: 'idle', line: '' }), 'finished', 0, { title: 'Check the RBA rate time.' }), 'Finished Check the RBA rate time');
  assert.equal(figureLine(card({ state: 'stopped', line: 'The tests would not build.' }), 'failed', 0), 'Stopped: The tests would not build');
  assert.equal(figureLine(card({ state: 'idle', startedAt: undefined }), 'idle', 0), 'Free for the next task');
  assert.equal(figureLine(card({ state: 'idle', startedAt: undefined, last: { title: 'Tidy the privacy wording', result: '', at: 0 } }), 'idle', 0), 'Done today: Tidy the privacy wording');
  const waiting = { key: 'k', title: 'Next', state: 'queued' } as never;
  assert.equal(figureLine(card({ state: 'queued', startedAt: undefined, queue: [waiting, waiting] }), 'idle', 0), '2 waiting to start');
  assert.equal(figureLine(card({ line: '' }), 'working', 2000), 'Starting · 0:01');
});

test('clocks and steps are short and plain', () => {
  assert.equal(shortClock(0), '0:00');
  assert.equal(shortClock(9_000), '0:09');
  assert.equal(shortClock(3_725_000), '1:02:05');
  assert.equal(shortClock(-500), '0:00');
  assert.equal(shortStep('  Reading   rba.gov.au. '), 'Reading rba.gov.au');
  const long = shortStep('Searching the web for the Do Not Call register rules in every state', 30);
  assert.ok(long.length <= 30);
  assert.ok(long.endsWith('…'));
});

// ---------------------------------------------------------------- where the figures sit

function checkLayout(n: number, w: number, h: number, opts?: Parameters<typeof studioLayout>[3]) {
  const l = studioLayout(n, w, h, opts);
  assert.equal(l.cells.length, n);
  for (const c of l.cells) {
    assert.ok(c.x >= -0.5 && c.x + c.w <= w + 0.5, 'inside the width');
    assert.ok(c.stageY >= c.y && c.captionY + 40 <= c.y + c.h + 0.5, 'stage and caption inside the cell');
    assert.ok(c.headY > c.stageY && c.baseY < c.captionY, 'the figure stands inside its stage');
    assert.ok(c.bubbleY > c.y - 1, 'a title over the head stays in the studio');
    assert.ok(c.scale > 0);
  }
  // No two cells overlap.
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const a = l.cells[i];
      const b = l.cells[j];
      const overlap = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      assert.ok(!overlap, `cells ${i} and ${j} overlap`);
    }
  return l;
}

test('fourteen figures fill 1600 x 980 in three rows and sit in one row at 3840 x 1080 (the options Studio.tsx passes)', () => {
  const small = checkLayout(14, 1094, 659, { captionH: 58, maxStage: 300 });
  assert.deepEqual([small.rows, small.cols], [3, 5], 'the wide figures fill the height in rows of 5, 5 and 4');
  // No empty band: a stage and its caption take nearly all of each row.
  for (const c of small.cells) assert.ok(c.stageH + 58 >= c.h * 0.95, `row filled: stage ${c.stageH} in a ${c.h.toFixed(0)} px row`);
  const wide = checkLayout(14, 3214, 736, { captionH: 64, maxStage: 420, maxRows: 1 });
  assert.deepEqual([wide.rows, wide.cols], [1, 14]);
  assert.deepEqual([studioLayout(14, 3214, 860).rows, studioLayout(14, 3214, 860).cols], [2, 7], 'with no row limit, two rows fill a taller studio');
  assert.ok(wide.cells[0].stageH > small.cells[0].stageH, 'the ultrawide gets larger figures');
  assert.ok(wide.cells[0].stageH <= 420, 'never larger than the cap');
});

test('the Chief is drawn larger, so its head, mark and title sit higher; each row has one floor line', () => {
  const l = studioLayout(14, 1094, 659, { captionH: 58, maxStage: 300 });
  const c = l.cells[0];
  const big = sizedCell(c, 1.08);
  assert.ok(big.headY < c.headY && big.baseY === c.baseY, 'the head is higher, the feet stay on the floor');
  assert.ok(Math.abs(c.baseY - big.headY - (c.baseY - c.headY) * 1.08) < 1e-9);
  assert.ok(big.markY < c.markY && big.bubbleY < c.bubbleY);
  assert.equal(sizedCell(c, 1), c);
  assert.equal(rowFloors(l).length, 3);
});

test('rows are balanced and a short last row is centred', () => {
  const l = checkLayout(13, 1110, 650);
  const rows = new Map<number, number[]>();
  for (const c of l.cells) rows.set(c.y, [...(rows.get(c.y) ?? []), c.baseX]);
  const counts = [...rows.values()].map((r) => r.length);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `balanced: ${counts}`);
  const last = [...rows.values()].at(-1)!;
  const mid = (last[0] + last[last.length - 1]) / 2;
  assert.ok(Math.abs(mid - 1110 / 2) < 1, 'the short row is centred');
  for (const n of [1, 3, 7, 20]) checkLayout(n, 1400, 700);
  assert.deepEqual(studioLayout(0, 1000, 600).cells, []);
  assert.deepEqual(studioLayout(5, 0, 600).cells, [], 'nothing before the studio has a size');
});

// ---------------------------------------------------------------- Home's summary

const NOW = new Date(2026, 11, 2, 14, 0, 0, 0).getTime();
const at = (h: number, dayOffset = 0) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, 0, 0, 0);
  return d.toISOString();
};
let seq = 0;
const run = (status: Run['status'], endedAt?: string): Run => ({ id: `r${++seq}`, agentId: 'a', title: 't', prompt: '', status, folder: '', outputDir: '', createdAt: endedAt ?? at(9), startedAt: endedAt ?? at(9), endedAt, pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' }, skillsUsed: [], stepCount: 1, files: [], origin: 'manual' }) as Run;

test('homeSummary counts today, this time yesterday, failures and the hour bars', () => {
  const runs = [run('done', at(9)), run('done', at(11)), run('failed', at(12)), run('done', at(10, -1)), run('done', at(18, -1)), run('working')];
  const s = homeSummary(runs, NOW);
  assert.equal(s.done, 2);
  assert.equal(s.yesterdaySoFar, 1, 'yesterday after 2 pm does not count yet');
  assert.equal(s.failed, 1);
  assert.equal(s.clean, 2 / 3);
  assert.equal(s.hours.today.length, 24);
  assert.equal(s.hours.today[9], 1);
  assert.equal(s.hours.today[15], null, 'hours still to come are empty');
  assert.equal(s.hours.yesterday[18], 1);
});

const words = (parts: ReturnType<typeof summarySentence>) => parts.map((p) => p.text).join('');

test('the summary sentence reads plainly, with the figures marked and one tone each', () => {
  const parts = summarySentence({ done: 15, yesterdaySoFar: 10, failed: 1 }, 3, 4);
  assert.equal(words(parts), '15 runs finished today, 5 more than this time yesterday, 1 failed. 3 agents working, 4 need you');
  assert.equal(parts.find((p) => p.text === '15 runs')?.tone, 'accent', 'the run count carries the one accent');
  assert.equal(parts.find((p) => p.text === '5 more')?.tone, undefined, 'a change is a figure, not a colour');
  assert.equal(parts.find((p) => p.text === '1 failed')?.tone, 'bad');
  assert.ok(parts.find((p) => p.text === '4 need you')?.faces, 'the faces of who needs you sit after it');
  assert.equal(words(summarySentence({ done: 1, yesterdaySoFar: 3, failed: 0 }, 1, 1)), '1 run finished today, 2 fewer than this time yesterday. 1 agent working, 1 needs you');
  assert.equal(words(summarySentence({ done: 2, yesterdaySoFar: 2, failed: 0 }, 0, 0)), '2 runs finished today, as many as this time yesterday.');
  assert.equal(words(summarySentence({ done: 0, yesterdaySoFar: 0, failed: 0 }, 0, 0)), 'Quiet so far today.');
  assert.equal(words(summarySentence({ done: 0, yesterdaySoFar: 0, failed: 0 }, 0, 1)), 'Quiet so far today. 1 needs you', 'no full stop floats after the faces');
  assert.equal(words(summarySentence({ done: 0, yesterdaySoFar: 0, failed: 0 }, 2, 0)), 'Quiet so far today. 2 agents working.');
  assert.ok(!words(summarySentence({ done: 4, yesterdaySoFar: 1, failed: 2 }, 2, 0)).includes('—'), 'no dashes in the words');
});
