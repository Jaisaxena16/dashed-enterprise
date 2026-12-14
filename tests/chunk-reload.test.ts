// One automatic reload per window when a page fails to load, so a reload that fails the same way cannot loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RELOAD_KEY, RELOAD_WINDOW_MS, claimAutoReload } from '../web/src/ui/chunkReload.ts';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

test('the first failure may reload, a second one inside the window may not, one after it may', () => {
  const s = memory();
  assert.equal(claimAutoReload(s, 1_000_000), true);
  assert.equal(s.m.get(RELOAD_KEY), '1000000');
  assert.equal(claimAutoReload(s, 1_000_000 + RELOAD_WINDOW_MS - 1), false, 'no loop');
  assert.equal(claimAutoReload(s, 1_000_000 + RELOAD_WINDOW_MS + 1), true);
});

test('without storage it never reloads by itself', () => {
  assert.equal(claimAutoReload(undefined, 5), false);
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => undefined };
  assert.equal(claimAutoReload(broken, 5), false);
});

import { classifyFailure, clearReloadGuard, isChunkLoadError } from '../web/src/ui/chunkReload.ts';

test('every browser wording of a failed page load is a chunk error; a real bug is not', () => {
  const msgs = [
    'Failed to fetch dynamically imported module: http://x/assets/a.js',
    'error loading dynamically imported module: http://x/assets/a.js',
    'Importing a module script failed.',
    'Loading chunk 12 failed.',
    'Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of "text/html".',
  ];
  for (const m of msgs) assert.equal(isChunkLoadError(new TypeError(m)), true, m);
  assert.equal(isChunkLoadError(Object.assign(new Error('x'), { name: 'ChunkLoadError' })), true);
  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'map')")), false);
  assert.equal(isChunkLoadError(undefined), false);
});

test('a load failure may reload once; any other error never reloads and uses the plain message', () => {
  const s = memory();
  assert.deepEqual(classifyFailure(new TypeError('Failed to fetch dynamically imported module: x'), s, 1_000_000), { kind: 'chunk', reload: true });
  assert.deepEqual(classifyFailure(new TypeError('Failed to fetch dynamically imported module: x'), s, 1_000_100), { kind: 'chunk', reload: false });
  const fresh = memory();
  assert.deepEqual(classifyFailure(new TypeError('boom'), fresh, 5), { kind: 'view', reload: false });
  assert.equal(fresh.m.size, 0, 'a bug never stamps the reload guard');
});

test('a view that rendered clears the guard, so a later failure may reload again', () => {
  const m = new Map<string, string>([[RELOAD_KEY, '1000000']]);
  clearReloadGuard({ removeItem: (k: string) => void m.delete(k) });
  assert.equal(m.size, 0);
  const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  assert.equal(classifyFailure(new Error('Importing a module script failed'), s, 1_000_500).reload, true);
});
