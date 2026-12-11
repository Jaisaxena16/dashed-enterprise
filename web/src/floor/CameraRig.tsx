// Camera: a perspective camera free in every direction. Left-drag turns the view
// all the way round, right-drag or Shift-drag pans over the office, the wheel zooms smoothly toward the pointer,
// one finger turns and two fingers pan and pinch on touch, and with the floor focused W A S D or the arrows pan,
// Q and E turn, + and - zoom, and R (or the Reset view button) goes home. The tilt runs from nearly straight down
// to a low eye-level view (never below the floor), the orbit point stays over the office, and everything is
// damped. Clicking an agent glides to it and follows; deselecting glides back. The home view is fitted to the
// canvas (layout.ts homeView). Calm motion turns every glide into a cut.
import { memo, useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { MathUtils, MOUSE, Plane, Raycaster, TOUCH, Vector2, Vector3, type PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CAMERA_BOUNDS, CAMERA_LIMITS, homeView, TARGET_Y, zoomAt, type HomeView } from './layout.ts';
import { LABEL_FONT, LABEL_PX, type FloorRuntime } from './runtime.ts';

const DEG = Math.PI / 180;
const GLIDE_S = 0.85;
/** The floor arrives rather than appears: a slow glide from a high, wide view into the office. */
const INTRO_S = 1.9;
const DRIFT = 3 * DEG;
const IDLE_S = 20;
/** Keyboard: pan speed (fraction of the camera distance per second), turn speed (rad/s), zoom rate (per second). */
const KEY = { pan: 0.62, turn: 1.25, zoom: 1.35 } as const;
/** Wheel: zoom per wheel pixel, and how quickly the camera eases to the wanted distance (per second). */
const WHEEL = { perPx: 0.0013, ease: 11 } as const;

declare global {
  interface Window {
    /**
     * Verification hook (like __dashedFps): read the camera view, glide or cut to one, and list the figures with
     * their state and chair, so screenshots and checks can frame a given desk without guessing pixels.
     */
    __dashedCamera?: {
      view(): { tx: number; tz: number; az: number; polar: number; dist: number };
      look(v: { tx: number; tz: number; az: number; polar: number; dist: number }, glide?: boolean): void;
      figures(): { id: string; x: number; z: number; state: string; seat: string }[];
    };
  }
}

const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);

interface View {
  tx: number;
  ty: number;
  tz: number;
  az: number;
  polar: number;
  dist: number;
}

interface Glide {
  active: boolean;
  t0: number;
  dur: number;
  from: View;
  to: View;
  /** Glide to the live home view (refreshed each frame, so a resize mid-glide lands right). */
  home: boolean;
}

const _off = new Vector3();
const _t = new Vector3();
const _d = new Vector3();
const _fwd = new Vector3();
const _right = new Vector3();
const _up = new Vector3(0, 1, 0);
const _ndc = new Vector2();
const _ray = new Raycaster();
const _plane = new Plane(new Vector3(0, 1, 0), -TARGET_Y);
const _hit = new Vector3();

