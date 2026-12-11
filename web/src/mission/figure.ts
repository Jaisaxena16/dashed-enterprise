// The studio figures on Home: one small 3D character per agent. This module is the pure
// part: which pose a figure takes for an agent's state, the numbers each pose blends toward, the one line under the
// figure, and where every figure sits in the studio for a given width and height. Nothing here touches three.js, the
// DOM or the clock, so it is unit-tested (tests/figures.test.ts); mission/Figures3D.tsx draws from it and
// mission/Studio.tsx lays the accessible buttons over it from the same layout.
import type { AgentLook, FigurePropId, RunStatus } from '../../../shared/types.ts';
import type { CardState, WallCard } from './wall.ts';

/** idle: sitting still, a slow bob, no laptop. working: at a small open laptop, arms tapping. needs: one arm up.
 * finished: a small hop. failed: a small slump, face still showing. */
export type FigurePose = 'idle' | 'working' | 'needs' | 'finished' | 'failed';

export const POSE_WORD: Record<FigurePose, string> = { idle: 'Free', working: 'Working', needs: 'Needs you', finished: 'Finished', failed: 'Stopped' };

/**
 * The pose for an agent's card on the wall (mission/wall.ts). A question for the owner beats everything, then running work;
 * a just-finished tick shows only while nothing new is on; a run that stopped in the last few minutes slumps; queued
 * work and an empty desk rest.
 */
export function figurePose(state: CardState, opts: { done?: boolean } = {}): FigurePose {
  if (state === 'needs') return 'needs';
  if (state === 'working') return 'working';
  if (opts.done) return 'finished';
  if (state === 'stopped') return 'failed';
  return 'idle';
}

/** How long a finished hop and a failed slump hold before the figure rests again (ms). */
export const FINISHED_HOLD_MS = 6000;
export const FAILED_HOLD_MS = 5 * 60_000;

/**
 * The pose for one run's status, for anything that only has a run (the demo, the Agents page): open work types,
 * a run waiting for the owner stands with a hand up, a clean finish hops while it is recent, a failure slumps while it is
 * recent, and everything else rests. `sinceEndMs` is how long ago the run ended (undefined while it is open).
 */
export function poseForRun(status: RunStatus, sinceEndMs?: number): FigurePose {
  switch (status) {
    case 'starting':
    case 'working':
      return 'working';
    case 'waiting':
      return 'needs';
    case 'done':
      return sinceEndMs !== undefined && sinceEndMs >= 0 && sinceEndMs < FINISHED_HOLD_MS ? 'finished' : 'idle';
    case 'failed':
    case 'interrupted':
      return sinceEndMs !== undefined && sinceEndMs >= 0 && sinceEndMs < FAILED_HOLD_MS ? 'failed' : 'idle';
    default:
      return 'idle';
  }
}

// ---------------------------------------------------------------- what each pose blends toward

/** Every number a figure blends toward, 0 to 1 unless noted. The renderer eases each one, so poses never snap. */
export interface PoseTarget {
  /** Up off the floor: 0 resting, 1 lifted (standing up to ask). */
  rise: number;
  /** Lean forward in radians (negative leans back). */
  lean: number;
  /** Both arms forward to the keyboard. */
  reach: number;
  /** The right arm raised (a hand up). */
  raiseR: number;
  /** Both arms up (the finished cheer). */
  cheer: number;
  /** Arms hang down (the slump). */
  droop: number;
  /** The laptop lid: 0 shut, 1 open. */
  lid: number;
  /** The screen and keyboard glow in the agent's colour. */
  glow: number;
  /** Colour saturation of the body: 1 full clay, lower is quieter. */
  sat: number;
  /** Arms tapping the keys. */
  typing: number;
  /** The three thinking dots over the head. */
  dots: number;
  /** Squashed down (the slump), 0 to 1. */
  squash: number;
  /** The laptop put away: 0 in front of the figure, 1 gone (only work brings it out). */
  aside: number;
  /** The clay greyed toward a warm stone (the stopped figure), 0 to 1. */
  grey: number;
  /** How open the eye blocks are: 1 wide, lower is tired (blinks squash them further). */
  eyes: number;
  /** The resting moves: a slow bob and the occasional look to one side. */
  calm: number;
}

