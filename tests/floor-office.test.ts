// The detailed office and the worker model: the merged furniture kit, the clip each figure
// state plays, the walk speed match, the model file itself, and the window walls fading. Pure: no DOM, no WebGL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Box3, BoxGeometry, Matrix4 } from 'three';
import { chooseClip, chatTalker, CLIPS, MODEL, walkRate, type AnimFigure } from '../web/src/floor/figureAnim.ts';
import { chair, GeoBag, plant, xf } from '../web/src/floor/kit.ts';
import { computeLayout, DESK, SERVICE_DESK_AGENT } from '../web/src/floor/layout.ts';
import { chairPose, CHAIR_OUT } from '../web/src/floor/Desks.tsx';
import { IDLE_SPEED, INTERACT_S, WALK_SPEED } from '../web/src/floor/steering.ts';
import { wallOpacity } from '../web/src/floor/Office.tsx';

function fig(over: Partial<AnimFigure> = {}): AnimFigure {
  return {
    state: 'idle',
    seat: 'stand',
    seatT0: -10,
    arrived: true,
    speed: 0,
    maxSpeed: WALK_SPEED,
    goal: 'wander',
    walkAmt: 0,
    talkUntil: -1,
    interactT0: -10,
    chatPartner: null,
    index: 0,
    chatT0: 0,
    ...over,
  };
}

test('clips: each state plays its clip (standing, walking, sitting down, seated, talking, standing up, reaching)', () => {
  assert.equal(chooseClip(fig(), 5).base, 'Idle_Loop');
  const walking = chooseClip(fig({ arrived: false, speed: WALK_SPEED, walkAmt: 1 }), 5);
  assert.equal(walking.walk, 'Walk_Loop');
  assert.equal(walking.walkWeight, 1);
  assert.equal(chooseClip(fig({ arrived: false, speed: IDLE_SPEED, maxSpeed: IDLE_SPEED, walkAmt: 1 }), 5).walk, 'Walk_Formal_Loop', 'a lounge stroll walks calmly');
  const sitting = chooseClip(fig({ state: 'working', seat: 'enter', seatT0: 4.2, goal: 'desk' }), 5);
  assert.equal(sitting.base, 'Sitting_Enter');
  assert.equal(sitting.t0, 4.2);
  assert.equal(sitting.walkWeight, 0, 'never walks while in the chair');
  assert.equal(chooseClip(fig({ state: 'working', seat: 'seated', goal: 'desk' }), 5).base, 'Sitting_Idle_Loop');
  assert.equal(chooseClip(fig({ state: 'working', seat: 'seated', goal: 'desk', talkUntil: 6 }), 5).base, 'Sitting_Talking_Loop');
  assert.equal(chooseClip(fig({ state: 'done', seat: 'exit', seatT0: 4.8 }), 5).base, 'Sitting_Exit');
  assert.equal(chooseClip(fig({ state: 'needs_you', goal: 'queue', interactT0: 4 }), 5).base, 'Interact');
  assert.equal(chooseClip(fig({ state: 'needs_you', goal: 'queue', interactT0: 4 }), 4 + INTERACT_S + 0.1).base, 'Idle_Loop', 'then stands and waits');
  assert.equal(chooseClip(fig({ talkUntil: 6 }), 5).base, 'Idle_Talking_Loop');
  assert.equal(chooseClip(fig({ interactT0: 4.5 }), 5, true).base, 'Idle_Loop', 'calm motion: no idle variation');
  for (const c of [sitting, walking]) assert.ok((CLIPS as readonly string[]).includes(c.base) && (CLIPS as readonly string[]).includes(c.walk));
});

test('clips: in a lounge chat the two take turns talking', () => {
  const a = { index: 1, chatPartner: { index: 4 }, chatT0: 10 };
  const b = { index: 4, chatPartner: { index: 1 }, chatT0: 10 };
  for (const t of [10.5, 12, 14.5, 17]) assert.notEqual(chatTalker(a, t), chatTalker(b, t), `at ${t}`);
});

