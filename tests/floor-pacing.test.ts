// Frame pacing (tick counting at the measured refresh rate), the reconnect baseline, the busy signal and the quiet window for replayed handovers
// (review ids perf-1, corr-11). Pure: no DOM, no WebGL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout } from '../web/src/floor/layout.ts';
import { FloorSim, FramePacer, busyStride, idleStride, isQuietHandover, RECONNECT_QUIET_MS } from '../web/src/floor/steering.ts';

// ---------------------------------------------------------------- tick-counting pacer
//
// Simulated rAF timestamps: tick i of a display at `hz` arrives at i * period (+ optional jitter). The
// pacer must draw whole, even numbers of ticks apart, so the result is the list of gaps (in ticks)
// between drawn frames once the refresh estimate has settled.

/** Deterministic, evenly spread jitter in [-amp, +amp] ms for tick i (a sine hash, so no pattern). */
function jitter(i: number, amp: number): number {
  if (amp === 0) return 0;
  const h = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return ((h - Math.floor(h)) * 2 - 1) * amp;
}

interface Run {
  pacer: FramePacer;
  /** Tick index of every drawn frame. */
  drawn: number[];
}

/** Feed `ticks` display ticks starting at tick `from`; `skip` lists tick indexes the browser dropped. */
function feed(run: Run, hz: number, from: number, ticks: number, busy: (i: number) => boolean, opts: { jitter?: number; skip?: Set<number>; t0?: number } = {}): void {
  const period = 1000 / hz;
  for (let i = from; i < from + ticks; i++) {
    if (opts.skip?.has(i)) continue;
    const ts = (opts.t0 ?? 0) + i * period + jitter(i, opts.jitter ?? 0);
    if (run.pacer.due(ts, busy(i))) run.drawn.push(i);
  }
}

function gaps(drawn: number[], afterTick = 0): number[] {
  const out: number[] = [];
  for (let k = 1; k < drawn.length; k++) if (drawn[k - 1] >= afterTick) out.push(drawn[k] - drawn[k - 1]);
  return out;
}

/** Every gap between drawn frames, once the estimate has settled (after the first 40 ticks). */
function steadyGaps(hz: number, busy: boolean, jitterMs = 0): number[] {
  const run: Run = { pacer: new FramePacer(), drawn: [] };
  feed(run, hz, 0, 400, () => busy, { jitter: jitterMs });
  return gaps(run.drawn, 40);
}

function allEqual(list: number[], value: number): boolean {
  return list.length > 0 && list.every((g) => g === value);
}

test('pacing: 99 Hz draws every tick while busy and every 3rd tick (33 fps) while still', () => {
  const busy = steadyGaps(99, true);
  const idle = steadyGaps(99, false);
  assert.ok(allEqual(busy, 1), `busy gaps ${[...new Set(busy)]}`);
  assert.ok(allEqual(idle, 3), `idle gaps ${[...new Set(idle)]}`);
});

test('pacing: 60 Hz busy every tick, still every 2nd', () => {
  assert.ok(allEqual(steadyGaps(60, true), 1));
  assert.ok(allEqual(steadyGaps(60, false), 2));
});

test('pacing: 120 Hz busy every tick, still every 4th', () => {
  assert.ok(allEqual(steadyGaps(120, true), 1));
  assert.ok(allEqual(steadyGaps(120, false), 4));
});

test('pacing: 144 Hz busy every 2nd tick (72 fps), still every 5th (28.8 fps)', () => {
  assert.ok(allEqual(steadyGaps(144, true), 2));
  assert.ok(allEqual(steadyGaps(144, false), 5));
});

test('pacing: 165 Hz busy every 2nd tick (82.5 fps)', () => {
  assert.ok(allEqual(steadyGaps(165, true), 2));
});

test('pacing: 240 Hz busy every 3rd tick (80 fps)', () => {
  assert.ok(allEqual(steadyGaps(240, true), 3));
  assert.equal(busyStride(240), 3);
});

test('pacing: strides never exceed 125 fps busy and stay near 30 fps still at common refresh rates', () => {
  for (const hz of [30, 48, 50, 60, 75, 90, 99, 100, 120, 144, 165, 180, 240, 360]) {
    const busyFps = hz / busyStride(hz);
    const idleFps = hz / idleStride(hz);
    assert.ok(busyFps <= 125, `${hz} Hz busy ${busyFps}`);
    assert.ok(hz <= 125 ? busyFps === hz : busyFps >= 60 && busyFps <= 90, `${hz} Hz busy ${busyFps}`);
    assert.ok(idleFps >= 24 && idleFps <= 40, `${hz} Hz idle ${idleFps}`);
  }
});

