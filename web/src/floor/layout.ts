// Where everything stands on the floor. Pure functions of the agent list, units are metres, y up,
// the camera looks from the front right (+x, +z). No three.js or DOM here so it can be tested alone.
import type { AgentDef } from '../../../shared/types.ts';
import { NAV_DAIS, NAV_STATIC, NavGrid } from './nav.ts';

// ---------------------------------------------------------------- fixed pieces

export const PLATFORM = { w: 26, d: 16, h: 0.5, radius: 0.35 } as const;
/** Walkable area inside the platform edge (and inside the window walls). */
export const WALK = { minX: -12.45, maxX: 12.45, minZ: -7.55, maxZ: 7.55 } as const;
export const DAIS = { x: 0, z: -5, r: 1.6, h: 0.12 } as const;
/** The reception-height approvals counter at the front, and the orb hovering over it. */
export const APPROVALS = { x: 0, z: 3.6, r: 1.0, h: 1.0, orbY: 1.85 } as const;
export const ARC_CENTRE = { x: 0, z: -3 } as const;
export const WALL = { z: -7.45, maxWidth: 17, baseY: 0.12 } as const;
export const CONSOLE = { x: 10.5, z: 1, yaw: Math.PI / 4 } as const;
export const LOUNGE = { x: -10.1, z: 1.6, rx: 2.25, rz: 3.1 } as const;

/**
 * Seated workstations sized for the worker figure (Quaternius mannequin at FIGURE.scale, about 1.74 m): an
 * oak top at 0.73 m on a white frame, monitors on arms, and an office chair whose seat top (0.44 m) is where
 * the Sitting clips put the hips. `stand` is the spot the figure stands on to sit down (Sitting_Enter keeps
 * the feet there and lowers the hips about `seat - stand` behind it, onto the chair).
 */
export const DESK = {
  w: 1.5,
  d: 0.75,
  t: 0.035,
  topY: 0.73,
  monitorW: 0.62,
  monitorH: 0.37,
  monitorD: 0.028,
  monitorBottom: 0.97,
  monitorBack: -0.16,
  stand: 0.46,
  /** Chair seat centre in front of the desk centre. */
  seat: 0.75,
  seatY: 0.44,
  /** The keyboard's centre in front of the desk centre. */
  keyboard: 0.22,
} as const;
export const CHIEF_DESK = { w: 2.0, monitorW: 1.36 } as const;

// ---------------------------------------------------------------- the room around the desks

/** Window walls on the two far sides (back and left), floor-to-ceiling glass in slim graphite frames. */
export const ROOM = { wallH: 2.9, backZ: -7.93, leftX: -12.93, mullion: 1.6 } as const;
/** Glass-walled meeting room in the back right corner, with its door in the front pane near the aisle. */
export const MEETING = { x0: 8.95, x1: 12.88, z0: -7.88, z1: -3.75, doorX0: 9.05, doorX1: 9.95 } as const;
export const MEETING_TABLE = { x: 10.95, z: -5.8, w: 1.05, d: 2.3, h: 0.74 } as const;
/** Kitchenette and coffee point against a solid panel in the back left corner. */
export const KITCHEN = { x0: -12.88, x1: -9.35, z: -7.6, d: 0.62, h: 0.92 } as const;
/** A tall open bookcase on the left wall between the kitchenette and the lounge. */
export const BOOKCASE = { x: -12.66, z0: -5.85, z1: -3.05, d: 0.38, h: 2.05 } as const;
/** A low oak credenza in front of the meeting room, with books and a plant on it. */
export const CREDENZA = { x0: 10.2, x1: 12.6, z: -3.18, d: 0.42, h: 0.72 } as const;
/** A standing huddle table with two stools on the open right side. */
export const HIGH_TABLE = { x: 10.55, z: -1.0, r: 0.42, h: 1.04 } as const;
/** A collaboration table with four chairs on a rug, front right. */
export const COLLAB = { x: 9.85, z: 5.3, w: 2.1, d: 0.95, h: 0.74 } as const;
/** A reading nook front left: two armchairs angled toward each other round a side table. */
export const NOOK = { x: -10.2, z: 6.45, r: 1.15 } as const;

