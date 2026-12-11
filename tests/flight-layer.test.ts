import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLY_MS, STAGGER_MS, bez, controls, easeInOut } from '../web/src/mission/flightLayer.ts';

// The largest sideways distance of the curve from the straight line between its ends.
function maxBow(p0: { x: number; y: number }, p3: { x: number; y: number }, side: 1 | -1): number {
  const { c1, c2 } = controls(p0, p3, side);
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const len = Math.hypot(dx, dy);
  let best = 0;
  for (let i = 0; i <= 40; i++) {
    const p = bez(p0, c1, c2, p3, i / 40);
    best = Math.max(best, Math.abs((p.x - p0.x) * dy - (p.y - p0.y) * dx) / len);
  }
  return best;
}

test('a flight to a target straight below its source still bows clearly sideways', () => {
  const from = { x: 400, y: 100 };
  const to = { x: 400, y: 520 };
  assert.ok(maxBow(from, to, 1) >= 40, 'bows at least 40 px');
  const right = controls(from, to, 1);
  const left = controls(from, to, -1);
  // The two sides bow in opposite directions, so a burst fans out.
  assert.ok(Math.sign(right.c1.x - 400) === -Math.sign(left.c1.x - 400));
  assert.notEqual(right.c1.x, 400);
});

test('short hops bow at least 56 px at the control points and long flights at most 220 px', () => {
  const near = controls({ x: 0, y: 0 }, { x: 0, y: 60 }, 1);
  assert.ok(Math.abs(near.c1.x) >= 55.9);
  const far = controls({ x: 0, y: 0 }, { x: 3000, y: 0 }, 1);
  assert.ok(Math.abs(far.c1.y) <= 220.1);
});

test('the curve starts at the source and ends at the target', () => {
  const from = { x: 10, y: 20 };
  const to = { x: 300, y: 700 };
  const { c1, c2 } = controls(from, to, -1);
  assert.deepEqual(bez(from, c1, c2, to, 0), from);
  const end = bez(from, c1, c2, to, 1);
  assert.ok(Math.abs(end.x - to.x) < 1e-9 && Math.abs(end.y - to.y) < 1e-9);
});

test('timing: 700 to 900 ms, ease in-out, bursts staggered about 120 ms', () => {
  assert.ok(FLY_MS >= 700 && FLY_MS <= 900);
  assert.equal(STAGGER_MS, 120);
  assert.equal(easeInOut(0), 0);
  assert.equal(easeInOut(1), 1);
  assert.ok(Math.abs(easeInOut(0.5) - 0.5) < 1e-9);
  assert.ok(easeInOut(0.1) < 0.1 && easeInOut(0.9) > 0.9);
});
