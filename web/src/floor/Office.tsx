// The office around the desks: pale oak boards,
// soft carpet tiles under the workstations, a rug in the lounge, window walls with slim graphite mullions on the
// two far sides (they fade away whenever the camera moves outside them), a glass meeting room, a kitchenette and
// coffee point, a bookcase, a credenza, a huddle table, a lounge with a sofa and armchairs, planters with layered
// leaves and pendant lights that pool soft light on the floor. Everything static is merged by finish (kit.ts), so
// the whole room is a dozen draws. Built once per page.
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  EllipseCurve,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  Shape,
  ShapeGeometry,
  Vector3,
  type Material,
} from 'three';
import { disposeValues, geometries, registerCacheReset } from './assets.ts';
import { books, chair, deskPlant, FINISHES, GeoBag, mug, OFFICE, officeMaterials, plant, shape, xf, type Finish } from './kit.ts';
import { ARC_CENTRE, BOOKCASE, COLLAB, CREDENZA, HIGH_TABLE, NOOK, KITCHEN, LOUNGE, LOUNGE_PIECES, MEETING, MEETING_TABLE, PLANTERS, PLATFORM, ROOM } from './layout.ts';
import { carpetTexture, glowTexture, PLANK_TILE, plankTexture, skyTexture } from './textures.ts';

/** Pendant lights: where they hang, how low, and how wide their pool of light is on the floor. */
export const PENDANTS: readonly { x: number; z: number; y: number; r: number; pool: number; kind: 'drum' | 'dome' }[] = [
  { x: MEETING_TABLE.x, z: MEETING_TABLE.z - 0.6, y: 2.05, r: 0.2, pool: 1.6, kind: 'dome' },
  { x: MEETING_TABLE.x, z: MEETING_TABLE.z + 0.6, y: 2.05, r: 0.2, pool: 1.6, kind: 'dome' },
  { x: -11.0, z: 1.55, y: 2.15, r: 0.42, pool: 2.6, kind: 'drum' },
  { x: -12.05, z: -7.25, y: 2.2, r: 0.13, pool: 1.2, kind: 'dome' },
  { x: -11.05, z: -7.25, y: 2.2, r: 0.13, pool: 1.2, kind: 'dome' },
  { x: -10.05, z: -7.25, y: 2.2, r: 0.13, pool: 1.2, kind: 'dome' },
  { x: HIGH_TABLE.x, z: HIGH_TABLE.z, y: 2.1, r: 0.18, pool: 1.5, kind: 'dome' },
  { x: COLLAB.x - 0.55, z: COLLAB.z, y: 1.95, r: 0.19, pool: 1.5, kind: 'dome' },
  { x: COLLAB.x + 0.55, z: COLLAB.z, y: 1.95, r: 0.19, pool: 1.5, kind: 'dome' },
  { x: NOOK.x, z: NOOK.z, y: 2.05, r: 0.34, pool: 2.0, kind: 'drum' },
];
/** Where cables end above the pendants (there is no ceiling: the room is a cutaway). */
const CABLE_TOP = 3.3;
const LAMP_GLOW = '#FFF3DC';

// ---------------------------------------------------------------- pieces

