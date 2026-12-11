// Handover packets: for each handover in the store, a small glossy sphere in the receiving agent's colour
// flies from the source desk monitor to the target desk on a raised arc (1.1 s, ease in-out), trailing
// smaller beads, with a soft ink shadow following it on the deck, and a ripple spreads on the target desk
// when it lands. Pooled: nothing is created per packet.
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  Color,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  RingGeometry,
  Vector3,
  type BufferGeometry,
} from 'three';
import { useDashed, type Handover } from '../store.ts';
import { C, disposeValues, geometries, registerCacheReset, vivid } from './assets.ts';
import type { FloorLayout } from './layout.ts';
import type { FloorRuntime } from './runtime.ts';
import { isQuietHandover } from './steering.ts';
import { blobTexture } from './textures.ts';

const MAX = 8;
const GHOSTS = 6;
const FLIGHT_S = 1.1;
const RIPPLE_S = 0.6;
const PEAK = 2.4;

interface Packet {
  active: boolean;
  t0: number;
  from: Vector3;
  to: Vector3;
  ctrl: Vector3;
  color: Color;
  halo: Mesh;
  haloMat: MeshBasicMaterial;
  /** The agent the packet flies to (it talks when the packet lands). */
  receiver: string;
}

export interface Ripple {
  active: boolean;
  t0: number;
  mesh: Mesh;
  mat: MeshBasicMaterial;
  /** Start and end scale, how long it lasts, its peak opacity and how sharply it eases out (1 = linear). */
  s0: number;
  s1: number;
  dur: number;
  peak: number;
  ease: number;
}

const _m = new Matrix4();
const _p = new Vector3();
const _s = new Vector3();
const _q = new Quaternion();
const _c = new Color();
const _white = new Color(1, 1, 1);

const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);

function bezier(p: Packet, u: number, out: Vector3): Vector3 {
  const a = (1 - u) * (1 - u);
  const b = 2 * (1 - u) * u;
  const c = u * u;
  return out.set(a * p.from.x + b * p.ctrl.x + c * p.to.x, a * p.from.y + b * p.ctrl.y + c * p.to.y, a * p.from.z + b * p.ctrl.z + c * p.to.z);
}

export interface RippleOpts {
  /** Seconds; default 0.6. */
  dur?: number;
  /** Scale at the start and the end; default 1 to 4.2. */
  s0?: number;
  s1?: number;
  peak?: number;
  ease?: number;
}

/**
 * Start a flat ring on the floor. Takes a free slot, else the oldest one, so a burst never queues
 * and never allocates.
 */
export function startRipple(ripples: Ripple[], t: number, x: number, y: number, z: number, color: Color, opts: RippleOpts = {}): void {
  let r = ripples[0];
  for (let j = 0; j < ripples.length; j++) {
    const c = ripples[j];
    if (!c.active) {
      r = c;
      break;
    }
    if (c.t0 < r.t0) r = c;
  }
  r.active = true;
  r.t0 = t;
  r.s0 = opts.s0 ?? 1;
  r.s1 = opts.s1 ?? 4.2;
  r.dur = opts.dur ?? RIPPLE_S;
  r.peak = opts.peak ?? 0.85;
  r.ease = opts.ease ?? 1;
  r.mesh.position.set(x, y - 0.095, z);
  r.mesh.scale.setScalar(r.s0);
  r.mat.color.copy(color);
  r.mesh.visible = true;
}

