// The thirteen job holograms and the Holo object that carries one.
// Every hologram is a base ring on the desk plus a body that rises above it. The body is built from a
// few merged geometries (2 to 4 draw calls), drawn with emissive-looking basic materials in the agent's
// vivid colour. Geometry is cached per kind and shared; materials belong to the Holo (pooled by the
// director). update() functions only write transforms and opacity: nothing allocates per frame.
import {
  BoxGeometry,
  CircleGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  Quaternion,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { C, registerCacheReset, safeHex, vivid } from '../assets.ts';
import type { HoloKind } from './select.ts';

/** Design space is about +-0.3; the body is scaled up so a hologram reads at the home zoom. */
export const BODY_SCALE = 2.2;
/** Height of the body centre above the desk top. */
export const BODY_Y = 1.2;
/** A still pose time (seconds) for reduced motion: every kind looks complete at this moment. */
export const STILL_T = 1.9;

export type Tone = 'line' | 'fill' | 'hot' | 'ink';

interface PartSpec {
  tone: Tone;
  alpha: number;
  geo: BufferGeometry;
  /** Instance count for an InstancedMesh; 0 or missing for a plain Mesh. */
  count?: number;
  /** Instance brightness multipliers (vertex-colour style), one per instance. */
  shades?: readonly number[];
  rot?: readonly [number, number, number];
}

interface KindAssets {
  parts: PartSpec[];
  update: (h: Holo, t: number) => void;
}

// ---------------------------------------------------------------- scratch objects

const _m = new Matrix4();
const _p = new Vector3();
const _s = new Vector3();
const _q = new Quaternion();
const _e = new Euler();
const _c = new Color();
const INK = new Color(C.ink);

function smooth(x: number): number {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
}
function frac(x: number): number {
  return x - Math.floor(x);
}
function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

/** Writes instance i = position, rotation about z, scale. */
function put(im: InstancedMesh, i: number, x: number, y: number, z: number, rz: number, sx: number, sy: number, sz: number): void {
  _q.setFromEuler(_e.set(0, 0, rz));
  im.setMatrixAt(i, _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz)));
}

// ---------------------------------------------------------------- geometry helpers

function tinted(g: BufferGeometry, v: number): BufferGeometry {
  const n = g.attributes.position.count;
  g.setAttribute('color', new Float32BufferAttribute(new Float32Array(n * 3).fill(v), 3));
  return g;
}

function merge(list: BufferGeometry[]): BufferGeometry {
  // Rounded boxes come non-indexed and the others indexed; merging needs them all the same way.
  const flat = list.map((g) => (g.index ? g.toNonIndexed() : g));
  const g = mergeGeometries(flat, false) ?? tinted(new BoxGeometry(0.001, 0.001, 0.001), 1);
  for (const x of list) x.dispose();
  for (const x of flat) x.dispose();
  return g;
}

/** A thin bar from a to b in the z = `z` plane. */
function bar(ax: number, ay: number, bx: number, by: number, th: number, z = 0, v = 1): BufferGeometry {
  const len = Math.hypot(bx - ax, by - ay);
  const g = new BoxGeometry(len + th, th, th);
  g.rotateZ(Math.atan2(by - ay, bx - ax));
  g.translate((ax + bx) / 2, (ay + by) / 2, z);
  return tinted(g, v);
}

function box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, v = 1): BufferGeometry {
  return tinted(new BoxGeometry(sx, sy, sz).translate(cx, cy, cz), v);
}

/** Outline of a rectangle as four bars. */
function rectBars(x0: number, y0: number, x1: number, y1: number, th: number, z = 0, v = 1): BufferGeometry[] {
  return [bar(x0, y0, x1, y0, th, z, v), bar(x1, y0, x1, y1, th, z, v), bar(x1, y1, x0, y1, th, z, v), bar(x0, y1, x0, y0, th, z, v)];
}

function polyBars(pts: readonly (readonly [number, number])[], th: number, v = 1): BufferGeometry[] {
  const out: BufferGeometry[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    out.push(bar(a[0], a[1], b[0], b[1], th, 0, v));
  }
  return out;
}

/** Torus in the XY plane (arc from angle 0). */
function ringXY(r: number, th: number, arc = Math.PI * 2, segs = 40, v = 1): BufferGeometry {
  return tinted(new TorusGeometry(r, th / 2, 5, segs, arc), v);
}