function kitchen(bag: GeoBag): void {
  const k = KITCHEN;
  const back = ROOM.backZ + 0.04;
  // A solid white panel behind the kitchenette (the glass wall stops here).
  bag.add('satin', shape.box(k.x1 - ROOM.leftX + 0.05, ROOM.wallH, 0.08), xf((k.x1 + ROOM.leftX) / 2, ROOM.wallH / 2, back), OFFICE.white);
  // Tall fridge column at the left end.
  const fx = k.x0 + 0.33;
  bag.add('satin', shape.rbox(0.64, 2.12, k.d, 0.012), xf(fx, 1.06, k.z), OFFICE.white);
  bag.add('metal', shape.rbox(0.02, 0.5, 0.025, 0.008), xf(fx + 0.26, 1.15, k.z + k.d / 2 + 0.015), OFFICE.alu);
  // Base cabinets: doors with hairline gaps, a toe kick, an oak worktop.
  const c0 = k.x0 + 0.68;
  const n = Math.max(1, Math.round((k.x1 - c0) / 0.6));
  const dw = (k.x1 - c0) / n;
  bag.add('satin', shape.box(k.x1 - c0, 0.08, k.d - 0.06), xf((c0 + k.x1) / 2, 0.04, k.z - 0.03), OFFICE.greige);
  for (let i = 0; i < n; i++) {
    const cx = c0 + dw * (i + 0.5);
    bag.add('satin', shape.rbox(dw - 0.006, 0.78, k.d - 0.02, 0.006), xf(cx, 0.08 + 0.39, k.z), OFFICE.white);
    bag.add('metal', shape.rbox(0.18, 0.012, 0.018, 0.005), xf(cx, 0.8, k.z + k.d / 2), OFFICE.alu);
  }
  bag.add('satin', shape.rbox(k.x1 - c0 + 0.02, 0.04, k.d + 0.03, 0.008), xf((c0 + k.x1) / 2, 0.88, k.z + 0.015), OFFICE.oak);
  // Sink and tap.
  const sx = c0 + (k.x1 - c0) * 0.62;
  bag.add('satin', shape.rbox(0.46, 0.006, 0.36, 0.02), xf(sx, 0.902, k.z + 0.02), OFFICE.graphite);
  bag.add('metal', shape.cyl(0.012, 0.014, 0.26, 10), xf(sx, 1.03, k.z - 0.2), OFFICE.alu);
  bag.add('metal', shape.cyl(0.01, 0.01, 0.16, 10), xf(sx, 1.15, k.z - 0.13, 0, Math.PI / 2), OFFICE.alu);
  // Coffee machine, a jar and mugs.
  const mx = c0 + 0.35;
  bag.add('gloss', shape.rbox(0.3, 0.4, 0.36, 0.03), xf(mx, 1.1, k.z - 0.05), OFFICE.graphite);
  bag.add('metal', shape.rbox(0.18, 0.04, 0.12, 0.01), xf(mx, 0.94, k.z + 0.15), OFFICE.alu);
  bag.add('metal', shape.cyl(0.03, 0.03, 0.06, 12), xf(mx, 1.0, k.z + 0.16), OFFICE.alu);
  for (let i = 0; i < 3; i++) {
    bag.push(xf(mx + 0.32 + i * 0.11, 0.9, k.z + 0.12, i * 0.7));
    mug(bag, i === 1 ? OFFICE.cushionSage : OFFICE.white);
    bag.pop();
  }
  bag.add('gloss', shape.cyl(0.075, 0.075, 0.2, 20), xf(k.x1 - 0.3, 1.0, k.z - 0.1), '#EDEBE6');
  bag.add('satin', shape.cyl(0.18, 0.12, 0.08, 24), xf(k.x1 - 0.65, 0.94, k.z - 0.05), OFFICE.white);
  for (let i = 0; i < 4; i++) bag.add('gloss', shape.sphere(0.04, 12, 10), xf(k.x1 - 0.7 + (i % 2) * 0.07, 0.99 + Math.floor(i / 2) * 0.05, k.z - 0.05 + (i % 3) * 0.03), i % 2 ? '#E9B44C' : '#8DBF5A');
  // Two open oak shelves on the panel with jars, mugs and a plant.
  for (const y of [1.55, 1.95]) {
    bag.add('satin', shape.rbox(k.x1 - c0 - 0.2, 0.035, 0.26, 0.008), xf((c0 + k.x1) / 2, y, back + 0.17), OFFICE.oak);
    for (let i = 0; i < 6; i++) {
      const x = c0 + 0.25 + i * ((k.x1 - c0 - 0.5) / 5);
      if ((i + (y > 1.7 ? 1 : 0)) % 3 === 0) {
        bag.push(xf(x, y + 0.018, back + 0.17));
        deskPlant(bag, i + y);
        bag.pop();
      } else if (i % 2 === 0) {
        bag.push(xf(x, y + 0.018, back + 0.17, i));
        mug(bag);
        bag.pop();
      } else bag.add('gloss', shape.cyl(0.05, 0.05, 0.16, 16), xf(x, y + 0.1, back + 0.17), '#EFEDE8');
    }
  }
}

function bookcase(bag: GeoBag): void {
  const b = BOOKCASE;
  const len = b.z1 - b.z0;
  // Built along z against the left wall, open toward +x.
  bag.push(xf(b.x, 0, (b.z0 + b.z1) / 2, Math.PI / 2));
  const levels = [0.06, 0.48, 0.88, 1.28, 1.68, 2.03];
  bag.add('satin', shape.box(len, b.h, 0.02), xf(0, b.h / 2, -b.d / 2 + 0.01), OFFICE.warm);
  for (const sx of [-1, 0, 1]) bag.add('satin', shape.box(0.03, b.h, b.d), xf((sx * (len - 0.03)) / 2, b.h / 2, 0), OFFICE.oak);
  for (const y of levels) bag.add('satin', shape.box(len, 0.03, b.d), xf(0, y, 0), OFFICE.oak);
  for (let i = 0; i < levels.length - 1; i++) {
    const room = levels[i + 1] - levels[i] - 0.05;
    for (const half of [-1, 1]) {
      bag.push(xf((half * len) / 4, levels[i] + 0.015, 0.02));
      books(bag, len / 2 - 0.08, room, i * 7 + half * 3 + 11);
      bag.pop();
    }
  }
  bag.pop();
}

function credenza(bag: GeoBag): void {
  const c = CREDENZA;
  const w = c.x1 - c.x0;
  const cx = (c.x0 + c.x1) / 2;
  bag.push(xf(cx, 0, c.z, Math.PI));
  bag.add('satin', shape.rbox(w, c.h - 0.14, c.d, 0.015), xf(0, 0.14 + (c.h - 0.14) / 2, 0), OFFICE.oak);
  for (let i = 0; i < 4; i++) bag.add('satin', shape.box(0.003, c.h - 0.2, 0.004), xf(-w / 2 + (w / 4) * (i + 0.5) + w / 8, 0.14 + (c.h - 0.14) / 2, c.d / 2), OFFICE.oakDeep);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) bag.add('satin', shape.cyl(0.015, 0.012, 0.14, 10), xf(sx * (w / 2 - 0.08), 0.07, sz * (c.d / 2 - 0.06)), OFFICE.graphite);
  bag.push(xf(-w / 2 + 0.45, c.h, 0.02));
  books(bag, 0.7, 0.26, 41);
  bag.pop();
  bag.push(xf(w / 2 - 0.35, c.h, 0));
  deskPlant(bag, 3);
  bag.pop();
  bag.add('gloss', shape.cyl(0.06, 0.08, 0.3, 24), xf(0.05, c.h + 0.15, 0.02), OFFICE.terracotta);
  bag.pop();
}

