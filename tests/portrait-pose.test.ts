// The agent portraits (web/src/portraits/pose.ts): what the figure does in each state, on hover, and under
// calm motion. Pure numbers; the studio turns them into bones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FACE_YAW, GREET_S, NOD_S, REST_YAW, envelope, isGesturing, nodCurve, portraitPose, stillPoseFor, tintHex, type PoseInput } from '../web/src/portraits/pose.ts';

const base: PoseInput = { state: 'idle', hot: false, t: 10, greetT0: -Infinity, nodT0: -Infinity, seed: 0.3, calm: false };

test('at rest the figure stands three-quarter and glances a little; hovered it faces you', () => {
  const rest = portraitPose(base);
  assert.equal(rest.yaw, REST_YAW);
  assert.ok(Math.abs(rest.headYaw) < 0.12, 'a tiny head turn only');
  assert.equal(rest.raise + rest.type + rest.wave, 0);
  assert.equal(portraitPose({ ...base, hot: true }).yaw, FACE_YAW);
});

test('working looks down to type, needs you raises a hand, calm keeps the pose and drops the motion', () => {
  const work = portraitPose({ ...base, state: 'working' });
  assert.equal(work.type, 1);
  assert.ok(work.headPitch > 0.25, 'looks down');
  const needs = portraitPose({ ...base, state: 'needs_you' });
  assert.equal(needs.raise, 1);
  const calmA = portraitPose({ ...base, state: 'working', calm: true, t: 1 });
  const calmB = portraitPose({ ...base, state: 'working', calm: true, t: 7.3 });
  assert.deepEqual(calmA, calmB, 'no idle under calm motion');
  assert.equal(portraitPose({ ...base, hot: true, calm: true }).yaw, REST_YAW, 'no turn under calm motion');
});

test('a hover greets once with a wave (a nod when the hand is already up), and a finished task nods', () => {
  const mid = portraitPose({ ...base, hot: true, greetT0: base.t - GREET_S / 2 });
  assert.ok(mid.wave > 0.9);
  const after = portraitPose({ ...base, hot: true, greetT0: base.t - GREET_S - 0.1 });
  assert.equal(after.wave, 0, 'one greeting, not a loop');
  const needs = portraitPose({ ...base, state: 'needs_you', hot: true, greetT0: base.t - 0.3 });
  assert.equal(needs.wave, 0);
  assert.equal(needs.raise, 1);
  const nod = portraitPose({ ...base, nodT0: base.t - NOD_S / 2 });
  assert.ok(nod.headPitch > portraitPose(base).headPitch + 0.15);
  assert.ok(isGesturing({ t: 5, greetT0: 4.5, nodT0: -Infinity }));
  assert.ok(!isGesturing({ t: 5, greetT0: 1, nodT0: 1 }));
});

test('envelopes start and end at rest; stills map from states; tint matches the CSS mix', () => {
  assert.equal(envelope(0), 0);
  assert.equal(envelope(1), 0);
  assert.equal(envelope(0.5), 1);
  assert.equal(nodCurve(0), 0);
  assert.equal(stillPoseFor('working'), 'work');
  assert.equal(stillPoseFor('needs_you'), 'needs');
  assert.equal(stillPoseFor('done'), 'rest');
  // color-mix(in srgb, #2F6BFF 8%, #fff): 0x2F*0.08 + 255*0.92 = 238.4 -> ee
  assert.equal(tintHex('#2F6BFF'), '#eef3ff');
  assert.equal(tintHex('not a colour'), tintHex('#191919'));
});
