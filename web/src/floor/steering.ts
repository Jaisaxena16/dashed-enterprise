// The figures' brains: goals from real state (figureFor), target-based steering along planned
// paths, separation, and the pose each frame. Plain objects and numbers only: nothing here
// allocates per frame, and nothing touches React, three.js or the DOM.
import type { FigureState, FigureView } from '../../../shared/figure.ts';
import {
  buildNav,
  DESK,
  groundY,
  inLounge,
  loungePoint,
  queueSpot,
  WALL,
  yawTo,
  type Desk,
  type FloorLayout,
} from './layout.ts';
import { NAV_DAIS, type NavGrid } from './nav.ts';

/**
 * World units per spec unit for the pose rig (rig.ts): figures stand about 1.74 m tall. The worker model
 * (Figures.tsx) is scaled to the same height, so labels, pills and the relay projector agree with it.
 */
export const FIG_SCALE = 1.3;
/** Walking speed (m/s): the Walk_Loop stride at the model's scale, sped up a little for purpose. */
export const WALK_SPEED = 1.3;
/** A stroll in the lounge, slow enough to read as idle and fast enough that the walk clip does not crawl. */
export const IDLE_SPEED = 0.55;
/**
 * Sitting down and standing up take as long as the useful part of the Sitting_Enter and Sitting_Exit clips
 * (seconds). Both clips end with one extra key that jumps back to their first pose (so they loop), at 1.30 s and
 * 1.03 s; the floor cuts them at their last real key (Figures.tsx trims them to these lengths).
 */
export const SIT_ENTER_S = 0.967;
export const SIT_EXIT_S = 0.933;
/** One "Interact" (a hand reaching to a screen or the counter) lasts this long. */
export const INTERACT_S = 2.0;

/** Where a figure is with its chair: standing, sitting down, seated, standing up. */
export type SeatState = 'stand' | 'enter' | 'seated' | 'exit';
const ACCEL = 3.4;
const SLOW_RADIUS = 0.6;
const ARRIVE_EPS = 0.06;
/** Figures keep this far apart (centre to centre); sized for the 1.3 rig, arms included. */
const SEPARATION = 0.7;
export const TRAIL_POINTS = 24;
const TRAIL_STEP = 0.12;
const CELEBRATE_S = 1.05;
const SHAKE_S = 1.6;
/** Idle figures only pair up to chat while their wander goal is settled and they are close. */
const CHAT_RANGE = 2.4;
const CHAT_MAX_PAIRS = 3;

// ---------------------------------------------------------------- one-shot gestures

export type GestureKind = 'cheer' | 'concern' | 'nod' | 'shrug' | 'glance';

/** How long each gesture lasts, in seconds of simulation time. Adult and brief: cheer is under 1.2 s. */
export const GESTURE_S: Readonly<Record<GestureKind, number>> = { cheer: 1.05, concern: 1.4, nod: 0.9, shrug: 1.1, glance: 1.2 };
/** A running gesture is only replaced by one of equal or higher priority. */
export const GESTURE_PRIORITY: Readonly<Record<GestureKind, number>> = { cheer: 3, concern: 3, shrug: 2, nod: 1, glance: 1 };
/** The most the head turns toward a glance target (radians). */
const GLANCE_LIMIT = 1.1;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 0 at the start, 1 through the middle, 0 at the end: how strongly a gesture shows at progress u (0..1). */
export function gestureWeight(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  return Math.min(sstep(0, 0.18, u), 1 - sstep(0.7, 1, u));
}

/**
 * Blend a gesture into the target pose `p` at progress u (0..1). `lookYaw` is the head turn needed to
 * face the glance target (relative to the body). Writes only the fields the gesture drives.
 */
export function applyGesture(kind: GestureKind, u: number, p: Pose, lookYaw = 0): void {
  const w = gestureWeight(u);
  if (w <= 0 && kind !== 'nod') return;
  const m = (a: number, b: number) => a + (b - a) * w;
  switch (kind) {
    case 'cheer':
      // Both arms up and a small hop in the first half.
      p.armLPitch = m(p.armLPitch, -2.85);
      p.armRPitch = m(p.armRPitch, -2.85);
      p.armLRoll = m(p.armLRoll, 0.32);
      p.armRRoll = m(p.armRRoll, -0.32);
      p.headPitch = m(p.headPitch, -0.16);
      if (u < 0.5) p.hop = Math.max(p.hop, Math.sin((u / 0.5) * Math.PI) * 0.09);
      break;
    case 'concern':
      // One hand up to the head, a small slump and a slow shake of the head.
      p.armRPitch = m(p.armRPitch, -2.45);
      p.armRRoll = m(p.armRRoll, 0.3);
      p.headPitch = m(p.headPitch, 0.3);
      p.lean = m(p.lean, 0.12);
      p.headYaw += Math.sin(u * Math.PI * 2) * 0.12 * w;
      break;
    case 'nod':
      // Two quick dips of the head.
      p.headPitch += (0.32 * (1 - Math.cos(u * Math.PI * 4))) / 2;
      break;
    case 'shrug':
      // Forearms out, palms up, a small tilt.
      p.armLPitch = m(p.armLPitch, -0.55);
      p.armRPitch = m(p.armRPitch, -0.55);
      p.armLRoll = m(p.armLRoll, 0.7);
      p.armRRoll = m(p.armRRoll, -0.7);
      p.headPitch = m(p.headPitch, -0.06);
      p.sway += 0.05 * w;
      break;
    case 'glance':
      p.headYaw = m(p.headYaw, Math.max(-GLANCE_LIMIT, Math.min(GLANCE_LIMIT, lookYaw)));
      p.headPitch = m(p.headPitch, -0.1);
      break;
    default:
      break;
  }
}

