// The mannequin rig: turns a figure's position, heading and pose into one matrix per body part.
// Pure three.js math with module scratch objects, so posing every figure each frame allocates
// nothing. Rig units are the spec's (about 1.34 tall), scaled by FIG_SCALE at the root.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { Pose } from './steering.ts';

export interface RigInput {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pose: Pose;
}

/** Rig dimensions (spec units): capsule radius and total length, and the joint heights. */
export const RIG = {
  height: 1.34,
  hipY: 0.43,
  torsoY: 0.72,
  neckY: 1.08,
  headR: 0.13,
  shoulderX: 0.205,
  shoulderY: 0.96,
  armHalf: 0.185,
  hipX: 0.085,
  legHalf: 0.215,
} as const;

export const PART = { torso: 0, head: 1, armL: 2, armR: 3, legL: 4, legR: 5 } as const;

/** One matrix per part, rewritten by poseRig (torso, head, left arm, right arm, left leg, right leg). */
export const PARTS: readonly Matrix4[] = Array.from({ length: 6 }, () => new Matrix4());

const _root = new Matrix4();
const _upper = new Matrix4();
const _local = new Matrix4();
const _tmp = new Matrix4();
const _pos = new Vector3();
const _scl = new Vector3();
const _quat = new Quaternion();
const _euler = new Euler();
const ONE = new Vector3(1, 1, 1);

function armMatrix(out: Matrix4, sx: number, pitch: number, roll: number): void {
  _euler.set(pitch, 0, roll, 'XYZ');
  _quat.setFromEuler(_euler);
  _local.compose(_pos.set(sx, RIG.shoulderY, 0), _quat, ONE);
  _local.multiply(_tmp.makeTranslation(0, -RIG.armHalf, 0));
  out.multiplyMatrices(_upper, _local);
}

function legMatrix(out: Matrix4, sx: number, pitch: number): void {
  _euler.set(pitch, 0, 0, 'XYZ');
  _quat.setFromEuler(_euler);
  _local.compose(_pos.set(sx, RIG.hipY, 0), _quat, ONE);
  _local.multiply(_tmp.makeTranslation(0, -RIG.legHalf, 0));
  out.multiplyMatrices(_root, _local);
}

/**
 * Pose the rig. Forward is local +z (the visor side), the figure's left is local +x. Arms and legs
 * pitch about x at the shoulder or hip (negative pitch swings forward), arms roll about z.
 */
export function poseRig(f: RigInput, scale: number): readonly Matrix4[] {
  const p = f.pose;
  const cy = Math.cos(f.yaw);
  const sy = Math.sin(f.yaw);
  _euler.set(0, f.yaw, p.sway, 'YXZ');
  _quat.setFromEuler(_euler);
  _root.compose(_pos.set(f.x + cy * p.shift, f.y + p.bob + p.hop, f.z - sy * p.shift), _quat, _scl.setScalar(scale));
  // The upper body leans forward about the hips.
  const h = RIG.hipY;
  _local.makeRotationX(p.lean);
  _local.setPosition(0, h - h * Math.cos(p.lean), -h * Math.sin(p.lean));
  _upper.multiplyMatrices(_root, _local);
  PARTS[PART.torso].multiplyMatrices(_upper, _local.makeTranslation(0, RIG.torsoY, 0));
  _euler.set(p.headPitch, p.headYaw, 0, 'YXZ');
  _quat.setFromEuler(_euler);
  _local.compose(_pos.set(0, RIG.neckY, 0), _quat, ONE);
  _local.multiply(_tmp.makeTranslation(0, RIG.headR, 0));
  PARTS[PART.head].multiplyMatrices(_upper, _local);
  armMatrix(PARTS[PART.armL], RIG.shoulderX, p.armLPitch, p.armLRoll);
  armMatrix(PARTS[PART.armR], -RIG.shoulderX, p.armRPitch, p.armRRoll);
  legMatrix(PARTS[PART.legL], RIG.hipX, p.legL);
  legMatrix(PARTS[PART.legR], -RIG.hipX, p.legR);
  return PARTS;
}
