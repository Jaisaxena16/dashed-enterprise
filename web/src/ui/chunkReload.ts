// A page that loads on demand can fail to arrive (offline, or an update replaced the files). One automatic reload is tried;
// the stamp in sessionStorage stops it looping when the reload fails the same way.
export const RELOAD_KEY = 'dashed-chunk-reload';
export const RELOAD_WINDOW_MS = 30_000;

export interface KeyValueStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/** True once per window: records the attempt and says whether an automatic reload may go ahead. */
export function claimAutoReload(store: KeyValueStore | undefined, now: number): boolean {
  try {
    const last = Number(store?.getItem(RELOAD_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < RELOAD_WINDOW_MS) return false;
    store?.setItem(RELOAD_KEY, String(now));
    return !!store;
  } catch {
    return false; // no storage: never reload by itself, the button is still there
  }
}

/** Reload once when a built file is missing (Vite reports it before the import rejects). Call once at start. */
export function installPreloadReload(): void {
  window.addEventListener('vite:preloadError', (e) => {
    e.preventDefault();
    if (claimAutoReload(window.sessionStorage, Date.now())) window.location.reload();
  });
}