export type LoungeKind = 'sofa' | 'armchair' | 'table';
/** Lounge furniture: a long sofa against the window, a round coffee table and two armchairs facing it. */
export const LOUNGE_PIECES: readonly { kind: LoungeKind; x: number; z: number; yaw: number; w: number; d: number }[] = [
  { kind: 'sofa', x: -12.3, z: 1.55, yaw: Math.PI / 2, w: 2.5, d: 0.88 },
  { kind: 'table', x: -11.0, z: 1.55, yaw: 0, w: 0.9, d: 0.9 },
  { kind: 'armchair', x: -9.85, z: 0.75, yaw: -Math.PI / 2 - 0.35, w: 0.82, d: 0.8 },
  { kind: 'armchair', x: -9.85, z: 2.4, yaw: -Math.PI / 2 + 0.35, w: 0.82, d: 0.8 },
];

export type PlantKind = 'tall' | 'bush' | 'grass';
/** Floor planters (the colour in the room). */
export const PLANTERS: readonly { x: number; z: number; r: number; h: number; kind: PlantKind }[] = [
  { x: -12.25, z: 4.6, r: 0.34, h: 0.5, kind: 'tall' },
  { x: -8.85, z: -1.35, r: 0.3, h: 0.42, kind: 'bush' },
  { x: -12.3, z: -2.45, r: 0.26, h: 0.4, kind: 'grass' },
  { x: 12.2, z: 7.15, r: 0.36, h: 0.52, kind: 'tall' },
  { x: -12.2, z: 7.15, r: 0.32, h: 0.46, kind: 'bush' },
  { x: 12.45, z: -2.55, r: 0.28, h: 0.44, kind: 'bush' },
];

/** Desk centres are this far apart along an arc (desks are 1.5 wide). */
const DESK_SPACING = 1.66;
/** Arcs around ARC_CENTRE: radius and the wing span in degrees either side of the front aisle. */
const ARCS: readonly { r: number; from: number; to: number }[] = [
  { r: 7.0, from: 28, to: 96 },
  { r: 4.5, from: 36, to: 96 },
  { r: 9.6, from: 22, to: 50 },
];
/** How far a walker keeps from obstacles (figure radius plus a little air). */
const INFLATE = 0.28;
/** The desk's blocked footprint sits this far toward the back, keeping the seat side walkable. */
const DESK_NAV_SHIFT = 0.1;
/** Radius of the blocked core round each chair (passers-by keep about this plus their own size away). */
const CHAIR_NAV_R = 0.16;

// ---------------------------------------------------------------- types

export interface Spot {
  x: number;
  z: number;
  yaw: number; // facing: forward is (sin yaw, cos yaw)
}

export interface Desk {
  agentId: string;
  index: number;
  chief: boolean;
  /** Overflow agents stand at a spot with no furniture. */
  furnished: boolean;
  x: number;
  z: number;
  /** Desk front (where the figure stands) faces (sin yaw, cos yaw). */
  yaw: number;
  floorY: number;
  width: number;
  monitorW: number;
  /** Where the figure stands to sit down, facing the monitor. */
  stand: Spot;
  /** The chair: seat centre on the floor, facing the desk. */
  seat: Spot;
  beside: Spot;
  /** Two monitors side by side (the Chief and every third desk) instead of one. */
  dual: boolean;
  monitor: { x: number; y: number; z: number };
  top: { x: number; y: number; z: number };
}

export interface FloorLayout {
  chiefId?: string;
  desks: Desk[];
  deskByAgent: Map<string, Desk>;
  /** Desk for the Chief of Staff (always present, even with no Chief agent). */
  chiefDesk: Desk;
}

// ---------------------------------------------------------------- helpers

export function isChief(agent: Pick<AgentDef, 'id' | 'name' | 'icon'>): boolean {
  return /(^|[-_])chief($|[-_])|chief[-_ ]?of[-_ ]?staff/i.test(agent.id) || /chief of staff/i.test(agent.name) || agent.icon === 'crown';
}

export function forward(yaw: number): { x: number; z: number } {
  return { x: Math.sin(yaw), z: Math.cos(yaw) };
}

/** Yaw that faces from (x, z) toward (tx, tz). */
export function yawTo(x: number, z: number, tx: number, tz: number): number {
  return Math.atan2(tx - x, tz - z);
}

export function onDais(x: number, z: number): boolean {
  const dx = x - DAIS.x;
  const dz = z - DAIS.z;
  return dx * dx + dz * dz <= DAIS.r * DAIS.r;
}

