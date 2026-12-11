import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout } from '../web/src/floor/layout.ts';
import type { FloorRuntime } from '../web/src/floor/runtime.ts';
import { HoloDirector, lookups } from '../web/src/floor/props/director.ts';
import { Holo, drawCallsFor } from '../web/src/floor/props/holos.ts';
import { HOLO_KINDS, HoloSchedule, MAX_HOLOGRAMS, holoKindFor, isWorkingAtDesk, type HoloKind } from '../web/src/floor/props/select.ts';
import { DROP_HEIGHT, TileField } from '../web/src/floor/props/tilefield.ts';
import { TILE, planWall, type WallTask } from '../web/src/floor/props/wallplan.ts';
import { resetAssets } from '../web/src/floor/assets.ts';

// ---------------------------------------------------------------- hologram selection

test('the built-in agents each get their own hologram, chosen by id', () => {
  const expected: Record<string, HoloKind> = {
    'chief-of-staff': 'chief',
    researcher: 'researcher',
    reviewer: 'reviewer',
    tester: 'tester',
    auditor: 'auditor',
    fixer: 'fixer',
    approvals: 'approvals',
    governance: 'governance',
    robustness: 'robustness',
    designer: 'designer',
    marketer: 'marketer',
    builder: 'cube',
  };
  for (const [id, kind] of Object.entries(expected)) assert.equal(holoKindFor({ id }), kind, id);
  // Twelve distinct job holograms, and the cube for everything else.
  assert.equal(new Set(Object.values(expected)).size, 12);
  assert.deepEqual([...HOLO_KINDS].sort(), Object.values(expected).sort());
});

test('the id wins over the icon, and the icon decides when the id says nothing', () => {
  assert.equal(holoKindFor({ id: 'reviewer', icon: 'wrench' }), 'reviewer');
  assert.equal(holoKindFor({ id: 'code-reviewer-2', icon: 'palette' }), 'reviewer');
  assert.equal(holoKindFor({ id: 'ops-bot', icon: 'wrench' }), 'fixer');
  assert.equal(holoKindFor({ id: 'ops-bot', icon: 'megaphone' }), 'marketer');
  assert.equal(holoKindFor({ id: 'ops-bot', icon: 'gauge' }), 'robustness');
  assert.equal(holoKindFor({ id: 'ops-bot', icon: 'compass' }), 'chief');
  assert.equal(holoKindFor({ id: 'ops-bot', icon: 'SHIELD-CHECK' }), 'auditor');
  assert.equal(holoKindFor({ id: 'ops-bot', icon: 'sparkles' }), 'cube');
  assert.equal(holoKindFor({ id: 'ops-bot' }), 'cube');
  assert.equal(holoKindFor({ id: '', icon: '' }), 'cube');
});

test('a hologram only shows while the figure is working at its desk', () => {
  assert.equal(isWorkingAtDesk({ state: 'working', arrived: true, goal: 'desk' }), true);
  assert.equal(isWorkingAtDesk({ state: 'working', arrived: false, goal: 'desk' }), false);
  assert.equal(isWorkingAtDesk({ state: 'working', arrived: true, goal: 'queue' }), false);
  assert.equal(isWorkingAtDesk({ state: 'queued', arrived: true, goal: 'beside' }), false);
  assert.equal(isWorkingAtDesk({ state: 'idle', arrived: true, goal: 'wander' }), false);
});

test('at most four holograms are visible, and the most recent workers win', () => {
  const s = new HoloSchedule();
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  // One agent starts working per second.
  const frame = (t: number, working: readonly string[]) => {
    s.begin();
    for (const id of ids) s.offer(id, working.includes(id), t);
    return [...s.commit(MAX_HOLOGRAMS)];
  };
  assert.deepEqual(frame(0, ['a']), ['a']);
  assert.deepEqual(frame(1, ['a', 'b']), ['b', 'a']);
  assert.deepEqual(frame(2, ['a', 'b', 'c']), ['c', 'b', 'a']);
  assert.deepEqual(frame(3, ['a', 'b', 'c', 'd']), ['d', 'c', 'b', 'a']);
  // A fifth worker bumps the oldest.
  assert.deepEqual(frame(4, ['a', 'b', 'c', 'd', 'e']), ['e', 'd', 'c', 'b']);
  assert.deepEqual(frame(5, ['a', 'b', 'c', 'd', 'e', 'f']), ['f', 'e', 'd', 'c']);
  // When the newest stops, the older ones come back.
  assert.deepEqual(frame(6, ['a', 'b', 'c', 'd', 'e']), ['e', 'd', 'c', 'b']);
  // An agent that stopped and starts again counts as new.
  assert.deepEqual(frame(7, ['a', 'b', 'c', 'd']), ['d', 'c', 'b', 'a']);
  assert.deepEqual(frame(8, ['a', 'c', 'd']), ['d', 'c', 'a']);
  assert.deepEqual(frame(9, ['a', 'b', 'c', 'd']), ['b', 'd', 'c', 'a']);
  for (let i = 0; i < 20; i++) assert.ok(frame(10 + i, ids).length <= MAX_HOLOGRAMS);
});

