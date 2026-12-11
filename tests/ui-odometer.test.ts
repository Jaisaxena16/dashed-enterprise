import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ODO_CELLS, cellDigit, cellOffsetPct, changeDir, restCell, settleCell, wheelTarget } from '../web/src/ui/odometer.ts';

test('a wheel rests in the middle run', () => {
  for (let d = 0; d <= 9; d++) assert.equal(cellDigit(restCell(d)), d);
  assert.equal(restCell(0), 10);
  assert.equal(restCell(9), 19);
});

test('9 to 0 on a rise rolls forward by one cell, not back through 8 to 0', () => {
  const t = wheelTarget(restCell(9), 0, 1);
  assert.equal(t, 20);
  assert.equal(cellDigit(t), 0);
  assert.equal(settleCell(t), restCell(0));
});

test('0 to 9 on a fall rolls back by one cell, not forward through 1 to 9', () => {
  const t = wheelTarget(restCell(0), 9, -1);
  assert.equal(t, 9);
  assert.equal(cellDigit(t), 9);
  assert.equal(settleCell(t), restCell(9));
});

test('every digit pair moves in the direction of change, by at most nine cells, inside the strip', () => {
  for (let a = 0; a <= 9; a++) {
    for (let b = 0; b <= 9; b++) {
      for (const dir of [1, -1] as const) {
        const from = restCell(a);
        const t = wheelTarget(from, b, dir);
        assert.equal(cellDigit(t), b);
        assert.ok(t >= 0 && t < ODO_CELLS, `target ${t} inside the strip`);
        if (a === b) assert.equal(t, from);
        else if (dir > 0) assert.ok(t > from && t - from <= 9);
        else assert.ok(t < from && from - t <= 9);
      }
    }
  }
});

test('a plain +1 step is one cell forward', () => {
  for (let a = 0; a <= 8; a++) assert.equal(wheelTarget(restCell(a), a + 1, 1), restCell(a) + 1);
});

test('changeDir and the strip offset', () => {
  assert.equal(changeDir(9, 10), 1);
  assert.equal(changeDir(10, 9), -1);
  assert.equal(changeDir(4, 4), 0);
  assert.equal(cellOffsetPct(0), -0);
  assert.equal(Math.round(cellOffsetPct(15)), -50);
});