export const POSE_TARGET: Record<FigurePose, PoseTarget> = {
  idle: { rise: 0, lean: 0, reach: 0, raiseR: 0, cheer: 0, droop: 0, lid: 0, glow: 0, sat: 0.85, typing: 0, dots: 0, squash: 0, aside: 1, grey: 0, eyes: 1, calm: 1 },
  working: { rise: 0, lean: 0.08, reach: 1, raiseR: 0, cheer: 0, droop: 0, lid: 1, glow: 1, sat: 1, typing: 1, dots: 1, squash: 0, aside: 0, grey: 0, eyes: 0.9, calm: 0 },
  needs: { rise: 1, lean: -0.05, reach: 0, raiseR: 1, cheer: 0, droop: 0, lid: 0, glow: 0, sat: 1, typing: 0, dots: 0, squash: 0, aside: 1, grey: 0, eyes: 1, calm: 0 },
  finished: { rise: 0.45, lean: -0.04, reach: 0, raiseR: 0, cheer: 1, droop: 0, lid: 0, glow: 0, sat: 1, typing: 0, dots: 0, squash: 0, aside: 1, grey: 0, eyes: 1, calm: 0 },
  failed: { rise: 0, lean: 0.12, reach: 0, raiseR: 0, cheer: 0, droop: 1, lid: 0, glow: 0, sat: 0.7, typing: 0, dots: 0, squash: 1, aside: 1, grey: 1, eyes: 0.45, calm: 0 },
};

// ---------------------------------------------------------------- who each figure is

/** The small block accessory each agent wears or keeps beside it, in the agent's colour, so it is known at a glance.
 * The list lives in shared/types.ts FIGURE_PROPS, so the server can check a look saved from the agent editor. */
export type FigureProp = FigurePropId;

/** The accessory in plain words, for the look picker in the agent editor. */
export const PROP_LABEL: Record<FigureProp, string> = {
  tie: 'Tie',
  magnifier: 'Magnifier',
  headset: 'Headset',
  glasses: 'Glasses',
  clipboard: 'Clipboard',
  monocle: 'Monocle',
  wrench: 'Wrench',
  stamp: 'Stamp',
  shield: 'Shield',
  boltHat: 'Bolt hat',
  beret: 'Beret',
  megaphone: 'Megaphone',
  hardHat: 'Hard hat',
  bell: 'Bell',
  none: 'None',
};

export interface FigureLook {
  prop: FigureProp;
  /** The body's clay, within terracotta to peach. */
  tint: string;
  /** 1 for everyone; the Chief of Staff stands a little larger. */
  size: number;
  /** The accessory's colour. */
  trim?: FigureTrim;
  /** The accessory's own colour, so each agent is told apart at a glance (the owner asked for different colours, 2026-12-03).
   * Wins over `trim`. */
  color?: string;
}

export type FigureTrim = 'black' | 'white' | 'orange' | 'grey';
/** The accessory tones. Black and white read best against the terracotta clay; orange is kept for one hard hat. */
export const TRIM_HEX: Record<FigureTrim, string> = { black: '#1D1D1F', white: '#F7F6F3', orange: '#FD6029', grey: '#8F8D89' };
export const trimHex = (look: FigureLook): string => look.color ?? TRIM_HEX[look.trim ?? 'black'];

/** Claude's warm terracotta, the clay every figure is made of. */
export const CLAY = '#D97757';

/** The fourteen built-in agents (server/agents/builtins.ts ids). Imported agents get NEUTRAL_LOOK. */
export const FIGURE_LOOKS: Record<string, FigureLook> = {
  'chief-of-staff': { prop: 'tie', tint: CLAY, size: 1.08, trim: 'black', color: '#1D1D1F' },
  researcher: { prop: 'magnifier', tint: '#DC7E5D', size: 1, trim: 'black', color: '#2563EB' },
  reviewer: { prop: 'glasses', tint: '#E08A69', size: 1, trim: 'black', color: '#7C3AED' },
  tester: { prop: 'clipboard', tint: '#D87454', size: 1, trim: 'black', color: '#16A34A' },
  auditor: { prop: 'monocle', tint: '#DE8564', size: 1, trim: 'black', color: '#CA8A04' },
  fixer: { prop: 'wrench', tint: '#D36C4C', size: 1, trim: 'black', color: '#475569' },
  approvals: { prop: 'stamp', tint: '#E3926F', size: 1, trim: 'orange', color: '#DB2777' },
  governance: { prop: 'shield', tint: '#D97A59', size: 1, trim: 'white', color: '#1E3A8A' },
  robustness: { prop: 'boltHat', tint: '#DB7F5F', size: 1, trim: 'orange', color: '#EA580C' },
  designer: { prop: 'beret', tint: '#E49775', size: 1, trim: 'black', color: '#9333EA' },
  marketer: { prop: 'megaphone', tint: '#D66F4E', size: 1, trim: 'white', color: '#0891B2' },
  builder: { prop: 'hardHat', tint: '#DD8160', size: 1, trim: 'white', color: '#EAB308' },
  'service-desk': { prop: 'bell', tint: '#E18D6B', size: 1, trim: 'black', color: '#B91C1C' },
};

