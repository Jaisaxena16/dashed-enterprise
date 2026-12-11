/// <reference lib="dom" />
// The FX bus (web/src/fx/bus.ts): listener isolation, hidden-tab drop, and source marks.
import { test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { TONE_HEX, fx, type FxEnvelope } from '../web/src/fx/bus.ts';

const g = globalThis as unknown as { document?: { visibilityState: string } };
const realWarn = console.warn;
let warnings: unknown[][] = [];

beforeEach(() => {
  fx._reset();
  warnings = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
});

afterEach(() => {
  console.warn = realWarn;
  delete g.document;
  fx._reset();
});

test('listeners receive the event with a timestamp and the preview flag', () => {
  const seen: FxEnvelope[] = [];
  fx.on((e) => seen.push(e));
  fx.emit({ type: 'triage.started' });
  fx.emit({ type: 'needs.cleared' }, { preview: true });
  assert.equal(seen.length, 2);
  assert.equal(seen[0].event.type, 'triage.started');
  assert.equal(seen[0].preview, false);
  assert.equal(seen[1].preview, true);
  assert.equal(typeof seen[0].at, 'number');
});

test('a listener that throws never stops the others, and is reported once', () => {
  const seen: string[] = [];
  fx.on(() => {
    throw new Error('broken effect');
  });
  fx.on((e) => seen.push(e.event.type));
  fx.emit({ type: 'triage.started' });
  fx.emit({ type: 'triage.done' });
  assert.deepEqual(seen, ['triage.started', 'triage.done']);
  assert.equal(warnings.length, 1, 'one warning for the broken listener, not one per event');
});

test('unsubscribing stops delivery, and a listener may unsubscribe while an event is delivered', () => {
  const seen: string[] = [];
  const off = fx.on((e) => seen.push(e.event.type));
  fx.emit({ type: 'triage.started' });
  off();
  fx.emit({ type: 'triage.done' });
  assert.deepEqual(seen, ['triage.started']);

  const order: string[] = [];
  const offSelf = fx.on(() => {
    order.push('self');
    offSelf();
  });
  fx.on(() => order.push('other'));
  fx.emit({ type: 'needs.cleared' });
  fx.emit({ type: 'needs.cleared' });
  assert.deepEqual(order, ['self', 'other', 'other']);
});

test('events are dropped while the tab is hidden, so nothing piles up for later', () => {
  const seen: string[] = [];
  fx.on((e) => seen.push(e.event.type));
  g.document = { visibilityState: 'hidden' };
  fx.emit({ type: 'triage.started' });
  assert.deepEqual(seen, []);
  g.document = { visibilityState: 'visible' };
  fx.emit({ type: 'triage.done' });
  assert.deepEqual(seen, ['triage.done']);
});

test('a source mark is taken once and then gone', () => {
  const rect = { left: 10, top: 20, width: 300, height: 60 };
  fx.markSource('task:t1', rect);
  assert.deepEqual(fx.takeSource('task:t1'), rect);
  assert.equal(fx.takeSource('task:t1'), null);
  assert.equal(fx.takeSource('task:never'), null);
});

test('a source mark copies the rectangle, so later changes to it do not leak in', () => {
  const rect = { left: 1, top: 2, width: 3, height: 4 };
  fx.markSource('cmd', rect);
  rect.left = 999;
  assert.deepEqual(fx.takeSource('cmd'), { left: 1, top: 2, width: 3, height: 4 });
});

test('an expired source mark is not returned', async () => {
  fx.markSource('run:r1', { left: 0, top: 0, width: 5, height: 5 }, 10);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(fx.takeSource('run:r1'), null);
  fx.markSource('run:r2', { left: 0, top: 0, width: 5, height: 5 }, -1);
  assert.equal(fx.takeSource('run:r2'), null, 'a mark with no time left is already expired');
});

test('marking again replaces the earlier mark for that key', () => {
  fx.markSource('need:n1', { left: 1, top: 1, width: 1, height: 1 });
  fx.markSource('need:n1', { left: 7, top: 7, width: 7, height: 7 });
  assert.deepEqual(fx.takeSource('need:n1'), { left: 7, top: 7, width: 7, height: 7 });
});

test('many marks do not grow without bound: expired ones are swept', async () => {
  for (let i = 0; i < 70; i++) fx.markSource(`k${i}`, { left: 0, top: 0, width: 1, height: 1 }, 1);
  await new Promise((r) => setTimeout(r, 20));
  fx.markSource('fresh', { left: 0, top: 0, width: 1, height: 1 });
  assert.notEqual(fx.takeSource('fresh'), null);
  assert.equal(fx.takeSource('k0'), null);
});

test('status colours match the theme (the card colour mix: orange live and needs you, black done, deep orange failed)', () => {
  assert.equal(TONE_HEX.accent, '#FD6029');
  assert.equal(TONE_HEX.mint, '#1D1D1F');
  assert.equal(TONE_HEX.amber, '#FD6029');
  assert.equal(TONE_HEX.coral, '#C33402');
  assert.equal(TONE_HEX.iris, '#6B6964');
});
