// How long the floor takes to plan a walk. Runs on its own after the main suite, for the reason given in policy-args.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildNav, computeLayout } from '../../web/src/floor/layout.ts';

const names = ['Chief of Staff', 'Researcher', 'Reviewer', 'Tester', 'Auditor', 'Fixer', 'Approvals', 'Governance', 'Robustness', 'Designer', 'Marketer', 'Builder'];
const agents = names.map((n, i) => ({ id: i === 0 ? 'chief-of-staff' : n.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: n, icon: i === 0 ? 'crown' : 'bot' }));

test('nav planning is fast enough', () => {
  const nav = buildNav(computeLayout(agents));
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) nav.findPath(-10, 1, 7, -3.5 + (i % 5) * 0.1, 0);
  const ms = (performance.now() - t0) / 200;
  assert.ok(ms < 5, `${ms.toFixed(3)} ms per path`);
});
