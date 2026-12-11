// The studio's 3D figures: one shared react-three-fiber canvas behind Home's studio, one
// figure per agent, each a 3D build of the little Claude Code character from the terminal: a wide, squat body of small
// rounded voxels in Claude's terracotta (each agent a shade between terracotta and peach, every voxel a hair lighter
// or darker so it reads as crafted pixel art), two dark vertical eye blocks set into the face, block arms at the sides
// and four short block legs (mission/figure.ts CLAWD_GRID). Each agent has one small block accessory in its own colour
// on or beside it (mission/figure.ts FIGURE_LOOKS): a headset, square glasses, a hard hat, a beret, a clipboard and so
// on. Matte satin materials (no clearcoat, no gloss, no outlines), a soft key, fill and rim light, a soft contact
// shadow. Figures turn a little toward the middle of the studio, so their sides show and they read as 3D.
//
// Everything here is drawing only. The canvas is aria-hidden; the buttons, names and states are HTML laid over it by
// mission/Studio.tsx from the same layout (mission/figure.ts studioLayout), so focus, hover and clicks never depend on
// WebGL. Poses blend (mission/figure.ts POSE_TARGET and ease), so nothing snaps; under reduced motion poses switch at
// once and nothing bobs, blinks, looks around, taps or hops.
//
// Performance: one rounded-voxel geometry for every block; each figure's body, arms and legs are instanced meshes
// (about 350 voxels, the body only its outer shell), so fourteen figures are a few dozen draw calls. Accessory
// geometry is built once per kind on first use. The floor shadows are one instanced mesh for all figures. The canvas
// draws on demand: every frame while anything moves, about 24 frames a second while every figure only breathes, once
// per change under reduced motion, and not at all while the tab is hidden or the studio is scrolled away. The pixel
// ratio is capped so the drawing buffer stays under about six million pixels.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  AdditiveBlending,
  CanvasTexture,
  CircleGeometry,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  Object3D,
  PlaneGeometry,
  Quaternion,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
  type Scene,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { CLAWD_GRID, POSE_TARGET, TILT, clawdCells, ease, trimHex, type FigureLook, type FigurePose, type FigureProp, type PoseTarget } from './figure.ts';

export interface FigureSlot {
  id: string;
  /** The agent's colour (studioColor), for the accessory, the screen glow and the thinking dots. */
  color: string;
  /** Which accessory, which shade of clay, and how large (mission/figure.ts figureLook). */
  look: FigureLook;
  pose: FigurePose;
  /** Where the feet touch the floor (canvas pixels from the top left) and pixels per figure unit. */
  x: number;
  y: number;
  scale: number;
  /** Bumps when an assignment lands on the figure: it looks up, then gets to work. */
  cue: number;
  /** The pointer or focus is on this figure: it turns a little toward you. */
  hot: boolean;
  /** Depth (pixels toward the back): a copy stands behind its agent. */
  z?: number;
  /**
   * A copy of a busy agent (2026-12-04): one more piece of work the same agent is doing at once. It pops out of the
   * agent's own figure at (fromX, fromY) and slides to its place beside it.
   */
  copyOf?: { fromX: number; fromY: number };
}

export interface Figures3DProps {
  slots: FigureSlot[];
  width: number;
  height: number;
  reduced: boolean;
  /** False while the tab is hidden or the studio is off screen: nothing draws. */
  active: boolean;
  onFail: (err: unknown) => void;
}

// ---------------------------------------------------------------- colours

/** Resting clay leans toward this (a little quieter, never grey). */
const QUIET_TO = new Color('#C9A291');
/** A stopped figure leans toward this warm stone. */
const STONE = new Color('#9C8B84');
const EYE = '#1F1612';
const LAPTOP = '#4A4846';
const LID = '#5C5A57';
const METAL = '#A3A19E';
const GRAPHITE = '#3C3A38';
const PAPER = '#EFEAE3';
const WOOD = '#8B5E43';
const LIVE_ORANGE = '#FD6029';
const SPARK = '#F7F6F3'; // the small bright details (the tie bar, the bolt): white, no yellow

// ---------------------------------------------------------------- the voxel grid (figure units: the top is 1)

/** One voxel: the character is 10 voxels tall. */
const VOX = 0.1;
const ROWS = CLAWD_GRID.length;
/** The body is this many voxels deep; arms and legs are three. */
const DEPTH = 5;
/** The grid is symmetric about column 8.5. */
const colX = (col: number) => (col - 8.5) * VOX;
const rowY = (row: number) => (ROWS - 0.5 - row) * VOX;
const layerZ = (k: number, depth: number) => (k - (depth - 1) / 2) * VOX;
/** The front face of the body, its half width and its top. */
const FRONT = (DEPTH / 2) * VOX;
const HALF_W = 0.6;
const TOP = ROWS * VOX;
/** The body sits on two rows of legs. */
const LEG_TOP = 2 * VOX;

/** A small, steady per-voxel shade from the voxel's place (0 to 1), so the clay looks hand-set, never noisy. */
function jitter(a: number, b: number, c: number): number {
  const v = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return v - Math.floor(v);
}

interface Voxel {
  x: number;
  y: number;
  z: number;
  shade: number;
}

