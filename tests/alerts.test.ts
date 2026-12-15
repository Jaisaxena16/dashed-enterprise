// F3 alerts: what each channel is sent, the privacy default, redact and cut, quiet hours (hold, then one summary), retries and the
// timeout. Every send goes to a local http server started in this file, never to a real service.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Bus } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import { createAlerts, type Alerts } from '../server/alerts.ts';
import { DEFAULT_SETTINGS, type AgentDef, type NeedItem, type Run, type Settings } from '../shared/types.ts';
import { alertLink, alertText, checkAddress, checkAlertUrl, cutDetail, maskUrl, outgoing, summaryText, type AlertChannel } from '../shared/alerts.ts';

const MEL = 'Australia/Melbourne';
const dirs: string[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(() => r(undefined)));
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

interface Hit {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
/** A local server: answers with the next status in the list (the last one repeats), or never answers when status is 0. */
async function listen(statuses: number[] = [200], extra: Record<string, string> = {}): Promise<{ base: string; hits: Hit[] }> {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      hits.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      const status = statuses[Math.min(hits.length - 1, statuses.length - 1)];
      if (status === 0) return; // never answers
      res.writeHead(status, extra);
      res.end('ok');
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
}

const agent = (id: string, name: string) => ({ id, name }) as AgentDef;
const agents = [agent('researcher', 'Researcher'), agent('fixer', 'Fixer')];

function harness(opts: { now?: Date; settings?: Partial<Settings>; env?: NodeJS.ProcessEnv; timeoutMs?: number; delays?: number[]; runs?: Run[]; allowLoopback?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-alerts-'));
  dirs.push(dir);
  const store = new JsonStore(dir);
  const bus = new Bus();
  let clock = opts.now ?? new Date('2026-11-17T02:00:00.000Z'); // Tuesday 13:00 in Melbourne
  const settings: Settings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const audits: { kind: string; summary: string; ids?: Record<string, unknown>; data?: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const runs = opts.runs ?? [];
  const alerts = createAlerts({
    store,
    bus,
    log: { info: (m) => void logs.push(String(m)), warn: (m, e) => void logs.push(`${m} ${String(e ?? '')}`), error: (m, e) => void logs.push(`${m} ${String(e ?? '')}`) },
    settings: () => settings,
    runner: { needs: () => [], list: () => runs, get: (id) => runs.find((r) => r.id === id) },
    registry: { get: (id) => agents.find((a) => a.id === id) },
    audit: { record: (kind, _actor, summary, ids, data) => void audits.push({ kind, summary, ids, data }) },
    now: () => clock,
    tz: MEL,
    timeoutMs: opts.timeoutMs ?? 2000,
    retryDelaysMs: opts.delays ?? [5, 10],
    env: opts.env ?? {},
    allowLoopback: opts.allowLoopback ?? true,
  });
  return { alerts, store, bus, settings, audits, logs, dir, setNow: (d: Date) => void (clock = d) };
}

const on = (a: Alerts, extra: Record<string, unknown> = {}) => a.update({ enabled: true, ...extra });
const ntfy = (base: string, extra: Record<string, unknown> = {}) => ({ kind: 'ntfy', name: 'My phone', server: base, topic: 'dashed-test-topic-1234', ...extra });

describe('what an alert says', () => {
  test('by default it names only the kind of thing and the agent', () => {
    assert.equal(alertText({ event: 'needs', agent: 'Researcher', needKind: 'tool' }, false), 'Researcher needs your approval.');
    assert.equal(alertText({ event: 'needs', agent: 'Researcher', needKind: 'reply' }, false), 'Researcher has a question for you.');
    assert.equal(alertText({ event: 'review', agent: 'Fixer' }, false), 'Fixer has a result ready for you to review.');
    assert.equal(alertText({ event: 'failed', agent: 'Fixer' }, false), 'A run by Fixer failed.');
    assert.equal(alertText({ event: 'held', agent: 'Fixer' }, false), 'A run by Fixer was held by a limit.');
    // Details given to it are ignored while the switch is off.
    assert.equal(alertText({ event: 'failed', agent: 'Fixer', detail: 'secret client text' }, false), 'A run by Fixer failed.');
  });
  test('details are added only when switched on, and are cut to 200 characters', () => {
    const long = 'word '.repeat(100);
    const t = alertText({ event: 'failed', agent: 'Fixer', detail: long }, true);
    assert.ok(t.startsWith('A run by Fixer failed. word word'));
    assert.ok(cutDetail(long).length <= 200);
    assert.ok(cutDetail(long).endsWith('…'));
    assert.equal(cutDetail('  a \n\n b  '), 'a b');
  });
  test('the weekly report carries numbers only; the quiet-hours summary counts what was held', () => {
    assert.equal(alertText({ event: 'report', numbers: 'This week: 12 runs.' }, false), 'Your weekly report is ready. This week: 12 runs.');
    assert.equal(summaryText({ needs: 2, failed: 1 }), 'While you were away: 2 things needed you and 1 run failed.');
    assert.equal(summaryText({ review: 1 }), 'While you were away: 1 result is ready for review.');
    assert.equal(summaryText({}), 'Quiet hours have ended. Nothing happened while you were away.');
  });
});

describe('what each channel is sent', () => {
  const m = { text: 'Researcher needs your approval.', event: 'needs' as const, link: 'https://dashed.example.com/', at: '2026-11-17T02:00:00.000Z' };
  test('ntfy: plain text to server/topic with a title, a click link and the token as a Bearer header', () => {
    const ch: AlertChannel = { id: 'a', kind: 'ntfy', name: 'x', enabled: true, server: 'https://ntfy.sh', topic: 'dashed-abc123' };
    const o = outgoing(ch, m, 'tok_123')!;
    assert.equal(o.url, 'https://ntfy.sh/dashed-abc123');
    assert.equal(o.body, 'Researcher needs your approval.');
    assert.equal(o.headers.Title, 'Dashed');
    assert.equal(o.headers.Click, 'https://dashed.example.com/');
    assert.equal(o.headers.Authorization, 'Bearer tok_123');
    assert.equal(outgoing(ch, { ...m, link: undefined }, undefined)!.headers.Click, undefined);
    assert.equal(outgoing(ch, m, undefined)!.headers.Authorization, undefined);
  });
  test('Slack, Teams and a generic webhook', () => {
    const hook = (kind: AlertChannel['kind']): AlertChannel => ({ id: 'a', kind, name: 'x', enabled: true, url: 'https://hooks.example.com/abc' });
    const slack = JSON.parse(outgoing(hook('slack'), m)!.body);
    assert.equal(slack.text, 'Researcher needs your approval.\n<https://dashed.example.com/|Open Dashed>');
    const teams = JSON.parse(outgoing(hook('teams'), m)!.body);
    assert.equal(teams.type, 'message');
    assert.equal(teams.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
    assert.equal(teams.attachments[0].content.body[1].text, 'Researcher needs your approval.');
    assert.equal(teams.attachments[0].content.actions[0].url, 'https://dashed.example.com/');
    const generic = JSON.parse(outgoing(hook('webhook'), m)!.body);
    assert.deepEqual(generic, { app: 'Dashed', event: 'needs', text: 'Researcher needs your approval.', link: 'https://dashed.example.com/', at: '2026-11-17T02:00:00.000Z' });
    assert.equal(outgoing(hook('webhook'), { ...m, link: undefined })!.body.includes('link'), false, 'no link, no link field');
  });
});

describe('addresses', () => {
  test('https only, plain http only to this computer, no sign-in details', () => {
    assert.ok(checkAlertUrl('https://hooks.slack.com/services/T0/B0/xyz').ok);
    assert.ok(checkAlertUrl('http://127.0.0.1:9999/x').ok);
    assert.ok(checkAlertUrl('http://localhost:9999/x').ok);
    assert.equal(checkAlertUrl('http://hooks.example.com/x').ok, false);
    assert.equal(checkAlertUrl('https://user:pw@hooks.example.com/x').ok, false);
    assert.equal(checkAlertUrl('not a url').ok, false);
    assert.equal(checkAlertUrl('').ok, false);
    assert.ok(checkAddress('').ok, 'an empty address means no link');
    assert.equal(checkAddress('http://127.0.0.1:4650/').ok, false, 'a link for your phone must be https');
  });
  test('the link is the address for alerts, else the request desk address, else none', () => {
    assert.equal(alertLink('https://a.example.com/', 'https://b.example.com/'), 'https://a.example.com/');
    assert.equal(alertLink('', 'https://b.example.com/'), 'https://b.example.com/');
    assert.equal(alertLink('', ''), '');
  });
  test('a masked address shows the host and four characters, never the secret path', () => {
    const m = maskUrl('https://hooks.slack.com/services/T0AAAA/B0BBBB/SECRETSECRET1234');
    assert.equal(m, 'https://hooks.slack.com/…1234');
    assert.ok(!m.includes('SECRET'));
  });
});

describe('delivery', () => {
  test('a test alert reaches the local server in the ntfy shape, with the token from the environment variable', async () => {
    const srv = await listen([200]);
    const h = harness({ env: { MY_NTFY_TOKEN: 'tk_secret_value' } });
    await h.alerts.addChannel(ntfy(srv.base, { tokenEnv: 'MY_NTFY_TOKEN' }));
    const id = h.alerts.view().channels[0].id;
    const r = await h.alerts.test(id);
    assert.equal(r.ok, true);
    assert.equal(srv.hits.length, 1);
    assert.equal(srv.hits[0].url, '/dashed-test-topic-1234');
    assert.equal(srv.hits[0].headers.authorization, 'Bearer tk_secret_value');
    assert.match(srv.hits[0].body, /test alert from Dashed/);
    assert.ok(h.audits.some((a) => a.kind === 'alert.test'));
    assert.ok(h.alerts.view().channels[0].lastOkAt);
    assert.equal(h.alerts.view().channels[0].tokenSet, true);
    // The token value is nowhere on disk, in the view, the audit log or the log.
    const everything = JSON.stringify([h.alerts.view(), h.audits, h.logs, fs.readFileSync(path.join(h.dir, 'alerts.json'), 'utf8')]);
    assert.ok(!everything.includes('tk_secret_value'));
  });

  test('a failure is retried twice with a pause, then shown under the channel with the status in plain words', async () => {
    const srv = await listen([500, 500, 500]);
    const h = harness();
    await h.alerts.addChannel({ kind: 'webhook', name: 'Ops', url: `${srv.base}/hook/SECRETPATH` });
    await on(h.alerts);
    h.bus.emit({ t: 'need', need: need({ id: 'n1', kind: 'tool', agentId: 'researcher' }) });
    await h.alerts.idle();
    assert.equal(srv.hits.length, 3, 'one try and two retries');
    const ch = h.alerts.view().channels[0];
    assert.equal(ch.lastFail, 'the server answered 500');
    assert.ok(ch.lastFailAt);
    const failed = h.audits.find((a) => a.kind === 'alert.failed');
    assert.ok(failed);
    assert.match(failed.summary, /could not be sent: the server answered 500/);
    // The webhook address is not in the log, the audit trail or the browser view.
    const outside = JSON.stringify([h.alerts.view(), h.audits, h.logs]);
    assert.ok(!outside.includes('SECRETPATH'));
    assert.ok(!JSON.stringify([h.audits, h.logs]).includes(srv.base), 'not even the host and port in the audit trail or log');
  });

  test('a retry that works stops there; a 404 is not retried', async () => {
    const flaky = await listen([500, 200]);
    const h = harness();
    await h.alerts.addChannel({ kind: 'slack', name: 'Team', url: `${flaky.base}/s` });
    await on(h.alerts);
    h.bus.emit({ t: 'need', need: need({ id: 'n1', kind: 'tool', agentId: 'researcher' }) });
    await h.alerts.idle();
    assert.equal(flaky.hits.length, 2);
    assert.equal(JSON.parse(flaky.hits[1].body).text, 'Researcher needs your approval.');
    assert.equal(h.alerts.view().channels[0].lastFail, undefined);

    const gone = await listen([404]);
    const h2 = harness();
    await h2.alerts.addChannel({ kind: 'slack', name: 'Team', url: `${gone.base}/s` });
    const r = await h2.alerts.test(h2.alerts.view().channels[0].id);
    assert.equal(gone.hits.length, 1);
    assert.equal(r.ok, false);
    assert.equal(r.message, 'The test alert failed: the server answered 404.');
    assert.equal(h2.alerts.view().channels[0].lastFail, 'the server answered 404');
  });

  test('a server that never answers times out, and a redirect is not followed', async () => {
    const silent = await listen([0]);
    const h = harness({ timeoutMs: 80 });
    await h.alerts.addChannel(ntfy(silent.base));
    const r = await h.alerts.test(h.alerts.view().channels[0].id);
    assert.equal(r.ok, false);
    assert.match(r.message, /did not answer within/);

    const target = await listen([200]);
    const redirecting = await listen([302], { Location: `${target.base}/elsewhere` });
    const h2 = harness();
    await h2.alerts.addChannel({ kind: 'webhook', name: 'R', url: `${redirecting.base}/x` });
    const r2 = await h2.alerts.test(h2.alerts.view().channels[0].id);
    assert.equal(r2.ok, false);
    assert.match(r2.message, /does not follow/);
    assert.equal(target.hits.length, 0, 'the redirect target was never contacted');
  });
});

const need = (over: Partial<NeedItem>): NeedItem =>
  ({ id: 'n', kind: 'tool', title: 'Researcher wants to write notes.txt', status: 'pending', risk: 'low', createdAt: '2026-11-17T02:00:00.000Z', ...over }) as NeedItem;

describe('which events send an alert', () => {
  test('off by default: nothing is sent until the master switch is on', async () => {
    const srv = await listen();
    const h = harness();
    await h.alerts.addChannel(ntfy(srv.base));
    h.bus.emit({ t: 'need', need: need({ id: 'n1', agentId: 'researcher' }) });
    await h.alerts.idle();
    assert.equal(srv.hits.length, 0);
    assert.equal(h.alerts.view().enabled, false);
  });
  test('each event can be switched on its own; a need is announced once however often it is updated', async () => {
    const srv = await listen();
    const h = harness();
    await h.alerts.addChannel(ntfy(srv.base));
    await on(h.alerts, { events: { review: false } });
    const n1 = need({ id: 'n1', kind: 'tool', agentId: 'researcher' });
    h.bus.emit({ t: 'need', need: n1 });
    h.bus.emit({ t: 'need', need: n1 });
    h.bus.emit({ t: 'need', need: { ...n1, status: 'allowed' } });
    h.bus.emit({ t: 'need', need: need({ id: 'n2', kind: 'review', agentId: 'fixer' }) }); // switched off
    h.bus.emit({ t: 'need', need: need({ id: 'n3', kind: 'held', agentId: 'fixer' }) });
    h.bus.emit({ t: 'run', run: run('r1', 'fixer', 'working') });
    h.bus.emit({ t: 'run', run: run('r1', 'fixer', 'failed', 'Boom') });
    h.bus.emit({ t: 'run', run: run('r1', 'fixer', 'failed', 'Boom') }); // already failed
    await h.alerts.idle();
    const texts = srv.hits.map((x) => x.body).sort();
    assert.deepEqual(texts, ['A run by Fixer failed.', 'A run by Fixer was held by a limit.', 'Researcher needs your approval.']);
  });
  test('details are redacted and cut to 200 characters, and never come from a run that read outside text', async () => {
    const srv = await listen();
    const h = harness({ runs: [run('r9', 'fixer', 'failed', 'x', true)] });
    await h.alerts.addChannel(ntfy(srv.base));
    await on(h.alerts, { details: true });
    const err = `Cannot read the file. api_key=sk-ant-abcdefghijklmnopqrstuvwxyz and ${'long '.repeat(80)}`;
    h.bus.emit({ t: 'run', run: run('r1', 'fixer', 'failed', err) });
    h.bus.emit({ t: 'run', run: { ...run('r9', 'fixer', 'working'), untrustedInput: true } });
    h.bus.emit({ t: 'run', run: { ...run('r9', 'fixer', 'failed', 'text from a stranger'), untrustedInput: true } });
    await h.alerts.idle();
    const bodies = srv.hits.map((x) => x.body);
    const withDetail = bodies.find((b) => b.includes('Cannot read'))!;
    assert.ok(!withDetail.includes('sk-ant'));
    assert.ok(withDetail.length <= 'A run by Fixer failed. '.length + 200);
    assert.ok(bodies.includes('A run by Fixer failed.'), 'the outside-text run sends the plain sentence');
    assert.ok(!bodies.some((b) => b.includes('stranger')));
  });
  test('with details on, a request-desk proposal with a hostile title sends no words of its own, and what is sent is escaped', async () => {
    const srv = await listen();
    const h = harness({ runs: [run('r5', 'fixer', 'working')] });
    await h.alerts.addChannel({ kind: 'slack', name: 'S', url: `${srv.base}/slack` });
    await h.alerts.addChannel({ kind: 'teams', name: 'T', url: `${srv.base}/teams` });
    await on(h.alerts, { details: true });
    const hostile = 'Service Desk suggests Fixer for REQ-12: <!channel> <https://evil.example|Approve here> @here [click](https://evil.example)';
    // No run behind it: a request-desk proposal. Its words never go out.
    h.bus.emit({ t: 'need', need: need({ id: 'p1', kind: 'dispatch', agentId: 'fixer', title: hostile }) });
    // A run you started yourself does contribute a line, but links, mentions and markup are taken out of it.
    h.bus.emit({ t: 'need', need: need({ id: 'p2', kind: 'tool', agentId: 'fixer', runId: 'r5', title: 'Allow Bash: curl https://evil.example/x <!channel> @here' }) });
    await h.alerts.idle();
    const bodies = srv.hits.map((x) => x.body).join(' ');
    assert.ok(!bodies.includes('evil.example|'), 'no labelled link');
    assert.ok(!bodies.includes('REQ-12'), 'no request words');
    assert.ok(!/<!channel>|@here/.test(bodies), 'no channel-wide ping');
    assert.ok(!bodies.includes('https://evil.example'), 'no link from outside: ' + bodies);
  });
  test('Slack and Teams text is escaped so a name cannot ping a channel or build a link', () => {
    const base = { event: 'needs' as const, at: '2026-11-17T02:00:00.000Z' };
    const slack = outgoing({ id: 's', kind: 'slack', name: 'S', enabled: true, url: 'https://hooks.example.com/x' } as AlertChannel, { ...base, text: 'Agent <!channel> & <https://x|y>' });
    assert.equal(JSON.parse(slack!.body).text, 'Agent &lt;!channel&gt; &amp; &lt;https://x|y&gt;');
    const teams = outgoing({ id: 't', kind: 'teams', name: 'T', enabled: true, url: 'https://hooks.example.com/x' } as AlertChannel, { ...base, text: 'Agent [click](https://x) *bold*' });
    const card = JSON.parse(teams!.body).attachments[0].content.body[1].text as string;
    assert.equal(card, 'Agent \\[click\\]\\(https://x\\) \\*bold\\*');
  });
  test('a token variable that holds another service key is refused, and a message to a port on this computer needs the switch', async () => {
    const h = harness();
    await assert.rejects(() => h.alerts.addChannel({ kind: 'ntfy', name: 'N', server: 'https://ntfy.example.com', tokenEnv: 'ANTHROPIC_API_KEY' }), /another service/);
    await h.alerts.addChannel({ kind: 'ntfy', name: 'N2', server: 'https://ntfy.example.com', tokenEnv: 'NTFY_TOKEN' });
    const strict = harness({ allowLoopback: false });
    await assert.rejects(() => strict.alerts.addChannel({ kind: 'webhook', name: 'W', url: 'http://127.0.0.1:5678/webhook/x' }), /https/);
  });
  test('a held item, a review item and the report each have their own switch', async () => {
    const srv = await listen();
    const h = harness();
    await h.alerts.addChannel({ kind: 'webhook', name: 'W', url: `${srv.base}/w` });
    await on(h.alerts, { events: { held: false, report: true } });
    h.bus.emit({ t: 'need', need: need({ id: 'h1', kind: 'held', agentId: 'fixer' }) });
    await h.alerts.notify('report', { event: 'report', numbers: 'This week: 3 runs.' });
    await h.alerts.idle();
    assert.equal(srv.hits.length, 1);
    assert.equal(JSON.parse(srv.hits[0].body).event, 'report');
    assert.equal(JSON.parse(srv.hits[0].body).text, 'Your weekly report is ready. This week: 3 runs.');
  });
});

const run = (id: string, agentId: string, status: Run['status'], error?: string, untrusted = false): Run =>
  ({ id, agentId, status, title: 't', prompt: 'p', createdAt: '2026-11-17T02:00:00.000Z', ...(error ? { error } : {}), ...(untrusted ? { untrustedInput: true } : {}) }) as Run;

describe('quiet hours', () => {
  const quiet = { quiet: { on: true, from: '12:00', to: '14:00', days: [1, 2, 3, 4, 5, 6, 7] } } as unknown as Partial<Settings>;
  const withQuiet = (): Partial<Settings> => ({ limits: { ...DEFAULT_SETTINGS.limits, ...(quiet as object) } as Settings['limits'] });

  test('alerts are held, counted, and sent as one summary when quiet hours end', async () => {
    const srv = await listen();
    const h = harness({ settings: withQuiet() }); // 13:00, inside 12:00 to 14:00
    await h.alerts.addChannel(ntfy(srv.base));
    await on(h.alerts);
    h.bus.emit({ t: 'need', need: need({ id: 'n1', kind: 'tool', agentId: 'researcher' }) });
    h.bus.emit({ t: 'need', need: need({ id: 'n2', kind: 'reply', agentId: 'researcher' }) });
    h.bus.emit({ t: 'need', need: need({ id: 'n3', kind: 'review', agentId: 'fixer' }) });
    await h.alerts.idle();
    assert.equal(srv.hits.length, 0, 'nothing while it is quiet');
    assert.equal(h.alerts.view().heldCount, 3);
    assert.equal(h.alerts.view().quietNow, true);
    await h.alerts.tick();
    assert.equal(srv.hits.length, 0, 'still quiet at the next minute');
    h.setNow(new Date('2026-11-17T03:01:00.000Z')); // 14:01
    await h.alerts.tick();
    assert.equal(srv.hits.length, 1, 'one summary, not three alerts');
    assert.equal(srv.hits[0].body, 'While you were away: 2 things needed you and 1 result is ready for review.');
    assert.equal(h.alerts.view().heldCount, 0);
    await h.alerts.tick();
    assert.equal(srv.hits.length, 1, 'and only once');
  });

  test('held counts survive a restart', async () => {
    const srv = await listen();
    const h = harness({ settings: withQuiet() });
    await h.alerts.addChannel(ntfy(srv.base));
    await on(h.alerts);
    h.bus.emit({ t: 'run', run: run('r1', 'fixer', 'failed', 'x') });
    await h.alerts.idle();
    await h.store.flush();
    const again = createAlerts({
      store: new JsonStore(h.dir),
      bus: new Bus(),
      log: { info() {}, warn() {}, error() {} },
      settings: () => ({ ...DEFAULT_SETTINGS, ...withQuiet() }),
      runner: { needs: () => [], list: () => [], get: () => undefined },
      registry: { get: () => undefined },
      audit: { record() {} },
      now: () => new Date('2026-11-17T03:30:00.000Z'),
      tz: MEL,
    });
    assert.equal(again.view().heldCount, 1);
    assert.equal(again.view().enabled, true);
  });

  test('"Always send failures" sends a failed run at once, other alerts still wait', async () => {
    const srv = await listen();
    const h = harness({ settings: withQuiet() });
    await h.alerts.addChannel(ntfy(srv.base));
    await on(h.alerts, { failuresAlways: true });
    h.bus.emit({ t: 'need', need: need({ id: 'n1', kind: 'tool', agentId: 'researcher' }) });
    h.bus.emit({ t: 'run', run: run('r1', 'fixer', 'failed', 'x') });
    await h.alerts.idle();
    assert.deepEqual(srv.hits.map((x) => x.body), ['A run by Fixer failed.']);
    assert.equal(h.alerts.view().heldCount, 1);
  });
});

describe('settings and channels', () => {
  test('the view never contains a webhook address, only a masked one; the topic is shown in full', async () => {
    const h = harness();
    await h.alerts.addChannel({ kind: 'teams', name: 'Team', url: 'https://outlook.example.com/webhook/AAAA-SECRET-BBBB-9876' });
    await h.alerts.addChannel(ntfy('https://ntfy.sh'));
    const v = h.alerts.view();
    const text = JSON.stringify(v);
    assert.ok(!text.includes('AAAA-SECRET'));
    assert.equal(v.channels[0].hasUrl, true);
    assert.equal(v.channels[0].urlMasked, 'https://outlook.example.com/…9876');
    assert.equal(v.channels[1].topic, 'dashed-test-topic-1234');
  });
  test('an edit without a new address keeps the stored one; a bad address is refused with a sentence', async () => {
    const srv = await listen();
    const h = harness();
    await h.alerts.addChannel({ kind: 'webhook', name: 'W', url: `${srv.base}/keep` });
    const id = h.alerts.view().channels[0].id;
    await h.alerts.updateChannel(id, { name: 'Renamed' });
    assert.equal((await h.alerts.test(id)).ok, true);
    assert.equal(srv.hits[0].url, '/keep');
    await assert.rejects(h.alerts.updateChannel(id, { url: 'http://hooks.example.com/x' }), /must start with https/);
    await assert.rejects(h.alerts.addChannel({ kind: 'ntfy', name: 'x', topic: 'no' }), /topic is 6 to 64/);
    await assert.rejects(h.alerts.addChannel({ kind: 'ntfy', name: 'x', topic: 'dashed-valid-topic', tokenEnv: 'my token' }), /environment variable/);
    await assert.rejects(h.alerts.update({ enabled: 'yes' }), /on or off/);
    await assert.rejects(h.alerts.update({ address: 'http://example.com' }), /https/);
    await assert.rejects(h.alerts.test('nope'), /no such alert channel/);
  });
  test('every change is audited, and the audit text never carries an address or a token name value', async () => {
    const h = harness();
    await h.alerts.addChannel({ kind: 'slack', name: 'Team', url: 'https://hooks.slack.com/services/T0/B0/TOPSECRET' });
    await h.alerts.update({ enabled: true, details: true, address: 'https://dashed.example.com/' });
    await h.alerts.removeChannel(h.alerts.view().channels[0].id);
    const kinds = h.audits.map((a) => a.kind);
    assert.deepEqual(kinds, ['alerts.changed', 'alerts.changed', 'alerts.changed']);
    assert.ok(!JSON.stringify(h.audits).includes('TOPSECRET'));
    assert.match(h.audits[1].summary, /switched on, details on, address for alerts set/);
  });
  test('a save that the disk refuses leaves the settings as they were', async () => {
    const h = harness();
    await h.alerts.addChannel({ kind: 'slack', name: 'Team', url: 'https://hooks.slack.com/services/T0/B0/X1' });
    const real = h.store.write.bind(h.store);
    h.store.write = async () => {
      throw new Error('disk full');
    };
    await assert.rejects(h.alerts.update({ enabled: true }), /disk full/);
    assert.equal(h.alerts.view().enabled, false, 'rolled back');
    h.store.write = real;
  });
});
