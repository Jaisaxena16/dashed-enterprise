// Why the 3D floor failed, in words the owner can act on. Pure, so it is unit-tested (tests/floor-error.test.ts).

/** True when the error is the browser refusing to make a WebGL context (so a retry will not help much). */
export function isWebglFailure(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name} ${err.message}` : typeof err === 'string' ? err : '';
  return /webgl|web gl|webgpu|gl context|graphics context|getcontext|context lost|hardware acceleration/i.test(text);
}

/** The line shown above the agent grid when the floor is not running. */
export function floorFailureNote(err: unknown): string {
  return isWebglFailure(err)
    ? 'The 3D floor could not start in this browser, so your agents are shown as a grid. Everything else works as usual.'
    : 'The 3D floor did not load, so your agents are shown as a grid. Everything else works as usual. Choose Try again to load it.';
}
