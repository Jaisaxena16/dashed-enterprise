// The spending ledger: cost is counted on the day it was spent (not the day a run was created), survives the run list being
// pruned and a restart, and held runs are still looked at once a minute even when their Needs you item was set aside.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bus } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import { createLimits } from '../server/limits.ts';
import { addCost, dayKey, emptyLedger, ledgerFromRuns, ledgerSummary, readLedger } from '../shared/limits.ts';
import { DEFAULT_SETTINGS, type Run } from '../shared/types.ts';

const MEL = 'Australia/Melbourne';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* cleared by the system later */
    }
  }
});

describe('the ledger', () => {
  test('a session opened yesterday that spends today counts toward today', () => {
    const l = emptyLedger();
    addCost(l, 'run-1', 'a', 1.5, new Date('2026-12-14T03:00:00.000Z'), MEL); // yesterday
    addCost(l, 'run-1', 'a', 4, new Date('2026-12-15T03:00:00.000Z'), MEL); // the same run, now at $4 in total: +$2.50 today
    const s = ledgerSummary(l, new Date('2026-12-15T05:00:00.000Z'), MEL);
    assert.equal(Math.round(s.today * 100) / 100, 2.5);
    assert.equal(Math.round(s.month * 100) / 100, 4);
    assert.equal(Math.round(s.byAgentToday.a * 100) / 100, 2.5);
  });
  test('only growth is added, a lower reading is ignored, and the month rolls over', () => {
    const l = emptyLedger();
    assert.equal(addCost(l, 'r', 'a', 2, new Date('2026-11-30T03:00:00.000Z'), MEL), true);
    assert.equal(addCost(l, 'r', 'a', 2, new Date('2026-11-30T04:00:00.000Z'), MEL), false, 'no growth');
    assert.equal(addCost(l, 'r', 'a', 1, new Date('2026-11-30T05:00:00.000Z'), MEL), false, 'lower');
    assert.equal(addCost(l, 'r', 'a', undefined, new Date(), MEL), false);
    const dec = ledgerSummary(l, new Date('2026-12-01T05:00:00.000Z'), MEL);
    assert.equal(dec.month, 0, 'a new month starts from nothing');
    assert.equal(ledgerSummary(l, new Date('2026-11-30T06:00:00.000Z'), MEL).month, 2, 'but November still shows it');
  });
  test('it reads back safely from disk, and is started from existing runs once', () => {
    const l = ledgerFromRuns([{ id: 'r1', agentId: 'a', createdAt: '2026-12-15T01:00:00.000Z', costUsd: 3 }], MEL);
    const back = readLedger(JSON.parse(JSON.stringify(l)));
    assert.deepEqual(back, l);
    assert.deepEqual(readLedger('junk'), emptyLedger());
    assert.equal(dayKey(new Date('2026-12-14T14:30:00.000Z'), MEL), '2026-12-15');
  });
});

function service(opts: { runs: () => Run[]; now: () => Date; needs?: () => unknown[]; kicks: { n: number }; dir?: string }) {
  const dir = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-ledger-'));
  if (!opts.dir) dirs.push(dir);
  const store = new JsonStore(dir);
  const limits = createLimits({
    store,
    bus: new Bus(),
    log: { info() {}, warn() {}, error() {} },
    settings: () => ({ ...DEFAULT_SETTINGS }),
    runner: {
      list: opts.runs,
      claudeStatus: () => ({}) as never,
      raiseNeed: () => ({}) as never,
      needs: () => (opts.needs?.() ?? []) as never,
      decide: async () => ({}) as never,
      onNeedDecided: () => {},
      startAnyway: () => false,
      get: () => undefined,
      kick: () => void opts.kicks.n++,
    },
    registry: { get: () => undefined },
    audit: { record() {} },
    startHeldSchedule: async () => false,
    now: opts.now,
    tz: MEL,
  } as never);
  return { limits, store, dir };
}
const run = (id: string, costUsd: number, over: Partial<Run> = {}): Run => ({ id, agentId: 'a', createdAt: '2026-12-15T01:00:00.000Z', status: 'done', costUsd, ...over }) as Run;

describe('limits uses the ledger, not the run list', () => {
  test('spend stays when the run list no longer holds the runs, and after a restart', async () => {
    let list = [run('r1', 3), run('r2', 2)];
    const kicks = { n: 0 };
    const a = service({ runs: () => list, now: () => new Date('2026-12-15T05:00:00.000Z'), kicks });
    assert.equal(a.limits.spend().today, 5);
    list = []; // the list of runs is pruned
    assert.equal(a.limits.spend().today, 5, 'still counted');
    assert.equal(a.limits.spend().month, 5);
    await new Promise((r) => setTimeout(r, 2300)); // the ledger is written a moment after it changes
    await a.store.flush();
    const b = service({ runs: () => [], now: () => new Date('2026-12-15T06:00:00.000Z'), kicks, dir: a.dir });
    assert.equal(b.limits.spend().month, 5, 'and after a restart');
  });
  test('a held run whose item was set aside is still kicked once a minute', () => {
    const kicks = { n: 0 };
    const held = [run('h1', 0, { status: 'queued', currentStep: 'Held: the daily limit of $5 is reached' })];
    const s = service({ runs: () => held, now: () => new Date('2026-12-15T05:00:00.000Z'), needs: () => [], kicks });
    s.limits.tick();
    assert.equal(kicks.n, 1);
    const none = service({ runs: () => [run('x', 0, { status: 'queued', currentStep: 'Waiting for a free slot' })], now: () => new Date('2026-12-15T05:00:00.000Z'), needs: () => [], kicks });
    none.limits.tick();
    assert.equal(kicks.n, 1, 'nothing held, nothing to look at');
  });
});
