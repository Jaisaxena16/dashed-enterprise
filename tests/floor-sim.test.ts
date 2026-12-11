import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, buildNav, queueSpot, loungePoint, DESK, APPROVALS, DAIS, CONSOLE, WALK, inLounge, fitZoom, deskSlots, SERVICE_DESK_AGENT, SERVICE_DESK_SLOT } from '../web/src/floor/layout.ts';
import { NAV_DAIS } from '../web/src/floor/nav.ts';
import { FloorSim } from '../web/src/floor/steering.ts';

const names = ['Chief of Staff', 'Researcher', 'Reviewer', 'Tester', 'Auditor', 'Fixer', 'Approvals', 'Governance', 'Robustness', 'Designer', 'Marketer', 'Builder'];
// The twelve agents before the Service Desk joined as the thirteenth.
const agents = names.map((n, i) => ({ id: i === 0 ? 'chief-of-staff' : n.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: n, icon: i === 0 ? 'crown' : 'bot' }));

function corners(d: { x: number; z: number; yaw: number; width: number }) {
  const hx = d.width / 2;
  const hz = DESK.d / 2;
  const c = Math.cos(d.yaw);
  const s = Math.sin(d.yaw);
  return [
    [-hx, -hz],
    [hx, -hz],
    [hx, hz],
    [-hx, hz],
  ].map(([lx, lz]) => ({ x: d.x + lx * c + lz * s, z: d.z - lx * s + lz * c }));
}
function separated(a: { x: number; z: number }[], b: { x: number; z: number }[]) {
  for (const p of [a, b])
    for (let i = 0; i < 4; i++) {
      const p1 = p[i];
      const p2 = p[(i + 1) % 4];
      const nx = p2.z - p1.z;
      const nz = -(p2.x - p1.x);
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const q of a) {
        const v = q.x * nx + q.z * nz;
        minA = Math.min(minA, v);
        maxA = Math.max(maxA, v);
      }
      for (const q of b) {
        const v = q.x * nx + q.z * nz;
        minB = Math.min(minB, v);
        maxB = Math.max(maxB, v);
      }
      if (maxA < minB || maxB < minA) return true;
    }
  return false;
}

test('layout: 12 agents, desks do not overlap and stay on the platform', () => {
  const L = computeLayout(agents);
  assert.equal(L.chiefId, 'chief-of-staff');
  assert.equal(L.desks.length, 12);
  console.log('slots', deskSlots().length);
  for (const d of L.desks) {
    for (const c of corners(d)) {
      assert.ok(c.x > WALK.minX && c.x < WALK.maxX && c.z > WALK.minZ && c.z < WALK.maxZ, `desk ${d.agentId} corner off platform ${JSON.stringify(c)}`);
    }
    const dc = Math.hypot(d.x - APPROVALS.x, d.z - APPROVALS.z);
    if (!d.chief) assert.ok(dc > APPROVALS.r + 1.2, `desk ${d.agentId} too close to approvals ${dc}`);
    const dd = Math.hypot(d.x - DAIS.x, d.z - DAIS.z);
    if (!d.chief) assert.ok(dd > DAIS.r + 1.0, `desk ${d.agentId} too close to dais ${dd}`);
    assert.ok(!inLounge(d.stand.x, d.stand.z, 1.05), `desk ${d.agentId} stand inside lounge`);
    assert.ok(Math.hypot(d.x - CONSOLE.x, d.z - CONSOLE.z) > 2, `desk ${d.agentId} near console`);
  }
  for (let i = 0; i < L.desks.length; i++)
    for (let j = i + 1; j < L.desks.length; j++) {
      assert.ok(separated(corners(L.desks[i]), corners(L.desks[j])), `desks ${i} and ${j} overlap`);
    }
  for (const d of L.desks)
    console.log(d.agentId.padEnd(16), d.x.toFixed(2), d.z.toFixed(2), ((d.yaw * 180) / Math.PI).toFixed(1), 'stand', d.stand.x.toFixed(2), d.stand.z.toFixed(2));
});

const serviceDesk = { id: SERVICE_DESK_AGENT, name: 'Service Desk', icon: 'inbox' };