/** An imported agent: the same clay figure with no accessory. */
export const NEUTRAL_LOOK: FigureLook = { prop: 'none', tint: CLAY, size: 1, trim: 'black' };

/**
 * The figure for an agent. A look chosen in the agent editor (AgentDef.look, saved with the agent on the server) wins:
 * its accessory and colour go on the agent's own clay and size, so a new agent shows as its own figure at once. Without
 * one, a built-in keeps its look in FIGURE_LOOKS and anything else is the plain figure.
 */
export function figureLook(agentId: string, look?: AgentLook | null): FigureLook {
  const base = FIGURE_LOOKS[agentId] ?? NEUTRAL_LOOK;
  if (!look) return base;
  return { ...base, prop: look.prop, color: look.color };
}

/** The look the editor starts from: the saved one, else the built-in default, else no accessory in black. */
export function editableLook(agentId: string | undefined, look?: AgentLook | null): AgentLook {
  if (look) return { prop: look.prop, color: look.color };
  const base = agentId ? FIGURE_LOOKS[agentId] : undefined;
  return base ? { prop: base.prop, color: trimHex(base) } : { prop: 'none', color: ACCESSORY_COLORS[0].hex };
}

/** The accessory a new agent starts with, read from its icon, so a drafted agent already looks like itself. */
const PROP_FOR_ICON: Record<string, FigureProp> = {
  compass: 'tie',
  crown: 'tie',
  telescope: 'magnifier',
  workflow: 'headset',
  'scan-search': 'glasses',
  'flask-conical': 'clipboard',
  'shield-check': 'shield',
  shield: 'shield',
  wrench: 'wrench',
  stamp: 'stamp',
  scale: 'monocle',
  activity: 'boltHat',
  palette: 'beret',
  megaphone: 'megaphone',
  hammer: 'hardHat',
  brain: 'glasses',
  sparkles: 'bell',
  bot: 'none',
};

/**
 * A starting look for a new agent: the accessory its icon suggests, in the strong colour (never white or the orange,
 * which sit too close to the clay) that the fewest agents already wear, so it stands apart in the studio. `worn` is the
 * accessory colour of every agent there now.
 */
export function startingLook(icon: string | undefined, worn: string[]): AgentLook {
  const prop = PROP_FOR_ICON[icon ?? ''] ?? 'none';
  const strong = ACCESSORY_COLORS.filter((c) => c.name !== 'White' && c.name !== 'Orange');
  const uses = (hex: string) => worn.filter((w) => w.toLowerCase() === hex.toLowerCase()).length;
  let best = strong[0];
  for (const c of strong) if (uses(c.hex) < uses(best.hex)) best = c;
  return { prop, color: best.hex };
}

// accessory-palette:start
// The accessory colours offered in the agent editor: the built-ins' own accessory colours plus white and the orange.
// The one sanctioned place outside FIGURE_LOOKS where hues other than orange, black and the greys appear in the
// interface; tests/home-light.test.ts exempts only this block.
export const ACCESSORY_COLORS: readonly { name: string; hex: string }[] = [
  { name: 'Black', hex: '#1D1D1F' },
  { name: 'White', hex: '#F7F6F3' },
  { name: 'Orange', hex: '#FD6029' },
  { name: 'Blue', hex: '#2563EB' },
  { name: 'Navy', hex: '#1E3A8A' },
  { name: 'Teal', hex: '#0F766E' },
  { name: 'Cyan', hex: '#0891B2' },
  { name: 'Green', hex: '#16A34A' },
  { name: 'Gold', hex: '#CA8A04' },
  { name: 'Violet', hex: '#7C3AED' },
  { name: 'Pink', hex: '#DB2777' },
  { name: 'Red', hex: '#B91C1C' },
];
// accessory-palette:end