test('walk: playback follows the ground speed, so the feet do not slide', () => {
  // A planted foot moves MODEL.walkStride m/s at rate 1 and scale 1.
  for (const v of [0.6, 1.0, WALK_SPEED]) {
    const r = walkRate(v);
    assert.ok(Math.abs(r * MODEL.walkStride * MODEL.scale - v) < 1e-9, `${v} m/s`);
  }
  assert.ok(walkRate(0.01) >= 0.45 && walkRate(9) <= 1.7, 'clamped at the ends');
});

test('model: worker.glb is small, quantized, and carries exactly the clips the floor plays', () => {
  const url = new URL('../web/public/models/worker.glb', import.meta.url);
  const buf = fs.readFileSync(url);
  assert.ok(buf.length < 2.5 * 1024 * 1024, `${(buf.length / 1048576).toFixed(2)} MB`);
  assert.equal(buf.readUInt32LE(0), 0x46546c67, 'a GLB');
  const len = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const names = json.animations.map((a: { name: string }) => a.name).sort();
  assert.deepEqual(names, [...CLIPS].sort());
  assert.ok((json.extensionsUsed ?? []).includes('KHR_mesh_quantization'));
  for (const ext of json.extensionsUsed ?? []) assert.ok(!/meshopt|draco/i.test(ext), `${ext} would need a WebAssembly decoder the page's CSP blocks`);
  assert.equal(json.skins.length, 1);
  assert.ok(fs.existsSync(new URL('../web/public/models/LICENSE.txt', import.meta.url)));
  assert.match(fs.readFileSync(new URL('../web/public/models/LICENSE.txt', import.meta.url), 'utf8'), /Quaternius[\s\S]*CC0/);
});

test('kit: pieces merge by finish into one geometry each, with colours, and mirrored pieces stay outward', () => {
  const bag = new GeoBag();
  const box = new BoxGeometry(1, 1, 1);
  bag.add('satin', box, xf(0, 0.5, 0), '#ff0000');
  bag.add('satin', box, xf(3, 0.5, 0, 0, 0, 0, -1, 1, 1), '#00ff00');
  bag.add('gloss', box, new Matrix4(), '#0000ff');
  const out = bag.build();
  assert.deepEqual([...out.keys()].sort(), ['gloss', 'satin']);
  const satin = out.get('satin')!;
  assert.equal(satin.attributes.position.count, box.attributes.position.count * 2);
  assert.equal(satin.index!.count, box.index!.count * 2);
  assert.ok(satin.attributes.color.getX(0) > 0.9 && satin.attributes.color.getY(0) < 0.1);
  const bb = new Box3().setFromBufferAttribute(satin.attributes.position as never);
  assert.ok(Math.abs(bb.min.x + 0.5) < 1e-6 && Math.abs(bb.max.x - 3.5) < 1e-6);
});

test('kit: the office chair seat top is at DESK.seatY and the chair stays inside its footprint', () => {
  const bag = new GeoBag();
  chair(bag);
  const all = bag.build();
  const fabric = all.get('fabric')!;
  const box = new Box3().setFromBufferAttribute(fabric.attributes.position as never);
  // The seat cushion is the lowest fabric piece; its top is the seat height.
  const seat = new Box3();
  const P = fabric.attributes.position;
  for (let i = 0; i < P.count; i++) if (P.getY(i) < DESK.seatY + 0.01) seat.expandByPoint({ x: P.getX(i), y: P.getY(i), z: P.getZ(i) } as never);
  assert.ok(Math.abs(seat.max.y - DESK.seatY) < 0.01, `seat top ${seat.max.y}`);
  const frame = new Box3().setFromBufferAttribute(all.get('satin')!.attributes.position as never);
  assert.ok(frame.min.y >= -0.001, 'casters on the floor');
  assert.ok(Math.max(frame.max.x, -frame.min.x, box.max.x, -box.min.x) < 0.4, 'within 0.4 m either side');
});