test('layout: 13 agents with the Service Desk, every desk placed and clear of the others', () => {
  const L = computeLayout([...agents, serviceDesk]);
  assert.equal(L.desks.length, 13);
  assert.equal(L.desks.filter((d) => d.furnished).length, 13, 'all thirteen have furniture');
  for (const d of L.desks) {
    for (const c of corners(d)) {
      assert.ok(c.x > WALK.minX && c.x < WALK.maxX && c.z > WALK.minZ && c.z < WALK.maxZ, `desk ${d.agentId} corner off platform`);
    }
    if (!d.chief) assert.ok(Math.hypot(d.x - APPROVALS.x, d.z - APPROVALS.z) > APPROVALS.r + 1.2, `desk ${d.agentId} too close to approvals`);
    if (!d.chief) assert.ok(Math.hypot(d.x - DAIS.x, d.z - DAIS.z) > DAIS.r + 1.0, `desk ${d.agentId} too close to dais`);
    assert.ok(!inLounge(d.stand.x, d.stand.z, 1.05), `desk ${d.agentId} stand inside lounge`);
    assert.ok(Math.hypot(d.x - CONSOLE.x, d.z - CONSOLE.z) > 2, `desk ${d.agentId} near console`);
  }
  for (let i = 0; i < L.desks.length; i++)
    for (let j = i + 1; j < L.desks.length; j++) assert.ok(separated(corners(L.desks[i]), corners(L.desks[j])), `desks ${i} and ${j} overlap`);
  const nav = buildNav(L);
  const lp = loungePoint(nav, () => 0.5);
  for (const d of L.desks) {
    assert.ok(nav.isFree(d.stand.x, d.stand.z, d.chief ? NAV_DAIS : 0), `stand of ${d.agentId} blocked`);
    assert.ok(nav.isFree(d.beside.x, d.beside.z, d.chief ? NAV_DAIS : 0), `beside of ${d.agentId} blocked`);
    const path = nav.findPath(lp.x, lp.z, d.stand.x, d.stand.z, d.chief ? NAV_DAIS : 0);
    assert.ok(path.length > 0 || Math.hypot(lp.x - d.stand.x, lp.z - d.stand.z) < 0.3, `no path to ${d.agentId}`);
  }
});

test('layout: the Service Desk keeps the first inner seat whatever order the agents are listed in', () => {
  const slots = deskSlots();
  // The reserved seat applies once there are twelve other agents besides the Service Desk, so add one custom agent.
  const full = [...agents, { id: 'custom-0', name: 'Custom 0', icon: 'bot' }];
  const first = computeLayout([...full, serviceDesk]).deskByAgent.get(SERVICE_DESK_AGENT)!;
  const last = computeLayout([full[0], serviceDesk, ...full.slice(1)]).deskByAgent.get(SERVICE_DESK_AGENT)!;
  const reversed = computeLayout([serviceDesk, ...full.slice().reverse()]).deskByAgent.get(SERVICE_DESK_AGENT)!;
  for (const d of [first, last, reversed]) {
    assert.ok(Math.abs(d.x - slots[SERVICE_DESK_SLOT].x) < 1e-9 && Math.abs(d.z - slots[SERVICE_DESK_SLOT].z) < 1e-9, 'Service Desk is on its reserved seat');
  }
  // The inner arc's first seat is right of the aisle, so the packet from the right edge lands close by.
  assert.ok(slots[SERVICE_DESK_SLOT].x > 0);
  // Twelve other agents fill the twelve outer-arc seats, none on the reserved one.
  const L = computeLayout([...full, serviceDesk]);
  const used = L.desks.filter((d) => !d.chief && d.agentId !== SERVICE_DESK_AGENT);
  for (const d of used) assert.ok(Math.hypot(d.x - slots[SERVICE_DESK_SLOT].x, d.z - slots[SERVICE_DESK_SLOT].z) > 1, `${d.agentId} sits on the Service Desk seat`);
  // A fifteenth agent takes the mirrored seat on the left, so the inner arc stays in pairs.
  const L15 = computeLayout([...full, serviceDesk, { id: 'custom-1', name: 'Custom', icon: 'bot' }]);
  const c = L15.deskByAgent.get('custom-1')!;
  assert.ok(c.x < 0 && Math.abs(c.x + slots[SERVICE_DESK_SLOT].x) < 1e-6, 'fifteenth desk mirrors the Service Desk');
});

