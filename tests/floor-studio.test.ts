// Dashed Studio floor: the home framing for 1.6:1 and ultrawide canvases, the pixel
// budget, session orbs and pill text, and the pill stacker that keeps labels from overlapping.
// Pure: no DOM, no WebGL (projection uses a three.js camera, which needs neither).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { budgetDpr, CAMERA_FAR, CAMERA_FOV, CAMERA_NEAR, cameraPosition, homeView, PIXEL_BUDGET, PLATFORM, ROOM, TARGET_Y, WALK, WALL, zoomAt } from '../web/src/floor/layout.ts';
import { labelFontPx, makePill, PillStacker, PillStore, pillsOverlap, type Pill, type PillItem } from '../web/src/floor/labels.ts';
import { RIG } from '../web/src/floor/rig.ts';
import { MAX_SATELLITES, pillText, sameSessions, satellitesFor, sessionCount, sessionWords } from '../web/src/floor/sessions.ts';
import { FIG_SCALE } from '../web/src/floor/steering.ts';
import type { FigureSession } from '../shared/figure.ts';

// ---------------------------------------------------------------- home framing

/** A camera set up exactly as CameraRig sets the home view for a canvas of w x h CSS pixels. */
function homeCamera(w: number, h: number): PerspectiveCamera {
  const v = homeView(w, h);
  const cam = new PerspectiveCamera(CAMERA_FOV, w / h, CAMERA_NEAR, CAMERA_FAR);
  cam.position.set(...cameraPosition(v));
  cam.lookAt(new Vector3(v.tx, TARGET_Y, v.tz));
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  return cam;
}

function toScreen(cam: PerspectiveCamera, w: number, h: number, x: number, y: number, z: number): { x: number; y: number } {
  const p = new Vector3(x, y, z).project(cam);
  return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h };
}

/** Screen height in CSS pixels of a figure standing at the origin. */
function figurePx(w: number, h: number): number {
  const cam = homeCamera(w, h);
  const feet = toScreen(cam, w, h, 0, 0, 0);
  const head = toScreen(cam, w, h, 0, RIG.height * FIG_SCALE, 0);
  return feet.y - head.y;
}

/** Fraction of the canvas width and height covered by the slab's projected top. */
function slabCoverage(w: number, h: number): { fw: number; fh: number } {
  const cam = homeCamera(w, h);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const sx of [-1, 1])
    for (const sz of [-1, 1])
      for (const y of [0, -PLATFORM.h]) {
        const p = toScreen(cam, w, h, (sx * PLATFORM.w) / 2, y, (sz * PLATFORM.d) / 2);
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
      }
  return { fw: (Math.min(w, x1) - Math.max(0, x0)) / w, fh: (Math.min(h, y1) - Math.max(0, y0)) / h };
}

/** Every point that must stay in frame: the walkable corners at floor and head height, the task wall and window wall tops. */
function contentInFrame(w: number, h: number): boolean {
  const cam = homeCamera(w, h);
  const pts: [number, number, number][] = [];
  for (const x of [WALK.minX, WALK.maxX]) for (const z of [WALK.minZ, WALK.maxZ]) pts.push([x, 0, z], [x, 2.0, z]);
  pts.push([-WALL.maxWidth / 2, 2.6, WALL.z], [WALL.maxWidth / 2, 2.6, WALL.z]);
  pts.push([ROOM.leftX, ROOM.wallH, ROOM.backZ], [-ROOM.leftX, ROOM.wallH, ROOM.backZ], [ROOM.leftX, ROOM.wallH, -ROOM.backZ]);
  return pts.every(([x, y, z]) => {
    const p = toScreen(cam, w, h, x, y, z);
    return p.x >= -1 && p.x <= w + 1 && p.y >= -1 && p.y <= h + 1;
  });
}

const SIZES: [number, number][] = [
  [1600, 980], // 1.6:1
  [3840, 1080], // The owner's ultrawide, full width
  [3840, 1200],
  [2600, 740], // 3.5:1 stage
  [1100, 680],
  [900, 560],
];

test('home view: every desk, head and the task wall stay in frame at 1.6:1 and 3.5:1', () => {
  for (const [w, h] of SIZES) assert.ok(contentInFrame(w, h), `${w} x ${h}`);
});

test('home view: the platform fills most of the canvas', () => {
  for (const [w, h] of SIZES) {
    const c = slabCoverage(w, h);
    // The set is about 1.6 to 2 wide for 1 high, so it fills the height and as much width as its shape allows.
    assert.ok(c.fh > 0.8, `${w} x ${h}: covers ${(c.fh * 100).toFixed(0)}% of the height`);
    const aspect = w / h;
    assert.ok(c.fw > (aspect < 2 ? 0.85 : 0.5), `${w} x ${h}: covers ${(c.fw * 100).toFixed(0)}% of the width`);
  }
});