test('pacing: 0.6 ms of timestamp jitter keeps every gap a single value', () => {
  for (const hz of [60, 99, 120, 144, 240]) {
    const busy = steadyGaps(hz, true, 0.6);
    const idle = steadyGaps(hz, false, 0.6);
    assert.equal(new Set(busy).size, 1, `${hz} Hz busy gaps ${[...new Set(busy)]}`);
    assert.equal(new Set(idle).size, 1, `${hz} Hz idle gaps ${[...new Set(idle)]}`);
  }
});

test('pacing: the refresh estimate settles on the display rate', () => {
  const run: Run = { pacer: new FramePacer(), drawn: [] };
  feed(run, 99, 0, 60, () => true, { jitter: 0.6 });
  assert.ok(Math.abs(run.pacer.refreshHz() - 99) < 1.5, `estimate ${run.pacer.refreshHz()}`);
});

test('pacing: busy then still switches from every tick to every 3rd tick at 99 Hz', () => {
  const run: Run = { pacer: new FramePacer(), drawn: [] };
  feed(run, 99, 0, 200, (i) => i < 100);
  const busy = run.drawn.filter((i) => i >= 40 && i < 100);
  assert.ok(allEqual(gaps(busy), 1), 'busy part draws every tick');
  const still = run.drawn.filter((i) => i >= 99);
  assert.ok(allEqual(gaps(still), 3), `still part gaps ${gaps(still)}`);
});

test('pacing: a 2 second stall draws once, then the normal stride with no burst', () => {
  const run: Run = { pacer: new FramePacer(), drawn: [] };
  feed(run, 99, 0, 100, () => false);
  const before = run.drawn.length;
  // The page stalls for two seconds: the next tick arrives 2 s after the last one.
  const stallTicks = Math.round(2000 / (1000 / 99));
  feed(run, 99, 100 + stallTicks, 60, () => false);
  const after = run.drawn.slice(before);
  assert.equal(after[0], 100 + stallTicks, 'the first tick after the stall draws');
  assert.ok(allEqual(gaps(after), 3), `after the stall gaps ${gaps(after)}`);
  assert.ok(Math.abs(run.pacer.refreshHz() - 99) < 1.5, 'the stall is not taken for a refresh period');
});

test('pacing: a refresh change from 99 to 60 Hz is re-learned', () => {
  const run: Run = { pacer: new FramePacer(), drawn: [] };
  feed(run, 99, 0, 200, () => false);
  assert.ok(Math.abs(run.pacer.refreshHz() - 99) < 1.5);
  // Same pacer, the display now refreshes at 60 Hz (a monitor or power-mode change).
  const t0 = 200 * (1000 / 99);
  const sixty: Run = { pacer: run.pacer, drawn: [] };
  feed(sixty, 60, 0, 200, () => false, { t0 });
  assert.ok(Math.abs(run.pacer.refreshHz() - 60) < 1, `estimate ${run.pacer.refreshHz()}`);
  assert.ok(allEqual(gaps(sixty.drawn, 60), 2), `60 Hz still gaps ${gaps(sixty.drawn, 60)}`);
});

test('pacing: one dropped vsync does not cause a double draw', () => {
  for (const busy of [true, false]) {
    const run: Run = { pacer: new FramePacer(), drawn: [] };
    feed(run, 99, 0, 300, () => busy, { skip: new Set([101, 152, 203]) });
    const g = gaps(run.drawn, 40);
    const stride = busy ? 1 : 3;
    assert.ok(g.every((x) => x >= stride), `${busy ? 'busy' : 'still'} gaps ${[...new Set(g)]}`);
    // A drop only ever stretches one gap by the missing tick; it never shortens the next one.
    assert.ok(g.every((x) => x <= stride + 1), `${busy ? 'busy' : 'still'} gaps ${[...new Set(g)]}`);
  }
});

test('pacing: reset makes the next tick draw at once and keeps the refresh estimate', () => {
  const run: Run = { pacer: new FramePacer(), drawn: [] };
  feed(run, 99, 0, 100, () => false);
  const hz = run.pacer.refreshHz();
  run.pacer.reset();
  assert.equal(run.pacer.due(100 * (1000 / 99) + 5, false), true, 'first tick after a reset draws');
  assert.equal(run.pacer.refreshHz(), hz, 'the estimate survives the reset');
  assert.equal(run.pacer.due(101 * (1000 / 99) + 5, false), false, 'and the stride applies again');
});

test('pacing: a fresh pacer draws its very first tick', () => {
  const pacer = new FramePacer();
  assert.equal(pacer.due(1234, false), true);
  assert.ok(Math.abs(pacer.refreshHz() - 60) < 1e-6, 'assumes 60 Hz until it has measured');
});

// ---------------------------------------------------------------- reconnect baseline

const agents = [
  { id: 'chief-of-staff', name: 'Chief of Staff', icon: 'crown' },
  { id: 'researcher', name: 'Researcher', icon: 'bot' },
  { id: 'fixer', name: 'Fixer', icon: 'bot' },
];
const sa = agents.map((a) => ({ id: a.id, color: '#2B94BB' }));
type V = { agentId: string; state: 'idle' | 'working' | 'done' | 'error'; runId?: string; label?: string; since?: string };
const idle = (id: string): V => ({ agentId: id, state: 'idle' });
const view = (id: string, state: 'working' | 'done' | 'error'): V => ({ agentId: id, state, runId: `r-${id}`, label: state, since: '2026-11-17T01:00:00Z' });

