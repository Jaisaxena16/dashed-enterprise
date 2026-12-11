// The floor's pills: white pills with ink text and a soft shadow, as page
// elements over the canvas so they stay crisp at any zoom and on the 3840 px ultrawide.
//
// - Name plate: one per agent, on the deck just in front of the spot where it works ("Researcher" or
//   "Researcher · 3" with three open sessions, the count red when one needs you).
// - Name label: over the figure's head while it is away from its desk and busy, hovered, selected or a
//   drop target (at its desk the plate already names it).
// - Step bubble: over the head of an agent that is working or needs you (the eight most recent).
//
// The Scene publishes the list (PillStore on the runtime), FloorPills renders the elements, and PillDriver
// projects every anchor each drawn frame and stacks the pills so no two ever overlap (labels.ts holds
// the pure parts: the store, the stacker and the text size).
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type JSX } from 'react';
import { useFrame } from '@react-three/fiber';
import { Vector3 } from 'three';
import { SEAT_DROP } from './project.ts';
import { labelFontPx, makePill, PillStacker, type Pill, type PillItem } from './labels.ts';
import { RIG } from './rig.ts';
import type { FloorRuntime } from './runtime.ts';
import { FIG_SCALE } from './steering.ts';

// ---------------------------------------------------------------- DOM side (rendered by Floor.tsx)

function PillBody({ item }: { item: PillItem }): JSX.Element {
  if (item.kind === 'bubble') {
    return (
      <>
        {item.needs ? <span className="floor-pill__dot" aria-hidden /> : null}
        <span className={item.needs ? 'floor-pill__text' : 'floor-pill__text shimmer'}>{item.text}</span>
      </>
    );
  }
  return (
    <>
      <span className="floor-pill__text">{item.text}</span>
      {item.count > 1 ? (
        <span className={item.needs ? 'floor-pill__count floor-pill__count--needs' : 'floor-pill__count'}>
          <span aria-hidden>{' · '}</span>
          {item.count}
        </span>
      ) : null}
    </>
  );
}

/** The pill layer over the canvas. Positions are written by PillDriver, never by React. */
export const FloorPills = memo(function FloorPills({ runtime }: { runtime: FloorRuntime }) {
  const items = useSyncExternalStore(runtime.pills.subscribe, () => runtime.pills.get());
  const layerRef = useRef<HTMLDivElement>(null);
  const observer = useMemo(
    () =>
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            for (const e of entries) {
              const key = (e.target as HTMLElement).dataset.pill;
              const rec = key ? runtime.pillEls.get(key) : undefined;
              if (!rec) continue;
              rec.w = (e.target as HTMLElement).offsetWidth;
              rec.h = (e.target as HTMLElement).offsetHeight;
            }
          }),
    [runtime],
  );
  useEffect(() => () => observer?.disconnect(), [observer]);
  useLayoutEffect(() => {
    runtime.pillLayer = layerRef.current;
    return () => {
      if (runtime.pillLayer === layerRef.current) runtime.pillLayer = null;
    };
  }, [runtime]);

  // One stable ref callback per pill key, so a re-render never detaches and re-registers an element.
  const refs = useMemo(() => new Map<string, (el: HTMLDivElement | null) => void>(), []);
  const register = useCallback(
    (key: string) => {
      let fn = refs.get(key);
      if (!fn) {
        fn = (el: HTMLDivElement | null) => {
          if (el) {
            runtime.pillEls.set(key, { el, w: el.offsetWidth, h: el.offsetHeight, shown: false, transform: '' });
            observer?.observe(el);
          } else {
            const rec = runtime.pillEls.get(key);
            if (rec) observer?.unobserve(rec.el);
            runtime.pillEls.delete(key);
            refs.delete(key);
          }
        };
        refs.set(key, fn);
      }
      return fn;
    },
    [runtime, observer, refs],
  );
  // Text changes keep the element: measure again after every render.
  useLayoutEffect(() => {
    for (const rec of runtime.pillEls.values()) {
      rec.w = rec.el.offsetWidth;
      rec.h = rec.el.offsetHeight;
    }
  }, [items, runtime]);

  return (
    <div ref={layerRef} className="floor__pills" aria-hidden>
      {items.map((item) => (
        <div
          key={item.key}
          ref={register(item.key)}
          data-pill={item.key}
          className={`floor-pill floor-pill--${item.kind}${item.kind === 'bubble' && item.needs ? ' floor-pill--needs' : ''}`}
        >
          <PillBody item={item} />
        </div>
      ))}
    </div>
  );
});

