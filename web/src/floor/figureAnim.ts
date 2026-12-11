// How a figure's simulated state becomes the worker model's animation: which clip
// plays as the base pose, how strongly the walk blends over it and how fast it runs so the feet do not slide,
// and the small procedural layer on top (typing hands, gestures, head turns) solved with a two-bone IK that
// works on any bone axes. The clip choice is pure and tested; the IK is three.js math with scratch objects
// (no allocation per frame).
import { Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import type { FigureState } from '../../../shared/figure.ts';
import { INTERACT_S, IDLE_SPEED, type SeatState } from './steering.ts';

/** The clips kept in web/public/models/worker.glb (scripts/build-models.mjs). */
export const CLIPS = [
  'Idle_Loop',
  'Idle_Talking_Loop',
  'Walk_Loop',
  'Walk_Formal_Loop',
  'Sitting_Enter',
  'Sitting_Idle_Loop',
  'Sitting_Talking_Loop',
  'Sitting_Exit',
  'Interact',
  'PickUp_Table',
] as const;
export type ClipName = (typeof CLIPS)[number];

/** Clips that play once and hold their last frame. */
export const ONE_SHOT: ReadonlySet<ClipName> = new Set<ClipName>(['Sitting_Enter', 'Sitting_Exit', 'Interact', 'PickUp_Table']);

/**
 * The model: Quaternius's mannequin is 1.83 m tall at scale 1; at 0.95 it stands 1.74 m, the height the pose
 * rig, labels and the relay projector use (RIG.height * FIG_SCALE).
 */
export const MODEL = {
  url: 'models/worker.glb',
  /** Bump when worker.glb is rebuilt, so the year-long browser cache never serves an old figure. */
  version: 1,
  scale: 0.95,
  /** Metres the Walk_Loop moves per second at scale 1 (a planted foot travels 0.98 m/s). */
  walkStride: 0.98,
  /** Crossfade between base clips (seconds). */
  fade: 0.32,
} as const;

/** What the simulation knows about a figure that the animation needs (FigureSim satisfies it). */
export interface AnimFigure {
  state: FigureState;
  seat: SeatState;
  seatT0: number;
  arrived: boolean;
  speed: number;
  maxSpeed: number;
  goal: string;
  walkAmt: number;
  talkUntil: number;
  interactT0: number;
  chatPartner: { index: number } | null;
  index: number;
  chatT0: number;
}

export interface ClipChoice {
  /** The base clip (what the figure does when it is not walking). */
  base: ClipName;
  /** Sim time the base clip started, for one-shot clips (so a late frame lands on the right moment). */
  t0: number;
  /** The walk clip and how much of it shows (0 standing, 1 walking). */
  walk: ClipName;
  walkWeight: number;
  /** Walk playback rate, so the planted foot moves with the ground. */
  walkRate: number;
}

/** Walk playback rate for a figure moving at `speed` m/s (clamped so a crawl or a burst never looks odd). */
export function walkRate(speed: number, scale: number = MODEL.scale): number {
  const r = speed / (MODEL.walkStride * scale);
  return r < 0.45 ? 0.45 : r > 1.7 ? 1.7 : r;
}

/**
 * The clip a figure plays now (sim time t). In order: getting into or out of the chair, seated (talking during a
 * hand-over), a reach (Interact) at the approvals counter or as idle variety, talking (a hand-over, or the
 * talking half of a lounge chat), else standing idle. The walk blends over whatever stands underneath.
 */
export function chooseClip(f: AnimFigure, t: number, calm = false): ClipChoice {
  let base: ClipName = 'Idle_Loop';
  let t0 = 0;
  const talking = f.talkUntil > t;
  if (f.seat === 'enter') {
    base = 'Sitting_Enter';
    t0 = f.seatT0;
  } else if (f.seat === 'exit') {
    base = 'Sitting_Exit';
    t0 = f.seatT0;
  } else if (f.seat === 'seated') {
    base = talking ? 'Sitting_Talking_Loop' : 'Sitting_Idle_Loop';
  } else if (t - f.interactT0 < INTERACT_S && f.arrived && (f.state === 'needs_you' || (!calm && f.state === 'idle'))) {
    base = 'Interact';
    t0 = f.interactT0;
  } else if (talking || (f.chatPartner && chatTalker(f, t))) {
    base = 'Idle_Talking_Loop';
  }
  const stroll = f.maxSpeed <= IDLE_SPEED + 1e-6;
  const sitting = f.seat !== 'stand';
  return {
    base,
    t0,
    walk: stroll ? 'Walk_Formal_Loop' : 'Walk_Loop',
    walkWeight: sitting ? 0 : Math.min(1, Math.max(0, f.walkAmt)),
    walkRate: walkRate(f.speed),
  };
}

/** In a lounge chat, the two take turns: the lower index talks first for about three seconds, then the other. */
export function chatTalker(f: Pick<AnimFigure, 'chatPartner' | 'index' | 'chatT0'>, t: number): boolean {
  if (!f.chatPartner) return false;
  const first = f.index < f.chatPartner.index;
  const turn = Math.floor((t - f.chatT0) / 3.1) % 2 === 0;
  return first === turn;
}

// ---------------------------------------------------------------- IK on the skinned model

const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _d = new Vector3();
const _e = new Vector3();
const _n = new Vector3();
const _pole = new Vector3();
const _qw = new Quaternion();
const _qd = new Quaternion();
const _qp = new Quaternion();
const _qi = new Quaternion();
const _m = new Matrix4();

/** World position of an object (its matrixWorld must be current). */
export function worldPos(o: Object3D, out: Vector3): Vector3 {
  return out.setFromMatrixPosition(o.matrixWorld);
}

/**
 * Turn `bone` (in world space) so the direction from it to `tip` points at `target`, blended by `w` (0 none,
 * 1 fully). Keeps the bone's own twist, works whatever the bone's local axes are, and updates the bone's world
 * matrix and its children's.
 */
export function aimBone(bone: Object3D, tip: Vector3, target: Vector3, w: number): void {
  if (w <= 0) return;
  worldPos(bone, _a);
  _b.subVectors(tip, _a);
  _c.subVectors(target, _a);
  if (_b.lengthSq() < 1e-10 || _c.lengthSq() < 1e-10) return;
  _qd.setFromUnitVectors(_b.normalize(), _c.normalize());
  if (w < 1) _qd.slerp(_qi.identity(), 1 - w);
  bone.getWorldQuaternion(_qw);
  _qw.premultiply(_qd);
  const parent = bone.parent;
  if (parent) {
    parent.getWorldQuaternion(_qp);
    _qw.premultiply(_qp.invert());
  }
  bone.quaternion.copy(_qw);
  bone.updateMatrixWorld(true);
}

/** Rotate `bone` by a world-space rotation `q` (for head turns), keeping it in its parent's frame. */
export function rotateBoneWorld(bone: Object3D, q: Quaternion): void {
  bone.getWorldQuaternion(_qw);
  _qw.premultiply(q);
  const parent = bone.parent;
  if (parent) {
    parent.getWorldQuaternion(_qp);
    _qw.premultiply(_qp.invert());
  }
  bone.quaternion.copy(_qw);
  bone.updateMatrixWorld(true);
}

/**
 * Two-bone IK: bend `upper` and `lower` so `end` reaches `target`, the elbow (or knee) bending toward `pole`
 * (a world direction), blended by `w`. Out of reach, the limb straightens toward the target.
 */
export function reach(upper: Object3D, lower: Object3D, end: Object3D, target: Vector3, pole: Vector3, w: number): void {
  if (w <= 0) return;
  worldPos(upper, _a);
  worldPos(lower, _b);
  worldPos(end, _c);
  const la = _a.distanceTo(_b);
  const lb = _b.distanceTo(_c);
  _n.subVectors(target, _a);
  let dist = _n.length();
  if (dist < 1e-6) return;
  _n.divideScalar(dist);
  dist = Math.min(Math.max(dist, Math.abs(la - lb) + 1e-3), la + lb - 1e-3);
  // Elbow: along the shoulder-to-target line by x, then out toward the pole by h.
  const x = (la * la - lb * lb + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, la * la - x * x));
  _pole.copy(pole).addScaledVector(_n, -pole.dot(_n));
  if (_pole.lengthSq() < 1e-8) _pole.set(0, -1, 0).addScaledVector(_n, _n.y);
  _pole.normalize();
  _d.copy(_a).addScaledVector(_n, x).addScaledVector(_pole, h);
  aimBone(upper, _b, _d, w);
  worldPos(end, _c);
  _e.copy(target);
  aimBone(lower, _c, _e, w);
}

/** A point given in a figure's local frame (x left, y up, z forward, metres) in world space. */
export function figurePoint(root: Object3D, x: number, y: number, z: number, out: Vector3): Vector3 {
  return out.set(x, y, z).applyMatrix4(root.matrixWorld);
}

/** A direction given in a figure's local frame in world space. */
export function figureDir(root: Object3D, x: number, y: number, z: number, out: Vector3): Vector3 {
  _m.extractRotation(root.matrixWorld);
  return out.set(x, y, z).applyMatrix4(_m).normalize();
}
