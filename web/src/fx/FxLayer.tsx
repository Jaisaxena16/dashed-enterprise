// The 2D effect layer: relay orbs, blooms, spark lines, ticks and a polite live region, drawn above
// the whole app with pointer-events: none. One canvas, one animation loop that only
// runs while something is alive, fixed pools (6 orbs, 8 blooms) so the loop never allocates, and an
// error boundary so an effect can never break the app. The canvas backing store exists only while an
// effect is alive (capped in size), and the live region is one small bounded queue.
import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import './fx.css';
import { fx, type FxEnvelope, type FxEvent, type FxTone, type RectLike } from './bus.ts';
import { agentTarget, anchorCenter, anchorEl, anchorRect, flightClaimed, flyOnWall, rectCenter, type AgentTargetKind, type Pt } from './anchors.ts';
import { motionReduced } from './prefs.ts';
import { useDashed } from '../store.ts';
import {
  BLOOM_MS,
  MAX_BLOOMS,
  MAX_ORBS,
  MIN_FLIGHT_PX,
  SPARK_COUNT,
  TRAIL_DOTS,
  announcement,
  bloomPoint,
  bloomRadius,
  clamp01,
  controlPoint,
  curvePoint,
  distance,
  easeInOut,
  easeOut,
  firstFree,
  flightDuration,
  flushAnnouncements,
  fxBackingSize,
  hexToRgb,
  liveDelay,
  pickSource,
  queueAnnouncement,
  safeColor,
  sparkAngle,
  trailLag,
  type Announce,
  type AnnounceKind,
} from './flight.ts';

/** The Chief of Staff's agent id (the server constant CHIEF_ID; the web bundle cannot import server code). */
const CHIEF_ID = 'chief-of-staff';
/** Neutral slate for a run the owner stopped (the idle lamp, theme.css --lamp-idle). */
const NEUTRAL = '#6b6964';
/**
 * Status colours for the 2D layer: the graphic shades from theme.css, each 3:1 or more on
 * the frosted glass. Ocean for a start, amber for needs you, sea green for done or allowed, reef red for failed or
 * denied. bus.ts TONE_HEX keeps the older values for the 3D floor.
 */
// Card colour mix: only the orange, the near-black and greys. Live, start and needs you are the orange,
// done the near-black, failed the deep orange, the rest a warm grey.
const TONE_HEX: Record<FxTone, string> = { accent: '#FD6029', mint: '#1D1D1F', amber: '#FD6029', coral: '#C33402', iris: '#6B6964' };
const TAU = Math.PI * 2;
/** Points sampled along the curve for the tapered trail stroke. */
const TAIL_SAMPLES = 24;
const tx = new Float32Array(TAIL_SAMPLES + 1);
const ty = new Float32Array(TAIL_SAMPLES + 1);
function hexA(hex: string, a: number): string {
  const rgb = hexToRgb(hex) ?? [14, 111, 145];
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
}
const NO_DASH: number[] = [];

// ------------------------------------------------------------------ pooled effect records

type OrbKind = 'relay' | 'need' | 'result';

interface Orb {
  active: boolean;
  kind: OrbKind;
  color: string;
  tone: FxTone;
  /** Core diameter in CSS pixels (8 to 12 for relay orbs). */
  core: number;
  sx: number;
  sy: number;
  /** Last known target; re-polled every frame while flying. */
  tx: number;
  ty: number;
  tkind: AgentTargetKind | 'anchor';
  agentId: string;
  anchorKey: string;
  startAt: number;
  dur: number;
  side: 1 | -1;
  preview: boolean;
}

interface Bloom {
  active: boolean;
  x: number;
  y: number;
  color: string;
  radius: number;
  startAt: number;
  dur: number;
  sparks: boolean;
  tick: boolean;
  /** Reduced motion: a still ring that only cross-fades. */
  soft: boolean;
}