export interface Pose {
  legL: number;
  legR: number;
  armLPitch: number;
  armRPitch: number;
  armLRoll: number;
  armRRoll: number;
  headYaw: number;
  headPitch: number;
  lean: number;
  bob: number;
  hop: number;
  sway: number;
  shift: number;
}

const zeroPose = (): Pose => ({
  legL: 0,
  legR: 0,
  armLPitch: 0.04,
  armRPitch: 0.04,
  armLRoll: 0.05,
  armRRoll: -0.05,
  headYaw: 0,
  headPitch: 0,
  lean: 0,
  bob: 0,
  hop: 0,
  sway: 0,
  shift: 0,
});

// ---------------------------------------------------------------- frame pacing

/** Busy floors draw every display tick up to this refresh rate (the owner's monitor runs at 99 Hz). */
export const FULL_RATE_MAX_HZ = 125;
/** Above FULL_RATE_MAX_HZ a busy floor draws every n-th tick, aiming at or under this rate (72 to 90 fps). */
export const BUSY_TARGET_FPS = 90;
/** A still floor draws every n-th tick, n chosen so the rate lands nearest this. */
export const IDLE_TARGET_FPS = 30;
/** Refresh estimate before any tick has been measured. */
const DEFAULT_REFRESH_MS = 1000 / 60;
/** Ticks used for the refresh estimate (the median, so jitter and a dropped vsync do not move it). */
const REFRESH_WINDOW = 31;
/** Intervals outside this range are pauses or bursts, never a refresh period (16 to 333 Hz). */
const MIN_PERIOD_MS = 3;
const MAX_PERIOD_MS = 62;

/** Display ticks between draws while something moves, for a display refreshing at `hz`. */
export function busyStride(hz: number): number {
  if (!(hz > 0) || hz <= FULL_RATE_MAX_HZ) return 1;
  return Math.max(1, Math.ceil(hz / BUSY_TARGET_FPS));
}

/** Display ticks between draws while nothing moves (about 30 fps, always a whole number of ticks). */
export function idleStride(hz: number): number {
  if (!(hz > 0)) return 2;
  return Math.max(1, Math.round(hz / IDLE_TARGET_FPS));
}

/**
 * Decides which display ticks the floor draws. Pure: feed it each requestAnimationFrame timestamp and
 * whether anything moves. It measures the display's refresh period (median of recent tick intervals)
 * and counts ticks rather than milliseconds, so the gap between two drawn frames is always a whole,
 * even number of vsyncs: every tick while busy up to 125 Hz (an integer stride above that), and an
 * integer stride of about 30 fps while still. A 99 Hz display gets 99 fps busy and 33 fps still, never
 * the 60/30 mix that judders. A stall or a dropped vsync costs at most one frame and never causes a
 * burst or a double draw; reset() forgets the schedule (the next tick draws) but keeps the estimate.
 */
export class FramePacer {
  private readonly samples = new Float64Array(REFRESH_WINDOW);
  private readonly scratch = new Float64Array(REFRESH_WINDOW);
  private sampleCount = 0;
  private sampleHead = 0;
  private periodMs = DEFAULT_REFRESH_MS;
  private lastTs = -1;
  private ticksSinceDraw = Number.POSITIVE_INFINITY;

  /** Forget the schedule (the floor was paused): the next tick draws. The refresh estimate is kept. */
  reset(): void {
    this.lastTs = -1;
    this.ticksSinceDraw = Number.POSITIVE_INFINITY;
  }

  /** The measured display refresh rate in Hz (60 until a few ticks have been seen). */
  refreshHz(): number {
    return 1000 / this.periodMs;
  }

  /** True when this display tick should be drawn. */
  due(nowMs: number, busy: boolean): boolean {
    if (this.lastTs >= 0) {
      const dt = nowMs - this.lastTs;
      if (dt >= MIN_PERIOD_MS && dt <= MAX_PERIOD_MS) this.learn(dt);
      // Whole ticks since the last callback: a dropped vsync counts as two, jitter rounds away.
      const ticks = dt > 0 ? Math.round(dt / this.periodMs) : 0;
      this.ticksSinceDraw += ticks;
    }
    this.lastTs = nowMs;
    const hz = this.refreshHz();
    const stride = busy ? busyStride(hz) : idleStride(hz);
    if (this.ticksSinceDraw < stride) return false;
    this.ticksSinceDraw = 0;
    return true;
  }

