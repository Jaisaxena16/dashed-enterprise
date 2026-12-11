// The agents as polished 3D workers: Quaternius's
// CC0 mannequin (web/public/models/worker.glb, scripts/build-models.mjs), loaded once and cloned per agent, in a
// glossy clearcoat lacquer of the agent's colour with a pearl head and hands and deeper joints, all in one skinned
// draw per figure. Each figure has its own AnimationMixer: the base clip comes from its simulated state
// (figureAnim.ts: idle, talking, sitting down, seated, standing up, reaching) with crossfades, the walk blends
// over it at the speed the figure really moves, and a light procedural layer adds typing hands, gestures and head
// turns. Mixers run only for figures in view, at full rate near the camera and less often when small on screen.
//
// Around the figures, as before: a soft contact shadow, a ring in the state colour, a highlight ring for the
// selected, hovered or drop-target figure, the session orbs, the walking trails and the pointer proxies, each one
// instanced draw for every figure together.
import { memo, Suspense, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import {
  AnimationMixer,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LoopOnce,
  LoopRepeat,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  Quaternion,
  SkinnedMesh,
  Sphere,
  Vector3,
  type AnimationAction,
  type AnimationClip,
  type BufferGeometry as Geo,
  type Material,
  type Object3D,
  type PerspectiveCamera,
} from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { FigureState, FigureView } from '../../../shared/figure.ts';
import { C, capacityFor, geometries, glossMaterial, materials, STATE_HEX, vivid } from './assets.ts';
import { chooseClip, figureDir, figurePoint, MODEL, ONE_SHOT, reach, rotateBoneWorld, worldPos, type ClipName } from './figureAnim.ts';
import { DESK } from './layout.ts';
import { LABEL_FONT, LABEL_PX, type FloorRuntime } from './runtime.ts';
import { MAX_SATELLITES, SATELLITE_GREY, SATELLITE_RED, satellitesFor, sessionsOf, type SatelliteSpec } from './sessions.ts';
import { FIG_SCALE, GESTURE_S, gestureWeight, TRAIL_POINTS, type FigureSim } from './steering.ts';
import { findBones, MODEL_URL, paintWorker, prototypeOf, WORKER_LOOK, workerMaterial, type Bones, type Prototype, type WorkerUniforms } from './workerModel.ts';

declare global {
  interface Window {
    /** Verification: each worker's base clip, pelvis world position and root (x, z, yaw). */
    __dashedWorkers?: () => { id: string; base: string | null; pelvis: number[] | null; root: number[] }[];
  }
}

export interface FigureAgent {
  id: string;
  name: string;
  color: string;
}

/** Tuning knobs for the figures and their session orbs (world units are metres). */
export const FIGURE_LOOK = {
  /** Session orbs: radius, orbit radius around the figure's axis, orbit height, angular speed (rad/s). */
  orbR: 0.075,
  orbitR: 0.46 * FIG_SCALE,
  orbitY: 1.02 * FIG_SCALE,
  /** Still orbs (resting, parked) sit this much lower so circling ones pass above them. */
  stillDrop: 0.16,
  orbitSpeed: 0.9,
  /** Contact shadow diameter under a figure. */
  shadow: 0.66 * FIG_SCALE,
  /** Head and hands, joints and the fresnel sheen at rest (shared with the agent portraits: workerModel.ts). */
  ...WORKER_LOOK,
} as const;

// Fetch and parse the worker as soon as the floor's code loads, so it is ready by the first frame. No Draco or
// meshopt decoders: the file only uses KHR_mesh_quantization, which needs none (and the page's CSP has no wasm).
useGLTF.preload(MODEL_URL, false, false);

/** LOD: figures at least this many pixels tall animate every frame, then every 2nd, else every 3rd. */
const LOD_PX = { full: 110, half: 48 } as const;

// ---------------------------------------------------------------- scratch math (never reallocated)

const _m = new Matrix4();
const _pos = new Vector3();
const _scl = new Vector3();
const _quat = new Quaternion();
const _col = new Color();
const _white = new Color('#ffffff');
const ZERO = new Matrix4().makeScale(0, 0, 0);
const TX = new Float32Array(TRAIL_POINTS);
const TZ = new Float32Array(TRAIL_POINTS);
const _frustum = new Frustum();
const _pv = new Matrix4();
const _sphere = new Sphere();
const _t1 = new Vector3();
const _t2 = new Vector3();
const _p1 = new Vector3();
const _p2 = new Vector3();
const _up = new Vector3(0, 1, 0);
const _left = new Vector3();
const _qa = new Quaternion();
const _qb = new Quaternion();

function setCount(im: InstancedMesh, c: number): void {
  im.count = c;
  im.visible = c > 0;
  if (c > 0) {
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }
}

function instanced(geo: Geo, mat: Material, count: number, colors = false): InstancedMesh {
  const im = new InstancedMesh(geo, mat, count);
  im.instanceMatrix.setUsage(DynamicDrawUsage);
  if (colors) {
    im.instanceColor = new InstancedBufferAttribute(new Float32Array(count * 3).fill(1), 3);
    im.instanceColor.setUsage(DynamicDrawUsage);
  }
  im.frustumCulled = false;
  im.count = 0;
  return im;
}

// ---------------------------------------------------------------- colours

/** State ring colours under the figures (exact, no glow). */
const STATE_COL: Record<FigureState, Color> = {
  idle: new Color(STATE_HEX.idle),
  queued: new Color(STATE_HEX.queued),
  working: new Color(STATE_HEX.working),
  needs_you: new Color(STATE_HEX.needs_you),
  done: new Color(STATE_HEX.done),
  error: new Color(STATE_HEX.error),
};
/** Highlight rings and rims: ink for the selected figure, azure for a drop target, grey on hover. */
const HI_SELECTED = new Color(C.ink);
const HI_DROP = new Color(C.azure);
const HI_HOVER = new Color(C.ink4);
const ORB_RED = new Color(SATELLITE_RED);
const ORB_GREY = new Color(SATELLITE_GREY);

interface Orb {
  spec: SatelliteSpec;
  color: Color;
}

function orbColor(spec: SatelliteSpec, agentHex: string, out: Color): Color {
  switch (spec.tone) {
    case 'needs':
      return out.copy(ORB_RED);
    case 'parked':
      return out.copy(ORB_GREY);
    case 'soft':
      return vivid(agentHex, 1, out).lerp(_white, 0.45);
    default:
      return vivid(agentHex, 1, out);
  }
}

// ---------------------------------------------------------------- the worker model


interface Worker {
  id: string;
  root: Group;
  model: Group;
  mesh: SkinnedMesh;
  mat: MeshPhysicalMaterial;
  u: WorkerUniforms;
  mixer: AnimationMixer;
  actions: Map<ClipName, AnimationAction>;
  blend: Map<ClipName, number>;
  base: ClipName | null;
  walk: ClipName;
  walkBlend: number;
  acc: number;
  tick: number;
  type: number;
  bones: Bones;
  color: string;
}


function makeWorker(proto: Prototype, id: string, color: string): Worker {
  const scene = cloneSkinned(proto.scene);
  let mesh: SkinnedMesh | null = null;
  scene.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh;
  });
  if (!mesh) throw new Error('The worker model has no skinned mesh.');
  const m = mesh as SkinnedMesh;
  const { mat, u } = workerMaterial();
  m.material = mat;
  m.frustumCulled = false;
  const model = new Group();
  model.scale.setScalar(MODEL.scale);
  model.add(scene);
  const root = new Group();
  root.add(model);
  root.matrixAutoUpdate = true;
  const w: Worker = {
    id,
    root,
    model,
    mesh: m,
    mat,
    u,
    mixer: new AnimationMixer(scene),
    actions: new Map(),
    blend: new Map(),
    base: null,
    walk: 'Walk_Loop',
    walkBlend: 0,
    acc: 0,
    tick: 0,
    type: 0,
    bones: findBones(scene),
    color: '',
  };
  paint(w, color);
  return w;
}