export function groundY(x: number, z: number): number {
  return onDais(x, z) ? DAIS.h : 0;
}

export function inLounge(x: number, z: number, grow = 1): boolean {
  const ex = (x - LOUNGE.x) / (LOUNGE.rx * grow);
  const ez = (z - LOUNGE.z) / (LOUNGE.rz * grow);
  return ex * ex + ez * ez <= 1;
}

function makeDesk(agentId: string, index: number, x: number, z: number, yaw: number, opts: { chief?: boolean; furnished?: boolean; floorY?: number } = {}): Desk {
  const chief = !!opts.chief;
  const floorY = opts.floorY ?? 0;
  const f = forward(yaw);
  // Local +x maps to (cos yaw, -sin yaw); mirrored on the left wing so "beside" is always toward the back.
  const mirror = yaw < 0 ? -1 : 1;
  const sx = Math.cos(yaw) * mirror;
  const sz = -Math.sin(yaw) * mirror;
  const width = chief ? CHIEF_DESK.w : DESK.w;
  const dual = chief || index % 3 === 0;
  return {
    agentId,
    index,
    chief,
    furnished: opts.furnished ?? true,
    x,
    z,
    yaw,
    floorY,
    width,
    monitorW: chief ? CHIEF_DESK.monitorW : dual ? DESK.monitorW * 2 + 0.04 : DESK.monitorW,
    dual,
    stand: { x: x + f.x * DESK.stand, z: z + f.z * DESK.stand, yaw: yaw + Math.PI },
    seat: { x: x + f.x * DESK.seat, z: z + f.z * DESK.seat, yaw: yaw + Math.PI },
    beside: {
      x: x + f.x * 1.25 + sx * (chief ? 0.95 : 0.55),
      z: z + f.z * 1.25 + sz * (chief ? 0.95 : 0.55),
      yaw: yaw + Math.PI,
    },
    monitor: {
      x: x + f.x * DESK.monitorBack,
      y: floorY + DESK.monitorBottom + DESK.monitorH / 2,
      z: z + f.z * DESK.monitorBack,
    },
    top: { x: x + f.x * 0.02, y: floorY + DESK.topY, z: z + f.z * 0.02 },
  };
}

interface Slot {
  x: number;
  z: number;
  yaw: number;
}

let slotCache: Slot[] | null = null;

/** Desk slots in fill order: outer arc first, alternating right and left wing from the aisle outward. */
export function deskSlots(): Slot[] {
  if (slotCache) return slotCache;
  const out: Slot[] = [];
  for (const arc of ARCS) {
    const step = (DESK_SPACING / arc.r) * (180 / Math.PI);
    const n = Math.floor((arc.to - arc.from) / step + 1e-6) + 1;
    for (let i = 0; i < n; i++) {
      for (const side of [1, -1]) {
        const a = ((arc.from + i * step) * side * Math.PI) / 180;
        out.push({ x: ARC_CENTRE.x + arc.r * Math.sin(a), z: ARC_CENTRE.z + arc.r * Math.cos(a), yaw: a });
      }
    }
  }
  slotCache = out;
  return out;
}

/** Standing spots without furniture for agents beyond the desk slots (the open front, behind the approvals counter). */
function spareSpot(i: number): Slot {
  const col = i % 4;
  const row = Math.floor(i / 4) % 3;
  return { x: -1.5 + col * 1.0, z: 5.75 + row * 0.8, yaw: Math.PI };
}

/** The Service Desk always sits at this agent id. */
export const SERVICE_DESK_AGENT = 'service-desk';
/**
 * The slot the Service Desk takes: the first seat of the inner arc (the outer arc holds twelve desks, six a side), on the
 * right of the aisle near the approvals counter, where a request packet from the right edge lands. It keeps this seat
 * whatever order the agents are listed in, so its desk never jumps and the thirteenth non-Chief agent has a fixed home.
 * The next agent takes the mirrored seat on the left, so the inner arc stays in pairs from the fourteenth desk on.
 */
export const SERVICE_DESK_SLOT = 12;