test('workers that start together are ordered by id, so the choice never flickers', () => {
  const s = new HoloSchedule();
  for (let i = 0; i < 3; i++) {
    s.begin();
    for (const id of ['d', 'a', 'c', 'b', 'e']) s.offer(id, true, 12);
    assert.deepEqual([...s.commit(4)], ['a', 'b', 'c', 'd']);
  }
});

// ---------------------------------------------------------------- the holograms themselves

test('every hologram kind builds within its draw-call budget and animates with finite numbers', () => {
  // three.js reports a failed geometry merge with console.warn and a silent fallback: treat any warning as a failure.
  const warnings: unknown[][] = [];
  const realWarn = console.warn;
  const realError = console.error;
  console.warn = (...a: unknown[]) => void warnings.push(a);
  console.error = (...a: unknown[]) => void warnings.push(a);
  try {
    buildEveryKind();
  } finally {
    console.warn = realWarn;
    console.error = realError;
  }
  assert.deepEqual(warnings, [], 'building holograms logged warnings');
  resetAssets();
});

function buildEveryKind(): void {
  for (const kind of HOLO_KINDS) {
    const calls = drawCallsFor(kind);
    assert.ok(calls >= 3 && calls <= 5, `${kind} costs ${calls} draw calls`);
    const h = new Holo(kind);
    h.setColor('#3C74B8');
    assert.equal(h.root.visible, false);
    for (const [level, t, calm] of [
      [0.4, 0.2, false],
      [1, 3.7, false],
      [1, 11.3, false],
      [1, 0, true],
      [0.6, 25.1, true],
    ] as const) {
      h.place(level, t, calm);
      assert.equal(h.root.visible, true);
      h.root.traverse((o) => {
        for (const v of [o.position.x, o.position.y, o.position.z, o.scale.x, o.scale.y, o.scale.z, o.rotation.x, o.rotation.y, o.rotation.z]) {
          assert.ok(Number.isFinite(v), `${kind}: ${o.type} has a non-finite transform`);
        }
        const geo = (o as { geometry?: { attributes: Record<string, unknown> } }).geometry;
        if (geo) assert.ok(geo.attributes.color, `${kind}: a part has no vertex colours (it would draw black)`);
        const im = o as { isInstancedMesh?: boolean; instanceMatrix?: { array: ArrayLike<number> } };
        if (im.isInstancedMesh && im.instanceMatrix) for (const v of Array.from(im.instanceMatrix.array)) assert.ok(Number.isFinite(v), `${kind}: bad instance matrix`);
      });
    }
    h.place(0, 1, false);
    assert.equal(h.root.visible, false, `${kind} hides at level 0`);
    h.dispose();
  }
}

interface FakeFig {
  id: string;
  state: string;
  arrived: boolean;
  goal: string;
}

function fakeRuntime(agentIds: string[], figs: FakeFig[]): { rt: FloorRuntime; sim: { t: number; figures: FakeFig[]; byId: Map<string, FakeFig> } } {
  const layout = computeLayout(agentIds.map((id) => ({ id, name: id, icon: 'sparkles' })));
  const sim = { t: 0, figures: figs, byId: new Map(figs.map((f) => [f.id, f])) };
  return { rt: { sim, layout } as unknown as FloorRuntime, sim };
}