  private learn(dt: number): void {
    this.samples[this.sampleHead] = dt;
    this.sampleHead = (this.sampleHead + 1) % REFRESH_WINDOW;
    if (this.sampleCount < REFRESH_WINDOW) this.sampleCount++;
    if (this.sampleCount < 3) return;
    // Median by insertion sort into a fixed scratch array: no allocation per tick.
    const n = this.sampleCount;
    const a = this.scratch;
    for (let i = 0; i < n; i++) {
      const v = this.samples[i];
      let j = i - 1;
      while (j >= 0 && a[j] > v) {
        a[j + 1] = a[j];
        j--;
      }
      a[j + 1] = v;
    }
    this.periodMs = n % 2 === 1 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
  }
}

/**
 * After a reconnect the server replays what happened while the client was away. A handover received
 * this soon after the connection came back is such a replay, not live work (its `at` is the receive time).
 */
export const RECONNECT_QUIET_MS = 2500;

export function isQuietHandover(receivedAt: number, connectedAt: number, windowMs: number = RECONNECT_QUIET_MS): boolean {
  return connectedAt > 0 && receivedAt <= connectedAt + windowMs;
}

type Goal = 'none' | 'wander' | 'return' | 'desk' | 'beside' | 'queue';

export class FigureSim {
  index = 0;
  chief = false;
  color = '#7D91A1';
  state: FigureState = 'idle';
  view: FigureView;
  // kinematics (y is the smoothed ground height under the figure)
  x = 0;
  z = 0;
  y = 0;
  yaw = 0;
  vx = 0;
  vz = 0;
  speed = 0;
  // goal and path
  goal: Goal = 'none';
  gx = 0;
  gz = 0;
  faceYaw = Number.NaN;
  maxSpeed = WALK_SPEED;
  path: number[] = [];
  pathI = 0;
  arrived = true;
  queueSlot = -1;
  pauseUntil = 0;
  // one-off gestures
  celebrateT0 = -1;
  celebrated = false;
  shakeT0 = -1;
  shaken = false;
  /** The running one-shot gesture (cheer, concern, nod, shrug, glance) and its start on sim.t. */
  gesture: GestureKind | null = null;
  gestureT0 = -1;
  // idle chat: a partner to face, until when, and when to nod once
  chatPartner: FigureSim | null = null;
  chatT0 = 0;
  chatUntil = 0;
  chatNodAt = -1;
  /** How far the step bubble is lifted above the head (eased), so a job hologram is never hidden under it. */
  bubbleLift = 0;
  /** Last floor effect aimed at this figure (sim.t), so repeated events cannot flicker the monitor. */
  lastFxAt = -10;
  /** The chair: standing, sitting down (since seatT0), seated, or standing up (since seatT0). */
  seat: SeatState = 'stand';
  seatT0 = -10;
  /** Talking (a hand-over in or out) until this sim time. */
  talkUntil = -1;
  /** A one-off reach (Interact) started at this sim time: on reaching the approvals counter, or as idle variety. */
  interactT0 = -10;
  /** Next idle variation (sim time). */
  idleVarAt = 8;
  /** How far into the chair (0 standing, 1 seated), eased through sitting down and standing up. */
  sit = 0;
  // animation
  walkPhase = 0;
  walkAmt = 0;
  readonly seed: number;
  readonly pose: Pose = zeroPose();
  private readonly target: Pose = zeroPose();
  hover = 0;
  // trail: ring buffer of recent ground positions, newest at trailHead
  readonly trailX = new Float32Array(TRAIL_POINTS);
  readonly trailZ = new Float32Array(TRAIL_POINTS);
  trailCount = 0;
  trailHead = 0;
  trailAlpha = 0;

  constructor(readonly id: string, view: FigureView) {
    this.view = view;
    this.state = view.state;
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    this.seed = ((h >>> 0) % 10_000) / 10_000;
  }

  /** Target pose for this frame (reused object). */
  get poseTarget(): Pose {
    return this.target;
  }

}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export interface SimAgent {
  id: string;
  color: string;
}

export class FloorSim {
  layout: FloorLayout;
  readonly nav: NavGrid;
  figures: FigureSim[] = [];
  readonly byId = new Map<string, FigureSim>();
  /** Simulation clock in seconds (only advances while frames run). */
  t = 0;
  reducedMotion = false;
  /**
   * Set every frame by the effect components, so the frame governor knows whether anything on the
   * floor is animating beyond the figures themselves.
   */
  readonly activity = { fx: false, packets: false, wall: false };
  private spawned = false;
  private readonly rand: () => number;
  // Idle chat uses its own generator so it never changes the sequence the wander logic sees.
  private chatSeed = 0x9e3779b9;
  private nextChatAt = 4;
  private readonly avoid: { x: number; z: number }[] = [];

  constructor(layout: FloorLayout, rand: () => number = Math.random) {
    this.layout = layout;
    this.nav = buildNav(layout);
    this.rand = rand;
  }

  /** New desks (agents added or removed): rebuild the walkable grid and send figures to their new spots. */
  setLayout(layout: FloorLayout): void {
    this.layout = layout;
    buildNav(layout, this.nav);
    for (const f of this.figures) {
      f.chief = layout.chiefId === f.id;
      if (f.goal === 'desk' || f.goal === 'beside') this.retarget(f);
    }
  }

  deskOf(f: FigureSim): Desk | undefined {
    return this.layout.deskByAgent.get(f.id);
  }

