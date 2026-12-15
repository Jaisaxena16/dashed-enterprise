// The Claude plan usage card (server/claude-usage.ts): reading Claude Code's /usage answer (every window, nulls, plan
// limits not applying, a busy service, a changed shape), merging it with rate_limit_event readings (newest wins), the
// refresh schedule (start, 5 min with a browser, 15 min without, after a run, backoff after a busy answer), never two
// asks at once, the 20 s give-up, and the button's once-per-30-s limit. No real SDK call: the fetcher is injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUsageRefresher, mergeLimitEvent, mergeUsageReading, noteFor, parseUsageResponse, usageCallOn } from '../server/claude-usage.ts';
import type { UsageFetcher, UsageReading } from '../server/claude-usage.ts';
import { limitBars, updatedAgo } from '../web/src/home/ops.ts';

const AT = '2026-12-03T01:00:00.000Z';
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never;

const full = {
  session: { total_cost_usd: 0, total_api_duration_ms: 0, total_duration_ms: 1, total_lines_added: 0, total_lines_removed: 0, model_usage: {} },
  subscription_type: 'team',
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 37.5, resets_at: '2026-12-03T04:00:00+00:00' },
    seven_day: { utilization: 56, resets_at: '2026-12-06T13:00:00Z' },
    seven_day_oauth_apps: null,
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 12, resets_at: '2026-12-06T13:00:00Z' },
    model_scoped: [
      { display_name: 'Fable', utilization: 4, resets_at: '2026-12-06T13:00:00Z' },
      { display_name: 'Nothing yet', utilization: null, resets_at: null },
    ],
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
  },
  behaviors: null,
};

// ---------------------------------------------------------------- parsing

test('parse: every window with a percent, ISO reset times, per-model windows with a percent only', () => {
  const r = parseUsageResponse(full, AT);
  assert.equal(r.kind, 'reading');
  if (r.kind !== 'reading') return;
  assert.deepEqual(r.windows.five_hour, { utilization: 37.5, resetsAt: '2026-12-03T04:00:00.000Z' });
  assert.deepEqual(r.windows.seven_day, { utilization: 56, resetsAt: '2026-12-06T13:00:00.000Z' });
  assert.equal(r.windows.seven_day_opus, undefined, 'a null window is unknown, never 0');
  assert.equal(r.windows.seven_day_sonnet?.utilization, 12);
  assert.deepEqual(r.models, [{ name: 'Fable', utilization: 4, resetsAt: '2026-12-06T13:00:00.000Z' }]);
  assert.equal(r.subscription, 'team');
  assert.equal(r.at, AT);
});

test('parse: nulls, a null percent, and percentages outside 0 to 100', () => {
  const r = parseUsageResponse({ ...full, rate_limits: { five_hour: { utilization: null, resets_at: null }, seven_day: { utilization: 130, resets_at: 'not a date' } } }, AT);
  assert.equal(r.kind, 'reading');
  if (r.kind !== 'reading') return;
  assert.equal(r.windows.five_hour, undefined, 'a null percent stays unknown');
  assert.deepEqual(r.windows.seven_day, { utilization: 100 }, 'clamped, and an unreadable reset time is left out');
  const none = parseUsageResponse({ ...full, rate_limits: { five_hour: null, seven_day: null } }, AT);
  assert.equal(none.kind, 'no_data', 'both main windows null: no numbers this time');
});

test('parse: plan limits not applying, a busy service, and shape drift', () => {
  assert.deepEqual(parseUsageResponse({ ...full, rate_limits_available: false, rate_limits: null, subscription_type: null }, AT), { kind: 'not_available', at: AT });
  assert.equal(parseUsageResponse({ ...full, rate_limits: null }, AT).kind, 'no_data');
  for (const drift of [null, 'text', [], { ...full, rate_limits_available: 'yes' }, { ...full, rate_limits: 'x' }, { ...full, rate_limits: { five_hour: 42 } }, { ...full, rate_limits: { five_hour: { utilization: '42%' } } }, { ...full, rate_limits: { seven_day: { percent: 42 } } }]) {
    assert.equal(parseUsageResponse(drift, AT).kind, 'unknown_shape', JSON.stringify(drift));
  }
  // The notes say plainly what happened and never claim numbers.
  assert.match(noteFor({ kind: 'not_available', at: AT }) ?? '', /do not apply/);
  assert.match(noteFor({ kind: 'no_data', at: AT }) ?? '', /busy and did not give numbers/);
  assert.match(noteFor({ kind: 'unknown_shape', at: AT, detail: 'x' }) ?? '', /form Dashed does not know/);
  assert.match(noteFor({ kind: 'failed', at: AT, error: 'no answer in 20 s' }) ?? '', /no answer in 20 s/);
  assert.equal(noteFor(parseUsageResponse(full, AT)), undefined);
});

