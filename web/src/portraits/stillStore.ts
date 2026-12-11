// Saved still portraits (small WebP data URLs in localStorage), so a portrait paints at once on the next load,
// before three.js arrives, and still shows when WebGL is unavailable. A per-browser convenience: nothing
// depends on it, and a private window that refuses storage just shows the calm tile until the studio draws.
import type { StillPose } from './pose.ts';

/** Bump when the portrait look changes, so an old picture never shows. */
const KEY = 'dashed.portraits.v1';
const MAX = 64;

let memo: Record<string, string> | null = null;

function all(): Record<string, string> {
  if (memo) return memo;
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    memo = parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    memo = {};
  }
  return memo;
}

export function stillKey(color: string, pose: StillPose): string {
  return `${color.toLowerCase()}|${pose}`;
}

export function readStill(color: string, pose: StillPose): string | undefined {
  const url = all()[stillKey(color, pose)];
  return typeof url === 'string' && url.startsWith('data:image/') ? url : undefined;
}

export function hasStill(color: string, pose: StillPose): boolean {
  return readStill(color, pose) !== undefined;
}

export function writeStill(color: string, pose: StillPose, url: string): void {
  const map = { ...all() };
  delete map[stillKey(color, pose)];
  map[stillKey(color, pose)] = url;
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length - MAX; i++) delete map[keys[i]];
  memo = map;
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(map));
  } catch {
    // storage full or refused: the in-memory copy still serves this tab
  }
}