function wrap(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function viewOf(camera: PerspectiveCamera, target: Vector3, out: View): View {
  _off.copy(camera.position).sub(target);
  const dist = _off.length() || 1;
  out.tx = target.x;
  out.ty = target.y;
  out.tz = target.z;
  out.dist = dist;
  out.az = Math.atan2(_off.x, _off.z);
  out.polar = Math.acos(MathUtils.clamp(_off.y / dist, -1, 1));
  return out;
}

function applyView(camera: PerspectiveCamera, target: Vector3, v: View): void {
  target.set(v.tx, v.ty, v.tz);
  _off.setFromSphericalCoords(v.dist, v.polar, v.az);
  camera.position.copy(target).add(_off);
  camera.lookAt(target);
}

function homeAsView(h: HomeView): View {
  return { tx: h.tx, ty: TARGET_Y, tz: h.tz, az: h.az, polar: h.polar, dist: h.distance };
}

/** Clear OrbitControls' leftover damping so a glide or a key move is not followed by a drift. */
function settle(c: OrbitControls): void {
  const any = c as unknown as { _sphericalDelta?: { set(a: number, b: number, c: number): void }; _panOffset?: Vector3; _scale?: number };
  any._sphericalDelta?.set(0, 0, 0);
  any._panOffset?.set(0, 0, 0);
  if (any._scale !== undefined) any._scale = 1;
}

export const CameraRig = memo(function CameraRig({ runtime, selectedId }: { runtime: FloorRuntime; selectedId?: string }) {
  const size = useThree((s) => s.size);
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const gl = useThree((s) => s.gl);
  const home = useMemo<HomeView>(() => homeView(size.width, size.height), [size.width, size.height]);
  const homeRef = useRef(home);
  homeRef.current = home;

  const controls = useMemo(() => {
    const c = new OrbitControls(camera, gl.domElement);
    c.enableDamping = true;
    c.dampingFactor = 0.085;
    c.rotateSpeed = 0.62;
    c.panSpeed = 0.9;
    // The wheel is ours (smooth, toward the pointer); pinch still dollies on touch.
    c.enableZoom = true;
    c.zoomSpeed = 0.9;
    c.screenSpacePanning = false;
    c.minDistance = CAMERA_LIMITS.minDistance;
    c.minPolarAngle = CAMERA_LIMITS.minPolar;
    c.maxPolarAngle = CAMERA_LIMITS.maxPolar;
    c.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
    c.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };
    c.target.set(0, TARGET_Y, 0);
    return c;
  }, [camera, gl]);
  useEffect(() => () => controls.dispose(), [controls]);
  useEffect(() => {
    controls.maxDistance = Math.max(home.distance * 1.75, CAMERA_LIMITS.minDistance + 1);
  }, [controls, home]);

  const glide = useRef<Glide>({
    active: false,
    t0: 0,
    dur: GLIDE_S,
    from: { tx: 0, ty: 0, tz: 0, az: 0, polar: 0, dist: 1 },
    to: { tx: 0, ty: 0, tz: 0, az: 0, polar: 0, dist: 1 },
    home: false,
  });
  const follow = useRef<string | undefined>(undefined);
  /** The person has moved the camera themselves (it no longer snaps to a new home view on resize). */
  const taken = useRef(false);
  const lastReset = useRef(runtime.resetRequest);
  const started = useRef(false);
  const drift = useRef({ on: false, applied: 0 });
  const seenHome = useRef<HomeView | null>(null);
  const wheel = useRef({ want: 0, active: false, px: 0, pz: 0 });
  const scratch = useRef<View>({ tx: 0, ty: 0, tz: 0, az: 0, polar: 0, dist: 1 });

  const startGlide = (to: View, opts: { home: boolean; dur?: number }) => {
    const g = glide.current;
    settle(controls);
    wheel.current.active = false;
    viewOf(camera, controls.target, g.from);
    Object.assign(g.to, to);
    g.home = opts.home;
    g.dur = opts.dur ?? GLIDE_S;
    g.t0 = performance.now() / 1000;
    if (runtime.reducedMotion) {
      // Calm motion: cut straight to the view.
      g.active = false;
      applyView(camera, controls.target, g.to);
      return;
    }
    g.active = true;
  };

  useEffect(() => {
    window.__dashedCamera = {
      view: () => {
        const v = viewOf(camera, controls.target, { tx: 0, ty: 0, tz: 0, az: 0, polar: 0, dist: 1 });
        return { tx: v.tx, tz: v.tz, az: v.az, polar: v.polar, dist: v.dist };
      },
      look: (v, smooth = true) => {
        follow.current = undefined;
        taken.current = true;
        runtime.lastInput = performance.now();
        const to = { ...v, ty: TARGET_Y };
        if (smooth) startGlide(to, { home: false });
        else {
          settle(controls);
          glide.current.active = false;
          applyView(camera, controls.target, to);
        }
      },
      figures: () => (runtime.sim?.figures ?? []).map((f) => ({ id: f.id, x: f.x, z: f.z, state: f.state, seat: f.seat })),
    };
    return () => {
      delete window.__dashedCamera;
    };
    // startGlide is stable for this camera and controls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera, controls, runtime]);

  // Selection: glide closer and keep the figure framed; deselection glides back home.
  const prevSelected = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = prevSelected.current;
    prevSelected.current = selectedId;
    if (selectedId) {
      const f = runtime.sim?.byId.get(selectedId);
      follow.current = selectedId;
      if (!f) return;
      const cur = viewOf(camera, controls.target, scratch.current);
      const near = Math.max(CAMERA_LIMITS.minDistance + 2.5, homeRef.current.distance * 0.4);
      startGlide({ tx: f.x, ty: TARGET_Y + 0.25, tz: f.z, az: cur.az, polar: Math.min(Math.max(cur.polar, 40 * DEG), 66 * DEG), dist: Math.min(cur.dist, near) }, { home: false });
    } else if (prev) {
      follow.current = undefined;
      taken.current = false;
      startGlide(homeAsView(homeRef.current), { home: true });
    }
    // startGlide is stable for this camera and controls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, runtime, camera, controls]);

  // Any drag hands the camera to the person until they reset or deselect.
  useEffect(() => {
    const onStart = () => {
      glide.current.active = false;
      follow.current = undefined;
      drift.current.on = false;
      taken.current = true;
      runtime.lastInput = performance.now();
    };
    const onChange = () => {
      runtime.lastInput = performance.now();
    };
    controls.addEventListener('start', onStart);
    controls.addEventListener('end', onChange);
    return () => {
      controls.removeEventListener('start', onStart);
      controls.removeEventListener('end', onChange);
    };
  }, [controls, runtime]);

  // Smooth wheel zoom toward the point under the pointer. Captured before OrbitControls sees the wheel.
  useEffect(() => {
    const el = gl.domElement;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const w = wheel.current;
      const dist = camera.position.distanceTo(controls.target);
      if (!w.active) w.want = dist;
      const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      w.want = MathUtils.clamp(w.want * Math.exp(px * WHEEL.perPx), controls.minDistance, controls.maxDistance);
      w.active = true;
      // The ground point under the pointer stays put while zooming in (zooming out keeps the view centred).
      const r = el.getBoundingClientRect();
      _ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      _ray.setFromCamera(_ndc, camera);
      if (px < 0 && _ray.ray.intersectPlane(_plane, _hit)) {
        w.px = _hit.x;
        w.pz = _hit.z;
      } else {
        w.px = controls.target.x;
        w.pz = controls.target.z;
      }
      glide.current.active = false;
      follow.current = undefined;
      drift.current.on = false;
      taken.current = true;
      runtime.lastInput = performance.now();
    };
    el.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () => el.removeEventListener('wheel', onWheel, { capture: true } as EventListenerOptions);
  }, [gl, camera, controls, runtime]);

  useFrame((_, delta) => {
    const dt = Math.min(0.1, delta);
    const now = performance.now() / 1000;
    const h = home;
    runtime.homeZoom = h.zoom;
    if (!started.current) {
      started.current = true;
      seenHome.current = h;
      runtime.lastInput = performance.now();
      const v = homeAsView(h);
      if (runtime.reducedMotion) applyView(camera, controls.target, v);
      else {
        // Arrival: start high, wide and turned a little, then glide into the home view.
        applyView(camera, controls.target, { ...v, polar: v.polar * 0.62, az: v.az - 0.5, dist: v.dist * 1.35 });
        startGlide(v, { home: true, dur: INTRO_S });
      }
    }
    if (runtime.resetRequest !== lastReset.current) {
      lastReset.current = runtime.resetRequest;
      follow.current = undefined;
      taken.current = false;
      drift.current.on = false;
      startGlide(homeAsView(h), { home: true });
    }

    const g = glide.current;
    const fig = follow.current ? runtime.sim?.byId.get(follow.current) : undefined;
    let moved = false;
    if (g.active) {
      if (fig) {
        g.to.tx = fig.x;
        g.to.tz = fig.z;
      } else if (g.home) Object.assign(g.to, homeAsView(h));
      const u = Math.min(1, (now - g.t0) / g.dur);
      const e = ease(u);
      const f = g.from;
      const tv = g.to;
      applyView(camera, controls.target, {
        tx: MathUtils.lerp(f.tx, tv.tx, e),
        ty: MathUtils.lerp(f.ty, tv.ty, e),
        tz: MathUtils.lerp(f.tz, tv.tz, e),
        az: f.az + wrap(tv.az - f.az) * e,
        polar: MathUtils.lerp(f.polar, tv.polar, e),
        // Distance eases in log space, so a long zoom feels even.
        dist: Math.exp(MathUtils.lerp(Math.log(f.dist), Math.log(tv.dist), e)),
      });
      moved = true;
      if (u >= 1) g.active = false;
    } else {
      // Keyboard (when the floor has focus): pan on the ground, turn, zoom.
      const keys = runtime.keys;
      if (keys.size > 0) {
        settle(controls);
        const dist = camera.position.distanceTo(controls.target);
        _fwd.subVectors(controls.target, camera.position).setY(0);
        if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1).applyQuaternion(camera.quaternion).setY(0);
        _fwd.normalize();
        _right.crossVectors(_fwd, _up).normalize();
        let fx = 0;
        let rx = 0;
        if (keys.has('w') || keys.has('arrowup')) fx += 1;
        if (keys.has('s') || keys.has('arrowdown')) fx -= 1;
        if (keys.has('d') || keys.has('arrowright')) rx += 1;
        if (keys.has('a') || keys.has('arrowleft')) rx -= 1;
        const step = KEY.pan * Math.max(4, dist) * dt;
        _d.copy(_fwd).multiplyScalar(fx * step).addScaledVector(_right, rx * step);
        controls.target.add(_d);
        camera.position.add(_d);
        let turn = 0;
        if (keys.has('q')) turn -= 1;
        if (keys.has('e')) turn += 1;
        if (turn !== 0) {
          _off.copy(camera.position).sub(controls.target).applyAxisAngle(_up, turn * KEY.turn * dt);
          camera.position.copy(controls.target).add(_off);
        }
        let zoom = 0;
        if (keys.has('+') || keys.has('=')) zoom -= 1;
        if (keys.has('-') || keys.has('_')) zoom += 1;
        if (zoom !== 0) {
          _off.copy(camera.position).sub(controls.target);
          const nd = MathUtils.clamp(_off.length() * Math.exp(zoom * KEY.zoom * dt), controls.minDistance, controls.maxDistance);
          _off.setLength(nd);
          camera.position.copy(controls.target).add(_off);
        }
        if (fx || rx || turn || zoom) {
          follow.current = undefined;
          drift.current.on = false;
          taken.current = true;
          wheel.current.active = false;
          moved = true;
        }
        runtime.lastInput = performance.now();
      }
      // Smooth wheel zoom about the point under the pointer.
      const w = wheel.current;
      if (w.active) {
        _off.copy(camera.position).sub(controls.target);
        const d0 = _off.length();
        const d1 = d0 + (w.want - d0) * (1 - Math.exp(-WHEEL.ease * dt));
        const k = d1 / d0;
        // Move the target toward the anchor by the same ratio, so the anchor keeps its place on screen.
        controls.target.x = w.px + (controls.target.x - w.px) * k;
        controls.target.z = w.pz + (controls.target.z - w.pz) * k;
        _off.multiplyScalar(k);
        camera.position.copy(controls.target).add(_off);
        if (Math.abs(w.want - d1) < 0.002 * w.want) w.active = false;
        moved = true;
        runtime.lastInput = performance.now();
      }
      // Following the selected figure.
      if (fig) {
        _d.set(MathUtils.clamp(fig.x, CAMERA_BOUNDS.minX, CAMERA_BOUNDS.maxX) - controls.target.x, 0, MathUtils.clamp(fig.z, CAMERA_BOUNDS.minZ, CAMERA_BOUNDS.maxZ) - controls.target.z);
        if (_d.lengthSq() > 1e-6) {
          _d.multiplyScalar(runtime.reducedMotion ? 1 : 1 - Math.exp(-2.5 * dt));
          controls.target.add(_d);
          camera.position.add(_d);
          moved = true;
        }
      } else if (!runtime.reducedMotion && !taken.current && !selectedId && performance.now() - runtime.lastInput > IDLE_S * 1000) {
        // A very slow drift around the home view after a while without input.
        const want = DRIFT * Math.sin((now * Math.PI * 2) / 50);
        if (!drift.current.on) {
          drift.current.on = true;
          drift.current.applied = want;
        }
        const step = want - drift.current.applied;
        drift.current.applied = want;
        if (step !== 0) {
          _off.copy(camera.position).sub(controls.target).applyAxisAngle(_up, step);
          camera.position.copy(controls.target).add(_off);
        }
      } else drift.current.on = false;
      // OrbitControls applies the drag (with damping) and the tilt and distance limits.
      _t.copy(camera.position);
      controls.update();
      if (_t.distanceToSquared(camera.position) > 1e-10) moved = true;
    }

    // Keep the orbit point over the office, and the eye above the floor.
    const cx = MathUtils.clamp(controls.target.x, CAMERA_BOUNDS.minX, CAMERA_BOUNDS.maxX);
    const cz = MathUtils.clamp(controls.target.z, CAMERA_BOUNDS.minZ, CAMERA_BOUNDS.maxZ);
    if (cx !== controls.target.x || cz !== controls.target.z) {
      _d.set(cx - controls.target.x, 0, cz - controls.target.z);
      controls.target.add(_d);
      camera.position.add(_d);
    }
    if (camera.position.y < CAMERA_LIMITS.minEyeY) camera.position.y = CAMERA_LIMITS.minEyeY;
    if (moved) camera.lookAt(controls.target);

    // The canvas changed size: a new home view. Unless the person has taken the camera or picked a figure,
    // move to it at once (a resize is not a moment to animate).
    const free = !g.active && !taken.current && !follow.current && !selectedId;
    if (seenHome.current !== h) {
      const prev = seenHome.current;
      seenHome.current = h;
      if (free && prev) applyView(camera, controls.target, { ...homeAsView(h), az: h.az + (drift.current.on ? drift.current.applied : 0) });
    }

    const dist = camera.position.distanceTo(controls.target);
    runtime.zoom = zoomAt(dist, size.height || 1, camera.fov);
    runtime.labelScale = MathUtils.clamp(LABEL_PX / (LABEL_FONT * Math.max(1, runtime.zoom)), 0.6, 4);
    runtime.cameraAz = Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
    runtime.cameraMoving = moved || g.active || wheel.current.active || runtime.keys.size > 0;
  }, -0.5);

  return null;
});