function meetingRoom(bag: GeoBag, glass: GeoBag): void {
  const m = MEETING;
  const t = MEETING_TABLE;
  const h = ROOM.wallH;
  const g = OFFICE.frame;
  // Glass: front (with the door opening), left side, right side. One tall pane per run.
  const front = (x0: number, x1: number) => glass.add('satin', shape.box(x1 - x0, h - 0.06, 0.012), xf((x0 + x1) / 2, (h - 0.06) / 2 + 0.03, m.z1), '#ffffff');
  front(m.x0, m.doorX0);
  front(m.doorX1, m.x1);
  glass.add('satin', shape.box(0.012, h - 0.06, m.z1 - m.z0), xf(m.x0, (h - 0.06) / 2 + 0.03, (m.z0 + m.z1) / 2), '#ffffff');
  glass.add('satin', shape.box(0.012, h - 0.06, m.z1 - m.z0), xf(m.x1, (h - 0.06) / 2 + 0.03, (m.z0 + m.z1) / 2), '#ffffff');
  // Slim graphite frame: top rails, sills and the posts at corners and the door.
  const rail = (x0: number, x1: number, z0: number, z1: number, y: number, th: number) => {
    const len = Math.max(Math.abs(x1 - x0), Math.abs(z1 - z0));
    const alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
    bag.add('satin', shape.box(alongX ? len : 0.04, th, alongX ? 0.04 : len), xf((x0 + x1) / 2, y, (z0 + z1) / 2), g);
  };
  for (const y of [h - 0.03, 0.02]) {
    rail(m.x0, m.x1, m.z1, m.z1, y, 0.04);
    rail(m.x0, m.x0, m.z0, m.z1, y, 0.04);
    rail(m.x1, m.x1, m.z0, m.z1, y, 0.04);
  }
  for (const [x, z] of [
    [m.x0, m.z1],
    [m.x1, m.z1],
    [m.doorX0, m.z1],
    [m.doorX1, m.z1],
    [m.x0, m.z0],
    [m.x1, m.z0],
  ])
    bag.add('satin', shape.box(0.04, h, 0.04), xf(x, h / 2, z), g);
  // A frosted band across the glass at eye height.
  glass.add('satin', shape.box(m.x1 - m.doorX1, 0.12, 0.014), xf((m.doorX1 + m.x1) / 2, 1.35, m.z1), '#ffffff');
  // Door: a glass leaf standing open against the inside of the front pane, with a long pull handle.
  bag.add('metal', shape.cyl(0.012, 0.012, 1.1, 10), xf(m.doorX1 - 0.08, 1.05, m.z1 - 0.03), OFFICE.alu);
  // Carpet is a floor decal (Office decals). Table: oak top on two white pedestals.
  bag.add('satin', shape.rbox(t.w, 0.04, t.d, 0.02, 3), xf(t.x, t.h - 0.02, t.z), OFFICE.oak);
  for (const sz of [-1, 1]) {
    bag.add('satin', shape.rbox(0.08, t.h - 0.04, 0.5, 0.02), xf(t.x, (t.h - 0.04) / 2, t.z + sz * 0.6), OFFICE.white);
    bag.add('satin', shape.rbox(0.6, 0.025, 0.5, 0.01), xf(t.x, 0.0125, t.z + sz * 0.6), OFFICE.white);
  }
  // Six chairs, three a side, turned a little as if just left.
  for (let i = 0; i < 3; i++)
    for (const side of [-1, 1]) {
      const z = t.z + (i - 1) * 0.72;
      const x = t.x + side * (t.w / 2 + 0.42);
      bag.push(xf(x, 0, z, (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (i - 1) * 0.12 * side));
      chair(bag, OFFICE.fabricDeep);
      bag.pop();
    }
  // A display on a slim stand at the far end, a laptop and a notebook on the table.
  bag.add('satin', shape.rbox(0.36, 0.03, 0.36, 0.01), xf(t.x, 0.015, m.z0 + 0.42), OFFICE.graphite);
  bag.add('metal', shape.cyl(0.02, 0.02, 1.1, 10), xf(t.x, 0.58, m.z0 + 0.42), OFFICE.alu);
  bag.add('gloss', shape.rbox(1.25, 0.72, 0.04, 0.015), xf(t.x, 1.32, m.z0 + 0.45), OFFICE.graphite);
  bag.add('glow', shape.box(1.18, 0.65, 0.002), xf(t.x, 1.32, m.z0 + 0.472), '#E8EEF8');
  bag.add('metal', shape.rbox(0.32, 0.012, 0.22, 0.008), xf(t.x - 0.15, t.h + 0.006, t.z + 0.35, 0.3), OFFICE.alu);
  bag.add('satin', shape.box(0.15, 0.012, 0.21), xf(t.x + 0.2, t.h + 0.006, t.z - 0.45, -0.2), '#9DB2C8');
}

function lounge(bag: GeoBag): void {
  for (const p of LOUNGE_PIECES) {
    bag.push(xf(p.x, 0, p.z, p.yaw));
    if (p.kind === 'sofa') {
      const w = p.w;
      const d = p.d;
      bag.add('fabric', shape.rbox(w, 0.24, d, 0.05, 3), xf(0, 0.2, 0), OFFICE.sofa);
      const n = 3;
      for (let i = 0; i < n; i++) {
        const cw = (w - 0.3) / n;
        const cx = -w / 2 + 0.15 + cw * (i + 0.5);
        bag.add('fabric', shape.rbox(cw - 0.02, 0.12, d - 0.26, 0.05, 3), xf(cx, 0.38, 0.08), OFFICE.sofa);
        bag.add('fabric', shape.rbox(cw - 0.03, 0.42, 0.2, 0.07, 3), xf(cx, 0.6, -d / 2 + 0.14, 0, -0.12), OFFICE.sofa);
      }
      for (const sx of [-1, 1]) bag.add('fabric', shape.rbox(0.16, 0.56, d, 0.06, 3), xf((sx * (w - 0.16)) / 2, 0.36, 0), OFFICE.sofa);
      bag.add('fabric', shape.rbox(0.4, 0.36, 0.13, 0.06, 3), xf(-w / 2 + 0.45, 0.58, -d / 2 + 0.3, 0.2, -0.25), OFFICE.cushionSage);
      bag.add('fabric', shape.rbox(0.38, 0.34, 0.13, 0.06, 3), xf(w / 2 - 0.45, 0.58, -d / 2 + 0.3, -0.25, -0.25), OFFICE.cushionSand);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) bag.add('satin', shape.cyl(0.02, 0.015, 0.08, 8), xf(sx * (w / 2 - 0.1), 0.04, sz * (d / 2 - 0.1)), OFFICE.graphite);
    } else if (p.kind === 'armchair') {
      bag.add('fabric', shape.rbox(p.w, 0.2, p.d, 0.05, 3), xf(0, 0.24, 0), OFFICE.cushionSand);
      bag.add('fabric', shape.rbox(p.w - 0.24, 0.12, p.d - 0.2, 0.05, 3), xf(0, 0.39, 0.07), OFFICE.cushionSand);
      bag.add('fabric', shape.rbox(p.w, 0.46, 0.16, 0.06, 3), xf(0, 0.55, -p.d / 2 + 0.08, 0, -0.1), OFFICE.cushionSand);
      for (const sx of [-1, 1]) bag.add('fabric', shape.rbox(0.13, 0.42, p.d, 0.05, 3), xf((sx * (p.w - 0.13)) / 2, 0.35, 0), OFFICE.cushionSand);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) bag.add('satin', shape.cyl(0.018, 0.013, 0.14, 8), xf(sx * (p.w / 2 - 0.08), 0.07, sz * (p.d / 2 - 0.08)), OFFICE.oakDeep);
    } else {
      // Round coffee table with a book stack and a bowl.
      bag.add('satin', shape.cyl(p.w / 2, p.w / 2, 0.035, 48), xf(0, 0.4, 0), OFFICE.oak);
      bag.add('satin', shape.cyl(0.05, 0.07, 0.38, 18), xf(0, 0.19, 0), OFFICE.white);
      bag.add('satin', shape.cyl(0.24, 0.24, 0.02, 32), xf(0, 0.01, 0), OFFICE.white);
      bag.add('satin', shape.box(0.24, 0.03, 0.17), xf(0.12, 0.433, -0.08, 0.3), '#9DB2C8');
      bag.add('satin', shape.box(0.22, 0.025, 0.16), xf(0.12, 0.46, -0.08, 0.15), OFFICE.white);
      bag.add('gloss', shape.cyl(0.12, 0.07, 0.07, 28), xf(-0.15, 0.452, 0.12), OFFICE.terracotta);
    }
    bag.pop();
  }
  // A floor lamp at the sofa's end.
  const lx = -12.35;
  const lz = 3.15;
  bag.add('satin', shape.cyl(0.16, 0.16, 0.02, 24), xf(lx, 0.01, lz), OFFICE.graphite);
  bag.add('satin', shape.cyl(0.012, 0.012, 1.45, 8), xf(lx, 0.74, lz), OFFICE.graphite);
  bag.add('fabric', shape.cyl(0.17, 0.2, 0.26, 28, true), xf(lx, 1.55, lz), OFFICE.white);
  bag.add('glow', shape.cyl(0.19, 0.19, 0.004, 28), xf(lx, 1.43, lz), LAMP_GLOW);
}

