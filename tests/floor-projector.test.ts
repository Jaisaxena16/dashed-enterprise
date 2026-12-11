import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OrthographicCamera } from 'three';
import { computeLayout } from '../web/src/floor/layout.ts';
import { HEAD_HEIGHT, projectFigure } from '../web/src/floor/project.ts';
import { RIG } from '../web/src/floor/rig.ts';
import { createRuntime, type FloorRuntime } from '../web/src/floor/runtime.ts';
import { FIG_SCALE, FloorSim } from '../web/src/floor/steering.ts';
import { registerProjector, projectAgent, _resetAnchors } from '../web/src/fx/anchors.ts';

const agents = ['chief-of-staff', 'fixer', 'tester'].map((id) => ({ id, name: id, icon: id === 'chief-of-staff' ? 'crown' : 'bot' }));
const RECT = { left: 100, top: 50, width: 900, height: 560 };

function rig(rect = RECT): FloorRuntime {
  const runtime = createRuntime();
  const sim = new FloorSim(computeLayout(agents), () => 0.4);
  sim.sync(
    agents.map((a) => ({ id: a.id, color: '#2B94BB' })),
    new Map<string, any>(agents.map((a) => [a.id, { agentId: a.id, state: 'idle', sessions: [] }])),
  );
  runtime.sim = sim;
  // Same camera as the Floor: orthographic, in pixels, home position and zoom.
  const camera = new OrthographicCamera(-rect.width / 2, rect.width / 2, rect.height / 2, -rect.height / 2, 0.1, 200);
  camera.position.set(16, 15, 16);
  camera.zoom = 44;
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  // Deliberately NOT calling updateMatrixWorld here: projectFigure must do it.
  runtime.getState = (() => ({
    camera,
    gl: { domElement: { getBoundingClientRect: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }) } },
  })) as unknown as FloorRuntime['getState'];
  return runtime;
}

test('projector: a figure at the world origin sits over the canvas centre, head above the feet', () => {
  const rt = rig();
  const f = rt.sim!.byId.get('fixer')!;
  f.x = 0;
  f.z = 0;
  f.y = 0;
  const p = projectFigure(rt, 'fixer');
  assert.ok(p, 'projects');
  assert.ok(Math.abs(p!.x - (RECT.left + RECT.width / 2)) < 0.5, `x ${p!.x}`);
  // The head is HEAD_HEIGHT above the feet; a vertical metre shows sin(polar) of its length, so at 44 px
  // per metre and this camera (polar 56.5 degrees) the head sits about 58 px above the canvas centre.
  const centreY = RECT.top + RECT.height / 2;
  const up = HEAD_HEIGHT * 44 * Math.sin(Math.acos(15 / Math.hypot(16, 15, 16)));
  assert.ok(Math.abs(centreY - p!.y - up) < 2, `y ${p!.y} vs centre ${centreY} (expected ${up.toFixed(1)} px up)`);
  assert.ok(Math.abs(HEAD_HEIGHT - (RIG.neckY + RIG.headR) * FIG_SCALE) < 1e-9);
  assert.ok(HEAD_HEIGHT > 1.0 * FIG_SCALE && HEAD_HEIGHT < 1.34 * FIG_SCALE);
});

test('projector: the figure moves with its world position and a hop lifts the head', () => {
  const rt = rig();
  const f = rt.sim!.byId.get('tester')!;
  f.x = 0;
  f.z = 0;
  f.y = 0;
  const a = projectFigure(rt, 'tester')!;
  f.x = 3;
  const b = projectFigure(rt, 'tester')!;
  assert.ok(b.x > a.x + 50, 'moving +x goes right on screen');
  f.x = 0;
  f.pose.hop = 0.1;
  const c = projectFigure(rt, 'tester')!;
  assert.ok(c.y < a.y - 3, 'hop raises the point');
});

test('projector: returns the canvas offset position, not a position relative to the canvas', () => {
  const near = rig({ left: 0, top: 0, width: 900, height: 560 });
  const far = rig({ left: 300, top: 120, width: 900, height: 560 });
  for (const rt of [near, far]) {
    const f = rt.sim!.byId.get('fixer')!;
    f.x = 0;
    f.z = 0;
    f.y = 0;
  }
  const a = projectFigure(near, 'fixer')!;
  const b = projectFigure(far, 'fixer')!;
  assert.ok(Math.abs(b.x - a.x - 300) < 0.01 && Math.abs(b.y - a.y - 120) < 0.01);
});

test('projector: null for a missing figure, a missing floor, an empty canvas or a figure off the canvas', () => {
  const rt = rig();
  assert.equal(projectFigure(rt, 'nobody'), null);
  const f = rt.sim!.byId.get('fixer')!;
  f.x = 40;
  f.z = -40;
  assert.equal(projectFigure(rt, 'fixer'), null, 'far off to the side');
  const early = createRuntime();
  assert.equal(projectFigure(early, 'fixer'), null, 'no floor yet');
  const empty = rig({ left: 0, top: 0, width: 0, height: 0 });
  assert.equal(projectFigure(empty, 'fixer'), null, 'canvas has no size');
});

test('projector: registerProjector wires it into projectAgent and unregisters cleanly', () => {
  _resetAnchors();
  const rt = rig();
  const f = rt.sim!.byId.get('fixer')!;
  f.x = 0;
  f.z = 0;
  f.y = 0;
  assert.equal(projectAgent('fixer'), null, 'nothing registered');
  const off = registerProjector((id) => projectFigure(rt, id));
  const p = projectAgent('fixer');
  assert.ok(p && Number.isFinite(p.x) && Number.isFinite(p.y));
  assert.equal(projectAgent('nobody'), null);
  off();
  assert.equal(projectAgent('fixer'), null, 'unregistered');
  _resetAnchors();
});