function makeOrb(): Orb {
  return {
    active: false,
    kind: 'relay',
    color: TONE_HEX.accent,
    tone: 'accent',
    core: 16,
    sx: 0,
    sy: 0,
    tx: 0,
    ty: 0,
    tkind: 'floor',
    agentId: '',
    anchorKey: '',
    startAt: 0,
    dur: 700,
    side: 1,
    preview: false,
  };
}

function makeBloom(): Bloom {
  return { active: false, x: 0, y: 0, color: TONE_HEX.mint, radius: 40, startAt: 0, dur: BLOOM_MS, sparks: false, tick: false, soft: false };
}

// ------------------------------------------------------------------ glow sprites (one per colour)

const SPRITE_PX = 128;
/** The sprite's core is 24 px across inside a 128 px square (the rest is the soft halo). */
const SPRITE_CORE_PX = 24;
const sprites = new Map<string, HTMLCanvasElement>();

function spriteFor(color: string): HTMLCanvasElement | null {
  const hit = sprites.get(color);
  if (hit) return hit;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = SPRITE_PX;
  c.height = SPRITE_PX;
  const g = c.getContext('2d');
  if (!g) return null;
  const rgb = hexToRgb(color) ?? hexToRgb(TONE_HEX.accent)!;
  const rgba = (a: number) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
  const mid = SPRITE_PX / 2;
  // A flat orb: a soft slate shadow under it for weight and a faint ring of its own colour. No white highlight: the
  // owner rejected glossy shine.
  const shadow = g.createRadialGradient(mid, mid + 7, 0, mid, mid + 7, mid * 0.55);
  shadow.addColorStop(0, 'rgba(13,12,10,0.18)');
  shadow.addColorStop(0.5, 'rgba(13,12,10,0.06)');
  shadow.addColorStop(1, 'rgba(13,12,10,0)');
  g.fillStyle = shadow;
  g.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
  const halo = g.createRadialGradient(mid, mid, 0, mid, mid, mid * 0.5);
  halo.addColorStop(0, rgba(0.18));
  halo.addColorStop(0.6, rgba(0.06));
  halo.addColorStop(1, rgba(0));
  g.fillStyle = halo;
  g.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
  const coreR = SPRITE_CORE_PX / 2;
  g.fillStyle = rgba(1);
  g.beginPath();
  g.arc(mid, mid, coreR, 0, TAU);
  g.fill();
  if (sprites.size >= 32) sprites.clear();
  sprites.set(color, c);
  return c;
}

// ------------------------------------------------------------------ the engine

interface Engine {
  dispose(): void;
}

