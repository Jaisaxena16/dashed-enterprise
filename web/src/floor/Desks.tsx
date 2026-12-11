// The workstations: an oak top on a white frame with
// a cable tray, one or two graphite monitors on an arm whose screens light in the agent's colour while it works,
// a keyboard, a mouse, a mug or a notebook in the agent's colour, a desk plant on some, and an office chair at
// every desk whose seat is where the Sitting clips put the figure. Ring lights hang over each arc of desks and
// pool soft light on the carpet. All the furniture is merged by finish (kit.ts) and rebuilt only when the roster
// changes; the screens and their colour cast on the floor are one instanced draw each, recoloured every frame.
import { memo, useLayoutEffect, useMemo } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import {
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  Quaternion,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { C, disposeValues, geometries, materials, registerCacheReset, vivid } from './assets.ts';
import { chair, deskPlant, FINISHES, GeoBag, mug, OFFICE, officeMaterials, shape, xf, type Finish } from './kit.ts';
import { ARC_CENTRE, DAIS, DESK, type Desk, type FloorLayout } from './layout.ts';
import type { FloorRuntime } from './runtime.ts';
import { glowTexture, scanlineTexture } from './textures.ts';
import type { FigureAgent } from './Figures.tsx';

const _m = new Matrix4();
const _p = new Vector3();
const _s = new Vector3();
const _q = new Quaternion();
const _up = new Vector3(0, 1, 0);
const _col = new Color();
const _pose = { x: 0, z: 0, yaw: 0 };
const _tgt = new Color();
const AMBER_V = vivid(C.amber, 1);
const MINT_V = vivid(C.mint, 1);
const CORAL_V = vivid(C.coral, 1);
// Standby glass: a pale, lit screen (never a dead black rectangle), faintly tinted by its agent.
const IDLE_GLASS = new Color('#E9ECF1');
/** The floor colour a spill fades into (pale oak and carpet both read as this warm white). */
const FLOOR_TONE = new Color('#EFE9DF');
/** Ring lights over the desk arcs: height and how far past the end desks they run. */
const ARC_LIGHT = { y: 2.62, overrun: 0.07 } as const;

/** out = T(desk) * R_y(yaw) * T(local) * S(scale) */
function deskMatrix(d: Desk, lx: number, ly: number, lz: number, sx: number, sy: number, sz: number, out: Matrix4): Matrix4 {
  const c = Math.cos(d.yaw);
  const s = Math.sin(d.yaw);
  _p.set(d.x + lx * c + lz * s, d.floorY + ly, d.z - lx * s + lz * c);
  _q.setFromAxisAngle(_up, d.yaw);
  _s.set(sx, sy, sz);
  return out.compose(_p, _q, _s);
}

function staticMesh(geo: BufferGeometry, mat: Material, count: number, colors = false): InstancedMesh {
  const im = new InstancedMesh(geo, mat, Math.max(1, count));
  im.count = count;
  if (colors) {
    im.instanceColor = new InstancedBufferAttribute(new Float32Array(Math.max(1, count) * 3).fill(1), 3);
    im.instanceColor.setUsage(DynamicDrawUsage);
  }
  return im;
}

/** One monitor on a desk, in desk-local coordinates (x across, z toward the chair). */
export interface MonitorSpot {
  x: number;
  z: number;
  yaw: number;
  w: number;
}

/** Where the monitors stand: one centred, or two angled in toward the chair, each DESK.monitorW wide. */
export function monitorsFor(d: Pick<Desk, 'dual' | 'monitorW'>): MonitorSpot[] {
  if (!d.dual) return [{ x: 0, z: DESK.monitorBack, yaw: 0, w: d.monitorW }];
  const w = (d.monitorW - 0.04) / 2;
  const off = w / 2 + 0.02;
  return [
    { x: -off, z: DESK.monitorBack + 0.035, yaw: 0.2, w },
    { x: off, z: DESK.monitorBack + 0.035, yaw: -0.2, w },
  ];
}

/** Everything static on one workstation and its chair, into the bag (desk frame: +z toward the chair). */
function workstation(bag: GeoBag, d: Desk, accent: string): void {
  const w = d.width;
  const top = DESK.topY;
  const under = top - DESK.t;
  bag.push(xf(d.x, d.floorY, d.z, d.yaw));
  bag.add('satin', shape.rbox(w, DESK.t, DESK.d, 0.012, 2), xf(0, top - DESK.t / 2, 0), OFFICE.oak);
  // White frame: two legs with feet and top rails, a crossbar, and a cable tray under the back edge.
  for (const sx of [-1, 1]) {
    const x = sx * (w / 2 - 0.07);
    bag.add('satin', shape.rbox(0.05, under - 0.03, 0.05, 0.01), xf(x, (under - 0.03) / 2 + 0.03, -0.02), OFFICE.white);
    bag.add('satin', shape.rbox(0.055, 0.03, DESK.d - 0.06, 0.01), xf(x, 0.015, 0), OFFICE.white);
    bag.add('satin', shape.rbox(0.045, 0.03, DESK.d - 0.12, 0.008), xf(x, under - 0.015, 0), OFFICE.white);
  }
  bag.add('satin', shape.rbox(w - 0.2, 0.05, 0.03, 0.008), xf(0, under - 0.025, -0.24), OFFICE.white);
  bag.add('metal', shape.box(w - 0.42, 0.006, 0.13), xf(0, under - 0.13, -0.24), OFFICE.alu);
  bag.add('metal', shape.box(w - 0.42, 0.06, 0.005), xf(0, under - 0.1, -0.175), OFFICE.alu);
  // Monitors on one arm post clamped to the back edge.
  const mons = monitorsFor(d);
  const my = DESK.monitorBottom + DESK.monitorH / 2;
  const postZ = -DESK.d / 2 + 0.07;
  bag.add('metal', shape.rbox(0.07, 0.03, 0.09, 0.008), xf(0, top + 0.015, postZ), OFFICE.alu);
  bag.add('metal', shape.cyl(0.016, 0.016, my - top, 12), xf(0, top + (my - top) / 2, postZ), OFFICE.alu);
  for (const mo of mons) {
    const backZ = mo.z - DESK.monitorD / 2 - 0.02;
    const dx = mo.x;
    const dz = backZ - postZ;
    const len = Math.hypot(dx, dz);
    bag.add('metal', shape.rbox(0.03, 0.026, len, 0.01), xf(dx / 2, my, postZ + dz / 2, Math.atan2(dx, dz)), OFFICE.alu);
    bag.add('gloss', shape.rbox(mo.w, DESK.monitorH, DESK.monitorD, 0.012, 2), xf(mo.x, my, mo.z, mo.yaw), OFFICE.graphite);
    bag.add('satin', shape.rbox(0.1, 0.1, 0.02, 0.01), xf(mo.x - Math.sin(mo.yaw) * 0.02, my, mo.z - Math.cos(mo.yaw) * 0.022, mo.yaw), OFFICE.graphite);
  }
  // Keyboard, mouse and a few personal things (deterministic per desk).
  const kz = DESK.keyboard;
  bag.add('gloss', shape.rbox(0.42, 0.016, 0.13, 0.006), xf(0, top + 0.008, kz), OFFICE.white);
  bag.add('satin', shape.box(0.39, 0.004, 0.1), xf(0, top + 0.017, kz - 0.005), '#E2E2DE');
  bag.add('gloss', shape.sphere(1, 16, 10), xf(0.31, top + 0.008, kz + 0.01, 0.1, 0, 0, 0.032, 0.018, 0.052), OFFICE.white);
  const i = d.index;
  bag.push(xf(-w / 2 + 0.22, top, 0.06, i * 0.9));
  mug(bag, i % 4 === 1 ? OFFICE.cushionSage : OFFICE.white);
  bag.pop();
  if (i % 2 === 0 || d.chief) {
    bag.add('satin', shape.rbox(0.155, 0.014, 0.215, 0.004), xf(w / 2 - 0.27, top + 0.007, 0.04, -0.18), accent);
    bag.add('satin', shape.box(0.15, 0.002, 0.21), xf(w / 2 - 0.27, top + 0.0145, 0.04, -0.18), OFFICE.white);
    bag.add('satin', shape.cyl(0.005, 0.005, 0.14, 8), xf(w / 2 - 0.16, top + 0.019, 0.05, -0.1, 0, Math.PI / 2), OFFICE.graphite);
  }
  if (i % 4 === 3 || d.chief) {
    bag.push(xf(w / 2 - 0.2, top, -0.24));
    deskPlant(bag, i * 3 + 1);
    bag.pop();
  }
  bag.pop();
}

/** How far an empty chair stands rolled back from its seat spot, and how far it is turned (radians). */
export const CHAIR_OUT = { back: 0.24, turn: 0.32 } as const;

/**
 * Where a desk's chair stands: rolled back and turned a little while empty, and under the figure's hips while it
 * sits (k = FigureSim.sit, which rises through Sitting_Enter and falls through Sitting_Exit). While the figure is in
 * the chair the chair takes its transform from the figure itself (feet spot and heading), so the two never drift
 * apart. Pure: tested in tests/floor-office.test.ts.
 */
export function chairPose(
  d: Pick<Desk, 'seat' | 'index'>,
  k: number,
  fig: { x: number; z: number; yaw: number } | null,
  out: { x: number; z: number; yaw: number },
): { x: number; z: number; yaw: number } {
  const turn = ((d.index % 2 === 0 ? 1 : -1) * CHAIR_OUT.turn);
  const ox = d.seat.x - Math.sin(d.seat.yaw) * CHAIR_OUT.back;
  const oz = d.seat.z - Math.cos(d.seat.yaw) * CHAIR_OUT.back;
  const oyaw = d.seat.yaw + turn;
  // In: under the hips, which Sitting_Idle_Loop puts SEAT_BACK behind the feet.
  const back = DESK.seat - DESK.stand;
  const ix = fig ? fig.x - Math.sin(fig.yaw) * back : d.seat.x;
  const iz = fig ? fig.z - Math.cos(fig.yaw) * back : d.seat.z;
  const iyaw = fig ? fig.yaw : d.seat.yaw;
  const e = k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k);
  out.x = ox + (ix - ox) * e;
  out.z = oz + (iz - oz) * e;
  let dy = iyaw - oyaw;
  while (dy > Math.PI) dy -= Math.PI * 2;
  while (dy < -Math.PI) dy += Math.PI * 2;
  out.yaw = oyaw + dy * e;
  return out;
}

