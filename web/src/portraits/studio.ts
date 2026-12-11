// The portrait studio: one small offscreen WebGL renderer that draws every agent portrait (
// "Agents are objects"). Each portrait is the agent's own worker figure from the floor (worker.glb, the same
// lacquer: workerModel.ts), framed head and shoulders at a three-quarter angle under a soft studio light (a key,
// a rim, a white room environment).
//
// Performance: there is never a canvas or WebGL context per tile. The studio renders one portrait at a time into
// a corner of its own canvas, snapshots that corner with createImageBitmap (a GPU copy, no readback) and hands
// the bitmap to the tile's own <canvas> through a "bitmaprenderer" context (zero copy). Small avatars and calm
// motion are stills, drawn once and cached. Live tiles (the Home dock, the Agents page) animate on a budget:
// the hovered or gesturing tile every frame, working and needs-you tiles at 30 fps, resting tiles at 15 fps,
// at most four renders per frame, and nothing at all for tiles off screen or a hidden tab.
import {
  AnimationMixer,
  BackSide,
  DoubleSide,
  SphereGeometry,
  CanvasTexture,
  Color,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  DirectionalLight,
  FrontSide,
  Group,
  HemisphereLight,
  LoopRepeat,
  NeutralToneMapping,
  PerspectiveCamera,
  PMREMGenerator,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type AnimationAction,
  type AnimationClip,
  type MeshPhysicalMaterial,
  type Object3D,
  type SkinnedMesh,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { FigureState } from '../../../shared/figure.ts';
import { figureDir, figurePoint, MODEL, reach, rotateBoneWorld } from '../floor/figureAnim.ts';
import { findBones, MODEL_URL, paintWorker, PEARL_BONES, prototypeOf, WORKER_LOOK, workerMaterial, type Bones, type Prototype, type WorkerUniforms } from '../floor/workerModel.ts';
import { motionReduced, subscribeMotion } from '../fx/prefs.ts';
import { GREET_S, isGesturing, portraitPose, REST_YAW, stillPoseFor, tintHex, TURN_RATE, type Pose, type StillPose } from './pose.ts';
import { hasStill, writeStill } from './stillStore.ts';

/** The studio canvas (device pixels, square). A portrait larger than this is drawn at this size and scaled. */
const SIZE = 384;
/** Saved stills (stillStore.ts) are this many pixels square. */
const SAVED_PX = 128;
/** Saving waits this long after the first portraits show, then leaves this gap between saves. */
const SAVE_DELAY_MS = 4000;
const SAVE_GAP_MS = 900;
/** Render budget per animation frame, and the cadence of each kind of live tile (seconds between frames). */
const BUDGET = 3;
const STILL_BUDGET = 8;
const CADENCE = { moving: 0, active: 1 / 24, resting: 1 / 12 } as const;
/** Cached still bitmaps (colour, pose, size). */
const STILL_CACHE_MAX = 160;

/**
 * Framing, in metres around the figure (Quaternius's mannequin at 0.95: shoulders at 1.33 m, the head joint at
 * 1.45 m, the crown near 1.72 m). The frame runs from the upper chest to just above the head, wide enough for a
 * raised hand beside it.
 */
export const FRAME = {
  fov: 18,
  center: [-0.05, 1.48, 0] as [number, number, number],
  halfHeight: 0.3,
  lift: 0.2,
} as const;

/** The studio light: a white key from the upper left, a crisp rim from behind on the right, a soft fill. */
export const PORTRAIT_LIGHT = {
  hemi: 1.05,
  hemiSky: '#FFFFFF',
  hemiGround: '#E9E8E4',
  key: 1.9,
  keyPos: [-1.8, 2.8, 2.4] as [number, number, number],
  rim: 0.9,
  rimPos: [1.6, 2.4, -2.2] as [number, number, number],
  fill: 0.9,
  fillPos: [2.2, 1.0, 1.6] as [number, number, number],
  environment: 0.22,
} as const;

/** The fresnel sheen on the lacquer at portrait sizes (the floor uses 0.14). */
const PORTRAIT_SHEEN = 0.04; // matte: no glassy rim (owner, 2026-11-23)
/** How far the joints move from the deep floor tone toward the pearl in a portrait. */
const PORTRAIT_JOINT_LIFT = 0.45;
const _pearl = new Color(WORKER_LOOK.pearl);

/** The backdrop shadow (metres, behind the figure; the camera looks along -z). */
export const SHADE = {
  pos: [0.06, 1.34, -0.6] as [number, number, number],
  scale: [0.78, 0.92, 1] as [number, number, number],
  opacity: 0.08,
} as const;

/**
 * The reflection environment: a white sweep (no dark walls, so a grazing clearcoat never reflects a dark edge onto
 * the silhouette) with a large softbox at the upper left and a strip light behind on the right.
 */
function softbox(): Scene {
  const room = new Scene();
  const sweep = new Mesh(new SphereGeometry(10, 24, 16), new MeshBasicMaterial({ color: '#EFEEEA', side: BackSide }));
  room.add(sweep);
  const panel = (w: number, h: number, power: number, pos: [number, number, number]) => {
    const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(1, 1, 1).multiplyScalar(power), side: DoubleSide }));
    m.position.set(...pos);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  panel(5, 4, 3.2, [-5, 5, 5]);
  panel(1.6, 6, 2.6, [6, 3, -5]);
  panel(6, 2, 1.4, [0, 8, 0]);
  return room;
}