/** Make a pool of ring ripples that share one geometry. */
export function makeRipples(n: number, geo: BufferGeometry): Ripple[] {
  return Array.from({ length: n }, () => {
    const rmat = new MeshBasicMaterial({ color: '#ffffff', transparent: true, depthWrite: false, toneMapped: false, opacity: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const mesh = new Mesh(geo, rmat);
    mesh.visible = false;
    mesh.renderOrder = 6;
    return { active: false, t0: 0, mesh, mat: rmat, s0: 1, s1: 4.2, dur: RIPPLE_S, peak: 0.85, ease: 1 };
  });
}

/** Advance a ripple pool to time t. With calm motion a ring holds still at s1 and only fades. */
export function stepRipples(ripples: readonly Ripple[], t: number, calm: boolean): void {
  for (let i = 0; i < ripples.length; i++) {
    const r = ripples[i];
    if (!r.active) continue;
    const v = (t - r.t0) / r.dur;
    if (v >= 1) {
      r.active = false;
      r.mesh.visible = false;
      continue;
    }
    const e = v <= 0 ? 0 : 1 - Math.pow(1 - v, r.ease);
    r.mesh.scale.setScalar(calm ? r.s1 : r.s0 + (r.s1 - r.s0) * e);
    r.mat.opacity = r.peak * (1 - Math.max(0, v)) * (1 - Math.max(0, v));
  }
}

let ringGeo: RingGeometry | null = null;
registerCacheReset(() => {
  disposeValues({ ringGeo });
  ringGeo = null;
});

/** The shared ring (handover ripples). */
export function sharedRingGeo(): RingGeometry {
  if (!ringGeo) ringGeo = new RingGeometry(0.17, 0.22, 48).rotateX(-Math.PI / 2);
  return ringGeo;
}

export const Packets = memo(function Packets({
  runtime,
  layout,
  handovers,
  colors,
}: {
  runtime: FloorRuntime;
  layout: FloorLayout;
  handovers: Handover[];
  colors: ReadonlyMap<string, string>;
}) {
  const ringShared = sharedRingGeo();
  const pool = useMemo(() => {
    // Saturated agent-colour cores (exact colour, no glow on white).
    const mat = new MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
    const spheres = new InstancedMesh(geometries().sphere, mat, MAX * (GHOSTS + 1));
    spheres.instanceMatrix.setUsage(DynamicDrawUsage);
    spheres.instanceColor = new InstancedBufferAttribute(new Float32Array(MAX * (GHOSTS + 1) * 3), 3);
    spheres.instanceColor.setUsage(DynamicDrawUsage);
    spheres.frustumCulled = false;
    spheres.count = 0;
    spheres.renderOrder = 6;
    const packets: Packet[] = Array.from({ length: MAX }, () => {
      // The packet's soft shadow on the deck below it (ink, fading as the packet rises).
      const haloMat = new MeshBasicMaterial({ map: blobTexture(), color: C.shadow, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      const halo = new Mesh(geometries().plane, haloMat);
      halo.visible = false;
      halo.renderOrder = 2;
      return { active: false, t0: 0, from: new Vector3(), to: new Vector3(), ctrl: new Vector3(), color: new Color(), halo, haloMat, receiver: '' };
    });
    const ripples = makeRipples(6, ringShared);
    return { mat, spheres, packets, ripples };
  }, [ringShared]);
  useLayoutEffect(
    () => () => {
      pool.spheres.dispose();
      pool.mat.dispose();
      for (const p of pool.packets) p.haloMat.dispose();
      for (const r of pool.ripples) r.mat.dispose();
    },
    [pool],
  );

  // When the connection comes back the server replays what was missed, and each replayed handover is
  // stamped with its receive time. Remember when that happened so those are not flown as live work.
  const reconnectedAt = useRef(0);
  useEffect(
    () =>
      useDashed.subscribe((s, prev) => {
        if (s.connected && !prev.connected) reconnectedAt.current = Date.now();
      }),
    [],
  );

  // Launch a packet for each new handover (ignoring old ones replayed on mount or after a reconnect).
  const launched = useRef(new Set<string>());
  useEffect(() => {
    const now = Date.now();
    for (const h of handovers) {
      if (launched.current.has(h.id)) continue;
      launched.current.add(h.id);
      if (now - h.at > 4000) continue;
      if (isQuietHandover(h.at, reconnectedAt.current)) continue;
      const target = layout.deskByAgent.get(h.to);
      if (!target) continue;
      const source = layout.deskByAgent.get(h.from) ?? layout.chiefDesk;
      // The sender says a word as it hands over; the receiver answers when the packet lands (FloorSim.talk).
      runtime.sim?.talk(source.agentId || h.from, 2.2);
      const slot = pool.packets.find((p) => !p.active) ?? pool.packets.reduce((a, b) => (a.t0 <= b.t0 ? a : b));
      slot.receiver = h.to;
      slot.active = true;
      if (runtime.sim) runtime.sim.activity.packets = true;
      slot.t0 = runtime.sim?.t ?? 0;
      slot.from.set(source.monitor.x, source.monitor.y, source.monitor.z);
      slot.to.set(target.top.x, target.top.y + 0.1, target.top.z);
      if (runtime.reducedMotion) {
        // Calm motion: no flight, just a brief ripple where the handover lands.
        slot.active = false;
        slot.halo.visible = false;
        vivid(colors.get(h.to) ?? C.accent, 1, slot.color);
        startRipple(pool.ripples, runtime.sim?.t ?? 0, target.top.x, target.top.y + 0.1, target.top.z, slot.color, { s0: 1.6, s1: 1.6 });
        continue;
      }
      const peak = Math.max(slot.from.y, slot.to.y) + PEAK;
      slot.ctrl.set((slot.from.x + slot.to.x) / 2, 2 * peak - (slot.from.y + slot.to.y) / 2, (slot.from.z + slot.to.z) / 2);
      vivid(colors.get(h.to) ?? C.accent, 1, slot.color);
    }
    if (launched.current.size > 400) {
      const keep = new Set(handovers.map((h) => h.id));
      for (const id of launched.current) if (!keep.has(id)) launched.current.delete(id);
    }
  }, [handovers, layout, colors, pool, runtime]);

  useFrame(() => {
    const t = runtime.sim?.t ?? 0;
    let n = 0;
    for (let i = 0; i < pool.packets.length; i++) {
      const p = pool.packets[i];
      if (!p.active) continue;
      const u = (t - p.t0) / FLIGHT_S;
      if (u >= 1) {
        p.active = false;
        p.halo.visible = false;
        startRipple(pool.ripples, t, p.to.x, p.to.y, p.to.z, p.color);
        if (p.receiver) runtime.sim?.talk(p.receiver, 2.4);
        continue;
      }
      for (let g = 0; g <= GHOSTS; g++) {
        const ug = Math.max(0, u - g * 0.035);
        bezier(p, ease(ug), _p);
        if (g === 0) {
          // The shadow sits on the deck under the packet, softer and wider the higher it flies.
          const lift = Math.max(0, _p.y - p.to.y);
          p.halo.position.set(_p.x, 0.006, _p.z);
          p.halo.scale.setScalar(0.32 + lift * 0.14);
          p.halo.visible = true;
          p.haloMat.opacity = 0.22 * Math.min(1, u * 6) * Math.min(1, (1 - u) * 6 + 0.4) / (1 + lift * 0.5);
        }
        // The head is the agent's colour; beads shrink and lighten behind it.
        const size = g === 0 ? 0.1 : 0.075 * Math.pow(0.8, g);
        _m.compose(_p, _q.identity(), _s.setScalar(size));
        pool.spheres.setMatrixAt(n, _m);
        if (g === 0) _c.copy(p.color);
        else _c.copy(p.color).lerp(_white, 0.1 * g);
        pool.spheres.setColorAt(n, _c);
        n++;
      }
    }
    pool.spheres.count = n;
    pool.spheres.visible = n > 0;
    if (n > 0) {
      pool.spheres.instanceMatrix.needsUpdate = true;
      if (pool.spheres.instanceColor) pool.spheres.instanceColor.needsUpdate = true;
    }
    stepRipples(pool.ripples, t, runtime.reducedMotion);
    if (runtime.sim) {
      let playing = n > 0;
      for (let i = 0; !playing && i < pool.ripples.length; i++) playing = pool.ripples[i].active;
      runtime.sim.activity.packets = playing;
    }
  }, -2);

  return (
    <group>
      <primitive object={pool.spheres} />
      {pool.packets.map((p, i) => (
        <primitive key={`h${i}`} object={p.halo} />
      ))}
      {pool.ripples.map((r, i) => (
        <primitive key={`r${i}`} object={r.mesh} />
      ))}
    </group>
  );
});
