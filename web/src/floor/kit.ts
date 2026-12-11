// The office kit: a geometry bag that merges every static piece of furniture by
// finish, so the whole room costs one draw per finish however many chairs, books or leaves it holds, plus the
// shared finishes and the procedural builders (chair, workstation, plants, books). Colours are vertex colours
// on a handful of shared materials. Pure three.js: no React and no DOM, so the builders can be tested.
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Matrix3,
  Matrix4,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Quaternion,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type ColorRepresentation,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { disposeValues, registerCacheReset } from './assets.ts';
import { DESK, type PlantKind } from './layout.ts';

/** The finishes every static piece is merged into (one draw each). */
export type Finish = 'satin' | 'gloss' | 'fabric' | 'metal' | 'glow' | 'leaf';
export const FINISHES: readonly Finish[] = ['satin', 'gloss', 'fabric', 'metal', 'glow', 'leaf'];

/**
 * Office palette: white and light warm greys, pale oak, graphite hardware,
 * plants for colour and the agents' own colours as accents.
 */
export const OFFICE = {
  white: '#FBFBF9',
  warm: '#F1EFEA',
  greige: '#E3E0D9',
  oak: '#DCC7A6',
  oakDeep: '#C9AF8A',
  graphite: '#2B2C30',
  /** Slim frames: window mullions, glass partitions, chair frames, light fittings. */
  frame: '#D3D4D1',
  chairFrame: '#CDCED0',
  cable: '#B9BABC',
  ink: '#191919',
  alu: '#C8CACD',
  fabric: '#D9D6CF',
  fabricDeep: '#BDB8AE',
  sofa: '#E4DFD5',
  cushionSage: '#AFC3AE',
  cushionSand: '#E2CFAF',
  soil: '#5B4A3B',
  terracotta: '#CF9A7A',
  coffee: '#4A3326',
  lamp: '#FFF6E6',
} as const;

const GREENS = ['#4E9A63', '#5FAE6E', '#3F8A58', '#6DBA78', '#58A16A', '#7CC487'] as const;
const BOOKS = ['#FBFBF9', '#E7DCC6', '#AFC3AE', '#9DB2C8', '#D4A487', '#2B2C30', '#C8CACD', '#E9C77F'] as const;

// ---------------------------------------------------------------- the bag

interface Piece {
  geo: BufferGeometry;
  m: Matrix4;
  c: Color;
}

const _n3 = new Matrix3();
const _v = new Vector3();
const _q = new Quaternion();
const _e = new Euler();
const _s = new Vector3();
const _p = new Vector3();

/** A transform from position, rotation (YXZ Euler, radians) and scale. */
export function xf(x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, sx = 1, sy = 1, sz = 1): Matrix4 {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  return new Matrix4().compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
}

/**
 * Collects pieces (geometry, transform, colour) by finish and merges each finish into one indexed geometry with
 * position, normal and colour. `frame()` sets a parent transform for the pieces that follow (a desk, a chair).
 */
export class GeoBag {
  private readonly parts = new Map<Finish, Piece[]>();
  private parent = new Matrix4();
  private readonly stack: Matrix4[] = [];

  /** Push a parent transform (composed with the current one). */
  push(m: Matrix4): this {
    this.stack.push(this.parent.clone());
    this.parent = this.parent.clone().multiply(m);
    return this;
  }

  pop(): this {
    this.parent = this.stack.pop() ?? new Matrix4();
    return this;
  }

  add(finish: Finish, geo: BufferGeometry, local: Matrix4, color: ColorRepresentation): this {
    let list = this.parts.get(finish);
    if (!list) {
      list = [];
      this.parts.set(finish, list);
    }
    list.push({ geo, m: this.parent.clone().multiply(local), c: new Color(color) });
    return this;
  }

  /** Vertex count per finish (for tests and the draw budget). */
  counts(): Map<Finish, number> {
    const out = new Map<Finish, number>();
    for (const [k, list] of this.parts) out.set(k, list.reduce((n, p) => n + p.geo.attributes.position.count, 0));
    return out;
  }

  build(): Map<Finish, BufferGeometry> {
    const out = new Map<Finish, BufferGeometry>();
    for (const [finish, list] of this.parts) out.set(finish, mergePieces(list));
    return out;
  }
}