/** The body's outer shell (the inside is never seen), the eyes, the arms (relative to their shoulders) and the legs. */
function buildVoxels() {
  const cells = clawdCells();
  const body = new Set(cells.filter((c) => c.kind === '#' || c.kind === 'e').map((c) => `${c.col},${c.row}`));
  const isBody = (col: number, row: number, k: number) => k >= 0 && k < DEPTH && body.has(`${col},${row}`);
  const bodyVox: Voxel[] = [];
  for (const c of cells) {
    if (c.kind !== '#' && c.kind !== 'e') continue;
    for (let k = 0; k < DEPTH; k++) {
      // The eye cells are dark blocks set into the front layer (drawn apart, so they can blink).
      if (c.kind === 'e' && k === DEPTH - 1) continue;
      const shell = c.kind === 'e' || !isBody(c.col - 1, c.row, k) || !isBody(c.col + 1, c.row, k) || !isBody(c.col, c.row - 1, k) || !isBody(c.col, c.row + 1, k) || !isBody(c.col, c.row, k - 1) || !isBody(c.col, c.row, k + 1);
      if (shell) bodyVox.push({ x: colX(c.col), y: rowY(c.row), z: layerZ(k, DEPTH), shade: jitter(c.col, c.row, k) });
    }
  }
  const eyes = [...new Set(cells.filter((c) => c.kind === 'e').map((c) => c.col))].map((col) => {
    const rows = cells.filter((c) => c.kind === 'e' && c.col === col).map((c) => rowY(c.row));
    return { x: colX(col), y: (Math.min(...rows) + Math.max(...rows)) / 2 };
  });
  const armCells = cells.filter((c) => c.kind === 'R');
  const armY = armCells.reduce((s, c) => s + rowY(c.row), 0) / Math.max(1, armCells.length);
  // Arms: three voxels deep, centred; positions relative to the shoulder (the body's side at the arm's middle).
  const arm = (kind: 'L' | 'R'): Voxel[] => {
    const shoulderX = kind === 'L' ? -HALF_W : HALF_W;
    const out: Voxel[] = [];
    for (const c of cells) if (c.kind === kind) for (let k = 0; k < 3; k++) out.push({ x: colX(c.col) - shoulderX, y: rowY(c.row) - armY, z: layerZ(k, 3), shade: jitter(c.col, c.row, k + 9) });
    return out;
  };
  const legs: Voxel[] = [];
  for (const c of cells) if (c.kind === 'F') for (let k = 0; k < 3; k++) legs.push({ x: colX(c.col), y: rowY(c.row), z: layerZ(k, 3), shade: jitter(c.col, c.row, k + 21) });
  return { bodyVox, eyes, armL: arm('L'), armR: arm('R'), armY, legs };
}

const VOXELS = buildVoxels();
const EYE_Y = VOXELS.eyes[0]?.y ?? 0.7;
const EYE_X = Math.abs(VOXELS.eyes[0]?.x ?? 0.35);

// ---------------------------------------------------------------- shared geometry and materials

interface Shared {
  voxel: BufferGeometry;
  eye: BufferGeometry;
  laptop: BufferGeometry;
  lid: BufferGeometry;
  deck: BufferGeometry;
  emblem: BufferGeometry;
  dot: BufferGeometry;
  shadow: BufferGeometry;
  spill: BufferGeometry;
  eyeMat: MeshStandardMaterial;
  laptopMat: MeshStandardMaterial;
  lidMat: MeshStandardMaterial;
  metalMat: MeshStandardMaterial;
  graphiteMat: MeshStandardMaterial;
  paperMat: MeshStandardMaterial;
  woodMat: MeshStandardMaterial;
  sparkMat: MeshStandardMaterial;
  lensMat: MeshStandardMaterial;
  shadowMat: MeshBasicMaterial;
  glowTex: CanvasTexture;
  /** Accessory geometry, built once per kind on first use. */
  geo: (key: string, make: () => BufferGeometry) => BufferGeometry;
  dispose: () => void;
}

function radialTexture(stops: [number, string][]): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, color] of stops) grad.addColorStop(at, color);
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  }
  return new CanvasTexture(c);
}

const LAP_W = 0.58;
const LAP_D = 0.32;
const LAP_Z = FRONT + 0.06 + LAP_D / 2;

function makeShared(): Shared {
  const satin = (color: string, roughness = 0.78) => new MeshStandardMaterial({ color, roughness, metalness: 0 });
  // A gentle warm contact shadow for the light stage (the dark studio used a much deeper one).
  const shadowTex = radialTexture([
    [0, 'rgba(60,40,28,0.34)'],
    [0.45, 'rgba(60,40,28,0.16)'],
    [1, 'rgba(60,40,28,0)'],
  ]);
  const cache = new Map<string, BufferGeometry>();
  const s: Omit<Shared, 'dispose' | 'geo'> = {
    voxel: new RoundedBoxGeometry(VOX * 0.975, VOX * 0.975, VOX * 0.975, 2, VOX * 0.13),
    eye: new RoundedBoxGeometry(VOX * 0.86, VOX * 1.86, VOX * 0.9, 2, VOX * 0.18),
    laptop: new RoundedBoxGeometry(LAP_W, 0.04, LAP_D, 2, 0.014),
    lid: new RoundedBoxGeometry(LAP_W, 0.024, LAP_D, 2, 0.01),
    deck: new PlaneGeometry(LAP_W * 0.8, LAP_D * 0.55),
    emblem: new PlaneGeometry(0.07, 0.07),
    dot: new RoundedBoxGeometry(0.075, 0.075, 0.075, 2, 0.018),
    shadow: new PlaneGeometry(2.3, 1.2),
    spill: new PlaneGeometry(1.1, 0.7),
    eyeMat: satin(EYE, 0.6),
    laptopMat: satin(LAPTOP, 0.55),
    lidMat: satin(LID, 0.55),
    metalMat: new MeshStandardMaterial({ color: METAL, roughness: 0.5, metalness: 0.25 }),
    graphiteMat: satin(GRAPHITE, 0.65),
    paperMat: satin(PAPER, 0.85),
    woodMat: satin(WOOD, 0.8),
    sparkMat: new MeshStandardMaterial({ color: SPARK, roughness: 0.6, metalness: 0, emissive: SPARK, emissiveIntensity: 0.12 }),
    lensMat: new MeshStandardMaterial({ color: '#EEECE8', roughness: 0.3, metalness: 0, transparent: true, opacity: 0.4, depthWrite: false }),
    shadowMat: new MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, toneMapped: false }),
    glowTex: radialTexture([
      [0, 'rgba(255,255,255,0.9)'],
      [0.4, 'rgba(255,255,255,0.35)'],
      [1, 'rgba(255,255,255,0)'],
    ]),
  };
  return {
    ...s,
    geo: (key, make) => {
      let g = cache.get(key);
      if (!g) {
        g = make();
        cache.set(key, g);
      }
      return g;
    },
    dispose: () => {
      for (const v of Object.values(s)) (v as { dispose?: () => void }).dispose?.();
      for (const g of cache.values()) g.dispose();
      cache.clear();
      shadowTex.dispose();
    },
  };
}