/** Torus flat in the XZ plane at height y. */
function ringXZ(r: number, th: number, y = 0, segs = 40, v = 1): BufferGeometry {
  return tinted(new TorusGeometry(r, th / 2, 5, segs).rotateX(Math.PI / 2).translate(0, y, 0), v);
}

// ---------------------------------------------------------------- the shared base (ring on the desk)

let baseGeoCache: BufferGeometry | null = null;
function baseGeo(): BufferGeometry {
  if (!baseGeoCache) {
    const list: BufferGeometry[] = [ringXZ(0.3, 0.022, 0.004, 48, 1), ringXZ(0.17, 0.014, 0.004, 36, 0.8)];
    const R = 0.3;
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      list.push(box(Math.cos(a) * R * 0.62, 0.22, Math.sin(a) * R * 0.62, 0.014, 0.44, 0.014, 0.7));
    }
    baseGeoCache = merge(list);
  }
  return baseGeoCache;
}

// ---------------------------------------------------------------- kinds

/** Chief of Staff: a ring of small task tiles orbiting a lit core. */
function chiefAssets(): KindAssets {
  const TILT = 0.5;
  const R = 0.27;
  const N = 6;
  return {
    parts: [
      { tone: 'ink', alpha: 0.45, geo: ringXZ(R, 0.012, 0, 56), rot: [TILT, 0, 0] },
      { tone: 'fill', alpha: 0.95, geo: tinted(new RoundedBoxGeometry(0.15, 0.105, 0.02, 1, 0.02), 1), count: N },
      { tone: 'hot', alpha: 0.95, geo: tinted(new OctahedronGeometry(0.06), 1) },
    ],
    update(h, t) {
      const tiles = h.im(1);
      const cT = Math.cos(TILT);
      const sT = Math.sin(TILT);
      for (let i = 0; i < N; i++) {
        const a = t * 0.85 + (i * Math.PI * 2) / N;
        const x = R * Math.cos(a);
        const z = R * Math.sin(a);
        const near = z / R * 0.5 + 0.5;
        put(tiles, i, x, -z * sT, z * cT, 0, 0.72 + 0.38 * near, 0.72 + 0.38 * near, 1);
      }
      tiles.instanceMatrix.needsUpdate = true;
      const core = h.mesh(2);
      core.rotation.set(0.4, t * 1.3, 0);
      const k = 0.9 + 0.12 * Math.sin(t * 3);
      core.scale.setScalar(k);
    },
  };
}

/** Researcher: a wireframe globe turning, with a scan line moving pole to pole. */
function researcherAssets(): KindAssets {
  const R = 0.27;
  const wire: BufferGeometry[] = [];
  for (const lat of [-0.62, 0, 0.62]) wire.push(ringXZ(R * Math.cos(lat), 0.012, R * Math.sin(lat), 40));
  for (let i = 0; i < 3; i++) wire.push(tinted(new TorusGeometry(R, 0.006, 5, 48).rotateY((i * Math.PI) / 3), 1));
  return {
    parts: [
      { tone: 'fill', alpha: 0.2, geo: tinted(new SphereGeometry(R * 0.98, 22, 14), 1) },
      { tone: 'line', alpha: 0.95, geo: merge(wire) },
      { tone: 'hot', alpha: 0.95, geo: ringXZ(R, 0.02, 0, 48) },
    ],
    update(h, t) {
      h.mesh(1).rotation.y = t * 0.7;
      const k = Math.sin(t * 1.15) * 0.92;
      const r = Math.sqrt(1 - k * k) * 1.03;
      const scan = h.mesh(2);
      scan.position.y = k * R;
      scan.scale.set(r, 1, r);
    },
  };
}

/** Reviewer: a page of lines with a lens bar sweeping down it. */
function reviewerAssets(): KindAssets {
  const list: BufferGeometry[] = rectBars(-0.21, -0.29, 0.21, 0.29, 0.018);
  const widths = [0.3, 0.34, 0.2, 0.34, 0.28, 0.34, 0.16];
  widths.forEach((w, i) => {
    const y = 0.21 - i * 0.07;
    list.push(bar(-0.15, y, -0.15 + w, y, 0.016, 0, 0.85));
  });
  const lens: BufferGeometry[] = [box(0, 0, 0.012, 0.56, 0.07, 0.012, 1), tinted(new TorusGeometry(0.075, 0.011, 5, 28).translate(0.2, 0, 0.02), 1)];
  return {
    parts: [
      { tone: 'line', alpha: 0.95, geo: merge(list) },
      { tone: 'hot', alpha: 0.6, geo: merge(lens) },
    ],
    update(h, t) {
      const y = Math.sin(t * 1.3 - 1.2) * 0.22;
      h.mesh(1).position.y = y;
    },
  };
}

