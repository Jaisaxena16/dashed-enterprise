// The Floor: Dashed's studio set, a white isometric product render
// floating on the page, where every agent is a glossy figure whose every move is real state. Lazy-loaded
// by the app; throws when WebGL is missing so the app's fallback (a plain grid of agents) shows instead.
// Every fact here is also in the DOM elsewhere.
import './floor.css';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type JSX, type KeyboardEvent, type RefObject } from 'react';
import { Canvas, type RootState } from '@react-three/fiber';
import { NeutralToneMapping, Raycaster, Vector2, Vector3, type Intersection } from 'three';
import { figureFor } from '../../../shared/figure.ts';
import { registerProjector } from '../fx/anchors.ts';
import { motionReduced, subscribeMotion } from '../fx/prefs.ts';
import { useDashed } from '../store.ts';
import { acquireAssets } from './assets.ts';
import { bloomWanted } from './Effects.tsx';
import { budgetDpr, CAMERA_FAR, CAMERA_FOV, CAMERA_NEAR } from './layout.ts';
import { FloorPills } from './Pills.tsx';
import { HEAD_HEIGHT, projectFigure } from './project.ts';
import { createRuntime, type FloorRuntime } from './runtime.ts';
import { Scene } from './Scene.tsx';
import { sessionCount, sessionWords } from './sessions.ts';

export interface FloorProps {
  selectedAgentId?: string;
  onSelectAgent: (agentId: string) => void;
  onDropTask: (taskId: string, agentId: string) => void;
}

/** Keys that move the camera while the floor has focus (see CameraRig). */
const CAMERA_KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'q', 'e', '+', '=', '-', '_']);

/** The drag type the Tasks board, Today and the Floor agree on. */
const TASK_TYPE = 'application/x-dashed-task';

const CAMERA = { position: [22, 18, 20] as [number, number, number], fov: CAMERA_FOV, near: CAMERA_NEAR, far: CAMERA_FAR };
// Transparent canvas (the white page shows through), neutral tone mapping so whites stay white and agent
// colours stay saturated.
const GL = { antialias: true, alpha: true, powerPreference: 'high-performance' as const, toneMapping: NeutralToneMapping };
/** With bloom on, the EffectComposer multisamples its own target, so the canvas must not pay for MSAA too. */
const GL_BLOOM = { ...GL, antialias: false };

/**
 * Device pixel ratio for the canvas: the screen's own, capped so the drawing buffer stays under about
 * six million pixels (layout.ts budgetDpr). 3840 x 1200 at DPR 1 renders at full resolution and rate.
 */
function useBudgetDpr(ref: RefObject<HTMLDivElement | null>): number {
  const [dpr, setDpr] = useState(() => budgetDpr(1600, 900, typeof window === 'undefined' ? 1 : window.devicePixelRatio));
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const apply = () => {
      const r = el.getBoundingClientRect();
      const next = budgetDpr(r.width, r.height, window.devicePixelRatio || 1);
      setDpr((cur) => (cur === next ? cur : next));
    };
    apply();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply);
    ro?.observe(el);
    // A move to another monitor changes devicePixelRatio without a resize.
    window.addEventListener('resize', apply);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, [ref]);
  return dpr;
}

let webgl: boolean | null = null;
function webglAvailable(): boolean {
  if (webgl !== null) return webgl;
  try {
    const c = document.createElement('canvas');
    const ctx = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    webgl = !!ctx;
    ctx?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webgl = false;
  }
  return webgl;
}

const _ndc = new Vector2();
const _v = new Vector3();
const _hits: Intersection[] = [];
const _ray = new Raycaster();