/** A soft round falloff (white to transparent) for the backdrop shadow. */
function softDisc(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  }
  return new CanvasTexture(c);
}

export interface PortraitSpec {
  /** Agent colour (already mapped to its Studio twin). */
  color: string;
  state: FigureState;
  /** Device pixels, square. */
  px: number;
  /** Animate (the dock and the Agents page); otherwise a still. */
  live: boolean;
  /** Hovered, focused or a drop target. */
  hot: boolean;
  /** Stable per agent (its id), so each figure breathes and glances on its own phase. */
  seedKey: string;
}

export type PortraitStatus = 'ready' | 'failed';

export interface PortraitHandle {
  update(next: Partial<PortraitSpec>): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

// ---------------------------------------------------------------- the studio (one per page)

interface Rig {
  root: Group;
  mesh: SkinnedMesh;
  mat: MeshPhysicalMaterial;
  u: WorkerUniforms;
  mixer: AnimationMixer;
  idle: AnimationAction | null;
  bones: Bones;
  color: string;
  bg: Color;
  yaw: number;
  /** Bones the pose moved, with the clip's rotation to put back after the render. */
  posed: [Object3D, Quaternion][];
}

interface Studio {
  renderer: WebGLRenderer;
  scene: Scene;
  stage: Group;
  camera: PerspectiveCamera;
  proto: Prototype;
  idleClip: AnimationClip | undefined;
  still: Rig;
}

let studio: Studio | null = null;
let starting: Promise<Studio | null> | null = null;
let broken = false;
const bitmapPath = typeof createImageBitmap === 'function' && typeof ImageBitmapRenderingContext !== 'undefined';

function makeRig(s: Pick<Studio, 'proto' | 'idleClip'>, color: string, phase: number): Rig {
  const scene = cloneSkinned(s.proto.scene);
  let mesh: SkinnedMesh | null = null;
  scene.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh;
  });
  if (!mesh) throw new Error('The worker model has no skinned mesh.');
  const m = mesh as SkinnedMesh;
  const { mat, u } = workerMaterial();
  // Front faces only: at portrait sizes the double-sided shell lets back faces speckle the silhouette.
  mat.side = FrontSide;
  // A brighter white sheen at the silhouette than on the floor, so small busts keep a clean light edge.
  u.uRim.value = PORTRAIT_SHEEN;
  m.material = mat;
  m.frustumCulled = false;
  const model = new Group();
  model.scale.setScalar(MODEL.scale);
  model.add(scene);
  const root = new Group();
  root.add(model);
  const mixer = new AnimationMixer(scene);
  let idle: AnimationAction | null = null;
  if (s.idleClip) {
    idle = mixer.clipAction(s.idleClip);
    idle.setLoop(LoopRepeat, Infinity);
    idle.play();
    idle.time = phase * s.idleClip.duration;
  }
  const bones = findBones(scene);
  const posed: [Object3D, Quaternion][] = [];
  for (const bone of [bones.neck, bones.head, bones.upperL, bones.lowerL, bones.handL, bones.upperR, bones.lowerR, bones.handR]) {
    if (bone) posed.push([bone, bone.quaternion.clone()]);
  }
  const rig: Rig = { root, mesh: m, mat, u, mixer, idle, bones, color: '', bg: new Color(), yaw: REST_YAW, posed };
  paintRig(rig, color);
  mixer.update(0);
  return rig;
}

