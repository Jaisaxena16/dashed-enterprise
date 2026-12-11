// Walkable grid for the floor and a small A* planner. Pure TypeScript (no three, no DOM), so it
// can be tested on its own. Paths are planned only when a figure gets a new goal, never per frame.

/** Cell flags. A path may cross a flagged cell only when the caller allows that flag. */
export const NAV_STATIC = 1;
export const NAV_DAIS = 2;

const SQRT2 = Math.SQRT2;
const DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, SQRT2],
  [1, -1, SQRT2],
  [-1, 1, SQRT2],
  [-1, -1, SQRT2],
];

export interface Point2 {
  x: number;
  z: number;
}

export class NavGrid {
  readonly cols: number;
  readonly rows: number;
  readonly mask: Uint8Array;
  private readonly g: Float32Array;
  private readonly from: Int32Array;
  private readonly seen: Uint32Array;
  private readonly done: Uint32Array;
  private readonly heap: Int32Array;
  private readonly heapKey: Float32Array;
  private heapSize = 0;
  private run = 0;

  constructor(
    readonly minX: number,
    readonly minZ: number,
    readonly maxX: number,
    readonly maxZ: number,
    readonly cell: number,
  ) {
    this.cols = Math.ceil((maxX - minX) / cell);
    this.rows = Math.ceil((maxZ - minZ) / cell);
    const n = this.cols * this.rows;
    this.mask = new Uint8Array(n);
    this.g = new Float32Array(n);
    this.from = new Int32Array(n);
    this.seen = new Uint32Array(n);
    this.done = new Uint32Array(n);
    // Lazy deletion can push a node more than once; 8 pushes per node is a safe ceiling.
    this.heap = new Int32Array(n * 8);
    this.heapKey = new Float32Array(n * 8);
  }

  reset(): void {
    this.mask.fill(0);
  }

  /** Index of the cell holding (x, z), or -1 outside the grid. */
  index(x: number, z: number): number {
    const c = Math.floor((x - this.minX) / this.cell);
    const r = Math.floor((z - this.minZ) / this.cell);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return -1;
    return r * this.cols + c;
  }

  centreX(i: number): number {
    return this.minX + ((i % this.cols) + 0.5) * this.cell;
  }

  centreZ(i: number): number {
    return this.minZ + (Math.floor(i / this.cols) + 0.5) * this.cell;
  }

  private open(i: number, allow: number): boolean {
    return i >= 0 && (this.mask[i] & ~allow) === 0;
  }

  isFree(x: number, z: number, allow = 0): boolean {
    return this.open(this.index(x, z), allow);
  }

