import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOOM_MS,
  LIVE_GAP_MS,
  MAX_BLOOMS,
  MAX_FLIGHT_MS,
  MAX_ORBS,
  MIN_FLIGHT_MS,
  TRAIL_DOTS,
  admit,
  announcement,
  bloomPoint,
  bloomRadius,
  clamp01,
  controlPoint,
  curvePoint,
  distance,
  easeInOut,
  easeOut,
  firstFree,
  flightDuration,
  hexToRgb,
  liveDelay,
  safeColor,
  sparkAngle,
  trailAlpha,
  trailLag,
  type Pt,
} from '../web/src/fx/flight.ts';

const pt = (): Pt => ({ x: 0, y: 0 });

test('limits match the brief: 6 orbs, 8 blooms, 600 ms blooms, 1.5 s live gap', () => {
  assert.equal(MAX_ORBS, 6);
  assert.equal(MAX_BLOOMS, 8);
  assert.equal(BLOOM_MS, 600);
  assert.equal(LIVE_GAP_MS, 1500);
  assert.equal(TRAIL_DOTS, 8); // a longer comet so the relay reads on white cards
});

test('flightDuration stays inside 650 to 900 ms and grows with distance', () => {
  assert.equal(flightDuration(0), MIN_FLIGHT_MS);
  assert.equal(flightDuration(100), MIN_FLIGHT_MS);
  assert.equal(flightDuration(800), MAX_FLIGHT_MS);
  assert.equal(flightDuration(5000), MAX_FLIGHT_MS);
  assert.equal(flightDuration(-50), MIN_FLIGHT_MS);
  assert.equal(flightDuration(Number.NaN), MIN_FLIGHT_MS);
  let prev = 0;
  for (let d = 0; d <= 1000; d += 25) {
    const ms = flightDuration(d);
    assert.ok(ms >= MIN_FLIGHT_MS && ms <= MAX_FLIGHT_MS, `${d}px gave ${ms}`);
    assert.ok(ms >= prev);
    prev = ms;
  }
  assert.equal(flightDuration(450), 775);
});

test('easing is monotonic, hits 0 and 1, and clamps', () => {
  for (const f of [easeInOut, easeOut]) {
    assert.equal(f(0), 0);
    assert.equal(f(1), 1);
    assert.equal(f(-3), 0);
    assert.equal(f(7), 1);
    let prev = -1;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const v = f(t);
      assert.ok(v >= prev - 1e-12);
      prev = v;
    }
  }
  assert.ok(Math.abs(easeInOut(0.5) - 0.5) < 1e-12);
  assert.equal(clamp01(Number.NaN), 0);
});

test('controlPoint: side 1 bulges upward, side -1 downward, size is 28 percent capped at 140 px', () => {
  const up = controlPoint(0, 300, 400, 300, 1, pt());
  assert.ok(Math.abs(up.x - 200) < 1e-9);
  assert.ok(up.y < 300, 'upward means a smaller y');
  assert.ok(Math.abs(up.y - (300 - 400 * 0.28)) < 1e-9);
  const down = controlPoint(0, 300, 400, 300, -1, pt());
  assert.ok(down.y > 300);
  assert.ok(Math.abs(down.y - (300 + 400 * 0.28)) < 1e-9);
  // long flight is capped at 140 px of bulge
  const far = controlPoint(0, 500, 2000, 500, 1, pt());
  assert.ok(Math.abs(far.y - 360) < 1e-9);
  // a vertical flight still bulges sideways, never along the line
  const vert = controlPoint(100, 0, 100, 400, 1, pt());
  assert.ok(Math.abs(vert.y - 200) < 1e-9);
  assert.ok(Math.abs(vert.x - 100) > 100);
  // either direction of the same hop picks the same upward side
  const back = controlPoint(400, 300, 0, 300, 1, pt());
  assert.ok(back.y < 300);
});

test('controlPoint: identical endpoints give the midpoint and no NaN', () => {
  const c = controlPoint(50, 60, 50, 60, 1, pt());
  assert.deepEqual(c, { x: 50, y: 60 });
});

test('controlPoint and curvePoint write into the object they are given', () => {
  const out = pt();
  assert.equal(controlPoint(0, 0, 10, 10, 1, out), out);
  assert.equal(curvePoint(0, 0, 5, -5, 10, 10, 0.5, out), out);
});

test('curvePoint hits both ends and the quadratic midpoint', () => {
  const a = curvePoint(10, 20, 60, -40, 110, 80, 0, pt());
  assert.deepEqual(a, { x: 10, y: 20 });
  const b = curvePoint(10, 20, 60, -40, 110, 80, 1, pt());
  assert.deepEqual(b, { x: 110, y: 80 });
  const m = curvePoint(10, 20, 60, -40, 110, 80, 0.5, pt());
  assert.ok(Math.abs(m.x - 60) < 1e-9);
  assert.ok(Math.abs(m.y - (0.25 * 20 + 0.5 * -40 + 0.25 * 80)) < 1e-9);
});

test('a flight stays on screen when the endpoints are on screen (control point inside a sane band)', () => {
  const c = controlPoint(40, 600, 900, 120, 1, pt());
  for (let t = 0; t <= 1; t += 0.1) {
    const p = curvePoint(40, 600, c.x, c.y, 900, 120, t, pt());
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(p.y > -200 && p.y < 800);
  }
});