/** Tester: a column of check boxes ticking on one after another. */
function testerAssets(): KindAssets {
  const ROWS = 4;
  const ys = [0.2, 0.065, -0.07, -0.205];
  const list: BufferGeometry[] = [];
  const lens = [0.3, 0.24, 0.34, 0.2];
  for (let i = 0; i < ROWS; i++) {
    list.push(...rectBars(-0.27, ys[i] - 0.052, -0.17, ys[i] + 0.052, 0.014));
    list.push(bar(-0.1, ys[i], -0.1 + lens[i], ys[i], 0.016, 0, 0.85));
  }
  const tick = merge([bar(-0.045, -0.002, -0.012, -0.036, 0.024), bar(-0.012, -0.036, 0.05, 0.05, 0.024)]);
  return {
    parts: [
      { tone: 'line', alpha: 0.95, geo: merge(list) },
      { tone: 'hot', alpha: 1, geo: tick, count: ROWS },
    ],
    update(h, t) {
      const ticks = h.im(1);
      const ph = t % 5;
      const wipe = 1 - smooth((ph - 4.5) / 0.4);
      for (let i = 0; i < ROWS; i++) {
        const on = smooth((ph - (0.6 + i * 0.7)) / 0.22) * wipe;
        const s = 1.25 * on;
        put(ticks, i, -0.22, ys[i], 0.012, 0, s, s, 1);
      }
      ticks.instanceMatrix.needsUpdate = true;
    },
  };
}

/** Auditor: a shield outline with a radar sweep inside. */
function auditorAssets(): KindAssets {
  const OUT: readonly (readonly [number, number])[] = [
    [-0.25, 0.28],
    [0.25, 0.28],
    [0.25, 0.02],
    [0.17, -0.14],
    [0, -0.3],
    [-0.17, -0.14],
    [-0.25, 0.02],
  ];
  const shape = new Shape();
  OUT.forEach((p, i) => (i === 0 ? shape.moveTo(p[0], p[1]) : shape.lineTo(p[0], p[1])));
  shape.closePath();
  const R = 0.17;
  const outline: BufferGeometry[] = [...polyBars(OUT, 0.02), ringXY(R, 0.01, Math.PI * 2, 40, 0.85), ringXY(R * 0.55, 0.01, Math.PI * 2, 32, 0.85), bar(-R, 0.02, R, 0.02, 0.008, 0, 0.7), bar(0, 0.02 - R, 0, 0.02 + R, 0.008, 0, 0.7)];
  const sector = new CircleGeometry(R, 20, 0, 0.9);
  const sweep = merge([tinted(sector, 0.9), bar(0, 0, R * Math.cos(0.9), R * Math.sin(0.9), 0.014, 0.004, 1)]);
  return {
    parts: [
      { tone: 'fill', alpha: 0.16, geo: tinted(new ShapeGeometry(shape), 1) },
      { tone: 'line', alpha: 0.95, geo: merge(outline) },
      { tone: 'hot', alpha: 0.7, geo: sweep },
    ],
    update(h, t) {
      const sw = h.mesh(2);
      sw.position.set(0, 0.02, 0.01);
      sw.rotation.z = -t * 2.1;
    },
  };
}