function highTable(bag: GeoBag): void {
  const t = HIGH_TABLE;
  bag.add('satin', shape.cyl(t.r, t.r, 0.03, 48), xf(t.x, t.h - 0.015, t.z), OFFICE.white);
  bag.add('satin', shape.cyl(0.035, 0.035, t.h - 0.03, 14), xf(t.x, (t.h - 0.03) / 2, t.z), OFFICE.graphite);
  bag.add('satin', shape.cyl(0.26, 0.26, 0.02, 32), xf(t.x, 0.01, t.z), OFFICE.graphite);
  for (const a of [0.9, 0.9 + Math.PI]) {
    const sx = t.x + Math.sin(a) * 0.68;
    const sz = t.z + Math.cos(a) * 0.68;
    bag.add('satin', shape.cyl(0.18, 0.17, 0.045, 28), xf(sx, 0.74, sz), OFFICE.oak);
    for (let i = 0; i < 4; i++) {
      const b = (i / 4) * Math.PI * 2 + 0.4;
      bag.add('metal', shape.cyl(0.011, 0.013, 0.74, 8), xf(sx + Math.sin(b) * 0.12, 0.36, sz + Math.cos(b) * 0.12, b, Math.sin(b) * 0.1, Math.cos(b) * 0.1), OFFICE.alu);
    }
    bag.add('metal', shape.torus(0.13, 0.008, Math.PI * 2, 32, 6), xf(sx, 0.26, sz, 0, Math.PI / 2), OFFICE.alu);
  }
  bag.push(xf(t.x + 0.1, t.h, t.z - 0.1, 0.6));
  mug(bag);
  bag.pop();
}