test('chairs: at every desk (the Chief on the dais and the 13th seat too) the seated hips land on the chair, and an empty chair rolls back', () => {
  const names = ['Chief of Staff', 'Researcher', 'Reviewer', 'Tester', 'Auditor', 'Fixer', 'Approvals', 'Governance', 'Robustness', 'Designer', 'Marketer', 'Builder'];
  const agents = names.map((n, i) => ({ id: i === 0 ? 'chief-of-staff' : n.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: n, icon: i === 0 ? 'crown' : 'bot' }));
  const L = computeLayout([...agents, { id: SERVICE_DESK_AGENT, name: 'Service Desk', icon: 'inbox' }]);
  assert.equal(L.desks.length, 13);
  // Sitting_Idle_Loop puts the pelvis 0.33 m behind the feet (model scale 1), measured from the clip.
  const hips = 0.33 * MODEL.scale;
  const pose = { x: 0, z: 0, yaw: 0 };
  for (const d of L.desks) {
    const fig = { x: d.stand.x, z: d.stand.z, yaw: d.stand.yaw };
    chairPose(d, 1, fig, pose);
    const hx = fig.x - Math.sin(fig.yaw) * hips;
    const hz = fig.z - Math.cos(fig.yaw) * hips;
    assert.ok(Math.hypot(pose.x - hx, pose.z - hz) < 0.04, `${d.agentId}: chair ${Math.hypot(pose.x - hx, pose.z - hz).toFixed(3)} m from the hips`);
    assert.ok(Math.abs(Math.atan2(Math.sin(pose.yaw - fig.yaw), Math.cos(pose.yaw - fig.yaw))) < 1e-9, `${d.agentId}: chair faces the way the figure faces`);
    assert.ok(Math.hypot(pose.x - d.seat.x, pose.z - d.seat.z) < 1e-9, 'the seat spot is under the hips');
    chairPose(d, 0, null, pose);
    const away = Math.hypot(pose.x - d.x, pose.z - d.z) - Math.hypot(d.seat.x - d.x, d.seat.z - d.z);
    assert.ok(Math.abs(away - CHAIR_OUT.back) < 1e-6, `${d.agentId}: an empty chair stands rolled back`);
    chairPose(d, 0.5, fig, pose);
    const mid = Math.hypot(pose.x - d.x, pose.z - d.z) - Math.hypot(d.seat.x - d.x, d.seat.z - d.z);
    assert.ok(mid > 0 && mid < CHAIR_OUT.back, 'it slides in as the figure sits');
  }
});

test('kit: a planter is deterministic and has layered leaves', () => {
  const a = new GeoBag();
  plant(a, 'bush', 0.3, 0.42, 7);
  const b = new GeoBag();
  plant(b, 'bush', 0.3, 0.42, 7);
  const la = a.build().get('leaf')!;
  const lb = b.build().get('leaf')!;
  assert.equal(la.attributes.position.count, lb.attributes.position.count);
  assert.deepEqual(Array.from(la.attributes.position.array.slice(0, 30)), Array.from(lb.attributes.position.array.slice(0, 30)));
  const box = new Box3().setFromBufferAttribute(la.attributes.position as never);
  assert.ok(box.max.y > 0.6, 'foliage rises above the pot');
});

test('walls: a window wall shows from inside the room and fades away as the camera passes outside it', () => {
  assert.equal(wallOpacity(20), 1);
  assert.equal(wallOpacity(-3), 0);
  assert.ok(wallOpacity(0.5) > 0 && wallOpacity(0.5) < 1);
  let prev = -1;
  for (let d = -2; d <= 4; d += 0.25) {
    const o = wallOpacity(d);
    assert.ok(o >= prev, 'never brightens as the camera moves out');
    prev = o;
  }
});