/** Fixer: two blocks sliding together and locking, with a spark at the seam. */
function fixerAssets(): KindAssets {
  const spark: BufferGeometry[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    spark.push(bar(Math.cos(a) * 0.05, Math.sin(a) * 0.05, Math.cos(a) * 0.13, Math.sin(a) * 0.13, 0.016, 0.03));
  }
  return {
    parts: [
      { tone: 'fill', alpha: 0.92, geo: tinted(new RoundedBoxGeometry(0.2, 0.3, 0.07, 1, 0.025), 1), count: 2, shades: [1, 0.72] },
      { tone: 'hot', alpha: 1, geo: box(0, 0, 0.05, 0.02, 0.26, 0.012, 1) },
      { tone: 'hot', alpha: 1, geo: merge(spark) },
    ],
    update(h, t) {
      const blocks = h.im(0);
      const ph = t % 2.8;
      const approach = smooth(ph / 1.0);
      const release = smooth((ph - 2.0) / 0.8);
      const sep = 0.4 * (1 - approach + release);
      put(blocks, 0, -(0.1 + sep), 0, 0, 0, 1, 1, 1);
      put(blocks, 1, 0.1 + sep, 0, 0, 0, 1, 1, 1);
      blocks.instanceMatrix.needsUpdate = true;
      const lock = smooth((ph - 0.95) / 0.1) * (1 - smooth((ph - 2.0) / 0.2));
      const seam = h.mesh(1);
      seam.scale.set(1, Math.max(0.001, lock), 1);
      const sp = ph - 1.0;
      const burst = h.mesh(2);
      if (sp > 0 && sp < 0.55) {
        const k = sp / 0.55;
        burst.visible = true;
        burst.scale.setScalar(0.4 + 1.1 * k);
        burst.rotation.z = k * 0.5;
        h.fade(2, 1 - k * k);
      } else {
        burst.visible = false;
      }
    },
  };
}

/** Approvals Clerk: three sheets shuffling into a neat stack, then a stamp ring. */
function approvalsAssets(): KindAssets {
  const sheet = merge([
    tinted(new RoundedBoxGeometry(0.26, 0.34, 0.012, 1, 0.012), 1),
    bar(-0.08, 0.09, 0.08, 0.09, 0.016, 0.01, 0.45),
    bar(-0.08, 0.03, 0.08, 0.03, 0.016, 0.01, 0.45),
    bar(-0.08, -0.03, 0.03, -0.03, 0.016, 0.01, 0.45),
  ]);
  const SCATTER: readonly (readonly [number, number, number])[] = [
    [-0.2, 0.08, 0.3],
    [0.18, 0.12, -0.22],
    [0.02, -0.17, 0.14],
  ];
  return {
    parts: [
      { tone: 'fill', alpha: 0.94, geo: sheet, count: 3, shades: [0.75, 0.88, 1] },
      { tone: 'hot', alpha: 0.95, geo: ringXY(0.07, 0.016, Math.PI * 2, 28) },
    ],
    update(h, t) {
      const sheets = h.im(0);
      const ph = t % 3.6;
      const stack = smooth(ph / 1.2) * (1 - smooth((ph - 2.6) / 0.9));
      for (let i = 0; i < 3; i++) {
        const sc = SCATTER[i];
        const x = lerp(sc[0], 0.015 * i, stack);
        const y = lerp(sc[1], -0.03 + 0.03 * i, stack);
        const r = lerp(sc[2], (i - 1) * 0.03, stack);
        put(sheets, i, x, y, 0.014 * i, r, 1, 1, 1);
      }
      sheets.instanceMatrix.needsUpdate = true;
      const stamp = h.mesh(1);
      const on = smooth((ph - 1.35) / 0.14) * (1 - smooth((ph - 2.6) / 0.2));
      stamp.visible = on > 0.01;
      stamp.position.set(0.03, 0.03, 0.06);
      stamp.scale.setScalar(0.8 + 0.4 * on);
      h.fade(1, on);
    },
  };
}

/** Governance Officer: a balance beam settling level. */
function governanceAssets(): KindAssets {
  const L = 0.26;
  const HANG = 0.15;
  const stand = merge([bar(0, -0.3, 0, 0.02, 0.026), bar(-0.14, -0.3, 0.14, -0.3, 0.03), tinted(new CircleGeometry(0.035, 16).translate(0, 0.02, 0.012), 1)]);
  const beam = merge([bar(-L, 0, L, 0, 0.026), box(0, 0.04, 0, 0.02, 0.06, 0.02)]);
  const pan = merge([bar(-0.1, 0, 0.1, 0, 0.026), bar(-0.1, 0, 0, HANG, 0.01), bar(0.1, 0, 0, HANG, 0.01)]);
  return {
    parts: [
      { tone: 'ink', alpha: 0.8, geo: stand },
      { tone: 'line', alpha: 0.95, geo: beam },
      { tone: 'fill', alpha: 0.95, geo: pan, count: 2 },
    ],
    update(h, t) {
      const CYC = 3.8;
      const k = Math.floor(t / CYC);
      const tau = t - k * CYC;
      const sign = k % 2 === 0 ? 1 : -1;
      const ang = sign * 0.4 * smooth(tau / 0.3) * Math.exp(-1.15 * tau) * Math.cos(6.2 * tau);
      h.mesh(1).rotation.z = ang;
      h.mesh(1).position.set(0, 0.02, 0);
      const pans = h.im(2);
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      put(pans, 0, -L * c, 0.02 - L * s - HANG, 0.01, 0, 1, 1, 1);
      put(pans, 1, L * c, 0.02 + L * s - HANG, 0.01, 0, 1, 1, 1);
      pans.instanceMatrix.needsUpdate = true;
    },
  };
}