function collab(bag: GeoBag): void {
  const c = COLLAB;
  bag.add('satin', shape.rbox(c.w, 0.035, c.d, 0.015, 3), xf(c.x, c.h - 0.0175, c.z), OFFICE.oak);
  for (const sx of [-1, 1]) {
    bag.add('satin', shape.rbox(0.05, c.h - 0.035, c.d - 0.12, 0.012), xf(c.x + sx * (c.w / 2 - 0.16), (c.h - 0.035) / 2, c.z), OFFICE.white);
  }
  bag.add('satin', shape.rbox(c.w - 0.36, 0.04, 0.04, 0.01), xf(c.x, 0.1, c.z), OFFICE.white);
  for (const side of [-1, 1])
    for (const k of [-1, 1]) {
      bag.push(xf(c.x + k * 0.5, 0, c.z + side * (c.d / 2 + 0.38), side > 0 ? Math.PI : 0));
      chair(bag, OFFICE.fabricDeep);
      bag.pop();
    }
  // A laptop, a notebook, and a plant in the middle.
  bag.add('metal', shape.rbox(0.32, 0.012, 0.22, 0.008), xf(c.x - 0.45, c.h + 0.006, c.z + 0.12, 0.25), OFFICE.alu);
  bag.add('satin', shape.box(0.15, 0.012, 0.21), xf(c.x + 0.42, c.h + 0.006, c.z - 0.1, -0.3), '#E9C77F');
  bag.push(xf(c.x, c.h, c.z));
  deskPlant(bag, 23);
  bag.pop();
}

function nook(bag: GeoBag): void {
  const n = NOOK;
  // A round side table with a vase, and two armchairs angled toward it.
  bag.add('satin', shape.cyl(0.26, 0.26, 0.03, 36), xf(n.x, 0.52, n.z), OFFICE.oak);
  bag.add('satin', shape.cyl(0.03, 0.03, 0.5, 12), xf(n.x, 0.26, n.z), OFFICE.white);
  bag.add('satin', shape.cyl(0.18, 0.18, 0.02, 28), xf(n.x, 0.01, n.z), OFFICE.white);
  bag.add('gloss', shape.cyl(0.05, 0.07, 0.22, 20), xf(n.x + 0.05, 0.645, n.z - 0.04), OFFICE.cushionSage);
  const seats: [number, number, number][] = [
    [-0.78, -0.05, Math.PI / 2 + 0.35],
    [0.78, -0.05, -Math.PI / 2 - 0.35],
  ];
  for (const [dx, dz, yaw] of seats) {
    bag.push(xf(n.x + dx, 0, n.z + dz, yaw));
    bag.add('fabric', shape.rbox(0.8, 0.2, 0.78, 0.05, 3), xf(0, 0.24, 0), OFFICE.sofa);
    bag.add('fabric', shape.rbox(0.56, 0.12, 0.58, 0.05, 3), xf(0, 0.39, 0.07), OFFICE.sofa);
    bag.add('fabric', shape.rbox(0.8, 0.46, 0.16, 0.06, 3), xf(0, 0.55, -0.31, 0, -0.1), OFFICE.sofa);
    for (const sx of [-1, 1]) bag.add('fabric', shape.rbox(0.13, 0.42, 0.78, 0.05, 3), xf((sx * 0.67) / 2, 0.35, 0), OFFICE.sofa);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) bag.add('satin', shape.cyl(0.018, 0.013, 0.14, 8), xf(sx * 0.32, 0.07, sz * 0.31), OFFICE.oakDeep);
    bag.pop();
  }
}

function pendants(bag: GeoBag): void {
  for (const p of PENDANTS) {
    const cable = CABLE_TOP - p.y;
    bag.add('satin', shape.cyl(0.003, 0.003, cable, 6), xf(p.x, p.y + cable / 2, p.z), OFFICE.cable);
    if (p.kind === 'drum') {
      bag.add('fabric', shape.cyl(p.r, p.r, 0.28, 40, true), xf(p.x, p.y, p.z), OFFICE.white);
      bag.add('glow', shape.cyl(p.r - 0.01, p.r - 0.01, 0.004, 40), xf(p.x, p.y - 0.13, p.z), LAMP_GLOW);
    } else {
      bag.add('gloss', shape.sphere(p.r, 28, 14), xf(p.x, p.y, p.z, 0, 0, 0, 1, 0.62, 1), OFFICE.white);
      bag.add('glow', shape.cyl(p.r * 0.86, p.r * 0.86, 0.004, 28), xf(p.x, p.y - p.r * 0.32, p.z), LAMP_GLOW);
    }
  }
  // The Chief's ring light over the dais.
  bag.add('satin', shape.torus(1.05, 0.022, Math.PI * 2, 96, 10), xf(0, 2.75, -5, 0, Math.PI / 2), OFFICE.white);
  bag.add('glow', shape.torus(1.05, 0.012, Math.PI * 2, 96, 8), xf(0, 2.73, -5, 0, Math.PI / 2), LAMP_GLOW);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    bag.add('satin', shape.cyl(0.0025, 0.0025, CABLE_TOP - 2.75, 6), xf(Math.sin(a) * 1.05, 2.75 + (CABLE_TOP - 2.75) / 2, -5 + Math.cos(a) * 1.05), OFFICE.cable);
  }
}