function paint(w: Worker, color: string): void {
  if (w.color === color) return;
  w.color = color;
  paintWorker(w.u, color);
}

function action(w: Worker, proto: Prototype, name: ClipName): AnimationAction | null {
  let a = w.actions.get(name);
  if (a) return a;
  const clip = proto.clips.get(name);
  if (!clip) return null;
  a = w.mixer.clipAction(clip);
  if (ONE_SHOT.has(name)) {
    a.setLoop(LoopOnce, 1);
    a.clampWhenFinished = true;
  } else a.setLoop(LoopRepeat, Infinity);
  a.enabled = true;
  w.actions.set(name, a);
  return a;
}

function disposeWorker(w: Worker): void {
  w.mixer.stopAllAction();
  w.mixer.uncacheRoot(w.mixer.getRoot());
  w.mat.dispose();
  w.mesh.skeleton.dispose();
  w.root.removeFromParent();
}

/** Applies the animation for one figure: base clip with crossfades, the walk over it, then the procedural layer. */
function animate(w: Worker, proto: Prototype, f: FigureSim, t: number, dt: number, calm: boolean, desk: boolean): void {
  const choice = chooseClip(f, t, calm);
  // Base clip: a change crossfades over MODEL.fade; a one-shot starts at its own start time.
  if (choice.base !== w.base) {
    // The very first clip shows at once (a figure appears already in its pose).
    if (w.base === null) w.blend.set(choice.base, 1);
    w.base = choice.base;
    const a = action(w, proto, choice.base);
    if (a) {
      a.reset();
      if (ONE_SHOT.has(choice.base)) a.time = Math.min(a.getClip().duration, Math.max(0, t - choice.t0));
      a.play();
    }
  }
  const fadeStep = dt / MODEL.fade;
  for (const name of w.actions.keys()) {
    if (name === 'Walk_Loop' || name === 'Walk_Formal_Loop') continue;
    const cur = w.blend.get(name) ?? 0;
    const want = name === w.base ? 1 : 0;
    const next = want > cur ? Math.min(want, cur + fadeStep) : Math.max(want, cur - fadeStep);
    w.blend.set(name, next);
  }
  // Walk: the clip under the figure's speed (a stroll in the lounge uses the formal walk).
  if (choice.walk !== w.walk && choice.walkWeight > 0.02) {
    w.walk = choice.walk;
  }
  const walkW = choice.walkWeight;
  let total = 0;
  for (const [name, b] of w.blend) total += name === w.walk ? 0 : b;
  for (const [name, a] of w.actions) {
    let weight: number;
    if (name === 'Walk_Loop' || name === 'Walk_Formal_Loop') {
      weight = name === w.walk ? walkW : 0;
      a.timeScale = choice.walkRate;
    } else {
      const b = w.blend.get(name) ?? 0;
      weight = total > 0 ? (b / total) * (1 - walkW) : 0;
    }
    if (weight > 0.001) {
      if (!a.isRunning() && !(ONE_SHOT.has(name) && a.time > 0)) a.play();
      a.enabled = true;
      a.setEffectiveWeight(weight);
    } else if (a.isRunning() || a.getEffectiveWeight() > 0 || (ONE_SHOT.has(name) && name !== w.base && a.time > 0)) {
      a.setEffectiveWeight(0);
      // A finished one-shot that is no longer the base is stopped too, so the mixer stops evaluating it.
      if (!ONE_SHOT.has(name) || name !== w.base) a.stop();
    }
  }
  if (walkW > 0.001) {
    const a = action(w, proto, w.walk);
    if (a && !a.isRunning()) {
      a.play();
      a.setEffectiveWeight(walkW);
    }
  }
  w.mixer.update(dt);
  procedural(w, f, t, dt, calm, desk, walkW);
}

