// The living task wall: keeps one animated entry per tile and moves each toward its planned slot.
// A tile for a task created just now drops in from above and settles; a tile whose status changed
// slides to its new column; a tile whose task left shrinks away. Pure (no three.js, no DOM): the
// TaskWall component reads `entries` each frame, and tests/floor-props.test.ts drives it directly.
import type { StatusRole } from '../../../../shared/types.ts';
import type { TileSlot } from './wallplan.ts';

export type TileMode = 'live' | 'drop' | 'gone';

export interface TileEntry {
  id: string;
  title: string;
  status: string;
  group: string;
  role: StatusRole;
  /** Current position and scale (what is drawn). */
  x: number;
  y: number;
  scale: number;
  /** Where the tile belongs. */
  tx: number;
  ty: number;
  /** Vertical speed while dropping. */
  vy: number;
  mode: TileMode;
  /** Field time the entry appeared. */
  born: number;
  /** A drop has touched the board (so the ripple fires once). */
  hit: boolean;
}

/** How far above its slot a new tile starts. */
export const DROP_HEIGHT = 1.1;
const SPRING_K = 60;
const SPRING_C = 9;
const SLIDE_RATE = 12;
const SHRINK_RATE = 10;
/** A task.created event can arrive just after the tile was planned; this window still counts as new. */
const LATE_EVENT_S = 0.75;
const LIVE_TTL_S = 8;

/** Wall clock in milliseconds. Marks expire on this, never on field time, which only moves while the floor draws. */
export type WallClock = () => number;
const realClock: WallClock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class TileField {
  readonly entries: TileEntry[] = [];
  /** Bumps whenever the entry list or a tile's status column changes, so colours are re-applied only then. */
  version = 0;
  time = 0;
  private readonly byId = new Map<string, TileEntry>();
  /** Task id -> wall-clock time (ms) at which the creation mark lapses. */
  private readonly live = new Map<string, number>();

  constructor(private readonly wall: WallClock = realClock) {}

  /**
   * A task was created just now. Its tile drops in; if the tile already appeared a moment ago it is
   * turned into a drop. Tiles that appear without this call (a page load, a tracker sync) simply snap in.
   */
  markCreated(id: string, animate: boolean): void {
    if (!animate) return;
    const e = this.byId.get(id);
    if (e && e.mode === 'live' && this.time - e.born < LATE_EVENT_S) {
      this.startDrop(e);
      return;
    }
    if (!e) this.live.set(id, this.wall() + LIVE_TTL_S * 1000);
  }

  private startDrop(e: TileEntry): void {
    e.mode = 'drop';
    e.y = e.ty + DROP_HEIGHT;
    e.vy = 0;
    e.scale = 0.6;
    e.hit = false;
  }

  /** Bring the entries in line with a new plan. `limit` is the instance capacity (ghosts are trimmed to fit). */
  sync(tiles: readonly TileSlot[], animate: boolean, limit: number): void {
    const inPlan = new Set<string>();
    for (const t of tiles) {
      inPlan.add(t.id);
      let e = this.byId.get(t.id);
      if (!e) {
        e = {
          id: t.id,
          title: t.title,
          status: t.status,
          group: t.group,
          role: t.role,
          x: t.x,
          y: t.y,
          scale: 1,
          tx: t.x,
          ty: t.y,
          vy: 0,
          mode: 'live',
          born: this.time,
          hit: true,
        };
        this.byId.set(t.id, e);
        this.entries.push(e);
        this.version++;
        const until = this.live.get(t.id);
        if (until !== undefined) {
          this.live.delete(t.id);
          if (animate && until >= this.wall()) this.startDrop(e);
        }
      } else {
        if (e.group !== t.group || e.role !== t.role) this.version++;
        if (e.mode === 'gone') {
          e.mode = 'live';
          this.version++;
        }
        e.title = t.title;
        e.status = t.status;
        e.group = t.group;
        e.role = t.role;
        e.tx = t.x;
        e.ty = t.y;
      }
    }
    // Tiles whose task left shrink away (or vanish at once under reduced motion).
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (inPlan.has(e.id) || e.mode === 'gone') continue;
      if (animate) {
        e.mode = 'gone';
      } else {
        this.removeAt(i);
      }
    }
    // Make room: the oldest ghosts go first.
    for (let i = 0; this.entries.length > limit && i < this.entries.length; ) {
      if (this.entries[i].mode === 'gone') this.removeAt(i);
      else i++;
    }
    if (this.live.size > 0) {
      const now = this.wall();
      for (const [id, until] of this.live) if (until < now) this.live.delete(id);
    }
  }

  private removeAt(i: number): void {
    const e = this.entries[i];
    this.entries.splice(i, 1);
    this.byId.delete(e.id);
    this.version++;
  }

  /** Advance every tile by dt seconds. `onImpact` fires once when a dropping tile touches the board. */
  step(dtIn: number, animate: boolean, onImpact: (x: number, y: number) => void): void {
    const dt = Math.min(0.05, Math.max(0, dtIn));
    this.time += dt;
    const slide = 1 - Math.exp(-SLIDE_RATE * dt);
    const shrink = Math.exp(-SHRINK_RATE * dt);
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (!animate) {
        if (e.mode === 'gone') {
          this.removeAt(i);
          continue;
        }
        e.x = e.tx;
        e.y = e.ty;
        e.scale = 1;
        e.vy = 0;
        e.mode = 'live';
        continue;
      }
      if (e.mode === 'gone') {
        e.scale *= shrink;
        if (e.scale < 0.04) this.removeAt(i);
        continue;
      }
      e.x += (e.tx - e.x) * slide;
      if (e.mode === 'drop') {
        e.vy += (SPRING_K * (e.ty - e.y) - SPRING_C * e.vy) * dt;
        e.y += e.vy * dt;
        const above = Math.min(1, Math.max(0, (e.y - e.ty) / DROP_HEIGHT));
        e.scale = 0.6 + 0.4 * (1 - above);
        if (!e.hit && e.y <= e.ty + 0.002) {
          e.hit = true;
          onImpact(e.x, e.ty);
        }
        if (e.hit && Math.abs(e.y - e.ty) < 0.004 && Math.abs(e.vy) < 0.05) {
          e.y = e.ty;
          e.vy = 0;
          e.scale = 1;
          e.mode = 'live';
        }
      } else {
        e.y += (e.ty - e.y) * slide;
        e.scale += (1 - e.scale) * slide;
      }
    }
  }

  /** Entries that count as tiles on the wall (everything except shrinking ghosts). */
  liveCount(): number {
    let n = 0;
    for (const e of this.entries) if (e.mode !== 'gone') n++;
    return n;
  }
}