function paintRig(r: Rig, color: string): void {
  if (r.color === color) return;
  r.color = color;
  paintWorker(r.u, color);
  // Joints lean toward the pearl at portrait sizes: deep rings read as dots on a small hand.
  r.u.uJoint.value.lerp(_pearl, PORTRAIT_JOINT_LIFT);
  r.bg.set(tintHex(color));
}

function disposeRig(r: Rig): void {
  r.mixer.stopAllAction();
  r.mixer.uncacheRoot(r.mixer.getRoot());
  r.mat.dispose();
  r.mesh.skeleton.dispose();
  r.root.removeFromParent();
}

async function start(): Promise<Studio | null> {
  if (broken) return null;
  // Diagnostics: localStorage "dashed.portraits" = "off" shows the saved stills (or initials) without WebGL.
  try {
    if (globalThis.localStorage?.getItem('dashed.portraits') === 'off') {
      fail();
      return null;
    }
  } catch {
    // storage refused: carry on
  }
  // Start at once, while the app itself is still starting (before the floor draws), so the one-time costs (the
  // WebGL context, the light, the shader) never land as a long frame on a running floor. No yields between the
  // steps: a yield lets the app's own long start-up task run first and pushes the rest onto the running floor.
  // The timings are kept for verification.
  const step = (name: string) => {
    timing.push(`${name} ${Math.round(performance.now() - mark)} @${Math.round(performance.now())}`);
    mark = performance.now();
  };
  let mark = performance.now();
  // The model download starts at once and runs while the renderer and the light are set up.
  const model = new GLTFLoader().loadAsync(MODEL_URL);
  model.catch(() => undefined);
  step('wait');
  try {
    const canvas = document.createElement('canvas');
    const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(1);
    renderer.setSize(SIZE, SIZE, false);
    renderer.toneMapping = NeutralToneMapping;
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      fail();
    });

    step('renderer');
    const scene = new Scene();
    const pmrem = new PMREMGenerator(renderer);
    const room = softbox();
    // A small cube (64 px): the studio light is soft, and the default size held the main thread for about 150 ms.
    scene.environment = pmrem.fromScene(room, 0.04, 0.1, 100, { size: 64 }).texture;
    scene.environmentIntensity = PORTRAIT_LIGHT.environment;
    pmrem.dispose();
    room.traverse((o) => {
      const mesh = o as { geometry?: { dispose(): void }; material?: { dispose(): void } };
      mesh.geometry?.dispose();
      mesh.material?.dispose();
    });
    const L = PORTRAIT_LIGHT;
    scene.add(new HemisphereLight(L.hemiSky, L.hemiGround, L.hemi));
    const key = new DirectionalLight('#FFFFFF', L.key);
    key.position.set(...L.keyPos);
    const rim = new DirectionalLight('#FFFFFF', L.rim);
    rim.position.set(...L.rimPos);
    const fill = new DirectionalLight('#F4F6FF', L.fill);
    fill.position.set(...L.fillPos);
    scene.add(key, rim, fill);
    // A soft shadow on the backdrop behind the bust, down and to the right of it, like an object on a product card.
    const shade = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: softDisc(), color: '#191919', transparent: true, opacity: SHADE.opacity, depthWrite: false, toneMapped: false }));
    shade.position.set(...SHADE.pos);
    shade.scale.set(...SHADE.scale);
    shade.renderOrder = -1;
    scene.add(shade);
    const stage = new Group();
    scene.add(stage);
    step('environment');

    const camera = new PerspectiveCamera(FRAME.fov, 1, 0.1, 20);
    const c = new Vector3(...FRAME.center);
    const dist = FRAME.halfHeight / Math.tan((FRAME.fov * Math.PI) / 360);
    camera.position.set(c.x, c.y + FRAME.lift, c.z + Math.sqrt(dist * dist - FRAME.lift * FRAME.lift));
    camera.lookAt(c);
    camera.updateMatrixWorld();

    const gltf = (await model) as unknown as { scene: Object3D; animations: AnimationClip[] };
    if (broken) return null;
    step('load');
    const proto = prototypeOf(gltf);
    pearlHandJoints(proto);
    step('prepare');
    const idleClip = proto.clips.get('Idle_Loop');
    const still = makeRig({ proto, idleClip }, '#2F6BFF', 0.32);
    const ready: Studio = { renderer, scene, stage, camera, proto, idleClip, still };
    // Compile and warm up in one go as soon as the model is here (the shader link, the first upload of the geometry
    // and bone texture, the driver's own setup and the first copy). Measured: about 100 ms, once, while the app is
    // still starting; an asynchronous compile only moved the same first-draw cost onto the running floor.
    renderStill(ready, '#2F6BFF', 'rest', 96);
    if (bitmapPath) (await crop(ready, 96)).close();
    step('warm');
    if (broken) return null;
    studio = ready;
    return studio;
  } catch {
    fail();
    return null;
  }
}