test('the director shows at most four, hands slots on as holograms fade, and frees everything on dispose', () => {
  const ids = ['chief-of-staff', 'researcher', 'tester', 'fixer', 'auditor', 'designer'];
  const figs: FakeFig[] = ids.map((id) => ({ id, state: 'idle', arrived: true, goal: 'wander' }));
  const { rt, sim } = fakeRuntime(ids, figs);
  const looks = lookups(
    ids.map((id) => ({ id, icon: 'sparkles', color: '#EF6099' })),
    () => '#EF6099',
  );
  const director = new HoloDirector();
  const tick = (n = 1) => {
    for (let i = 0; i < n; i++) {
      sim.t += 1 / 60;
      director.update(rt, looks, 1 / 60, false);
    }
  };
  const start = (i: number) => {
    figs[i].state = 'working';
    figs[i].goal = 'desk';
    figs[i].arrived = true;
  };
  tick(10);
  assert.equal(director.count, 0);
  for (let i = 0; i < 4; i++) {
    start(i);
    tick(30);
  }
  assert.equal(director.count, 4);
  assert.equal(director.group.children.length, 4);
  // A fifth worker: the oldest fades and leaves first, the newcomer takes the freed slot, never five at once.
  start(4);
  let most = 0;
  for (let i = 0; i < 90; i++) {
    tick();
    most = Math.max(most, director.count);
  }
  assert.ok(most <= MAX_HOLOGRAMS, `most seen at once: ${most}`);
  assert.deepEqual(new Set(director.activeIds()), new Set(['researcher', 'tester', 'fixer', 'auditor']));
  // The agents that stopped fade out completely and return to the pool.
  for (const f of figs) f.state = 'idle';
  tick(60);
  assert.equal(director.count, 0);
  assert.equal(director.group.children.length, 0);
  // Reduced motion: the same holograms show, by opacity only.
  start(0);
  for (let i = 0; i < 30; i++) {
    sim.t += 1 / 60;
    director.update(rt, looks, 1 / 60, true);
  }
  assert.equal(director.count, 1);
  director.dispose();
  director.update(rt, looks, 1 / 60, false);
  assert.equal(director.group.children.length, 0);
  resetAssets();
});

// ---------------------------------------------------------------- the task wall

const STATUSES = ['Not Started', 'Waiting for resources', 'Waiting for approval', 'In Progress', 'Testing', 'On Hold', 'Completed'];

function makeTasks(n: number, statusOf: (i: number) => string = (i) => STATUSES[i % STATUSES.length]): WallTask[] {
  return Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, status: statusOf(i) }));
}

test('the wall plan keeps every open tile on the board and never past the platform', () => {
  const MAX = 17;
  for (const n of [0, 1, 2, 5, 17, 40, 120, 300, 600]) {
    const tasks = makeTasks(n);
    const plan = planWall(tasks, MAX);
    const open = tasks.filter((t) => t.status !== 'Completed');
    assert.ok(plan.width <= MAX + 1e-9, `n=${n} width ${plan.width}`);
    assert.ok(plan.width >= 6 - 1e-9);
    const seen = new Set<string>();
    for (const tile of plan.tiles) {
      assert.ok(!seen.has(tile.id), 'a task appears once');
      seen.add(tile.id);
      assert.ok(tile.x - TILE / 2 >= -plan.width / 2 - 1e-9 && tile.x + TILE / 2 <= plan.width / 2 + 1e-9, `n=${n} tile x ${tile.x} outside the board`);
      assert.ok(tile.y - TILE / 2 >= 0 && tile.y + TILE / 2 <= plan.height, `n=${n} tile y ${tile.y} outside the board`);
    }
    // Everything fits up to 300 open tasks (past that the first tiles of each column are kept).
    if (open.length <= 300) assert.equal(plan.tiles.length, open.length, `n=${n}`);
    else assert.ok(plan.tiles.length > 250 && plan.tiles.length <= open.length);
    // No two tiles share a slot.
    const slots = new Set(plan.tiles.map((t) => `${t.x.toFixed(3)},${t.y.toFixed(3)}`));
    assert.equal(slots.size, plan.tiles.length);
    // Every bar sits under tiles of its column.
    for (const bar of plan.bars) assert.ok(Math.abs(bar.x) <= plan.width / 2);
    assert.equal(plan.tiles.some((t) => t.status === 'Completed'), false);
  }
});

test('the wall plan groups columns by status order and keeps unknown statuses', () => {
  const tasks: WallTask[] = [
    { id: 'a', title: 'A', status: 'In Progress' },
    { id: 'b', title: 'B', status: 'Not Started' },
    { id: 'c', title: 'C', status: 'Mystery' },
    { id: 'd', title: 'D', status: 'Not Started' },
    { id: 'e', title: 'E', status: 'Completed' },
  ];
  const plan = planWall(tasks, 17);
  const groupsInOrder = plan.tiles.map((t) => t.group);
  assert.deepEqual(groupsInOrder, ['Not Started', 'Not Started', 'In Progress', 'Mystery']);
  assert.equal(plan.bars.length, 3);
  // The block is centred on the board.
  const xs = plan.tiles.map((t) => t.x);
  assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2) < 0.6);
});

