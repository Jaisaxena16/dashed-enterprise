/// <reference lib="dom" />
// The live-region queue, relay source marks, effect canvas size and the triage outcome
// (web/src/fx/flight.ts, bus.ts and detect.ts): the pure parts of the accessibility and robustness fixes.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANNOUNCE_QUEUE_MAX,
  FX_MAX_DPR,
  FX_MAX_PIXELS,
  announceRank,
  announcement,
  flushAnnouncements,
  fxBackingSize,
  pickSource,
  queueAnnouncement,
  sourceKeys,
  type Announce,
} from '../web/src/fx/flight.ts';
import { fx } from '../web/src/fx/bus.ts';
import { EMPTY_FX_STATE, detect, type FxState } from '../web/src/fx/detect.ts';

const NOW = Date.parse('2026-11-17T10:00:00.000Z');
const state = (over: Partial<FxState> = {}): FxState => ({ ...EMPTY_FX_STATE, ready: true, connected: true, bootId: 'boot-1', snapshotSeq: 1, ...over });

const say = (kind: Announce['kind'], who?: string): Announce => ({ kind, text: announcement(kind, who, false) });
const texts = (q: readonly Announce[]) => q.map((x) => x.text);

beforeEach(() => fx._reset());

// ---------------------------------------------------------------- announcements

test('announcements: decisions and the cleared state have their own sentences', () => {
  assert.equal(announcement('allowed', 'Researcher', false), 'Allowed: Researcher.');
  assert.equal(announcement('denied', 'Reviewer', false), 'Denied: Reviewer.');
  assert.equal(announcement('allowed', undefined, false), 'Allowed.');
  assert.equal(announcement('denied', '  ', false), 'Denied.');
  assert.equal(announcement('cleared', undefined, false), 'Nothing needs you now.');
  assert.equal(announcement('allowed', 'Tester', true), 'Preview: Allowed: Tester.');
  for (const kind of ['allowed', 'denied', 'cleared'] as const) assert.ok(!announcement(kind, 'Tester', true).includes('—'), 'no em dashes');
});

// ---------------------------------------------------------------- the queue

test('live queue: a started message never overwrites a waiting needs-you (the lost-message case)', () => {
  let q: Announce[] = [];
  q = queueAnnouncement(q, say('needs', 'Researcher'));
  q = queueAnnouncement(q, say('started', 'Tester'));
  q = queueAnnouncement(q, say('finished', 'Reviewer'));
  assert.deepEqual(texts(q), ['Researcher needs you.', 'Tester started.', 'Reviewer finished.']);
  assert.equal(flushAnnouncements(q), 'Researcher needs you. Reviewer finished. Tester started.');
});

test('live queue: latest wins within started and finished, repeats are dropped, needs from two agents both stay', () => {
  let q: Announce[] = [];
  q = queueAnnouncement(q, say('started', 'A'));
  q = queueAnnouncement(q, say('started', 'B'));
  assert.deepEqual(texts(q), ['B started.']);
  q = queueAnnouncement(q, say('needs', 'A'));
  q = queueAnnouncement(q, say('needs', 'A'));
  q = queueAnnouncement(q, say('needs', 'B'));
  assert.deepEqual(texts(q), ['B started.', 'A needs you.', 'B needs you.']);
});

test('live queue: bounded, the least important and oldest message goes first, important ones are kept', () => {
  let q: Announce[] = [];
  for (const who of ['A', 'B', 'C', 'D', 'E']) q = queueAnnouncement(q, say('needs', who));
  assert.equal(q.length, ANNOUNCE_QUEUE_MAX);
  assert.deepEqual(texts(q), ['B needs you.', 'C needs you.', 'D needs you.', 'E needs you.']);
  // a started message arriving at a full queue of needs is the one dropped
  assert.deepEqual(texts(queueAnnouncement(q, say('started', 'Z'))), texts(q));
  // a low message makes room by going first when an important one arrives
  const mixed = queueAnnouncement([say('needs', 'A'), say('started', 'B'), say('finished', 'C'), say('allowed', 'D')], say('failed', 'E'));
  assert.deepEqual(texts(mixed), ['A needs you.', 'C finished.', 'Allowed: D.', 'E stopped with an error.']);
  assert.equal(queueAnnouncement([], say('started', 'A'), 0).length, 1, 'a zero cap still keeps one');
});

test('live queue: flush speaks the important messages first, then in arrival order', () => {
  const q = [say('started', 'A'), say('allowed', 'B'), say('needs', 'C'), say('cleared')];
  assert.equal(flushAnnouncements(q), 'C needs you. Allowed: B. Nothing needs you now. A started.');
  assert.equal(flushAnnouncements([]), '');
  assert.ok(announceRank('needs') > announceRank('started'));
  assert.ok(announceRank('failed') > announceRank('finished'));
});

test('queueAnnouncement does not change the array it was given', () => {
  const q = [say('started', 'A')];
  const next = queueAnnouncement(q, say('started', 'B'));
  assert.equal(q.length, 1);
  assert.equal(q[0].text, 'A started.');
  assert.notEqual(next, q);
});

// ---------------------------------------------------------------- the effect canvas