test('the usage call is found on a live Query only when the experimental method is there', async () => {
  assert.equal(usageCallOn(undefined), undefined);
  assert.equal(usageCallOn({ [Symbol.asyncIterator]: () => undefined }), undefined, 'the scripted runner has no usage call');
  let asked: unknown;
  const q = { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async (o: unknown) => ((asked = o), full) };
  assert.equal(await usageCallOn(q)!(), full);
  assert.deepEqual(asked, { skipBehaviors: true }, 'never the local transcript scan');
});

// ---------------------------------------------------------------- merging

test('merge: a reading fills both windows; the newest per window wins against rate_limit_event', () => {
  const reading = parseUsageResponse(full, AT) as Extract<UsageReading, { kind: 'reading' }>;
  const merged = mergeUsageReading({ overage: { status: 'allowed', at: '2026-12-02T00:00:00.000Z' } }, reading);
  assert.equal(merged.five_hour?.utilization, 37.5);
  assert.equal(merged.five_hour?.source, 'usage');
  assert.equal(merged.seven_day?.status, 'allowed');
  assert.ok(merged.overage, 'a window the reading did not mention stays');

  // An event heard after the reading wins (and says so).
  const later = '2026-12-03T01:05:00.000Z';
  const ev = mergeLimitEvent(merged, 'five_hour', { status: 'allowed_warning', utilization: 81, resetsAt: '2026-12-03T04:00:00.000Z', at: later });
  assert.deepEqual(ev.five_hour, { status: 'allowed_warning', utilization: 81, resetsAt: '2026-12-03T04:00:00.000Z', at: later, source: 'event' });

  // An older reading never replaces that newer event.
  const stale = mergeUsageReading(ev, reading);
  assert.equal(stale.five_hour?.utilization, 81);
  assert.equal(stale.five_hour?.source, 'event');

  // A newer reading replaces it.
  const newer = mergeUsageReading(ev, { ...reading, at: '2026-12-03T01:10:00.000Z' });
  assert.equal(newer.five_hour?.utilization, 37.5);
  assert.equal(newer.five_hour?.source, 'usage');

  // A reading at 100 percent is the limit reached.
  const capped = mergeUsageReading(undefined, { ...reading, windows: { five_hour: { utilization: 100 } } });
  assert.equal(capped.five_hour?.status, 'rejected');
});

test('merge: an event without a percent keeps the known percent for the same window, not for a new one', () => {
  const reset = '2026-12-03T04:00:00.000Z';
  const base = { five_hour: { status: 'allowed' as const, utilization: 40, resetsAt: reset, at: AT, source: 'usage' as const } };
  const same = mergeLimitEvent(base, 'five_hour', { status: 'allowed', resetsAt: reset, at: '2026-12-03T01:02:00.000Z' });
  assert.equal(same.five_hour?.utilization, 40);
  const rolled = mergeLimitEvent(base, 'five_hour', { status: 'allowed', resetsAt: '2026-12-03T09:00:00.000Z', at: '2026-12-03T05:00:00.000Z' });
  assert.equal(rolled.five_hour?.utilization, undefined, 'a new window says nothing about the old percent');
  const older = mergeLimitEvent(base, 'five_hour', { status: 'rejected', at: '2026-12-03T00:00:00.000Z' });
  assert.equal(older.five_hour?.status, 'allowed', 'an event older than the reading does not win');
});

// ---------------------------------------------------------------- the card's words

