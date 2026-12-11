import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, inLounge, WALL, yawTo } from '../web/src/floor/layout.ts';
import { applyGesture, FloorSim, GESTURE_S, gestureWeight, type GestureKind, type Pose } from '../web/src/floor/steering.ts';

const rest = (): Pose => ({ legL: 0, legR: 0, armLPitch: 0.04, armRPitch: 0.04, armLRoll: 0.05, armRRoll: -0.05, headYaw: 0, headPitch: 0, lean: 0, bob: 0, hop: 0, sway: 0, shift: 0 });

const names = ['Chief of Staff', 'Researcher', 'Reviewer', 'Tester', 'Auditor', 'Fixer'];
const agents = names.map((n, i) => ({ id: i === 0 ? 'chief-of-staff' : n.toLowerCase(), name: n, icon: i === 0 ? 'crown' : 'bot' }));
const sa = agents.map((a) => ({ id: a.id, color: '#2B94BB' }));
const idleViews = () => new Map<string, any>(agents.map((a) => [a.id, { agentId: a.id, state: 'idle' }]));

function makeSim(seed = 11) {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const sim = new FloorSim(computeLayout(agents), rnd);
  sim.sync(sa, idleViews());
  return sim;
}

function run(sim: FloorSim, seconds: number, each?: () => void) {
  const n = Math.round(seconds * 60);
  for (let i = 0; i < n; i++) {
    sim.update(1 / 60);
    each?.();
  }
}

test('gesture weight is zero at both ends and one through the middle', () => {
  assert.equal(gestureWeight(0), 0);
  assert.equal(gestureWeight(1), 0);
  assert.equal(gestureWeight(-0.2), 0);
  assert.equal(gestureWeight(1.4), 0);
  assert.ok(gestureWeight(0.5) > 0.999);
  assert.ok(gestureWeight(0.05) > 0 && gestureWeight(0.05) < 0.5);
  assert.ok(gestureWeight(0.95) > 0 && gestureWeight(0.95) < 0.5);
});

test('every gesture is brief and the cheer is under 1.2 seconds', () => {
  for (const [k, s] of Object.entries(GESTURE_S)) assert.ok(s > 0.5 && s <= 1.5, `${k} lasts ${s}`);
  assert.ok(GESTURE_S.cheer < 1.2);
});

test('cheer: both arms go above the head and the body hops in the first half only', () => {
  const p = rest();
  applyGesture('cheer', 0.5, p);
  assert.ok(p.armLPitch < -2.5 && p.armRPitch < -2.5, `arms ${p.armLPitch}, ${p.armRPitch}`);
  assert.ok(p.armLRoll > 0.2 && p.armRRoll < -0.2, 'arms open a little');
  const hopMid = rest();
  applyGesture('cheer', 0.25, hopMid);
  assert.ok(hopMid.hop > 0.08 && hopMid.hop < 0.12, `hop ${hopMid.hop}`);
  const late = rest();
  applyGesture('cheer', 0.8, late);
  assert.equal(late.hop, 0);
  const none = rest();
  applyGesture('cheer', 0, none);
  assert.deepEqual(none, rest(), 'no change at the very start');
  applyGesture('cheer', 1, none);
  assert.deepEqual(none, rest(), 'no change at the very end');
});

test('concern: one hand goes to the head, the body slumps forward, the other arm stays down', () => {
  const p = rest();
  applyGesture('concern', 0.5, p);
  assert.ok(p.armRPitch < -2.2, `right hand ${p.armRPitch}`);
  assert.ok(p.armRRoll > 0.2, 'hand turns in toward the head');
  assert.ok(p.headPitch > 0.2 && p.lean > 0.08, 'head down and slumped');
  assert.equal(p.armLPitch, 0.04, 'left arm untouched');
});

test('nod: two quick dips of the head that start and end level', () => {
  const samples: number[] = [];
  for (let i = 0; i <= 100; i++) {
    const p = rest();
    applyGesture('nod', i / 100, p);
    samples.push(p.headPitch);
  }
  assert.ok(Math.abs(samples[0]) < 1e-9 && Math.abs(samples[100]) < 1e-9, 'level at the ends');
  let peaks = 0;
  for (let i = 1; i < 100; i++) if (samples[i] > samples[i - 1] && samples[i] >= samples[i + 1] && samples[i] > 0.2) peaks++;
  assert.equal(peaks, 2, 'two dips');
  assert.ok(Math.max(...samples) > 0.28 && Math.max(...samples) < 0.36);
});

test('shrug: forearms out and forward on both sides', () => {
  const p = rest();
  applyGesture('shrug', 0.5, p);
  assert.ok(p.armLRoll > 0.6 && p.armRRoll < -0.6, 'arms out');
  assert.ok(p.armLPitch < -0.4 && p.armRPitch < -0.4, 'forearms forward');
});