test('effect canvas size: capped at DPR 1.5 and 4 million pixels, never zero or NaN', () => {
  assert.deepEqual(fxBackingSize(1280, 720, 1), { pw: 1280, ph: 720 });
  assert.deepEqual(fxBackingSize(1280, 720, 2), { pw: 1920, ph: 1080 });
  const big = fxBackingSize(3840, 2160, 2);
  assert.ok(big.pw * big.ph <= FX_MAX_PIXELS * 1.001, `${big.pw}x${big.ph}`);
  assert.ok(Math.abs(big.pw / big.ph - 3840 / 2160) < 0.01, 'the aspect ratio is kept');
  assert.deepEqual(fxBackingSize(0, 0, 0), { pw: 1, ph: 1 });
  assert.deepEqual(fxBackingSize(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN), { pw: 1, ph: 1 });
  assert.equal(FX_MAX_DPR, 1.5);
});

// ---------------------------------------------------------------- relay source marks

test('source keys: run, agent, task, then the preview card, and the command bar for command and chain runs', () => {
  assert.deepEqual(sourceKeys({ runId: 'r1', agentId: 'a1', taskId: 't1', origin: 'manual' }, false), ['run:r1', 'agent:a1', 'task:t1']);
  assert.deepEqual(sourceKeys({ runId: 'r1', agentId: 'a1', origin: 'command' }, false), ['run:r1', 'agent:a1', 'cmd']);
  assert.deepEqual(sourceKeys({ runId: 'r1', agentId: 'a1', origin: 'chain' }, false), ['run:r1', 'agent:a1', 'cmd']);
  assert.deepEqual(sourceKeys({ runId: 'r1', agentId: 'a1', origin: 'chief' }, true), ['run:r1', 'agent:a1', 'preview:card']);
});

function fakeMarks(keys: string[]) {
  const marks = new Map<string, string>(keys.map((k) => [k, `rect:${k}`]));
  return {
    marks,
    take: (k: string) => {
      const v = marks.get(k) ?? null;
      marks.delete(k);
      return v;
    },
    clear: (k: string) => void marks.delete(k),
  };
}

test('pickSource: a chain run takes the command bar mark (the orb leaves the bar)', () => {
  const m = fakeMarks(['cmd']);
  assert.equal(pickSource({ runId: 'r1', agentId: 'a1', origin: 'chain' }, false, m.take, m.clear), 'rect:cmd');
  assert.equal(m.marks.size, 0);
});

test('pickSource: taking one mark clears its siblings, so a later run for the same agent finds nothing stale', () => {
  const m = fakeMarks(['run:r1', 'agent:a1', 'task:t1', 'cmd']);
  assert.equal(pickSource({ runId: 'r1', agentId: 'a1', taskId: 't1', origin: 'command' }, false, m.take, m.clear), 'rect:run:r1', 'the run mark wins');
  assert.equal(m.marks.size, 0, 'agent, task and cmd marks are gone too');
  assert.equal(pickSource({ runId: 'r2', agentId: 'a1', origin: 'chief' }, false, m.take, m.clear), null, 'the Chief run does not fly from a stale spot');
});

test('pickSource: a mark for another agent or an unrelated origin is left alone', () => {
  const m = fakeMarks(['agent:other', 'cmd']);
  assert.equal(pickSource({ runId: 'r1', agentId: 'a1', origin: 'manual' }, false, m.take, m.clear), null);
  assert.deepEqual([...m.marks.keys()].sort(), ['agent:other', 'cmd']);
});

test('pickSource: also clears when the take is not destructive', () => {
  const marks = new Map([
    ['agent:a1', 'r'],
    ['cmd', 'c'],
  ]);
  const got = pickSource({ runId: 'r1', agentId: 'a1', origin: 'command' }, false, (k) => marks.get(k) ?? null, (k) => void marks.delete(k));
  assert.equal(got, 'r');
  assert.equal(marks.size, 0);
});

test('pickSource works with the real bus marks and clearSource', () => {
  const rect = { left: 1, top: 2, width: 3, height: 4 };
  fx.markSource('agent:a1', rect);
  fx.markSource('cmd', rect);
  const got = pickSource({ runId: 'r1', agentId: 'a1', origin: 'chain' }, false, (k) => fx.takeSource(k), (k) => fx.clearSource(k));
  assert.deepEqual(got, rect);
  assert.equal(fx.takeSource('cmd'), null);
  fx.markSource('agent:a2', rect);
  fx.clearSource('agent:a2');
  assert.equal(fx.takeSource('agent:a2'), null);
  fx.clearSource('agent:nobody'); // harmless
});

// ---------------------------------------------------------------- triage outcome

test('a failed triage emits triage.failed, never triage.done, so Today does not deal old cards', () => {
  const on = state({ triageRunning: true });
  assert.deepEqual(detect(on, state({ triageRunning: false, triageOk: false }), NOW), [{ type: 'triage.failed' }]);
  assert.deepEqual(detect(on, state({ triageRunning: false, triageOk: true }), NOW), [{ type: 'triage.done' }]);
  // a new run after a failed one still starts normally; the old failure flag does not leak into it
  const failed = state({ triageRunning: false, triageOk: false });
  const again = state({ triageRunning: true, triageOk: false });
  assert.deepEqual(detect(failed, again, NOW), [{ type: 'triage.started' }]);
  assert.deepEqual(detect(again, again, NOW), []);
});

test('the default state counts triage as ok, so existing callers keep getting triage.done', () => {
  assert.equal(EMPTY_FX_STATE.triageOk, true);
});