  /**
   * True while something on the floor moves in a way that needs the full frame rate: a figure walking,
   * gesturing or working at its desk (its job hologram animates), or a floor effect still playing.
   */
  isBusy(): boolean {
    const a = this.activity;
    if (a.fx || a.packets || a.wall) return true;
    for (const f of this.figures) {
      if (!f.arrived || f.speed > 0.02 || f.state === 'working' || f.celebrateT0 >= 0) return true;
      if (f.seat === 'enter' || f.seat === 'exit' || f.talkUntil > this.t || this.t - f.interactT0 < INTERACT_S) return true;
      if (f.gesture && this.t - f.gestureT0 < GESTURE_S[f.gesture]) return true;
    }
    return false;
  }

  /**
   * Bring figures in line with the agent list and their FigureViews. Cheap to call every second.
   * `baseline` marks a reconnect snapshot: a figure whose state changed while the client was away is
   * placed straight at its spot with its cheer or concern already played, so nothing celebrates late.
   */
  sync(agents: readonly SimAgent[], views: ReadonlyMap<string, FigureView>, baseline = false): void {
    const keep = new Set<string>();
    const next: FigureSim[] = [];
    const fresh = new Set<FigureSim>();
    const changed = new Set<FigureSim>();
    for (const a of agents) {
      keep.add(a.id);
      const view: FigureView = views.get(a.id) ?? { agentId: a.id, state: 'idle', sessions: [] };
      let f = this.byId.get(a.id);
      if (!f) {
        f = new FigureSim(a.id, view);
        this.byId.set(a.id, f);
        fresh.add(f);
      }
      f.index = next.length;
      f.color = a.color;
      f.chief = this.layout.chiefId === a.id;
      if (fresh.has(f)) {
        f.view = view;
        f.state = view.state;
      } else {
        f.view = view;
        if (view.state !== f.state) {
          f.state = view.state;
          f.celebrated = false;
          f.celebrateT0 = -1;
          f.shaken = false;
          f.shakeT0 = -1;
          this.endChat(f);
          changed.add(f);
        }
      }
      next.push(f);
    }
    for (const id of [...this.byId.keys()]) {
      if (keep.has(id)) continue;
      const gone = this.byId.get(id);
      if (gone) this.endChat(gone);
      this.byId.delete(id);
    }
    this.figures = next;

    // Waiting figures queue in the order their requests arrived.
    const waiting = next.filter((f) => f.state === 'needs_you');
    waiting.sort((a, b) => (a.view.since ?? '').localeCompare(b.view.since ?? '') || a.id.localeCompare(b.id));
    for (const f of next) if (f.state !== 'needs_you') f.queueSlot = -1;
    waiting.forEach((f, i) => {
      if (f.queueSlot !== i) {
        f.queueSlot = i;
        if (!fresh.has(f)) changed.add(f);
      }
    });

    for (const f of fresh) this.spawn(f);
    for (const f of changed) {
      if (baseline) this.settle(f);
      else this.retarget(f);
    }
    this.spawned = true;
  }

  /** A figure that changed state during a reconnect: snap it into place and drop any gesture in flight. */
  private settle(f: FigureSim): void {
    f.gesture = null;
    f.gestureT0 = -1;
    this.endChat(f);
    this.spawn(f);
  }

  /** Put a new figure straight at its spot (no walk-in on page load), with no gesture replayed. */
  private spawn(f: FigureSim): void {
    f.celebrated = f.state === 'done';
    f.shaken = f.state === 'error';
    f.arrived = true;
    f.vx = f.vz = f.speed = 0;
    const spot = this.spotFor(f);
    if (spot) {
      f.x = spot.x;
      f.z = spot.z;
      f.faceYaw = spot.yaw;
      f.yaw = Number.isFinite(spot.yaw) ? spot.yaw : this.rand() * Math.PI * 2;
      f.goal = spot.goal;
      f.gx = spot.x;
      f.gz = spot.z;
    } else {
      const p = loungePoint(this.nav, this.rand, this.loungeTargets(f));
      f.x = p.x;
      f.z = p.z;
      f.yaw = this.rand() * Math.PI * 2;
      f.faceYaw = Number.NaN;
      f.goal = 'wander';
      f.gx = p.x;
      f.gz = p.z;
      f.pauseUntil = this.t + 0.5 + this.rand() * 4;
    }
    f.path = [];
    f.pathI = 0;
    f.y = groundY(f.x, f.z);
    f.trailCount = 0;
    // Placed straight at a desk: already in the chair, no sitting-down replayed.
    f.seat = this.wantsSeat(f) ? 'seated' : 'stand';
    f.seatT0 = this.t - 10;
    f.sit = f.seat === 'seated' ? 1 : 0;
    if (!this.spawned) f.pauseUntil = this.t + this.rand() * 3;
  }

  /** True when the figure is at its own furnished desk in a state that works seated. */
  wantsSeat(f: FigureSim): boolean {
    if (f.goal !== 'desk' || !f.arrived) return false;
    if (f.state !== 'working' && f.state !== 'error') return false;
    return !!this.deskOf(f)?.furnished;
  }

  /** Start standing up (from the chair or while still sitting down). */
  private rise(f: FigureSim): void {
    if (f.seat !== 'seated' && f.seat !== 'enter') return;
    f.seat = 'exit';
    f.seatT0 = this.t;
  }