// ---------------------------------------------------------------- tile motion

function run(field: TileField, seconds: number, animate = true, onImpact: (x: number, y: number) => void = () => undefined): void {
  for (let t = 0; t < seconds; t += 1 / 60) field.step(1 / 60, animate, onImpact);
}

test('tiles snap into place on load, drop in when the task was created just now, and settle on their slot', () => {
  const field = new TileField();
  const first = planWall(makeTasks(6, () => 'Not Started'), 17);
  field.sync(first.tiles, true, 64);
  for (const e of field.entries) {
    assert.equal(e.mode, 'live');
    assert.equal(e.x, e.tx);
    assert.equal(e.y, e.ty);
  }
  // A new task arrives after its creation event: the tile drops from above.
  field.markCreated('fresh', true);
  const tasks = [...makeTasks(6, () => 'Not Started'), { id: 'fresh', title: 'Fresh', status: 'In Progress' }];
  const next = planWall(tasks, 17);
  field.sync(next.tiles, true, 64);
  const fresh = field.entries.find((e) => e.id === 'fresh');
  assert.ok(fresh);
  assert.equal(fresh.mode, 'drop');
  assert.ok(fresh.y > fresh.ty + DROP_HEIGHT - 1e-9);
  assert.ok(fresh.scale < 1);
  let impacts = 0;
  let impactX = NaN;
  run(field, 2, true, (x) => {
    impacts++;
    impactX = x;
  });
  assert.equal(impacts, 1, 'one ripple per drop');
  assert.ok(Math.abs(impactX - fresh.tx) < 0.5);
  assert.equal(fresh.mode, 'live');
  assert.equal(fresh.y, fresh.ty);
  assert.equal(fresh.scale, 1);
});

test('a creation event that arrives just after the tile was planned still makes it drop; a late one does not', () => {
  const field = new TileField();
  field.sync(planWall(makeTasks(2, () => 'Not Started'), 17).tiles, true, 64);
  const tasks = [...makeTasks(2, () => 'Not Started'), { id: 'x', title: 'X', status: 'Not Started' }];
  field.sync(planWall(tasks, 17).tiles, true, 64);
  assert.equal(field.entries.find((e) => e.id === 'x')?.mode, 'live', 'no event yet: it snapped in');
  field.markCreated('x', true);
  assert.equal(field.entries.find((e) => e.id === 'x')?.mode, 'drop');
  // Much later, an event for a tile that has long been on the wall changes nothing.
  run(field, 3);
  field.markCreated('x', true);
  assert.equal(field.entries.find((e) => e.id === 'x')?.mode, 'live');
});

test('a tile whose status changed slides to its new column and every tile ends on a slot', () => {
  const field = new TileField();
  const tasks = makeTasks(12, () => 'Not Started');
  field.sync(planWall(tasks, 17).tiles, true, 64);
  const moved = tasks.map((t, i) => (i === 3 ? { ...t, status: 'Testing' } : t));
  const plan = planWall(moved, 17);
  field.sync(plan.tiles, true, 64);
  const e = field.entries.find((x) => x.id === 't3');
  assert.ok(e);
  assert.equal(e.group, 'Testing');
  const startX = e.x;
  assert.notEqual(startX, e.tx, 'it has somewhere to go');
  field.step(1 / 60, true, () => undefined);
  assert.ok(Math.abs(e.x - e.tx) < Math.abs(startX - e.tx), 'it moves toward the slot');
  assert.ok(Math.abs(e.x - startX) > 0, 'and does not jump');
  run(field, 2);
  for (const slot of plan.tiles) {
    const entry = field.entries.find((x) => x.id === slot.id);
    assert.ok(entry, slot.id);
    assert.ok(Math.abs(entry.x - slot.x) < 1e-3 && Math.abs(entry.y - slot.y) < 1e-3, `${slot.id} rests on its slot`);
  }
  assert.equal(field.liveCount(), plan.tiles.length);
});

test('a removed tile shrinks away and its entry is freed', () => {
  const field = new TileField();
  const tasks = makeTasks(8, () => 'In Progress');
  field.sync(planWall(tasks, 17).tiles, true, 64);
  field.sync(planWall(tasks.slice(1), 17).tiles, true, 64);
  const gone = field.entries.find((e) => e.id === 't0');
  assert.equal(gone?.mode, 'gone');
  assert.equal(field.liveCount(), 7);
  field.step(1 / 30, true, () => undefined);
  assert.ok(gone && gone.scale < 1);
  run(field, 1.5);
  assert.equal(field.entries.find((e) => e.id === 't0'), undefined);
  assert.equal(field.entries.length, 7);
});

