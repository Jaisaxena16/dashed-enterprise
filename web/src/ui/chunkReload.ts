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
  window.addEventListener('vite:preloadError', () => {
    // Not prevented: the original error still reaches the page that was loading, so it is told apart from a bug.
    if (claimAutoReload(window.sessionStorage, Date.now())) window.location.reload();
  });
}

const CHUNK_MESSAGE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Expected the result of a dynamic import|Loading chunk [\w-]+ failed|Loading CSS chunk|Unable to preload CSS|Failed to load module script|disallowed MIME type|MIME type of ["']?text\/html|Element type is invalid.*lazy/i;

/** True when the error is a page that could not be fetched (Chromium, Firefox and Safari word it differently), not a bug in it. */
export function isChunkLoadError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; message?: unknown };
  if (e.name === 'ChunkLoadError') return true;
  return typeof e.message === 'string' && CHUNK_MESSAGE.test(e.message);
}

export type FailureKind = 'chunk' | 'view';

/** What a caught error means: a load failure may reload once on its own; any other error never reloads. */
export function classifyFailure(err: unknown, store: KeyValueStore | undefined, now: number): { kind: FailureKind; reload: boolean } {
  if (!isChunkLoadError(err)) return { kind: 'view', reload: false };
  return { kind: 'chunk', reload: claimAutoReload(store, now) };
}

/** The view rendered, so a later failure is allowed its own automatic reload. */
export function clearReloadGuard(store: Pick<Storage, 'removeItem'> | undefined): void {
  try {
    store?.removeItem(RELOAD_KEY);
  } catch {
    /* no storage */
  }
}
