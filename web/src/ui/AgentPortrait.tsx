// An agent's portrait: its own worker figure from the floor, head and shoulders, drawn by the shared portrait
// studio (web/src/portraits/studio.ts, loaded on demand so three.js never weighs on the first paint). It fills its
// parent (the tile or avatar sets the size, the calm tint, the hairline and the radius). Until the studio draws,
// a saved still from the last visit shows; without WebGL that saved still stays, or the agent's initial.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FigureState } from '../../../shared/figure.ts';
import { stillPoseFor } from '../portraits/pose.ts';
import { readStill } from '../portraits/stillStore.ts';
import type { PortraitHandle, PortraitSpec } from '../portraits/studio.ts';

let studioModule: Promise<typeof import('../portraits/studio.ts')> | null = null;
/** Loads the studio once (a separate chunk that shares three.js with the floor). */
export function loadPortraitStudio(): Promise<typeof import('../portraits/studio.ts')> {
  if (!studioModule) studioModule = import('../portraits/studio.ts');
  return studioModule;
}

function devicePx(css: number): number {
  const dpr = typeof window === 'undefined' ? 1 : Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  return Math.max(8, Math.round(css * dpr));
}

export interface AgentPortraitProps {
  /** The agent's colour, already mapped to its Studio twin (studioColor). */
  color: string;
  name?: string;
  /** Stable per agent (its id, else its name), so each figure moves on its own phase. */
  seedKey?: string;
  state?: FigureState;
  /** CSS pixels when known; otherwise the portrait measures its parent. */
  size?: number;
  /** Animate (idle, hover greeting, state motion); otherwise a still. */
  live?: boolean;
  hot?: boolean;
}

export function AgentPortrait({ color, name, seedKey, state = 'idle', size, live = false, hot = false }: AgentPortraitProps) {
  const wrap = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<PortraitHandle | null>(null);
  const seen = useRef(true);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [px, setPx] = useState(() => devicePx(size ?? 64));
  const spec: PortraitSpec = { color, state, px, live, hot, seedKey: seedKey ?? name ?? color };
  const specRef = useRef(spec);
  specRef.current = spec;

  // Size: the given CSS size, or the parent's measured width.
  useLayoutEffect(() => {
    if (size) {
      setPx(devicePx(size));
      return undefined;
    }
    const el = wrap.current;
    if (!el) return undefined;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setPx(devicePx(w));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [size]);

  // Attach to the studio once; detach on unmount.
  useEffect(() => {
    let dead = false;
    let h: PortraitHandle | null = null;
    loadPortraitStudio()
      .then((m) => {
        if (dead || !canvas.current) return;
        h = m.attachPortrait(canvas.current, specRef.current, (s) => {
          if (!dead) setStatus(s);
        });
        handle.current = h;
        if (!seen.current) h.setVisible(false);
      })
      .catch(() => {
        if (!dead) setStatus('failed');
      });
    return () => {
      dead = true;
      h?.dispose();
      handle.current = null;
    };
  }, []);

  useEffect(() => {
    handle.current?.update({ color, state, px, live, hot });
  }, [color, state, px, live, hot]);

  // Off screen (a scrolled list, a collapsed panel), the studio skips it.
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((list) => {
      seen.current = list[list.length - 1]?.isIntersecting ?? true;
      handle.current?.setVisible(seen.current);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const saved = status === 'ready' ? undefined : (readStill(color, stillPoseFor(state)) ?? readStill(color, 'rest'));
  return (
    <span ref={wrap} className={`portrait is-${status}`} style={{ ['--pc' as string]: color }} aria-hidden>
      {saved ? <img className="portrait__still" src={saved} alt="" draggable={false} /> : null}
      {status === 'failed' && !saved ? <span className="portrait__initial">{(name ?? '').trim().charAt(0).toUpperCase()}</span> : null}
      <canvas ref={canvas} className="portrait__canvas" />
    </span>
  );
}