test('the card: exact percents, reset times, amber from 80, red at 100, per-model rows only when present', () => {
  const NOW = Date.parse(AT);
  const clock = (iso: string) => new Date(iso).toISOString().slice(11, 16);
  const reading = parseUsageResponse(full, AT) as Extract<UsageReading, { kind: 'reading' }>;
  const bars = limitBars({ limits: mergeUsageReading(undefined, reading), usage: { available: true, models: reading.models } }, NOW, clock);
  assert.deepEqual(
    bars.map((b) => [b.key, b.pct, b.tone, !!b.extra]),
    [
      ['five_hour', 37.5, 'ok', false],
      ['seven_day', 56, 'ok', false],
      ['seven_day_sonnet', 12, 'ok', true],
      ['model:Fable', 4, 'ok', true],
    ],
  );
  assert.equal(bars[0].resetText, 'Resets 04:00');
  const near = limitBars({ limits: { five_hour: { status: 'allowed', utilization: 79, at: AT }, seven_day: { status: 'allowed', utilization: 80, at: AT } } }, NOW, clock);
  assert.deepEqual(near.map((b) => b.tone), ['ok', 'near']);
  assert.equal(near[1].text, '80% used', 'near the limit still shows the exact percent');
  const at = limitBars({ limits: { five_hour: { status: 'allowed', utilization: 100, at: AT }, seven_day: { status: 'rejected', at: AT } } }, NOW, clock);
  assert.deepEqual(at.map((b) => b.tone), ['at', 'at']);
  const off = limitBars({ usage: { available: false } }, NOW, clock);
  assert.equal(off.length, 1, 'said once, not once per window');
  assert.match(off[0].text, /do not apply to this sign-in/);
  // F-05: a sign-in the plan limits do not apply to never shows a percent next to that sentence, even with a run's report on file.
  const both = limitBars({ limits: { five_hour: { status: 'allowed', utilization: 42, at: AT }, seven_day: { status: 'allowed', utilization: 10, at: AT } }, usage: { available: false } }, NOW, clock);
  assert.deepEqual(both.map((b) => [b.key, b.pct, b.tone]), [['plan', undefined, 'unknown']]);
  assert.match(both[0].text, /do not apply to this sign-in/);
  assert.equal(updatedAgo(AT, NOW + 20_000), 'Updated just now');
  assert.equal(updatedAgo(AT, NOW + 2 * 60_000 + 5_000), 'Updated 2 min ago');
  assert.equal(updatedAgo(AT, NOW + 3 * 3_600_000), 'Updated 3 h ago');
  assert.equal(updatedAgo(undefined, NOW), '');
});

// ---------------------------------------------------------------- the refresher