// ---------------------------------------------------------------- accessories

/** A rounded block, w x h x d, at a place. */
function block(sh: Shared, mat: Material, w: number, h: number, d: number, x: number, y: number, z: number): Mesh {
  const key = `b${w.toFixed(3)}x${h.toFixed(3)}x${d.toFixed(3)}`;
  const m = new Mesh(
    sh.geo(key, () => new RoundedBoxGeometry(w, h, d, 2, Math.min(w, h, d) * 0.22)),
    mat,
  );
  m.position.set(x, y, z);
  return m;
}

/** A square frame of four bars on the face (glasses, a monocle). */
function frame(sh: Shared, mat: Material, cx: number, cy: number, w: number, h: number, t: number, z: number): Mesh[] {
  return [block(sh, mat, w, t, t, cx, cy + h / 2 - t / 2, z), block(sh, mat, w, t, t, cx, cy - h / 2 + t / 2, z), block(sh, mat, t, h, t, cx - w / 2 + t / 2, cy, z), block(sh, mat, t, h, t, cx + w / 2 - t / 2, cy, z)];
}

function boltShape(): Shape {
  const s = new Shape();
  s.moveTo(0.012, 0.05);
  s.lineTo(-0.026, -0.004);
  s.lineTo(-0.002, -0.004);
  s.lineTo(-0.014, -0.05);
  s.lineTo(0.028, 0.008);
  s.lineTo(0.004, 0.008);
  s.closePath();
  return s;
}

function shieldShape(w: number, h: number): Shape {
  const s = new Shape();
  s.moveTo(-w / 2, h / 2);
  s.lineTo(w / 2, h / 2);
  s.lineTo(w / 2, -h * 0.05);
  s.lineTo(0, -h / 2);
  s.lineTo(-w / 2, -h * 0.05);
  s.closePath();
  return s;
}

const extrude = (shape: Shape, depth: number) => new ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 2, curveSegments: 4 });

/** A blocky hard hat on top: a crown, a brim and a ridge. */
function hardHat(sh: Shared, accent: Material): Group {
  const g = new Group();
  g.add(block(sh, accent, 1.06, 0.16, 0.5, 0, TOP + 0.09, 0), block(sh, accent, 1.32, 0.04, 0.68, 0, TOP + 0.02, 0.04), block(sh, accent, 0.14, 0.06, 0.52, 0, TOP + 0.19, 0));
  return g;
}

interface PropParts {
  /** On the character (moves with its body). Heights are from the floor. */
  body?: Object3D[];
  /** On the floor beside its front left foot. */
  beside?: Object3D;
}

