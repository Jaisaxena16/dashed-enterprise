// The assignment flight, Dashed's signature (
// Dealwren palette"). One small bright orange token leaves the work's token in the Chief of Staff's flow strip and travels to the assigned
// agent's status lamp on a clearly curved path. Behind it runs ONE thin continuous tapered wake (a filled outline that
// narrows and fades toward the tail, like the line a boat draws on still water), rebuilt every frame from points sampled
// on the curve itself, so it is smooth at any frame rate and never a row of separate dots. On landing the wake shortens
// into the lamp and fades, the token sinks in, and one small ring (at most 2.5 times the lamp) opens once; the card
// then traces its border in the accent and its step line types in (Wall.tsx). The trail runs from clear at the tail to
// the orange #FD6029 at the head; the token has a pale centre and a thin ink rim, so it stays crisp on any white card
// and on the off-white page.
// This wake is used here and nowhere else.
//
// Every flight is drawn on ONE fixed canvas over the page (never a DOM node per token), so nothing in the page is
// repainted for a moving element, and the loop runs only while something flies.
//
// Path: a cubic bezier whose two control points sit off the straight line on the same side, so the path bows sideways
// even when the target is straight below the source (never a straight vertical line). Launches in a burst stagger
// 120 ms apart and bow alternately left and right by different amounts, so several flights at once fan out and never
// pile into one blob; a second flight to the same card waits for the first to land.
// Cancel-safe: the target is measured every frame (the card may move, reflow or scroll); when it is gone or far off
// screen the token fades where it is and the landing still fires, so the card never misses its cue.

export interface Pt {
  x: number;
  y: number;
}

export interface FlightSpec {
  /** Viewport point the token leaves from. */
  from: Pt;
  /** The landing point now (the lamp's centre, and its radius when known), or undefined when the target is gone. */
  target: () => (Pt & { r?: number }) | undefined;
  /** A key for the target, so two flights to one card never overlap. */
  targetKey: string;
  /** Called once, on landing or on a cancel. */
  onLand: () => void;
}

/** The colours (theme.css --sl-accent): the token is the orange #FD6029 with a pale centre #FEEDE5 and a thin ink rim
 * (#0D0C0A) that keeps it crisp on white; the trail runs from clear to the orange; the landing ring is the orange.
 * The names are kept from the earlier look. */
const OCEAN = [253, 96, 41] as const;
const SEA_GLASS = [253, 96, 41] as const;
const FOAM = [254, 237, 229] as const;
const DEEP = [13, 12, 10] as const;

export const FLY_MS = 820;
const SETTLE_MS = 180;
const SHRINK_MS = 280;
const RIPPLE_MS = 560;
const FADE_MS = 220;
export const STAGGER_MS = 120;
/** How much of the path the stroke covers behind the token, in curve progress. */
const TAIL = 0.4;
const SAMPLES = 28;
const TOKEN_R = 4.75;

interface Live extends FlightSpec {
  start: number;
  side: 1 | -1;
  bowK: number;
  landedAt?: number;
  landAt?: Pt & { r?: number };
  cancelledAt?: number;
  /** The last head position drawn (for a cancel fade). */
  last?: Pt;
  fired: boolean;
  /** Control points at landing, frozen so the shrinking stroke stays where it was. */
  frozen?: { p0: Pt; c1: Pt; c2: Pt; p3: Pt };
}

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * Control points for a flight from p0 to p3: both sit off the straight line on one side, so the curve always bows
 * sideways (by at least 56 px and at most 220 px), whatever the direction. side picks left or right of travel.
 */
export function controls(p0: Pt, p3: Pt, side: 1 | -1, bowK = 1): { c1: Pt; c2: Pt } {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const bow = Math.min(220, Math.max(56, len * 0.3)) * bowK * side;
  return {
    c1: { x: p0.x + dx * 0.2 + nx * bow, y: p0.y + dy * 0.2 + ny * bow },
    c2: { x: p0.x + dx * 0.78 + nx * bow * 0.85, y: p0.y + dy * 0.78 + ny * bow * 0.85 },
  };
}

export function bez(p0: Pt, c1: Pt, c2: Pt, p3: Pt, t: number, out: Pt = { x: 0, y: 0 }): Pt {
  const u = 1 - t;
  out.x = u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x;
  out.y = u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y;
  return out;
}

const rgba = (c: readonly number[], a: number) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;

export interface FlightLayer {
  launch(spec: FlightSpec): void;
  /** How many flights are in the air or settling (for checks). */
  count(): number;
  /** How many flights this layer has launched in all (for checks). */
  total(): number;
  destroy(): void;
}