// ---------------------------------------------------------------- 3D side (rendered inside the Canvas)

/** Pixels between a figure's feet and the top of its name plate. */
const PLATE_GAP_PX = 10;
/** Pixels between the top of a head and the bottom of a label or bubble. */
const HEAD_GAP_PX = 8;
/** Metres a step bubble rises while its agent's job hologram shows (the hologram tops out about 1.3 m above the desk). */
const HOLO_BUBBLE_LIFT = 1.0;

const _v = new Vector3();

/** Projects every pill's anchor, stacks them and writes their transforms. Runs after the camera moves. */
export const PillDriver = memo(function PillDriver({ runtime }: { runtime: FloorRuntime }) {
  const state = useRef({ pills: [] as Pill[], stacker: new PillStacker(), width: -1 });

  useFrame((s, delta) => {
    const sim = runtime.sim;
    const layout = runtime.layout;
    const layer = runtime.pillLayer;
    if (!sim || !layout || !layer) return;
    const st = state.current;
    const W = s.size.width;
    const H = s.size.height;
    if (W !== st.width) {
      st.width = W;
      layer.style.setProperty('--floor-pill-fs', `${labelFontPx(W)}px`);
    }
    const items = runtime.pills.get();
    while (st.pills.length < items.length) st.pills.push(makePill());
    const cam = s.camera;
    const home = runtime.homeZoom > 0 ? runtime.homeZoom : runtime.zoom;
    const closeUp = runtime.zoom > home * 1.45;
    const k = 1 - Math.exp(-6 * Math.min(0.1, delta));
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const p = st.pills[i];
      const rec = runtime.pillEls.get(it.key);
      p.want = false;
      p.priority = 9;
      if (!rec) continue;
      p.w = rec.w;
      p.h = rec.h;
      const f = sim.byId.get(it.agentId);
      let wx: number;
      let wy: number;
      let wz: number;
      if (it.kind === 'plate') {
        const desk = layout.deskByAgent.get(it.agentId);
        if (!desk) continue;
        wx = desk.stand.x;
        wy = desk.floorY;
        wz = desk.stand.z;
        p.dir = 1;
        p.priority = 4;
        p.want = true;
      } else {
        if (!f) continue;
        const top = f.y + f.pose.hop + f.pose.bob + RIG.height * FIG_SCALE * (1 + 0.05 * f.hover) - SEAT_DROP * f.sit;
        wx = f.x;
        wz = f.z;
        p.dir = -1;
        if (it.kind === 'bubble') {
          const want = runtime.holoIds.has(f.id) ? HOLO_BUBBLE_LIFT : 0;
          f.bubbleLift = runtime.reducedMotion ? want : f.bubbleLift + (want - f.bubbleLift) * k;
          wy = top + f.bubbleLift;
          p.priority = it.needs ? 0 : 1;
          p.want = true;
        } else {
          wy = top;
          const atDesk = f.arrived && (f.goal === 'desk' || f.goal === 'beside');
          const pointed = runtime.hoveredId === f.id || runtime.selectedId === f.id || runtime.dropTargetId === f.id;
          p.priority = pointed ? 2 : 3;
          p.want = pointed || (!atDesk && (f.state !== 'idle' || closeUp));
        }
      }
      _v.set(wx, wy, wz).project(cam);
      if (!Number.isFinite(_v.x) || _v.z < -1 || _v.z > 1) {
        p.want = false;
        continue;
      }
      p.x = ((_v.x + 1) / 2) * W;
      p.y = ((1 - _v.y) / 2) * H + (p.dir > 0 ? PLATE_GAP_PX : -HEAD_GAP_PX);
    }
    st.stacker.place(st.pills, items.length, W, H);
    for (let i = 0; i < items.length; i++) {
      const rec = runtime.pillEls.get(items[i].key);
      if (!rec) continue;
      const p = st.pills[i];
      if (p.shown) {
        const tr = `translate3d(${Math.round(p.left * 2) / 2}px, ${Math.round(p.top * 2) / 2}px, 0)`;
        if (tr !== rec.transform) {
          rec.transform = tr;
          rec.el.style.transform = tr;
        }
      }
      if (p.shown !== rec.shown) {
        rec.shown = p.shown;
        rec.el.dataset.shown = p.shown ? 'yes' : 'no';
      }
    }
  }, -0.2);

  return null;
});