function buildProp(kind: FigureProp, sh: Shared, accent: MeshStandardMaterial): PropParts {
  const fz = FRONT + 0.02;
  switch (kind) {
    case 'tie':
      // The Chief: a long tie down the front, with a small gold bar.
      return { body: [block(sh, accent, 0.12, 0.08, 0.05, 0, 0.62, fz), block(sh, accent, 0.09, 0.26, 0.04, 0, 0.44, fz), block(sh, accent, 0.06, 0.06, 0.04, 0, 0.3, fz), block(sh, sh.sparkMat, 0.12, 0.025, 0.05, 0, 0.5, fz + 0.012)] };
    case 'headset': {
      const parts: Object3D[] = [block(sh, sh.graphiteMat, 1.3, 0.05, 0.09, 0, TOP + 0.06, -0.02)];
      for (const side of [-1, 1]) parts.push(block(sh, sh.graphiteMat, 0.05, 0.3, 0.09, side * 0.645, TOP - 0.1, -0.02), block(sh, accent, 0.1, 0.24, 0.24, side * 0.66, EYE_Y, 0));
      parts.push(block(sh, sh.graphiteMat, 0.04, 0.04, 0.3, -0.68, EYE_Y - 0.1, 0.17), block(sh, sh.graphiteMat, 0.24, 0.04, 0.04, -0.56, EYE_Y - 0.14, FRONT + 0.05), block(sh, accent, 0.08, 0.08, 0.08, -0.42, EYE_Y - 0.14, FRONT + 0.05));
      return { body: parts };
    }
    case 'glasses': {
      const parts: Object3D[] = [];
      for (const side of [-1, 1]) parts.push(...frame(sh, accent, side * EYE_X, EYE_Y, 0.26, 0.32, 0.04, fz + 0.01), block(sh, accent, 0.04, 0.04, 0.42, side * (HALF_W + 0.02), EYE_Y + 0.06, 0.06));
      parts.push(block(sh, accent, EYE_X * 2 - 0.26, 0.04, 0.04, 0, EYE_Y + 0.06, fz + 0.01));
      return { body: parts };
    }
    case 'monocle': {
      const parts: Object3D[] = [...frame(sh, sh.sparkMat, -EYE_X, EYE_Y, 0.26, 0.32, 0.04, fz + 0.01)];
      const lens = new Mesh(sh.geo('mono-lens', () => new PlaneGeometry(0.2, 0.26)), sh.lensMat);
      lens.position.set(-EYE_X, EYE_Y, fz + 0.012);
      parts.push(lens);
      for (let i = 0; i < 4; i++) parts.push(block(sh, sh.sparkMat, 0.03, 0.03, 0.03, -EYE_X + 0.08 + i * 0.035, EYE_Y - 0.2 - i * 0.06, fz + 0.01));
      const book = new Group();
      book.add(block(sh, accent, 0.2, 0.26, 0.07, 0, 0.13, 0), block(sh, sh.paperMat, 0.18, 0.24, 0.072, 0.012, 0.13, 0), block(sh, sh.paperMat, 0.1, 0.04, 0.01, 0, 0.17, 0.038));
      book.rotation.y = 0.35;
      return { body: parts, beside: book };
    }
    case 'hardHat':
      return { body: [hardHat(sh, accent)] };
    case 'boltHat': {
      const hat = hardHat(sh, accent);
      const bolt = new Mesh(sh.geo('bolt', () => extrude(boltShape(), 0.01)), sh.sparkMat);
      bolt.position.set(0, TOP + 0.09, 0.255);
      bolt.scale.setScalar(1.7);
      hat.add(bolt);
      return { body: [hat] };
    }
    case 'beret': {
      const g = new Group();
      const cap = new Mesh(sh.geo('beret', () => new CylinderGeometry(0.5, 0.52, 0.09, 8)), accent);
      cap.rotation.y = Math.PI / 8;
      g.add(cap, block(sh, accent, 0.05, 0.07, 0.05, 0, 0.07, 0));
      g.position.set(-0.08, TOP + 0.05, 0);
      g.rotation.set(-0.06, 0, 0.12);
      g.scale.set(1, 1, 0.62);
      return { body: [g] };
    }
    case 'shield': {
      const badge = new Group();
      const plate = new Mesh(sh.geo('shield', () => extrude(shieldShape(0.22, 0.26), 0.02)), accent);
      const inner = new Mesh(sh.geo('shield-in', () => new ExtrudeGeometry(shieldShape(0.11, 0.13), { depth: 0.006, bevelEnabled: false })), sh.paperMat);
      inner.position.set(0, 0.02, 0.028);
      badge.add(plate, inner);
      badge.position.set(0.3, 0.4, FRONT);
      return { body: [badge] };
    }
    case 'bell': {
      const bow: Object3D[] = [block(sh, accent, 0.1, 0.12, 0.05, -0.07, 0.6, fz), block(sh, accent, 0.1, 0.12, 0.05, 0.07, 0.6, fz), block(sh, accent, 0.06, 0.07, 0.06, 0, 0.6, fz + 0.01)];
      const bell = new Group();
      const dome = new Mesh(sh.geo('bell-dome', () => new SphereGeometry(0.1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)), accent);
      dome.position.y = 0.04;
      bell.add(block(sh, sh.graphiteMat, 0.24, 0.04, 0.2, 0, 0.02, 0), dome, block(sh, sh.metalMat, 0.04, 0.04, 0.04, 0, 0.16, 0));
      return { body: bow, beside: bell };
    }
    case 'magnifier': {
      const g = new Group();
      const ring = new Mesh(sh.geo('mag-ring', () => new TorusGeometry(0.1, 0.026, 6, 8)), accent);
      ring.position.y = 0.3;
      ring.rotation.z = Math.PI / 8;
      const lens = new Mesh(sh.geo('mag-lens', () => new CircleGeometry(0.095, 8)), sh.lensMat);
      lens.position.y = 0.3;
      lens.rotation.z = Math.PI / 8;
      g.add(block(sh, sh.graphiteMat, 0.16, 0.03, 0.16, 0, 0.015, 0), block(sh, accent, 0.05, 0.2, 0.05, 0, 0.12, 0), ring, lens);
      g.rotation.y = 0.35;
      return { beside: g };
    }
    case 'clipboard': {
      const g = new Group();
      g.add(block(sh, accent, 0.24, 0.32, 0.03, 0, 0.16, 0), block(sh, sh.paperMat, 0.19, 0.24, 0.032, 0, 0.145, 0.003), block(sh, sh.metalMat, 0.1, 0.04, 0.04, 0, 0.31, 0.005));
      for (let i = 0; i < 3; i++) {
        const y = 0.225 - i * 0.06;
        g.add(block(sh, accent, 0.03, 0.03, 0.01, -0.06, y, 0.022), block(sh, sh.eyeMat, 0.09, 0.016, 0.006, 0.03, y, 0.02));
      }
      g.rotation.set(-0.22, 0.3, 0);
      return { beside: g };
    }
    case 'wrench': {
      const g = new Group();
      g.add(block(sh, sh.graphiteMat, 0.16, 0.03, 0.16, 0, 0.015, 0), block(sh, accent, 0.07, 0.15, 0.06, 0, 0.1, 0), block(sh, sh.metalMat, 0.05, 0.14, 0.035, 0, 0.24, 0), block(sh, sh.metalMat, 0.16, 0.05, 0.035, 0, 0.33, 0), block(sh, sh.metalMat, 0.045, 0.08, 0.035, -0.06, 0.38, 0), block(sh, sh.metalMat, 0.045, 0.08, 0.035, 0.06, 0.38, 0));
      g.rotation.set(0, 0.3, 0.1);
      return { beside: g };
    }
    case 'stamp': {
      const g = new Group();
      g.add(block(sh, accent, 0.22, 0.04, 0.16, 0, 0.02, 0), block(sh, sh.woodMat, 0.18, 0.07, 0.13, 0, 0.075, 0), block(sh, sh.woodMat, 0.05, 0.1, 0.05, 0, 0.16, 0), block(sh, accent, 0.11, 0.08, 0.11, 0, 0.245, 0));
      g.rotation.y = 0.35;
      return { beside: g };
    }
    case 'megaphone': {
      const g = new Group();
      const horn = new Mesh(sh.geo('mg-horn', () => new CylinderGeometry(0.13, 0.05, 0.28, 8)), accent);
      horn.rotation.y = Math.PI / 8;
      const rim = new Mesh(sh.geo('mg-rim', () => new CylinderGeometry(0.135, 0.135, 0.03, 8)), sh.paperMat);
      rim.position.y = 0.14;
      rim.rotation.y = Math.PI / 8;
      const inner = new Group();
      inner.add(horn, rim);
      inner.position.set(-0.02, 0.15, 0);
      inner.rotation.set(-0.35, 0, 1.25);
      g.add(inner, block(sh, sh.graphiteMat, 0.05, 0.1, 0.05, 0.02, 0.05, -0.03));
      return { beside: g };
    }
    default:
      return {};
  }
}

