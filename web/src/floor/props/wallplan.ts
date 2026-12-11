// Where each open task's tile sits on the task wall. Pure (no three.js, no DOM) so it is unit-tested
// alone (tests/floor-props.test.ts). Units are metres in the board's own frame: x along the wall,
// y up from the board's bottom edge.
import { DEFAULT_TASK_STATUSES, isDone, taskRole } from '../../../../shared/tasks.ts';
import type { StatusRole, TaskStatusDef } from '../../../../shared/types.ts';

export const PITCH = 0.4;
export const TILE = 0.32;
export const GROUP_GAP = 0.34;
export const MARGIN = 0.36;
const MIN_WIDTH = 6;
const MAX_ROWS = 9;

export interface WallTask {
  id: string;
  title: string;
  status: string;
  /** What the status means (the server sets it). A guess from the name when absent. */
  statusRole?: StatusRole;
}

export interface TileSlot {
  id: string;
  title: string;
  status: string;
  /** The status column the tile belongs to. */
  group: string;
  role: StatusRole;
  x: number;
  y: number;
}

export interface BarSlot {
  x: number;
  w: number;
  group: string;
  role: StatusRole;
}

export interface WallPlan {
  tiles: TileSlot[];
  bars: BarSlot[];
  width: number;
  height: number;
}

/** Columns in status order, one small tile per open task, never wider than `maxWidth`. */
export function planWall(tasks: readonly WallTask[], maxWidth: number, statuses: readonly TaskStatusDef[] = DEFAULT_TASK_STATUSES): WallPlan {
  const order: string[] = statuses.filter((s) => s.role !== 'done').map((s) => s.label);
  const groups = new Map<string, WallTask[]>();
  for (const s of order) groups.set(s, []);
  for (const t of tasks) {
    if (isDone(t)) continue;
    const key = String(t.status || 'Not Started');
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(t);
  }
  const used = [...groups.entries()].filter(([, list]) => list.length > 0);
  const widthFor = (rows: number) =>
    used.reduce((w, [, list]) => w + Math.ceil(list.length / rows) * PITCH, 0) + Math.max(0, used.length - 1) * GROUP_GAP + MARGIN * 2;
  let rows = 4;
  while (widthFor(rows) > maxWidth && rows < MAX_ROWS) rows++;
  const overflow = widthFor(rows) > maxWidth;
  // Past nine rows, keep the first tiles of each group so the wall never leaves the platform.
  const maxCols = Math.max(1, Math.floor((maxWidth - MARGIN * 2 - Math.max(0, used.length - 1) * GROUP_GAP) / PITCH / Math.max(1, used.length)));
  const width = Math.max(MIN_WIDTH, Math.min(maxWidth, widthFor(rows)));
  const height = rows * PITCH + 0.62;

  // Lay the columns out first so the block can be centred on the board.
  const shown: { status: string; list: WallTask[]; cols: number }[] = [];
  let content = MARGIN * 2 + Math.max(0, used.length - 1) * GROUP_GAP;
  for (const [status, list] of used) {
    const cols = Math.min(Math.ceil(list.length / rows), overflow ? maxCols : Infinity);
    shown.push({ status, list: list.slice(0, cols * rows), cols });
    content += cols * PITCH;
  }
  const tiles: TileSlot[] = [];
  const bars: BarSlot[] = [];
  let x = -content / 2 + MARGIN;
  for (const g of shown) {
    g.list.forEach((task, i) => {
      const col = Math.floor(i / rows);
      const row = i % rows;
      tiles.push({
        id: task.id,
        title: task.title,
        status: String(task.status),
        group: g.status,
        role: taskRole(task),
        x: x + col * PITCH + PITCH / 2,
        y: height - 0.3 - row * PITCH - PITCH / 2,
      });
    });
    bars.push({ x: x + (g.cols * PITCH) / 2, w: g.cols * PITCH - 0.08, group: g.status, role: taskRole(g.list[0]) });
    x += g.cols * PITCH + GROUP_GAP;
  }
  return { tiles, bars, width, height };
}