  /** Flag every cell whose centre lies within r of (cx, cz). */
  blockCircle(cx: number, cz: number, r: number, flag: number): void {
    const r2 = r * r;
    const c0 = Math.max(0, Math.floor((cx - r - this.minX) / this.cell));
    const c1 = Math.min(this.cols - 1, Math.floor((cx + r - this.minX) / this.cell));
    const r0 = Math.max(0, Math.floor((cz - r - this.minZ) / this.cell));
    const r1 = Math.min(this.rows - 1, Math.floor((cz + r - this.minZ) / this.cell));
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        const x = this.minX + (col + 0.5) * this.cell - cx;
        const z = this.minZ + (row + 0.5) * this.cell - cz;
        if (x * x + z * z <= r2) this.mask[row * this.cols + col] |= flag;
      }
    }
  }

  /** Flag cells inside a rectangle with half extents (hx along local x, hz along local z) turned by yaw. */
  blockRect(cx: number, cz: number, hx: number, hz: number, yaw: number, flag: number): void {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const ext = Math.abs(hx * cos) + Math.abs(hz * sin) + Math.abs(hx * sin) + Math.abs(hz * cos);
    const c0 = Math.max(0, Math.floor((cx - ext - this.minX) / this.cell));
    const c1 = Math.min(this.cols - 1, Math.floor((cx + ext - this.minX) / this.cell));
    const r0 = Math.max(0, Math.floor((cz - ext - this.minZ) / this.cell));
    const r1 = Math.min(this.rows - 1, Math.floor((cz + ext - this.minZ) / this.cell));
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        const dx = this.minX + (col + 0.5) * this.cell - cx;
        const dz = this.minZ + (row + 0.5) * this.cell - cz;
        // World to local: inverse of R_y(yaw), where local +x maps to (cos, -sin) and +z to (sin, cos).
        const lx = dx * cos - dz * sin;
        const lz = dx * sin + dz * cos;
        if (Math.abs(lx) <= hx && Math.abs(lz) <= hz) this.mask[row * this.cols + col] |= flag;
      }
    }
  }

  /** Flag every cell outside the walkable rectangle. */
  blockOutside(minX: number, minZ: number, maxX: number, maxZ: number, flag: number): void {
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) {
        const x = this.minX + (col + 0.5) * this.cell;
        const z = this.minZ + (row + 0.5) * this.cell;
        if (x < minX || x > maxX || z < minZ || z > maxZ) this.mask[row * this.cols + col] |= flag;
      }
    }
  }

  /** Nearest free cell centre to (x, z), searched ring by ring. Writes into out; false if none within reach. */
  nearestFree(x: number, z: number, allow: number, out: Point2, maxRing = 24): boolean {
    const i0 = this.index(x, z);
    if (this.open(i0, allow)) {
      out.x = x;
      out.z = z;
      return true;
    }
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor((x - this.minX) / this.cell)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor((z - this.minZ) / this.cell)));
    let best = -1;
    let bestD = Infinity;
    for (let ring = 1; ring <= maxRing; ring++) {
      for (let dr = -ring; dr <= ring; dr++) {
        for (let dc = -ring; dc <= ring; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== ring) continue;
          const cc = c + dc;
          const rr = r + dr;
          if (cc < 0 || rr < 0 || cc >= this.cols || rr >= this.rows) continue;
          const i = rr * this.cols + cc;
          if (!this.open(i, allow)) continue;
          const ddx = this.centreX(i) - x;
          const ddz = this.centreZ(i) - z;
          const d = ddx * ddx + ddz * ddz;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      }
      if (best >= 0) {
        out.x = this.centreX(best);
        out.z = this.centreZ(best);
        return true;
      }
    }
    return false;
  }

  /** True when every cell sampled along the segment is free. */
  lineFree(ax: number, az: number, bx: number, bz: number, allow = 0): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(len / (this.cell * 0.4)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      if (!this.open(this.index(ax + dx * t, az + dz * t), allow)) return false;
    }
    return true;
  }

  private push(i: number, key: number): void {
    let k = this.heapSize++;
    if (k >= this.heap.length) {
      this.heapSize--;
      return;
    }
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.heapKey[p] <= key) break;
      this.heap[k] = this.heap[p];
      this.heapKey[k] = this.heapKey[p];
      k = p;
    }
    this.heap[k] = i;
    this.heapKey[k] = key;
  }

  private pop(): number {
    const top = this.heap[0];
    const last = --this.heapSize;
    if (last > 0) {
      const i = this.heap[last];
      const key = this.heapKey[last];
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        if (l >= last) break;
        const r = l + 1;
        const c = r < last && this.heapKey[r] < this.heapKey[l] ? r : l;
        if (this.heapKey[c] >= key) break;
        this.heap[k] = this.heap[c];
        this.heapKey[k] = this.heapKey[c];
        k = c;
      }
      this.heap[k] = i;
      this.heapKey[k] = key;
    }
    return top;
  }

  /**
   * Waypoints from (sx, sz) to (gx, gz) as a flat [x0, z0, x1, z1, ...] list, start excluded, goal last.
   * `allow` lists the flags this walker may cross (the Chief may cross the dais). Falls back to a
   * straight line when no path exists, so a figure never freezes.
   */
  findPath(sx: number, sz: number, gx: number, gz: number, allow = 0): number[] {
    if (this.lineFree(sx, sz, gx, gz, allow)) return [gx, gz];
    const start: Point2 = { x: sx, z: sz };
    const goal: Point2 = { x: gx, z: gz };
    const startShifted = !this.isFree(sx, sz, allow);
    if (startShifted && !this.nearestFree(sx, sz, allow, start)) return [gx, gz];
    const goalShifted = !this.isFree(gx, gz, allow);
    if (goalShifted && !this.nearestFree(gx, gz, allow, goal)) return [gx, gz];

    const si = this.index(start.x, start.z);
    const gi = this.index(goal.x, goal.z);
    if (si < 0 || gi < 0) return [gx, gz];

    this.run = (this.run + 1) >>> 0 || 1;
    const run = this.run;
    this.heapSize = 0;
    const gcol = gi % this.cols;
    const grow = Math.floor(gi / this.cols);
    const h = (i: number) => {
      const dc = Math.abs((i % this.cols) - gcol);
      const dr = Math.abs(Math.floor(i / this.cols) - grow);
      return (Math.max(dc, dr) + (SQRT2 - 1) * Math.min(dc, dr)) * this.cell;
    };
    this.g[si] = 0;
    this.from[si] = -1;
    this.seen[si] = run;
    this.push(si, h(si));
    let found = false;
    while (this.heapSize > 0) {
      const cur = this.pop();
      if (this.done[cur] === run) continue;
      this.done[cur] = run;
      if (cur === gi) {
        found = true;
        break;
      }
      const col = cur % this.cols;
      const row = Math.floor(cur / this.cols);
      for (const [dc, dr, cost] of DIRS) {
        const nc = col + dc;
        const nr = row + dr;
        if (nc < 0 || nr < 0 || nc >= this.cols || nr >= this.rows) continue;
        const ni = nr * this.cols + nc;
        if (!this.open(ni, allow) || this.done[ni] === run) continue;
        if (dc !== 0 && dr !== 0) {
          // No corner cutting past an obstacle.
          if (!this.open(row * this.cols + nc, allow) || !this.open(nr * this.cols + col, allow)) continue;
        }
        const ng = this.g[cur] + cost * this.cell;
        if (this.seen[ni] === run && ng >= this.g[ni]) continue;
        this.seen[ni] = run;
        this.g[ni] = ng;
        this.from[ni] = cur;
        this.push(ni, ng + h(ni));
      }
    }
    if (!found) return [gx, gz];

    // Cells from goal back to start (exact start and goal points at the ends), then string-pull so
    // the walk is a few straight legs that each stay clear of obstacles.
    const cells: number[] = [];
    for (let i = gi; i !== -1; i = this.from[i]) cells.push(i);
    cells.reverse();
    const px: number[] = [start.x];
    const pz: number[] = [start.z];
    for (let c = 1; c < cells.length - 1; c++) {
      px.push(this.centreX(cells[c]));
      pz.push(this.centreZ(cells[c]));
    }
    px.push(goal.x);
    pz.push(goal.z);
    const pts: number[] = [];
    if (startShifted) pts.push(start.x, start.z);
    let k = 0;
    while (k < px.length - 1) {
      let far = k + 1;
      for (let j = px.length - 1; j > k + 1; j--) {
        if (this.lineFree(px[k], pz[k], px[j], pz[j], allow)) {
          far = j;
          break;
        }
      }
      pts.push(px[far], pz[far]);
      k = far;
    }
    if (goalShifted) pts.push(gx, gz);
    return pts;
  }
}