/** Ring lights hanging over each arc of desks: graphite rings with a warm underside and two cables each. */
function arcLights(bag: GeoBag, desks: readonly Desk[]): void {
  const arcs = new Map<number, { min: number; max: number }[]>();
  for (const d of desks) {
    if (d.chief || !d.furnished) continue;
    const r = Math.round(Math.hypot(d.x - ARC_CENTRE.x, d.z - ARC_CENTRE.z) * 10) / 10;
    const a = Math.atan2(d.x - ARC_CENTRE.x, d.z - ARC_CENTRE.z);
    let wings = arcs.get(r);
    if (!wings) {
      wings = [
        { min: Infinity, max: -Infinity },
        { min: Infinity, max: -Infinity },
      ];
      arcs.set(r, wings);
    }
    const wing = wings[a >= 0 ? 0 : 1];
    wing.min = Math.min(wing.min, a);
    wing.max = Math.max(wing.max, a);
  }
  for (const [r, wings] of arcs) {
    for (const wing of wings) {
      if (!Number.isFinite(wing.min)) continue;
      const a0 = wing.min - ARC_LIGHT.overrun;
      const a1 = wing.max + ARC_LIGHT.overrun;
      // TorusGeometry draws its arc from +x counter-clockwise in xy; lying flat and turned so it spans a0..a1.
      const len = a1 - a0;
      const phi = a1 - Math.PI / 2;
      bag.add('satin', shape.torus(r, 0.02, len, 72, 8), xf(ARC_CENTRE.x, ARC_LIGHT.y, ARC_CENTRE.z, phi, Math.PI / 2), OFFICE.white);
      bag.add('glow', shape.torus(r, 0.011, len, 72, 6), xf(ARC_CENTRE.x, ARC_LIGHT.y - 0.015, ARC_CENTRE.z, phi, Math.PI / 2), '#FFF3DC');
      for (const a of [a0 + 0.04, a1 - 0.04]) {
        const h = 3.3 - ARC_LIGHT.y;
        bag.add('satin', shape.cyl(0.0025, 0.0025, h, 6), xf(ARC_CENTRE.x + Math.sin(a) * r, ARC_LIGHT.y + h / 2, ARC_CENTRE.z + Math.cos(a) * r), OFFICE.cable);
      }
    }
  }
}

