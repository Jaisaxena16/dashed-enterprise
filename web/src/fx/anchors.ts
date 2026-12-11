// Anchors: named DOM elements that effects fly from and to, plus the floor's projector that turns
// an agent id into the on-screen position of its 3D figure.
//
// Anchor keys (register with useFxAnchor):
//   task:<taskId>      task card (Tasks view)          today:<taskId>   Today item (home)
//   need:<needId>      Needs you row                   needs:panel      the Needs you panel body
//   work:<runId>       At work row (home)              run:<runId>      Runs view row
//   agent:<agentId>    agent chip in the dock          rail:<view>      rail button (home, tasks, ...)
//   stat:working | stat:needs | stat:runs | stat:failing   the brief header stats
//   triage             the Run triage button           cmd              the command bar input
//   toaster            the toast stack
import { useCallback, type RefCallback } from 'react';
import type { RectLike } from './bus.ts';

export interface Pt {
  x: number;
  y: number;
}

const anchors = new Map<string, HTMLElement>();

/**
 * Ref callback that registers an element under `key` while it is mounted (React 19 ref cleanup).
 * Use: `<li ref={useFxAnchor(`need:${n.id}`)}>`. To combine with another ref, call both inside one
 * callback. A null key registers nothing.
 */
export function useFxAnchor<T extends HTMLElement>(key: string | null | undefined): RefCallback<T> {
  return useCallback(
    (el: T | null) => {
      if (!key || !el) return undefined;
      anchors.set(key, el);
      return () => {
        if (anchors.get(key) === el) anchors.delete(key);
      };
    },
    [key],
  );
}

/** Register without a hook (for elements created outside React render, or several keys at once). */
export function setAnchor(key: string, el: HTMLElement | null): void {
  if (el) anchors.set(key, el);
  else anchors.delete(key);
}

export function anchorEl(key: string): HTMLElement | null {
  const el = anchors.get(key);
  if (!el) return null;
  if (!el.isConnected) {
    anchors.delete(key);
    return null;
  }
  return el;
}

/** The anchor's rectangle when it is on screen with a real size, otherwise null. */
export function anchorRect(key: string): RectLike | null {
  const el = anchorEl(key);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  if (r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

export function rectCenter(r: RectLike): Pt {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

export function anchorCenter(key: string): Pt | null {
  const r = anchorRect(key);
  return r ? rectCenter(r) : null;
}

// ---------------------------------------------------------------- the floor projector

/** Returns the figure's on-screen point (CSS pixels), or null when it is not visible. */
export type Projector = (agentId: string) => Pt | null;

let projector: Projector | null = null;

/** The Floor registers itself while mounted; the returned function unregisters it. */
export function registerProjector(p: Projector): () => void {
  projector = p;
  return () => {
    if (projector === p) projector = null;
  };
}

export function projectAgent(agentId: string): Pt | null {
  if (!projector) return null;
  try {
    const pt = projector(agentId);
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
    return pt;
  } catch {
    return null;
  }
}

export type AgentTargetKind = 'floor' | 'chip' | 'rail';

/** Where an effect for this agent should land: its figure, else its dock chip, else the Home rail button. */
export function agentTarget(agentId: string): { pt: Pt; kind: AgentTargetKind } | null {
  const floor = projectAgent(agentId);
  if (floor) return { pt: floor, kind: 'floor' };
  const chip = anchorCenter(`agent:${agentId}`);
  if (chip) return { pt: chip, kind: 'chip' };
  const rail = anchorCenter('rail:home');
  if (rail) return { pt: rail, kind: 'rail' };
  return null;
}

/** For tests. */
// ------------------------------------------------------------------ one dot per assignment

const claims = new Map<string, number>();
/** The mission control wall flies its own assignment dot to this agent's card (mission/flightLayer.ts). */
export function claimFlight(agentId: string, now = performance.now()): void {
  claims.set(agentId, now);
}
/** True when the wall flew (or is flying) a dot to this agent in the last `ms`, so the relay orb stays out of its way. */
export function flightClaimed(agentId: string, ms = 2500, now = performance.now()): boolean {
  const t = claims.get(agentId);
  return t !== undefined && now - t < ms;
}

// ------------------------------------------------------------------ the wall's own flight

/** Flies the wall's gold assignment token to an agent's card on Home; false when the wall cannot (no card, no source). */
export type WallFlight = (agentId: string) => boolean;
let wallFlight: WallFlight | null = null;

/** The mission control wall registers its flight while mounted; the returned function unregisters it. */
export function registerWallFlight(fn: WallFlight): () => void {
  wallFlight = fn;
  return () => {
    if (wallFlight === fn) wallFlight = null;
  };
}

/** Asks the wall to fly a started run's token to the agent's card (so Home shows one flight style, never the orb). */
export function flyOnWall(agentId: string): boolean {
  if (!wallFlight) return false;
  try {
    return wallFlight(agentId);
  } catch {
    return false;
  }
}

export function _resetAnchors(): void {
  wallFlight = null;
  claims.clear();
  anchors.clear();
  projector = null;
}