/** Typing hands, gestures and head turns on top of the clips (world-space, axis-agnostic). */
function procedural(w: Worker, f: FigureSim, t: number, dt: number, calm: boolean, desk: boolean, walkW: number): void {
  const b = w.bones;
  const root = w.root;
  root.updateMatrixWorld(true);
  // Typing: seated and working at a furnished desk, hands to the keyboard with alternating taps.
  const typing = f.seat === 'seated' && f.state === 'working' && desk;
  // Hands settle onto the keys over about half a second once seated, and leave at once when the figure rises.
  w.type = typing ? w.type + (1 - w.type) * (1 - Math.exp(-6 * dt)) : 0;
  if (w.type > 0.01 && b.upperL && b.lowerL && b.handL && b.upperR && b.lowerR && b.handR) {
    const fwd = DESK.stand - DESK.keyboard;
    const y = DESK.topY + 0.045;
    const tap = calm ? 0.004 : 0.014;
    const s = f.seed * 6.283;
    const tl = Math.max(0, Math.sin(t * 15.5 + s)) * tap;
    const tr = Math.max(0, Math.sin(t * 15.5 + s + 2.2)) * tap;
    figurePoint(root, 0.13, y + tl, fwd + 0.02, _t1);
    figurePoint(root, -0.13, y + tr, fwd + 0.02, _t2);
    reach(b.upperL, b.lowerL, b.handL, _t1, figureDir(root, 0.7, -1, -0.4, _p1), w.type);
    reach(b.upperR, b.lowerR, b.handR, _t2, figureDir(root, -0.7, -1, -0.4, _p2), w.type);
  }
  // Gestures: cheer (both hands up), concern (a hand to the head), shrug (forearms out, palms up).
  if (f.gesture && b.upperL && b.lowerL && b.handL && b.upperR && b.lowerR && b.handR) {
    const u = (t - f.gestureT0) / GESTURE_S[f.gesture];
    const gw = gestureWeight(u) * (1 - walkW);
    if (gw > 0.001) {
      if (f.gesture === 'cheer') {
        worldPos(b.upperL, _p1).add(figureDir(root, 0.16, 0.55, 0.1, _t1).multiplyScalar(0.62));
        worldPos(b.upperR, _p2).add(figureDir(root, -0.16, 0.55, 0.1, _t2).multiplyScalar(0.62));
        reach(b.upperL, b.lowerL, b.handL, _p1, figureDir(root, 1, 0, -0.3, _t1), gw);
        reach(b.upperR, b.lowerR, b.handR, _p2, figureDir(root, -1, 0, -0.3, _t2), gw);
      } else if (f.gesture === 'concern' && b.head) {
        worldPos(b.head, _p2).add(figureDir(root, -0.11, 0.06, 0.09, _t2).multiplyScalar(0.15));
        reach(b.upperR, b.lowerR, b.handR, _p2, figureDir(root, -1, -0.2, -0.1, _t2), gw);
      } else if (f.gesture === 'shrug') {
        worldPos(b.upperL, _p1).add(figureDir(root, 0.5, -0.45, 0.55, _t1).multiplyScalar(0.42));
        worldPos(b.upperR, _p2).add(figureDir(root, -0.5, -0.45, 0.55, _t2).multiplyScalar(0.42));
        reach(b.upperL, b.lowerL, b.handL, _p1, figureDir(root, 0.4, -1, -0.4, _t1), gw);
        reach(b.upperR, b.lowerR, b.handR, _p2, figureDir(root, -0.4, -1, -0.4, _t2), gw);
      }
    }
  }
  // Head: the simulation's look (wander glances, nods, the slow shake of an error), split between neck and head.
  const yaw = f.pose.headYaw * (1 - walkW);
  const pitch = f.pose.headPitch * (1 - walkW) * (f.seat === 'seated' ? 0.6 : 1);
  if ((Math.abs(yaw) > 0.002 || Math.abs(pitch) > 0.002) && b.head) {
    figureDir(root, 1, 0, 0, _left);
    _qa.setFromAxisAngle(_up, yaw * 0.5);
    _qb.setFromAxisAngle(_left, pitch * 0.5);
    _qa.multiply(_qb);
    if (b.neck) rotateBoneWorld(b.neck, _qa);
    rotateBoneWorld(b.head, _qa);
  }
}

