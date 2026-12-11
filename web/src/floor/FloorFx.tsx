// One-shot 3D moments driven by the FX bus: relay landings, done waves, failure pulses, the inbox-clear
// wave from the approvals orb, the triage scan and the monitor scanline.
// Also the small "talking" dots between two idle figures in the lounge. On the white studio every effect
// is a colour ring or a soft colour wash at modest opacity: no additive glow, no neon.
//
// Everything runs on the floor's own clock (sim.t), so it pauses with the floor. Every effect comes
// from a fixed pool, so a burst of events is capped rather than queued and nothing is allocated per
// frame. Calm motion (the system setting or Dashed's own) shows a still colour pulse and nothing else.
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Color, DynamicDrawUsage, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Quaternion, RingGeometry, Vector3 } from 'three';
import { TONE_HEX, type FxEnvelope, type FxTone } from '../fx/bus.ts';
import { useFxEvent } from '../fx/motion.ts';
import { studioColor } from '../../../shared/palette.ts';
import { useTriage } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { C, disposeValues, geometries, registerCacheReset, safeHex, tintMaterial, vivid } from './assets.ts';
import { APPROVALS, DESK, WALL, type Desk } from './layout.ts';
import { makeRipples, sharedRingGeo, startRipple, stepRipples, type Ripple } from './Packets.tsx';
import type { FloorRuntime } from './runtime.ts';
import { FIG_SCALE, type FigureSim, type GestureKind } from './steering.ts';

const WAVE_BASE_R = 0.4925; // mid radius of the thin ring geometry
const JOBS = 28;
const GLOWS = 12;
const BARS = 6;
const SMALL_RINGS = 6;
const WAVE_RINGS = 10;
const MAX_PAIRS = 6;
const SCAN_PASS_S = 1.5;
const SCAN_MAX_PASSES = 8;
const SCAN_X = 5.2;
/** The wall panel leans back by this much (TaskWall's LEAN). */
const WALL_LEAN = -0.1;
const WALL_Y = 1.3;
const FAIL_GAP_S = 0.46;

type JobKind = 'ring' | 'wave' | 'glow' | 'bar' | 'gesture';

interface Job {
  active: boolean;
  at: number;
  kind: JobKind;
  agentId: string;
  gesture: GestureKind;
  x: number;
  y: number;
  z: number;
  rotY: number;
  w: number;
  h: number;
  color: Color;
  s0: number;
  s1: number;
  dur: number;
  peak: number;
  ease: number;
  billboard: boolean;
}

interface Glow {
  active: boolean;
  t0: number;
  dur: number;
  peak: number;
  grow: number;
  w: number;
  h: number;
  billboard: boolean;
  mesh: Mesh;
  mat: MeshBasicMaterial;
}

interface Scan {
  active: boolean;
  t0: number;
  endT: number;
  calm: boolean;
  /** Started by the Preview showcase, so no real triage is behind it. */
  preview: boolean;
  color: Color;
  glow: Mesh;
  glowMat: MeshBasicMaterial;
  core: Mesh;
  coreMat: MeshBasicMaterial;
}

interface Bar {
  active: boolean;
  t0: number;
  dur: number;
  agentId: string;
  top: number;
  travel: number;
  mesh: Mesh;
  mat: MeshBasicMaterial;
}

/** Stop the triage scan and hide its band. Safe when no scan is running. */
function endScan(s: Scan): void {
  s.active = false;
  s.glow.visible = false;
  s.core.visible = false;
}

/** True while any pooled floor effect is still playing (the frame governor keeps the full rate for it). */
function fxPlaying(pool: { jobs: Job[]; small: Ripple[]; waves: Ripple[]; glows: Glow[]; bars: Bar[]; scan: Scan }): boolean {
  if (pool.scan.active) return true;
  for (const j of pool.jobs) if (j.active) return true;
  for (const r of pool.small) if (r.active) return true;
  for (const r of pool.waves) if (r.active) return true;
  for (const g of pool.glows) if (g.active) return true;
  for (const b of pool.bars) if (b.active) return true;
  return false;
}

const _m = new Matrix4();
const _p = new Vector3();
const _s = new Vector3();
const _q = new Quaternion();
const _col = new Color();
const _white = new Color(1, 1, 1);