  /** The figure talks (a hand-over leaving or arriving) for this many seconds. */
  talk(who: FigureSim | string, seconds = 2.4): void {
    if (this.reducedMotion) return;
    const f = typeof who === 'string' ? this.byId.get(who) : who;
    if (f) f.talkUntil = Math.max(f.talkUntil, this.t + seconds);
  }

  private spotFor(f: FigureSim): { x: number; z: number; yaw: number; goal: Goal } | undefined {
    const desk = this.deskOf(f);
    switch (f.state) {
      case 'working':
      case 'error':
        return desk ? { ...desk.stand, goal: 'desk' } : undefined;
      case 'queued':
        return desk ? { ...desk.beside, goal: 'beside' } : undefined;
      case 'needs_you':
        return { ...queueSpot(Math.max(0, f.queueSlot)), goal: 'queue' };
      case 'done':
        if (!f.celebrated && desk) return { ...desk.stand, goal: 'desk' };
        return undefined;
      default:
        return undefined;
    }
  }

  private loungeTargets(except: FigureSim): { x: number; z: number }[] {
    this.avoid.length = 0;
    for (const g of this.figures) {
      if (g === except) continue;
      if (g.goal === 'wander' || g.goal === 'return') this.avoid.push({ x: g.gx, z: g.gz });
    }
    return this.avoid;
  }

  /** Choose the goal that matches the figure's state and plan a path to it. */
  retarget(f: FigureSim): void {
    const spot = this.spotFor(f);
    if (spot) {
      this.setGoal(f, spot.goal, spot.x, spot.z, spot.yaw, WALK_SPEED);
      return;
    }
    if (f.goal === 'wander' || f.goal === 'return') return;
    this.sendToLounge(f);
  }

  private sendToLounge(f: FigureSim): void {
    const p = loungePoint(this.nav, this.rand, this.loungeTargets(f));
    const already = inLounge(f.x, f.z, 1.15);
    this.setGoal(f, already ? 'wander' : 'return', p.x, p.z, Number.NaN, already ? IDLE_SPEED : WALK_SPEED);
  }

  private setGoal(f: FigureSim, goal: Goal, x: number, z: number, faceYaw: number, maxSpeed: number): void {
    f.goal = goal;
    f.gx = x;
    f.gz = z;
    f.faceYaw = faceYaw;
    f.maxSpeed = maxSpeed;
    const dist = Math.hypot(x - f.x, z - f.z);
    // Leaving the desk: stand up first (steering waits until the Sitting_Exit clip has played).
    if (dist >= ARRIVE_EPS) this.rise(f);
    if (dist < ARRIVE_EPS) {
      // Already there (for example a run finishing at the desk): arrive again so gestures play.
      f.path = [];
      f.pathI = 0;
      this.arrive(f);
      return;
    }
    f.path = this.nav.findPath(f.x, f.z, x, z, f.chief ? NAV_DAIS : 0);
    f.pathI = 0;
    f.arrived = false;
  }

  private arrive(f: FigureSim): void {
    f.arrived = true;
    f.vx = f.vz = 0;
    f.speed = 0;
    if (f.goal === 'return') f.goal = 'wander';
    if (f.goal === 'wander') {
      f.pauseUntil = this.t + 3 + this.rand() * 5;
      return;
    }
    if (f.goal === 'desk' && f.state === 'done' && !f.celebrated && f.celebrateT0 < 0) {
      f.celebrateT0 = this.t;
      this.playGesture(f, 'cheer');
      // Finished in the chair: the cheer plays while standing up, then the figure walks back.
      this.rise(f);
    }
    if (f.goal === 'queue' && f.state === 'needs_you') f.interactT0 = this.t;
    if (f.seat === 'stand' && this.wantsSeat(f)) {
      f.seat = 'enter';
      f.seatT0 = this.t;
    }
    if (f.goal === 'desk' && f.state === 'error' && !f.shaken) {
      f.shaken = true;
      f.shakeT0 = this.t;
      this.playGesture(f, 'concern');
    }
  }

  /**
   * Start a one-shot gesture on a figure (by id or object). Returns false when nothing started: calm
   * motion, an unknown figure, the same gesture only just started, or a more important one is running.
   */
  playGesture(who: FigureSim | string, kind: GestureKind): boolean {
    if (this.reducedMotion) return false;
    const f = typeof who === 'string' ? this.byId.get(who) : who;
    if (!f) return false;
    const cur = f.gesture;
    if (cur) {
      const elapsed = this.t - f.gestureT0;
      if (cur === kind && elapsed < GESTURE_S[kind] * 0.6) return false;
      if (elapsed < GESTURE_S[cur] && GESTURE_PRIORITY[cur] > GESTURE_PRIORITY[kind]) return false;
    }
    f.gesture = kind;
    f.gestureT0 = this.t;
    return true;
  }

  // ---------------------------------------------------------------- idle chat

  private chatRandom(): number {
    // mulberry32
    this.chatSeed = (this.chatSeed + 0x6d2b79f5) | 0;
    let z = Math.imul(this.chatSeed ^ (this.chatSeed >>> 15), 1 | this.chatSeed);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  }