/** The agent under a screen point: a figure (exact hit, or the nearest within 36 px), else a desk. */
function agentAt(runtime: FloorRuntime, clientX: number, clientY: number): string | undefined {
  const st = runtime.getState?.();
  const sim = runtime.sim;
  if (!st || !sim) return undefined;
  const rect = st.gl.domElement.getBoundingClientRect();
  if (!rect.width || !rect.height) return undefined;
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  _ndc.set((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1);
  _ray.setFromCamera(_ndc, st.camera);
  _hits.length = 0;
  if (runtime.figureProxy) _ray.intersectObject(runtime.figureProxy, false, _hits);
  const hit = _hits.find((h) => h.instanceId !== undefined);
  if (hit && hit.instanceId !== undefined) {
    const id = sim.figures[hit.instanceId]?.id;
    if (id) return id;
  }
  let best: string | undefined;
  let bestD = 36;
  for (const f of sim.figures) {
    _v.set(f.x, f.y + HEAD_HEIGHT * 0.55, f.z).project(st.camera);
    const d = Math.hypot(((_v.x + 1) / 2) * rect.width - px, ((1 - _v.y) / 2) * rect.height - py);
    if (d < bestD) {
      bestD = d;
      best = f.id;
    }
  }
  if (best) return best;
  _hits.length = 0;
  if (runtime.deskProxy) _ray.intersectObject(runtime.deskProxy, false, _hits);
  const desk = _hits.find((h) => h.instanceId !== undefined);
  if (desk && desk.instanceId !== undefined) return runtime.deskOwners[desk.instanceId] || undefined;
  return undefined;
}

function hasTask(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(TASK_TYPE);
}

/** Screen-reader summary of who is doing what (the floor itself is decorative to assistive tech). */
const FloorSummary = memo(function FloorSummary({ id, active }: { id: string; active: boolean }) {
  const agents = useDashed((s) => s.agents);
  const runs = useDashed((s) => s.runs);
  const needs = useDashed((s) => s.needs);
  // Hold timers expire with time, not with store changes, so the summary re-reads the clock too.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined; // Home hidden or tab hidden: nobody reads it, so no clock
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, [active]);
  const text = useMemo(() => {
    const now = clock;
    let working = 0;
    let waiting = 0;
    let errors = 0;
    const multi: string[] = [];
    for (const a of agents) {
      const v = figureFor(a, runs, needs, now);
      if (v.state === 'working') working++;
      else if (v.state === 'needs_you') waiting++;
      else if (v.state === 'error') errors++;
      const words = sessionWords(a.name || a.id, sessionCount(v));
      if (words) multi.push(words);
    }
    const parts = [`${agents.length} ${agents.length === 1 ? 'agent' : 'agents'} on the floor.`];
    parts.push(`${working} working, ${waiting} waiting for you, ${errors} with an error.`);
    if (multi.length > 0) parts.push(`More than one open session: ${multi.join('; ')}.`);
    parts.push('Drag a task onto a figure to start that agent on it. With the floor focused, W A S D or the arrow keys move the view, Q and E turn it, plus and minus zoom, and R goes back to the whole office.');
    return parts.join(' ');
  }, [agents, runs, needs, clock]);
  return (
    <p id={id} className="floor__sr">
      {text}
    </p>
  );
});

