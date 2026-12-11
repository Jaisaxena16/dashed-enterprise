// Shared geometries, materials and colour helpers (Dashed Studio). Created once per page and reused by every
// mount of the floor, so the scene stays well under the draw-call and memory budget.
import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
  type BufferGeometry,
  type MeshStandardMaterialParameters,
} from 'three';
import { RIG } from './rig.ts';
import { FIG_SCALE } from './steering.ts';
import { blobTexture, disposeTextures, glowTexture } from './textures.ts';

/**
 * Dashed Studio: a white studio set rendered like a product shot. One ink colour, grey
 * hairlines, and colour only from content (agent colours, state). Values are the theme tokens, kept here
 * so the floor does not depend on palette keys another screen may retune.
 */
export const C = {
  ink: '#191919',
  ink2: '#4A4A46',
  ink3: '#6B6B66',
  ink4: '#A3A39E',
  line: '#ECECE8',
  line2: '#E0E0DB',
  /** Studio surfaces: the deck top, its sides, white furniture and light grey hardware. */
  deck: '#FAFAF8',
  deckSide: '#EDEDE9',
  white: '#FFFFFF',
  hardware: '#E4E4DF',
  rug: '#F1F1ED',
  /** A dark glass for device screens and the console (the one dark object, like a phone on white). */
  device: '#1C1C1F',
  azure: '#2F6BFF',
  amber: '#F5A524',
  mint: '#12A150',
  coral: '#E5484D',
  red: '#FF3B30',
  violet: '#8E5BD8',
  fern: '#35C98B',
  /** Fallback agent colour when none is set. */
  accent: '#2F6BFF',
  /** Contact shadows are ink at low opacity, never a coloured glow. */
  shadow: '#191919',
} as const;

/** State colours on the floor (rings under figures, screens). Idle shows no ring. */
export const STATE_HEX = {
  idle: C.ink4,
  queued: C.ink3,
  working: C.azure,
  needs_you: C.amber,
  done: C.mint,
  error: C.coral,
} as const;

const HEX = /^#?[0-9a-f]{6}$/i;

/** A safe hex colour (agent colours come from user-editable data). */
export function safeHex(hex: string | undefined, fallback: string): string {
  if (!hex || !HEX.test(hex.trim())) return fallback;
  const h = hex.trim();
  return h.startsWith('#') ? h : `#${h}`;
}

/**
 * Linear colour with its largest channel at `peak`, keeping the hue. On the white studio peak stays at
 * or under 1: colours are saturated, never pushed into a glow.
 */
export function vivid(hex: string, peak = 1, out: Color = new Color()): Color {
  out.set(hex);
  return out.multiplyScalar(peak / Math.max(out.r, out.g, out.b, 1e-4));
}

/** Same as vivid() for a colour already parsed (no allocation, safe per frame). */
export function vividInPlace(c: Color, peak: number): Color {
  return c.multiplyScalar(peak / Math.max(c.r, c.g, c.b, 1e-4));
}

/**
 * A studio surface: a soft satin standard material (bright under the key light, a gentle sheen from the
 * room environment, never matte or dusty). The name is kept from the city era for the callers.
 */
export function toonMaterial(color: string, extra: Partial<MeshStandardMaterialParameters> = {}): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, roughness: 0.48, metalness: 0, ...extra });
}

/** A matte satin finish (owner, 2026-11-23: no glass shine): no clearcoat, low specular. */
export function glossMaterial(color: string, roughness = 0.32): MeshPhysicalMaterial {
  return new MeshPhysicalMaterial({ color, roughness: Math.max(0.78, roughness), metalness: 0, clearcoat: 0, specularIntensity: 0.25 });
}

/** A soft tinted wash (normal blending): colour cast on the white deck, never an additive glow. */
export function tintMaterial(): MeshBasicMaterial {
  return new MeshBasicMaterial({ map: glowTexture(), color: '#ffffff', transparent: true, opacity: 0, depthWrite: false, toneMapped: false, side: DoubleSide });
}

export function mixHex(a: string, b: string, t: number): string {
  return `#${new Color(a).lerp(new Color(b), t).getHexString()}`;
}

// ---------------------------------------------------------------- geometries