export function computeLayout(agents: readonly Pick<AgentDef, 'id' | 'name' | 'icon'>[]): FloorLayout {
  const chief = agents.find(isChief);
  const chiefDesk = makeDesk(chief?.id ?? '', 0, DAIS.x, DAIS.z + 0.25, Math.PI, { chief: true, floorY: DAIS.h });
  const desks: Desk[] = [chiefDesk];
  const deskByAgent = new Map<string, Desk>();
  if (chief) deskByAgent.set(chief.id, chiefDesk);
  const slots = deskSlots();
  const others = agents.filter((a) => !(chief && a.id === chief.id));
  const hasDesk = others.some((a) => a.id === SERVICE_DESK_AGENT);
  // With fewer than twelve other agents the Service Desk simply takes the next free seat, so no gap is left on the outer arc.
  const deskSlot = Math.min(SERVICE_DESK_SLOT, others.length - 1);
  let n = 0;
  let spare = 0;
  for (const a of others) {
    let desk: Desk;
    const isDesk = hasDesk && a.id === SERVICE_DESK_AGENT;
    const seat = isDesk ? deskSlot : n;
    if (seat < slots.length) {
      const s = slots[seat];
      desk = makeDesk(a.id, desks.length, s.x, s.z, s.yaw);
    } else {
      const s = spareSpot(spare++);
      desk = makeDesk(a.id, desks.length, s.x, s.z, s.yaw, { furnished: false });
    }
    if (!isDesk) {
      n++;
      // Everyone else skips the Service Desk's seat.
      if (hasDesk && n === deskSlot) n++;
    }
    desks.push(desk);
    deskByAgent.set(a.id, desk);
  }
  return { chiefId: chief?.id, desks, deskByAgent, chiefDesk };
}

// ---------------------------------------------------------------- approvals queue

/** Waiting spot i behind the approvals counter (the side away from the camera), facing the orb. */
export function queueSpot(i: number): Spot {
  let row = 0;
  let k = i;
  for (;;) {
    const r = 1.75 + row * 0.8;
    const step = 0.8 / r;
    const m = Math.floor(((80 * Math.PI) / 180) / step);
    const perRow = 2 * m + 1;
    if (k < perRow || row >= 3) {
      const slot = k % perRow;
      const n = slot === 0 ? 0 : Math.ceil(slot / 2) * (slot % 2 === 1 ? 1 : -1);
      const a = n * step;
      const x = APPROVALS.x + r * Math.sin(a);
      const z = APPROVALS.z - r * Math.cos(a);
      return { x, z, yaw: yawTo(x, z, APPROVALS.x, APPROVALS.z) };
    }
    k -= perRow;
    row++;
  }
}

// ---------------------------------------------------------------- lounge

/** A random free point in the lounge. `rand` is injectable for tests. */
export function loungePoint(nav: NavGrid, rand: () => number = Math.random, avoid: readonly { x: number; z: number }[] = []): { x: number; z: number } {
  let best: { x: number; z: number } = { x: LOUNGE.x, z: LOUNGE.z };
  let bestScore = -Infinity;
  for (let tries = 0; tries < 14; tries++) {
    const ang = rand() * Math.PI * 2;
    const rad = Math.sqrt(rand()) * 0.92;
    const x = LOUNGE.x + Math.cos(ang) * LOUNGE.rx * rad;
    const z = LOUNGE.z + Math.sin(ang) * LOUNGE.rz * rad;
    if (!nav.isFree(x, z, 0)) continue;
    let near = Infinity;
    for (const p of avoid) near = Math.min(near, Math.hypot(p.x - x, p.z - z));
    if (near >= 0.9) return { x, z };
    if (near > bestScore) {
      bestScore = near;
      best = { x, z };
    }
  }
  return best;
}

// ---------------------------------------------------------------- walkable grid