function createEngine(canvas: HTMLCanvasElement, say: (text: string) => void): Engine {
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dispose() {} };

  const orbs: Orb[] = Array.from({ length: MAX_ORBS }, makeOrb);
  const blooms: Bloom[] = Array.from({ length: MAX_BLOOMS }, makeBloom);
  // scratch points for the per-frame maths, so the loop allocates nothing
  const pA: Pt = { x: 0, y: 0 };
  const pC: Pt = { x: 0, y: 0 };
  const pG: Pt = { x: 0, y: 0 };
  const dash: number[] = [0, 0];
  const timers = new Set<ReturnType<typeof setTimeout>>();

  let raf = 0;
  let resizeRaf = 0;
  let cssW = 0;
  let cssH = 0;
  // Backing pixels per css pixel, per axis (set with the backing store)
  let scaleX = 1;
  let scaleY = 1;
  /** True while the canvas holds a backing store (an effect is alive); it is released when the last one ends. */
  let allocated = false;
  let disposed = false;
  let warned = false;

  function warnOnce(err: unknown): void {
    if (warned) return;
    warned = true;
    console.warn('Dashed: the effect layer hit an error and cleared its effects.', err);
  }

  /** Size the backing store to the window (capped by DPR and a pixel budget). Only touches the canvas when it changed. */
  function allocate(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const { pw, ph } = fxBackingSize(w, h, window.devicePixelRatio || 1);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    cssW = w;
    cssH = h;
    scaleX = pw / w;
    scaleY = ph / h;
    allocated = true;
  }

  /** Free the backing store: an empty full-screen canvas costs memory and compositing for nothing. */
  function release(): void {
    if (!allocated) return;
    allocated = false;
    canvas.width = 0;
    canvas.height = 0;
  }

  /** Window resizes are coalesced into one frame, and ignored while nothing is on the canvas. */
  function onResize(): void {
    if (!allocated || resizeRaf || disposed) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      if (disposed || !allocated) return;
      try {
        allocate();
      } catch (err) {
        warnOnce(err);
      }
    });
  }

  function anyActive(): boolean {
    for (let i = 0; i < orbs.length; i++) if (orbs[i].active) return true;
    for (let i = 0; i < blooms.length; i++) if (blooms[i].active) return true;
    return false;
  }

  function clearAll(): void {
    for (let i = 0; i < orbs.length; i++) orbs[i].active = false;
    for (let i = 0; i < blooms.length; i++) blooms[i].active = false;
    ctx!.setTransform(1, 0, 0, 1, 0, 0);
    ctx!.clearRect(0, 0, canvas.width, canvas.height);
    release();
  }

  // ---------------------------------------------------------------- spawning

  function spawnBloom(x: number, y: number, color: string, radius: number, opts: { sparks?: boolean; tick?: boolean; soft?: boolean; dur?: number } = {}): void {
    const i = firstFree(blooms);
    if (i < 0) return; // full: drop, never queue
    const b = blooms[i];
    b.active = true;
    b.x = x;
    b.y = y;
    b.color = color;
    b.radius = radius;
    b.startAt = performance.now();
    b.dur = opts.soft ? 380 : (opts.dur ?? BLOOM_MS);
    b.sparks = Boolean(opts.sparks) && !opts.soft;
    b.tick = Boolean(opts.tick) && !opts.soft;
    b.soft = Boolean(opts.soft);
    ensureLoop();
  }

  function spawnOrb(o: {
    kind: OrbKind;
    color: string;
    tone: FxTone;
    core: number;
    from: Pt;
    to: Pt;
    toKind: AgentTargetKind | 'anchor';
    agentId?: string;
    anchorKey?: string;
    preview: boolean;
  }): void {
    const i = firstFree(orbs);
    if (i < 0) return;
    const orb = orbs[i];
    orb.active = true;
    orb.kind = o.kind;
    orb.color = o.color;
    orb.tone = o.tone;
    orb.core = o.core;
    orb.sx = o.from.x;
    orb.sy = o.from.y;
    orb.tx = o.to.x;
    orb.ty = o.to.y;
    orb.tkind = o.toKind;
    orb.agentId = o.agentId ?? '';
    orb.anchorKey = o.anchorKey ?? '';
    orb.startAt = performance.now();
    orb.dur = flightDuration(distance(o.from.x, o.from.y, o.to.x, o.to.y));
    orb.side = Math.random() < 0.82 ? 1 : -1;
    orb.preview = o.preview;
    // A small launch ring where the hand-off leaves (the card, row or button the owner used).
    if (o.kind !== 'result') spawnBloom(o.from.x, o.from.y, o.color, 18, { dur: 420 });
    ensureLoop();
  }

  // ---------------------------------------------------------------- landing

  function landed(orb: Orb): void {
    if (orb.kind === 'result') {
      spawnBloom(orb.tx, orb.ty, orb.color, 20, { dur: 480 });
      return;
    }
    if (orb.tkind === 'floor') {
      // The floor draws the ripple itself.
      fx.emit({ type: 'relay.landed', agentId: orb.agentId, tone: orb.tone, color: orb.color }, { preview: orb.preview });
      return;
    }
    spawnBloom(orb.tx, orb.ty, orb.color, 22);
  }

  // ---------------------------------------------------------------- the loop

  function ensureLoop(): void {
    if (raf || disposed) return;
    if (typeof document !== 'undefined' && document.hidden) {
      clearAll();
      return;
    }
    if (!allocated) allocate();
    raf = requestAnimationFrame(frame);
  }

  function pollTarget(o: Orb): void {
    if (o.kind === 'result') {
      const p = anchorCenter(o.anchorKey);
      if (p) {
        o.tx = p.x;
        o.ty = p.y;
      }
      return;
    }
    const t = agentTarget(o.agentId);
    if (t) {
      o.tx = t.pt.x;
      o.ty = t.pt.y;
      o.tkind = t.kind;
    }
  }

  function drawSprite(sprite: HTMLCanvasElement, x: number, y: number, size: number, alpha: number): void {
    if (alpha <= 0.01) return;
    ctx!.globalAlpha = alpha;
    ctx!.drawImage(sprite, x - size / 2, y - size / 2, size, size);
  }

  function drawOrb(o: Orb, ts: number): void {
    const t = clamp01((ts - o.startAt) / o.dur);
    pollTarget(o);
    if (t >= 1) {
      o.active = false;
      landed(o);
      return;
    }
    const sprite = spriteFor(o.color);
    if (!sprite) return;
    controlPoint(o.sx, o.sy, o.tx, o.ty, o.side, pC);
    const e = easeInOut(t);
    const fade = Math.min(1, t / 0.08) * (t > 0.94 ? 0.35 + 0.65 * ((1 - t) / 0.06) : 1);
    const scale = SPRITE_PX / SPRITE_CORE_PX;
    const size = o.core * scale;
    // ONE continuous tapered stroke behind the orb (a filled outline sampled on the curve, narrowing and fading to the
    // tail), never a row of separate dots, so the hand-off reads as a single smooth motion on any background.
    const g = ctx!;
    const tail = Math.max(0, e - TRAIL_DOTS * trailLag(1));
    const n = TAIL_SAMPLES;
    for (let i = 0; i <= n; i++) {
      curvePoint(o.sx, o.sy, pC.x, pC.y, o.tx, o.ty, tail + ((e - tail) * i) / n, pG);
      tx[i] = pG.x;
      ty[i] = pG.y;
    }
    if (e - tail > 0.004) {
      const wMax = Math.max(1.6, o.core * 0.2);
      g.globalAlpha = fade;
      g.beginPath();
      for (let pass = 0; pass < 2; pass++) {
        for (let j = 0; j <= n; j++) {
          const i = pass === 0 ? j : n - j;
          const i0 = i > 0 ? i - 1 : 0;
          const i1 = i < n ? i + 1 : n;
          let dx = tx[i1] - tx[i0];
          let dy = ty[i1] - ty[i0];
          const l = Math.hypot(dx, dy) || 1;
          dx /= l;
          dy /= l;
          const w = (0.15 + (wMax - 0.15) * Math.pow(i / n, 1.4)) * (pass === 0 ? 1 : -1);
          if (pass === 0 && j === 0) g.moveTo(tx[i] - dy * w, ty[i] + dx * w);
          else g.lineTo(tx[i] - dy * w, ty[i] + dx * w);
        }
      }
      g.closePath();
      const grad = g.createLinearGradient(tx[0], ty[0], tx[n], ty[n]);
      grad.addColorStop(0, hexA(o.color, 0));
      grad.addColorStop(0.55, hexA(o.color, 0.26));
      grad.addColorStop(1, hexA(o.color, 0.75));
      g.fillStyle = grad;
      g.fill();
    }
    curvePoint(o.sx, o.sy, pC.x, pC.y, o.tx, o.ty, e, pA);
    drawSprite(sprite, pA.x, pA.y, size, clamp01(fade));
  }

  function drawBloom(b: Bloom, ts: number): void {
    const p = clamp01((ts - b.startAt) / b.dur);
    if (p >= 1) {
      b.active = false;
      return;
    }
    const g = ctx!;
    g.strokeStyle = b.color;
    g.fillStyle = b.color;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (b.soft) {
      const a = Math.sin(p * Math.PI);
      g.globalAlpha = a * 0.16;
      g.beginPath();
      g.arc(b.x, b.y, b.radius * 0.7, 0, TAU);
      g.fill();
      g.globalAlpha = a * 0.85;
      g.lineWidth = 3;
      g.beginPath();
      g.arc(b.x, b.y, b.radius * 0.7, 0, TAU);
      g.stroke();
      return;
    }
    const e = easeOut(p);
    const keep = 1 - p;
    g.globalAlpha = 0.16 * (1 - e);
    g.beginPath();
    g.arc(b.x, b.y, b.radius * (0.2 + 0.8 * e), 0, TAU);
    g.fill();
    g.globalAlpha = keep * (1 - p * 0.3);
    g.lineWidth = 1.5 + 3 * keep;
    g.beginPath();
    g.arc(b.x, b.y, b.radius * (0.25 + 0.75 * e), 0, TAU);
    g.stroke();
    if (b.sparks) {
      g.globalAlpha = keep;
      g.lineWidth = 0.6 + 2.2 * keep;
      g.beginPath();
      const r1 = b.radius * (0.4 + 0.6 * e);
      const r2 = r1 + b.radius * 0.3 * keep;
      for (let i = 0; i < SPARK_COUNT; i++) {
        const a = sparkAngle(i);
        const cx = Math.cos(a);
        const cy = Math.sin(a);
        g.moveTo(b.x + cx * r1, b.y + cy * r1);
        g.lineTo(b.x + cx * r2, b.y + cy * r2);
      }
      g.stroke();
    }
    if (b.tick) {
      const s = b.radius * 0.5;
      const total = 1.142 * s;
      const q = clamp01((p - 0.06) / 0.4);
      if (q > 0) {
        dash[0] = q * total;
        dash[1] = total + 2;
        g.setLineDash(dash);
        g.globalAlpha = p < 0.7 ? 1 : (1 - p) / 0.3;
        g.lineWidth = 3.5;
        g.beginPath();
        g.moveTo(b.x - 0.35 * s, b.y + 0.02 * s);
        g.lineTo(b.x - 0.08 * s, b.y + 0.3 * s);
        g.lineTo(b.x + 0.4 * s, b.y - 0.28 * s);
        g.stroke();
        g.setLineDash(NO_DASH);
      }
    }
  }

  function frame(ts: number): void {
    raf = 0;
    if (disposed) return;
    try {
      if (document.hidden) {
        clearAll();
        return;
      }
      if (!allocated) allocate();
      ctx!.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      ctx!.clearRect(0, 0, cssW, cssH);
      for (let i = 0; i < blooms.length; i++) if (blooms[i].active) drawBloom(blooms[i], ts);
      for (let i = 0; i < orbs.length; i++) if (orbs[i].active) drawOrb(orbs[i], ts);
      ctx!.globalAlpha = 1;
      if (anyActive()) {
        if (!raf) raf = requestAnimationFrame(frame);
      } else {
        ctx!.clearRect(0, 0, cssW, cssH); // idle: nothing left on the canvas, no more frames
        release();
      }
    } catch (err) {
      warnOnce(err);
      clearAll();
    }
  }

  // ---------------------------------------------------------------- the live region

  let lastSaid = Number.NEGATIVE_INFINITY;
  let waiting: Announce[] = [];
  let sayTimer: ReturnType<typeof setTimeout> | null = null;

  function flushSay(): void {
    sayTimer = null;
    if (waiting.length === 0) return;
    const text = flushAnnouncements(waiting);
    waiting = [];
    lastSaid = performance.now();
    say(text);
  }

  /**
   * At most one utterance per 1.5 s. While waiting, messages go into a small bounded queue (duplicates dropped,
   * the latest "started" or "finished" wins, and "needs you", "failed" and decisions are never overwritten by those);
   * what is waiting is then spoken together as one sentence.
   */
  function announce(kind: AnnounceKind, agentId: string | undefined, preview: boolean): void {
    const name = agentId ? useDashed.getState().agents.find((a) => a.id === agentId)?.name : undefined;
    waiting = queueAnnouncement(waiting, { kind, text: announcement(kind, name, preview) });
    if (sayTimer !== null) return;
    const wait = liveDelay(lastSaid, performance.now());
    if (wait <= 0) flushSay();
    else sayTimer = setTimeout(flushSay, wait);
  }

  // ---------------------------------------------------------------- reading the bus

  function agentColor(agentId?: string): string {
    // Every flight is the live orange: agents no longer paint their own hue.
    void agentId;
    return TONE_HEX.accent;
  }

  /** Where the relay for a started run begins, in the order the owner's brief gives. */
  function startSource(ev: Extract<FxEvent, { type: 'run.started' }>, preview: boolean): RectLike | null {
    // Marks first (run, agent, task, preview card, command bar for command and chain runs). Every key of this
    // request is taken together, so an unused sibling mark can never fly a later run from a stale spot.
    let r = pickSource(ev, preview, (k) => fx.takeSource(k), (k) => fx.clearSource(k));
    if (!r && ev.taskId) r = anchorRect('today:' + ev.taskId) ?? anchorRect('task:' + ev.taskId);
    if (!r && (ev.origin === 'chief' || ev.origin === 'autopilot')) {
      const t = agentTarget(CHIEF_ID);
      if (t) r = { left: t.pt.x - 1, top: t.pt.y - 1, width: 2, height: 2 };
    }
    return r;
  }

  /** Bloom spot for a finished run: its At work row, its Runs row, else the agent's target. */
  function runSpot(runId: string, agentId: string): { pt: Pt; radius: number } | null {
    const r = anchorRect('work:' + runId) ?? anchorRect('run:' + runId);
    if (r) return { pt: bloomPoint(r, { x: 0, y: 0 }), radius: bloomRadius(r) };
    const t = agentTarget(agentId);
    return t ? { pt: t.pt, radius: 46 } : null;
  }

  function flyOrBloom(opts: {
    kind: 'relay' | 'need';
    agentId: string;
    from: RectLike | null;
    color: string;
    tone: FxTone;
    core: number;
    preview: boolean;
    deferred?: boolean;
  }): void {
    const target = agentTarget(opts.agentId);
    if (!target) return;
    // On Home the wall flies its own assignment dot from the flow strip to the card's lamp. A run that starts on a card
    // the wall just flew to gets no second dot; the check waits a beat because the two can arrive in either order.
    if (opts.kind === 'relay' && !opts.preview && anchorEl('agent:' + opts.agentId)) {
      if (flightClaimed(opts.agentId)) return;
      if (!opts.deferred) {
        setTimeout(() => flyOrBloom({ ...opts, deferred: true }), 90);
        return;
      }
      // The wall flies its own coral token from the Chief's flow strip to the card's lamp, so Home shows one flight
      // style. It only declines when it has no card or no visible source; then this layer flies its own.
      if (flyOnWall(opts.agentId)) return;
    }
    if (motionReduced()) {
      spawnBloom(target.pt.x, target.pt.y, opts.color, 22, { soft: true });
      return;
    }
    const from = opts.from ? rectCenter(opts.from) : null;
    if (!from || distance(from.x, from.y, target.pt.x, target.pt.y) < MIN_FLIGHT_PX) {
      // no source (or already there): no flight, bloom at the target
      if (target.kind === 'floor') {
        fx.emit({ type: 'relay.landed', agentId: opts.agentId, tone: opts.tone, color: opts.color }, { preview: opts.preview });
      }
      spawnBloom(target.pt.x, target.pt.y, opts.color, 24);
      return;
    }
    spawnOrb({
      kind: opts.kind,
      color: opts.color,
      tone: opts.tone,
      core: opts.core,
      from,
      to: target.pt,
      toKind: target.kind,
      agentId: opts.agentId,
      preview: opts.preview,
    });
  }

  function ringAt(key: string, color: string, o: { maxRadius?: number; sparks?: boolean; keys?: string[] } = {}): void {
    const keys = o.keys ?? [key];
    let r: RectLike | null = null;
    for (const k of keys) {
      r = anchorRect(k);
      if (r) break;
    }
    if (!r) return;
    const pt = bloomPoint(r, { x: 0, y: 0 });
    const radius = Math.min(bloomRadius(r), o.maxRadius ?? 72);
    if (motionReduced()) spawnBloom(pt.x, pt.y, color, radius, { soft: true });
    else spawnBloom(pt.x, pt.y, color, radius, { sparks: o.sparks });
  }

  function route(env: FxEnvelope): void {
    const ev = env.event;
    switch (ev.type) {
      case 'run.started': {
        announce('started', ev.agentId, env.preview);
        flyOrBloom({
          kind: 'relay',
          agentId: ev.agentId,
          from: motionReduced() ? null : startSource(ev, env.preview),
          color: agentColor(ev.agentId),
          tone: 'accent',
          core: 10,
          preview: env.preview,
        });
        return;
      }
      case 'need.decided': {
        // The row is removed with no toast, so say what happened (the page only shows it).
        if (ev.outcome === 'allowed' || ev.outcome === 'denied') announce(ev.outcome, ev.agentId, env.preview);
        if (ev.outcome !== 'allowed' || !ev.agentId) return; // denied: the row animates itself
        flyOrBloom({
          kind: 'need',
          agentId: ev.agentId,
          from: motionReduced() ? null : fx.takeSource('need:' + ev.needId),
          color: TONE_HEX.mint,
          tone: 'mint',
          core: 14,
          preview: env.preview,
        });
        return;
      }
      case 'run.done': {
        // A live run ending also raises a toast, and the toast region speaks it. Only the Preview has no toast.
        if (env.preview) announce('finished', ev.agentId, env.preview);
        const spot = runSpot(ev.runId, ev.agentId);
        const reduced = motionReduced();
        if (spot) {
          if (reduced) spawnBloom(spot.pt.x, spot.pt.y, TONE_HEX.mint, spot.radius, { soft: true });
          else spawnBloom(spot.pt.x, spot.pt.y, TONE_HEX.mint, spot.radius, { sparks: true, tick: true });
        }
        if (reduced) return;
        const from = agentTarget(ev.agentId);
        const to = anchorCenter('stat:runs');
        if (from && to && distance(from.pt.x, from.pt.y, to.x, to.y) >= MIN_FLIGHT_PX) {
          spawnOrb({ kind: 'result', color: TONE_HEX.mint, tone: 'mint', core: 11, from: from.pt, to, toKind: 'anchor', agentId: ev.agentId, anchorKey: 'stat:runs', preview: env.preview });
        }
        return;
      }
      case 'run.failed': {
        // Stopped by the owner: no toast, so announce it. An error: the toast speaks it (the Preview has no toast).
        if (ev.stopped || env.preview) announce(ev.stopped ? 'stopped' : 'failed', ev.agentId, env.preview);
        const spot = runSpot(ev.runId, ev.agentId);
        if (!spot) return;
        const color = ev.stopped ? NEUTRAL : TONE_HEX.coral;
        const radius = ev.stopped ? spot.radius * 0.7 : spot.radius;
        if (motionReduced()) spawnBloom(spot.pt.x, spot.pt.y, color, radius, { soft: true });
        else spawnBloom(spot.pt.x, spot.pt.y, color, radius, { dur: 450 });
        return;
      }
      case 'need.raised': {
        announce('needs', ev.agentId, env.preview);
        ringAt('stat:needs', TONE_HEX.amber, { keys: ['stat:needs', 'rail:home'], maxRadius: 34 });
        return;
      }
      case 'needs.cleared': {
        announce('cleared', undefined, env.preview);
        ringAt('needs:panel', TONE_HEX.mint, { keys: ['needs:panel', 'stat:needs'], sparks: true });
        return;
      }
      case 'task.assigned': {
        ringAt('task:' + ev.taskId, agentColor(ev.agentId), { keys: ['task:' + ev.taskId, 'today:' + ev.taskId] });
        return;
      }
      case 'request.arrived': {
        // A packet enters from the right edge of the floor stage and lands on the Service Desk figure. Off Home there is
        // no floor to fly across, so the Requests button in the rail takes a ring instead. The toast is raised by the driver.
        const color = agentColor(ev.agentId);
        const target = agentTarget(ev.agentId);
        if (!target || target.kind === 'rail') {
          ringAt('rail:requests', color, { keys: ['rail:requests', 'rail:home'], maxRadius: 30, sparks: true });
          return;
        }
        const stage = anchorRect('floor:stage');
        const edge: RectLike | null = stage ? { left: stage.left + stage.width - 2, top: stage.top + stage.height * 0.42, width: 2, height: 2 } : null;
        flyOrBloom({ kind: 'relay', agentId: ev.agentId, from: motionReduced() ? null : edge, color, tone: 'accent', core: 14, preview: env.preview });
        return;
      }
      case 'agent.added': {
        const color = agentColor(ev.agentId);
        const key = 'agent:' + ev.agentId;
        if (anchorRect(key)) {
          ringAt(key, color, { sparks: true, maxRadius: 48 });
          return;
        }
        // The chip mounts after the store update that raised this event: look once more shortly after.
        const t = setTimeout(() => {
          timers.delete(t);
          if (disposed || document.hidden) return;
          try {
            if (anchorRect(key)) {
              ringAt(key, color, { sparks: true, maxRadius: 48 });
              return;
            }
            const target = agentTarget(ev.agentId);
            if (!target) return;
            if (motionReduced()) spawnBloom(target.pt.x, target.pt.y, color, 44, { soft: true });
            else spawnBloom(target.pt.x, target.pt.y, color, 44, { sparks: true });
          } catch (err) {
            warnOnce(err);
          }
        }, 140);
        timers.add(t);
        return;
      }
      default:
        return; // task.created, task.moved, run.step, triage.*, relay.landed belong to other layers
    }
  }

  // ---------------------------------------------------------------- wiring

  const off = fx.on((env) => {
    if (disposed) return;
    try {
      route(env);
    } catch (err) {
      warnOnce(err);
    }
  });
  const onHidden = () => {
    if (document.hidden) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      clearAll();
    }
  };
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onHidden);

  return {
    dispose() {
      disposed = true;
      off();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onHidden);
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
      if (sayTimer !== null) clearTimeout(sayTimer);
      sayTimer = null;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      clearAll();
    },
  };
}