test('layout: with twelve other agents the Service Desk takes the last outer seat, leaving no gap', () => {
  const L = computeLayout([...agents, serviceDesk]);
  const slots = deskSlots();
  const seats = L.desks.filter((d) => !d.chief).map((d) => slots.findIndex((s) => Math.abs(s.x - d.x) < 1e-9 && Math.abs(s.z - d.z) < 1e-9));
  assert.deepEqual(seats.sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

test('layout: with only a few agents the Service Desk takes the next free seat, leaving no gap', () => {
  const few = [agents[0], agents[1], serviceDesk, agents[2]];
  const L = computeLayout(few);
  const slots = deskSlots();
  const seats = L.desks.filter((d) => !d.chief).map((d) => slots.findIndex((s) => Math.abs(s.x - d.x) < 1e-9 && Math.abs(s.z - d.z) < 1e-9));
  assert.deepEqual(seats.sort((a, b) => a - b), [0, 1, 2]);
});

test('layout: 30 agents still place every desk without overlap', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: i === 0 ? 'chief' : `a${i}`, name: `Agent ${i}`, icon: 'bot' }));
  const L = computeLayout(many);
  const furnished = L.desks.filter((d) => d.furnished);
  console.log('furnished', furnished.length, 'spare', L.desks.length - furnished.length);
  for (let i = 0; i < furnished.length; i++)
    for (let j = i + 1; j < furnished.length; j++) {
      assert.ok(separated(corners(furnished[i]), corners(furnished[j])), `desks ${furnished[i].agentId} and ${furnished[j].agentId} overlap`);
    }
  const nav = buildNav(L);
  for (const d of L.desks) {
    assert.ok(nav.isFree(d.stand.x, d.stand.z, d.chief ? NAV_DAIS : 0), `stand of ${d.agentId} blocked`);
  }
});

test('nav: stand, beside, queue and lounge spots are free and reachable from the lounge', () => {
  const L = computeLayout(agents);
  const nav = buildNav(L);
  const lp = loungePoint(nav, () => 0.5);
  for (const d of L.desks) {
    const allow = d.chief ? NAV_DAIS : 0;
    assert.ok(nav.isFree(d.stand.x, d.stand.z, allow), `stand of ${d.agentId} blocked`);
    assert.ok(nav.isFree(d.beside.x, d.beside.z, allow), `beside of ${d.agentId} blocked`);
    const path = nav.findPath(lp.x, lp.z, d.stand.x, d.stand.z, allow);
    let ax = lp.x;
    let az = lp.z;
    for (let i = 0; i < path.length; i += 2) {
      assert.ok(nav.lineFree(ax, az, path[i], path[i + 1], allow), `path to ${d.agentId} leg ${i / 2} crosses an obstacle`);
      ax = path[i];
      az = path[i + 1];
    }
  }
  for (let i = 0; i < 9; i++) {
    const q = queueSpot(i);
    if (i < 7) assert.ok(nav.isFree(q.x, q.z, 0), `queue ${i} blocked at ${q.x.toFixed(2)},${q.z.toFixed(2)}`);
    const path = nav.findPath(lp.x, lp.z, q.x, q.z, 0);
    let ax = lp.x;
    let az = lp.z;
    for (let k = 0; k < path.length; k += 2) {
      if (i < 7) assert.ok(nav.lineFree(ax, az, path[k], path[k + 1], 0), `queue path ${i} crosses`);
      ax = path[k];
      az = path[k + 1];
    }
  }
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 40; i++) {
    const p = loungePoint(nav, rnd);
    assert.ok(nav.isFree(p.x, p.z, 0));
    assert.ok(inLounge(p.x, p.z));
  }
});