export function buildNav(layout: FloorLayout, nav?: NavGrid): NavGrid {
  const grid = nav ?? new NavGrid(-13, -8, 13, 8, 0.25);
  grid.reset();
  grid.blockOutside(WALK.minX, WALK.minZ, WALK.maxX, WALK.maxZ, NAV_STATIC);
  grid.blockCircle(DAIS.x, DAIS.z, DAIS.r + INFLATE, NAV_DAIS);
  grid.blockCircle(APPROVALS.x, APPROVALS.z, APPROVALS.r + INFLATE + 0.05, NAV_STATIC);
  grid.blockCircle(CONSOLE.x, CONSOLE.z, 0.55 + INFLATE, NAV_STATIC);
  grid.blockRect(0, WALL.z, WALL.maxWidth / 2 + 0.2, 0.35, 0, NAV_STATIC);
  for (const b of LOUNGE_PIECES) grid.blockRect(b.x, b.z, b.w / 2 + INFLATE - 0.08, b.d / 2 + INFLATE - 0.08, b.yaw, NAV_STATIC);
  for (const p of PLANTERS) grid.blockCircle(p.x, p.z, p.r + 0.08 + INFLATE, NAV_STATIC);
  // The meeting room is glass all round (its door leads nowhere a figure needs to go), the kitchenette,
  // bookcase, credenza and huddle table are solid.
  grid.blockRect((MEETING.x0 + MEETING.x1) / 2, (MEETING.z0 + MEETING.z1) / 2, (MEETING.x1 - MEETING.x0) / 2 + INFLATE, (MEETING.z1 - MEETING.z0) / 2 + INFLATE, 0, NAV_STATIC);
  grid.blockRect((KITCHEN.x0 + KITCHEN.x1) / 2, KITCHEN.z, (KITCHEN.x1 - KITCHEN.x0) / 2 + INFLATE, KITCHEN.d / 2 + INFLATE, 0, NAV_STATIC);
  grid.blockRect(BOOKCASE.x, (BOOKCASE.z0 + BOOKCASE.z1) / 2, BOOKCASE.d / 2 + INFLATE, (BOOKCASE.z1 - BOOKCASE.z0) / 2 + INFLATE, 0, NAV_STATIC);
  grid.blockRect((CREDENZA.x0 + CREDENZA.x1) / 2, CREDENZA.z, (CREDENZA.x1 - CREDENZA.x0) / 2 + INFLATE, CREDENZA.d / 2 + INFLATE, 0, NAV_STATIC);
  grid.blockCircle(HIGH_TABLE.x, HIGH_TABLE.z, HIGH_TABLE.r + 0.45 + INFLATE, NAV_STATIC);
  grid.blockRect(COLLAB.x, COLLAB.z, COLLAB.w / 2 + 0.35 + INFLATE, COLLAB.d / 2 + 0.6 + INFLATE, 0, NAV_STATIC);
  grid.blockCircle(NOOK.x, NOOK.z, NOOK.r + INFLATE - 0.1, NAV_STATIC);
  for (const d of layout.desks) {
    if (!d.furnished) continue;
    // Desk footprint, from the back edge to just short of the front edge, so the spot where a figure stands
    // to sit down stays walkable. Shifted toward the back by DESK_NAV_SHIFT.
    const c = forward(d.yaw);
    grid.blockRect(d.x - c.x * DESK_NAV_SHIFT, d.z - c.z * DESK_NAV_SHIFT, d.width / 2 + INFLATE - 0.05, DESK.d / 2 + 0.02, d.yaw, NAV_STATIC);
    // The chair: a small core behind the seat spot, so passers-by go round it but the spot in front stays free.
    grid.blockCircle(d.x + c.x * (DESK.seat + 0.1), d.z + c.z * (DESK.seat + 0.1), CHAIR_NAV_R, NAV_STATIC);
  }
  return grid;
}

// ---------------------------------------------------------------- camera framing

/** The city-era home camera, kept as the 1.6:1 view direction (45 degrees round, 56 degrees down). */
export const HOME_CAMERA = { position: [16, 15, 16] as const, zoom: 44 };

const DEG = Math.PI / 180;
/** Studio shadow under the slab: how far below the deck, and its long offset away from the key light. */
export const STUDIO_SHADOW = { y: -(PLATFORM.h + 0.9), dx: 0.9, dz: 1.1, grow: 1.2 } as const;
/** Head and label height kept in frame at the walkable edge. */
const FRAME_HEADS = 2.1;

/** The floor's perspective camera: vertical field of view (degrees) and clip planes. */
export const CAMERA_FOV = 28;
export const CAMERA_NEAR = 0.1;
export const CAMERA_FAR = 400;
/** Height of the point the camera orbits (about desk height), so low eye-level views look at the desks. */
export const TARGET_Y = 0.55;
/** Where the camera may look and roam: the target stays over the office. */
export const CAMERA_BOUNDS = { minX: -12.5, maxX: 12.5, minZ: -7.6, maxZ: 7.6 } as const;
/** Closest the camera comes to its target (close on a desk) and the tilt limits (near top-down to eye level). */
export const CAMERA_LIMITS = { minDistance: 2.4, minPolar: 4 * DEG, maxPolar: 84 * DEG, minEyeY: 0.35 } as const;