/** Pools of light on the floor: one under each pendant and the dais ring. */
export function poolSpots(): { x: number; z: number; r: number }[] {
  return [...PENDANTS.map((p) => ({ x: p.x, z: p.z, r: p.pool })), { x: 0, z: -5, r: 3.4 }];
}

// ---------------------------------------------------------------- floor decals (carpet and rugs)

/** A flat floor decal with its UVs in world metres (the carpet texture repeats every metre). */
function decal(shapeGeo: ShapeGeometry, color: string, solid: boolean, y: number): BufferGeometry {
  shapeGeo.rotateX(-Math.PI / 2);
  const P = shapeGeo.attributes.position;
  const uv = new Float32Array(P.count * 2);
  const col = new Float32Array(P.count * 3);
  const c = new Color(color);
  for (let i = 0; i < P.count; i++) {
    // A solid decal samples the middle of one carpet tile, so it shows its colour without seams.
    uv[i * 2] = solid ? 0.27 : P.getX(i);
    uv[i * 2 + 1] = solid ? 0.27 : -P.getZ(i);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
    P.setY(i, P.getY(i) + y);
  }
  shapeGeo.setAttribute('uv', new BufferAttribute(uv, 2));
  shapeGeo.setAttribute('color', new BufferAttribute(col, 3));
  return shapeGeo;
}

function sector(r0: number, r1: number, a0: number, a1: number): Shape {
  const s = new Shape();
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    const x = ARC_CENTRE.x + r1 * Math.sin(a);
    const y = -(ARC_CENTRE.z + r1 * Math.cos(a));
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  for (let i = n; i >= 0; i--) {
    const a = a0 + ((a1 - a0) * i) / n;
    s.lineTo(ARC_CENTRE.x + r0 * Math.sin(a), -(ARC_CENTRE.z + r0 * Math.cos(a)));
  }
  return s;
}

function ellipse(cx: number, cz: number, rx: number, rz: number): Shape {
  const s = new Shape();
  s.setFromPoints(new EllipseCurve(cx, -cz, rx, rz, 0, Math.PI * 2, false, 0).getPoints(72));
  return s;
}

function rect(x0: number, z0: number, x1: number, z1: number, r = 0): Shape {
  const s = new Shape();
  const ya = -z0;
  const yb = -z1;
  if (r <= 0) {
    s.moveTo(x0, ya);
    s.lineTo(x1, ya);
    s.lineTo(x1, yb);
    s.lineTo(x0, yb);
    s.closePath();
    return s;
  }
  const lo = Math.min(ya, yb);
  const hi = Math.max(ya, yb);
  s.moveTo(x0 + r, lo);
  s.lineTo(x1 - r, lo);
  s.quadraticCurveTo(x1, lo, x1, lo + r);
  s.lineTo(x1, hi - r);
  s.quadraticCurveTo(x1, hi, x1 - r, hi);
  s.lineTo(x0 + r, hi);
  s.quadraticCurveTo(x0, hi, x0, hi - r);
  s.lineTo(x0, lo + r);
  s.quadraticCurveTo(x0, lo, x0 + r, lo);
  return s;
}

function mergeDecals(list: BufferGeometry[]): BufferGeometry {
  let verts = 0;
  let idx = 0;
  for (const g of list) {
    verts += g.attributes.position.count;
    idx += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const col = new Float32Array(verts * 3);
  const nor = new Float32Array(verts * 3);
  const index = new Uint32Array(idx);
  let vo = 0;
  let io = 0;
  for (const g of list) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array as Float32Array, vo * 3);
    uv.set(g.attributes.uv.array as Float32Array, vo * 2);
    col.set(g.attributes.color.array as Float32Array, vo * 3);
    for (let i = 0; i < n; i++) nor[(vo + i) * 3 + 1] = 1;
    if (g.index) for (let i = 0; i < g.index.count; i++) index[io++] = g.index.getX(i) + vo;
    else for (let i = 0; i < n; i++) index[io++] = vo + i;
    vo += n;
    g.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(pos, 3));
  out.setAttribute('normal', new BufferAttribute(nor, 3));
  out.setAttribute('uv', new BufferAttribute(uv, 2));
  out.setAttribute('color', new BufferAttribute(col, 3));
  out.setIndex(new BufferAttribute(index, 1));
  out.computeBoundingSphere();
  return out;
}

// ---------------------------------------------------------------- window walls

interface WallSide {
  frame: BufferGeometry;
  glass: BufferGeometry;
  sky: { w: number; at: Vector3; yaw: number };
}