/** One step of the blend: moves `cur` toward `target` by a critically damped amount for `dt` seconds. */
export function ease(cur: number, target: number, dt: number, rate = 6): number {
  if (!(dt > 0)) return cur;
  const k = 1 - Math.exp(-rate * Math.min(dt, 0.1));
  const next = cur + (target - cur) * k;
  return Math.abs(target - next) < 1e-4 ? target : next;
}

// ---------------------------------------------------------------- the line under a figure

/** "4:02" under an hour, "1:04:02" after; never a leading zero on the first figure. */
export function shortClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** The step in a few words: the first clause, no trailing full stop, at most `max` characters. */
export function shortStep(line: string, max = 40): string {
  const t = (line ?? '').replace(/\s+/g, ' ').trim().replace(/[.:;,]+$/, '');
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/**
 * The one line under a figure, in plain words: what it is doing and for how long while working ("Editing Parse Date ·
 * 4:02"), how long a question has waited, what it finished or why it stopped, or that it is free.
 */
export function figureLine(card: FigureLineCard, pose: FigurePose, now: number, done?: { title: string }): string {
  const { text, clock } = figureLineParts(card, pose, now, done);
  return clock ? `${text} · ${clock}` : text;
}

type FigureLineCard = Pick<WallCard, 'state' | 'line' | 'startedAt' | 'queue' | 'last' | 'primary'>;

/** The same line in two parts, so the clock never gets cut off when the words do. */
export function figureLineParts(card: FigureLineCard, pose: FigurePose, now: number, done?: { title: string }): { text: string; clock?: string } {
  const clock = card.startedAt ? shortClock(now - card.startedAt) : undefined;
  switch (pose) {
    case 'working':
      return { text: shortStep(card.line) || 'Starting', clock };
    case 'needs':
      return { text: 'Waiting for you', clock };
    case 'finished':
      return { text: `Finished ${shortStep(done?.title ?? card.last?.title ?? 'its work', 44)}` };
    case 'failed':
      return { text: `Stopped: ${shortStep(card.line || 'it ran into an error', 44)}` };
    default:
      if (card.queue.length) return { text: `${card.queue.length} waiting to start` };
      if (card.state === 'queued' && card.primary) return { text: '1 waiting to start' };
      return { text: card.last ? `Done today: ${shortStep(card.last.title, 36)}` : 'Free for the next task' };
  }
}

// ---------------------------------------------------------------- where the figures sit

export interface StudioCell {
  /** The cell, in studio pixels from its top left. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The figure's stage (the square the figure stands in) and its caption below. */
  stageY: number;
  stageH: number;
  captionY: number;
  /** Where the figure's feet touch the floor, and how many pixels one figure unit is. */
  baseX: number;
  baseY: number;
  scale: number;
  /** The top of the head (flights land here), where a state mark sits beside it, and where a new task's title shows. */
  headY: number;
  markX: number;
  markY: number;
  bubbleY: number;
}

export interface StudioLayout {
  cols: number;
  rows: number;
  cells: StudioCell[];
}

/** The figure, drawn, spans this many units from the floor shadow to the thinking dots (figure units, 1 = the top of
 * the character above the floor). */
export const FIGURE_SPAN = 1.6;
/** The widest the figure gets, arms and the prop beside it included (figure units, the Chief's size included). The
 * Claude Code character is wide: 16 voxels across its arms to 10 tall. */
export const FIGURE_WIDTH = 1.62;
/** The camera looks down at this angle (radians), so the floor and the desk read. */
export const TILT = 0.34;

/**
 * Lays `n` figures out in balanced rows over a `width` x `height` studio, choosing the row count that gives the largest
 * figure (within 3 percent, more rows win, so the figures fill the height), each stage at most `maxStage` px tall. Rows never differ by more than one figure,
 * and a short last row is centred.
 */
export function studioLayout(n: number, width: number, height: number, opts: { captionH?: number; maxStage?: number; minStage?: number; top?: number; maxRows?: number; fill?: number } = {}): StudioLayout {
  const captionH = opts.captionH ?? 56;
  const maxStage = opts.maxStage ?? 300;
  const minStage = opts.minStage ?? 64;
  // Headroom over the first row, so a title over a head never meets the line above the studio.
  const top = opts.top ?? 12;
  // How much of its cell's width the widest figure may take. 0.72 leaves clear air between neighbours (the owner found
  // them too close at 0.96), which also tips 14 figures into an extra row where the studio is tall enough.
  const fill = opts.fill ?? 0.72;
  if (n <= 0 || !(width > 0) || !(height > top)) return { cols: 0, rows: 0, cells: [] };
  height -= top;
  let best = { rows: 1, cols: n, stage: -1 };
  for (let rows = 1; rows <= Math.min(n, opts.maxRows ?? n); rows++) {
    const cols = Math.ceil(n / rows);
    // The widest figure fills at most `fill` of its cell's width.
    const stage = Math.min(maxStage, height / rows - captionH, ((width / cols) * fill * FIGURE_SPAN) / FIGURE_WIDTH);
    // Nearly as large with more rows wins: the figures then fill the studio's height instead of floating in it.
    if (stage >= best.stage * 0.97) best = { rows, cols, stage };
  }
  const { rows, cols } = best;
  const stageH = Math.max(minStage, Math.floor(best.stage));
  const cellW = width / cols;
  const cellH = height / rows;
  const scale = stageH / FIGURE_SPAN;
  const cells: StudioCell[] = [];
  // Balanced rows: the first n % rows rows take one figure more (14 in three rows is 5, 5, 4; 13 is 5, 4, 4).
  const base = Math.floor(n / rows);
  const extra = n % rows;
  const rowOf: { row: number; col: number; inRow: number }[] = [];
  for (let row = 0; row < rows; row++) {
    const inRow = base + (row < extra ? 1 : 0);
    for (let col = 0; col < inRow; col++) rowOf.push({ row, col, inRow });
  }
  for (let i = 0; i < n; i++) {
    const { row, col, inRow } = rowOf[i];
    const x = (cols - inRow) * (cellW / 2) + col * cellW;
    const y = top + row * cellH;
    const stageY = y + Math.max(0, (cellH - stageH - captionH) / 2);
    const baseX = x + cellW / 2;
    // The floor line sits so the shadow and desk (below the feet) and the dots (above the head) both fit the stage.
    const baseY = stageY + stageH * 0.86;
    const headY = baseY - scale * Math.cos(TILT);
    cells.push({ x, y, w: cellW, h: cellH, stageY, stageH, captionY: stageY + stageH, baseX, baseY, scale, headY, markX: Math.max(x + 16, baseX - scale * 0.66), markY: headY - scale * 0.02, bubbleY: headY - scale * 0.2 });
  }
  return { cols, rows, cells };
}

/** A cell for a figure drawn `size` times larger (the Chief): the head, the mark and the title move up with it. */
export function sizedCell(cell: StudioCell, size: number): StudioCell {
  if (size === 1) return cell;
  const up = (y: number) => cell.baseY - (cell.baseY - y) * size;
  return { ...cell, headY: up(cell.headY), markY: up(cell.markY), bubbleY: up(cell.bubbleY), markX: cell.baseX - (cell.baseX - cell.markX) * size, scale: cell.scale * size };
}

/** The floor line under each row of figures (studio pixels), where the soft stage band sits. */
export function rowFloors(layout: StudioLayout): number[] {
  return [...new Set(layout.cells.map((c) => Math.round(c.baseY)))];
}

// ---------------------------------------------------------------- the character's pixel map

/**
 * The Claude Code character as square voxels, top row first, read from the terminal logo's quadrant blocks (each
 * terminal quadrant is twice as tall as wide, so it becomes one column by two rows here). # body, e eye (dark, set in),
 * L and R the arms, F the legs. 17 columns by 10 rows: a wide, squat body 12 by 8, eyes 1 by 2, arms 2 by 2, four legs.
 * Shared by the 3D figure (mission/Figures3D.tsx) and the 2D pixel fallback (mission/Studio.tsx).
 */
export const CLAWD_GRID: readonly string[] = [
  '...############..',
  '...############..',
  '...##e######e##..',
  '...##e######e##..',
  '.LL############RR',
  '.LL############RR',
  '...############..',
  '...############..',
  '....F.F....F.F...',
  '....F.F....F.F...',
];

export interface GridCell {
  col: number;
  row: number;
  kind: '#' | 'e' | 'L' | 'R' | 'F';
}

/** Every filled cell of the pixel map. */
export function clawdCells(grid: readonly string[] = CLAWD_GRID): GridCell[] {
  const out: GridCell[] = [];
  grid.forEach((line, row) => {
    for (let col = 0; col < line.length; col++) {
      const k = line[col];
      if (k === '#' || k === 'e' || k === 'L' || k === 'R' || k === 'F') out.push({ col, row, kind: k });
    }
  });
  return out;
}
