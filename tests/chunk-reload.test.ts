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