test('reduced motion snaps every tile to its slot with nothing left shrinking or dropping', () => {
  const field = new TileField();
  const tasks = makeTasks(10, () => 'Not Started');
  field.sync(planWall(tasks, 17).tiles, false, 64);
  field.markCreated('n', false);
  const next = [...tasks.slice(2), { id: 'n', title: 'N', status: 'Testing' }];
  const plan = planWall(next, 17);
  field.sync(plan.tiles, false, 64);
  assert.equal(field.entries.length, plan.tiles.length, 'removed tiles vanish at once');
  field.step(1 / 60, false, () => assert.fail('no ripple under reduced motion'));
  for (const slot of plan.tiles) {
    const e = field.entries.find((x) => x.id === slot.id);
    assert.ok(e && e.x === slot.x && e.y === slot.y && e.scale === 1 && e.mode === 'live');
  }
});

test('shrinking ghosts never push the entries past the instance capacity', () => {
  const field = new TileField();
  const tasks = makeTasks(40, () => 'Not Started');
  field.sync(planWall(tasks, 17).tiles, true, 64);
  field.sync(planWall([], 17).tiles, true, 64);
  assert.equal(field.entries.length, 40);
  const again = makeTasks(60, () => 'Testing').map((t) => ({ ...t, id: `n${t.id}` }));
  field.sync(planWall(again, 17).tiles, true, 64);
  assert.ok(field.entries.length <= 64, `entries ${field.entries.length}`);
  assert.equal(field.liveCount(), 60);
});

// ---------------------------------------------------------------- creation marks use wall time

test('a creation mark expires on the wall clock, so a tile planned long after the event never drops (corr-8)', () => {
  let wall = 1_000;
  const field = new TileField(() => wall);
  field.sync(planWall(makeTasks(2, () => 'Not Started'), 17).tiles, true, 64);
  // The event fires, but the floor is not drawing: field time does not move.
  field.markCreated('late', true);
  wall += 60 * 60 * 1000; // an hour later the floor is scrolled back into view
  const tasks = [...makeTasks(2, () => 'Not Started'), { id: 'late', title: 'Late', status: 'In Progress' }];
  field.sync(planWall(tasks, 17).tiles, true, 64);
  const e = field.entries.find((x) => x.id === 'late');
  assert.ok(e);
  assert.equal(e.mode, 'live', 'the stale mark lapsed: the tile snaps in, no replayed drop');
});

test('a creation mark still counts inside its eight seconds of wall time', () => {
  let wall = 5_000;
  const field = new TileField(() => wall);
  field.sync(planWall(makeTasks(2, () => 'Not Started'), 17).tiles, true, 64);
  field.markCreated('soon', true);
  wall += 7_500;
  const tasks = [...makeTasks(2, () => 'Not Started'), { id: 'soon', title: 'Soon', status: 'In Progress' }];
  field.sync(planWall(tasks, 17).tiles, true, 64);
  assert.equal(field.entries.find((x) => x.id === 'soon')?.mode, 'drop');
});

test('marks for tasks that never reach the plan are swept once they lapse', () => {
  let wall = 0;
  const field = new TileField(() => wall);
  field.markCreated('ghost', true);
  wall += 9_000;
  field.sync(planWall(makeTasks(1, () => 'Not Started'), 17).tiles, true, 64);
  // If the ghost task shows up now it must not drop.
  const tasks = [...makeTasks(1, () => 'Not Started'), { id: 'ghost', title: 'Ghost', status: 'In Progress' }];
  field.sync(planWall(tasks, 17).tiles, true, 64);
  assert.equal(field.entries.find((x) => x.id === 'ghost')?.mode, 'live');
});

test('the wall orders its columns by the person status list, not the defaults', () => {
  const mine = [
    { id: 'z', label: 'Zeta', role: 'todo' as const },
    { id: 'a', label: 'Alpha', role: 'active' as const },
    { id: 'd', label: 'Shipped', role: 'done' as const },
  ];
  const tasks: WallTask[] = [
    { id: '1', title: 'one', status: 'Alpha' },
    { id: '2', title: 'two', status: 'Zeta' },
  ];
  const plan = planWall(tasks, 17, mine);
  assert.deepEqual(plan.bars.map((b) => b.group), ['Zeta', 'Alpha']);
});