function flat(g: BufferGeometry): BufferGeometry {
  g.rotateX(-Math.PI / 2);
  return g;
}

function makeGeometries() {
  // The pointer target around a figure: as tall as a standing figure and a little wider than its shoulders.
  const tall = RIG.height * FIG_SCALE;
  const proxy = new CylinderGeometry(0.33 * FIG_SCALE, 0.33 * FIG_SCALE, tall, 10).translate(0, tall / 2, 0);
  return {
    proxy,
    ring: flat(new RingGeometry(0.27, 0.31, 48)),
    hiRing: flat(new RingGeometry(0.36, 0.43, 56)),
    plane: flat(new PlaneGeometry(1, 1)),
    screen: new PlaneGeometry(1, 1),
    deskProxy: new BoxGeometry(1.6, 1.35, 1.6).translate(0, 0.675, 0.3),
    sphere: new SphereGeometry(1, 20, 14),
  };
}

let geos: ReturnType<typeof makeGeometries> | null = null;
export function geometries(): ReturnType<typeof makeGeometries> {
  if (!geos) geos = makeGeometries();
  return geos;
}

// ---------------------------------------------------------------- materials

function makeMaterials() {
  return {
    ring: new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    blob: new MeshBasicMaterial({ map: blobTexture(), color: C.shadow, transparent: true, opacity: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    proxy: new MeshBasicMaterial({ visible: false }),
    // White satin for pillars and counters, a dark glass for the console panel.
    deskTop: toonMaterial(C.white, { roughness: 0.4 }),
    bezel: glossMaterial(C.device, 0.22),
    pearl: toonMaterial(C.deck, { roughness: 0.42 }),
    // Hairline rims (the dais, the task wall base): ink-grey, crisp, no glow.
    tealGlow: new MeshBasicMaterial({ color: '#CFCFCA' }),
  };
}

let mats: ReturnType<typeof makeMaterials> | null = null;
export function materials(): ReturnType<typeof makeMaterials> {
  if (!mats) mats = makeMaterials();
  return mats;
}

// ---------------------------------------------------------------- lifetime

const resets = new Set<() => void>();

/** A module with its own cached geometry, material or texture registers here how to free it. */
export function registerCacheReset(reset: () => void): void {
  resets.add(reset);
}

/** Disposes every geometry, material or texture held as a value of `parts` (null is fine). */
export function disposeValues(parts: object | null | undefined): void {
  if (!parts) return;
  for (const v of Object.values(parts)) {
    const d = (v as { dispose?: unknown } | null)?.dispose;
    if (typeof d === 'function') d.call(v);
  }
}

registerCacheReset(() => {
  disposeValues(geos);
  geos = null;
  disposeValues(mats);
  mats = null;
  disposeTextures();
});

let mounts = 0;
let resetTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * How long the caches outlive the last Floor. A quick trip to another view and back (Home, Tasks,
 * Home) keeps every geometry, material and texture instead of rebuilding them each time.
 */
export const RESET_DELAY_MS = 60_000;

/** Counts a mounted Floor. Call the returned function on unmount. */
export function acquireAssets(): () => void {
  mounts++;
  // A floor is back: whatever was about to be freed is wanted again.
  if (resetTimer !== undefined) {
    clearTimeout(resetTimer);
    resetTimer = undefined;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mounts--;
    if (mounts !== 0 || resetTimer !== undefined) return;
    // Deferred so React's development remount and a quick view switch keep the caches.
    resetTimer = setTimeout(() => {
      resetTimer = undefined;
      if (mounts === 0) resetAssets();
    }, RESET_DELAY_MS);
    // Never keep a Node process (the tests) alive just to free memory.
    (resetTimer as { unref?: () => void }).unref?.();
  };
}

/** Frees every cached geometry, material and texture; the next use rebuilds them. */
export function resetAssets(): void {
  if (resetTimer !== undefined) {
    clearTimeout(resetTimer);
    resetTimer = undefined;
  }
  for (const reset of resets) reset();
}

/** Smallest power of two at least n (instanced mesh capacity). */
export function capacityFor(n: number, min = 8): number {
  let c = min;
  while (c < n) c *= 2;
  return c;
}
