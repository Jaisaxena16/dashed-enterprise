// Everything inside the canvas. Reads live data from the store, turns it into figure states with
// figureFor() (re-evaluated every second so "done" times out), feeds the simulation, and renders the
// studio set: a white product-shot stage under soft studio light. The
// simulation and all per-frame work happen in useFrame, never in React state.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { PMREMGenerator } from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { figureFor, type FigureView } from '../../../shared/figure.ts';
import { colorForIndex } from '../../../shared/palette.ts';
import type { AgentDef, NeedItem, Run } from '../../../shared/types.ts';
import { motionReduced } from '../fx/prefs.ts';
import { useDashed } from '../store.ts';
import { ApprovalsDesk } from './ApprovalsDesk.tsx';
import { safeHex } from './assets.ts';
import { CameraRig } from './CameraRig.tsx';
import { Desks } from './Desks.tsx';
import { Effects } from './Effects.tsx';
import { Figures, type FigureAgent } from './Figures.tsx';
import type { PillItem } from './labels.ts';
import { computeLayout } from './layout.ts';
import { Packets } from './Packets.tsx';
import { PillDriver } from './Pills.tsx';
import { Office } from './Office.tsx';
import { Platform } from './Platform.tsx';
import type { FloorRuntime } from './runtime.ts';
import { usePreviewFigures } from '../fx/preview.ts';
import { FloorFx } from './FloorFx.tsx';
import { sameSessions, sessionCount, sessionsOf } from './sessions.ts';
import { WorkProps } from './WorkProps.tsx';
import { FloorSim, FramePacer } from './steering.ts';
import { TaskWall } from './TaskWall.tsx';
import { Tooltip } from './Tooltip.tsx';

declare global {
  interface Window {
    /** Rolling 2 second average frame rate of the floor, for verification. */
    __dashedFps?: number;
    /** Draw calls in the last floor frame (scene plus effects), for verification. */
    __dashedFloorCalls?: number;
  }
}

/** A clock that ticks once a second, so figureFor can expire "done" and "error" holds. */
function useSecondTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // Nothing to expire while the floor is not showing (Home hidden, tab hidden): no timer, no re-render each second.
    if (!active) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** FigureViews keyed by agent, reusing the previous object when nothing about it changed. */
function useFigureViews(agents: AgentDef[], runs: Run[], needs: NeedItem[], now: number): ReadonlyMap<string, FigureView> {
  const prev = useRef<Map<string, FigureView>>(new Map());
  return useMemo(() => {
    const next = new Map<string, FigureView>();
    let changed = prev.current.size !== agents.length;
    for (const a of agents) {
      const v = figureFor(a, runs, needs, now);
      const p = prev.current.get(a.id);
      if (p && p.state === v.state && p.runId === v.runId && p.label === v.label && p.since === v.since && sameSessions(p.sessions, v.sessions)) {
        next.set(a.id, p);
      } else {
        next.set(a.id, v);
        changed = true;
      }
    }
    if (!changed) return prev.current;
    prev.current = next;
    return next;
  }, [agents, runs, needs, now]);
}

/** Rolling frame-rate meter over the last two seconds, allocation free. */
class FpsMeter {
  private readonly buf = new Float32Array(1024);
  private start = 0;
  private n = 0;
  private sum = 0;

  push(dt: number): number {
    const len = this.buf.length;
    if (dt > 0 && dt < 0.5) {
      if (this.n === len) {
        this.sum -= this.buf[this.start];
        this.start = (this.start + 1) % len;
        this.n--;
      }
      this.buf[(this.start + this.n) % len] = dt;
      this.n++;
      this.sum += dt;
      while (this.n > 1 && this.sum - this.buf[this.start] >= 2) {
        this.sum -= this.buf[this.start];
        this.start = (this.start + 1) % len;
        this.n--;
      }
    }
    return this.sum > 0 ? this.n / this.sum : 0;
  }
}

const SimDriver = memo(function SimDriver({ runtime }: { runtime: FloorRuntime }) {
  const gl = useThree((s) => s.gl);
  const meter = useMemo(() => new FpsMeter(), []);
  useLayoutEffect(() => {
    gl.info.autoReset = false;
    return () => {
      gl.info.autoReset = true;
    };
  }, [gl]);
  useFrame((_, delta) => {
    window.__dashedFloorCalls = gl.info.render.calls;
    gl.info.reset();
    window.__dashedFps = Math.round(meter.push(delta) * 10) / 10;
    const sim = runtime.sim;
    if (!sim) return;
    sim.reducedMotion = runtime.reducedMotion;
    sim.update(delta);
  }, -3);
  return null;
});

/** After input, a selection or a reset the camera may still be gliding or damping, so keep the full rate this long. */
const CAMERA_HOLD_MS = 1500;
/** The arrival glide lasts 1.9 s from the first frame. */
const INTRO_HOLD_MS = 3200;
/** Hold the full rate this long after the last motion, so fades and ripples finish smoothly. */
const LINGER_MS = 700;

