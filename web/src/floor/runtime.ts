// One mutable object shared by the DOM wrapper and every scene component of a Floor mount. It
// carries per-frame state (hover, drop target, figure positions) without React re-renders.
import type { RootState } from '@react-three/fiber';
import type { Group, InstancedMesh } from 'three';
import type { FloorLayout } from './layout.ts';
import { PillStore, type PillEl } from './labels.ts';
import type { FloorSim } from './steering.ts';

export interface TooltipRequest {
  owner: string;
  text: string;
  x: number;
  y: number;
  z: number;
}

export interface FloorRuntime {
  sim: FloorSim | null;
  layout: FloorLayout | null;
  /** Agent names by id, for the drop hint and tooltips. */
  names: Map<string, string>;
  hoveredId?: string;
  hoveredDeskId?: string;
  dropTargetId?: string;
  selectedId?: string;
  /** The pills (name plates, name labels, step bubbles) the scene wants shown (Pills.tsx). */
  pills: PillStore;
  /** Rendered pill elements by key, with their measured sizes (FloorPills writes, PillDriver reads). */
  pillEls: Map<string, PillEl>;
  /** The page layer the pills live in, over the canvas. */
  pillLayer: HTMLElement | null;
  /** Camera-facing groups (the approvals count) that keep a constant pixel size. */
  billboards: Group[];
  /** Agents whose job hologram is showing; their step bubbles lift above it (WorkProps writes, PillDriver reads). */
  holoIds: Set<string>;
  figureProxy: InstancedMesh | null;
  deskProxy: InstancedMesh | null;
  /** Desk proxy instance index -> agent id. */
  deskOwners: string[];
  onSelectAgent: (agentId: string) => void;
  setCursor: (cursor: string) => void;
  showTooltip: (req: TooltipRequest) => void;
  hideTooltip: (owner: string) => void;
  /** Last pointer, wheel or key input on the floor (performance.now ms). */
  lastInput: number;
  /** Incremented to ask the camera to glide back to the home view. */
  resetRequest: number;
  /** Camera keys held while the floor has focus (lower-case key names: w a s d q e + - and the arrows). */
  keys: Set<string>;
  /** The camera's azimuth about its target (radians from +z), for things that turn to face the viewer. */
  cameraAz: number;
  /** The camera moved in the last frame (a drag, its damping, a glide, the wheel or a key). */
  cameraMoving: boolean;
  reducedMotion: boolean;
  /** Pixels per metre at the camera target, the home view's, and the scale that keeps billboards a constant pixel size. */
  zoom: number;
  homeZoom: number;
  labelScale: number;
  getState: (() => RootState) | null;
}

export function createRuntime(): FloorRuntime {
  return {
    sim: null,
    layout: null,
    names: new Map(),
    pills: new PillStore(),
    pillEls: new Map(),
    pillLayer: null,
    billboards: [],
    holoIds: new Set(),
    figureProxy: null,
    deskProxy: null,
    deskOwners: [],
    onSelectAgent: () => undefined,
    setCursor: () => undefined,
    showTooltip: () => undefined,
    hideTooltip: () => undefined,
    lastInput: 0,
    resetRequest: 0,
    keys: new Set(),
    cameraAz: Math.PI / 4,
    cameraMoving: false,
    reducedMotion: false,
    zoom: 44,
    homeZoom: 0,
    labelScale: 1,
    getState: null,
  };
}

export function addToList<T>(list: T[], item: T): void {
  if (!list.includes(item)) list.push(item);
}

export function removeFromList<T>(list: T[], item: T): void {
  const i = list.indexOf(item);
  if (i >= 0) list.splice(i, 1);
}

/** Billboard text (the approvals count) keeps this many CSS pixels per em whatever the zoom. */
export const LABEL_PX = 11.5;
export const LABEL_FONT = 0.15;