/**
 * In a portrait the hand is close to the camera: the knuckle rings, deep on the floor, read as dots there. This
 * studio's own copy of the model (never the floor's) paints the rings that ride the hands and fingers pearl.
 */
function pearlHandJoints(proto: Prototype): void {
  let mesh: SkinnedMesh | null = null;
  proto.scene.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh;
  });
  if (!mesh) return;
  const m = mesh as SkinnedMesh;
  const pearl = m.skeleton.bones.map((b) => PEARL_BONES.test(b.name) && b.name !== 'Head');
  const g = proto.geometry;
  const tone = g.getAttribute('aTone');
  const si = g.getAttribute('skinIndex');
  const sw = g.getAttribute('skinWeight');
  if (!tone || !si || !sw) return;
  for (let i = 0; i < tone.count; i++) {
    if (tone.getX(i) < 1.5) continue;
    let w = 0;
    for (let c = 0; c < 4; c++) if (pearl[si.getComponent(i, c)]) w += sw.getComponent(i, c);
    if (w > 0.5) tone.setX(i, 1);
  }
  tone.needsUpdate = true;
}

function fail(): void {
  if (broken) return;
  broken = true;
  studio = null;
  for (const e of entries) e.onStatus('failed');
}

function ensureStudio(): Promise<Studio | null> {
  if (!starting) starting = start();
  return starting;
}

// ---------------------------------------------------------------- posing and drawing

const _t1 = new Vector3();
const _t2 = new Vector3();
const _p1 = new Vector3();
const _p2 = new Vector3();
const _left = new Vector3();
const _up = new Vector3(0, 1, 0);
const _qa = new Quaternion();
const _qb = new Quaternion();