function makeSim(): FloorSim {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sim = new FloorSim(computeLayout(agents), rnd);
  sim.sync(sa, new Map(agents.map((a) => [a.id, idle(a.id)])) as never);
  return sim;
}

function working(sim: FloorSim): Map<string, V> {
  const v = new Map<string, V>(agents.map((a) => [a.id, idle(a.id)]));
  v.set('researcher', view('researcher', 'working'));
  v.set('fixer', view('fixer', 'working'));
  sim.sync(sa, v as never);
  for (let i = 0; i < 60 * 25; i++) sim.update(1 / 60);
  return v;
}

test('baseline sync: an agent that finished while the client was away does not cheer on arrival', () => {
  const sim = makeSim();
  const v = working(sim);
  v.set('researcher', view('researcher', 'done'));
  sim.sync(sa, v as never, true);
  const f = sim.byId.get('researcher')!;
  assert.equal(f.celebrated, true, 'the cheer counts as already played');
  assert.equal(f.celebrateT0, -1);
  assert.equal(f.arrived, true, 'placed straight at its spot, nothing to walk');
  assert.equal(f.gesture, null);
  for (let i = 0; i < 60 * 3; i++) {
    sim.update(1 / 60);
    assert.equal(f.celebrateT0, -1, 'no celebration starts');
    assert.ok(!f.gesture || f.gesture === 'nod' || f.gesture === 'glance', `unexpected gesture ${f.gesture}`);
    assert.ok(f.pose.hop < 0.01, 'no cheer hop');
  }
});

test('baseline sync: a run that failed while the client was away shows no concern gesture', () => {
  const sim = makeSim();
  const v = working(sim);
  v.set('fixer', view('fixer', 'error'));
  sim.sync(sa, v as never, true);
  const f = sim.byId.get('fixer')!;
  assert.equal(f.shaken, true);
  for (let i = 0; i < 60 * 3; i++) {
    sim.update(1 / 60);
    assert.notEqual(f.gesture, 'concern');
    assert.equal(f.shakeT0, -1);
  }
});

test('the same change on a live update still celebrates (the baseline is only for snapshots)', () => {
  const sim = makeSim();
  const v = working(sim);
  v.set('researcher', view('researcher', 'done'));
  sim.sync(sa, v as never);
  const f = sim.byId.get('researcher')!;
  let cheered = false;
  for (let i = 0; i < 60 * 4; i++) {
    sim.update(1 / 60);
    if (f.gesture === 'cheer' || f.celebrateT0 >= 0) cheered = true;
  }
  assert.ok(cheered, 'a live finish plays the cheer');
});

// ---------------------------------------------------------------- the busy signal

test('isBusy: false once idle figures stand still, true while one walks, gestures or works, or an effect plays', () => {
  const sim = makeSim();
  for (const f of sim.figures) {
    f.arrived = true;
    f.speed = 0;
    f.gesture = null;
  }
  assert.equal(sim.isBusy(), false);
  sim.byId.get('researcher')!.speed = 0.5;
  assert.equal(sim.isBusy(), true, 'a walking figure');
  sim.byId.get('researcher')!.speed = 0;
  sim.byId.get('fixer')!.gesture = 'nod';
  sim.byId.get('fixer')!.gestureT0 = sim.t;
  assert.equal(sim.isBusy(), true, 'a running gesture');
  sim.t += 5;
  assert.equal(sim.isBusy(), false, 'a finished gesture');
  sim.byId.get('fixer')!.state = 'working';
  assert.equal(sim.isBusy(), true, 'working at the desk (its hologram animates)');
  sim.byId.get('fixer')!.state = 'idle';
  assert.equal(sim.isBusy(), false);
  sim.activity.fx = true;
  assert.equal(sim.isBusy(), true, 'a floor effect is playing');
  sim.activity.fx = false;
  sim.activity.wall = true;
  assert.equal(sim.isBusy(), true, 'a tile is moving');
});

// ---------------------------------------------------------------- replayed handovers

test('handovers received within the quiet window after a reconnect are treated as replays', () => {
  const back = 1_000_000;
  assert.equal(isQuietHandover(back + 40, back), true);
  assert.equal(isQuietHandover(back + RECONNECT_QUIET_MS, back), true);
  assert.equal(isQuietHandover(back + RECONNECT_QUIET_MS + 1, back), false, 'a live handover later on flies');
  assert.equal(isQuietHandover(back + 40, 0), false, 'no reconnect yet: nothing is quiet');
  assert.equal(isQuietHandover(back + 100, back, 50), false, 'the window is adjustable');
});
