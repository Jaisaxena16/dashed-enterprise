// The studio set: an off-white slab with crisp, slightly darker sides (the
// office floor on top is Office.tsx), and a long soft shadow on an invisible ground below, so the set floats on
// the white page like a product shot. Blob shadows under the fixed furniture. Three draws.
import { memo, useLayoutEffect, useMemo } from 'react';
import { BufferAttribute, Color, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { C, disposeValues, geometries, materials, registerCacheReset } from './assets.ts';
import { APPROVALS, BOOKCASE, COLLAB, CONSOLE, NOOK, CREDENZA, DAIS, HIGH_TABLE, KITCHEN, LOUNGE_PIECES, MEETING_TABLE, PLANTERS, PLATFORM, STUDIO_SHADOW, WALL } from './layout.ts';
import { SLAB_SHADOW_MARGIN, slabShadowTexture } from './textures.ts';

/** Tuning knobs for the studio set, gathered so the look can be adjusted in one place. */
export const STUDIO = {
  /** Edge radius of the slab: small, so the edges read crisp. */
  edgeRadius: 0.1,
  /** Opacity of the ink grid lines (5 to 7 percent reads as a hairline on #FAFAF8). */
  gridOpacity: 0.06,
  /** Opacity of the ink shadow under the slab at its densest. */
  shadowOpacity: 0.2,
} as const;

/** Slab with vertex colours: the top faces #FAFAF8, the sides #EDEDE9, blended across the rounded edge. */
function slabGeometry(): RoundedBoxGeometry {
  const g = new RoundedBoxGeometry(PLATFORM.w, PLATFORM.h, PLATFORM.d, 3, STUDIO.edgeRadius);
  const normals = g.attributes.normal;
  const n = normals.count;
  const colors = new Float32Array(n * 3);
  const top = new Color(C.deck);
  const side = new Color(C.deckSide);
  const c = new Color();
  for (let i = 0; i < n; i++) {
    const ny = normals.getY(i);
    // Fully top colour once the normal points mostly up, side colour once it is mostly sideways.
    const k = Math.min(1, Math.max(0, (ny - 0.35) / 0.5));
    c.copy(side).lerp(top, k);
    colors.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new BufferAttribute(colors, 3));
  return g;
}

function makePlatform() {
  // The shadow quad covers the slab footprint grown by the texture margin on each side.
  const sw = (PLATFORM.w + STUDIO_SHADOW.grow) / (1 - 2 * SLAB_SHADOW_MARGIN);
  const sd = (PLATFORM.d + STUDIO_SHADOW.grow) / (1 - 2 * SLAB_SHADOW_MARGIN);
  return {
    slab: slabGeometry(),
    // Vertex colours carry top and side; a satin finish keeps the white bright and the edge crisp.
    slabMat: new MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.55, metalness: 0 }),
    shadowSize: [sw, sd] as const,
    shadowMat: new MeshBasicMaterial({ map: slabShadowTexture(sw / sd), color: C.shadow, transparent: true, opacity: STUDIO.shadowOpacity, depthWrite: false }),
  };
}

let platform: ReturnType<typeof makePlatform> | null = null;
registerCacheReset(() => {
  disposeValues(platform);
  platform = null;
});

const _m = new Matrix4();
const _p = new Vector3();
const _s = new Vector3();
const _q = new Quaternion();
const _up = new Vector3(0, 1, 0);

/** Blob shadows under the fixed furniture (desks carry their own). */
const FIXED_BLOBS: { x: number; z: number; sx: number; sz: number; yaw: number }[] = [
  { x: APPROVALS.x, z: APPROVALS.z, sx: 2.9, sz: 2.9, yaw: 0 },
  { x: DAIS.x, z: DAIS.z, sx: 4.1, sz: 4.1, yaw: 0 },
  { x: CONSOLE.x, z: CONSOLE.z, sx: 1.6, sz: 1.6, yaw: 0 },
  { x: 0, z: WALL.z, sx: WALL.maxWidth * 0.75, sz: 1.0, yaw: 0 },
  ...LOUNGE_PIECES.map((b) => ({ x: b.x, z: b.z, sx: b.w + 0.45, sz: b.d + 0.45, yaw: b.yaw })),
  ...PLANTERS.map((p) => ({ x: p.x, z: p.z, sx: p.r * 3.2, sz: p.r * 3.2, yaw: 0 })),
  { x: MEETING_TABLE.x, z: MEETING_TABLE.z, sx: MEETING_TABLE.w + 1.6, sz: MEETING_TABLE.d + 0.9, yaw: 0 },
  { x: (KITCHEN.x0 + KITCHEN.x1) / 2, z: KITCHEN.z + 0.1, sx: KITCHEN.x1 - KITCHEN.x0 + 0.5, sz: 1.1, yaw: 0 },
  { x: BOOKCASE.x + 0.1, z: (BOOKCASE.z0 + BOOKCASE.z1) / 2, sx: 0.9, sz: BOOKCASE.z1 - BOOKCASE.z0 + 0.5, yaw: 0 },
  { x: (CREDENZA.x0 + CREDENZA.x1) / 2, z: CREDENZA.z, sx: CREDENZA.x1 - CREDENZA.x0 + 0.4, sz: 0.85, yaw: 0 },
  { x: HIGH_TABLE.x, z: HIGH_TABLE.z, sx: 2.4, sz: 2.4, yaw: 0 },
  { x: COLLAB.x, z: COLLAB.z, sx: COLLAB.w + 1.4, sz: COLLAB.d + 1.9, yaw: 0 },
  { x: NOOK.x, z: NOOK.z, sx: 3.0, sz: 2.2, yaw: 0 },
];

export const Platform = memo(function Platform() {
  if (!platform) platform = makePlatform();
  const p = platform;
  const m = materials();
  const blobs = useMemo(() => {
    const im = new InstancedMesh(geometries().plane, m.blob, FIXED_BLOBS.length);
    FIXED_BLOBS.forEach((b, i) => {
      _q.setFromAxisAngle(_up, b.yaw);
      im.setMatrixAt(i, _m.compose(_p.set(b.x, 0.004, b.z), _q, _s.set(b.sx, 1, b.sz)));
    });
    im.renderOrder = 1;
    im.computeBoundingSphere();
    return im;
  }, [m.blob]);
  useLayoutEffect(() => () => blobs.dispose(), [blobs]);
  return (
    <group>
      <mesh
        geometry={geometries().plane}
        material={p.shadowMat}
        position={[STUDIO_SHADOW.dx, STUDIO_SHADOW.y, STUDIO_SHADOW.dz]}
        scale={[p.shadowSize[0], 1, p.shadowSize[1]]}
        renderOrder={0}
      />
      <mesh geometry={p.slab} material={p.slabMat} position={[0, -PLATFORM.h / 2, 0]} />
      <primitive object={blobs} />
    </group>
  );
});
