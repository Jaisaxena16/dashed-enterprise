/// <reference lib="dom" />
// Pure logic behind the task, run and step animations (web/src/panels/fxLogic.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STEP_ANIM_WINDOW,
  bumpCount,
  dropCount,
  endedFor,
  focusAfterRemoval,
  splitOptimistic,
  stepAnchor,
  stepMode,
} from '../web/src/panels/fxLogic.ts';
import { EMPTY_FX_STATE, detect, type FxState } from '../web/src/fx/detect.ts';
import type { Task } from '../shared/types.ts';

const NOW = Date.parse('2026-11-17T10:00:00.000Z');
const state = (over: Partial<FxState> = {}): FxState => ({ ...EMPTY_FX_STATE, ready: true, connected: true, bootId: 'b', snapshotSeq: 1, ...over });
const task = (id: string, over: Partial<Task> = {}): Task => ({ id, source: 'local', title: `Task ${id}`, status: 'Not Started', ...over }) as Task;
const types = (events: { type: string }[]) => events.map((e) => e.type);

// ---------------------------------------------------------------- corr-2: counts expire

test('bumpCount raises one id and leaves the old map alone; dropCount removes it', () => {
  const a = bumpCount(new Map(), 't1');
  const b = bumpCount(a, 't1');
  const c = bumpCount(b, 't2');
  assert.equal(a.get('t1'), 1);
  assert.equal(b.get('t1'), 2);
  assert.equal(c.get('t2'), 1);
  assert.equal(a.size, 1, 'the earlier map is not mutated');
  const d = dropCount(c, 't1');
  assert.equal(d.has('t1'), false);
  assert.equal(d.get('t2'), 1);
  assert.equal(dropCount(d, 'missing'), d, 'dropping an unknown id returns the same map, so React skips the render');
});

// ---------------------------------------------------------------- rob-5: assignment waits for the server

test('splitOptimistic holds back a set agent and shows everything else at once', () => {
  assert.deepEqual(splitOptimistic({ agentId: 'researcher' }), { now: {}, held: { agentId: 'researcher' } });
  assert.deepEqual(splitOptimistic({ status: 'Done' } as Partial<Task>), { now: { status: 'Done' }, held: {} });
  assert.deepEqual(splitOptimistic({ agentId: undefined } as Partial<Task>), { now: { agentId: undefined }, held: {} }, 'clearing an agent shows at once');
});

test('an optimistic assignment fires no task.assigned; the confirmed task does, once', () => {
  const before = task('t1');
  const { now, held } = splitOptimistic({ agentId: 'researcher' } as Partial<Task>);
  assert.equal(Object.keys(now).length, 0, 'nothing is applied to the store for an assignment');
  assert.deepEqual(held, { agentId: 'researcher' });
  const confirmed = task('t1', { agentId: 'researcher' });
  const prev = state({ tasks: [before] });
  assert.deepEqual(types(detect(prev, state({ tasks: [{ ...before, ...now }] }), NOW)), [], 'optimistic copy: no celebration');
  assert.deepEqual(types(detect(prev, state({ tasks: [confirmed] }), NOW)), ['task.assigned'], 'confirmed copy: one celebration');
});

test('a status move still shows at once and rolls back with its own event', () => {
  const { now } = splitOptimistic({ status: 'Done' } as Partial<Task>);
  const t = task('t1');
  assert.deepEqual(types(detect(state({ tasks: [t] }), state({ tasks: [{ ...t, ...now }] }), NOW)), ['task.moved']);
});

// ---------------------------------------------------------------- rob-6: only a live finish celebrates

test('endedFor needs a bus event of the matching kind and a matching status', () => {
  assert.equal(endedFor(null, 'done'), null, 'no bus event, no bloom (snapshot, reconnect, reopen)');
  assert.equal(endedFor(null, 'failed'), null);
  assert.equal(endedFor('done', 'done'), 'done');
  assert.equal(endedFor('failed', 'failed'), 'failed');
  assert.equal(endedFor('failed', 'interrupted'), 'interrupted');
  assert.equal(endedFor('failed', 'stopped'), null, 'a stop never shakes');
  assert.equal(endedFor('done', 'working'), null, 'a stale event does not outlive a restart');
  assert.equal(endedFor('done', 'failed'), null);
});

