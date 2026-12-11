// The approvals desk at the front: a round reception counter (pale oak slats round a white core, a white top
// with a soft overhang, a graphite kick and a small screen on the top), a hovering glossy orb and a slowly
// turning ink ring. Calm, the orb is pearl white; with pending items it turns
// amber, pulses gently and shows the count. No glow: a soft contact shadow only.
import { memo, Suspense, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import { Color, MeshBasicMaterial, SphereGeometry, TorusGeometry, type Group, type Material, type Mesh } from 'three';
import { C, disposeValues, glossMaterial, materials, registerCacheReset } from './assets.ts';
import { APPROVALS } from './layout.ts';
import { FINISHES, GeoBag, OFFICE, officeMaterials, shape, xf, type Finish } from './kit.ts';
import { addToList, removeFromList, type FloorRuntime } from './runtime.ts';
import { FONT_CHARS, FONT_URL } from './text.ts';

// The orb keeps its hue: pearl white when calm, true amber when items wait. The ring is ink, turning amber.
const ORB_CALM = new Color('#F4F4F1');
const ORB_AMBER = new Color(C.amber);
const RING_CALM = new Color(C.ink);
const RING_AMBER = new Color(C.amber);

/** The counter itself, merged by finish (kit.ts): three draws for the whole piece. */
function counterParts() {
  const bag = new GeoBag();
  const r = APPROVALS.r;
  const h = APPROVALS.h;
  bag.add('satin', shape.cyl(r - 0.06, r - 0.06, h - 0.1, 64), xf(0, (h - 0.1) / 2 + 0.06, 0), OFFICE.white);
  bag.add('satin', shape.cyl(r - 0.07, r - 0.04, 0.06, 64), xf(0, 0.03, 0), OFFICE.graphite);
  // Vertical oak slats round the body.
  const n = 54;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    bag.add('satin', shape.rbox(0.05, h - 0.14, 0.035, 0.012), xf(Math.sin(a) * (r - 0.035), 0.06 + (h - 0.14) / 2, Math.cos(a) * (r - 0.035), a), OFFICE.oak);
  }
  bag.add('gloss', shape.cyl(r + 0.05, r + 0.05, 0.045, 72), xf(0, h - 0.0225, 0), OFFICE.white);
  // A small screen and a pen tray on the top, on the side toward the room.
  // A small screen on a stand facing the front of the room.
  const sy = 0.2;
  bag.add('metal', shape.rbox(0.1, 0.012, 0.08, 0.005), xf(0.42, h + 0.006, -0.32, 0.45), OFFICE.alu);
  bag.add('gloss', shape.rbox(0.36, 0.24, 0.02, 0.01), xf(0.42, h + sy, -0.32, 0.45, -0.2), OFFICE.graphite);
  bag.add('glow', shape.box(0.33, 0.21, 0.002), xf(0.42 + Math.sin(0.45) * 0.0115, h + sy - 0.002, -0.32 + Math.cos(0.45) * 0.0115, 0.45, -0.2), '#E9EEF6');
  bag.add('metal', shape.rbox(0.2, 0.012, 0.07, 0.006), xf(-0.35, h + 0.006, 0.4, 0.5), OFFICE.alu);
  return bag.build();
}

function makeParts() {
  return {
    counter: counterParts(),
    orb: new SphereGeometry(0.3, 40, 28),
    ring: new TorusGeometry(0.5, 0.011, 6, 120),
    hit: new SphereGeometry(0.62, 12, 8),
  };
}
let parts: ReturnType<typeof makeParts> | null = null;

let countMaterial: MeshBasicMaterial | null = null;
function countMat(): MeshBasicMaterial {
  if (!countMaterial) countMaterial = new MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
  return countMaterial;
}

registerCacheReset(() => {
  if (parts) for (const g of parts.counter.values()) g.dispose();
  disposeValues(parts);
  parts = null;
  disposeValues({ countMaterial });
  countMaterial = null;
});

export const ApprovalsDesk = memo(function ApprovalsDesk({ runtime, pending }: { runtime: FloorRuntime; pending: number }) {
  if (!parts) parts = makeParts();
  const p = parts;
  const m = materials();
  const office = officeMaterials();
  const orbRef = useRef<Mesh>(null);
  const ringRef = useRef<Mesh>(null);
  const countRef = useRef<Group>(null);
  const mats = useMemo(
    () => ({
      orb: glossMaterial('#ffffff', 0.2),
      ring: new MeshBasicMaterial({ color: RING_CALM.clone() }),
    }),
    [],
  );
  useLayoutEffect(
    () => () => {
      mats.orb.dispose();
      mats.ring.dispose();
    },
    [mats],
  );
  useLayoutEffect(() => {
    const g = countRef.current;
    if (!g) return;
    addToList(runtime.billboards, g);
    return () => removeFromList(runtime.billboards, g);
  }, [runtime]);

  const level = useRef(0);
  useFrame((_, delta) => {
    const t = runtime.sim?.t ?? 0;
    const dt = Math.min(0.1, delta);
    level.current += ((pending > 0 ? 1 : 0) - level.current) * (1 - Math.exp(-4 * dt));
    const a = level.current;
    const pulse = pending > 0 && !runtime.reducedMotion ? 0.5 - 0.5 * Math.cos((t * Math.PI * 2) / 1.6) : 0;
    const orb = orbRef.current;
    if (orb) {
      orb.scale.setScalar(1 + 0.12 * pulse * a);
      mats.orb.color.copy(ORB_CALM).lerp(ORB_AMBER, a);
    }
    const ring = ringRef.current;
    if (ring) {
      ring.rotation.y += dt * (runtime.reducedMotion ? 0.05 : 0.35);
      mats.ring.color.copy(RING_CALM).lerp(RING_AMBER, a);
    }
    const count = countRef.current;
    if (count) count.visible = pending > 0;
  }, -2);

  const onOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    runtime.setCursor('default');
    const text = pending === 0 ? 'Nothing needs you right now.' : pending === 1 ? '1 item needs you.' : `${pending} items need you.`;
    runtime.showTooltip({ owner: 'orb', text, x: APPROVALS.x, y: APPROVALS.orbY + 0.55, z: APPROVALS.z });
  };
  const onOut = () => {
    runtime.setCursor('');
    runtime.hideTooltip('orb');
  };

  return (
    <group position={[APPROVALS.x, 0, APPROVALS.z]}>
      {FINISHES.map((f: Finish) => {
        const g = p.counter.get(f);
        return g ? <mesh key={f} geometry={g} material={office[f] as Material} /> : null;
      })}
      <group position={[0, APPROVALS.orbY, 0]}>
        <mesh ref={orbRef} geometry={p.orb} material={mats.orb} />
        <group rotation={[0.42, 0, 0.18]}>
          <mesh ref={ringRef} geometry={p.ring} material={mats.ring} />
        </group>
        <mesh geometry={p.hit} material={m.proxy} onPointerOver={onOver} onPointerOut={onOut} />
      </group>
      <group ref={countRef} position={[0, APPROVALS.orbY + 0.42, 0]} visible={false}>
        <Suspense fallback={null}>
          <Text
            font={FONT_URL}
            characters={FONT_CHARS}
            fontSize={0.26}
            color={C.ink}
            anchorX="center"
            anchorY="bottom"
            outlineWidth={0.02}
            outlineColor="#ffffff"
            material={countMat()}
            renderOrder={21}
          >
            {String(Math.min(pending, 999))}
          </Text>
        </Suspense>
      </group>
    </group>
  );
});