/** Applies a pose on top of the clip: the turn, typing hands, a raised or waving right hand, the head. */
function applyPose(r: Rig, p: Pose, t: number): void {
  // Remember the clip's own rotations of the bones posed here: the mixer only writes a bone when the clip value
  // changes, so the pose must be undone after the render (restorePose) or it would stick to a still or a slow clip.
  for (const [bone, q] of r.posed) q.copy(bone.quaternion);
  r.root.rotation.y = r.yaw;
  r.root.updateMatrixWorld(true);
  const b = r.bones;
  const root = r.root;
  const arms = b.upperL && b.lowerL && b.handL && b.upperR && b.lowerR && b.handR;
  if (arms && p.type > 0.01) {
    figurePoint(root, 0.15, 0.99 + p.tapL, 0.38, _t1);
    figurePoint(root, -0.15, 0.99 + p.tapR, 0.38, _t2);
    reach(b.upperL!, b.lowerL!, b.handL!, _t1, figureDir(root, 0.7, -1, -0.4, _p1), p.type);
    reach(b.upperR!, b.lowerR!, b.handR!, _t2, figureDir(root, -0.7, -1, -0.4, _p2), p.type);
  }
  if (arms && p.raise > 0.01) {
    const sway = 0.012 * Math.sin(t * 1.7);
    figurePoint(root, -0.32 + sway, 1.57, 0.03, _t2);
    reach(b.upperR!, b.lowerR!, b.handR!, _t2, figureDir(root, -1, -0.9, 0.1, _p2), p.raise);
  }
  if (arms && p.wave > 0.01) {
    figurePoint(root, -0.33 + p.waveX, 1.5, 0.08, _t2);
    reach(b.upperR!, b.lowerR!, b.handR!, _t2, figureDir(root, -1, -0.7, -0.1, _p2), p.wave);
  }
  if (b.head && (Math.abs(p.headYaw) > 0.001 || Math.abs(p.headPitch) > 0.001)) {
    figureDir(root, 1, 0, 0, _left);
    _qa.setFromAxisAngle(_up, p.headYaw * 0.5);
    _qb.setFromAxisAngle(_left, p.headPitch * 0.5);
    _qa.multiply(_qb);
    if (b.neck) rotateBoneWorld(b.neck, _qa);
    rotateBoneWorld(b.head, _qa);
  }
}

/** Renders one rig into the bottom-left px square of the studio canvas. */
function restorePose(r: Rig): void {
  for (const [bone, q] of r.posed) bone.quaternion.copy(q);
}

function renderRig(s: Studio, r: Rig, px: number): void {
  s.stage.add(r.root);
  const g = s.renderer;
  g.setViewport(0, 0, px, px);
  g.setScissor(0, 0, px, px);
  g.setScissorTest(true);
  // Opaque on the tile's own tint: the portrait needs no alpha, so its edges stay clean in every copy.
  g.setClearColor(r.bg, 1);
  g.clear();
  g.render(s.scene, s.camera);
  s.stage.remove(r.root);
  restorePose(r);
}

let renders = 0;
/** Milliseconds each startup step held the main thread (verification). */
const timing: string[] = [];

/** The still pose for a colour, drawn at px, and snapshots of it (one per `copies`). */
function renderStill(s: Studio, color: string, pose: StillPose, px: number): void {
  const r = s.still;
  paintRig(r, color);
  if (r.idle && s.idleClip) r.idle.time = 0.32 * s.idleClip.duration;
  r.mixer.update(0);
  r.yaw = REST_YAW;
  const state: FigureState = pose === 'work' ? 'working' : pose === 'needs' ? 'needs_you' : 'idle';
  applyPose(r, portraitPose({ state, hot: false, t: 0, greetT0: -Infinity, nodT0: -Infinity, seed: 0, calm: true }), 0);
  renderRig(s, r, px);
  renders++;
}

function crop(s: Studio, px: number): Promise<ImageBitmap> {
  return createImageBitmap(s.renderer.domElement, 0, SIZE - px, px, px);
}

const stillCache = new Map<string, ImageBitmap>();
const stillWaits = new Map<string, Promise<ImageBitmap>>();