/** Robustness Optimizer: a gauge needle sweeping up while bars rise. */
function robustnessAssets(): KindAssets {
  const R = 0.27;
  const CY = 0.06;
  const arcList: BufferGeometry[] = [tinted(new TorusGeometry(R, 0.012, 5, 40, Math.PI).translate(0, CY, 0), 1)];
  for (let i = 0; i <= 6; i++) {
    const a = Math.PI - (i / 6) * Math.PI;
    arcList.push(bar(Math.cos(a) * (R - 0.055) , CY + Math.sin(a) * (R - 0.055), Math.cos(a) * (R - 0.012), CY + Math.sin(a) * (R - 0.012), 0.012, 0, 0.85));
  }
  const needle = merge([bar(0, 0, R - 0.05, 0, 0.022, 0.01), tinted(new CircleGeometry(0.04, 16).translate(0, 0, 0.012), 1)]);
  const BARS = 4;
  const maxH = [0.09, 0.15, 0.21, 0.27];
  const unitBar = tinted(new BoxGeometry(0.07, 1, 0.03).translate(0, 0.5, 0), 1);
  return {
    parts: [
      { tone: 'ink', alpha: 0.75, geo: merge(arcList) },
      { tone: 'hot', alpha: 1, geo: needle },
      { tone: 'fill', alpha: 0.95, geo: unitBar, count: BARS },
    ],
    update(h, t) {
      const ph = t % 3.6;
      const p = smooth(ph / 2.1) * (1 - smooth((ph - 2.9) / 0.6));
      const needleM = h.mesh(1);
      needleM.position.set(0, CY, 0);
      needleM.rotation.z = Math.PI - p * Math.PI * 0.94 - 0.06;
      const bars = h.im(2);
      for (let i = 0; i < BARS; i++) {
        const k = smooth(p * 1.35 - i * 0.14);
        const hh = Math.max(0.002, maxH[i] * k);
        put(bars, i, -0.18 + i * 0.12, -0.33, 0, 0, 1, hh, 1);
      }
      bars.instanceMatrix.needsUpdate = true;
    },
  };
}

/** Web Designer: a layout grid whose blocks rearrange. */
function designerAssets(): KindAssets {
  type Box = readonly [number, number, number, number];
  const A: readonly Box[] = [
    [0, 0.19, 0.5, 0.1],
    [-0.12, -0.04, 0.24, 0.3],
    [0.13, 0.03, 0.22, 0.14],
    [0.13, -0.14, 0.22, 0.12],
  ];
  const B: readonly Box[] = [
    [-0.13, 0.09, 0.22, 0.28],
    [0.13, 0.17, 0.22, 0.12],
    [0, -0.17, 0.5, 0.12],
    [0.13, 0, 0.22, 0.12],
  ];
  const frame = merge([...rectBars(-0.29, -0.28, 0.29, 0.28, 0.018), bar(-0.29, 0.255, 0.29, 0.255, 0.01, 0, 0.7)]);
  return {
    parts: [
      { tone: 'ink', alpha: 0.7, geo: frame },
      { tone: 'fill', alpha: 0.88, geo: tinted(new RoundedBoxGeometry(1, 1, 0.03, 1, 0.012), 1), count: 4, shades: [1, 0.72, 0.9, 0.58] },
    ],
    update(h, t) {
      const blocks = h.im(1);
      const ph = t % 4;
      for (let i = 0; i < 4; i++) {
        const d = i * 0.07;
        const k = smooth((ph - 1.2 - d) / 0.7) * (1 - smooth((ph - 3.2 - d) / 0.7));
        const a = A[i];
        const b = B[i];
        put(blocks, i, lerp(a[0], b[0], k), lerp(a[1], b[1], k), 0, 0, lerp(a[2], b[2], k), lerp(a[3], b[3], k), 1);
      }
      blocks.instanceMatrix.needsUpdate = true;
    },
  };
}