// ---------------------------------------------------------------- the workers (model loaded)

const Workers = memo(function Workers({ runtime, agents }: { runtime: FloorRuntime; agents: FigureAgent[] }) {
  const gltf = useGLTF(MODEL_URL, false, false) as unknown as { scene: Object3D; animations: AnimationClip[] };
  const proto = useMemo(() => prototypeOf(gltf), [gltf]);
  const group = useMemo(() => new Group(), []);
  const workers = useRef(new Map<string, Worker>());

  // Add, remove and recolour workers when the roster changes.
  useLayoutEffect(() => {
    const map = workers.current;
    const keep = new Set<string>();
    for (const a of agents) {
      keep.add(a.id);
      let w = map.get(a.id);
      if (!w) {
        w = makeWorker(proto, a.id, a.color);
        map.set(a.id, w);
        group.add(w.root);
      } else paint(w, a.color);
    }
    for (const [id, w] of map) {
      if (keep.has(id)) continue;
      disposeWorker(w);
      map.delete(id);
    }
  }, [agents, proto, group]);
  // Verification hook: where each worker's pelvis and feet are in the world (checks that seated figures sit on their chairs).
  useLayoutEffect(() => {
    window.__dashedWorkers = () =>
      [...workers.current.values()].map((w) => {
        const p = w.bones.pelvis ? worldPos(w.bones.pelvis, new Vector3()) : null;
        return { id: w.id, base: w.base, pelvis: p ? [p.x, p.y, p.z] : null, root: [w.root.position.x, w.root.position.z, w.root.rotation.y] };
      });
    return () => {
      delete window.__dashedWorkers;
    };
  }, []);
  useLayoutEffect(
    () => () => {
      for (const w of workers.current.values()) disposeWorker(w);
      workers.current.clear();
    },
    [],
  );

  useFrame((state, delta) => {
    const sim = runtime.sim;
    if (!sim) return;
    const dt = Math.min(0.1, delta);
    const cam = state.camera as PerspectiveCamera;
    cam.updateMatrixWorld();
    _pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pv);
    const H = state.size.height || 1;
    const tanH = Math.tan(((cam.fov || 32) * Math.PI) / 360);
    const calm = runtime.reducedMotion;
    const layout = runtime.layout;
    for (const f of sim.figures) {
      const w = workers.current.get(f.id);
      if (!w) continue;
      const standing = f.seat === 'stand';
      w.root.position.set(f.x, f.y + (standing ? f.pose.hop : 0), f.z);
      w.root.rotation.y = f.yaw;
      w.model.scale.setScalar(MODEL.scale * (1 + 0.05 * f.hover));
      // Rim: selection, drop target and hover read as a sheen in ink, azure or white over the lacquer.
      const role = runtime.dropTargetId === f.id ? 3 : runtime.selectedId === f.id ? 2 : runtime.hoveredId === f.id ? 1 : 0;
      w.u.uRim.value = role === 3 ? 0.7 : role === 2 ? 0.55 : role === 1 ? 0.45 : FIGURE_LOOK.sheen;
      w.u.uRimColor.value.copy(role === 3 ? HI_DROP : role === 2 ? HI_SELECTED : _white);
      // Visibility and level of detail.
      _sphere.center.set(f.x, f.y + 0.9, f.z);
      _sphere.radius = 1.15;
      const seen = _frustum.intersectsSphere(_sphere);
      w.root.visible = seen;
      w.acc += dt;
      if (!seen) continue;
      const dist = Math.max(0.5, cam.position.distanceTo(_sphere.center));
      const px = (1.74 * H) / (2 * dist * tanH);
      const every = px >= LOD_PX.full ? 1 : px >= LOD_PX.half ? 2 : 3;
      w.tick++;
      if (every > 1 && (w.tick + f.index) % every !== 0 && w.base !== null) continue;
      const step = Math.min(0.25, w.acc);
      w.acc = 0;
      const desk = !!layout?.deskByAgent.get(f.id)?.furnished;
      animate(w, proto, f, sim.t, step, calm, desk);
    }
  }, -1.9);

  return <primitive object={group} />;
});

