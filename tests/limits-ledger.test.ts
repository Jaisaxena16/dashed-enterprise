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
import { addCost, dayKey, emptyLedger, ledgerFromRuns, ledgerRange, ledgerSummary, readLedger } from '../shared/limits.ts';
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
  test('the weekly report covers exactly 7 local days and a day is counted in one report only', () => {
    const l = emptyLedger();
    addCost(l, 'a', 'x', 5, new Date('2026-12-06T23:00:00.000Z'), MEL); // Mon 7 Dec 10:00 Melbourne
    addCost(l, 'b', 'x', 3, new Date('2026-12-13T20:00:00.000Z'), MEL); // Mon 14 Dec 07:00 Melbourne
    addCost(l, 'c', 'x', 2, new Date('2026-12-13T12:00:00.000Z'), MEL); // Sun 13 Dec 23:00 Melbourne
    const from = new Date('2026-12-06T21:00:00.000Z'); // Mon 7 Dec 08:00 Melbourne
    const to = new Date('2026-12-13T21:00:00.000Z'); // Mon 14 Dec 08:00 Melbourne
    const next = new Date('2026-12-20T21:00:00.000Z'); // Mon 21 Dec 08:00 Melbourne
    const week1 = ledgerRange(l, from, to, MEL);
    const week2 = ledgerRange(l, to, next, MEL);
    assert.equal(week1.total, 7, 'Mon 7 to Sun 13 Dec: $5 + $2');
    assert.equal(week2.total, 3, 'Mon 14 Dec belongs to the next week only');
    assert.equal(week1.total + week2.total, 10, 'nothing counted twice');
    // a report covers 7 days: mark every day near the window and count the ones it takes in
    const one = emptyLedger();
    for (let t = from.getTime() - 2 * 86400_000; t < to.getTime() + 2 * 86400_000; t += 3600_000) one.days[dayKey(new Date(t), MEL)] = { total: 1, byAgent: {} };
    assert.equal(ledgerRange(one, from, to, MEL).total, 7);
    // the report made on request (now less 7 days to now) also covers 7 days
    const now = new Date('2026-12-16T03:00:00.000Z');
    assert.equal(ledgerRange(one, new Date(now.getTime() - 7 * 86400_000), now, MEL).total, 7);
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

describe('the ledger is not lost', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  test('shutdown writes it at once, without waiting for the save timer', async () => {
    const kicks = { n: 0 };
    const a = service({ runs: () => [run('r1', 4)], now: () => new Date('2026-12-15T05:00:00.000Z'), kicks });
    assert.equal(a.limits.spend().today, 4);
    await a.limits.stop(); // well before the 2 second save
    await a.store.flush();
    const b = service({ runs: () => [], now: () => new Date('2026-12-15T06:00:00.000Z'), kicks, dir: a.dir });
    assert.equal(b.limits.spend().today, 4, 'the spend survived a stop inside the save delay');
  });
  test('a save that fails is tried again, and the ledger on disk catches up', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-ledger-retry-'));
    dirs.push(dir);
    const store = new JsonStore(dir);
    const realWrite = store.write.bind(store);
    let failuresLeft = 2;
    const writes: string[] = [];
    (store as unknown as { write: (n: string, v: unknown) => Promise<void> }).write = async (n, v) => {
      if (n === 'spend-ledger') {
        writes.push(failuresLeft > 0 ? 'fail' : 'ok');
        if (failuresLeft-- > 0) throw new Error('disk is busy');
      }
      return realWrite(n, v);
    };
    const warnings: string[] = [];
    const limits = createLimits({
      store,
      bus: new Bus(),
      log: { info() {}, warn: (m: string) => void warnings.push(m), error() {} },
      settings: () => ({ ...DEFAULT_SETTINGS }),
      runner: { list: () => [run('r1', 2)], claudeStatus: () => ({}) as never, raiseNeed: () => ({}) as never, needs: () => [], decide: async () => ({}) as never, onNeedDecided: () => {}, startAnyway: () => false, get: () => undefined },
      registry: { get: () => undefined },
      audit: { record() {} },
      startHeldSchedule: async () => false,
      now: () => new Date('2026-12-15T05:00:00.000Z'),
      tz: MEL,
      saveMs: 10,
      retryMs: [20, 20],
    } as never);
    limits.spend();
    await wait(400);
    assert.deepEqual(writes, ['fail', 'fail', 'ok'], 'two failures, then it was saved');
    assert.ok(warnings.length >= 2);
    await store.flush();
    const back = JSON.parse(fs.readFileSync(path.join(dir, 'spend-ledger.json'), 'utf8')) as { days: Record<string, { total: number }> };
    assert.equal(Object.values(back.days)[0]?.total, 2);
    await limits.stop();
  });
  test('a ledger file that cannot be read is rebuilt from the runs and the damaged copy is kept', async () => {
    for (const [label, text] of [['broken', '{"days": {"2026-12-1'], ['wrong kind', '{"hello": 1}']] as const) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-ledger-bad-'));
      dirs.push(dir);
      fs.writeFileSync(path.join(dir, 'spend-ledger.json'), text);
      const kicks = { n: 0 };
      const s = service({ runs: () => [run('r1', 3), run('r2', 1.5)], now: () => new Date('2026-12-15T05:00:00.000Z'), kicks, dir });
      assert.equal(Math.round(s.limits.spend().today * 100) / 100, 4.5, `${label}: spend is read from the runs again`);
      const kept = fs.readdirSync(dir).filter((f) => f.startsWith('spend-ledger.json.corrupt-'));
      assert.equal(kept.length, 1, `${label}: the damaged copy was kept`);
      assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), text, `${label}: unchanged`);
      await s.limits.stop();
    }
  });
});

describe('a held run whose agent is gone', () => {
  test('its Needs you item is settled with a note and the audit trail says it was dropped', () => {
    const decided: { id: string; decision: string; note?: string }[] = [];
    const audits: { kind: string; summary: string; ids?: Record<string, unknown> }[] = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-ledger-drop-'));
    dirs.push(dir);
    const bus = new Bus();
    const limits = createLimits({
      store: new JsonStore(dir),
      bus,
      log: { info() {}, warn() {}, error() {} },
      settings: () => ({ ...DEFAULT_SETTINGS }),
      runner: {
        list: () => [],
        claudeStatus: () => ({}) as never,
        raiseNeed: () => ({}) as never,
        needs: () => [{ id: 'need-1', kind: 'held', status: 'pending', hold: { runId: 'run-9' } }] as never,
        decide: async (id: string, decision: string, note?: string) => {
          decided.push({ id, decision, ...(note ? { note } : {}) });
          return {} as never;
        },
        onNeedDecided: () => {},
        startAnyway: () => false,
        get: () => undefined,
      },
      registry: { get: () => undefined },
      audit: { record: (kind: string, _a: string, summary: string, ids?: Record<string, unknown>) => void audits.push({ kind, summary, ids }) },
      startHeldSchedule: async () => false,
      tz: MEL,
    } as never);
    limits.onDrop({ id: 'run-9', agentId: 'gone', title: 'Tidy the pipeline' });
    // The run's own event follows: it must not settle the item a second time.
    bus.emit({ t: 'run', run: { id: 'run-9', agentId: 'gone', status: 'interrupted' } } as never);
    assert.deepEqual(decided, [{ id: 'need-1', decision: 'dismiss', note: 'The agent was deleted while Dashed was closed, so this run was dropped.' }]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].kind, 'limit.dropped');
    assert.match(audits[0].summary, /Tidy the pipeline/);
    assert.deepEqual(audits[0].ids, { run: 'run-9', agent: 'gone' });
  });
});