/** Relative luminance (WCAG) of a colour in sRGB. */
function luminance(c: Color): number {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const srgb = c.clone().convertLinearToSRGB();
  return 0.2126 * lin(srgb.r) + 0.7152 * lin(srgb.g) + 0.0722 * lin(srgb.b);
}

/** A colour the glow can show on a dark ground: very dark agent colours are lifted so the screen still reads. */
function glowColor(hex: string): Color {
  const c = new Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  if (hsl.l < 0.5) c.setHSL(hsl.h, hsl.s, 0.58);
  return c;
}

// ---------------------------------------------------------------- one figure

interface Rig {
  id: string;
  key: string;
  root: Object3D;
  turn: Group;
  shift: Group;
  lean: Group;
  torso: Group;
  eyes: Mesh[];
  armL: Group;
  armR: Group;
  laptop: Group;
  lid: Group;
  dots: Mesh[];
  dotGroup: Group;
  bodyMat: MeshStandardMaterial;
  accentMat: MeshStandardMaterial;
  glowMat: MeshBasicMaterial;
  spillMat: MeshBasicMaterial;
  spill: Mesh;
  deck: Mesh;
  tint: Color;
  quiet: Color;
  accent: Color;
  cur: PoseTarget;
  hot: number;
  pose: FigurePose;
  hopT: number;
  cue: number;
  cueT: number;
  seed: number;
  phase: number;
  nextBlink: number;
  /** 0 to 1 while a copy pops out of its agent; 1 when settled. Home and start are scene positions. */
  spawn: number;
  home: Vector3;
  homeScale: number;
  from: Vector3;
  blinkT: number;
  dispose: () => void;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

// The accessory colour is in the key, so changing it in the agent editor rebuilds the figure in its new colour.
const rigKey = (slot: FigureSlot) => `${slot.color}|${slot.look.prop}|${slot.look.tint}|${slot.look.trim ?? ''}|${slot.look.color ?? ''}`;
const _o = new Object3D();
const _shade = new Color();

/** A set of voxels as one instanced mesh, each voxel a hair lighter or darker than the clay. */
function voxels(sh: Shared, mat: Material, list: Voxel[], dy = 0): InstancedMesh {
  const m = new InstancedMesh(sh.voxel, mat, list.length);
  list.forEach((v, i) => {
    _o.position.set(v.x, v.y + dy, v.z);
    _o.updateMatrix();
    m.setMatrixAt(i, _o.matrix);
    const l = 0.955 + 0.045 * v.shade;
    m.setColorAt(i, _shade.setRGB(l, l, l));
  });
  m.instanceMatrix.needsUpdate = true;
  if (m.instanceColor) m.instanceColor.needsUpdate = true;
  return m;
}

function makeRig(slot: FigureSlot, sh: Shared): Rig {
  const { id, color, look } = slot;
  const tint = new Color(look.tint);
  const quiet = tint.clone().lerp(QUIET_TO, 0.42);
  // The accessory keeps its own trim (orange, black, white or grey); the screen glow and the thinking dots are the live
  // orange for every agent.
  const accent = new Color(trimHex(look));
  void color;
  const bodyMat = new MeshStandardMaterial({ color: tint, roughness: 0.8, metalness: 0 });
  const accentMat = new MeshStandardMaterial({ color: accent, roughness: 0.72, metalness: 0 });
  const glowMat = new MeshBasicMaterial({ color: glowColor(LIVE_ORANGE), transparent: true, opacity: 0, toneMapped: false, depthWrite: false });
  const emblemMat = new MeshBasicMaterial({ color: glowColor(LIVE_ORANGE), toneMapped: false });
  const spillMat = new MeshBasicMaterial({ color: glowColor(LIVE_ORANGE), map: sh.glowTex, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, blending: AdditiveBlending });

  // root (placed, tilted) > turn (toward the middle, toward you on hover, a look around) > shift (lift, hop) > lean > torso.
  const root = new Object3D();
  const turn = new Group();
  const shift = new Group();
  const lean = new Group();
  const torso = new Group();
  root.add(turn);
  turn.add(shift);
  shift.add(lean);
  lean.add(torso);

  // The legs stay on the floor; the body rides on them (it squashes about the top of the legs).
  turn.add(voxels(sh, bodyMat, VOXELS.legs));
  torso.position.y = LEG_TOP;
  torso.add(voxels(sh, bodyMat, VOXELS.bodyVox, -LEG_TOP));

  // The eyes: two dark vertical blocks set a little into the face; a blink squashes them.
  const eyes = VOXELS.eyes.map((e) => {
    const m = new Mesh(sh.eye, sh.eyeMat);
    m.position.set(e.x, e.y - LEG_TOP, FRONT - VOX * 0.58);
    torso.add(m);
    return m;
  });

  const arm = (list: Voxel[], side: -1 | 1) => {
    const pivot = new Group();
    pivot.position.set(side * HALF_W, VOXELS.armY - LEG_TOP, 0);
    pivot.add(voxels(sh, bodyMat, list));
    torso.add(pivot);
    return pivot;
  };
  const armL = arm(VOXELS.armL, -1);
  const armR = arm(VOXELS.armR, 1);

  // The accessory: on the body (heights are from the floor, so less the legs), or on the floor beside it.
  const prop = buildProp(look.prop, sh, accentMat);
  for (const o of prop.body ?? []) {
    o.position.y -= LEG_TOP;
    torso.add(o);
  }
  if (prop.beside) {
    prop.beside.position.set(-0.62, 0, 0.5);
    turn.add(prop.beside);
  }
  const hatted = look.prop === 'hardHat' || look.prop === 'boltHat' || look.prop === 'beret' || look.prop === 'headset';

  // The thinking dots over the head (and over any hat), small blocks in the agent's colour.
  const dotGroup = new Group();
  dotGroup.position.set(0, (hatted ? TOP + 0.34 : TOP + 0.2) - LEG_TOP, 0);
  const dots = [-1, 0, 1].map((i) => {
    const d = new Mesh(sh.dot, emblemMat);
    d.position.x = i * 0.13;
    dotGroup.add(d);
    return d;
  });
  torso.add(dotGroup);

  // The laptop, on the floor in front: it comes out only for work. The lid hinges at the edge nearest you, its
  // screen facing the figure; a glowing keyboard, a glowing square on the lid's back and a soft halo in the agent's colour.
  const laptop = new Group();
  laptop.position.set(0, 0, LAP_Z);
  const base = new Mesh(sh.laptop, sh.laptopMat);
  base.position.y = 0.02;
  laptop.add(base);
  const lid = new Group();
  lid.position.set(0, 0.04, LAP_D / 2);
  const lidMesh = new Mesh(sh.lid, sh.lidMat);
  lidMesh.position.set(0, 0.012, -LAP_D / 2);
  lid.add(lidMesh);
  const emblem = new Mesh(sh.emblem, emblemMat);
  emblem.position.set(0, 0.025, -LAP_D / 2);
  emblem.rotation.x = -Math.PI / 2;
  lid.add(emblem);
  laptop.add(lid);
  const deck = new Mesh(sh.deck, glowMat);
  deck.position.set(0, 0.041, -0.02);
  deck.rotation.x = -Math.PI / 2;
  laptop.add(deck);
  const spill = new Mesh(sh.spill, spillMat);
  spill.position.set(0, 0.34, -0.12);
  spill.renderOrder = 2;
  laptop.add(spill);
  turn.add(laptop);

  const seed = hash(id);
  return {
    id,
    key: rigKey(slot),
    root,
    turn,
    shift,
    lean,
    torso,
    eyes,
    armL,
    armR,
    laptop,
    lid,
    dots,
    dotGroup,
    bodyMat,
    accentMat,
    glowMat,
    spillMat,
    spill,
    deck,
    tint,
    quiet,
    accent,
    cur: { ...POSE_TARGET.idle },
    hot: 0,
    pose: 'idle',
    hopT: Infinity,
    cue: 0,
    cueT: Infinity,
    seed,
    phase: seed * Math.PI * 2,
    nextBlink: 1.5 + seed * 4,
    spawn: 1,
    home: new Vector3(),
    homeScale: 1,
    from: new Vector3(),
    blinkT: Infinity,
    dispose: () => {
      bodyMat.dispose();
      accentMat.dispose();
      glowMat.dispose();
      emblemMat.dispose();
      spillMat.dispose();
      root.traverse((o) => {
        if (o instanceof InstancedMesh) o.dispose();
      });
    },
  };
}

const KEYS = Object.keys(POSE_TARGET.idle) as (keyof PoseTarget)[];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const _c = new Color();

/** One frame for one figure. Returns true while anything on it still moves beyond breathing. */
function stepRig(r: Rig, slot: FigureSlot, dt: number, t: number, reduced: boolean, faceYaw: number): boolean {
  const target = POSE_TARGET[slot.pose];
  let moving = false;
  if (slot.pose !== r.pose) {
    if (slot.pose === 'finished' && !reduced) r.hopT = 0;
    r.pose = slot.pose;
  }
  if (slot.cue !== r.cue) {
    r.cue = slot.cue;
    if (!reduced) r.cueT = 0;
  }
  for (const k of KEYS) {
    const next = reduced ? target[k] : ease(r.cur[k], target[k], dt, k === 'lid' || k === 'aside' ? 4.5 : 5.5);
    if (next !== target[k]) moving = true;
    r.cur[k] = next;
  }
  const hotT = slot.hot ? 1 : 0;
  r.hot = reduced ? hotT : ease(r.hot, hotT, dt, 8);
  if (r.hot !== hotT) moving = true;
  const c = r.cur;
  const live = !reduced;

  // The hop (finished): two small bounces, the second smaller, with a squash on each landing.
  let hop = 0;
  let squash = 0;
  if (live && r.hopT < 1.1) {
    r.hopT += dt;
    const h = r.hopT;
    if (h < 0.42) hop = 0.2 * Math.sin((Math.PI * h) / 0.42);
    else if (h < 0.74) hop = 0.07 * Math.sin((Math.PI * (h - 0.42)) / 0.32);
    if (h < 0.06 || (h > 0.4 && h < 0.48) || (h > 0.72 && h < 0.8)) squash = 0.06;
    moving = true;
  }
  // The look up (an assignment landed): a quick lift and lean back, then back to work.
  let look = 0;
  if (live && r.cueT < 0.8) {
    r.cueT += dt;
    look = Math.sin((Math.PI * Math.min(r.cueT, 0.8)) / 0.8);
    moving = true;
  }

  // Resting: a slow bob, and now and then a slow look to one side.
  let yaw = 0;
  let bob = 0;
  if (live && c.calm > 0.01) {
    bob = 0.012 * Math.sin(t * 1.1 + r.phase) * c.calm;
    const ll = 10 + r.seed * 5;
    const k = Math.floor((t + r.seed * 7) / ll);
    const ul = ((t + r.seed * 7) % ll) / ll;
    if (ul > 0.55 && ul < 0.85) {
      yaw = Math.sin((Math.PI * (ul - 0.55)) / 0.3) * 0.32 * (k % 2 ? 1 : -1) * c.calm;
      moving = true;
    }
  }

  const breathe = live ? Math.sin(t * 1.7 + r.phase) * (1 - c.calm) : 0;
  r.turn.rotation.y = faceYaw * (1 - r.hot) + 0.3 * r.hot + yaw;
  r.shift.position.y = 0.05 * c.rise + hop + bob + 0.04 * look + (live ? 0.006 * c.typing * Math.sin(t * 13 + r.phase) : 0);
  r.lean.rotation.x = c.lean - 0.1 * look;
  r.lean.rotation.z = 0.06 * c.grey;
  const sy = (1 + 0.01 * breathe) * (1 - 0.08 * c.squash - squash);
  r.torso.scale.set(1 + 0.025 * c.squash + squash * 0.6, sy, 1 + 0.025 * c.squash + squash * 0.6);

  // Arms: out at the sides, forward to the keys (tapping), one up and waving, both up, or hanging down. The left arm
  // points along -x: turning it about y by a positive angle swings it forward, about z by a negative angle lifts it.
  const type = live ? c.typing : 0;
  const wave = live ? Math.sin(t * 2.6 + r.phase) * 0.18 * c.raiseR : 0;
  const tap = (p: number) => 0.18 * type * Math.max(0, Math.sin(t * 13 + p));
  let zL = lerp(0, -1.05, c.cheer);
  let zR = lerp(0, 1.05, c.cheer);
  zR = lerp(zR, 1.4, c.raiseR) + wave;
  zL = lerp(zL, 0.55, c.droop);
  zR = lerp(zR, -0.55, c.droop);
  r.armL.rotation.set(0, 1.15 * c.reach, zL + tap(r.phase));
  r.armR.rotation.set(0, -1.15 * c.reach, zR - tap(r.phase + Math.PI));
  const armY = VOXELS.armY - LEG_TOP - 0.04 * c.droop;
  // Raised arms ride up the side, so a hand up reaches the top corner of the head.
  r.armL.position.y = armY + 0.16 * c.cheer;
  r.armR.position.y = armY + 0.16 * c.cheer + 0.24 * c.raiseR * (1 - c.cheer);
  // A raised arm moves out a little so it clears the body's side.
  r.armL.position.x = -HALF_W - 0.06 * c.cheer;
  r.armR.position.x = HALF_W + 0.06 * Math.max(c.cheer, c.raiseR);

  // The laptop: out and open only while working.
  const out = 1 - c.aside;
  r.laptop.visible = out > 0.01;
  r.laptop.scale.setScalar(Math.max(0.001, 0.4 + 0.6 * out));
  r.laptop.position.z = LAP_Z + 0.12 * (1 - out);
  r.lid.rotation.x = 1.9 * c.lid;
  r.glowMat.opacity = 0.85 * c.glow * (live ? 0.9 + 0.1 * Math.sin(t * 3.1 + r.phase) : 1);
  r.deck.visible = c.glow > 0.01;
  r.spillMat.opacity = 0.5 * c.glow * c.lid * out * (live ? 0.88 + 0.12 * Math.sin(t * 2.3 + r.phase) : 1);
  r.spill.visible = r.spillMat.opacity > 0.01;

  // The clay: a little quieter at rest, greyed toward stone when stopped; the accessory quietens with it.
  r.bodyMat.color
    .copy(r.quiet)
    .lerp(r.tint, Math.min(1, Math.max(0, (c.sat - 0.7) / 0.3)))
    .lerp(STONE, 0.55 * c.grey);
  r.accentMat.color.copy(r.accent).lerp(_c.copy(STONE), 0.45 * c.grey);

  // The thinking dots: they rise in turn, and only while the figure works.
  r.dotGroup.visible = c.dots > 0.02;
  r.dotGroup.scale.setScalar(Math.max(0.001, c.dots));
  r.dots.forEach((d, i) => {
    d.position.y = live ? 0.04 * Math.max(0, Math.sin(t * 4.2 - i * 0.9)) : 0;
  });

  // Eyes: open, tired when stopped, and a blink (a quick squash of the eye blocks) every few seconds.
  let blink = 0;
  if (live) {
    if (t >= r.nextBlink) {
      r.blinkT = 0;
      r.nextBlink = t + 2.6 + ((Math.sin(t * 12.9898 + r.phase) + 1) / 2) * 3.6;
    }
    if (r.blinkT < 0.16) {
      r.blinkT += dt;
      blink = Math.sin((Math.PI * Math.min(r.blinkT, 0.16)) / 0.16);
      moving = true;
    }
  }
  const open = Math.max(0.12, c.eyes * (1 - 0.88 * blink));
  for (const e of r.eyes) e.scale.y = open;
  return moving || c.typing > 0.01 || c.raiseR > 0.01 || c.dots > 0.01;
}

// ---------------------------------------------------------------- the scene

/** The draw loop's wishes, shared with the driver outside the canvas. */
interface LoopState {
  busy: boolean;
  dirty: boolean;
}

const _m = new Matrix4();
const _local = new Matrix4();
const _p = new Vector3();
const _s = new Vector3();
const TILT_Q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), TILT);
const SHADOW_LOCAL = new Matrix4().makeRotationX(-Math.PI / 2).premultiply(new Matrix4().makeTranslation(0, 0.002, 0.12));