export function createFlightLayer(): FlightLayer {
  const canvas = document.createElement('canvas');
  canvas.className = 'mc-flight-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);
  const g = canvas.getContext('2d')!;
  let dpr = 1;
  const size = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
  };
  size();
  window.addEventListener('resize', size);

  const live: Live[] = [];
  let launched = 0;
  let lastStart = 0;
  let burst = 0;
  const busyUntil = new Map<string, number>();
  let raf = 0;
  // The area drawn last frame, cleared at the start of the next (a flight covers a small part of a large window).
  let dirty: { x0: number; y0: number; x1: number; y1: number } | undefined;
  let box: { x0: number; y0: number; x1: number; y1: number } | undefined;
  const grow = (x: number, y: number, r: number) => {
    if (!box) box = { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
    else {
      if (x - r < box.x0) box.x0 = x - r;
      if (y - r < box.y0) box.y0 = y - r;
      if (x + r > box.x1) box.x1 = x + r;
      if (y + r > box.y1) box.y1 = y + r;
    }
  };
  // Scratch arrays for the stroke outline, so a frame allocates almost nothing.
  const px = new Float32Array(SAMPLES + 1);
  const py = new Float32Array(SAMPLES + 1);
  const tmp: Pt = { x: 0, y: 0 };

  /** The tapered stroke from curve progress a (tail) to b (head), alpha k. */
  const stroke = (p0: Pt, c1: Pt, c2: Pt, p3: Pt, a: number, b: number, k: number) => {
    if (b - a < 0.004 || k <= 0.01) return;
    for (let i = 0; i <= SAMPLES; i++) {
      bez(p0, c1, c2, p3, a + ((b - a) * i) / SAMPLES, tmp);
      px[i] = tmp.x;
      py[i] = tmp.y;
      grow(tmp.x, tmp.y, 5);
    }
    // Outline: left edge from tail to head, then right edge back. Half width grows from 0.12 px at the tail to 1.8 px
    // just behind the light: a thin wake, not a comet.
    g.beginPath();
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 0; j <= SAMPLES; j++) {
        const i = pass === 0 ? j : SAMPLES - j;
        const i0 = Math.max(0, i - 1);
        const i1 = Math.min(SAMPLES, i + 1);
        let tx = px[i1] - px[i0];
        let ty = py[i1] - py[i0];
        const l = Math.hypot(tx, ty) || 1;
        tx /= l;
        ty /= l;
        const s = i / SAMPLES;
        const w = 0.12 + 1.7 * s ** 1.8;
        const side = pass === 0 ? 1 : -1;
        const x = px[i] - ty * w * side;
        const y = py[i] + tx * w * side;
        if (pass === 0 && j === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
    }
    g.closePath();
    const grad = g.createLinearGradient(px[0], py[0], px[SAMPLES], py[SAMPLES]);
    grad.addColorStop(0, rgba(SEA_GLASS, 0));
    grad.addColorStop(0.55, rgba(SEA_GLASS, 0.45 * k));
    grad.addColorStop(1, rgba(OCEAN, 0.9 * k));
    g.fillStyle = grad;
    g.fill();
  };

  const token = (x: number, y: number, r: number, k: number) => {
    if (r <= 0.3 || k <= 0.01) return;
    // A small halo of foam light (a radial gradient, not shadowBlur, which is costly and reads as glare), then the light
    // itself: a foam centre into sea glass, with a thin deep ocean rim so it stays crisp on the frost.
    const glow = g.createRadialGradient(x, y, 0, x, y, r * 2.6);
    glow.addColorStop(0, rgba(SEA_GLASS, 0.32 * k));
    glow.addColorStop(0.45, rgba(SEA_GLASS, 0.14 * k));
    glow.addColorStop(1, rgba(SEA_GLASS, 0));
    g.fillStyle = glow;
    g.beginPath();
    g.arc(x, y, r * 2.6, 0, Math.PI * 2);
    g.fill();
    const core = g.createRadialGradient(x - r * 0.3, y - r * 0.3, 0, x, y, r);
    core.addColorStop(0, rgba(FOAM, k));
    core.addColorStop(1, rgba(SEA_GLASS, k));
    g.fillStyle = core;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    g.lineWidth = 1;
    g.strokeStyle = rgba(DEEP, 0.75 * k);
    g.stroke();
    grow(x, y, r * 2.6 + 2);
  };

  const frame = (now: number) => {
    raf = 0;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (dirty) g.clearRect(Math.floor(dirty.x0 * dpr) - 2, Math.floor(dirty.y0 * dpr) - 2, Math.ceil((dirty.x1 - dirty.x0) * dpr) + 4, Math.ceil((dirty.y1 - dirty.y0) * dpr) + 4);
    box = undefined;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let i = live.length - 1; i >= 0; i--) {
      const f = live[i];
      if (now < f.start) continue;
      const t = Math.min(1, (now - f.start) / FLY_MS);
      if (f.cancelledAt === undefined && f.landedAt === undefined) {
        const to = f.target();
        const off = !to || to.y < -240 || to.y > innerHeight + 240 || to.x < -240 || to.x > innerWidth + 240;
        if (off) f.cancelledAt = now;
        else {
          const { c1, c2 } = controls(f.from, to, f.side, f.bowK);
          const e = easeInOut(t);
          stroke(f.from, c1, c2, to, Math.max(0, e - TAIL), e, Math.min(1, t / 0.12));
          const head = bez(f.from, c1, c2, to, e);
          f.last = head;
          token(head.x, head.y, TOKEN_R, Math.min(1, t / 0.06));
          if (t >= 1) {
            f.landedAt = now;
            f.landAt = to;
            f.frozen = { p0: f.from, c1, c2, p3: to };
            if (!f.fired) {
              f.fired = true;
              f.onLand();
            }
          }
        }
      }
      if (f.cancelledAt !== undefined) {
        const k = (now - f.cancelledAt) / FADE_MS;
        if (!f.fired) {
          f.fired = true;
          f.onLand();
        }
        if (k >= 1 || !f.last) {
          live.splice(i, 1);
          continue;
        }
        token(f.last.x, f.last.y, TOKEN_R, 1 - k);
      } else if (f.landedAt !== undefined) {
        const since = now - f.landedAt;
        const fz = f.frozen!;
        const to = f.landAt!;
        // The stroke shortens into the lamp and fades.
        const sk = Math.min(1, since / SHRINK_MS);
        stroke(fz.p0, fz.c1, fz.c2, fz.p3, 1 - TAIL * (1 - easeOut(sk)), 1, 1 - sk);
        // The token sinks into the lamp.
        const tk = Math.min(1, since / SETTLE_MS);
        token(to.x, to.y, TOKEN_R * (1 - easeOut(tk) * 0.7), 1 - tk);
        // One small ripple ring on the lamp, like a drop on water: from the lamp's edge to at most 2.5 times its size.
        const lampR = Math.min(6, Math.max(3, to.r ?? 4));
        const rk = since / RIPPLE_MS;
        if (rk < 1) {
          const rr = lampR + easeOut(rk) * lampR * 1.5;
          g.beginPath();
          g.arc(to.x, to.y, rr, 0, Math.PI * 2);
          g.lineWidth = 1.25;
          g.strokeStyle = rgba(OCEAN, 0.85 * (1 - rk));
          g.stroke();
          grow(to.x, to.y, rr + 2);
        } else if (sk >= 1 && tk >= 1) {
          live.splice(i, 1);
          continue;
        }
      }
    }
    dirty = box;
    if (live.length || dirty) raf = requestAnimationFrame(frame);
  };

  return {
    launch(spec) {
      launched++;
      const now = performance.now();
      // A new burst starts when the last launch is more than a beat old; inside one, flights alternate sides and bows.
      burst = lastStart + 600 < now ? 0 : burst + 1;
      const start = Math.max(now, lastStart + STAGGER_MS, busyUntil.get(spec.targetKey) ?? 0);
      lastStart = start;
      busyUntil.set(spec.targetKey, start + FLY_MS + SETTLE_MS);
      let side: 1 | -1 = burst % 2 === 0 ? 1 : -1;
      const bowK = 1 + 0.22 * Math.floor(burst / 2);
      // Bow toward the open screen: when this side would swing the path off the window, take the other side.
      const to = spec.target();
      if (to) {
        const { c1 } = controls(spec.from, to, side, bowK);
        if (c1.x < 8 || c1.x > innerWidth - 8 || c1.y < 8 || c1.y > innerHeight - 8) side = side === 1 ? -1 : 1;
      }
      live.push({ ...spec, start, side, bowK, fired: false });
      if (!raf) raf = requestAnimationFrame(frame);
    },
    count: () => live.length,
    total: () => launched,
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', size);
      for (const f of live) if (!f.fired) f.onLand();
      live.length = 0;
      canvas.remove();
    },
  };
}