export interface HomeView {
  /** Camera azimuth about +y from +z (radians) and polar angle from straight down (radians). */
  az: number;
  polar: number;
  /** Distance from the camera to the target point. */
  distance: number;
  /** CSS pixels per metre at the target (the perspective twin of an orthographic zoom). */
  zoom: number;
  /** Point the camera looks at (y is TARGET_Y). */
  tx: number;
  tz: number;
}

/** Camera position for a view: target plus distance along (az, polar). */
export function cameraPosition(v: Pick<HomeView, 'az' | 'polar' | 'distance' | 'tx' | 'tz'>): [number, number, number] {
  const s = Math.sin(v.polar);
  return [v.tx + v.distance * s * Math.sin(v.az), TARGET_Y + v.distance * Math.cos(v.polar), v.tz + v.distance * s * Math.cos(v.az)];
}

/** Pixels per metre at the target for a camera this far away on a canvas this tall. */
export function zoomAt(distance: number, height: number, fov: number = CAMERA_FOV): number {
  return height / 2 / (Math.max(1e-6, distance) * Math.tan((fov * DEG) / 2));
}

/** Distance that gives this many pixels per metre at the target. */
export function distanceForZoom(zoom: number, height: number, fov: number = CAMERA_FOV): number {
  return height / 2 / (Math.max(1e-6, zoom) * Math.tan((fov * DEG) / 2));
}

/**
 * The home view for a canvas: a three-quarter view of the whole office through the perspective camera,
 * fitted to the canvas so the studio set fills it at 1.6:1 and on the 3.5:1 ultrawide alike.
 *
 * The set is about 1.6:1 seen from the classic 45 degree view, so wider canvases turn the camera toward the
 * front (down to 28 degrees) and lower it a little (polar 56 to 61 degrees), which widens the silhouette. The
 * distance fits the whole object (slab, soft shadow, walls, heads) and then moves in by up to 10% (18% on
 * ultrawide canvases) as long as every desk, head and both window walls stay in frame.
 */
export function homeView(width: number, height: number): HomeView {
  const homeAz = Math.atan2(HOME_CAMERA.position[0], HOME_CAMERA.position[2]);
  const homePol = Math.acos(HOME_CAMERA.position[1] / Math.hypot(...HOME_CAMERA.position));
  if (!(width > 0) || !(height > 0)) return { az: homeAz, polar: homePol, distance: 36, zoom: HOME_CAMERA.zoom, tx: 0, tz: 0 };
  const aspect = width / height;
  const wide = clamp01((aspect - 1.7) / (3.4 - 1.7));
  const az = homeAz + (28 * DEG - homeAz) * wide;
  const polar = homePol + (61 * DEG - homePol) * wide;
  const object = fitPerspective(az, polar, aspect, objectPoints(), 0.98, 0.95);
  const content = fitPerspective(az, polar, aspect, contentPoints(), 0.98, 0.97);
  // Perspective makes the near corner of the slab and its soft shadow loom large: let those crop rather than
  // shrink the office, as long as the walkable floor, heads and the window walls stay in frame.
  const closest = object.distance / (1.3 + 0.08 * wide);
  const distance = Math.max(closest, Math.min(object.distance, content.distance));
  // Centre on the object at the whole-object fit, on the content as the camera moves in past it.
  const span = object.distance - content.distance;
  const k = span > 1e-6 ? clamp01((object.distance - distance) / span) : 0;
  const tx = object.tx + (content.tx - object.tx) * k;
  const tz = object.tz + (content.tz - object.tz) * k;
  return { az, polar, distance, zoom: zoomAt(distance, height), tx, tz };
}

/** Back-compatible: the home view's pixels per metre at the target. */
export function fitZoom(width: number, height: number): number {
  return homeView(width, height).zoom;
}

type P3 = readonly [number, number, number];

function objectPoints(): P3[] {
  const hx = PLATFORM.w / 2;
  const hz = PLATFORM.d / 2;
  const s = STUDIO_SHADOW;
  const pts: P3[] = [];
  for (const x of [-hx, hx])
    for (const z of [-hz, hz]) {
      pts.push([x, 0, z], [x, -PLATFORM.h, z]);
      // The dense middle of the soft shadow (its faint rim may crop).
      pts.push([x + s.dx + Math.sign(x) * 0.3, s.y, z + s.dz + Math.sign(z) * 0.3]);
    }
  return pts.concat(contentPoints());
}

