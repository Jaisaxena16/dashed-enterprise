// What an agent's portrait does at a moment: pure numbers, no three.js,
// so the main bundle and the tests can use it. The portrait studio (studio.ts) turns these into bone rotations
// and IK targets on the worker figure.
//
// At rest the figure stands at a three-quarter angle and breathes (the Idle_Loop clip) with a tiny head turn.
// Hovered or focused, it turns toward the viewer and greets once (a small wave, or a nod when its hand is
// already up). Working, it looks down as if typing. Needs you, its right hand is raised. Done, one brief nod.
// Calm motion (Settings > Motion, or the system's reduced motion) keeps the state's pose and drops every
// movement.
import type { FigureState } from '../../../shared/figure.ts';

/** The figure's turn in radians: a three-quarter view at rest, close to facing the viewer when hovered. */
export const REST_YAW = 0.6;
export const FACE_YAW = 0.1;
/** How quickly the turn follows (1/s, an exponential approach). */
export const TURN_RATE = 7;
/** The greeting after a hover or focus starts, and the nod (a finished task, or a greeting with a raised hand). */
export const GREET_S = 1.5;
export const NOD_S = 0.9;

export interface PoseInput {
  state: FigureState;
  /** Hovered, focused or a drop target. */
  hot: boolean;
  /** Seconds on the portrait's own clock. */
  t: number;
  /** When the current hover began (on the same clock), or -Infinity. */
  greetT0: number;
  /** When the last nod began, or -Infinity. */
  nodT0: number;
  /** 0..1, per agent, so the tiles never breathe or glance in step. */
  seed: number;
  /** Calm motion: hold the pose, no idle, no gestures. */
  calm: boolean;
}

export interface Pose {
  /** Target turn of the whole figure (the studio eases toward it). */
  yaw: number;
  /** Head turn and tilt in radians (positive pitch looks down). */
  headYaw: number;
  headPitch: number;
  /** 0..1: the right hand raised beside the head (needs you). */
  raise: number;
  /** 0..1 weight of the greeting wave, and the waving hand's side-to-side offset in metres. */
  wave: number;
  waveX: number;
  /** 0..1: hands forward and low, as at a keyboard (working). */
  type: number;
  /** Small alternating key taps in metres (left, right). */
  tapL: number;
  tapR: number;
}

/** 0 to 1 and back over a gesture: eased in over the first fifth, held, eased out over the last quarter. */
export function envelope(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  const a = Math.min(1, u / 0.2);
  const b = Math.min(1, (1 - u) / 0.25);
  const k = Math.min(a, b);
  return k * k * (3 - 2 * k);
}

/** One gentle dip of the head over a nod (0 at both ends). */
export function nodCurve(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  return Math.sin(Math.PI * u) * (1 - 0.35 * u);
}

/** How much of the agent's colour tints its tile (CSS: color-mix(in srgb, colour 8%, #fff)). */
export const TINT = 0.08;

/** The calm tile behind a portrait: the agent's colour at 8 percent on white, mixed in sRGB like the CSS. */
export function tintHex(color: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  const n = m ? parseInt(m[1], 16) : 0x191919;
  const mix = (c: number) => Math.round(c * TINT + 255 * (1 - TINT));
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => mix(c).toString(16).padStart(2, '0')).join('')}`;
}

/** The still pose a state shows in a small avatar (and in every portrait under calm motion). */
export type StillPose = 'rest' | 'work' | 'needs';
export function stillPoseFor(state: FigureState | undefined): StillPose {
  if (state === 'working') return 'work';
  if (state === 'needs_you') return 'needs';
  return 'rest';
}

/** Whether a portrait in this state with this input is moving (and so should be drawn often). */
export function isGesturing(i: Pick<PoseInput, 't' | 'greetT0' | 'nodT0'>): boolean {
  return i.t - i.greetT0 < GREET_S || i.t - i.nodT0 < NOD_S;
}

export function portraitPose(i: PoseInput): Pose {
  const still = stillPoseFor(i.state);
  const p: Pose = { yaw: i.hot && !i.calm ? FACE_YAW : REST_YAW, headYaw: 0, headPitch: 0, raise: 0, wave: 0, waveX: 0, type: 0, tapL: 0, tapR: 0 };
  if (still === 'work') {
    p.type = 1;
    p.headPitch = 0.36;
  } else if (still === 'needs') {
    p.raise = 1;
    p.headPitch = -0.05;
    p.headYaw = 0.12;
  } else if (i.state === 'error') {
    p.headPitch = 0.16;
  }
  if (i.calm) return p;

  const s = i.seed * 6.283;
  // Breathing comes from the clip; this is the tiny glance on top.
  p.headYaw += 0.075 * Math.sin(0.42 * i.t + s) + 0.03 * Math.sin(0.17 * i.t + 2 * s);
  p.headPitch += 0.025 * Math.sin(0.31 * i.t + 3 * s);
  if (still === 'work') {
    p.tapL = Math.max(0, Math.sin(i.t * 14 + s)) * 0.012;
    p.tapR = Math.max(0, Math.sin(i.t * 14 + s + 2.2)) * 0.012;
    p.headPitch += 0.015 * Math.sin(i.t * 2.1 + s);
  }
  if (still === 'needs') p.headYaw += 0.04 * Math.sin(1.3 * i.t + s);
  // Facing the viewer, the glance settles: the figure looks at you.
  if (i.hot) p.headYaw *= 0.35;

  const g = (i.t - i.greetT0) / GREET_S;
  if (g > 0 && g < 1) {
    if (still === 'needs') {
      p.headPitch += 0.2 * nodCurve(g / 0.6);
    } else {
      const w = envelope(g);
      // Working figures look up from the keys to greet.
      p.type *= 1 - w;
      p.headPitch = p.headPitch * (1 - w) + 0.06 * nodCurve(g / 0.5);
      p.wave = w;
      p.waveX = 0.055 * Math.sin(2 * Math.PI * 2.1 * (i.t - i.greetT0));
    }
  }
  const n = (i.t - i.nodT0) / NOD_S;
  if (n > 0 && n < 1) p.headPitch += 0.24 * nodCurve(n);
  return p;
}