function cachedStill(s: Studio, color: string, pose: StillPose, px: number): Promise<ImageBitmap> {
  const key = `${color}|${pose}|${px}`;
  const hit = stillCache.get(key);
  if (hit) {
    stillCache.delete(key);
    stillCache.set(key, hit);
    return Promise.resolve(hit);
  }
  const wait = stillWaits.get(key);
  if (wait) return wait;
  renderStill(s, color, pose, px);
  const p = crop(s, px).then((bm) => {
    stillWaits.delete(key);
    stillCache.set(key, bm);
    while (stillCache.size > STILL_CACHE_MAX) {
      const [k, old] = stillCache.entries().next().value as [string, ImageBitmap];
      stillCache.delete(k);
      old.close();
    }
    return bm;
  });
  stillWaits.set(key, p);
  return p;
}

// ---------------------------------------------------------------- saved stills (stillStore.ts)

const toSave: { color: string; pose: StillPose }[] = [];
let saving = false;

function queueSave(color: string, pose: StillPose): void {
  if (hasStill(color, pose) || toSave.some((q) => q.color === color && q.pose === pose)) return;
  toSave.push({ color, pose });
  if (!saving) {
    saving = true;
    setTimeout(() => idle(saveNext), SAVE_DELAY_MS);
  }
}

function idle(fn: () => void): void {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(fn, { timeout: 4000 });
  else setTimeout(fn, 400);
}

/**
 * Saves one still, then waits before the next. Everything after the render is asynchronous (a GPU copy, then
 * the browser encodes the WebP off the main thread), so saving never stalls the floor. Once saved, a colour and
 * pose are never saved again in this browser.
 */
function saveNext(): void {
  const next = toSave.shift();
  const s = studio;
  if (!next || !s) {
    saving = false;
    return;
  }
  const done = () => setTimeout(() => idle(saveNext), SAVE_GAP_MS);
  if (typeof OffscreenCanvas === 'undefined' || !bitmapPath) {
    toSave.length = 0;
    saving = false;
    return;
  }
  renderStill(s, next.color, next.pose, SAVED_PX);
  crop(s, SAVED_PX)
    .then((bm) => {
      const oc = new OffscreenCanvas(SAVED_PX, SAVED_PX);
      const ctx = oc.getContext('bitmaprenderer');
      if (!ctx) throw new Error('no bitmaprenderer');
      ctx.transferFromImageBitmap(bm);
      return oc.convertToBlob({ type: 'image/webp', quality: 0.88 });
    })
    .then(
      (blob) =>
        new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = () => reject(r.error);
          r.readAsDataURL(blob);
        }),
    )
    .then((url) => writeStill(next.color, next.pose, url))
    .catch(() => undefined)
    .finally(done);
}

// ---------------------------------------------------------------- portraits on the page

interface Entry {
  canvas: HTMLCanvasElement;
  ctx: ImageBitmapRenderingContext | CanvasRenderingContext2D | null;
  spec: PortraitSpec;
  seed: number;
  visible: boolean;
  dirty: boolean;
  rig: Rig | null;
  lastT: number;
  greetT0: number;
  nodT0: number;
  seq: number;
  shownSeq: number;
  pending: number;
  ready: boolean;
  disposed: boolean;
  onStatus: (s: PortraitStatus) => void;
}

const entries = new Set<Entry>();
let raf = 0;