function mergePieces(list: readonly Piece[]): BufferGeometry {
  let verts = 0;
  let idx = 0;
  for (const p of list) {
    verts += p.geo.attributes.position.count;
    idx += p.geo.index ? p.geo.index.count : p.geo.attributes.position.count;
  }
  const pos = new Float32Array(verts * 3);
  const nor = new Float32Array(verts * 3);
  const col = new Float32Array(verts * 3);
  const index = verts > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
  let vo = 0;
  let io = 0;
  for (const p of list) {
    const P = p.geo.attributes.position;
    const N = p.geo.attributes.normal;
    _n3.getNormalMatrix(p.m);
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i).applyMatrix4(p.m);
      pos[(vo + i) * 3] = _v.x;
      pos[(vo + i) * 3 + 1] = _v.y;
      pos[(vo + i) * 3 + 2] = _v.z;
      if (N) _v.fromBufferAttribute(N, i).applyMatrix3(_n3).normalize();
      else _v.set(0, 1, 0);
      nor[(vo + i) * 3] = _v.x;
      nor[(vo + i) * 3 + 1] = _v.y;
      nor[(vo + i) * 3 + 2] = _v.z;
      col[(vo + i) * 3] = p.c.r;
      col[(vo + i) * 3 + 1] = p.c.g;
      col[(vo + i) * 3 + 2] = p.c.b;
    }
    // A mirrored transform (negative scale) flips the winding: swap two corners to keep faces outward.
    const flip = p.m.determinant() < 0;
    if (p.geo.index) {
      const I = p.geo.index;
      for (let i = 0; i < I.count; i += 3) {
        const a = I.getX(i) + vo;
        const b = I.getX(i + 1) + vo;
        const c = I.getX(i + 2) + vo;
        index[io++] = a;
        index[io++] = flip ? c : b;
        index[io++] = flip ? b : c;
      }
    } else {
      for (let i = 0; i < P.count; i += 3) {
        index[io++] = vo + i;
        index[io++] = vo + (flip ? i + 2 : i + 1);
        index[io++] = vo + (flip ? i + 1 : i + 2);
      }
    }
    vo += P.count;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(nor, 3));
  g.setAttribute('color', new BufferAttribute(col, 3));
  g.setIndex(new BufferAttribute(index, 1));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

// ---------------------------------------------------------------- shapes (cached per size)

const shapes = new Map<string, BufferGeometry>();
function cached(key: string, make: () => BufferGeometry): BufferGeometry {
  let g = shapes.get(key);
  if (!g) {
    g = make();
    shapes.set(key, g);
  }
  return g;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export const shape = {
  box: (w: number, h: number, d: number) => cached(`b${r3(w)},${r3(h)},${r3(d)}`, () => new BoxGeometry(w, h, d)),
  rbox: (w: number, h: number, d: number, r: number, seg = 2) =>
    cached(`r${r3(w)},${r3(h)},${r3(d)},${r3(r)},${seg}`, () => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2, h / 2, d / 2) * 0.999)),
  cyl: (rt: number, rb: number, h: number, seg = 24, open = false) =>
    cached(`c${r3(rt)},${r3(rb)},${r3(h)},${seg},${open}`, () => new CylinderGeometry(rt, rb, h, seg, 1, open)),
  sphere: (r: number, ws = 16, hs = 12) => cached(`s${r3(r)},${ws},${hs}`, () => new SphereGeometry(r, ws, hs)),
  torus: (R: number, r: number, arc = Math.PI * 2, seg = 64, rs = 8) =>
    cached(`t${r3(R)},${r3(r)},${r3(arc)},${seg},${rs}`, () => new TorusGeometry(R, r, rs, seg, arc)),
  leaf: (len: number, wid: number, fold: number) => cached(`l${r3(len)},${r3(wid)},${r3(fold)}`, () => leafGeometry(len, wid, fold)),
};

registerCacheReset(() => {
  for (const g of shapes.values()) g.dispose();
  shapes.clear();
});

/**
 * One leaf: a pointed oval in the xz plane growing along +z from the stem, folded along its midrib and arched
 * down toward the tip, so clusters of them read as real foliage rather than balls.
 */
function leafGeometry(len: number, wid: number, fold: number): BufferGeometry {
  const s = new Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(wid * 0.75, len * 0.18, wid * 0.62, len * 0.72, 0, len);
  s.bezierCurveTo(-wid * 0.62, len * 0.72, -wid * 0.75, len * 0.18, 0, 0);
  const g = new ShapeGeometry(s, 6);
  // ShapeGeometry lies in xy: map y (length) to z, x across, then fold and arch.
  const P = g.attributes.position;
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i);
    const y = P.getY(i);
    const u = y / len;
    const lift = Math.abs(x) * fold - u * u * len * 0.28;
    P.setXYZ(i, x, lift, y);
  }
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------- materials