/** A window wall run: graphite rails top and bottom, a transom, mullions every ROOM.mullion metres, one glass sheet. */
function windowWall(len: number, solidFrom: number | null): WallSide {
  const bag = new GeoBag();
  const glassBag = new GeoBag();
  const h = ROOM.wallH;
  const g = OFFICE.frame;
  // Local frame: the run goes along +x from 0 to len at z = 0; the room is toward +z.
  bag.add('satin', shape.box(len, 0.045, 0.05), xf(len / 2, h - 0.0225, 0), g);
  bag.add('satin', shape.box(len, 0.08, 0.05), xf(len / 2, 0.04, 0), g);
  const n = Math.round(len / ROOM.mullion);
  for (let i = 0; i <= n; i++) bag.add('satin', shape.box(0.035, h, 0.055), xf((len * i) / n, h / 2, 0), g);
  // The glass runs from the end of the solid panel (if any) to the far end.
  const from = solidFrom ?? 0;
  glassBag.add('satin', shape.box(len - from, h - 0.1, 0.01), xf((from + len) / 2, h / 2, -0.005), '#ffffff');
  return {
    frame: bag.build().get('satin') as BufferGeometry,
    glass: glassBag.build().get('satin') as BufferGeometry,
    sky: { w: len, at: new Vector3(), yaw: 0 },
  };
}

// ---------------------------------------------------------------- the build

function buildRoom() {
  const bag = new GeoBag();
  const glass = new GeoBag();
  kitchen(bag);
  bookcase(bag);
  credenza(bag);
  meetingRoom(bag, glass);
  lounge(bag);
  highTable(bag);
  collab(bag);
  nook(bag);
  pendants(bag);
  PLANTERS.forEach((p, i) => {
    bag.push(xf(p.x, 0, p.z, i * 1.7));
    plant(bag, p.kind, p.r, p.h, i * 13 + 5);
    bag.pop();
  });
  const merged = bag.build();
  const glassGeo = glass.build().get('satin') as BufferGeometry;

  // Floor decals: carpet tiles under the desk arcs (both wings), the meeting room carpet, the lounge rug.
  const DEG = Math.PI / 180;
  const decals = mergeDecals([
    decal(new ShapeGeometry(sector(3.75, 8.45, 21 * DEG, 104 * DEG), 1), '#E9E7E2', false, 0.003),
    decal(new ShapeGeometry(sector(3.75, 8.45, -104 * DEG, -21 * DEG), 1), '#E9E7E2', false, 0.003),
    decal(new ShapeGeometry(rect(MEETING.x0 + 0.06, MEETING.z0 + 0.06, MEETING.x1 - 0.06, MEETING.z1 - 0.06), 1), '#DAD6CE', false, 0.003),
    decal(new ShapeGeometry(ellipse(LOUNGE.x - 0.55, LOUNGE.z - 0.05, LOUNGE.rx + 0.5, LOUNGE.rz + 0.35), 4), '#E3DACB', true, 0.003),
    decal(new ShapeGeometry(ellipse(LOUNGE.x - 0.55, LOUNGE.z - 0.05, LOUNGE.rx + 0.32, LOUNGE.rz + 0.17), 4), '#F1ECE3', true, 0.0045),
    decal(new ShapeGeometry(rect(-12.0, -7.15, -9.5, -6.55, 0.08), 1), '#DCD8D0', true, 0.003),
    decal(new ShapeGeometry(rect(COLLAB.x - COLLAB.w / 2 - 0.75, COLLAB.z - COLLAB.d / 2 - 0.95, COLLAB.x + COLLAB.w / 2 + 0.75, COLLAB.z + COLLAB.d / 2 + 0.95, 0.1), 1), '#E2DBCF', true, 0.003),
    decal(new ShapeGeometry(ellipse(NOOK.x, NOOK.z, NOOK.r + 0.45, NOOK.r + 0.15), 4), '#E7E1D6', true, 0.003),
  ]);

  // The two window walls: the back run (with the kitchenette panel at its left end) and the left run.
  const backLen = -ROOM.leftX * 2;
  const back = windowWall(backLen, KITCHEN.x1 - ROOM.leftX + 0.05);
  const left = windowWall(-ROOM.backZ * 2, null);
  return { merged, glassGeo, decals, back, left, backLen };
}

let room: ReturnType<typeof buildRoom> | null = null;
registerCacheReset(() => {
  if (!room) return;
  for (const g of room.merged.values()) g.dispose();
  disposeValues({ a: room.glassGeo, b: room.decals, c: room.back.frame, d: room.back.glass, e: room.left.frame, f: room.left.glass });
  room = null;
});

function makeWallMaterials() {
  return {
    frame: new MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.1, transparent: true }),
    glass: new MeshPhysicalMaterial({ color: '#EEF4F7', roughness: 0.05, metalness: 0, transparent: true, opacity: 0.16, depthWrite: false, envMapIntensity: 1.4 }),
    sky: new MeshBasicMaterial({ map: skyTexture(), transparent: true, toneMapped: false, depthWrite: true }),
  };
}

/** Opacity of a wall whose room side faces +n, for a camera this far past it (negative: outside the wall). */
export function wallOpacity(inside: number): number {
  const t = Math.min(1, Math.max(0, (inside + 0.6) / 3.2));
  return t * t * (3 - 2 * t);
}

const _m = new Matrix4();
const _q = new Quaternion();
const _pp = new Vector3();
const _ss = new Vector3();

