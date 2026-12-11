// A run started from the composer with text from a task or an earlier run is marked, so it gets only its agent's servers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composerUntrusted } from '../web/src/panels/runTrust.ts';

test('the composer marks runs whose prompt came from a task or an earlier run, even after an edit', () => {
  assert.equal(composerUntrusted({ fromText: true }), true, 'opened from an earlier run');
  assert.equal(composerUntrusted({ taskId: 't1', fromText: true }), true, 'opened from a task');
  assert.equal(composerUntrusted({ taskId: 't1' }), true, 'any task link counts');
  assert.equal(composerUntrusted({}, 't2'), true, 'a task linked before Start counts');
  assert.equal(composerUntrusted({}), false, 'a prompt you typed yourself keeps Use all my MCP servers');
  assert.equal(composerUntrusted({ fromText: false }, ''), false);
});