export default function Floor({ selectedAgentId, onSelectAgent, onDropTask }: FloorProps): JSX.Element {
  if (!webglAvailable()) {
    throw new Error('This browser cannot draw 3D right now (WebGL is unavailable), so the agents are shown as a list instead.');
  }
  const [runtime] = useState(createRuntime);
  const wrapRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const descId = useId();
  const callbacks = useRef({ onSelectAgent, onDropTask });
  useLayoutEffect(() => {
    callbacks.current = { onSelectAgent, onDropTask };
  }, [onSelectAgent, onDropTask]);

  useLayoutEffect(() => {
    runtime.onSelectAgent = (id) => callbacks.current.onSelectAgent(id);
    runtime.setCursor = (cursor) => {
      const el = wrapRef.current;
      if (el && el.style.cursor !== cursor) el.style.cursor = cursor;
    };
    return () => {
      runtime.onSelectAgent = () => undefined;
      runtime.setCursor = () => undefined;
    };
  }, [runtime]);

  // Free the shared geometries, materials and textures when the last floor goes away.
  useEffect(() => acquireAssets(), []);

  // Calm motion when either the system or Dashed's own Motion setting asks for it, followed live.
  useEffect(() => {
    const apply = () => {
      runtime.reducedMotion = motionReduced();
    };
    apply();
    return subscribeMotion(apply);
  }, [runtime]);

  // Tell the 2D layer where each figure's head is on screen, so relay orbs start and end there.
  useEffect(() => registerProjector((agentId) => projectFigure(runtime, agentId)), [runtime]);

  // Pause the render loop while the tab is hidden or the floor is scrolled out of view.
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const onVis = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1];
      if (e) setOnScreen(e.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const [bloom] = useState(bloomWanted);
  const active = pageVisible && onScreen;
  const dpr = useBudgetDpr(wrapRef);

  const onCreated = useCallback(
    (state: RootState) => {
      runtime.getState = state.get;
    },
    [runtime],
  );
  const onMissed = useCallback(
    (e: MouseEvent) => {
      if (e.type === 'dblclick') runtime.resetRequest++;
    },
    [runtime],
  );
  const touch = useCallback(() => {
    runtime.lastInput = performance.now();
  }, [runtime]);

  // Camera keys while the floor has focus: W A S D or the arrows pan, Q and E turn, + and - zoom, R resets.
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k === 'r' || k === 'home') {
        if (!e.repeat) runtime.resetRequest++;
        e.preventDefault();
        return;
      }
      if (CAMERA_KEYS.has(k)) {
        runtime.keys.add(k);
        runtime.lastInput = performance.now();
        e.preventDefault();
      }
    },
    [runtime],
  );
  const onKeyUp = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      runtime.keys.delete(e.key.toLowerCase());
    },
    [runtime],
  );
  const releaseKeys = useCallback(() => runtime.keys.clear(), [runtime]);
  // A press on the floor gives it keyboard focus, so the camera keys work straight after a drag.
  const press = useCallback(() => {
    runtime.lastInput = performance.now();
    const el = wrapRef.current;
    // No focus ring for a pointer press (focusVisible: false); Tab still shows it.
    if (el && document.activeElement !== el) el.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  }, [runtime]);
  useEffect(() => {
    window.addEventListener('blur', releaseKeys);
    return () => window.removeEventListener('blur', releaseKeys);
  }, [releaseKeys]);
  const resetView = useCallback(() => {
    runtime.resetRequest++;
    wrapRef.current?.focus({ preventScroll: true });
  }, [runtime]);

  // ---------------------------------------------------------------- drag a task onto a figure

  const clearDrop = useCallback(() => {
    runtime.dropTargetId = undefined;
    const hint = hintRef.current;
    if (hint) hint.hidden = true;
  }, [runtime]);

  const showHint = useCallback(
    (agentId: string | undefined, clientX: number, clientY: number) => {
      const hint = hintRef.current;
      const wrap = wrapRef.current;
      if (!hint || !wrap) return;
      const name = agentId ? runtime.names.get(agentId) : undefined;
      const text = name ? `Drop to start ${name} on this task` : 'Drop the task on a figure to start that agent';
      if (hint.textContent !== text) hint.textContent = text;
      hint.dataset.target = name ? 'yes' : 'no';
      hint.hidden = false;
      const r = wrap.getBoundingClientRect();
      const x = Math.min(Math.max(8, clientX - r.left + 16), Math.max(8, r.width - hint.offsetWidth - 8));
      const y = Math.min(Math.max(8, clientY - r.top + 18), Math.max(8, r.height - hint.offsetHeight - 8));
      hint.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    },
    [runtime],
  );

  const onDragOver = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (!hasTask(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      runtime.lastInput = performance.now();
      const id = agentAt(runtime, e.clientX, e.clientY);
      runtime.dropTargetId = id;
      showHint(id, e.clientX, e.clientY);
    },
    [runtime, showHint],
  );

  const onDragLeave = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      const next = e.relatedTarget as Node | null;
      if (next && wrapRef.current?.contains(next)) return;
      clearDrop();
    },
    [clearDrop],
  );

  const onDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (!hasTask(e)) return;
      e.preventDefault();
      const taskId = e.dataTransfer.getData(TASK_TYPE).trim();
      const agentId = agentAt(runtime, e.clientX, e.clientY);
      clearDrop();
      if (taskId && agentId) callbacks.current.onDropTask(taskId, agentId);
    },
    [runtime, clearDrop],
  );

  // A drag cancelled with Escape, or dropped elsewhere, must not leave a highlight behind.
  useEffect(() => {
    window.addEventListener('dragend', clearDrop);
    window.addEventListener('drop', clearDrop);
    return () => {
      window.removeEventListener('dragend', clearDrop);
      window.removeEventListener('drop', clearDrop);
    };
  }, [clearDrop]);

  return (
    <div
      ref={wrapRef}
      className="floor"
      role="region"
      aria-label="Agent floor"
      aria-describedby={descId}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={releaseKeys}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onPointerDown={press}
      onPointerMove={touch}
      onWheel={touch}
    >
      <Canvas
        camera={CAMERA}
        dpr={dpr}
        gl={bloom ? GL_BLOOM : GL}
        // The loop is ours (FrameGovernor in Scene.tsx): every display tick while anything moves (up to
        // 125 Hz), about 30 fps when nothing moves, and not at all while hidden or scrolled away.
        frameloop="never"
        onCreated={onCreated}
        onPointerMissed={onMissed}
      >
        <Scene runtime={runtime} selectedId={selectedAgentId} bloom={bloom} active={active} />
      </Canvas>
      <FloorPills runtime={runtime} />
      <div ref={hintRef} className="floor__hint" role="status" hidden />
      <button type="button" className="floor__reset" onClick={resetView} title="Back to the whole office (R)">
        Reset view
      </button>
      <FloorSummary id={descId} active={active} />
    </div>
  );
}