function hashSeed(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

function wake(): void {
  if (!raf && studio && entries.size) raf = requestAnimationFrame(frame);
}

subscribeMotion(() => {
  for (const e of entries) e.dirty = true;
  wake();
});

function show(e: Entry, bm: ImageBitmap, seq: number, owned: boolean): void {
  if (e.disposed || seq < e.shownSeq) {
    if (owned) bm.close();
    return;
  }
  e.shownSeq = seq;
  const ctx = e.ctx;
  if (ctx && 'transferFromImageBitmap' in ctx) {
    if (owned) ctx.transferFromImageBitmap(bm);
    else
      void createImageBitmap(bm).then((copy) => {
        if (e.disposed || seq < e.shownSeq) copy.close();
        else ctx.transferFromImageBitmap(copy);
      });
  } else if (ctx) {
    ctx.clearRect(0, 0, e.canvas.width, e.canvas.height);
    ctx.drawImage(bm, 0, 0, e.canvas.width, e.canvas.height);
    if (owned) bm.close();
  }
  if (!e.ready) {
    e.ready = true;
    e.onStatus('ready');
  }
}

function sizeCanvas(e: Entry): number {
  const px = Math.max(8, Math.min(SIZE, Math.round(e.spec.px)));
  if (e.canvas.width !== px || e.canvas.height !== px) {
    e.canvas.width = px;
    e.canvas.height = px;
  }
  return px;
}

function drawStill(s: Studio, e: Entry): void {
  const px = sizeCanvas(e);
  const pose = stillPoseFor(e.spec.state);
  const seq = ++e.seq;
  e.dirty = false;
  if (bitmapPath) {
    e.pending++;
    void cachedStill(s, e.spec.color, pose, px)
      .then((bm) => show(e, bm, seq, false))
      .catch(() => undefined)
      .finally(() => e.pending--);
  } else {
    renderStill(s, e.spec.color, pose, px);
    const ctx = e.ctx as CanvasRenderingContext2D | null;
    ctx?.clearRect(0, 0, px, px);
    ctx?.drawImage(s.renderer.domElement, 0, SIZE - px, px, px, 0, 0, px, px);
    e.shownSeq = seq;
    if (!e.ready) {
      e.ready = true;
      e.onStatus('ready');
    }
  }
  queueSave(e.spec.color, pose);
}

function drawLive(s: Studio, e: Entry, t: number): void {
  const px = sizeCanvas(e);
  if (!e.rig) e.rig = makeRig(s, e.spec.color, e.seed);
  const r = e.rig;
  paintRig(r, e.spec.color);
  const first = e.lastT === 0;
  const dt = first ? 0 : Math.min(0.25, Math.max(0, t - e.lastT));
  e.lastT = t;
  e.dirty = false;
  const pose = portraitPose({ state: e.spec.state, hot: e.spec.hot, t, greetT0: e.greetT0, nodT0: e.nodT0, seed: e.seed, calm: false });
  r.yaw = first ? pose.yaw : r.yaw + (pose.yaw - r.yaw) * (1 - Math.exp(-TURN_RATE * dt));
  r.mixer.update(dt);
  applyPose(r, pose, t);
  renderRig(s, r, px);
  renders++;
  const seq = ++e.seq;
  if (bitmapPath) {
    e.pending++;
    void crop(s, px)
      .then((bm) => show(e, bm, seq, true))
      .catch(() => undefined)
      .finally(() => e.pending--);
  } else {
    const ctx = e.ctx as CanvasRenderingContext2D | null;
    ctx?.clearRect(0, 0, px, px);
    ctx?.drawImage(s.renderer.domElement, 0, SIZE - px, px, px, 0, 0, px, px);
    e.shownSeq = seq;
    if (!e.ready) {
      e.ready = true;
      e.onStatus('ready');
    }
  }
  if (first) queueSave(e.spec.color, 'rest');
  queueSave(e.spec.color, stillPoseFor(e.spec.state));
}

/** A live tile is moving (drawn every frame) while hovered, greeting, nodding or still turning. */
function moving(e: Entry, t: number): boolean {
  if (e.spec.hot || isGesturing({ t, greetT0: e.greetT0, nodT0: e.nodT0 })) return true;
  const r = e.rig;
  return !!r && Math.abs(r.yaw - REST_YAW) > 0.004;
}

function frame(ms: number): void {
  raf = 0;
  const s = studio;
  if (!s || broken) return;
  const t = ms / 1000;
  const calm = motionReduced();
  let again = false;
  const live: Entry[] = [];
  const stills: Entry[] = [];
  for (const e of entries) {
    if (!e.visible) continue;
    if (e.spec.live && !calm) {
      again = true;
      const cadence = moving(e, t) ? CADENCE.moving : e.spec.state === 'working' || e.spec.state === 'needs_you' ? CADENCE.active : CADENCE.resting;
      if ((e.dirty || t - e.lastT >= cadence - 0.002) && e.pending < 2) live.push(e);
    } else if (e.dirty) stills.push(e);
  }
  // Unshown tiles first, then the moving ones, then the longest waiting.
  live.sort((a, b) => Number(a.ready) - Number(b.ready) || Number(moving(b, t)) - Number(moving(a, t)) || a.lastT - b.lastT);
  let budget = BUDGET;
  // A new figure (a skeleton clone and its first upload) counts double, so a page of new tiles fills in over a
  // few frames instead of landing in one.
  for (const e of live) {
    if (budget <= 0) break;
    budget -= e.rig ? 1 : 2;
    drawLive(s, e, t);
  }
  let stillBudget = STILL_BUDGET;
  for (const e of stills) {
    if (stillBudget-- <= 0) {
      again = true;
      break;
    }
    drawStill(s, e);
  }
  if (again) raf = requestAnimationFrame(frame);
}

/** Draws an agent's portrait into `canvas` and keeps it current. `onStatus` says when it first shows or fails. */
export function attachPortrait(canvas: HTMLCanvasElement, spec: PortraitSpec, onStatus: (s: PortraitStatus) => void): PortraitHandle {
  let ctx: Entry['ctx'] = null;
  try {
    ctx = bitmapPath ? canvas.getContext('bitmaprenderer') : canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  const e: Entry = {
    canvas,
    ctx,
    spec: { ...spec },
    seed: hashSeed(spec.seedKey),
    visible: true,
    dirty: true,
    rig: null,
    lastT: 0,
    greetT0: -Infinity,
    nodT0: -Infinity,
    seq: 0,
    shownSeq: 0,
    pending: 0,
    ready: false,
    disposed: false,
    onStatus,
  };
  entries.add(e);
  if (broken || !ctx) queueMicrotask(() => onStatus('failed'));
  else void ensureStudio().then((s) => (s ? wake() : onStatus('failed')));
  return {
    update(next) {
      const prev = e.spec;
      const spec2 = { ...prev, ...next };
      const now = performance.now() / 1000;
      if (spec2.hot && !prev.hot && spec2.live && !motionReduced()) e.greetT0 = now;
      if (!spec2.hot && prev.hot && now - e.greetT0 < GREET_S) e.greetT0 = -Infinity;
      if (spec2.state === 'done' && prev.state !== 'done' && spec2.live && !motionReduced()) e.nodT0 = now;
      const changed = spec2.color !== prev.color || spec2.state !== prev.state || spec2.px !== prev.px || spec2.live !== prev.live || spec2.hot !== prev.hot;
      e.spec = spec2;
      if (changed) {
        e.dirty = true;
        wake();
      }
    },
    setVisible(v) {
      if (e.visible === v) return;
      e.visible = v;
      if (v) {
        e.dirty = true;
        wake();
      }
    },
    dispose() {
      e.disposed = true;
      entries.delete(e);
      if (e.rig) disposeRig(e.rig);
      e.rig = null;
    },
  };
}

declare global {
  interface Window {
    /** Verification: portraits on the page, how many animate, and studio renders so far. */
    __dashedPortraits?: () => { entries: number; live: number; visible: number; ready: number; renders: number; broken: boolean; studio: boolean; timing: string[] };
  }
}

if (typeof window !== 'undefined') {
  window.__dashedPortraits = () => {
    let live = 0;
    let visible = 0;
    let ready = 0;
    for (const e of entries) {
      if (e.spec.live) live++;
      if (e.visible) visible++;
      if (e.ready) ready++;
    }
    return { entries: entries.size, live, visible, ready, renders, broken, studio: !!studio, timing };
  };
}