function makeMaterials() {
  return {
    satin: new MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0 }),
    gloss: new MeshPhysicalMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, clearcoat: 0, specularIntensity: 0.25 }), // matte, no shine
    fabric: new MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 }),
    metal: new MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.6 }),
    glow: new MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    leaf: new MeshStandardMaterial({ vertexColors: true, roughness: 0.58, metalness: 0, side: DoubleSide }),
  } satisfies Record<Finish, Material>;
}

let mats: ReturnType<typeof makeMaterials> | null = null;
export function officeMaterials(): ReturnType<typeof makeMaterials> {
  if (!mats) mats = makeMaterials();
  return mats;
}
registerCacheReset(() => {
  disposeValues(mats);
  mats = null;
});

// ---------------------------------------------------------------- builders

/** Deterministic pseudo-random numbers for the builders (a seed per piece keeps the room the same each load). */
export function seeded(seed: number): () => number {
  let s = (Math.floor(seed * 2654435761) >>> 0) || 1;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let z = Math.imul(s ^ (s >>> 15), 1 | s);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

/** Chair dimensions: the seat top is DESK.seatY, where the Sitting clips put the figure's hips. */
export const CHAIR = { seatW: 0.48, seatD: 0.46, seatT: 0.07, armX: 0.275, backH: 0.52 } as const;

/**
 * An office chair at the current frame's origin, facing +z: a five-star base on casters, gas lift, a fabric seat
 * and backrest on a graphite spine, and two armrests.
 */
export function chair(bag: GeoBag, fabric: ColorRepresentation = OFFICE.fabric): void {
  const g = OFFICE.chairFrame;
  const top = DESK.seatY;
  // Five-star base: a hub, five sloping legs and a caster at each tip.
  bag.add('metal', shape.cyl(0.045, 0.05, 0.06, 18), xf(0, 0.1, 0), OFFICE.alu);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.31;
    const cx = Math.sin(a) * 0.15;
    const cz = Math.cos(a) * 0.15;
    bag.add('metal', shape.rbox(0.045, 0.03, 0.3, 0.012), xf(cx, 0.085, cz, a, 0.12), OFFICE.alu);
    bag.add('satin', shape.sphere(0.026, 10, 8), xf(Math.sin(a) * 0.3, 0.027, Math.cos(a) * 0.3, 0, 0, 0, 1, 0.95, 1.25), OFFICE.graphite);
  }
  // Gas lift with its shroud.
  bag.add('metal', shape.cyl(0.02, 0.02, top - 0.17, 14), xf(0, 0.13 + (top - 0.17) / 2, 0), OFFICE.alu);
  bag.add('satin', shape.cyl(0.032, 0.036, 0.13, 16), xf(0, 0.19, 0), g);
  // Seat mechanism and cushion.
  bag.add('satin', shape.rbox(0.24, 0.035, 0.24, 0.01), xf(0, top - CHAIR.seatT - 0.02, 0), g);
  bag.add('fabric', shape.rbox(CHAIR.seatW, CHAIR.seatT, CHAIR.seatD, 0.03, 3), xf(0, top - CHAIR.seatT / 2, 0.01), fabric);
  // Spine and backrest, tilted back a little.
  bag.add('satin', shape.rbox(0.05, 0.36, 0.03, 0.012), xf(0, top + 0.08, -0.26, 0, -0.12), g);
  bag.add('fabric', shape.rbox(0.44, CHAIR.backH, 0.055, 0.04, 3), xf(0, top + 0.36, -0.29, 0, -0.1), fabric);
  // Armrests.
  for (const sx of [-1, 1]) {
    bag.add('satin', shape.rbox(0.028, 0.2, 0.04, 0.01), xf(sx * CHAIR.armX, top + 0.07, -0.05, 0, 0, 0), g);
    bag.add('satin', shape.rbox(0.06, 0.026, 0.24, 0.012), xf(sx * CHAIR.armX, top + 0.18, -0.01), g);
    bag.add('satin', shape.rbox(0.028, 0.03, 0.2, 0.01), xf(sx * (CHAIR.armX - 0.04), top - 0.03, -0.08), g);
  }
}