/** Figures turn a little toward the middle of the studio (at most this, radians), so their sides show. */
const FACE_TURN = 0.3;

function StudioScene({ slots, width, height, reduced, loop }: { slots: FigureSlot[]; width: number; height: number; reduced: boolean; loop: LoopState }) {
  const scene = useThree((s) => s.scene) as Scene;
  const shared = useMemo(makeShared, []);
  const rigs = useRef(new Map<string, Rig>());
  const born = useRef(performance.now());
  const holder = useMemo(() => new Group(), []);
  const n = Math.max(1, slots.length);
  const shadows = useMemo(() => {
    const m = new InstancedMesh(shared.shadow, shared.shadowMat, n);
    m.frustumCulled = false;
    m.renderOrder = -1;
    return m;
  }, [shared, n]);

  useEffect(() => {
    scene.add(holder);
    return () => {
      scene.remove(holder);
    };
  }, [scene, holder]);
  useEffect(() => {
    holder.add(shadows);
    return () => {
      holder.remove(shadows);
      shadows.dispose();
    };
  }, [shadows, holder]);
  useEffect(
    () => () => {
      for (const r of rigs.current.values()) r.dispose();
      rigs.current.clear();
      shared.dispose();
    },
    [shared],
  );

  // Place every figure and its shadow: on a layout change only.
  useEffect(() => {
    const seen = new Set<string>();
    slots.forEach((slot, i) => {
      seen.add(slot.id);
      let r = rigs.current.get(slot.id);
      if (r && r.key !== rigKey(slot)) {
        holder.remove(r.root);
        r.dispose();
        rigs.current.delete(slot.id);
        r = undefined;
      }
      if (!r) {
        r = makeRig(slot, shared);
        // A figure that appears takes its pose at once (a reload never replays a hop).
        r.pose = slot.pose;
        r.cur = { ...POSE_TARGET[slot.pose] };
        r.cue = slot.cue;
        // A copy pops out only when it appears while you watch; on a reload it simply stands there (like the hop).
        if (slot.copyOf && !reduced && performance.now() - born.current > 1200) {
          r.spawn = 0;
          r.from.set(slot.copyOf.fromX - width / 2, height / 2 - slot.copyOf.fromY, slot.z ?? 0);
        }
        rigs.current.set(slot.id, r);
        holder.add(r.root);
      }
      _p.set(slot.x - width / 2, height / 2 - slot.y, slot.z ?? 0);
      _s.setScalar(slot.scale * slot.look.size);
      r.home.copy(_p);
      r.homeScale = slot.scale * slot.look.size;
      if (r.spawn >= 1) {
        r.root.position.copy(_p);
        r.root.scale.copy(_s);
      }
      r.root.quaternion.copy(TILT_Q);
      _m.compose(_p, TILT_Q, _s);
      _local.multiplyMatrices(_m, SHADOW_LOCAL);
      shadows.setMatrixAt(i, _local);
    });
    shadows.count = slots.length;
    shadows.instanceMatrix.needsUpdate = true;
    for (const [id, r] of rigs.current) {
      if (seen.has(id)) continue;
      holder.remove(r.root);
      r.dispose();
      rigs.current.delete(id);
    }
    loop.dirty = true;
  }, [slots, width, height, shared, shadows, holder, loop, reduced]);

  const bySlot = useRef(new Map<string, FigureSlot>());
  bySlot.current = new Map(slots.map((s) => [s.id, s]));
  useEffect(() => {
    loop.dirty = true;
  }, [slots, reduced, loop]);

  useFrame((state, delta) => {
    const t = state.clock.elapsedTime;
    let busy = false;
    for (const [id, r] of rigs.current) {
      const slot = bySlot.current.get(id);
      if (!slot) continue;
      const faceYaw = width > 0 ? -FACE_TURN * Math.max(-1, Math.min(1, (slot.x - width / 2) / (width / 2))) : 0;
      if (stepRig(r, slot, delta, t, reduced, faceYaw)) busy = true;
      if (r.spawn < 1) {
        // A copy pops out of its agent: it slides from the agent's feet to its own place and grows, with a small overshoot.
        // Capped step: the first frame after a quiet spell can carry a long delta, which would skip the pop entirely.
        r.spawn = reduced ? 1 : Math.min(1, r.spawn + Math.min(delta, 1 / 30) / 0.6);
        const p = r.spawn;
        const slide = 1 - (1 - p) ** 3;
        const c1 = 1.70158;
        const grow = 1 + (c1 + 1) * (p - 1) ** 3 + c1 * (p - 1) ** 2;
        r.root.position.lerpVectors(r.from, r.home, slide);
        r.root.scale.setScalar(Math.max(0.001, r.homeScale * grow));
        busy = true;
      }
    }
    loop.busy = busy;
  });

  return (
    <>
      {/* Lit for the light stage: a warm white sky and a warm floor bounce, so the terracotta reads bright on white. */}
      <hemisphereLight args={['#fffaf4', '#e6e2de', 1.7]} />
      <directionalLight position={[-420, 760, 900]} intensity={2.6} color="#fff5ee" />
      <directionalLight position={[700, 220, 500]} intensity={0.8} color="#f4f2ee" />
      <directionalLight position={[120, 900, -900]} intensity={1.4} color="#ffe6d4" />
    </>
  );
}

