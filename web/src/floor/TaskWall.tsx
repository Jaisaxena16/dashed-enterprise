// The task wall along the back edge: a leaning white board with a thin ink frame and one small glossy
// tile per open Notion task, grouped in columns by status. Tiles are
// one instanced draw and they live: a new task's tile drops in from above and settles with a ripple, a
// tile whose status changed slides to its new column, a tile whose task left shrinks away. Hovering shows
// the title. With no open tasks the board says so, so it never reads as a blank sign. Planning and motion
// are pure and tested (props/wallplan.ts, props/tilefield.ts).
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import {
  BoxGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  RingGeometry,
  Vector3,
  type Group,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Task } from '../../../shared/types.ts';
import { useFxEvent } from '../fx/motion.ts';
import { C, capacityFor, disposeValues, materials, registerCacheReset, vividInPlace } from './assets.ts';
import { WALL } from './layout.ts';
import { TileField } from './props/tilefield.ts';
import { TILE, planWall } from './props/wallplan.ts';
import { useTaskLists } from '../taskLists.ts';
import type { FloorRuntime } from './runtime.ts';
import { FONT_CHARS, FONT_URL } from './text.ts';

const LEAN = -0.1;
const RIPPLES = 4;
const RIPPLE_S = 0.8;
/** Spare instances beyond the planned tiles, for tiles that are shrinking away. */
const GHOST_ROOM = 16;

// Status colours. Tasks are content, so they carry the state colours by what a status means, whatever it is called:
// azure in progress, amber waiting, coral parked, grey to do.
const ROLE_COLOR: Record<string, string> = {
  todo: '#9A9A94',
  waiting: C.amber,
  active: C.azure,
  parked: C.coral,
};
const OTHER_COLOR = C.ink2;

function statusColor(role: string, out: Color): Color {
  return out.set(ROLE_COLOR[role] ?? OTHER_COLOR);
}

const _m = new Matrix4();
const _p = new Vector3();
const _s = new Vector3();
const _q = new Quaternion();
const _c = new Color();

let tileGeo: RoundedBoxGeometry | null = null;
let barGeo: BoxGeometry | null = null;
let rippleGeo: RingGeometry | null = null;
let tileMat: MeshStandardMaterial | null = null;
let panelMat: MeshStandardMaterial | null = null;
let barMat: MeshBasicMaterial | null = null;
let frameMat: MeshBasicMaterial | null = null;
registerCacheReset(() => {
  disposeValues({ tileGeo, barGeo, rippleGeo, tileMat, panelMat, barMat, frameMat });
  tileGeo = barGeo = null;
  rippleGeo = null;
  tileMat = panelMat = null;
  barMat = null;
  frameMat = null;
});

interface Ripple {
  x: number;
  y: number;
  /** Seconds since it started; negative while idle. */
  age: number;
}