/** Marketer: arcs radiating outward like a signal. */
function marketerAssets(): KindAssets {
  const OX = -0.2;
  const OY = -0.18;
  const arcGeo = (): BufferGeometry => tinted(new TorusGeometry(1, 0.05, 5, 24, Math.PI / 2), 1);
  return {
    parts: [
      { tone: 'fill', alpha: 1, geo: merge([tinted(new SphereGeometry(0.055, 14, 10), 1), bar(0, 0, 0, -0.12, 0.022)]) },
      { tone: 'line', alpha: 0.95, geo: arcGeo(), rot: [0, 0, 0] },
      { tone: 'line', alpha: 0.95, geo: arcGeo(), rot: [0, 0, 0] },
      { tone: 'line', alpha: 0.95, geo: arcGeo(), rot: [0, 0, 0] },
    ],
    update(h, t) {
      const src = h.mesh(0);
      src.position.set(OX, OY, 0);
      src.scale.setScalar(1 + 0.12 * Math.sin(t * 4));
      for (let i = 0; i < 3; i++) {
        const p = frac(t * 0.55 + i / 3);
        const arc = h.mesh(1 + i);
        const s = 0.12 + 0.4 * p;
        arc.position.set(OX, OY, 0);
        arc.scale.set(s, s, 1);
        h.fade(1 + i, smooth(p / 0.12) * (1 - smooth((p - 0.55) / 0.45)));
      }
    },
  };
}

/** Anything else: a turning cube with its edges lit. */
function cubeAssets(): KindAssets {
  const S = 0.36;
  const th = 0.022;
  const h2 = S / 2;
  const edges: BufferGeometry[] = [];
  for (const y of [-h2, h2]) {
    for (const z of [-h2, h2]) edges.push(box(0, y, z, S + th, th, th));
  }
  for (const x of [-h2, h2]) {
    for (const z of [-h2, h2]) edges.push(box(x, 0, z, th, S + th, th));
    for (const y of [-h2, h2]) edges.push(box(x, y, 0, th, th, S + th));
  }
  return {
    parts: [
      { tone: 'fill', alpha: 0.26, geo: tinted(new BoxGeometry(S, S, S), 1) },
      { tone: 'line', alpha: 0.95, geo: merge(edges) },
      { tone: 'hot', alpha: 0.95, geo: tinted(new BoxGeometry(0.12, 0.12, 0.12), 1) },
    ],
    update(h, t) {
      h.mesh(0).rotation.set(t * 0.5, t * 0.8, 0);
      h.mesh(1).rotation.set(t * 0.5, t * 0.8, 0);
      h.mesh(2).rotation.set(-t * 0.9, -t * 0.6, 0);
    },
  };
}

const BUILDERS: Record<HoloKind, () => KindAssets> = {
  chief: chiefAssets,
  researcher: researcherAssets,
  reviewer: reviewerAssets,
  tester: testerAssets,
  auditor: auditorAssets,
  fixer: fixerAssets,
  approvals: approvalsAssets,
  governance: governanceAssets,
  robustness: robustnessAssets,
  designer: designerAssets,
  marketer: marketerAssets,
  cube: cubeAssets,
};

const cache = new Map<HoloKind, KindAssets>();

function assetsFor(kind: HoloKind): KindAssets {
  let a = cache.get(kind);
  if (!a) {
    a = BUILDERS[kind]();
    cache.set(kind, a);
  }
  return a;
}

registerCacheReset(() => {
  for (const a of cache.values()) for (const p of a.parts) p.geo.dispose();
  cache.clear();
  baseGeoCache?.dispose();
  baseGeoCache = null;
});

/** Draw calls one hologram of this kind costs while visible (base ring plus its parts). */
export function drawCallsFor(kind: HoloKind): number {
  return 1 + assetsFor(kind).parts.length;
}

// ---------------------------------------------------------------- the Holo object