test('glance: the head turns toward the target but never past the limit', () => {
  const a = rest();
  applyGesture('glance', 0.5, a, 0.6);
  assert.ok(Math.abs(a.headYaw - 0.6) < 1e-6);
  const b = rest();
  applyGesture('glance', 0.5, b, 2.8);
  assert.ok(b.headYaw <= 1.1 + 1e-9 && b.headYaw > 1.0, `clamped ${b.headYaw}`);
  const c = rest();
  applyGesture('glance', 0.5, c, -2.8);
  assert.ok(c.headYaw >= -1.1 - 1e-9 && c.headYaw < -1.0);
});

test('sim: a played gesture blends into the pose, peaks, and is cleared when its time is up', () => {
  const sim = makeSim();
  const f = sim.byId.get('researcher')!;
  run(sim, 2);
  // Hold the figure still (a walk swings the arms over any gesture), as the glance test does.
  f.arrived = true;
  f.goal = 'wander';
  f.pauseUntil = 1e9;
  f.vx = f.vz = f.speed = 0;
  f.walkAmt = 0;
  run(sim, 0.5);
  assert.ok(sim.playGesture('researcher', 'cheer'));
  assert.equal(f.gesture, 'cheer');
  let minArm = 0;
  let maxHop = 0;
  run(sim, 0.55, () => {
    minArm = Math.min(minArm, f.pose.armLPitch);
    maxHop = Math.max(maxHop, f.pose.hop);
  });
  assert.ok(minArm < -1.5, `arms up (${minArm.toFixed(2)})`);
  assert.ok(maxHop > 0.05, `hop ${maxHop}`);
  run(sim, GESTURE_S.cheer + 0.2);
  assert.equal(f.gesture, null, 'gesture cleared');
  assert.equal(f.pose.hop, 0);
});

test('sim: the gesture runs on sim.t, so a paused sim does not advance it', () => {
  const sim = makeSim();
  const f = sim.byId.get('fixer')!;
  sim.playGesture(f, 'nod');
  sim.update(0);
  sim.update(0);
  assert.equal(f.gesture, 'nod', 'no time passed, still running');
  run(sim, GESTURE_S.nod * 0.5);
  assert.equal(f.gesture, 'nod');
  run(sim, GESTURE_S.nod * 0.6);
  assert.equal(f.gesture, null);
});

test('sim: the same gesture is not restarted at once, and a stronger one beats a weaker one', () => {
  const sim = makeSim();
  const f = sim.byId.get('tester')!;
  assert.ok(sim.playGesture(f, 'cheer'));
  const t0 = f.gestureT0;
  run(sim, 0.2);
  assert.equal(sim.playGesture(f, 'cheer'), false, 'repeat within 60 percent is ignored');
  assert.equal(f.gestureT0, t0);
  assert.equal(sim.playGesture(f, 'nod'), false, 'a nod cannot cut a cheer short');
  assert.equal(f.gesture, 'cheer');
  run(sim, GESTURE_S.cheer);
  assert.ok(sim.playGesture(f, 'nod'));
  assert.ok(sim.playGesture(f, 'shrug'), 'a shrug replaces a nod');
  assert.equal(f.gesture, 'shrug');
  assert.equal(sim.playGesture('nobody', 'nod'), false);
});

test('sim: calm motion plays no gestures at all', () => {
  const sim = makeSim();
  sim.reducedMotion = true;
  assert.equal(sim.playGesture('auditor', 'cheer'), false);
  assert.equal(sim.byId.get('auditor')!.gesture, null);
});

test('sim: glance turns the head toward the task wall, relative to the body', () => {
  const sim = makeSim();
  const f = sim.byId.get('reviewer')!;
  // Hold the figure still, facing the camera side, so the wall is off to one side of its body.
  f.arrived = true;
  f.goal = 'wander';
  f.pauseUntil = 1e9;
  f.yaw = 1.2;
  f.faceYaw = 1.2;
  f.x = -10;
  f.z = 2;
  sim.playGesture(f, 'glance');
  let peak = 0;
  run(sim, GESTURE_S.glance, () => {
    if (Math.abs(f.pose.headYaw) > Math.abs(peak)) peak = f.pose.headYaw;
  });
  const want = yawTo(f.x, f.z, 0, WALL.z);
  const wrapped = Math.atan2(Math.sin(want - f.yaw), Math.cos(want - f.yaw));
  const limited = Math.max(-1.1, Math.min(1.1, wrapped));
  assert.ok(Math.sign(peak) === Math.sign(limited), `turns the right way (${peak.toFixed(2)} vs ${limited.toFixed(2)})`);
  assert.ok(Math.abs(peak) > Math.abs(limited) * 0.6, `turns far enough (${peak.toFixed(2)} of ${limited.toFixed(2)})`);
});