export const TaskWall = memo(function TaskWall({ runtime, tasks }: { runtime: FloorRuntime; tasks: Task[] }) {
  if (!tileGeo) tileGeo = new RoundedBoxGeometry(TILE, TILE, 0.03, 2, 0.05);
  if (!barGeo) barGeo = new BoxGeometry(1, 0.035, 0.02);
  if (!rippleGeo) rippleGeo = new RingGeometry(0.17, 0.2, 40);
  if (!tileMat) tileMat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.28, metalness: 0 });
  // A white satin board: the tiles carry the colour, the thin ink frame gives the crisp product edge.
  if (!panelMat) panelMat = new MeshStandardMaterial({ color: C.white, roughness: 0.5, metalness: 0 });
  if (!frameMat) frameMat = new MeshBasicMaterial({ color: C.ink });

  const { statuses } = useTaskLists();
  const plan = useMemo(() => planWall(tasks, WALL.maxWidth, statuses), [tasks, statuses]);
  const cap = capacityFor(plan.tiles.length + GHOST_ROOM, 64);
  const groupRef = useRef<Group>(null);
  const outerRef = useRef<Group>(null);
  const hovered = useRef(-1);
  const [field] = useState(() => new TileField());
  const colorVersion = useRef(-1);

  const panel = useMemo(() => new RoundedBoxGeometry(plan.width, plan.height, 0.04, 2, 0.03), [plan.width, plan.height]);
  const base = useMemo(() => new RoundedBoxGeometry(plan.width + 0.24, WALL.baseY, 0.34, 2, 0.04), [plan.width]);
  // A thin ink frame around the board: four bars merged into one draw.
  const frame = useMemo(() => {
    const w = plan.width;
    const h = plan.height;
    const t = 0.028;
    const parts = [
      new BoxGeometry(w + t, t, 0.035).translate(0, h, 0.012),
      new BoxGeometry(w + t, t, 0.035).translate(0, 0, 0.012),
      new BoxGeometry(t, h, 0.035).translate(-w / 2, h / 2, 0.012),
      new BoxGeometry(t, h, 0.035).translate(w / 2, h / 2, 0.012),
    ];
    const g = mergeGeometries(parts) ?? new BoxGeometry(0.01, 0.01, 0.01);
    for (const p of parts) p.dispose();
    return g;
  }, [plan.width, plan.height]);
  const ripples = useMemo<{ items: Ripple[]; meshes: Mesh[] }>(
    () => ({
      items: Array.from({ length: RIPPLES }, () => ({ x: 0, y: 0, age: -1 })),
      meshes: Array.from({ length: RIPPLES }, () => {
        const mat = new MeshBasicMaterial({ color: C.ink, transparent: true, opacity: 0, depthWrite: false, side: DoubleSide });
        const m = new Mesh(rippleGeo as RingGeometry, mat);
        m.visible = false;
        m.renderOrder = 8;
        m.frustumCulled = false;
        return m;
      }),
    }),
    [],
  );
  useLayoutEffect(() => () => panel.dispose(), [panel]);
  useLayoutEffect(() => () => base.dispose(), [base]);
  useLayoutEffect(() => () => frame.dispose(), [frame]);
  useLayoutEffect(
    () => () => {
      for (const m of ripples.meshes) (m.material as MeshBasicMaterial).dispose();
    },
    [ripples],
  );

  const tiles = useMemo(() => {
    const im = new InstancedMesh(tileGeo as RoundedBoxGeometry, tileMat as MeshStandardMaterial, cap);
    im.instanceMatrix.setUsage(DynamicDrawUsage);
    im.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    im.count = 0;
    return im;
  }, [cap]);
  useLayoutEffect(() => () => tiles.dispose(), [tiles]);
  useLayoutEffect(() => {
    colorVersion.current = -1;
  }, [tiles]);

  const bars = useMemo(() => {
    if (!barMat) barMat = new MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
    const n = Math.max(1, plan.bars.length);
    const im = new InstancedMesh(barGeo as BoxGeometry, barMat, n);
    im.instanceColor = new InstancedBufferAttribute(new Float32Array(n * 3), 3);
    plan.bars.forEach((b, i) => {
      im.setMatrixAt(i, _m.compose(_p.set(b.x, 0.2, 0.03), _q.identity(), _s.set(b.w, 1, 1)));
      im.setColorAt(i, vividInPlace(statusColor(b.role, _c), 0.95));
    });
    im.count = plan.bars.length;
    im.computeBoundingSphere();
    return im;
  }, [plan.bars]);
  useLayoutEffect(() => () => bars.dispose(), [bars]);

  // New plan: tiles move to their slots. Motion is skipped (snap) under reduced motion.
  useLayoutEffect(() => {
    field.sync(plan.tiles, !runtime.reducedMotion, cap);
    hovered.current = -1;
    runtime.hideTooltip('tile');
  }, [plan, cap, field, runtime]);

  // A task created just now: its tile drops in. (Page loads and tracker syncs never do.) While the floor
  // is not drawing (hidden, scrolled away) nothing is marked, so the drop cannot play hours later.
  const lastDraw = useRef(0);
  useFxEvent((env) => {
    if (env.event.type !== 'task.created') return;
    if (performance.now() - lastDraw.current > 600) return;
    field.markCreated(env.event.taskId, !runtime.reducedMotion);
  });

  const impact = (x: number, y: number) => {
    if (runtime.reducedMotion) return;
    let slot = ripples.items[0];
    for (const r of ripples.items) {
      if (r.age < 0) {
        slot = r;
        break;
      }
      if (r.age > slot.age) slot = r;
    }
    slot.x = x;
    slot.y = y;
    slot.age = 0;
  };

  useFrame((state, delta) => {
    lastDraw.current = performance.now();
    // Seen from outside the back of the room, the board steps aside with the window wall behind it.
    const outer = outerRef.current;
    if (outer) outer.visible = state.camera.position.z > WALL.z - 0.4;
    const calm = runtime.reducedMotion;
    const t = runtime.sim?.t ?? 0;
    const dt = Math.min(0.05, delta);
    field.step(dt, !calm, impact);
    const list = field.entries;
    const n = Math.min(list.length, cap);
    if (runtime.sim) {
      let moving = false;
      for (let i = 0; !moving && i < n; i++) {
        const e = list[i];
        moving = e.mode !== 'live' || Math.abs(e.x - e.tx) > 0.002 || Math.abs(e.y - e.ty) > 0.002 || e.scale < 0.999;
      }
      for (let i = 0; !moving && i < RIPPLES; i++) moving = ripples.items[i].age >= 0;
      runtime.sim.activity.wall = moving;
    }

    if (colorVersion.current !== field.version) {
      colorVersion.current = field.version;
      for (let i = 0; i < n; i++) tiles.setColorAt(i, statusColor(list[i].role, _c));
      if (tiles.instanceColor) tiles.instanceColor.needsUpdate = true;
      if (hovered.current >= 0) {
        hovered.current = -1;
        runtime.hideTooltip('tile');
      }
    }

    for (let i = 0; i < n; i++) {
      const e = list[i];
      const lift = i === hovered.current ? 1 : 0;
      const bob = calm || e.mode !== 'live' ? 0 : Math.sin(t * 1.15 + i * 0.83) * 0.012;
      const out = Math.max(0, e.y - e.ty) * 0.15;
      _m.compose(_p.set(e.x, e.y + bob, 0.036 + lift * 0.03 + out), _q.identity(), _s.setScalar(e.scale * (1 + lift * 0.16)));
      tiles.setMatrixAt(i, _m);
    }
    tiles.count = n;
    tiles.instanceMatrix.needsUpdate = true;
    if (n > 0) tiles.computeBoundingSphere();

    // Ripples: one ring spreads out from where a tile touched the board.
    for (let i = 0; i < RIPPLES; i++) {
      const r = ripples.items[i];
      const m = ripples.meshes[i];
      if (r.age < 0) {
        if (m.visible) m.visible = false;
        continue;
      }
      r.age += dt;
      const k = r.age / RIPPLE_S;
      if (k >= 1 || calm) {
        r.age = -1;
        m.visible = false;
        continue;
      }
      m.visible = true;
      m.position.set(r.x, r.y, 0.05);
      m.scale.setScalar(0.5 + k * 2.6);
      (m.material as MeshBasicMaterial).opacity = 0.35 * (1 - k) * (1 - k);
    }
  }, -2);

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const i = e.instanceId ?? -1;
    if (i === hovered.current) return;
    const entry = field.entries[i];
    if (!entry || entry.mode === 'gone') {
      hovered.current = -1;
      runtime.hideTooltip('tile');
      return;
    }
    hovered.current = i;
    const g = groupRef.current;
    if (!g) return;
    runtime.setCursor('default');
    g.updateWorldMatrix(true, false);
    const w = g.localToWorld(new Vector3(entry.x, entry.y + TILE / 2 + 0.06, 0.05));
    runtime.showTooltip({ owner: 'tile', text: `${entry.title} (${entry.status})`, x: w.x, y: w.y, z: w.z });
  };
  const onOut = () => {
    hovered.current = -1;
    runtime.setCursor('');
    runtime.hideTooltip('tile');
  };

  return (
    <group ref={outerRef} position={[0, 0, WALL.z]}>
      <mesh geometry={base} material={materials().pearl} position={[0, WALL.baseY / 2, 0]} />
      <mesh geometry={barGeo as BoxGeometry} material={materials().tealGlow} position={[0, WALL.baseY + 0.004, 0.155]} scale={[plan.width + 0.16, 0.9, 2]} />
      <group ref={groupRef} position={[0, WALL.baseY, 0]} rotation={[LEAN, 0, 0]}>
        <mesh geometry={panel} material={panelMat as MeshStandardMaterial} position={[0, plan.height / 2, 0]} />
        <mesh geometry={frame} material={frameMat as MeshBasicMaterial} renderOrder={6} />
        {plan.tiles.length === 0 && (
          <Text
            font={FONT_URL}
            characters={FONT_CHARS}
            position={[0, plan.height / 2, 0.05]}
            fontSize={0.34}
            color={C.ink}
            anchorX="center"
            anchorY="middle"
            letterSpacing={0.01}
            renderOrder={6}
          >
            Open tasks appear here
          </Text>
        )}
        <primitive object={bars} />
        <primitive object={tiles} onPointerMove={onMove} onPointerOut={onOut} />
        {ripples.meshes.map((m) => (
          <primitive key={m.uuid} object={m} />
        ))}
      </group>
    </group>
  );
});
