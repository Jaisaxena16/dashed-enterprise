// Whether the welcome is on screen right now. The app shell reads it to stand the page behind it down (inert, so nothing
// behind can take focus or a shortcut), and the hotkeys read it so a key press never reaches the page under the welcome.
import { useSyncExternalStore } from 'react';

let open = false;
const listeners = new Set<() => void>();

export function setWelcomeOpen(next: boolean): void {
  if (next === open) return;
  open = next;
  for (const l of listeners) l();
}

export const isWelcomeOpen = (): boolean => open;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useWelcomeOpen(): boolean {
  return useSyncExternalStore(subscribe, isWelcomeOpen, isWelcomeOpen);
}

// ---------------------------------------------------------------- the boot screen

let bootGoneAt: number | null = null;
const bootWaiters = new Set<() => void>();
const bootListeners = new Set<() => void>();

/** The boot screen has finished fading and is gone. The welcome starts drawing its line only after this. */
export function markBootGone(): void {
  if (bootGoneAt !== null) return;
  bootGoneAt = Date.now();
  for (const w of bootWaiters) w();
  bootWaiters.clear();
  for (const l of bootListeners) l();
}

export const isBootGone = (): boolean => bootGoneAt !== null;

/** Resolves when the boot screen is gone (at once if it already is). */
export function whenBootGone(): Promise<void> {
  if (bootGoneAt !== null) return Promise.resolve();
  return new Promise((resolve) => bootWaiters.add(resolve));
}

export function useBootGone(): boolean {
  return useSyncExternalStore(
    (l) => {
      bootListeners.add(l);
      return () => bootListeners.delete(l);
    },
    isBootGone,
    isBootGone,
  );
}

// ---------------------------------------------------------------- asking for the welcome again

let requests = 0;
const requestListeners = new Set<() => void>();

/** Settings' "Run the welcome again": shows the welcome even if it was closed without saving earlier in this session. */
export function requestWelcome(): void {
  requests += 1;
  for (const l of requestListeners) l();
}

export function useWelcomeRequest(): number {
  return useSyncExternalStore(
    (l) => {
      requestListeners.add(l);
      return () => requestListeners.delete(l);
    },
    () => requests,
    () => requests,
  );
}

export const bootGoneTime = (): number => bootGoneAt ?? 0;

// ---------------------------------------------------------------- where focus goes back to

let remembered: HTMLElement | null = null;

/** A control that opens the welcome but is disabled while it works (and so loses focus) says where focus should return to. */
export function rememberFocusTarget(el: HTMLElement | null): void {
  remembered = el;
}

export function takeFocusTarget(): HTMLElement | null {
  const el = remembered;
  remembered = null;
  return el;
}