  private chatReady(f: FigureSim): boolean {
    return (
      f.arrived &&
      f.goal === 'wander' &&
      f.speed < 0.05 &&
      (f.state === 'idle' || (f.state === 'done' && f.celebrated)) &&
      inLounge(f.x, f.z, 1.3)
    );
  }

  /** Stop a figure's chat (and its partner's). Safe to call when no chat is running. */
  endChat(f: FigureSim): void {
    const other = f.chatPartner;
    f.chatPartner = null;
    f.chatNodAt = -1;
    if (f.goal === 'wander') f.faceYaw = Number.NaN;
    if (other && other.chatPartner === f) this.endChat(other);
  }

  /** Number of chats running right now. */
  chatCount(): number {
    let n = 0;
    for (const f of this.figures) if (f.chatPartner && f.index < f.chatPartner.index) n++;
    return n;
  }

  private chatPass(t: number): void {
    let pairs = 0;
    for (const f of this.figures) {
      const o = f.chatPartner;
      if (!o) continue;
      if (o.chatPartner !== f || t >= f.chatUntil || !this.chatReady(f) || !this.chatReady(o)) this.endChat(f);
      else if (f.index < o.index) pairs++;
    }
    if (this.reducedMotion || t < this.nextChatAt) return;
    this.nextChatAt = t + 1.5 + this.chatRandom() * 2.5;
    if (pairs >= CHAT_MAX_PAIRS) return;
    let a: FigureSim | null = null;
    let b: FigureSim | null = null;
    let best = CHAT_RANGE;
    const figs = this.figures;
    for (let i = 0; i < figs.length; i++) {
      const p = figs[i];
      if (p.chatPartner || !this.chatReady(p)) continue;
      for (let j = i + 1; j < figs.length; j++) {
        const q = figs[j];
        if (q.chatPartner || !this.chatReady(q)) continue;
        const d = Math.hypot(p.x - q.x, p.z - q.z);
        if (d < best) {
          best = d;
          a = p;
          b = q;
        }
      }
    }
    if (!a || !b || this.chatRandom() > 0.7) return;
    const until = t + 3.5 + this.chatRandom() * 3.5;
    a.chatPartner = b;
    b.chatPartner = a;
    a.chatT0 = b.chatT0 = t;
    a.chatUntil = b.chatUntil = until;
    a.faceYaw = yawTo(a.x, a.z, b.x, b.z);
    b.faceYaw = yawTo(b.x, b.z, a.x, a.z);
    a.chatNodAt = t + 1 + this.chatRandom();
    b.chatNodAt = t + 2.1 + this.chatRandom();
    a.pauseUntil = Math.max(a.pauseUntil, until + 0.4);
    b.pauseUntil = Math.max(b.pauseUntil, until + 0.4);
  }