// ---------------------------------------------------------------- figures

export const Figures = memo(function Figures({ runtime, agents, views }: { runtime: FloorRuntime; agents: FigureAgent[]; views: ReadonlyMap<string, FigureView> }) {
  const cap = capacityFor(agents.length, 8);

  const parts = useMemo(() => {
    const g = geometries();
    const m = materials();
    const rings = instanced(g.ring, m.ring, cap, true);
    rings.renderOrder = 3;
    const hiRings = instanced(g.hiRing, m.ring, 3, true);
    hiRings.renderOrder = 4;
    const blobs = instanced(g.plane, m.blob, cap);
    blobs.renderOrder = 1;
    const proxy = instanced(g.proxy, m.proxy, cap);
    // Session orbs: one instanced draw for every orb of every figure, glossy like the bodies.
    const orbMat = glossMaterial('#ffffff', 0.22);
    const orbs = instanced(g.sphere, orbMat, cap * MAX_SATELLITES, true);
    // One ribbon mesh carries every figure's walking trail.
    const verts = cap * TRAIL_POINTS * 2;
    const trailPos = new Float32Array(verts * 3);
    const trailCol = new Float32Array(verts * 4);
    const index = new Uint32Array(cap * (TRAIL_POINTS - 1) * 6);
    let k = 0;
    for (let f = 0; f < cap; f++) {
      const base = f * TRAIL_POINTS * 2;
      for (let i = 0; i < TRAIL_POINTS - 1; i++) {
        const a = base + 2 * i;
        index[k++] = a;
        index[k++] = a + 1;
        index[k++] = a + 2;
        index[k++] = a + 1;
        index[k++] = a + 3;
        index[k++] = a + 2;
      }
    }
    const trailGeo = new BufferGeometry();
    trailGeo.setAttribute('position', new BufferAttribute(trailPos, 3).setUsage(DynamicDrawUsage));
    trailGeo.setAttribute('color', new BufferAttribute(trailCol, 4).setUsage(DynamicDrawUsage));
    trailGeo.setIndex(new BufferAttribute(index, 1));
    // Normal blending with per-vertex alpha: on the pale floor a trail reads as a light colour tint.
    const trailMat = new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false, side: DoubleSide });
    const trail = new Mesh(trailGeo, trailMat);
    trail.frustumCulled = false;
    trail.renderOrder = 2;
    return {
      rings,
      hiRings,
      blobs,
      proxy,
      orbs,
      orbMat,
      trail,
      trailPos,
      trailCol,
      trailRGB: new Float32Array(cap * 3),
      trailLive: new Uint8Array(cap),
      perFigure: [rings, blobs, proxy],
      all: [rings, hiRings, blobs, proxy, orbs],
    };
  }, [cap]);

  useLayoutEffect(() => {
    runtime.figureProxy = parts.proxy;
    return () => {
      if (runtime.figureProxy === parts.proxy) runtime.figureProxy = null;
      for (const im of parts.all) im.dispose();
      parts.orbMat.dispose();
      parts.trail.geometry.dispose();
      (parts.trail.material as Material).dispose();
    };
  }, [parts, runtime]);

  // Trail colours change only when the roster changes.
  useLayoutEffect(() => {
    agents.forEach((a, i) => {
      if (i >= cap) return;
      vivid(a.color, 1, _col);
      parts.trailRGB[i * 3] = _col.r;
      parts.trailRGB[i * 3 + 1] = _col.g;
      parts.trailRGB[i * 3 + 2] = _col.b;
    });
  }, [agents, parts, cap]);

  // Session orbs per agent, rebuilt only when sessions or colours change (the frame loop just reads it).
  const orbsByAgent = useMemo(() => {
    const map = new Map<string, Orb[]>();
    for (const a of agents) {
      const specs = satellitesFor(sessionsOf(views.get(a.id)));
      if (specs.length === 0) continue;
      map.set(
        a.id,
        specs.map((spec) => ({ spec, color: orbColor(spec, a.color, new Color()) })),
      );
    }
    return map;
  }, [agents, views]);
  const orbsRef = useRef(orbsByAgent);
  useLayoutEffect(() => {
    orbsRef.current = orbsByAgent;
  }, [orbsByAgent]);

  // World pass: rings, shadows, hit proxies, session orbs and trails.
  useFrame((_, delta) => {
    const sim = runtime.sim;
    if (!sim) return;
    const figs = sim.figures;
    const n = Math.min(figs.length, cap);
    const dt = Math.min(0.1, delta);
    const t = sim.t;
    const calm = runtime.reducedMotion;
    const orbMap = orbsRef.current;
    let hi = 0;
    let orbCount = 0;
    for (let i = 0; i < n; i++) {
      const f = figs[i];
      const target = runtime.hoveredId === f.id || runtime.dropTargetId === f.id ? 1 : 0;
      f.hover += (target - f.hover) * Math.min(1, dt * 12);

      // Highlight ring: drop target, then selection, then hover.
      const role = runtime.dropTargetId === f.id ? 3 : runtime.selectedId === f.id ? 2 : runtime.hoveredId === f.id ? 1 : 0;
      if (role > 0 && hi < 3) {
        _col.copy(role === 3 ? HI_DROP : role === 2 ? HI_SELECTED : HI_HOVER);
        _m.compose(_pos.set(f.x, f.y + 0.016, f.z), _quat.identity(), _scl.setScalar(FIG_SCALE / 0.9 + 0.04 * Math.sin(t * 2.4)));
        parts.hiRings.setMatrixAt(hi, _m);
        parts.hiRings.setColorAt(hi, _col);
        hi++;
      }

      // State ring (hidden when idle), pulsing while the figure needs you.
      if (f.state === 'idle') {
        parts.rings.setMatrixAt(i, ZERO);
      } else {
        const pulse = f.state === 'needs_you' && !calm ? 0.5 + 0.5 * Math.sin(t * 3.9) : 0;
        _m.compose(_pos.set(f.x, f.y + 0.012, f.z), _quat.identity(), _scl.setScalar((FIG_SCALE / 0.9) * (1 + 0.12 * pulse)));
        parts.rings.setMatrixAt(i, _m);
        parts.rings.setColorAt(i, STATE_COL[f.state]);
      }

      const shadow = FIGURE_LOOK.shadow * (1 - Math.min(0.5, f.pose.hop * 2.4));
      _m.compose(_pos.set(f.x, f.y + 0.004, f.z), _quat.identity(), _scl.set(shadow, 1, shadow));
      parts.blobs.setMatrixAt(i, _m);
      _m.compose(_pos.set(f.x, f.y + f.pose.hop, f.z), _quat.identity(), _scl.setScalar(1));
      parts.proxy.setMatrixAt(i, _m);

      // Session orbs: evenly spaced around the figure, circling unless the session rests or is parked.
      const orbs = orbMap.get(f.id);
      if (orbs) {
        const count = orbs.length;
        const lift = f.y + f.pose.bob + f.pose.hop - f.sit * 0.36;
        const pulse = calm ? 0 : 0.5 + 0.5 * Math.sin(t * 3.9);
        for (let k = 0; k < count && orbCount < parts.orbs.instanceMatrix.count; k++) {
          const o = orbs[k];
          const moving = !o.spec.still && !calm;
          const ang = f.index * 1.3 + (k / count) * Math.PI * 2 + (moving ? t * FIGURE_LOOK.orbitSpeed : 0);
          const y = lift + FIGURE_LOOK.orbitY - (o.spec.still ? FIGURE_LOOK.stillDrop : 0);
          const r = FIGURE_LOOK.orbR * (o.spec.tone === 'needs' ? 1.15 + 0.12 * pulse : 1);
          _m.compose(_pos.set(f.x + Math.cos(ang) * FIGURE_LOOK.orbitR, y, f.z + Math.sin(ang) * FIGURE_LOOK.orbitR), _quat.identity(), _scl.setScalar(r));
          parts.orbs.setMatrixAt(orbCount, _m);
          parts.orbs.setColorAt(orbCount, o.color);
          orbCount++;
        }
      }

      writeTrail(parts, i, f);
    }
    for (let i = n; i < cap; i++) {
      if (parts.trailLive[i]) clearTrail(parts, i);
    }
    for (let k = 0; k < parts.perFigure.length; k++) {
      parts.perFigure[k].count = n;
      parts.perFigure[k].instanceMatrix.needsUpdate = true;
    }
    setCount(parts.hiRings, hi);
    setCount(parts.orbs, orbCount);
    if (parts.rings.instanceColor) parts.rings.instanceColor.needsUpdate = true;
    parts.proxy.computeBoundingSphere();
    const geo = parts.trail.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
  }, -2);

  // Late pass, after the camera has moved: camera-facing billboards (the approvals count) keep a constant
  // pixel size wherever they are (a perspective camera: the size follows each one's distance).
  useFrame((state) => {
    const cam = state.camera as PerspectiveCamera;
    const boards = runtime.billboards;
    const H = state.size.height || 1;
    const tanH = Math.tan(((cam.fov || 32) * Math.PI) / 360);
    for (let i = 0; i < boards.length; i++) {
      const b = boards[i];
      b.quaternion.copy(cam.quaternion);
      b.getWorldPosition(_pos);
      const ppm = H / (2 * Math.max(0.5, cam.position.distanceTo(_pos)) * tanH);
      b.scale.setScalar(Math.min(4, Math.max(0.6, LABEL_PX / (LABEL_FONT * ppm))));
    }
  }, -0.25);

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const id = e.instanceId !== undefined ? runtime.sim?.figures[e.instanceId]?.id : undefined;
    if (id !== runtime.hoveredId) {
      runtime.hoveredId = id;
      runtime.setCursor(id ? 'pointer' : '');
    }
  };
  const onOut = () => {
    runtime.hoveredId = undefined;
    runtime.setCursor('');
  };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 6) return;
    e.stopPropagation();
    const id = e.instanceId !== undefined ? runtime.sim?.figures[e.instanceId]?.id : undefined;
    if (id) runtime.onSelectAgent(id);
  };

  return (
    <group>
      <primitive object={parts.blobs} />
      <primitive object={parts.trail} />
      <primitive object={parts.rings} />
      <primitive object={parts.hiRings} />
      <primitive object={parts.orbs} />
      <Suspense fallback={null}>
        <Workers runtime={runtime} agents={agents} />
      </Suspense>
      <primitive object={parts.proxy} onPointerMove={onMove} onPointerOut={onOut} onClick={onClick} />
    </group>
  );
});