let chairGeos: Map<Finish, BufferGeometry> | null = null;
/** The office chair, merged by finish once and drawn instanced (one draw per finish for every chair). */
function chairGeometries(): Map<Finish, BufferGeometry> {
  if (!chairGeos) {
    const bag = new GeoBag();
    chair(bag);
    chairGeos = bag.build();
  }
  return chairGeos;
}

let daisGeo: BufferGeometry | null = null;
let daisRimGeo: BufferGeometry | null = null;
let screenMat: MeshBasicMaterial | null = null;
let spillMat: MeshBasicMaterial | null = null;
let poolMat: MeshBasicMaterial | null = null;
registerCacheReset(() => {
  if (chairGeos) for (const g of chairGeos.values()) g.dispose();
  chairGeos = null;
  disposeValues({ daisGeo, daisRimGeo, screenMat, spillMat, poolMat });
  daisGeo = daisRimGeo = null;
  screenMat = spillMat = poolMat = null;
});

const ChiefDais = memo(function ChiefDais() {
  if (!daisGeo) daisGeo = new CylinderGeometry(DAIS.r, DAIS.r + 0.03, DAIS.h, 72);
  if (!daisRimGeo) daisRimGeo = new TorusGeometry(DAIS.r - 0.015, 0.014, 6, 120).rotateX(Math.PI / 2);
  const m = materials();
  return (
    <group position={[DAIS.x, 0, DAIS.z]}>
      <mesh geometry={daisGeo} material={m.pearl} position={[0, DAIS.h / 2, 0]} />
      <mesh geometry={daisRimGeo} material={m.tealGlow} position={[0, DAIS.h + 0.002, 0]} />
    </group>
  );
});