function contentPoints(): P3[] {
  const pts: P3[] = [];
  for (const x of [WALK.minX, WALK.maxX])
    for (const z of [WALK.minZ, WALK.maxZ]) pts.push([x, 0, z], [x, FRAME_HEADS, z]);
  // The tops of the two window walls.
  pts.push([ROOM.leftX, ROOM.wallH, ROOM.backZ], [-ROOM.leftX, ROOM.wallH, ROOM.backZ], [ROOM.leftX, ROOM.wallH, -ROOM.backZ]);
  return pts;
}

interface Fit {
  distance: number;
  tx: number;
  tz: number;
}

/**
 * Perspective fit: the camera distance and ground target that frame every point inside the given fraction of
 * the canvas (fx of the width, fy of the height), centred. A few dozen cheap projections.
 */
function fitPerspective(az: number, polar: number, aspect: number, pts: readonly P3[], fx: number, fy: number): Fit {
  const tanH = Math.tan((CAMERA_FOV * DEG) / 2);
  const dx = Math.sin(polar) * Math.sin(az);
  const dy = Math.cos(polar);
  const dz = Math.sin(polar) * Math.cos(az);
  // Camera basis (three.js lookAt): x right = (cos az, 0, -sin az), y up = z x x.
  const xx = Math.cos(az);
  const xz = -Math.sin(az);
  const yx = dy * xz;
  const yy = dz * xx - dx * xz;
  const yz = -dy * xx;
  let tx = 0;
  let tz = 0;
  let d = 40;
  for (let iter = 0; iter < 60; iter++) {
    const cx = tx + d * dx;
    const cy = TARGET_Y + d * dy;
    const cz = tz + d * dz;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const [px, py, pz] of pts) {
      const vx = px - cx;
      const vy = py - cy;
      const vz = pz - cz;
      const depth = Math.max(0.1, -(vx * dx + vy * dy + vz * dz));
      const nx = (vx * xx + vz * xz) / (depth * tanH * aspect);
      const ny = (vx * yx + vy * yy + vz * yz) / (depth * tanH);
      if (nx < x0) x0 = nx;
      if (nx > x1) x1 = nx;
      if (ny < y0) y0 = ny;
      if (ny > y1) y1 = ny;
    }
    const scale = Math.max((x1 - x0) / (2 * fx), (y1 - y0) / (2 * fy));
    const ox = ((x0 + x1) / 2) * d * tanH * aspect;
    const oy = ((y0 + y1) / 2) * d * tanH;
    // Slide the camera sideways and up by the offset, then put the target back on the TARGET_Y plane.
    const ncx = cx + xx * ox + yx * oy;
    const ncy = cy + yy * oy;
    const ncz = cz + xz * ox + yz * oy;
    const back = (ncy - TARGET_Y) / dy;
    tx = ncx - back * dx;
    tz = ncz - back * dz;
    d = back * (1 + (scale - 1) * 0.9);
    if (Math.abs(scale - 1) < 1e-5 && Math.abs(ox) + Math.abs(oy) < 1e-5) break;
  }
  return { distance: d, tx, tz };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// ---------------------------------------------------------------- pixel budget

/** The most pixels the floor renders per frame (3840 x 1200 at DPR 1 is 4.6 million). */
export const PIXEL_BUDGET = 6_000_000;

/**
 * Device pixel ratio for a canvas of this CSS size: the device's own ratio, lowered so the drawing buffer
 * stays under PIXEL_BUDGET pixels (never below 0.75). Rounded down to 0.05 steps so a resize of a few
 * pixels does not reallocate the buffer.
 */
export function budgetDpr(cssWidth: number, cssHeight: number, deviceDpr: number, budget: number = PIXEL_BUDGET): number {
  const device = deviceDpr > 0 && Number.isFinite(deviceDpr) ? deviceDpr : 1;
  const area = Math.max(1, cssWidth) * Math.max(1, cssHeight);
  const cap = Math.sqrt(budget / area);
  const dpr = Math.min(device, cap);
  return Math.max(0.75, Math.floor(dpr * 20 + 1e-9) / 20);
}