let waveGeo: RingGeometry | null = null;
registerCacheReset(() => {
  disposeValues({ waveGeo });
  waveGeo = null;
});

function newJob(): Job {
  return {
    active: false,
    at: 0,
    kind: 'ring',
    agentId: '',
    gesture: 'nod',
    x: 0,
    y: 0,
    z: 0,
    rotY: 0,
    w: 1,
    h: 1,
    color: new Color(),
    s0: 1,
    s1: 1,
    dur: 0.6,
    peak: 0.8,
    ease: 1,
    billboard: false,
  };
}

function hexOk(hex: string | undefined): string | undefined {
  return hex && /^#?[0-9a-f]{6}$/i.test(hex.trim()) ? safeHex(hex, '#ffffff') : undefined;
}

/** World-space point and yaw of a desk's monitor face (the side the figure looks at). */
function onMonitor(d: Desk, off: number, dy: number, out: { x: number; y: number; z: number }): void {
  out.x = d.monitor.x + Math.sin(d.yaw) * off;
  out.y = d.monitor.y + dy;
  out.z = d.monitor.z + Math.cos(d.yaw) * off;
}

const _at = { x: 0, y: 0, z: 0 };

export const FloorFx = memo(function FloorFx({ runtime }: { runtime: FloorRuntime }) {
  if (!waveGeo) waveGeo = new RingGeometry(0.485, 0.5, 72).rotateX(-Math.PI / 2);
  const ringGeo = sharedRingGeo();

  const pool = useMemo(() => {
    const plane = geometries().screen;
    const jobs = Array.from({ length: JOBS }, newJob);
    const small = makeRipples(SMALL_RINGS, ringGeo);
    const waves = makeRipples(WAVE_RINGS, waveGeo as RingGeometry);
    const glows: Glow[] = Array.from({ length: GLOWS }, () => {
      const mat = tintMaterial();
      const mesh = new Mesh(plane, mat);
      mesh.visible = false;
      mesh.renderOrder = 7;
      return { active: false, t0: 0, dur: 0.5, peak: 0.7, grow: 0, w: 1, h: 1, billboard: false, mesh, mat };
    });
    const bars: Bar[] = Array.from({ length: BARS }, () => {
      const mat = new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      const mesh = new Mesh(plane, mat);
      mesh.visible = false;
      mesh.renderOrder = 8;
      return { active: false, t0: 0, dur: 0.5, agentId: '', top: 0, travel: 0, mesh, mat };
    });
    // The triage scan over the task wall: a soft band with a bright core.
    const scanGlowMat = tintMaterial();
    const scanGlow = new Mesh(plane, scanGlowMat);
    const scanCoreMat = new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
    const scanCore = new Mesh(plane, scanCoreMat);
    for (const mesh of [scanGlow, scanCore]) {
      mesh.visible = false;
      mesh.renderOrder = 8;
      mesh.rotation.x = WALL_LEAN;
    }
    // Three small ink dots between two chatting figures.
    const dotMat = new MeshBasicMaterial({ color: C.ink2 });
    const dots = new InstancedMesh(geometries().sphere, dotMat, MAX_PAIRS * 3);
    dots.instanceMatrix.setUsage(DynamicDrawUsage);
    dots.frustumCulled = false;
    dots.count = 0;
    dots.renderOrder = 7;
    return {
      jobs,
      small,
      waves,
      glows,
      bars,
      scan: { active: false, t0: 0, endT: 0, calm: false, preview: false, color: new Color(), glow: scanGlow, glowMat: scanGlowMat, core: scanCore, coreMat: scanCoreMat },
      dots,
      dotMat,
    };
  }, [ringGeo]);

  useLayoutEffect(
    () => () => {
      for (const r of [...pool.small, ...pool.waves]) r.mat.dispose();
      for (const g of pool.glows) g.mat.dispose();
      for (const b of pool.bars) b.mat.dispose();
      pool.scan.glowMat.dispose();
      pool.scan.coreMat.dispose();
      pool.dots.dispose();
      pool.dotMat.dispose();
    },
    [pool],
  );

  const lastFrame = useRef(0);

  // ---------------------------------------------------------------- scheduling

  const schedule = (at: number, kind: JobKind, init: (j: Job) => void): void => {
    const j = pool.jobs.find((x) => !x.active);
    if (!j) return; // capped: extra effects are dropped, never queued
    j.active = true;
    j.at = at;
    j.kind = kind;
    j.agentId = '';
    j.billboard = false;
    j.rotY = 0;
    j.w = 1;
    j.h = 1;
    j.s0 = 1;
    j.s1 = 1;
    j.dur = 0.6;
    j.peak = 0.8;
    j.ease = 1;
    init(j);
  };

  const toneColor = (tone: FxTone | undefined, hex: string | undefined, out: Color): Color => vivid(hexOk(hex) ?? TONE_HEX[tone ?? 'accent'], 1, out);

  const ringAt = (t: number, delay: number, x: number, y: number, z: number, color: Color, o: { wave?: boolean; r0: number; r1: number; dur: number; peak: number; ease: number }, calm: boolean): void => {
    schedule(t + delay, o.wave ? 'wave' : 'ring', (j) => {
      j.x = x;
      j.y = y;
      j.z = z;
      j.color.copy(color);
      const base = o.wave ? WAVE_BASE_R : 0.195;
      j.s0 = o.r0 / base;
      j.s1 = o.r1 / base;
      j.dur = calm ? Math.min(o.dur, 0.7) : o.dur;
      j.peak = o.peak;
      j.ease = o.ease;
    });
  };

  const glowAt = (t: number, delay: number, x: number, y: number, z: number, rotY: number, w: number, h: number, color: Color, o: { dur: number; peak: number; grow: number; billboard?: boolean }): void => {
    schedule(t + delay, 'glow', (j) => {
      j.x = x;
      j.y = y;
      j.z = z;
      j.rotY = rotY;
      j.w = w;
      j.h = h;
      j.color.copy(color);
      j.dur = o.dur;
      j.peak = o.peak;
      j.s0 = o.grow;
      j.billboard = Boolean(o.billboard);
    });
  };

  const monitorGlow = (t: number, delay: number, d: Desk, color: Color, calm: boolean): void => {
    if (!d.furnished) return;
    onMonitor(d, 0.045, 0, _at);
    glowAt(t, delay, _at.x, _at.y, _at.z, d.yaw, d.monitorW + 0.5, DESK.monitorH + 0.5, color, { dur: 0.55, peak: 0.45, grow: calm ? 0 : 0.25 });
  };

  const gesture = (id: string | undefined, kind: GestureKind): void => {
    if (!id || runtime.reducedMotion) return;
    runtime.sim?.playGesture(id, kind);
  };

  const settledAtDesk = (f: FigureSim | undefined): boolean => !!f && f.arrived && f.goal === 'desk';

  // ---------------------------------------------------------------- the bus

  useFxEvent((env: FxEnvelope) => {
    const sim = runtime.sim;
    const layout = runtime.layout;
    if (!sim || !layout) return;
    // The floor is not drawing (hidden, scrolled away): nothing to show, and nothing to pile up.
    if (performance.now() - lastFrame.current > 600) return;
    const t = sim.t;
    const calm = runtime.reducedMotion;
    const e = env.event;
    // Whatever this event starts, the frame governor keeps the full rate until the next frame has looked.
    sim.activity.fx = true;
    switch (e.type) {
      case 'relay.landed': {
        const f = sim.byId.get(e.agentId);
        if (!f) return;
        toneColor(e.tone, e.color, _col);
        ringAt(t, 0, f.x, f.y + 0.115, f.z, _col, calm ? { r0: 0.31, r1: 0.31, dur: 0.6, peak: 0.85, ease: 1 } : { r0: 0.23, r1: 1.05, dur: 0.7, peak: 0.85, ease: 1.6 }, calm);
        if (!calm) schedule(t + 0.05, 'gesture', (j) => ((j.agentId = e.agentId), (j.gesture = 'nod')));
        return;
      }
      case 'request.arrived': {
        // The packet (2D layer) lands on this figure about 0.7 s from now; the monitor wakes as it does, in the agent's own colour.
        const d = layout.deskByAgent.get(e.agentId);
        if (!d || !d.furnished) return;
        toneColor('accent', studioColor(useDashed.getState().agents.find((a) => a.id === e.agentId)?.color), _col);
        monitorGlow(t, calm ? 0 : 0.7, d, _col, calm);
        return;
      }
      case 'need.decided': {
        if (e.outcome === 'allowed') gesture(e.agentId, 'nod');
        else if (e.outcome === 'denied') gesture(e.agentId, 'shrug');
        return;
      }
      case 'task.assigned':
        gesture(e.agentId, 'glance');
        return;
      case 'run.done': {
        const d = layout.deskByAgent.get(e.agentId);
        const f = sim.byId.get(e.agentId);
        if (!d || !f) return;
        vivid(TONE_HEX.mint, 1, _col);
        const y = d.floorY + 0.115;
        if (calm) {
          ringAt(t, 0, d.x, y, d.z, _col, { r0: 0.45, r1: 0.45, dur: 0.6, peak: 0.85, ease: 1 }, true);
          monitorGlow(t, 0, d, _col, true);
          return;
        }
        ringAt(t, 0, d.x, y, d.z, _col, { wave: true, r0: 0.45, r1: 3.2, dur: 1.15, peak: 0.8, ease: 2.2 }, false);
        ringAt(t, 0.18, d.x, y, d.z, _col, { wave: true, r0: 0.3, r1: 2.4, dur: 0.95, peak: 0.5, ease: 2.2 }, false);
        monitorGlow(t, 0, d, _col, false);
        if (settledAtDesk(f)) gesture(e.agentId, 'cheer');
        return;
      }
      case 'run.failed': {
        const d = layout.deskByAgent.get(e.agentId);
        const f = sim.byId.get(e.agentId);
        if (!d || !f) return;
        // Two coral pulses, never faster than a pulse every 0.46 s, and not again while they play.
        if (t - f.lastFxAt < FAIL_GAP_S * 2) return;
        f.lastFxAt = t;
        vivid(TONE_HEX.coral, 1, _col);
        monitorGlow(t, 0, d, _col, calm);
        if (!calm) {
          monitorGlow(t, FAIL_GAP_S, d, _col, false);
          if (settledAtDesk(f)) gesture(e.agentId, 'concern');
        }
        return;
      }
      case 'needs.cleared': {
        vivid(TONE_HEX.mint, 1, _col);
        const y = 0.115;
        glowAt(t, 0, APPROVALS.x, APPROVALS.orbY, APPROVALS.z, 0, 1.7, 1.7, _col, { dur: 0.9, peak: 0.5, grow: calm ? 0 : 1.1, billboard: true });
        if (calm) return;
        ringAt(t, 0, APPROVALS.x, y, APPROVALS.z, _col, { wave: true, r0: 0.9, r1: 11.5, dur: 1.7, peak: 0.6, ease: 1.8 }, false);
        ringAt(t, 0.3, APPROVALS.x, y, APPROVALS.z, _col, { wave: true, r0: 0.9, r1: 8.5, dur: 1.4, peak: 0.4, ease: 1.8 }, false);
        return;
      }
      case 'triage.started': {
        const s = pool.scan;
        if (s.active) return;
        s.active = true;
        s.t0 = t;
        s.calm = calm;
        s.preview = env.preview;
        s.endT = calm ? t + 0.8 : t + SCAN_PASS_S * SCAN_MAX_PASSES;
        vivid(TONE_HEX.accent, 1, s.color);
        s.glowMat.color.copy(s.color);
        s.coreMat.color.copy(s.color);
        return;
      }
      case 'triage.done': {
        const s = pool.scan;
        if (!s.active || s.calm) return;
        // Finish the pass that is under way, then stop.
        const passes = Math.max(1, Math.ceil((t - s.t0) / SCAN_PASS_S));
        s.endT = Math.min(s.endT, s.t0 + passes * SCAN_PASS_S);
        return;
      }
      case 'triage.failed': {
        // Triage ended without a briefing (or the Preview was stopped): end the scan now.
        endScan(pool.scan);
        return;
      }
      case 'run.step': {
        if (calm) return;
        const d = layout.deskByAgent.get(e.agentId);
        const f = sim.byId.get(e.agentId);
        if (!d || !f || !d.furnished) return;
        if (pool.bars.some((b) => b.active && b.agentId === e.agentId)) return;
        const b = pool.bars.find((x) => !x.active);
        if (!b) return;
        const inset = 0.07;
        const travel = DESK.monitorH - inset;
        onMonitor(d, 0.04, travel / 2, _at);
        b.active = true;
        b.t0 = t;
        b.dur = 0.5;
        b.agentId = e.agentId;
        b.top = _at.y;
        b.travel = travel;
        b.mesh.position.set(_at.x, _at.y, _at.z);
        b.mesh.rotation.set(0, d.yaw, 0);
        b.mesh.scale.set(d.monitorW - 0.1, 0.04, 1);
        vivid(f.color, 1, _col).lerp(_white, 0.35);
        b.mat.color.copy(_col);
        b.mesh.visible = true;
        return;
      }
      default:
        return;
    }
  });

  // ---------------------------------------------------------------- the frame

  useFrame((state) => {
    lastFrame.current = performance.now();
    const sim = runtime.sim;
    if (!sim) return;
    const t = sim.t;
    const calm = runtime.reducedMotion;

    // Jobs whose time has come.
    for (let i = 0; i < pool.jobs.length; i++) {
      const j = pool.jobs[i];
      if (!j.active || t < j.at) continue;
      j.active = false;
      switch (j.kind) {
        case 'ring':
          startRipple(pool.small, t, j.x, j.y, j.z, j.color, { s0: j.s0, s1: j.s1, dur: j.dur, peak: j.peak, ease: j.ease });
          break;
        case 'wave':
          startRipple(pool.waves, t, j.x, j.y, j.z, j.color, { s0: j.s0, s1: j.s1, dur: j.dur, peak: j.peak, ease: j.ease });
          break;
        case 'gesture':
          sim.playGesture(j.agentId, j.gesture);
          break;
        case 'glow': {
          let g = pool.glows[0];
          for (let k = 0; k < pool.glows.length; k++) {
            const c = pool.glows[k];
            if (!c.active) {
              g = c;
              break;
            }
            if (c.t0 < g.t0) g = c;
          }
          g.active = true;
          g.t0 = t;
          g.dur = j.dur;
          g.peak = j.peak;
          g.grow = j.s0;
          g.w = j.w;
          g.h = j.h;
          g.billboard = j.billboard;
          g.mat.color.copy(j.color);
          g.mesh.position.set(j.x, j.y, j.z);
          if (!j.billboard) g.mesh.rotation.set(0, j.rotY, 0);
          g.mesh.scale.set(j.w, j.h, 1);
          g.mesh.visible = true;
          break;
        }
        default:
          break;
      }
    }

    stepRipples(pool.small, t, calm);
    stepRipples(pool.waves, t, calm);

    for (let i = 0; i < pool.glows.length; i++) {
      const g = pool.glows[i];
      if (!g.active) continue;
      const v = (t - g.t0) / g.dur;
      if (v >= 1) {
        g.active = false;
        g.mesh.visible = false;
        continue;
      }
      const env = v < 0.15 ? Math.max(0, v) / 0.15 : 1 - (v - 0.15) / 0.85;
      g.mat.opacity = g.peak * env * env;
      const k = 1 + g.grow * (1 - (1 - Math.max(0, v)) * (1 - Math.max(0, v)));
      g.mesh.scale.set(g.w * k, g.h * k, 1);
      if (g.billboard) g.mesh.quaternion.copy(state.camera.quaternion);
    }

    for (let i = 0; i < pool.bars.length; i++) {
      const b = pool.bars[i];
      if (!b.active) continue;
      const v = (t - b.t0) / b.dur;
      if (v >= 1) {
        b.active = false;
        b.mesh.visible = false;
        continue;
      }
      b.mesh.position.y = b.top - b.travel * Math.max(0, v);
      b.mat.opacity = 0.9 * Math.sin(Math.PI * Math.max(0, v));
    }

    // A scan with no triage behind it (its end event was dropped, or Preview was stopped) ends now.
    const sc = pool.scan;
    if (sc.active && !sc.preview && !useTriage.getState().running) endScan(sc);

    // The triage scan over the task wall.
    if (sc.active) {
      if (t >= sc.endT) {
        endScan(sc);
      } else if (sc.calm) {
        const v = Math.min(1, (t - sc.t0) / 0.8);
        const o = Math.sin(Math.PI * v);
        sc.glow.position.set(0, WALL_Y, WALL.z + 0.02);
        sc.glow.scale.set(9, 2.6, 1);
        sc.glowMat.opacity = 0.5 * o;
        sc.glow.visible = true;
        sc.core.visible = false;
      } else {
        const u = (t - sc.t0) / SCAN_PASS_S;
        const pass = Math.floor(u);
        const frac = u - pass;
        const e = frac * frac * (3 - 2 * frac);
        const x = (pass % 2 === 0 ? -SCAN_X + 2 * SCAN_X * e : SCAN_X - 2 * SCAN_X * e);
        const o = Math.pow(Math.sin(Math.PI * frac), 0.7);
        // World position of a point on the leaning panel: height WALL_Y along the lean, a little in front.
        const cl = Math.cos(WALL_LEAN);
        const sl = Math.sin(WALL_LEAN);
        const h = WALL_Y - WALL.baseY;
        const zl = 0.075;
        const yw = WALL.baseY + h * cl - zl * sl;
        const zw = WALL.z + h * sl + zl * cl;
        sc.glow.position.set(x, yw, zw);
        sc.glow.scale.set(1.1, 2.7, 1);
        sc.glowMat.opacity = 0.7 * o;
        sc.core.position.set(x, yw, zw + 0.004);
        sc.core.scale.set(0.045, 2.5, 1);
        sc.coreMat.opacity = 0.95 * o;
        sc.glow.visible = true;
        sc.core.visible = true;
      }
    }

    // Idle chat: three dots between two figures, each pulsing in turn.
    const figs = sim.figures;
    let pairs = 0;
    for (let i = 0; i < figs.length && pairs < MAX_PAIRS; i++) {
      const f = figs[i];
      const o = f.chatPartner;
      if (!o || f.index >= o.index) continue;
      const fade = Math.max(0, Math.min(1, (t - f.chatT0) / 0.4, (f.chatUntil - t) / 0.4));
      if (fade <= 0) continue;
      const ax = o.x - f.x;
      const az = o.z - f.z;
      const len = Math.hypot(ax, az) || 1;
      const ux = ax / len;
      const uz = az / len;
      const cx = (f.x + o.x) / 2;
      const cz = (f.z + o.z) / 2;
      const cy = (f.y + o.y) / 2 + 0.96 * FIG_SCALE;
      for (let d = 0; d < 3; d++) {
        const phase = Math.sin(t * 5.2 - d * 1.15);
        const pulse = calm ? 0.8 : 0.55 + 0.45 * Math.max(0, phase);
        const size = 0.04 * fade * pulse;
        const off = (d - 1) * 0.12;
        _m.compose(_p.set(cx + ux * off, cy + (calm ? 0 : 0.02 * Math.max(0, phase)), cz + uz * off), _q.identity(), _s.setScalar(size));
        pool.dots.setMatrixAt(pairs * 3 + d, _m);
      }
      pairs++;
    }
    pool.dots.count = pairs * 3;
    pool.dots.visible = pairs > 0;
    if (pairs > 0) pool.dots.instanceMatrix.needsUpdate = true;

    sim.activity.fx = fxPlaying(pool);
  }, -2);

  return (
    <group>
      {pool.small.map((r: Ripple, i) => (
        <primitive key={`s${i}`} object={r.mesh} />
      ))}
      {pool.waves.map((r: Ripple, i) => (
        <primitive key={`w${i}`} object={r.mesh} />
      ))}
      {pool.glows.map((g, i) => (
        <primitive key={`g${i}`} object={g.mesh} />
      ))}
      {pool.bars.map((b, i) => (
        <primitive key={`b${i}`} object={b.mesh} />
      ))}
      <primitive object={pool.scan.glow} />
      <primitive object={pool.scan.core} />
      <primitive object={pool.dots} />
    </group>
  );
});