  /** Advance the simulation by dt seconds. */
  update(dtIn: number): void {
    const dt = Math.min(0.1, Math.max(0, dtIn));
    if (dt === 0) return;
    this.t += dt;
    const t = this.t;
    const figs = this.figures;

    // Behaviours that start new walks.
    for (const f of figs) {
      if (f.chatNodAt >= 0 && t >= f.chatNodAt) {
        f.chatNodAt = -1;
        this.playGesture(f, 'nod');
      }
      if (f.state === 'done' && f.celebrateT0 >= 0 && t - f.celebrateT0 > CELEBRATE_S) {
        f.celebrateT0 = -1;
        f.celebrated = true;
        this.sendToLounge(f);
      } else if (f.goal === 'wander' && f.arrived && t > f.pauseUntil && (f.state === 'idle' || f.state === 'done')) {
        const p = loungePoint(this.nav, this.rand, this.loungeTargets(f));
        this.setGoal(f, 'wander', p.x, p.z, Number.NaN, IDLE_SPEED);
      }
    }

    this.chatPass(t);

    // The chair: sitting down and standing up run their clip's length; idle figures sometimes reach for something.
    for (const f of figs) {
      if (f.seat === 'enter' && t - f.seatT0 >= SIT_ENTER_S) f.seat = 'seated';
      else if (f.seat === 'exit' && t - f.seatT0 >= SIT_EXIT_S) f.seat = 'stand';
      else if (f.seat === 'stand' && f.arrived && this.wantsSeat(f)) {
        f.seat = 'enter';
        f.seatT0 = t;
      }
      // The hips go down in the second half of sitting down and come up in the middle of standing up.
      f.sit =
        f.seat === 'seated'
          ? 1
          : f.seat === 'enter'
            ? smoothstep(0.35, 0.85, (t - f.seatT0) / SIT_ENTER_S)
            : f.seat === 'exit'
              ? 1 - smoothstep(0.25, 0.75, (t - f.seatT0) / SIT_EXIT_S)
              : 0;
      if (f.state === 'idle' && f.arrived && f.goal === 'wander' && !f.chatPartner && t >= f.idleVarAt) {
        f.idleVarAt = t + 11 + this.chatRandom() * 9;
        if (!this.reducedMotion && t - f.interactT0 > 6) f.interactT0 = t;
      }
    }

    // Steering toward the current waypoint, with ease-in on arrival.
    for (const f of figs) {
      let dvx = 0;
      let dvz = 0;
      if (f.seat === 'enter' || f.seat === 'exit') {
        // In or out of the chair: no walking until the clip has played.
        f.vx = f.vz = 0;
        continue;
      }
      if (!f.arrived && f.path.length >= 2) {
        let tx = f.path[f.pathI];
        let tz = f.path[f.pathI + 1];
        let last = f.pathI >= f.path.length - 2;
        let d = Math.hypot(tx - f.x, tz - f.z);
        while (!last && d < 0.32) {
          f.pathI += 2;
          tx = f.path[f.pathI];
          tz = f.path[f.pathI + 1];
          last = f.pathI >= f.path.length - 2;
          d = Math.hypot(tx - f.x, tz - f.z);
        }
        if (last && d < ARRIVE_EPS) {
          f.x = tx;
          f.z = tz;
          this.arrive(f);
        } else if (d > 1e-6) {
          const want = last ? f.maxSpeed * Math.min(1, d / SLOW_RADIUS) : f.maxSpeed;
          dvx = ((tx - f.x) / d) * want;
          dvz = ((tz - f.z) / d) * want;
        }
      } else if (!f.arrived) {
        this.arrive(f);
      }
      let ax = dvx - f.vx;
      let az = dvz - f.vz;
      const am = Math.hypot(ax, az);
      const maxDv = ACCEL * dt;
      if (am > maxDv) {
        ax *= maxDv / am;
        az *= maxDv / am;
      }
      f.vx += ax;
      f.vz += az;
      if (f.arrived) {
        f.vx = 0;
        f.vz = 0;
      }
    }

    // Integrate, with separation between figures that stand too close.
    for (let i = 0; i < figs.length; i++) {
      const a = figs[i];
      let px = a.vx * dt;
      let pz = a.vz * dt;
      const anchoredA = a.arrived && a.goal !== 'wander';
      // A figure in (or getting into or out of) its chair is never nudged: it must stay on the seat.
      const fixed = a.seat !== 'stand' || (anchoredA && a.goal === 'desk');
      for (let j = 0; !fixed && j < figs.length; j++) {
        if (i === j) continue;
        const b = figs[j];
        // A figure in its chair takes up the chair, behind its feet: keep away from its hips.
        const back = b.sit > 0.01 ? (DESK.seat - DESK.stand) * b.sit : 0;
        let dx = a.x - (b.x - Math.sin(b.yaw) * back);
        let dz = a.z - (b.z - Math.cos(b.yaw) * back);
        const d2 = dx * dx + dz * dz;
        if (d2 >= SEPARATION * SEPARATION) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-4) {
          dx = Math.cos(a.seed * 6.283);
          dz = Math.sin(a.seed * 6.283);
          d = 1;
        }
        const push = (SEPARATION - Math.min(d, SEPARATION)) * 2.2 * dt * (anchoredA ? 0.25 : 1);
        px += (dx / d) * push;
        pz += (dz / d) * push;
      }
      const allow = a.chief ? NAV_DAIS : 0;
      const nx = a.x + px;
      const nz = a.z + pz;
      if (this.nav.isFree(nx, nz, allow) || !this.nav.isFree(a.x, a.z, allow) || !a.arrived) {
        a.x = nx;
        a.z = nz;
      } else if (this.nav.isFree(nx, a.z, allow)) {
        a.x = nx;
      } else if (this.nav.isFree(a.x, nz, allow)) {
        a.z = nz;
      }
      // A figure that has arrived drifts back to its spot after a passer-by nudged it.
      if (anchoredA && !fixed) {
        const back = 1 - Math.exp(-3 * dt);
        a.x += (a.gx - a.x) * back;
        a.z += (a.gz - a.z) * back;
      }
      a.speed = Math.hypot(a.vx, a.vz);
      const gy = groundY(a.x, a.z);
      a.y += (gy - a.y) * (1 - Math.exp(-14 * dt));
    }