export const Office = memo(function Office() {
  if (!room) room = buildRoom();
  const r = room;
  const mats = officeMaterials();

  const floor = useMemo(() => {
    const w = PLATFORM.w - 0.16;
    const d = PLATFORM.d - 0.16;
    const geo = new PlaneGeometry(w, d).rotateX(-Math.PI / 2);
    const tex = plankTexture();
    tex.repeat.set(w / PLANK_TILE, d / PLANK_TILE);
    const mat = new MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const carpet = new MeshStandardMaterial({ map: carpetTexture(), vertexColors: true, roughness: 0.96, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const glassMat = new MeshPhysicalMaterial({ color: '#EEF4F7', roughness: 0.05, metalness: 0, transparent: true, opacity: 0.18, depthWrite: false, envMapIntensity: 1.4, side: DoubleSide });
    return { geo, mat, carpet, glassMat };
  }, []);
  useLayoutEffect(
    () => () => {
      floor.geo.dispose();
      floor.mat.dispose();
      floor.carpet.dispose();
      floor.glassMat.dispose();
    },
    [floor],
  );

  // Light pools: one soft warm disc per lamp (one instanced draw).
  const pools = useMemo(() => {
    const spots = poolSpots();
    const mat = new MeshBasicMaterial({ map: glowTexture(), color: '#FFF4DE', transparent: true, opacity: 0.4, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const im = new InstancedMesh(geometries().plane, mat, spots.length);
    spots.forEach((s, i) => im.setMatrixAt(i, _m.compose(_pp.set(s.x, 0.006, s.z), _q.identity(), _ss.set(s.r * 2, 1, s.r * 2))));
    im.renderOrder = 2;
    im.computeBoundingSphere();
    return { im, mat };
  }, []);
  useLayoutEffect(
    () => () => {
      pools.im.dispose();
      pools.mat.dispose();
    },
    [pools],
  );

  // Window walls: one material set per side so each can fade on its own.
  const walls = useMemo(() => {
    const back = makeWallMaterials();
    const left = makeWallMaterials();
    const skyGeo = new PlaneGeometry(1, 1);
    return { back, left, skyGeo };
  }, []);
  useLayoutEffect(
    () => () => {
      for (const set of [walls.back, walls.left]) {
        set.frame.dispose();
        set.glass.dispose();
        set.sky.dispose();
      }
      walls.skyGeo.dispose();
    },
    [walls],
  );
  const backRef = useRef<Mesh[]>([]);
  const leftRef = useRef<Mesh[]>([]);
  const seen = useRef({ back: -1, left: -1 });

  useFrame((state) => {
    const cam = state.camera.position;
    const set = (meshes: Mesh[], m: ReturnType<typeof makeWallMaterials>, o: number, key: 'back' | 'left') => {
      if (Math.abs(seen.current[key] - o) < 0.002) return;
      seen.current[key] = o;
      const on = o > 0.01;
      for (const mesh of meshes) if (mesh) mesh.visible = on;
      m.frame.opacity = o;
      m.frame.depthWrite = o > 0.98;
      m.glass.opacity = 0.16 * o;
      m.sky.opacity = o;
    };
    set(backRef.current, walls.back, wallOpacity(cam.z - ROOM.backZ), 'back');
    set(leftRef.current, walls.left, wallOpacity(cam.x - ROOM.leftX), 'left');
  }, -0.4);

  const skyH = ROOM.wallH - 0.1;
  const backLen = r.backLen;
  const leftLen = -ROOM.backZ * 2;
  const ref = (list: Mesh[], i: number) => (el: Mesh | null) => {
    if (el) list[i] = el;
  };

  return (
    <group>
      <mesh geometry={floor.geo} material={floor.mat} position={[0, 0.0015, 0]} renderOrder={0} />
      <mesh geometry={r.decals} material={floor.carpet} renderOrder={0} />
      <primitive object={pools.im} />
      {FINISHES.map((f: Finish) => {
        const g = r.merged.get(f);
        return g ? <mesh key={f} geometry={g} material={mats[f] as Material} /> : null;
      })}
      <mesh geometry={r.glassGeo} material={floor.glassMat} renderOrder={5} />
      {/* Back window wall: along x at ROOM.backZ, from the left corner. */}
      <group position={[ROOM.leftX, 0, ROOM.backZ]}>
        <mesh ref={ref(backRef.current, 0)} geometry={r.back.frame} material={walls.back.frame} />
        <mesh ref={ref(backRef.current, 1)} geometry={r.back.glass} material={walls.back.glass} renderOrder={5} />
        <mesh ref={ref(backRef.current, 2)} geometry={walls.skyGeo} material={walls.back.sky} position={[backLen / 2, skyH / 2 + 0.05, -0.45]} scale={[backLen + 0.9, skyH, 1]} />
      </group>
      {/* Left window wall: along z at ROOM.leftX, turned so the room is on its inner side. */}
      <group position={[ROOM.leftX, 0, -ROOM.backZ]} rotation={[0, Math.PI / 2, 0]}>
        <mesh ref={ref(leftRef.current, 0)} geometry={r.left.frame} material={walls.left.frame} />
        <mesh ref={ref(leftRef.current, 1)} geometry={r.left.glass} material={walls.left.glass} renderOrder={5} />
        <mesh ref={ref(leftRef.current, 2)} geometry={walls.skyGeo} material={walls.left.sky} position={[leftLen / 2, skyH / 2 + 0.05, -0.45]} scale={[leftLen + 0.9, skyH, 1]} />
      </group>
    </group>
  );
});