// ---------------------------------------------------------------- trails

interface TrailBuffers {
  trailPos: Float32Array;
  trailCol: Float32Array;
  trailRGB: Float32Array;
  trailLive: Uint8Array;
}

const TRAIL_HALF_WIDTH = 0.16;
/** Peak opacity of a walking trail on the pale floor. */
const TRAIL_ALPHA = 0.36;

function clearTrail(b: TrailBuffers, i: number): void {
  const start = i * TRAIL_POINTS * 2 * 3;
  b.trailPos.fill(0, start, start + TRAIL_POINTS * 2 * 3);
  b.trailCol.fill(0, (start / 3) * 4, (start / 3) * 4 + TRAIL_POINTS * 2 * 4);
  b.trailLive[i] = 0;
}

/** A flat, tapering ribbon of colour on the floor behind a walking figure. */
function writeTrail(b: TrailBuffers, i: number, f: FigureSim): void {
  if (f.trailCount === 0 || f.trailAlpha <= 0.002) {
    if (b.trailLive[i]) clearTrail(b, i);
    return;
  }
  b.trailLive[i] = 1;
  const P = TRAIL_POINTS;
  const oldest = (f.trailHead - (f.trailCount - 1) + P * 2) % P;
  TX[0] = f.x;
  TZ[0] = f.z;
  for (let k = 1; k < P; k++) {
    const j = k - 1;
    const idx = j < f.trailCount ? (f.trailHead - j + P * 2) % P : oldest;
    TX[k] = f.trailX[idx];
    TZ[k] = f.trailZ[idx];
  }
  const y = f.y + 0.014;
  const r = b.trailRGB[i * 3];
  const g = b.trailRGB[i * 3 + 1];
  const bl = b.trailRGB[i * 3 + 2];
  let nx = 1;
  let nz = 0;
  const base = i * P * 2 * 3;
  const base4 = i * P * 2 * 4;
  for (let k = 0; k < P; k++) {
    const k0 = Math.max(0, k - 1);
    const k1 = Math.min(P - 1, k + 1);
    const dx = TX[k1] - TX[k0];
    const dz = TZ[k1] - TZ[k0];
    const len = Math.hypot(dx, dz);
    if (len > 1e-5) {
      nx = -dz / len;
      nz = dx / len;
    }
    const u = 1 - k / (P - 1);
    const w = TRAIL_HALF_WIDTH * u * u * f.trailAlpha;
    const c = f.trailAlpha * u * TRAIL_ALPHA;
    const v = base + k * 6;
    b.trailPos[v] = TX[k] + nx * w;
    b.trailPos[v + 1] = y;
    b.trailPos[v + 2] = TZ[k] + nz * w;
    b.trailPos[v + 3] = TX[k] - nx * w;
    b.trailPos[v + 4] = y;
    b.trailPos[v + 5] = TZ[k] - nz * w;
    const q = base4 + k * 8;
    b.trailCol[q] = r;
    b.trailCol[q + 1] = g;
    b.trailCol[q + 2] = bl;
    b.trailCol[q + 3] = c;
    b.trailCol[q + 4] = r;
    b.trailCol[q + 5] = g;
    b.trailCol[q + 6] = bl;
    b.trailCol[q + 7] = c;
  }
}
