// The assignment flight's off-screen landing (web/src/mission/offscreen.ts) and the hero's live moment helpers
// (web/src/home/ops.ts newestDone, growFrom). Pure geometry and selectors; the browser checks live in the scratchpad.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MARKER_DOT_X, MARKER_GAP, MARKER_H, MARKER_W, edgeOf, intersect, isEmpty, markerLabel, markerPoint, seenIn } from '../web/src/mission/offscreen.ts';
import { growFrom, newestDone } from '../web/src/home/ops.ts';
import type { Run } from '../shared/types.ts';

// The Home view at 1600 x 980: it scrolls under the 56 px top bar and stops at the sticky keycap line at 940.
const AREA = { left: 0, top: 56, right: 1600, bottom: 940 };
const WALL = { left: 24, top: 690, right: 1054, bottom: 1700 };

test('a lamp inside the visible area lands on the card', () => {
  assert.equal(edgeOf({ x: 60, y: 500 }, AREA), undefined);
  // Left and right do not matter: Mission control never scrolls sideways.
  assert.equal(edgeOf({ x: -40, y: 500 }, AREA), undefined);
});

test('a lamp under the keycap line, or just above it, is below the fold', () => {
  assert.equal(edgeOf({ x: 60, y: 945 }, AREA), 'below');
  assert.equal(edgeOf({ x: 60, y: 935 }, AREA), 'below', 'inside the 10 px margin still counts as hidden');
  assert.equal(edgeOf({ x: 60, y: 1200 }, AREA), 'below');
});

test('a lamp scrolled past the top is above', () => {
  assert.equal(edgeOf({ x: 60, y: 30 }, AREA), 'above');
  assert.equal(edgeOf({ x: 60, y: 60 }, AREA), 'above');
});

test('the marker sits on the edge, over Mission control, inside the window', () => {
  const below = markerPoint('below', AREA, WALL);
  assert.equal(below.y, AREA.bottom - MARKER_GAP - MARKER_H / 2);
  // Centred over the wall's columns (24 to 1054), with its lamp MARKER_DOT_X in from its left edge.
  assert.equal(below.x, Math.round((24 + 1054) / 2 - MARKER_W / 2 + MARKER_DOT_X));
  const above = markerPoint('above', AREA, WALL);
  assert.equal(above.y, AREA.top + MARKER_GAP + MARKER_H / 2);
  // A wall narrower than the marker keeps the marker's lamp inside the wall's left edge.
  const narrow = markerPoint('below', AREA, { left: 100, right: 300, top: 0, bottom: 0 });
  assert.ok(narrow.x >= 100 + MARKER_DOT_X);
});

test('the marker is always inside the visible area', () => {
  for (const area of [AREA, { left: 0, top: 0, right: 3840, bottom: 1080 }, { left: 900, top: 60, right: 2300, bottom: 1040 }]) {
    for (const edge of ['below', 'above'] as const) {
      const p = markerPoint(edge, area, WALL);
      assert.ok(p.y - MARKER_H / 2 >= area.top && p.y + MARKER_H / 2 <= area.bottom, `${edge} y inside`);
      assert.ok(p.x >= area.left && p.x <= area.right, `${edge} x inside`);
    }
  }
});

test('a card counts as seen when its lamp shows and 40 percent of it does', () => {
  const card = { left: 24, top: 700, right: 360, bottom: 932 };
  assert.equal(seenIn(card, { x: 60, y: 730 }, AREA), true);
  const low = { left: 24, top: 900, right: 360, bottom: 1132 };
  assert.equal(seenIn(low, { x: 60, y: 930 }, AREA), false, 'the lamp is behind the keycap line');
  const half = { left: 24, top: 800, right: 360, bottom: 1132 };
  assert.equal(seenIn(half, { x: 60, y: 830 }, AREA), true, '140 of 332 px shows, the lamp is clear');
  const sliver = { left: 24, top: 860, right: 360, bottom: 1300 };
  assert.equal(seenIn(sliver, { x: 60, y: 890 }, AREA), false, '80 of 440 px is under 40 percent');
});

test('the marker names one or two agents and counts more', () => {
  assert.equal(markerLabel('below', ['Tester']), 'New work for Tester below');
  assert.equal(markerLabel('below', ['Tester', 'Builder']), 'New work for Tester and Builder below');
  assert.equal(markerLabel('above', ['Tester', 'Builder', 'Fixer', 'Auditor', 'Designer']), 'New work for 5 agents above');
});

test('intersect and isEmpty', () => {
  assert.deepEqual(intersect({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 5, top: -5, right: 20, bottom: 8 }), { left: 5, top: 0, right: 10, bottom: 8 });
  assert.equal(isEmpty(intersect({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 20, top: 0, right: 30, bottom: 10 })), true);
});

const run = (id: string, agentId: string, status: Run['status'], endedAt?: string): Run =>
  ({ id, agentId, title: id, prompt: '', status, folder: '', outputDir: '', createdAt: '2026-12-02T01:00:00.000Z', startedAt: '2026-12-02T01:00:00.000Z', endedAt, pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' }, skillsUsed: [], stepCount: 0, files: [] }) as unknown as Run;

test('the "+1" belongs to the newest clean finish, never a failure or one still open', () => {
  const now = Date.parse('2026-12-02T03:00:00.000Z');
  const runs = [
    run('a', 'tester', 'done', '2026-12-02T02:10:00.000Z'),
    run('b', 'builder', 'done', '2026-12-02T02:40:00.000Z'),
    run('c', 'fixer', 'failed', '2026-12-02T02:50:00.000Z'),
    run('d', 'designer', 'working'),
    run('e', 'auditor', 'done', '2026-12-02T03:30:00.000Z'),
  ];
  assert.equal(newestDone(runs, now)?.agentId, 'builder', 'the future one (e) does not count yet');
  assert.equal(newestDone([], now), undefined);
});

test('a bar grows from its old height by transform only', () => {
  assert.equal(growFrom(undefined, 0.5), undefined, 'first paint rises from zero elsewhere');
  assert.equal(growFrom(0.5, 0.5), undefined, 'no change, no motion');
  assert.equal(growFrom(0.25, 0.5), 0.5, 'one run to two: starts at half and eases to full');
  assert.equal(growFrom(1, 0.5), 2, 'the scale moved and the bar got shorter: it eases down');
  assert.equal(growFrom(0, 0.5), undefined, 'from nothing: the caller grows it from zero');
  assert.equal(growFrom(0.5, 0), undefined);
});