// ---------------------------------------------------------------- a11y-5: focus after a callout goes

test('focus goes to the next callout, else the drawer, only when one went away and focus was lost', () => {
  assert.equal(focusAfterRemoval(['a', 'b'], ['b'], true), 'callout');
  assert.equal(focusAfterRemoval(['a'], [], true), 'drawer');
  assert.equal(focusAfterRemoval(['a'], [], false), null, 'focus still on something real: leave it');
  assert.equal(focusAfterRemoval(['a'], ['a', 'b'], true), null, 'a callout arrived, none left');
  assert.equal(focusAfterRemoval([], [], true), null);
  assert.equal(focusAfterRemoval(['a'], ['a'], true), null);
});

// ---------------------------------------------------------------- perf-6: the step list

const seqs = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ seq: from + i }));

test('stepAnchor is null for an empty list and marks the newest step and the animated window', () => {
  assert.equal(stepAnchor([]), null);
  const a = stepAnchor(seqs(5));
  assert.deepEqual(a, { base: 5, floor: 1 }, 'a short list animates in full');
  const long = stepAnchor(seqs(400))!;
  assert.equal(long.base, 400);
  assert.equal(long.floor, 400 - STEP_ANIM_WINDOW + 1);
});

test('only the newest history steps rise, older ones do not animate, later ones arrive', () => {
  const anchor = stepAnchor(seqs(400))!;
  const modes = seqs(400).map((s) => stepMode(s.seq, anchor));
  assert.equal(modes.filter((m) => m === 'rise').length, STEP_ANIM_WINDOW);
  assert.equal(modes.filter((m) => m === 'none').length, 400 - STEP_ANIM_WINDOW);
  assert.equal(stepMode(401, anchor), 'arrive');
  assert.equal(stepMode(450, anchor), 'arrive');
  assert.equal(stepMode(1, anchor), 'none');
  assert.equal(stepMode(400, anchor), 'rise');
});

test('the mode of a step never changes as newer steps arrive (the anchor is fixed), so the row is not re-rendered', () => {
  const anchor = stepAnchor(seqs(100))!;
  const first = stepMode(90, anchor);
  assert.equal(stepMode(90, anchor), first);
  assert.equal(stepMode(101, anchor), 'arrive');
  assert.equal(stepMode(101, anchor), 'arrive');
});

// ---------------------------------------------------------------- gov-4: Preview events never move real chips or cards

import { readFileSync } from 'node:fs';