function harness(opts: { clients?: number; answer?: () => unknown; slow?: boolean } = {}) {
  let clock = Date.parse(AT);
  let calls = 0;
  const applied: UsageReading[] = [];
  let release: () => void = () => undefined;
  const fetch: UsageFetcher = async (signal) => {
    calls++;
    if (opts.slow) {
      await new Promise<void>((resolve, reject) => {
        release = resolve;
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return { raw: opts.answer ? opts.answer() : full, via: 'probe' };
  };
  const clients = { n: opts.clients ?? 0 };
  const r = createUsageRefresher({
    fetch,
    apply: (reading) => applied.push(reading),
    clients: () => clients.n,
    log: quiet,
    now: () => clock,
    timing: { tickMs: 3_600_000, timeoutMs: 20_000 },
  });
  const settle = () => new Promise((res) => setImmediate(res));
  return {
    r,
    applied,
    clients,
    calls: () => calls,
    advance: (ms: number) => (clock += ms),
    release: () => release(),
    settle,
  };
}

test('schedule: asks on start, then every 5 min with a browser connected and every 15 min without', async () => {
  const h = harness({ clients: 1 });
  h.r.start();
  await h.settle();
  assert.equal(h.calls(), 1, 'on start');
  h.advance(4 * 60_000);
  h.r.tick();
  await h.settle();
  assert.equal(h.calls(), 1, 'not before 5 minutes');
  h.advance(60_000);
  h.r.tick();
  await h.settle();
  assert.equal(h.calls(), 2, 'at 5 minutes with a browser');
  h.clients.n = 0;
  h.advance(10 * 60_000);
  h.r.tick();
  await h.settle();
  assert.equal(h.calls(), 2, 'no browser: not before 15 minutes');
  h.advance(5 * 60_000);
  h.r.tick();
  await h.settle();
  assert.equal(h.calls(), 3);
  h.r.stop();
  assert.equal(h.applied.length, 3);
  assert.ok(h.applied.every((a) => a.kind === 'reading'));
});

test('after a run: at once, at most once a minute, and not again for 5 minutes after a busy answer', async () => {
  let busy = false;
  let broken = false;
  const h = harness({ answer: () => (broken ? 'not json' : busy ? { ...full, rate_limits: null } : full) });
  h.r.runEnded();
  await h.settle();
  assert.equal(h.calls(), 1, 'a run ended: asked at once');
  h.advance(10_000);
  h.r.runEnded();
  h.advance(50_000);
  h.r.tick();
  await h.settle();
  assert.equal(h.calls(), 1, 'a run end within a minute of a full reading asks nothing');

  // Without a fresh reading, run ends are coalesced to one ask a minute.
  broken = true;
  h.advance(60_000);
  h.r.runEnded();
  await h.settle();
  assert.equal(h.calls(), 2);
  assert.equal(h.applied.at(-1)?.kind, 'unknown_shape');
  broken = false;
  busy = true;
  h.advance(5 * 60_000); // past the backoff a changed answer also sets
  h.r.runEnded();
  await h.settle();
  assert.equal(h.calls(), 3);
  assert.equal(h.applied.at(-1)?.kind, 'no_data');
  h.advance(2 * 60_000);
  h.r.runEnded();
  h.r.tick();
  await h.settle();
  assert.equal(h.calls(), 3, 'busy: no automatic ask for 5 minutes');
  h.r.runEnded(); // a second run end while waiting joins the same ask
  busy = false;
  h.advance(3 * 60_000);
  h.r.tick();
  h.r.tick();
  await h.settle();
  assert.equal(h.calls(), 4, 'after the backoff the waiting run ends go, as one ask');
  assert.equal(h.applied.at(-1)?.kind, 'reading');
});

test('a live turn: asked at once even while the service is busy, once a minute at most, and a run end right after is skipped', async () => {
  const h = harness({ answer: () => ({ ...full, rate_limits: null }) });
  await h.r.manual(); // the service is busy: a no_data answer and the 5 minute backoff
  assert.equal(h.applied.at(-1)?.kind, 'no_data');
  let liveAsks = 0;
  const live = async () => {
    liveAsks++;
    return full; // the run's own process answers from its response headers
  };
  h.advance(5_000);
  h.r.liveTurn(live);
  await h.settle();
  assert.equal(liveAsks, 1, 'the backoff does not hold back the live process');
  assert.equal(h.applied.at(-1)?.kind, 'reading');
  h.advance(20_000);
  h.r.liveTurn(live);
  await h.settle();
  assert.equal(liveAsks, 1, 'not again within the minute');
  h.r.runEnded();
  h.r.tick();
  await h.settle();
  assert.equal(h.calls(), 1, 'the run end right after a fresh reading asks nothing more');
  h.advance(60_000);
  h.r.liveTurn(live);
  await h.settle();
  assert.equal(liveAsks, 2);
  // The turn ended under the ask: falls back to the usual fetcher.
  h.advance(60_000);
  h.r.liveTurn(async () => {
    throw new Error('Query closed before response received');
  });
  await h.settle();
  assert.equal(h.calls(), 2, 'fell back to the probe');
});

test('never two at once: a tick, a run end and the button while asking all share the one ask', async () => {
  const h = harness({ slow: true });
  h.r.runEnded();
  assert.equal(h.r.info().refreshing, true);
  h.r.tick();
  h.r.runEnded();
  const button = h.r.manual();
  await h.settle();
  assert.equal(h.calls(), 1);
  h.release();
  const res = await button;
  assert.equal(res.ok, true);
  assert.equal(h.calls(), 1);
  assert.equal(h.r.info().refreshing, false);
  assert.equal(h.applied.length, 1);
});

test('gives up after 20 s and keeps the earlier readings (a failed reading, with the reason)', async () => {
  const h = harness({ slow: true });
  const realSetTimeout = globalThis.setTimeout;
  // Fire the 20 s give-up timer at once: the refresher's own timer, not a real wait.
  (globalThis as { setTimeout: unknown }).setTimeout = ((fn: () => void, ms: number) => realSetTimeout(fn, ms >= 20_000 ? 0 : ms)) as typeof setTimeout;
  try {
    h.r.runEnded();
    await new Promise((res) => realSetTimeout(res, 20));
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.equal(h.applied.length, 1);
  const last = h.applied[0];
  assert.equal(last.kind, 'failed');
  assert.match(last.kind === 'failed' ? last.error : '', /no answer in 20 s/);
  assert.equal(h.r.info().refreshing, false);
});

test('the button: once per 30 s, with the wait in plain words', async () => {
  const h = harness();
  const first = await h.r.manual();
  assert.equal(first.ok, true);
  assert.ok(h.r.info().nextManualAt, 'the card knows when the button works again');
  h.advance(12_000);
  const second = await h.r.manual();
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.match(second.why, /Try again in 18 s/);
    assert.equal(second.retryInMs, 18_000);
  }
  assert.equal(h.calls(), 1);
  h.advance(18_000);
  const third = await h.r.manual();
  assert.equal(third.ok, true);
  assert.equal(h.calls(), 2);
  assert.equal(h.r.info().nextManualAt !== undefined, true);
});

test('a failing fetcher or a changed answer never throws out of the refresher', async () => {
  const h = harness({ answer: () => ({ surprise: true }) });
  await h.r.manual();
  assert.equal(h.applied.at(-1)?.kind, 'unknown_shape');
  const boom = createUsageRefresher({
    fetch: async () => {
      throw new Error('Claude Code would not start');
    },
    apply: (r) => h.applied.push(r),
    clients: () => 0,
    log: quiet,
  });
  const res = await boom.manual();
  assert.equal(res.ok, true);
  const last = h.applied.at(-1);
  assert.equal(last?.kind, 'failed');
  assert.match(noteFor(last!) ?? '', /would not start/);
});
