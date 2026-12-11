import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { acquireAssets, geometries, resetAssets, RESET_DELAY_MS } from '../web/src/floor/assets.ts';

// The caches outlive the last Floor by RESET_DELAY_MS, so the timer is driven with mock timers.

test('the last floor to unmount disposes and resets the shared geometries after the delay', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const first = geometries();
    let disposed = 0;
    first.sphere.addEventListener('dispose', () => disposed++);
    const a = acquireAssets();
    const b = acquireAssets();
    a();
    mock.timers.tick(RESET_DELAY_MS * 2);
    assert.equal(disposed, 0, 'one floor still mounted: nothing is freed');
    b();
    b(); // releasing twice must not go negative
    mock.timers.tick(RESET_DELAY_MS - 1);
    assert.equal(disposed, 0, 'still inside the grace period: the caches are kept');
    mock.timers.tick(1);
    assert.equal(disposed, 1, 'the delay passed with no floor: the geometry is freed');
    const second = geometries();
    assert.notEqual(second, first, 'caches rebuild on the next use');
    assert.ok(second.sphere.attributes.position.count > 0);
  } finally {
    resetAssets();
    mock.timers.reset();
  }
});

test('the grace period is about a minute', () => {
  assert.ok(RESET_DELAY_MS >= 45_000 && RESET_DELAY_MS <= 120_000, `${RESET_DELAY_MS} ms`);
});

test('a floor that mounts again inside the grace period cancels the reset (Home, Tasks, Home)', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const geo = geometries();
    let disposed = 0;
    geo.sphere.addEventListener('dispose', () => disposed++);
    const release = acquireAssets();
    release();
    mock.timers.tick(RESET_DELAY_MS - 5_000);
    const again = acquireAssets();
    mock.timers.tick(RESET_DELAY_MS * 3);
    assert.equal(disposed, 0, 'the returning floor kept every cache');
    assert.equal(geometries(), geo);
    // Leaving again starts a fresh full delay, not what was left of the first one.
    again();
    mock.timers.tick(RESET_DELAY_MS - 1);
    assert.equal(disposed, 0);
    mock.timers.tick(1);
    assert.equal(disposed, 1);
  } finally {
    resetAssets();
    mock.timers.reset();
  }
});

test('a remount in the same tick keeps the caches (React development remount)', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const geo = geometries();
    const release = acquireAssets();
    release();
    const again = acquireAssets();
    mock.timers.tick(RESET_DELAY_MS * 2);
    assert.equal(geometries(), geo);
    again();
  } finally {
    resetAssets();
    mock.timers.reset();
  }
});

test('resetAssets frees at once and cancels a pending timer', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const geo = geometries();
    acquireAssets()();
    resetAssets();
    const rebuilt = geometries();
    assert.notEqual(rebuilt, geo);
    mock.timers.tick(RESET_DELAY_MS * 2);
    assert.equal(geometries(), rebuilt, 'the cancelled timer does not free the new caches');
  } finally {
    resetAssets();
    mock.timers.reset();
  }
});