/** Bus listeners in `src` whose body does not start by ignoring the Preview (comments may come first). */
function listenersWithoutPreviewGuard(src: string): number {
  const bodies = src.split(/useFxEvent\(\(env\) => \{/).slice(1);
  return bodies.filter((b) => !/^(\s*\/\/[^\n]*)*\s*if \(env\.preview\) return;/.test(b)).length;
}

test('every bus listener in fxTasks.tsx ignores the Preview first (the guard is proved on a planted violation)', () => {
  const planted = 'useFxEvent((env) => {\n    const id = pick(env.event);\n  });';
  assert.equal(listenersWithoutPreviewGuard(planted), 1, 'the check catches a listener without the guard');
  const ok = 'useFxEvent((env) => {\n    // note\n    if (env.preview) return;\n  });';
  assert.equal(listenersWithoutPreviewGuard(ok), 0);
  const src = readFileSync(new URL('../web/src/panels/fxTasks.tsx', import.meta.url), 'utf8');
  assert.equal((src.match(/useFxEvent\(\(env\) => \{/g) ?? []).length, 3, 'useFreshIds, useFxCounts and useChipFx');
  assert.equal(listenersWithoutPreviewGuard(src), 0);
});

// ---------------------------------------------------------------- fast typing never trips React's update-depth limit

/**
 * One-line effects that only set state after typed text or a filter changed. Each left a low-priority update
 * pending after every keystroke, and React 19 counts 50 of those in a row as an infinite loop: it threw
 * "Maximum update depth exceeded" and dropped the keystroke. scripts/check-fast-typing.mjs is the live check.
 */
function followUpResets(src: string): string[] {
  return src.match(/useEffect\(\(\) => set[A-Z]\w*\(.*?\), \[[^\]]*\]\);/g) ?? [];
}

test('typed text and filters reset their highlight and page in the same event, not in a follow-up effect (proved on planted violations)', () => {
  assert.equal(followUpResets('useEffect(() => setActive(text.trim() ? 0 : -1), [text]);').length, 1, 'catches the old command bar effect');
  assert.equal(followUpResets('useEffect(() => setLimit(PAGE), [q, agentId, status, origin, date, sort]);').length, 1, 'catches the old Runs view effect');
  for (const file of ['CommandBar.tsx', 'RunsView.tsx']) {
    const src = readFileSync(new URL(`../web/src/panels/${file}`, import.meta.url), 'utf8');
    assert.deepEqual(followUpResets(src), [], file);
  }
  const cmd = readFileSync(new URL('../web/src/panels/CommandBar.tsx', import.meta.url), 'utf8');
  assert.equal((cmd.match(/\bsetText\(/g) ?? []).length, 1, 'only changeText sets the text, together with its highlight');
});

// ---------------------------------------------------------------- review pass: effects that set state on every keystroke

/** Effects (or their cleanups) that set state synchronously. Applied to the three components that did it on each keystroke. */
function syncStateInEffect(src: string): string[] {
  const out: string[] = [];
  // an effect whose first statement is a state setter, e.g. useEffect(() => { setLimit(PAGE); ... })
  out.push(...(src.match(/useEffect\(\(\) => \{\s*set[A-Z]\w*\([^)]*\);/g) ?? []));
  // a cleanup that sets state: return => { stale = true; clearTimeout(timer); setPreviewing(false); }
  out.push(...(src.match(/return \(\) => \{[^}]*\bset[A-Z]\w*\(/g) ?? []));
  // the suggestion reset inside the debounce effect
  out.push(...(src.match(/<\s*12\)\s*\{\s*setSugg\(/g) ?? []));
  return out;
}

test('SkillPicker, AgentEditor and RunComposer no longer set state from an effect on each keystroke (proved on planted violations)', () => {
  assert.equal(syncStateInEffect('useEffect(() => {\n    setLimit(PAGE);\n    list.scrollTo(0);\n  }, [q]);').length, 1, 'catches the old SkillPicker effect');
  assert.equal(syncStateInEffect('return () => {\n      stale = true;\n      clearTimeout(timer);\n      setPreviewing(false);\n    };').length, 1, 'catches the old RunComposer cleanup');
  assert.equal(syncStateInEffect('if (role.length + instructions.length < 12) {\n      setSugg(null);').length, 1, 'catches the old AgentEditor reset');
  for (const file of ['SkillPicker.tsx', 'AgentEditor.tsx', 'RunComposer.tsx', 'CommandBar.tsx', 'RunsView.tsx']) {
    const src = readFileSync(new URL(`../web/src/panels/${file}`, import.meta.url), 'utf8');
    assert.deepEqual(syncStateInEffect(src), [], file);
    assert.deepEqual(followUpResets(src), [], file);
  }
});

const read = (rel: string) => readFileSync(new URL(`../web/src/${rel}`, import.meta.url), 'utf8');

test('RunDrawer: the footer is keyed by run, sends read-only (not disabled) and refocuses', () => {
  const src = read('panels/RunDrawer.tsx');
  assert.match(src, /<SessionMessage key=\{run\.id\}/, 'typed text never carries to another session tab');
  assert.match(src, /<FollowUp key=\{run\.id\}/);
  assert.equal(/disabled=\{sending\}/.test(src), false, 'a disabled field drops focus and the Enter key');
  assert.equal((src.match(/readOnly=\{sending\}/g) ?? []).length, 2, 'both message fields');
  assert.equal((src.match(/field\.current\?\.focus\(\)/g) ?? []).length, 2, 'both refocus after a send');
});

test('ending a keep session asks first everywhere it can be ended', () => {
  for (const file of ['panels/RunDrawer.tsx', 'panels/AgentDrawer.tsx', 'panels/TodayColumn.tsx']) {
    const src = read(file);
    assert.match(src, /End this session\? The conversation stays in Runs\./, file);
    assert.match(src, /Keep it open/, file);
  }
  assert.match(read('panels/TodayColumn.tsx'), /if \(run\.keepWorking\) \{\s*setConfirming\(true\);/);
  assert.match(read('panels/AgentDrawer.tsx'), /loading=\{acting === 'end'\}/, 'the Stop button shows it is working');
});

test('Deny returns focus to its button, install confirm starts on Cancel, allow-for-run says turn for sessions', () => {
  const ny = read('panels/NeedsYou.tsx');
  assert.match(ny, /ref=\{denyBtn\}/);
  assert.match(ny, /const stopDenying = /);
  assert.equal(/setDenying\(false\)/.test(ny.replace(/const stopDenying = [\s\S]*?\n {2}\};/, '')), false, 'every close goes through stopDenying');
  assert.match(ny, /Allow for this turn/);
  assert.match(read('panels/SessionsView.tsx'), /<Button variant="ghost" autoFocus onClick=\{\(\) => setConfirming\(false\)\}>\s*Cancel/);
});

test('the floor stops its clocks while it is not showing', () => {
  assert.match(read('floor/Scene.tsx'), /function useSecondTick\(active: boolean\)/);
  assert.match(read('floor/Scene.tsx'), /useSecondTick\(active\)/);
  assert.match(read('floor/Floor.tsx'), /<FloorSummary id=\{descId\} active=\{active\} \/>/);
  assert.equal(/#ff3b30/i.test(read('floor/floor.css')), false, 'the red count uses the deeper badge red');
});

test('Rail keeps no aria-keyshortcuts for "G then H" sequences; the tip shows on focus-within', () => {
  assert.equal(/aria-keyshortcuts/.test(read('panels/Rail.tsx')), false);
  assert.match(read('app.css'), /\.tip:focus-within::after/);
});

test('the store prunes steps of runs that left the list and keeps the same object when nothing leaves', async () => {
  const { pruneSteps } = await import('../web/src/store.ts');
  const steps = { a: [{ seq: 1 }], b: [{ seq: 1 }] } as never;
  const same = pruneSteps(steps, [{ id: 'a' }, { id: 'b' }]);
  assert.equal(same, steps);
  const next = pruneSteps(steps, [{ id: 'a' }]) as Record<string, unknown>;
  assert.deepEqual(Object.keys(next), ['a']);
  const store = read('store.ts');
  assert.equal(/export const (pendingNeeds|activeRuns)/.test(store), false, 'no helper that returns a fresh array on each call');
});

test('F-01: a chain run that has ended is never taken back to running by a late answer', async () => {
  const { upsertChainRun } = await import('../web/src/store.ts');
  const base = { id: 'c1', chainId: 'x', title: 'T', stepIndex: 0, runIds: [] as string[], createdAt: '2026-12-01T00:00:00.000Z' };
  const done = { ...base, status: 'done' as const, stepIndex: 1, runIds: ['r1', 'r2'], endedAt: '2026-12-01T00:01:00.000Z' };
  const late = { ...base, status: 'running' as const };
  const list = [done];
  assert.equal(upsertChainRun(list, late), list, 'the stale "running" answer is ignored and the same list comes back');
  assert.equal(upsertChainRun([late], done)[0].status, 'done', 'done replaces running');
  const stepTwo = { ...late, stepIndex: 1, runIds: ['r1', 'r2'] };
  assert.equal(upsertChainRun([stepTwo], late)[0].stepIndex, 1, 'an earlier step does not replace a later one');
  assert.equal(upsertChainRun([], late).length, 1, 'a new run is added');
  assert.equal(upsertChainRun([done], { ...done, status: 'failed' as const })[0].status, 'failed', 'a real change between ended states still applies');
});