test('home view: ultrawide canvases turn toward the front and frame wider than 1.6:1', () => {
  const classic = homeView(1600, 1000);
  const wide = homeView(3500, 1000);
  assert.ok(Math.abs((classic.az * 180) / Math.PI - 45) < 0.01, 'the classic 45 degree view at 1.6:1');
  assert.ok(wide.az < classic.az - 0.2, 'ultrawide turns toward the front');
  assert.ok(wide.polar > classic.polar, 'and sits a little lower');
  assert.ok(wide.polar < (64 * Math.PI) / 180, 'inside the control limits');
});

test('home view: figures are at least 40 px tall on a 3840 px wide stage and bigger than the city era', () => {
  for (const [w, h] of [
    [3840, 1080],
    [3840, 600],
    [3840, 480],
    [2600, 740],
    [1600, 980],
  ] as [number, number][]) {
    const px = figurePx(w, h);
    assert.ok(px >= 40, `${w} x ${h}: figure ${px.toFixed(1)} px`);
  }
  // The city era: 1.2 m figures at zoom 44 (900 x 560 fit about 35) were about 30 px.
  assert.ok(figurePx(900, 560) > 38, `900 x 560: ${figurePx(900, 560).toFixed(1)} px`);
});

test('home view: zero or missing sizes fall back to the old home direction', () => {
  const v = homeView(0, 0);
  assert.equal(v.zoom, 44);
  assert.equal(v.tx, 0);
  assert.ok(Math.abs((v.az * 180) / Math.PI - 45) < 0.01);
});

test('home view: the zoom is the pixels per metre at the target of the perspective camera', () => {
  for (const [w, h] of SIZES) {
    const v = homeView(w, h);
    assert.ok(Math.abs(zoomAt(v.distance, h) - v.zoom) < 1e-9);
    // A metre-long stick lying across the view at the target measures v.zoom pixels on screen.
    const cam = homeCamera(w, h);
    const right = new Vector3(Math.cos(v.az), 0, -Math.sin(v.az)).multiplyScalar(0.5);
    const a = toScreen(cam, w, h, v.tx - right.x, TARGET_Y, v.tz - right.z);
    const b = toScreen(cam, w, h, v.tx + right.x, TARGET_Y, v.tz + right.z);
    assert.ok(Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - v.zoom) < v.zoom * 0.01, `${w} x ${h}`);
  }
});

// ---------------------------------------------------------------- pixel budget

test('pixel budget: 3840 x 1200 at DPR 1 renders at full resolution', () => {
  assert.equal(budgetDpr(3840, 1200, 1), 1);
  assert.ok(3840 * 1200 <= PIXEL_BUDGET);
});

test('pixel budget: a high-DPI or very large canvas is capped near six million pixels', () => {
  for (const [w, h, d] of [
    [3840, 1200, 1.5],
    [1600, 900, 2],
    [3840, 2160, 1],
    [2560, 1440, 2],
  ] as [number, number, number][]) {
    const dpr = budgetDpr(w, h, d);
    assert.ok(dpr <= d, `${w} x ${h} @ ${d}: ${dpr}`);
    assert.ok(w * dpr * h * dpr <= PIXEL_BUDGET * 1.001, `${w} x ${h} @ ${d}: ${(w * dpr * h * dpr) / 1e6}M`);
  }
  assert.equal(budgetDpr(1200, 700, 2), 2, 'a small canvas keeps the screen ratio');
  assert.equal(budgetDpr(3840, 2160, 3), 0.85, 'rounded down to 0.05 steps (0.8505 by area)');
  assert.equal(budgetDpr(8000, 8000, 1), 0.75, 'never below 0.75');
});

// ---------------------------------------------------------------- sessions

const session = (runId: string, state: FigureSession['state'], keepWorking = false): FigureSession => ({ runId, state, keepWorking });

test('sessions: one orb per extra session, the first session is the figure itself', () => {
  assert.deepEqual(satellitesFor([]), []);
  assert.deepEqual(satellitesFor([session('a', 'working')]), []);
  const orbs = satellitesFor([session('a', 'needs_you'), session('b', 'needs_you'), session('c', 'working'), session('d', 'queued'), session('e', 'resting', true), session('f', 'parked')]);
  assert.deepEqual(orbs, [
    { tone: 'needs', still: false },
    { tone: 'agent', still: false },
    { tone: 'soft', still: false },
    { tone: 'agent', still: true },
    { tone: 'parked', still: true },
  ]);
});

test('sessions: at most five orbs, however many sessions', () => {
  const many = Array.from({ length: 12 }, (_, i) => session(`r${i}`, 'working'));
  assert.equal(satellitesFor(many).length, MAX_SATELLITES);
  assert.equal(sessionCount({ sessions: many }), 12, 'the label still counts all of them');
});

