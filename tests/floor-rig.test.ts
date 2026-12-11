import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vector3, Box3 } from 'three';
import { poseRig, PART, RIG } from '../web/src/floor/rig.ts';
import { FIG_SCALE, FloorSim, SIT_EXIT_S } from '../web/src/floor/steering.ts';
import { APPROVALS, computeLayout, DESK } from '../web/src/floor/layout.ts';
import { MODEL } from '../web/src/floor/figureAnim.ts';
import { geometries } from '../web/src/floor/assets.ts';

const pose = () => ({ legL: 0, legR: 0, armLPitch: 0.04, armRPitch: 0.04, armLRoll: 0.05, armRRoll: -0.05, headYaw: 0, headPitch: 0, lean: 0, bob: 0, hop: 0, sway: 0, shift: 0 });
const pt = (m: any, x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(m);

test('geometries build with sensible sizes', () => {
  const g = geometries();
  for (const [k, geo] of Object.entries(g)) {
    assert.ok((geo as any).attributes?.position?.count > 0, `${k} has no vertices`);
  }
  const box = new Box3().setFromBufferAttribute(g.proxy.attributes.position as any);
  // The pointer target around a figure is as tall as a standing figure.
  assert.ok(Math.abs(box.max.y - RIG.height * FIG_SCALE) < 0.01, `proxy ${box.max.y}`);
  assert.ok(Math.abs(box.min.y) < 0.01);
});

test('standing rig: feet on the floor, head about 1.05 high, visor faces forward', () => {
  for (const yaw of [0, 1.1, -2.3]) {
    const f = { x: 2, y: 0, z: -1, yaw, pose: pose() };
    const P = poseRig(f, FIG_SCALE);
    const footL = pt(P[PART.legL], 0, -RIG.legHalf, 0);
    const footR = pt(P[PART.legR], 0, -RIG.legHalf, 0);
    const headTop = pt(P[PART.head], 0, RIG.headR, 0);
    const headC = pt(P[PART.head], 0, 0, 0);
    const visor = pt(P[PART.head], 0, 0, RIG.headR).sub(headC).normalize();
    assert.ok(Math.abs(footL.y) < 0.005 && Math.abs(footR.y) < 0.005, `feet at ${footL.y}, ${footR.y}`);
    // The rig stands 1.34 units tall at scale 1; FIG_SCALE sizes it for the floor.
    assert.ok(Math.abs(headTop.y - 1.3397 * FIG_SCALE) < 0.01, `head top ${headTop.y}`);
    const fwd = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    assert.ok(visor.dot(fwd) > 0.98, `visor faces ${visor.toArray()} vs ${fwd.toArray()}`);
    // left arm on the figure's left: left = up x forward
    const left = new Vector3(0, 1, 0).cross(fwd);
    const shoulderL = pt(P[PART.armL], 0, RIG.armHalf, 0);
    const shoulderR = pt(P[PART.armR], 0, RIG.armHalf, 0);
    assert.ok(shoulderL.clone().sub(shoulderR).dot(left) > 0.2, 'left arm is on the left');
  }
});

test('seated work: the chair is where the Sitting clips put the hips, the keyboard is in reach, the waiting figure faces the orb', () => {
  const agents = ['chief-of-staff', 'fixer', 'tester'].map((id) => ({ id, name: id, icon: id === 'chief-of-staff' ? 'crown' : 'bot' }));
  const L = computeLayout(agents);
  const sim = new FloorSim(L, () => 0.42);
  const sa = agents.map((a) => ({ id: a.id, color: '#2B94BB' }));
  sim.sync(sa, new Map<string, any>([
    ['chief-of-staff', { agentId: 'chief-of-staff', state: 'idle' }],
    ['fixer', { agentId: 'fixer', state: 'working', label: 'Editing', since: '2026-11-16T00:00:00Z' }],
    ['tester', { agentId: 'tester', state: 'needs_you', label: 'Wants', since: '2026-11-16T00:00:00Z' }],
  ]));
  for (let i = 0; i < 120; i++) sim.update(1 / 60);
  const fixer = sim.byId.get('fixer')!;
  const desk = L.deskByAgent.get('fixer')!;
  // Placed straight at its desk on load: already in the chair, facing the monitor.
  assert.equal(fixer.seat, 'seated');
  assert.equal(fixer.sit, 1);
  assert.ok(Math.hypot(fixer.x - desk.stand.x, fixer.z - desk.stand.z) < 1e-6, 'on the spot it sits down from');
  const fwd = new Vector3(Math.sin(fixer.yaw), 0, Math.cos(fixer.yaw));
  const toMonitor = new Vector3(desk.monitor.x - fixer.x, 0, desk.monitor.z - fixer.z).normalize();
  assert.ok(fwd.dot(toMonitor) > 0.98, 'faces the monitor');
  // Sitting_Idle_Loop puts the pelvis 0.33 m behind the feet at 0.54 m (model scale 1): the chair seat is
  // there, and its top is where the thighs rest.
  const hipsBack = 0.33 * MODEL.scale;
  assert.ok(Math.abs(DESK.seat - DESK.stand - hipsBack) < 0.05, `seat ${DESK.seat - DESK.stand} behind the stand vs hips ${hipsBack.toFixed(2)}`);
  const hipsY = 0.54 * MODEL.scale;
  assert.ok(DESK.seatY < hipsY - 0.04 && DESK.seatY > hipsY - 0.12, `seat top ${DESK.seatY} under the hip joints at ${hipsY.toFixed(2)}`);
  // Knees (0.11 m ahead of the feet, 0.53 m up) pass under the desk top, and the keyboard is within reach of
  // a seated shoulder (about 0.2 m behind the feet, 0.95 m up; arm about 0.52 m).
  const kneeY = 0.53 * MODEL.scale + 0.06;
  assert.ok(kneeY < DESK.topY - DESK.t - 0.05, 'knees clear the desk top');
  const shoulder = new Vector3(0, 0.95, -0.2);
  const keys = new Vector3(0.13, DESK.topY + 0.045, DESK.stand - DESK.keyboard + 0.02);
  assert.ok(shoulder.distanceTo(keys) < 0.52, `keyboard at ${shoulder.distanceTo(keys).toFixed(2)} m from the shoulder`);
  // The waiting figure faces the orb.
  const tester = sim.byId.get('tester')!;
  const tf = new Vector3(Math.sin(tester.yaw), 0, Math.cos(tester.yaw));
  const toOrb = new Vector3(APPROVALS.x - tester.x, 0, APPROVALS.z - tester.z).normalize();
  assert.ok(tf.dot(toOrb) > 0.95, 'tester faces the orb');
  assert.equal(tester.seat, 'stand');
});

test('seated work: a figure stands up before it walks away, and sits down when it reaches its desk', () => {
  const agents = ['chief-of-staff', 'fixer'].map((id) => ({ id, name: id, icon: id === 'chief-of-staff' ? 'crown' : 'bot' }));
  const L = computeLayout(agents);
  const sim = new FloorSim(L, () => 0.42);
  const sa = agents.map((a) => ({ id: a.id, color: '#2B94BB' }));
  const views = (state: string) =>
    new Map<string, any>([
      ['chief-of-staff', { agentId: 'chief-of-staff', state: 'idle' }],
      ['fixer', { agentId: 'fixer', state, runId: 'r1', label: 'x', since: `2026-11-16T00:00:0${state.length % 10}Z` }],
    ]);
  sim.sync(sa, views('working'));
  const f = sim.byId.get('fixer')!;
  assert.equal(f.seat, 'seated');
  const x0 = f.x;
  const z0 = f.z;
  sim.sync(sa, views('needs_you'));
  assert.equal(f.seat, 'exit', 'stands up first');
  for (let i = 0; i < Math.floor(SIT_EXIT_S * 60) - 2; i++) {
    sim.update(1 / 60);
    assert.ok(Math.hypot(f.x - x0, f.z - z0) < 1e-6, 'does not slide while standing up');
  }
  for (let i = 0; i < 60 * 20; i++) sim.update(1 / 60);
  assert.equal(f.seat, 'stand');
  assert.equal(f.goal, 'queue');
  sim.sync(sa, views('working'));
  let entered = false;
  for (let i = 0; i < 60 * 30; i++) {
    sim.update(1 / 60);
    if (f.seat === 'enter') entered = true;
  }
  assert.ok(entered, 'sat down with the clip');
  assert.equal(f.seat, 'seated');
  assert.ok(Math.hypot(f.x - x0, f.z - z0) < 0.06, 'back on its spot');
});
