// Motion preference: the operating system's "reduce motion" setting, plus Dashed's own switch
// (Settings > Motion). Either one turns flights, celebrations and camera moves into short
// cross-fades. The Dashed choice is a per-browser convenience, so it lives in localStorage.
import { useSyncExternalStore } from 'react';

export type MotionMode = 'full' | 'reduced';

const KEY = 'dashed.motion';
const listeners = new Set<() => void>();
let mode: MotionMode = readStored();
applyAttr();

/** Mirrors the Dashed setting onto <html data-motion> so CSS can switch off its own animations too. */
function applyAttr(): void {
  if (typeof document === 'undefined') return;
  if (mode === 'reduced') document.documentElement.dataset.motion = 'reduced';
  else delete document.documentElement.dataset.motion;
}

function readStored(): MotionMode {
  try {
    return globalThis.localStorage?.getItem(KEY) === 'reduced' ? 'reduced' : 'full';
  } catch {
    return 'full';
  }
}

function notify(): void {
  for (const l of listeners) {
    try {
      l();
    } catch {
      // a broken listener must not stop the others
    }
  }
}

export function getMotionMode(): MotionMode {
  return mode;
}

export function setMotionMode(next: MotionMode): void {
  if (next === mode) return;
  mode = next;
  try {
    globalThis.localStorage?.setItem(KEY, next);
  } catch {
    // private windows can refuse storage; the choice still holds for this tab
  }
  applyAttr();
  notify();
}

export function subscribeMotion(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
media?.addEventListener?.('change', notify);

/** True when the operating system asks for reduced motion. */
export function systemReducedMotion(): boolean {
  return Boolean(media?.matches);
}

/** True when either the system or the Dashed setting asks for reduced motion. */
export function motionReduced(): boolean {
  return mode === 'reduced' || systemReducedMotion();
}

export function useMotionMode(): MotionMode {
  return useSyncExternalStore(subscribeMotion, getMotionMode, getMotionMode);
}

export function useMotionReduced(): boolean {
  return useSyncExternalStore(subscribeMotion, motionReduced, motionReduced);
}