/** One hologram: a base ring on the desk and a body above it. Pooled and recoloured by the director. */
export class Holo {
  /** Placed at the desk top and turned to face the camera. */
  readonly root = new Group();
  /** Rises, leans back, and carries the kind's parts. */
  readonly body = new Group();
  /** 0 hidden, 1 fully shown. */
  level = 0;
  private readonly assets: KindAssets;
  private readonly meshes: (Mesh | InstancedMesh)[] = [];
  private readonly mats: MeshBasicMaterial[] = [];
  private readonly alphas: number[] = [];
  private readonly tones: Tone[] = [];
  private readonly base: Mesh;
  private readonly baseMat: MeshBasicMaterial;
  private readonly lines: Color[] = [new Color(), new Color(), new Color(), new Color()];
  private disposed = false;

  constructor(readonly kind: HoloKind) {
    this.assets = assetsFor(kind);
    this.root.rotation.y = Math.PI / 4;
    this.root.visible = false;
    this.root.frustumCulled = false;
    this.body.rotation.x = -0.5;
    this.baseMat = this.newMat();
    this.base = new Mesh(baseGeo(), this.baseMat);
    this.base.frustumCulled = false;
    this.base.renderOrder = 9;
    this.root.add(this.base);
    this.root.add(this.body);
    this.assets.parts.forEach((p, i) => {
      const mat = this.newMat();
      let obj: Mesh | InstancedMesh;
      if (p.count && p.count > 0) {
        const im = new InstancedMesh(p.geo, mat, p.count);
        im.instanceMatrix.setUsage(DynamicDrawUsage);
        for (let k = 0; k < p.count; k++) {
          const v = p.shades?.[k] ?? 1;
          im.setColorAt(k, _c.setRGB(v, v, v));
          im.setMatrixAt(k, _m.identity());
        }
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        obj = im;
      } else {
        obj = new Mesh(p.geo, mat);
      }
      obj.frustumCulled = false;
      obj.renderOrder = 10 + i;
      if (p.rot) obj.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
      this.body.add(obj);
      this.meshes.push(obj);
      this.mats.push(mat);
      this.alphas.push(p.alpha);
      this.tones.push(p.tone);
    });
  }

  private newMat(): MeshBasicMaterial {
    return new MeshBasicMaterial({ color: '#ffffff', vertexColors: true, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, side: DoubleSide });
  }

  mesh(i: number): Mesh {
    return this.meshes[i] as Mesh;
  }

  im(i: number): InstancedMesh {
    return this.meshes[i] as InstancedMesh;
  }

  /** Multiplies part i's opacity (0..1), for parts that fade on their own beat. */
  fade(i: number, k: number): void {
    this.mats[i].opacity = this.alphas[i] * this.level * (k < 0 ? 0 : k > 1 ? 1 : k);
  }

  /**
   * Recolour for another agent: the agent's colour made vivid, a deeper accent tone (on the white studio a
   * lighter tint would vanish, so "hot" leans toward ink instead of white) and the ink tone.
   */
  setColor(hex: string): void {
    const base = vivid(safeHex(hex, C.accent), 1, this.lines[0]);
    this.lines[1].copy(base);
    this.lines[2].copy(base).lerp(INK, 0.18);
    this.lines[3].copy(INK);
    this.baseMat.color.copy(base);
    for (let i = 0; i < this.mats.length; i++) {
      const tone = this.tones[i];
      this.mats[i].color.copy(tone === 'line' ? this.lines[0] : tone === 'fill' ? this.lines[1] : tone === 'hot' ? this.lines[2] : this.lines[3]);
    }
  }

  /**
   * Pose for this frame. `t` is hologram time in seconds; `calm` shows the finished pose with no
   * rising, scaling or bobbing (reduced motion), fading by opacity only.
   */
  place(level: number, t: number, calm: boolean): void {
    this.level = level;
    const on = level > 0.002;
    this.root.visible = on;
    if (!on) return;
    const e = calm ? 1 : smooth(level);
    const bob = calm ? 0 : Math.sin(t * 1.3) * 0.025;
    this.body.position.y = BODY_Y - (1 - e) * 0.4 + bob;
    this.body.scale.setScalar(BODY_SCALE * (0.55 + 0.45 * e));
    this.base.scale.setScalar(calm ? 1 : 0.45 + 0.55 * e);
    this.baseMat.opacity = 0.55 * level;
    for (let i = 0; i < this.mats.length; i++) this.mats[i].opacity = this.alphas[i] * level;
    this.assets.update(this, calm ? STILL_T : t);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeFromParent();
    for (const m of this.mats) m.dispose();
    this.baseMat.dispose();
    for (const o of this.meshes) if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
  }
}
