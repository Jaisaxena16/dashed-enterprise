// Shared motion tokens and bus hooks for components.
import { useEffect, useRef, useState } from 'react';
import { fx, type FxEnvelope, type FxEvent } from './bus.ts';

/** Press feedback, pills, badges, toggles (about 120 ms). */
export const SNAP = { type: 'spring', stiffness: 520, damping: 34 } as const;
/** Cards, rows, drawers, layout moves (about 240 ms). */
export const GLIDE = { type: 'spring', stiffness: 320, damping: 30 } as const;
/** Relay orbs, blooms, celebrations (slow, overshoot under 4 percent). */
export const FLOAT = { type: 'spring', stiffness: 140, damping: 18 } as const;

export const STAGGER_S = 0.04;
export const STAGGER_CAP_S = 0.32;
/** Stagger delay for item i, capped so a long list never waits more than 320 ms. */
export function staggerDelay(i: number): number {
  return Math.min(Math.max(0, i) * STAGGER_S, STAGGER_CAP_S);
}

/** "Knock": three small sideways taps when something needs the owner. Use with animate={{ x: KNOCK_X }}. */
export const KNOCK_X = [0, -5, 5, -4, 4, -2, 0];
export const KNOCK_T = { duration: 0.42, ease: 'easeOut' } as const;
/** One short shake for a failure. */
export const SHAKE_X = [0, -6, 6, -3, 0];
export const SHAKE_T = { duration: 0.32, ease: 'easeOut' } as const;

/** Materialise: how a new card or row arrives. */
export const MATERIALISE = {
  initial: { opacity: 0, scale: 0.94, y: 8 },
  animate: { opacity: 1, scale: 1, y: 0 },
} as const;

/** Drop: how a denied or dismissed row leaves. */
export const DROP_EXIT = { opacity: 0, y: 12, rotate: 2, transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } } as const;

/** Subscribe to the FX bus for the component's lifetime. The handler may change between renders. */
export function useFxEvent(handler: (env: FxEnvelope) => void): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => fx.on((env) => ref.current(env)), []);
}

/** A counter that rises each time an event matches. Use it as a React key to replay an animation. */
export function useFxPulse(match: (e: FxEvent, env: FxEnvelope) => boolean): number {
  const [n, setN] = useState(0);
  const m = useRef(match);
  useEffect(() => {
    m.current = match;
  });
  useEffect(
    () =>
      fx.on((env) => {
        if (m.current(env.event, env)) setN((v) => v + 1);
      }),
    [],
  );
  return n;
}