interface Screen {
  desk: number;
  phase: number;
}

export const Desks = memo(function Desks({ runtime, layout, agents }: { runtime: FloorRuntime; layout: FloorLayout; agents: FigureAgent[] }) {
  const furnished = useMemo(() => layout.desks.filter((d) => d.furnished), [layout]);
  const colorOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents) map.set(a.id, a.color);
    return map;
  }, [agents]);

  // Merged furniture: rebuilt when the desks or the agents' colours change (the notebooks carry the colour).
  const furniture = useMemo(() => {
    const bag = new GeoBag();
    for (const d of furnished) workstation(bag, d, (d.agentId && colorOf.get(d.agentId)) || C.ink4);
    arcLights(bag, furnished);
    return bag.build();
  }, [furnished, colorOf]);
  useLayoutEffect(
    () => () => {
      for (const g of furniture.values()) g.dispose();
    },
    [furniture],
  );

  const built = useMemo(() => {
    const g = geometries();
    const m = materials();
    const n = furnished.length;
    if (!screenMat) screenMat = new MeshBasicMaterial({ map: scanlineTexture(), toneMapped: false });
    if (!spillMat) spillMat = new MeshBasicMaterial({ map: glowTexture(), transparent: true, opacity: 0.42, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    if (!poolMat) poolMat = new MeshBasicMaterial({ map: glowTexture(), color: '#FFF4DE', transparent: true, opacity: 0.32, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const list: Screen[] = [];
    const mats: Matrix4[] = [];
    const my = DESK.monitorBottom + DESK.monitorH / 2;
    furnished.forEach((d, i) => {
      for (const mo of monitorsFor(d)) {
        const c = Math.cos(mo.yaw);
        const s = Math.sin(mo.yaw);
        const off = DESK.monitorD / 2 + 0.0015;
        // Desk matrix times the monitor's own turn.
        const local = new Matrix4().compose(_p.set(mo.x + s * off, my, mo.z + c * off), _q.setFromAxisAngle(_up, mo.yaw), _s.set(mo.w - 0.03, DESK.monitorH - 0.03, 1));
        mats.push(deskMatrix(d, 0, 0, 0, 1, 1, 1, new Matrix4()).multiply(local));
        list.push({ desk: i, phase: (list.length * 1.618) % 6.283 });
      }
    });
    const screens = staticMesh(g.screen, screenMat, list.length, true);
    mats.forEach((mm, k) => screens.setMatrixAt(k, mm));
    const spills = staticMesh(g.plane, spillMat, n, true);
    const pools = staticMesh(g.plane, poolMat, n);
    const blobs = staticMesh(g.plane, m.blob, n * 2);
    blobs.renderOrder = 1;
    spills.renderOrder = 2;
    pools.renderOrder = 2;
    const proxies = staticMesh(g.deskProxy, m.proxy, n);
    const om = officeMaterials();
    const chairs: InstancedMesh[] = [];
    for (const [finish, geo] of chairGeometries()) {
      const im = staticMesh(geo, om[finish] as Material, n);
      im.instanceMatrix.setUsage(DynamicDrawUsage);
      im.frustumCulled = false;
      chairs.push(im);
    }
    furnished.forEach((d, i) => {
      spills.setMatrixAt(i, deskMatrix(d, 0, 0.007, 0.5, d.width + 0.5, 1, 1.8, _m));
      pools.setMatrixAt(i, deskMatrix(d, 0, 0.0065, 0.1, 2.3, 1, 2.3, _m));
      blobs.setMatrixAt(i * 2, deskMatrix(d, 0, 0.004, -0.02, d.width + 0.55, 1, 1.2, _m));
      blobs.setMatrixAt(i * 2 + 1, deskMatrix(d, 0, 0.004, DESK.seat, 0.95, 1, 0.95, _m));
      proxies.setMatrixAt(i, deskMatrix(d, 0, 0, 0, d.width / DESK.w, 1, 1, _m));
    });
    for (const im of [screens, spills, pools, blobs, proxies]) {
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
    }
    return { screens, spills, pools, blobs, proxies, chairs, list, levels: new Float32Array(n), current: Array.from({ length: list.length }, () => IDLE_GLASS.clone()) };
  }, [furnished]);

  useLayoutEffect(() => {
    runtime.deskProxy = built.proxies;
    runtime.deskOwners = furnished.map((d) => d.agentId);
    return () => {
      if (runtime.deskProxy === built.proxies) runtime.deskProxy = null;
      for (const im of [built.screens, built.spills, built.pools, built.blobs, built.proxies, ...built.chairs]) im.dispose();
    };
  }, [built, furnished, runtime]);

  // Linear colours per desk, parsed once (never per frame).
  const tints = useMemo(
    () =>
      furnished.map((d) => {
        const hex = (d.agentId && colorOf.get(d.agentId)) || C.ink4;
        return { agent: vivid(hex, 1), idle: IDLE_GLASS.clone().lerp(new Color(hex), 0.14) };
      }),
    [furnished, colorOf],
  );

  // Screens and their colour cast on the floor follow each figure's state, in true colour (no clipping).
  useFrame((_, delta) => {
    const sim = runtime.sim;
    const t = sim?.t ?? 0;
    const k = 1 - Math.exp(-6 * Math.min(0.1, delta));
    const tex = scanlineTexture();
    if (!runtime.reducedMotion) tex.offset.y = (tex.offset.y - delta * 0.035) % 1;
    const { screens, spills, list, levels, current, chairs } = built;
    let spillOn = false;
    // Chairs: rolled back while empty, sliding in under the figure as it sits, out again as it stands.
    for (let di = 0; di < furnished.length; di++) {
      const d = furnished[di];
      const f = d.agentId ? sim?.byId.get(d.agentId) : undefined;
      const atDesk = !!f && f.goal === 'desk' && f.seat !== 'stand';
      chairPose(d, atDesk && f ? f.sit : 0, atDesk && f ? f : null, _pose);
      _q.setFromAxisAngle(_up, _pose.yaw);
      _m.compose(_p.set(_pose.x, d.floorY, _pose.z), _q, _s.set(1, 1, 1));
      for (let c = 0; c < chairs.length; c++) chairs[c].setMatrixAt(di, _m);
    }
    for (let c = 0; c < chairs.length; c++) chairs[c].instanceMatrix.needsUpdate = true;
    for (let di = 0; di < furnished.length; di++) {
      const tint = tints[di];
      const id = furnished[di].agentId;
      const f = id ? sim?.byId.get(id) : undefined;
      const state = f?.state ?? 'idle';
      const atDesk = !!f && f.arrived && (f.goal === 'desk' || f.goal === 'beside');
      let level = 0;
      switch (state) {
        case 'working':
          level = atDesk ? 0.55 : 0.2;
          _col.copy(tint.agent);
          break;
        case 'queued':
          level = 0.12;
          _col.copy(tint.agent);
          break;
        case 'needs_you':
          level = 0.22;
          _col.copy(AMBER_V);
          break;
        case 'done':
          level = 0.4;
          _col.copy(MINT_V);
          break;
        case 'error':
          level = 0.45;
          _col.copy(CORAL_V);
          break;
        default:
          _col.copy(tint.agent);
      }
      levels[di] += (level - levels[di]) * k;
      const lv = levels[di];
      if (lv > 0.01) {
        spillOn = true;
        _tgt.copy(FLOOR_TONE).lerp(_col, Math.min(1, lv * 1.2));
        spills.setColorAt(di, _tgt);
        spills.setMatrixAt(di, deskMatrix(furnished[di], 0, 0.007, 0.5, furnished[di].width + 0.5, 1, 1.8, _m));
      } else spills.setMatrixAt(di, _m.makeScale(0, 0, 0));
    }
    for (let si = 0; si < list.length; si++) {
      const sc = list[si];
      const tint = tints[sc.desk];
      const id = furnished[sc.desk].agentId;
      const f = id ? sim?.byId.get(id) : undefined;
      const state = f?.state ?? 'idle';
      const atDesk = !!f && f.arrived && (f.goal === 'desk' || f.goal === 'beside');
      const flicker = runtime.reducedMotion ? 1 : 1 + 0.045 * Math.sin(t * 6.3 + sc.phase) + 0.02 * Math.sin(t * 21 + sc.phase * 3);
      switch (state) {
        case 'working':
          _tgt.copy(tint.agent).multiplyScalar((atDesk ? 0.96 : 0.55) * flicker);
          break;
        case 'queued':
          _tgt.copy(tint.agent).multiplyScalar(0.42);
          break;
        case 'needs_you':
          _tgt.copy(tint.agent).lerp(AMBER_V, 0.55).multiplyScalar(0.8);
          break;
        case 'done':
          _tgt.copy(MINT_V).multiplyScalar(0.95);
          break;
        case 'error':
          _tgt.copy(CORAL_V).multiplyScalar(0.92 + 0.08 * Math.sin(t * 1.4));
          break;
        default:
          _tgt.copy(tint.idle);
      }
      current[si].lerp(_tgt, k);
      screens.setColorAt(si, current[si]);
    }
    if (screens.instanceColor) screens.instanceColor.needsUpdate = true;
    spills.visible = spillOn;
    if (spillOn) {
      spills.instanceMatrix.needsUpdate = true;
      if (spills.instanceColor) spills.instanceColor.needsUpdate = true;
    }
  }, -2);

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const id = e.instanceId !== undefined ? runtime.deskOwners[e.instanceId] : undefined;
    if (id !== runtime.hoveredDeskId) {
      runtime.hoveredDeskId = id || undefined;
      runtime.hoveredId = id || undefined;
      runtime.setCursor(id ? 'pointer' : '');
    }
  };
  const onOut = () => {
    if (runtime.hoveredDeskId && runtime.hoveredId === runtime.hoveredDeskId) runtime.hoveredId = undefined;
    runtime.hoveredDeskId = undefined;
    runtime.setCursor('');
  };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 6) return;
    e.stopPropagation();
    const id = e.instanceId !== undefined ? runtime.deskOwners[e.instanceId] : undefined;
    if (id) runtime.onSelectAgent(id);
  };

  const mats = officeMaterials();
  return (
    <group>
      <ChiefDais />
      <primitive object={built.blobs} />
      <primitive object={built.pools} />
      <primitive object={built.spills} />
      {FINISHES.map((f: Finish) => {
        const g = furniture.get(f);
        return g ? <mesh key={f} geometry={g} material={mats[f] as Material} /> : null;
      })}
      <primitive object={built.screens} />
      {built.chairs.map((im, i) => (
        <primitive key={`chair${i}`} object={im} />
      ))}
      <primitive object={built.proxies} onPointerMove={onMove} onPointerOut={onOut} onClick={onClick} />
    </group>
  );
});