test('sessions: label and screen-reader words', () => {
  assert.equal(pillText('Researcher', 0), 'Researcher');
  assert.equal(pillText('Researcher', 1), 'Researcher');
  assert.equal(pillText('Researcher', 3), 'Researcher · 3');
  assert.equal(sessionWords('Researcher', 3), 'Researcher, 3 sessions');
  assert.equal(sessionWords('Researcher', 1), undefined);
  assert.equal(sessionCount(undefined), 0);
  assert.equal(sessionCount({ sessions: undefined as unknown as FigureSession[] }), 0, 'an older view without the list');
});

test('sessions: equality notices a changed state, count or keep-working flag', () => {
  const a = [session('a', 'working'), session('b', 'resting', true)];
  assert.ok(sameSessions(a, [session('a', 'working'), session('b', 'resting', true)]));
  assert.ok(!sameSessions(a, [session('a', 'working')]));
  assert.ok(!sameSessions(a, [session('a', 'needs_you'), session('b', 'resting', true)]));
  assert.ok(!sameSessions(a, [session('a', 'working'), session('b', 'resting', false)]));
  assert.ok(sameSessions(undefined, []));
});

// ---------------------------------------------------------------- pills

function pill(x: number, y: number, w: number, h: number, dir: -1 | 1, priority: number): Pill {
  return { ...makePill(), x, y, w, h, dir, priority, want: true };
}

function anyOverlap(pills: Pill[]): string | undefined {
  for (let i = 0; i < pills.length; i++)
    for (let j = i + 1; j < pills.length; j++) {
      const a = pills[i];
      const b = pills[j];
      if (a.shown && b.shown && pillsOverlap(a, b)) return `${i} and ${j}`;
    }
  return undefined;
}

test('pills: the overlap check catches a planted overlap (so a pass means something)', () => {
  const a = { ...pill(100, 100, 80, 24, -1, 0), left: 60, top: 76, shown: true };
  const b = { ...pill(110, 100, 80, 24, -1, 0), left: 70, top: 80, shown: true };
  assert.equal(anyOverlap([a, b]), '0 and 1');
});

test('pills: a crowd of labels at the same spot is stacked with no overlap', () => {
  const stacker = new PillStacker();
  const pills = Array.from({ length: 6 }, (_, i) => pill(400 + i * 6, 300, 110, 26, -1, i % 3));
  stacker.place(pills, pills.length, 1600, 900);
  assert.equal(anyOverlap(pills), undefined);
  assert.ok(pills.filter((p) => p.shown).length >= 3, 'stacks rather than hiding');
  // The first by priority keeps its anchor.
  const first = pills[0];
  assert.equal(first.top, 300 - 26);
});

test('pills: plates move down, labels move up, and nothing overlaps on a random floor', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const stacker = new PillStacker();
  for (let round = 0; round < 50; round++) {
    const pills = Array.from({ length: 40 }, () => pill(rnd() * 1600, rnd() * 900, 60 + rnd() * 120, 24, rnd() < 0.5 ? -1 : 1, Math.floor(rnd() * 5)));
    stacker.place(pills, pills.length, 1600, 900);
    assert.equal(anyOverlap(pills), undefined, `round ${round}`);
    for (const p of pills) {
      if (!p.shown) continue;
      const start = p.dir < 0 ? p.y - p.h : p.y;
      assert.ok(p.dir < 0 ? p.top <= start : p.top >= start, 'pushed only away from the anchor');
    }
  }
});

test('pills: off-canvas anchors and unwanted pills are hidden', () => {
  const stacker = new PillStacker();
  const pills = [pill(-500, 100, 80, 24, -1, 0), pill(100, 100, 80, 24, -1, 0)];
  pills[1].want = false;
  stacker.place(pills, 2, 1600, 900);
  assert.equal(pills[0].shown, false);
  assert.equal(pills[1].shown, false);
});

test('pills: text is 12 to 13 px at 1600 px and grows on the ultrawide', () => {
  const at1600 = labelFontPx(1600);
  assert.ok(at1600 >= 12 && at1600 <= 13, `${at1600}`);
  assert.ok(labelFontPx(900) >= 12, 'never smaller than 12 px');
  assert.ok(labelFontPx(3840) >= 15, `${labelFontPx(3840)} at 3840`);
  assert.ok(labelFontPx(10000) <= 17);
});

test('pills: the store only notifies when the list really changes', () => {
  const store = new PillStore();
  let n = 0;
  const off = store.subscribe(() => n++);
  const item = (text: string): PillItem => ({ key: 'plate:a', agentId: 'a', kind: 'plate', text, count: 1, needs: false });
  store.set([item('A')]);
  store.set([item('A')]);
  assert.equal(n, 1);
  store.set([item('B')]);
  assert.equal(n, 2);
  off();
  store.set([item('C')]);
  assert.equal(n, 2);
});