    // Heading, pose and trail.
    for (const f of figs) {
      let targetYaw = f.yaw;
      if (f.speed > 0.1) targetYaw = Math.atan2(f.vx, f.vz);
      else if (f.arrived && Number.isFinite(f.faceYaw)) targetYaw = f.faceYaw;
      f.yaw = wrapAngle(f.yaw + wrapAngle(targetYaw - f.yaw) * (1 - Math.exp(-9 * dt)));
      this.posePass(f, dt, t);
      this.trailPass(f, dt);
    }
  }

  private posePass(f: FigureSim, dt: number, t: number): void {
    const p = f.poseTarget;
    const s = f.seed * 6.283;
    p.legL = p.legR = 0;
    p.armLPitch = 0.04;
    p.armRPitch = 0.04;
    p.armLRoll = 0.05;
    p.armRRoll = -0.05;
    p.headYaw = 0;
    p.headPitch = 0;
    p.lean = 0;
    p.bob = 0;
    p.hop = 0;
    p.sway = 0;
    p.shift = 0;
    const settled = f.arrived && f.speed < 0.05;
    const calm = this.reducedMotion ? 0.35 : 1;

    switch (f.state) {
      case 'working':
        if (settled && f.goal === 'desk') {
          const tap = Math.sin(t * 17 + s) * 0.06 * calm;
          p.armLPitch = -1.34 + tap;
          p.armRPitch = -1.34 - tap;
          p.armLRoll = -0.14;
          p.armRRoll = 0.14;
          p.headPitch = 0.2 + Math.sin(t * 2.3 + s) * 0.045 * calm;
          p.lean = 0.07;
        }
        break;
      case 'needs_you':
        if (settled && f.goal === 'queue') {
          p.armRPitch = -2.95 + Math.sin(t * 2.6 + s) * 0.06 * calm;
          p.armRRoll = -0.26;
          p.armLPitch = 0.05;
          p.armLRoll = 0.07;
          p.sway = Math.sin(t * 2.1 + s) * 0.045 * calm;
          p.headPitch = -0.22;
        }
        break;
      case 'queued':
        if (settled) {
          p.shift = Math.sin(t * 1.25 + s) * 0.02 * calm;
          p.sway = Math.sin(t * 1.25 + s) * 0.025 * calm;
          p.headYaw = Math.sin(t * 0.4 + s) * 0.2 * calm;
        }
        break;
      case 'done':
        // The celebration itself is the cheer gesture (started on arrival at the desk).
        break;
      case 'error':
        if (settled && f.goal === 'desk') {
          p.headPitch = 0.14;
          p.lean = 0.05;
          if (f.shakeT0 >= 0) {
            const u = (t - f.shakeT0) / SHAKE_S;
            if (u < 1) p.headYaw = Math.sin(u * Math.PI * 2) * 0.4 * Math.sin(u * Math.PI);
            else f.shakeT0 = -1;
          }
        }
        break;
      default:
        break;
    }
    if ((f.state === 'idle' || (f.state === 'done' && f.celebrated)) && settled) {
      p.headYaw = Math.sin(t * 0.45 + s) * 0.5 * calm + Math.sin(t * 0.17 + s * 2) * 0.2 * calm;
      p.headPitch = -0.03;
      if (f.chatPartner) {
        // Talking: a small, easy gesture with one hand while the other figure listens.
        const talking = Math.floor(t / 1.3 + f.seed * 3) % 2 === 0;
        p.headYaw = Math.sin(t * 1.3 + s) * 0.12;
        p.headPitch = 0.02 + Math.sin(t * 3 + s) * 0.03;
        if (talking) {
          p.armRPitch = -0.4 + Math.sin(t * 2.4 + s) * 0.18;
          p.armRRoll = -0.22;
        }
      }
    }
    if (f.gesture) {
      const u = (t - f.gestureT0) / GESTURE_S[f.gesture];
      if (u >= 1 || u < 0) f.gesture = null;
      else {
        const look = f.gesture === 'glance' ? wrapAngle(yawTo(f.x, f.z, 0, WALL.z) - f.yaw) : 0;
        applyGesture(f.gesture, u, p, look);
      }
    }

    // Smoothly blend the held pose; the walk cycle rides on top without lag.
    const k = 1 - Math.exp(-11 * dt);
    const c = f.pose;
    c.armLPitch += (p.armLPitch - c.armLPitch) * k;
    c.armRPitch += (p.armRPitch - c.armRPitch) * k;
    c.armLRoll += (p.armLRoll - c.armLRoll) * k;
    c.armRRoll += (p.armRRoll - c.armRRoll) * k;
    c.headYaw += (p.headYaw - c.headYaw) * k;
    c.headPitch += (p.headPitch - c.headPitch) * k;
    c.lean += (p.lean - c.lean) * k;
    c.sway += (p.sway - c.sway) * k;
    c.shift += (p.shift - c.shift) * k;
    c.hop = p.hop;

    const walkTarget = smoothstep(0.08, 0.45, f.speed);
    f.walkAmt += (walkTarget - f.walkAmt) * (1 - Math.exp(-10 * dt));
    f.walkPhase += dt * ((Math.PI * 2 * f.speed) / 0.74);
    const w = f.walkAmt;
    const sw = Math.sin(f.walkPhase);
    c.legL = sw * 0.55 * w;
    c.legR = -c.legL;
    c.armLPitch = c.armLPitch * (1 - w) + -sw * 0.42 * w;
    c.armRPitch = c.armRPitch * (1 - w) + sw * 0.42 * w;
    c.bob = Math.abs(Math.cos(f.walkPhase)) * 0.02 * w;
  }

  private trailPass(f: FigureSim, dt: number): void {
    if (f.speed > 0.15) {
      if (f.trailCount === 0) {
        f.trailX.fill(f.x);
        f.trailZ.fill(f.z);
        f.trailCount = 1;
        f.trailHead = 0;
      } else {
        const hx = f.trailX[f.trailHead];
        const hz = f.trailZ[f.trailHead];
        if (Math.hypot(f.x - hx, f.z - hz) >= TRAIL_STEP) {
          f.trailHead = (f.trailHead + 1) % TRAIL_POINTS;
          f.trailX[f.trailHead] = f.x;
          f.trailZ[f.trailHead] = f.z;
          f.trailCount = Math.min(TRAIL_POINTS, f.trailCount + 1);
        }
      }
      f.trailAlpha += (1 - f.trailAlpha) * (1 - Math.exp(-6 * dt));
    } else if (f.trailCount > 0) {
      f.trailAlpha += (0 - f.trailAlpha) * (1 - Math.exp(-3.2 * dt));
      if (f.trailAlpha < 0.01) {
        f.trailAlpha = 0;
        f.trailCount = 0;
      }
    }
  }
}