/** Drives the on-demand canvas: every frame while something moves, a calm rate while figures only breathe. */
function Driver({ loop, active, reduced }: { loop: LoopState; active: boolean; reduced: boolean }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    if (!active) return undefined;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const every = reduced ? Infinity : loop.busy ? 0 : 1000 / 24;
      if (loop.dirty || now - last >= every - 2) {
        last = now;
        loop.dirty = false;
        invalidate();
      }
    };
    loop.dirty = true;
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, reduced, invalidate, loop]);
  return null;
}

const PIXEL_BUDGET = 6_000_000;
function capDpr(w: number, h: number): number {
  const device = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const cap = Math.sqrt(PIXEL_BUDGET / Math.max(1, w * h));
  return Math.max(0.75, Math.min(2, device, cap));
}

const GL = { antialias: true, alpha: true, powerPreference: 'high-performance' as const, toneMapping: NeutralToneMapping };

/** A WebGL context loss is real only while the canvas is still on the page and this component still owns it. */
export function isRealContextLoss(canvas: { isConnected: boolean }, disposed: boolean): boolean {
  return !disposed && canvas.isConnected;
}

export default function Figures3D({ slots, width, height, reduced, active, onFail }: Figures3DProps) {
  const loop = useMemo<LoopState>(() => ({ busy: true, dirty: true }), []);
  const fail = useRef(onFail);
  fail.current = onFail;
  // react-three-fiber forces a context loss on the old canvas when it unmounts (to free the GPU). That loss is ours,
  // not a failure: before this guard it switched the studio to the flat 2D figures for good after one page switch.
  const disposed = useRef(false);
  useLayoutEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
    };
  }, []);
  if (!(width > 0 && height > 0)) return null;
  return (
    <Canvas
      className="st-canvas"
      orthographic
      camera={{ zoom: 1, position: [0, 0, 1000], near: 1, far: 4000 }}
      dpr={capDpr(width, height)}
      gl={GL}
      frameloop="demand"
      style={{ width, height, pointerEvents: 'none' }}
      aria-hidden
      onCreated={(state) => {
        const canvas = state.gl.domElement;
        canvas.addEventListener('webglcontextlost', (e) => {
          e.preventDefault();
          if (!isRealContextLoss(canvas, disposed.current)) return;
          fail.current(new Error('The WebGL context was lost.'));
        });
      }}
    >
      <StudioScene slots={slots} width={width} height={height} reduced={reduced} loop={loop} />
      <Driver loop={loop} active={active} reduced={reduced} />
    </Canvas>
  );
}