test('pool cap: admit refuses at the cap, firstFree finds a hole and reports a full pool as -1', () => {
  assert.equal(admit(0, 6), true);
  assert.equal(admit(5, 6), true);
  assert.equal(admit(6, 6), false);
  assert.equal(admit(9, 6), false);
  const pool = Array.from({ length: 3 }, () => ({ active: false }));
  assert.equal(firstFree(pool), 0);
  pool[0].active = true;
  pool[1].active = true;
  assert.equal(firstFree(pool), 2);
  pool[2].active = true;
  assert.equal(firstFree(pool), -1);
  pool[1].active = false;
  assert.equal(firstFree(pool), 1);
});

test('extra effects are dropped, never queued: filling a full pool leaves it unchanged', () => {
  const pool = Array.from({ length: MAX_ORBS }, () => ({ active: false }));
  let spawned = 0;
  let dropped = 0;
  for (let i = 0; i < MAX_ORBS + 4; i++) {
    const slot = firstFree(pool);
    if (slot < 0) {
      dropped++;
      continue;
    }
    pool[slot].active = true;
    spawned++;
  }
  assert.equal(spawned, MAX_ORBS);
  assert.equal(dropped, 4);
});

test('trail fades and lags farther behind the orb', () => {
  let prevA = Infinity;
  let prevLag = 0;
  for (let k = 1; k <= TRAIL_DOTS; k++) {
    assert.ok(trailAlpha(k) > 0 && trailAlpha(k) < prevA);
    assert.ok(trailLag(k) > prevLag);
    prevA = trailAlpha(k);
    prevLag = trailLag(k);
  }
  assert.equal(trailAlpha(TRAIL_DOTS + 1), 0);
});

test('bloomPoint: centre for cards, left end for wide rows; radius is clamped 26 to 72', () => {
  const card = bloomPoint({ left: 100, top: 100, width: 200, height: 120 }, pt());
  assert.deepEqual(card, { x: 200, y: 160 });
  const row = bloomPoint({ left: 100, top: 100, width: 600, height: 40 }, pt());
  assert.ok(row.x < 200 && row.x > 100);
  assert.equal(row.y, 120);
  assert.equal(bloomRadius({ left: 0, top: 0, width: 10, height: 10 }), 26);
  assert.equal(bloomRadius({ left: 0, top: 0, width: 500, height: 500 }), 72);
  assert.equal(bloomRadius({ left: 0, top: 0, width: 60, height: 500 }), 54);
});

test('eight spark angles are evenly spaced and never point straight up or sideways', () => {
  const a = Array.from({ length: 8 }, (_, i) => sparkAngle(i));
  for (let i = 1; i < 8; i++) assert.ok(Math.abs(a[i] - a[i - 1] - Math.PI / 4) < 1e-12);
  for (const x of a) {
    assert.ok(Math.abs(Math.cos(x)) > 1e-6 && Math.abs(Math.sin(x)) > 1e-6);
  }
});

test('colours: hex parsing and a safe fallback', () => {
  assert.deepEqual(hexToRgb('#EF6099'), [239, 96, 153]);
  assert.deepEqual(hexToRgb(' #00c389 '), [0, 195, 137]);
  assert.equal(hexToRgb('#fff'), null);
  assert.equal(hexToRgb('red'), null);
  assert.equal(safeColor('#3C74B8', '#EF6099'), '#3C74B8');
  assert.equal(safeColor('nonsense', '#EF6099'), '#EF6099');
  assert.equal(safeColor(undefined, '#EF6099'), '#EF6099');
  assert.equal(safeColor(null, '#EF6099'), '#EF6099');
});

test('live region gate: speaks now when quiet, waits out the rest of the 1.5 s otherwise', () => {
  assert.equal(liveDelay(Number.NEGATIVE_INFINITY, 1000), 0);
  assert.equal(liveDelay(0, 1500), 0);
  assert.equal(liveDelay(0, 2000), 0);
  assert.equal(liveDelay(1000, 1400), 1100);
  assert.equal(liveDelay(1000, 1000), 1500);
  assert.equal(liveDelay(1000, 2499), 1);
});

test('announcements: the four sentences, preview prefix, stopped by the owner, missing agent', () => {
  assert.equal(announcement('started', 'Reviewer', false), 'Reviewer started.');
  assert.equal(announcement('finished', 'Reviewer', false), 'Reviewer finished.');
  assert.equal(announcement('needs', 'Researcher', false), 'Researcher needs you.');
  assert.equal(announcement('failed', 'Fixer', false), 'Fixer stopped with an error.');
  assert.equal(announcement('stopped', 'Fixer', false), 'Fixer was stopped.');
  assert.equal(announcement('started', 'Reviewer', true), 'Preview: Reviewer started.');
  assert.equal(announcement('needs', undefined, false), 'An agent needs you.');
  assert.equal(announcement('finished', '   ', false), 'An agent finished.');
  for (const kind of ['started', 'finished', 'needs', 'failed', 'stopped'] as const) {
    assert.ok(!announcement(kind, 'Tester', true).includes('—'), 'no em dashes');
  }
});

test('distance is euclidean', () => {
  assert.equal(distance(0, 0, 3, 4), 5);
});