/**
 * The floor's render loop. The Canvas runs with frameloop "never" and this draws frames with advance(),
 * paced by FramePacer (steering.ts): it measures the display's refresh rate and counts whole vsync ticks,
 * so every gap between drawn frames is even. While anything moves (a figure walking, gesturing or
 * working, an effect playing, the camera moving) it draws every tick up to 125 Hz (99 fps on the
 * owner's 99 Hz monitor; an integer stride above 125 Hz, 72 to 90 fps); while nothing moves it draws
 * every n-th tick for about 30 fps (33 at 99 Hz). The simulation steps on real elapsed time, so walking
 * never slows down. It draws nothing while inactive (the tab is hidden or the floor is scrolled away).
 * A slow camera drift and circling session orbs count as still: they are smooth at about 30 fps.
 */
const FrameGovernor = memo(function FrameGovernor({ runtime, active, selectedId }: { runtime: FloorRuntime; active: boolean; selectedId?: string }) {
  const get = useThree((s) => s.get);
  const pacer = useMemo(() => new FramePacer(), []);
  const hold = useRef({ until: performance.now() + INTRO_HOLD_MS, linger: 0, reset: runtime.resetRequest });
  useEffect(() => {
    hold.current.until = Math.max(hold.current.until, performance.now() + CAMERA_HOLD_MS);
  }, [selectedId]);
  useEffect(() => {
    if (!active) return undefined;
    let raf = 0;
    let fresh = true;
    pacer.reset();
    // A resize clears the canvas, so it counts as movement for a moment (it draws a frame or two, then rests again).
    const onResize = () => {
      hold.current.until = Math.max(hold.current.until, performance.now() + CAMERA_HOLD_MS);
    };
    window.addEventListener('resize', onResize);
    const tick = (ts: number) => {
      raf = requestAnimationFrame(tick);
      const state = get();
      const now = performance.now();
      const h = hold.current;
      if (runtime.resetRequest !== h.reset) {
        h.reset = runtime.resetRequest;
        h.until = Math.max(h.until, now + CAMERA_HOLD_MS);
      }
      const moving = now < h.until || runtime.cameraMoving || runtime.keys.size > 0 || now - runtime.lastInput < CAMERA_HOLD_MS || (runtime.sim?.isBusy() ?? true);
      if (moving) h.linger = now + LINGER_MS;
      // Reduced motion: draw only while something changes (an input, a camera move, an agent at work), then rest. No idle loop.
      if (motionReduced() && now >= h.linger) {
        fresh = true;
        return;
      }
      if (!pacer.due(ts, now < h.linger)) return;
      if (fresh) {
        // In "never" mode the clock is the timestamp we hand over: start it one display tick back so the
        // first frame after a pause is a normal frame, not a jump across the whole pause.
        fresh = false;
        state.clock.elapsedTime = ts / 1000 - 1 / pacer.refreshHz();
      }
      state.advance(ts / 1000);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [active, get, pacer, runtime]);
  return null;
});

/**
 * Studio light knobs. A neutral white
 * key from the upper left, a soft fill from the right, a white-over-warm-grey hemisphere, and a
 * procedural room environment (three's RoomEnvironment, built locally, no network) for the glossy
 * clearcoat highlights. NeutralToneMapping (Floor.tsx) keeps whites white and agent colours saturated.
 */
export const STUDIO_LIGHT = {
  hemi: 1.55,
  hemiSky: '#FFFFFF',
  hemiGround: '#EDEDE9',
  key: 1.75,
  keyPos: [-9, 14, 6] as [number, number, number],
  fill: 0.5,
  fillPos: [10, 7, -3] as [number, number, number],
  /** Strength of the room environment on standard and glossy materials. */
  environment: 0.42,
} as const;

const Lights = memo(function Lights() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  // The room environment: rendered once into a PMREM cube, used for reflections and soft ambient light.
  useEffect(() => {
    const pmrem = new PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const env = pmrem.fromScene(room, 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = STUDIO_LIGHT.environment;
    return () => {
      if (scene.environment === env) scene.environment = null;
      env.dispose();
      pmrem.dispose();
      room.traverse((o) => {
        const mesh = o as { geometry?: { dispose(): void }; material?: { dispose(): void } };
        mesh.geometry?.dispose();
        mesh.material?.dispose();
      });
    };
  }, [gl, scene]);
  return (
    <>
      <hemisphereLight args={[STUDIO_LIGHT.hemiSky, STUDIO_LIGHT.hemiGround, STUDIO_LIGHT.hemi]} />
      <directionalLight position={STUDIO_LIGHT.keyPos} intensity={STUDIO_LIGHT.key} color="#FFFFFF" />
      <directionalLight position={STUDIO_LIGHT.fillPos} intensity={STUDIO_LIGHT.fill} color="#F4F6FF" />
    </>
  );
});

/** The pills the scene wants: a plate per agent, a label per agent, and the eight latest step bubbles. */
function pillItems(agents: readonly FigureAgent[], views: ReadonlyMap<string, FigureView>): PillItem[] {
  const out: PillItem[] = [];
  const bubbles: FigureView[] = [];
  for (const a of agents) {
    const v = views.get(a.id);
    const count = sessionCount(v);
    const needs = v?.state === 'needs_you' || sessionsOf(v).some((s) => s.state === 'needs_you');
    out.push({ key: `plate:${a.id}`, agentId: a.id, kind: 'plate', text: a.name, count, needs });
    out.push({ key: `name:${a.id}`, agentId: a.id, kind: 'name', text: a.name, count, needs });
    if (v && (v.state === 'working' || v.state === 'needs_you') && v.label) bubbles.push(v);
  }
  bubbles.sort((a, b) => (b.since ?? '').localeCompare(a.since ?? ''));
  for (const v of bubbles.slice(0, 8)) {
    out.push({ key: `bubble:${v.agentId}`, agentId: v.agentId, kind: 'bubble', text: v.label ?? '', count: 0, needs: v.state === 'needs_you' });
  }
  return out;
}

export const Scene = memo(function Scene({
  runtime,
  selectedId,
  bloom,
  active = true,
}: {
  runtime: FloorRuntime;
  selectedId?: string;
  bloom: boolean;
  /** False while the tab is hidden or the floor is scrolled away: nothing is drawn. */
  active?: boolean;
}) {
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const needs = useDashed((s) => s.needs);
  const tasks = useDashed((s) => s.tasks);
  const handovers = useDashed((s) => s.handovers);
  const snapshotSeq = useDashed((s) => s.snapshotSeq);
  const now = useSecondTick(active);

  const rosterKey = agents.map((a) => `${a.id}\u0001${a.name}\u0001${a.icon}\u0001${a.color}`).join('\u0002');
  const figureAgents = useMemo<FigureAgent[]>(
    () => agents.map((a, i) => ({ id: a.id, name: a.name || a.id, color: safeHex(a.color, colorForIndex(i)) })),
    // The roster key captures every field used here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rosterKey],
  );
  const layout = useMemo(
    () => computeLayout(agents),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rosterKey],
  );
  const liveViews = useFigureViews(agents, runs, needs, now);
  // The Preview showcase can drive figures without touching real runs (fx/preview.ts).
  const previewViews = usePreviewFigures();
  const views = useMemo(() => {
    if (previewViews.size === 0) return liveViews;
    const merged = new Map(liveViews);
    // Real work always wins: the Preview never replaces the view of an agent that is doing something.
    for (const [id, v] of previewViews) if (liveViews.get(id)?.state === 'idle') merged.set(id, v);
    return merged;
  }, [liveViews, previewViews]);
  const pending = useMemo(() => needs.filter((n) => n.status === 'pending').length, [needs]);

  const colors = useMemo(() => new Map(figureAgents.map((a) => [a.id, a.color])), [figureAgents]);
  const pills = useMemo(() => pillItems(figureAgents, views), [figureAgents, views]);

  const [sim] = useState(() => new FloorSim(layout));
  useLayoutEffect(() => {
    runtime.sim = sim;
    return () => {
      if (runtime.sim === sim) runtime.sim = null;
    };
  }, [runtime, sim]);
  useLayoutEffect(() => {
    if (sim.layout !== layout) sim.setLayout(layout);
    runtime.layout = layout;
  }, [sim, layout, runtime]);
  // A new snapshot (first load or a reconnect) is a baseline: figures that changed while the client was
  // away snap into place with their cheer or concern already played (
  // celebrates).
  const seenSeq = useRef(snapshotSeq);
  useLayoutEffect(() => {
    const baseline = seenSeq.current !== snapshotSeq;
    seenSeq.current = snapshotSeq;
    sim.sync(figureAgents, views, baseline);
    runtime.names = new Map(figureAgents.map((a) => [a.id, a.name]));
  }, [sim, figureAgents, views, runtime, snapshotSeq]);
  useLayoutEffect(() => {
    runtime.selectedId = selectedId;
  }, [runtime, selectedId]);
  useLayoutEffect(() => {
    runtime.pills.set(pills);
  }, [runtime, pills]);

  return (
    <>
      <Lights />
      <FrameGovernor runtime={runtime} active={active} selectedId={selectedId} />
      <SimDriver runtime={runtime} />
      <Platform />
      <Office />
      <Desks runtime={runtime} layout={layout} agents={figureAgents} />
      <ApprovalsDesk runtime={runtime} pending={pending} />
      <TaskWall runtime={runtime} tasks={tasks} />
      <Figures runtime={runtime} agents={figureAgents} views={views} />
      <Packets runtime={runtime} layout={layout} handovers={handovers} colors={colors} />
      <WorkProps runtime={runtime} />
      <FloorFx runtime={runtime} />
      <Tooltip runtime={runtime} />
      <CameraRig runtime={runtime} selectedId={selectedId} />
      <PillDriver runtime={runtime} />
      {bloom ? <Effects /> : null}
    </>
  );
});