test('sim: a done run cheers when it reaches the desk, and an error puts a hand to the head', () => {
  const sim = makeSim();
  const v = idleViews();
  v.set('fixer', { agentId: 'fixer', state: 'working', runId: 'r1', label: 'Editing', since: '2026-11-17T01:00:00Z' });
  v.set('tester', { agentId: 'tester', state: 'working', runId: 'r2', label: 'Testing', since: '2026-11-17T01:00:00Z' });
  sim.sync(sa, v);
  run(sim, 40);
  const fixer = sim.byId.get('fixer')!;
  const tester = sim.byId.get('tester')!;
  assert.ok(fixer.arrived && tester.arrived);
  const v2 = new Map(v);
  v2.set('fixer', { agentId: 'fixer', state: 'done', runId: 'r1', label: 'Done', since: '2026-11-17T01:05:00Z' });
  v2.set('tester', { agentId: 'tester', state: 'error', runId: 'r2', label: 'Failed', since: '2026-11-17T01:05:00Z' });
  sim.sync(sa, v2);
  assert.equal(fixer.gesture, 'cheer');
  assert.equal(tester.gesture, 'concern');
  let armUp = 0;
  let handUp = 0;
  run(sim, 1.2, () => {
    armUp = Math.min(armUp, fixer.pose.armRPitch);
    handUp = Math.min(handUp, tester.pose.armRPitch);
  });
  assert.ok(armUp < -2, `fixer arms up ${armUp}`);
  assert.ok(handUp < -1.8, `tester hand up ${handUp}`);
});

// ---------------------------------------------------------------- idle chat

function lounger(n: number) {
  const list = Array.from({ length: n }, (_, i) => ({ id: i === 0 ? 'chief-of-staff' : `a${i}`, name: i === 0 ? 'Chief of Staff' : `Agent ${i}`, icon: i === 0 ? 'crown' : 'bot' }));
  let s = 5;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const sim = new FloorSim(computeLayout(list), rnd);
  sim.sync(
    list.map((a) => ({ id: a.id, color: '#2B94BB' })),
    new Map<string, any>(list.map((a) => [a.id, { agentId: a.id, state: 'idle' }])),
  );
  return { sim, list };
}

test('chat: idle figures in the lounge pair up, face each other, then wander on', () => {
  const { sim } = lounger(8);
  let started = 0;
  let maxPairs = 0;
  let sawFacing = false;
  let was = 0;
  for (let i = 0; i < 60 * 180; i++) {
    sim.update(1 / 60);
    const c = sim.chatCount();
    maxPairs = Math.max(maxPairs, c);
    if (c > was) started += c - was;
    was = c;
    for (const f of sim.figures) {
      const o = f.chatPartner;
      if (!o) continue;
      assert.equal(o.chatPartner, f, 'chats are mutual');
      assert.ok(inLounge(f.x, f.z, 1.4) && inLounge(o.x, o.z, 1.4), 'chat stays in the lounge');
      if (f.arrived && f.speed < 0.05) {
        const want = Math.atan2(o.x - f.x, o.z - f.z);
        if (Math.abs(Math.atan2(Math.sin(want - f.yaw), Math.cos(want - f.yaw))) < 0.15) sawFacing = true;
      }
    }
  }
  assert.ok(started >= 2, `chats started: ${started}`);
  assert.ok(maxPairs <= 3, `never more than three chats at once (${maxPairs})`);
  assert.ok(sawFacing, 'partners turned toward each other');
  for (const f of sim.figures) if (f.chatPartner) assert.ok(f.chatUntil > sim.t, 'a running chat has time left');
});

test('chat: a state change ends the chat for both figures and leaves the new goal alone', () => {
  const { sim, list } = lounger(8);
  let pair: [string, string] | null = null;
  for (let i = 0; i < 60 * 240 && !pair; i++) {
    sim.update(1 / 60);
    for (const f of sim.figures) if (f.chatPartner && !pair) pair = [f.id, f.chatPartner.id];
  }
  assert.ok(pair, 'a chat started');
  const [a, b] = pair as [string, string];
  const views = new Map<string, any>(list.map((x) => [x.id, { agentId: x.id, state: 'idle' }]));
  views.set(a, { agentId: a, state: 'working', runId: 'r9', label: 'Reading', since: '2026-11-17T02:00:00Z' });
  sim.sync(
    list.map((x) => ({ id: x.id, color: '#2B94BB' })),
    views,
  );
  assert.equal(sim.byId.get(a)!.chatPartner, null);
  assert.equal(sim.byId.get(b)!.chatPartner, null);
  assert.equal(sim.byId.get(a)!.goal, 'desk', 'worker heads to its desk');
  assert.ok(Number.isFinite(sim.byId.get(a)!.faceYaw), 'the desk facing was not wiped by ending the chat');
});

test('chat: calm motion starts no new chats', () => {
  const { sim } = lounger(8);
  sim.reducedMotion = true;
  for (let i = 0; i < 60 * 120; i++) {
    sim.update(1 / 60);
    assert.equal(sim.chatCount(), 0);
  }
});

const _kinds: GestureKind[] = ['cheer', 'concern', 'nod', 'shrug', 'glance'];
test('every gesture kind has a duration', () => {
  assert.equal(_kinds.length, Object.keys(GESTURE_S).length);
});
