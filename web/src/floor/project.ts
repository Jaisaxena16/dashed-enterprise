// Turns a figure on the floor into a point on the screen, so the 2D layer (relay orbs, blooms, the
// result orb) can start or end at the figure's head. Pure maths on the runtime: no React, no DOM
// other than the canvas rectangle, so it can be tested with a fake camera.
import { Vector3 } from 'three';
import type { FloorRuntime } from './runtime.ts';
import { RIG } from './rig.ts';
import { FIG_SCALE } from './steering.ts';

const _v = new Vector3();

/** Head centre height above the figure's feet, in world units. */
export const HEAD_HEIGHT = (RIG.neckY + RIG.headR) * FIG_SCALE;
/** How much lower the head sits when the figure is in its chair (the seated clips put it about 0.38 m down). */
export const SEAT_DROP = 0.38;

/**
 * The on-screen position (CSS pixels) of a figure's head, or null when the floor is not ready, the
 * figure does not exist, or it is outside the canvas.
 */
export function projectFigure(runtime: FloorRuntime, agentId: string): { x: number; y: number } | null {
  const st = runtime.getState?.();
  const f = runtime.sim?.byId.get(agentId);
  if (!st || !f) return null;
  const rect = st.gl.domElement.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const cam = st.camera;
  cam.updateMatrixWorld();
  _v.set(f.x, f.y + f.pose.hop + f.pose.bob + HEAD_HEIGHT - SEAT_DROP * (f.sit ?? 0), f.z).project(cam);
  if (!Number.isFinite(_v.x) || !Number.isFinite(_v.y) || _v.z < -1 || _v.z > 1) return null;
  const x = rect.left + ((_v.x + 1) / 2) * rect.width;
  const y = rect.top + ((1 - _v.y) / 2) * rect.height;
  if (x < rect.left || x > rect.left + rect.width || y < rect.top || y > rect.top + rect.height) return null;
  // A canvas scrolled out of the window cannot receive an orb either.
  if (typeof window !== 'undefined' && (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight)) return null;
  return { x, y };
}
