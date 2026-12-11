import { test } from 'node:test';
import assert from 'node:assert/strict';
import { floorFailureNote, isWebglFailure } from '../web/src/floorError.ts';

test('WebGL failures are recognised', () => {
  assert.equal(isWebglFailure(new Error('Error creating WebGL context.')), true);
  assert.equal(isWebglFailure(new Error('THREE.WebGLRenderer: Error creating WebGL context.')), true);
  assert.equal(isWebglFailure(new Error('Could not get a graphics context')), true);
  assert.equal(isWebglFailure('WebGL context lost'), true);
});

test('chunk load and render errors are not blamed on the browser', () => {
  assert.equal(isWebglFailure(new TypeError('Failed to fetch dynamically imported module: http://localhost/Floor.tsx')), false);
  assert.equal(isWebglFailure(new Error('Cannot read properties of undefined')), false);
  assert.equal(isWebglFailure(undefined), false);
  assert.equal(isWebglFailure(null), false);
});

test('the note is neutral unless WebGL failed, and offers Try again', () => {
  const neutral = floorFailureNote(new Error('Failed to fetch dynamically imported module'));
  assert.ok(!/in this browser/.test(neutral));
  assert.ok(/Try again/.test(neutral));
  assert.ok(/in this browser/.test(floorFailureNote(new Error('Error creating WebGL context'))));
  assert.ok(!/—/.test(neutral));
});