// ------------------------------------------------------------------ React

function FxStage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState<{ n: number; text: string }>({ n: 0, text: '' });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const engine = createEngine(canvas, (text) => setLive((s) => ({ n: s.n + 1, text })));
    return () => engine.dispose();
  }, []);

  return (
    <>
      <canvas ref={canvasRef} className="fx-canvas" aria-hidden="true" />
      <div className="fx-live" role="status" aria-live="polite" aria-atomic="true">
        {/* a new key per message so a repeated sentence is announced again */}
        <span key={live.n}>{live.text}</span>
      </div>
    </>
  );
}

/** Renders nothing if anything inside throws: an effect must never break the app. */
/**
 * Switches the effect layer off after an error, and back on at the next snapshot (load or reconnect),
 * so one bad effect never stays broken for the rest of the session.
 */
class FxBoundary extends Component<{ children: ReactNode; resetKey: number }, { failed: boolean; key: number }> {
  state = { failed: false, key: this.props.resetKey };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { resetKey: number }, state: { failed: boolean; key: number }) {
    return props.resetKey !== state.key ? { failed: false, key: props.resetKey } : null;
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.warn('Dashed: the effect layer failed and was switched off until the next refresh of data.', error, info.componentStack);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function FxLayer() {
  const snapshotSeq = useDashed((s) => s.snapshotSeq);
  return (
    <FxBoundary resetKey={snapshotSeq}>
      <div className="fx-layer">
        <FxStage />
      </div>
    </FxBoundary>
  );
}