/** A planter with layered foliage, at the current frame's origin. */
export function plant(bag: GeoBag, kind: PlantKind, r: number, h: number, seed: number): void {
  const rnd = seeded(seed);
  // A tapered white pot with a soil top.
  bag.add('gloss', shape.cyl(r, r * 0.8, h, 32), xf(0, h / 2, 0), OFFICE.white);
  bag.add('satin', shape.cyl(r * 0.94, r * 0.94, 0.02, 28), xf(0, h - 0.03, 0), OFFICE.soil);
  const green = () => GREENS[Math.floor(rnd() * GREENS.length)];
  if (kind === 'grass') {
    // Upright blades (a snake plant): long, narrow, nearly vertical.
    const n = 16;
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2;
      const tilt = 0.08 + rnd() * 0.22;
      const len = 0.55 + rnd() * 0.45;
      bag.add('leaf', shape.leaf(len, 0.075, 0.25), xf(Math.sin(a) * r * 0.35, h - 0.02, Math.cos(a) * r * 0.35, a, -Math.PI / 2 + tilt), green());
    }
    return;
  }
  if (kind === 'tall') {
    // A fiddle-leaf fig: a slim trunk with big leaves in layers up to about 1.7 m.
    const top = h + 1.1;
    bag.add('satin', shape.cyl(0.018, 0.026, top - h, 8), xf(0, (top + h) / 2, 0, 0, 0, 0.03), '#7A6047');
    const n = 30;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const y = h + 0.35 + u * (top - h - 0.25) + rnd() * 0.06;
      const a = i * 2.39996 + rnd() * 0.4;
      const len = 0.22 + (1 - Math.abs(u - 0.55)) * 0.16 + rnd() * 0.05;
      bag.add('leaf', shape.leaf(len, 0.17, 0.35), xf(Math.sin(a) * 0.03, y, Math.cos(a) * 0.03, a, -0.35 - rnd() * 0.5), green());
    }
    return;
  }
  // A bushy plant: rings of leaves from the soil, longer and flatter outside, upright inside.
  const rings = 4;
  for (let k = 0; k < rings; k++) {
    const count = 9 + k * 3;
    const out = 1 - k / rings;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + rnd() * 0.5 + k;
      const len = (0.24 + out * 0.2) * (0.85 + rnd() * 0.3);
      const pitch = -0.25 - (1 - out) * 0.9 - rnd() * 0.2;
      bag.add('leaf', shape.leaf(len, 0.11, 0.4), xf(Math.sin(a) * 0.04, h + 0.02 + k * 0.05, Math.cos(a) * 0.04, a, pitch), green());
    }
  }
}

/** A row of books standing on a shelf at the current frame's origin, filling `width` along +x from the left end. */
export function books(bag: GeoBag, width: number, maxH: number, seed: number): void {
  const rnd = seeded(seed);
  let x = -width / 2;
  while (x < width / 2 - 0.03) {
    // Sometimes a gap or a box instead of books.
    const pick = rnd();
    if (pick < 0.08) {
      x += 0.06 + rnd() * 0.1;
      continue;
    }
    if (pick < 0.16) {
      const w = Math.min(0.26, width / 2 - x);
      if (w > 0.12) bag.add('satin', shape.rbox(w - 0.01, maxH * 0.55, 0.26, 0.01), xf(x + w / 2, (maxH * 0.55) / 2, 0), rnd() < 0.5 ? OFFICE.white : OFFICE.greige);
      x += w;
      continue;
    }
    const t = 0.022 + rnd() * 0.03;
    if (x + t > width / 2) break;
    const hgt = maxH * (0.68 + rnd() * 0.3);
    const lean = rnd() < 0.07 ? 0.18 : 0;
    bag.add('satin', shape.box(t, hgt, 0.2 + rnd() * 0.05), xf(x + t / 2, hgt / 2, 0, 0, 0, -lean), BOOKS[Math.floor(rnd() * BOOKS.length)]);
    x += t + 0.002;
  }
}

/** A white mug with a handle and coffee in it (origin at the base). */
export function mug(bag: GeoBag, color: ColorRepresentation = OFFICE.white): void {
  bag.add('gloss', shape.cyl(0.038, 0.034, 0.095, 20), xf(0, 0.0475, 0), color);
  bag.add('satin', shape.cyl(0.033, 0.033, 0.004, 16), xf(0, 0.084, 0), OFFICE.coffee);
  bag.add('gloss', shape.torus(0.024, 0.007, Math.PI, 12, 6), xf(0.038, 0.05, 0, 0, 0, -Math.PI / 2), color);
}

/** A small potted succulent for a desk (origin at the base). */
export function deskPlant(bag: GeoBag, seed: number): void {
  const rnd = seeded(seed);
  bag.add('gloss', shape.cyl(0.055, 0.045, 0.08, 18), xf(0, 0.04, 0), OFFICE.white);
  for (let i = 0; i < 11; i++) {
    const a = i * 2.39996;
    bag.add('leaf', shape.leaf(0.07 + rnd() * 0.03, 0.04, 0.5), xf(0, 0.075, 0, a, -0.55 - (i / 11) * 0.7), GREENS[(i + Math.floor(seed)) % GREENS.length]);
  }
}