test('sim: idle wander, work at desk, queue for approvals, celebrate then return', () => {
  const L = computeLayout(agents);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sim = new FloorSim(L, rnd);
  const sa = agents.map((a) => ({ id: a.id, color: '#2B94BB' }));
  const views = new Map<string, any>(agents.map((a) => [a.id, { agentId: a.id, state: 'idle' }]));
  sim.sync(sa, views);
  for (const f of sim.figures) assert.ok(inLounge(f.x, f.z), `${f.id} not in lounge at spawn`);
  for (let i = 0; i < 60 * 20; i++) sim.update(1 / 60);
  for (const f of sim.figures) assert.ok(inLounge(f.x, f.z, 1.25), `${f.id} wandered out of the lounge ${f.x.toFixed(2)},${f.z.toFixed(2)}`);
  const v2 = new Map(views);
  v2.set('fixer', { agentId: 'fixer', state: 'working', runId: 'r1', label: 'Reading', since: '2026-11-16T01:00:00Z' });
  v2.set('designer', { agentId: 'designer', state: 'working', runId: 'r2', label: 'Reading', since: '2026-11-16T01:00:00Z' });
  v2.set('chief-of-staff', { agentId: 'chief-of-staff', state: 'working', runId: 'r3', label: 'Triage', since: '2026-11-16T01:00:00Z' });
  v2.set('tester', { agentId: 'tester', state: 'needs_you', runId: 'r4', label: 'Tester wants to run npm test', since: '2026-11-16T01:00:05Z' });
  v2.set('auditor', { agentId: 'auditor', state: 'needs_you', runId: 'r5', label: 'Auditor wants', since: '2026-11-16T01:00:01Z' });
  sim.sync(sa, v2);
  for (let i = 0; i < 60 * 40; i++) sim.update(1 / 60);
  for (const id of ['fixer', 'designer', 'chief-of-staff']) {
    const f = sim.byId.get(id)!;
    const d = L.deskByAgent.get(id)!;
    const dist = Math.hypot(f.x - d.stand.x, f.z - d.stand.z);
    console.log(id, 'dist to stand', dist.toFixed(3), 'arrived', f.arrived, 'y', f.y.toFixed(3), 'yaw err', (((f.yaw - d.stand.yaw + 9 * Math.PI) % (2 * Math.PI)) - Math.PI).toFixed(3));
    assert.ok(dist < 0.15, `${id} did not reach desk (${dist})`);
  }
  const a = sim.byId.get('auditor')!;
  const t = sim.byId.get('tester')!;
  assert.equal(a.queueSlot, 0);
  assert.equal(t.queueSlot, 1);
  const q0 = queueSpot(0);
  const q1 = queueSpot(1);
  console.log('auditor', Math.hypot(a.x - q0.x, a.z - q0.z).toFixed(3), 'tester', Math.hypot(t.x - q1.x, t.z - q1.z).toFixed(3));
  assert.ok(Math.hypot(a.x - q0.x, a.z - q0.z) < 0.2);
  assert.ok(Math.hypot(t.x - q1.x, t.z - q1.z) < 0.2);
  assert.ok(a.pose.armRPitch < -2.3, 'auditor raised arm');
  const v3 = new Map(v2);
  v3.set('fixer', { agentId: 'fixer', state: 'done', runId: 'r1', label: 'Done', since: '2026-11-16T01:05:00Z' });
  sim.sync(sa, v3);
  let hopped = false;
  for (let i = 0; i < 60 * 2; i++) {
    sim.update(1 / 60);
    if (sim.byId.get('fixer')!.pose.hop > 0.05) hopped = true;
  }
  assert.ok(hopped, 'fixer hopped');
  for (let i = 0; i < 60 * 30; i++) sim.update(1 / 60);
  const fx = sim.byId.get('fixer')!;
  assert.ok(inLounge(fx.x, fx.z, 1.2), `fixer back in lounge ${fx.x.toFixed(2)},${fx.z.toFixed(2)}`);
  for (let i = 0; i < sim.figures.length; i++)
    for (let j = i + 1; j < sim.figures.length; j++) {
      const p = sim.figures[i];
      const q = sim.figures[j];
      const d = Math.hypot(p.x - q.x, p.z - q.z);
      assert.ok(d > 0.3, `${p.id} and ${q.id} overlap (${d.toFixed(2)})`);
    }
});

test('fit zoom frames the studio set in 900 x 560 (the whole object plus a 10 percent move in)', () => {
  const z = fitZoom(900, 560);
  console.log('fit zoom', z.toFixed(2));
  assert.ok(z > 26 && z < 34, `zoom ${z}`);
});

test('nav planning is fast enough', () => {
  const L = computeLayout(agents);
  const nav = buildNav(L);
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) nav.findPath(-10, 1, 7, -3.5 + (i % 5) * 0.1, 0);
  const ms = (performance.now() - t0) / 200;
  console.log('ms per path', ms.toFixed(3));
  assert.ok(ms < 5);
});

test('sim: the Service Desk figure walks to its desk when it works, with thirteen figures on the floor', () => {
  const list = [...agents, serviceDesk];
  const L = computeLayout(list);
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sim = new FloorSim(L, rnd);
  const sa = list.map((a) => ({ id: a.id, color: '#2B94BB' }));
  const idle = new Map<string, any>(list.map((a) => [a.id, { agentId: a.id, state: 'idle' }]));
  sim.sync(sa, idle);
  assert.equal(sim.figures.length, 13);
  for (let i = 0; i < 60 * 5; i++) sim.update(1 / 60);
  const working = new Map(idle);
  working.set(SERVICE_DESK_AGENT, { agentId: SERVICE_DESK_AGENT, state: 'working', runId: 'r9', label: 'Reading', since: '2026-11-19T01:00:00Z' });
  sim.sync(sa, working);
  for (let i = 0; i < 60 * 40; i++) sim.update(1 / 60);
  const f = sim.byId.get(SERVICE_DESK_AGENT)!;
  const d = L.deskByAgent.get(SERVICE_DESK_AGENT)!;
  assert.ok(Math.hypot(f.x - d.stand.x, f.z - d.stand.z) < 0.2, 'Service Desk reached its desk');
  assert.ok(f.arrived);
});
