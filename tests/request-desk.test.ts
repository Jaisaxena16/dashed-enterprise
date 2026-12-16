// The request desk: its own listener, on a free port, with a temp data folder. Every request goes through real sockets so
// the Host check, rate limits, body cap and headers are the ones a browser meets.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import type { Settings } from '../shared/types.ts';
import { AI_NOTICE, checkDomain, checkPrivacyNotice, checkPrivacyUrl, checkPublicUrl, checkRequestDesk, DEFAULT_REQUEST_DESK, emailRule, readRequestDesk } from '../shared/request-desk.ts';
import { Bus } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import { BUSY_MESSAGE, SAVE_FAILED, DESK_CSP, GETS_PER_MINUTE, MAX_BODY_BYTES, MAX_RATE_KEYS, SUBMITS_PER_HOUR, Windows, createRequestDesk, fontCss, hostsFor, scriptJson } from '../server/request-desk.ts';
import type { RequestDesk } from '../server/request-desk.ts';
import { createRequests } from '../server/integrations/requests.ts';
import type { Requests } from '../server/integrations/requests.ts';

let tmp: string;
let settings: Settings;
let requests: Requests;
let store: JsonStore;
let desk: RequestDesk;

const log = { info() {}, warn() {}, error() {} };

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-desk-'));
  store = new JsonStore(tmp);
  settings = { ...DEFAULT_SETTINGS, requestDesk: { ...DEFAULT_SETTINGS.requestDesk, enabled: true, port: 0, bind: 'local' } };
  requests = createRequests({ store, bus: new Bus(), log, settings: () => settings });
  desk = createRequestDesk({ requests, settings: () => settings, dataDir: tmp, log, bodyTimeoutMs: 300 });
  await desk.apply();
});

afterEach(async () => {
  await desk.stop();
  await store.flush();
  fs.rmSync(tmp, { recursive: true, force: true });
});

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function call(method: string, urlPath: string, o: { host?: string; body?: string | Buffer; type?: string; port?: number } = {}): Promise<Reply> {
  const port = o.port ?? desk.port();
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: o.host ?? `127.0.0.1:${port}` };
    if (o.type) headers['Content-Type'] = o.type;
    if (o.body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(o.body));
    const r = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (o.body !== undefined) r.write(o.body);
    r.end();
  });
}

const base = () => `/r/${desk.slug()}`;
const post = (body: unknown, o: { host?: string } = {}) => call('POST', base(), { body: JSON.stringify(body), type: 'application/json', ...o });

const good = (extra: Record<string, unknown> = {}) => ({
  name: 'Alex Example',
  email: 'alex@example.com',
  kind: 'broke',
  tool: 'automations',
  title: 'Booking email did not send',
  urgency: 'blocking',
  answers: { doing: 'Booking a client visit', happened: 'No email came out', when: 'this morning' },
  website: '',
  elapsedMs: 30_000,
  ...extra,
});

describe('routing and hosts', () => {
  test('the link answers, every other path and a wrong slug are 404 with no body', async () => {
    assert.equal((await call('GET', base())).status, 200);
    for (const p of ['/', '/r', '/r/', '/r/wrong', `/r/${'a'.repeat(22)}`, '/api/state', `${base()}/nope`, `${base()}/../x`, '/index.html']) {
      const r = await call('GET', p);
      assert.equal(r.status, 404, p);
      assert.equal(r.body, '', p);
    }
    for (const m of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) assert.equal((await call(m, base())).status, 404, m);
  });

  test('a Host header that is not this computer or the public address is 404, and a public address is accepted', async () => {
    assert.equal((await call('GET', base(), { host: 'evil.example' })).status, 404);
    assert.equal((await call('GET', base(), { host: `evil.example:${desk.port()}` })).status, 404);
    assert.equal((await call('GET', base(), { host: `localhost:${desk.port()}` })).status, 200);
    assert.equal((await call('GET', base(), { host: `[::1]:${desk.port()}` })).status, 200);
    settings = { ...settings, requestDesk: { ...settings.requestDesk, publicUrl: 'https://requests.example.com' } };
    assert.equal((await call('GET', base(), { host: 'requests.example.com' })).status, 200);
    assert.equal((await call('GET', base(), { host: 'other.example.com' })).status, 404);
  });

  test('hostsFor: local mode never lists the network names, network mode does', () => {
    const o = { bind: 'local' as const, port: 4651, publicUrl: '', hostname: 'MyPC', addresses: ['192.168.1.5'] };
    assert.deepEqual([...hostsFor(o)].sort(), ['127.0.0.1:4651', '[::1]:4651', 'localhost:4651']);
    const net = hostsFor({ ...o, bind: 'network' });
    assert.ok(net.has('mypc:4651') && net.has('192.168.1.5:4651'));
    assert.ok(hostsFor({ ...o, publicUrl: 'https://x.example.com:8443' }).has('x.example.com:8443'));
  });

  test('a new link retires the old one for the form and for submitting, at once', async () => {
    const before = base();
    assert.equal((await call('GET', before)).status, 200);
    desk.newLink();
    assert.notEqual(base(), before);
    assert.equal((await call('GET', before)).status, 404);
    assert.equal((await call('POST', before, { body: JSON.stringify(good()), type: 'application/json' })).status, 404);
    assert.equal(requests.list().length, 0);
    assert.equal((await call('GET', base())).status, 200);
    assert.ok(desk.info().link.includes(desk.slug()));
    assert.equal(fs.readFileSync(path.join(tmp, 'request-desk.slug'), 'utf8').trim(), desk.slug(), 'kept across restarts');
  });

  test('a turned-off desk is not listening at all', async () => {
    const port = desk.port();
    settings = { ...settings, requestDesk: { ...settings.requestDesk, enabled: false } };
    await desk.apply();
    await assert.rejects(call('GET', base(), { port }));
    assert.equal(desk.info().running, false);
  });
});

describe('the form page', () => {
  test('is served with the exact CSP and the other headers, and config in a safe JSON block', async () => {
    settings = { ...settings, requestDesk: { ...settings.requestDesk, title: '</script><b>Hi', domains: ['example.com'] } };
    const r = await call('GET', base());
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-security-policy'], DESK_CSP);
    assert.equal(DESK_CSP, "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.match(r.headers['content-type'] ?? '', /text\/html/);
    const m = /<script type="application\/json" id="dashed-form-config">([\s\S]*?)<\/script>/.exec(r.body);
    assert.ok(m, 'config block present');
    assert.ok(!m[1].includes('<'), 'every < is escaped');
    const cfg = JSON.parse(m[1]);
    assert.equal(cfg.endpoint, base());
    assert.equal(cfg.title, '</script><b>Hi');
    assert.deepEqual(cfg.domains, ['example.com']);
    assert.equal(cfg.emailRule, emailRule(['example.com']));
    assert.ok(cfg.areas.length >= 1 && cfg.areas.every((a: { id: string; label: string }) => a.id && a.label));
    assert.doesNotMatch(r.body, /<b>Hi/, 'the title is never injected as markup');
    assert.doesNotMatch(r.body, /googleapis|gstatic|\?endpoint=|Teams/i);
    assert.doesNotMatch(r.body, /\{\{TITLE\}\}|DASHED:FONTS|DASHED:CONFIG/);
  });

  test("carries the AI line always, and the owner's privacy notice and policy link when set", async () => {
    const first = await call('GET', base());
    const cfg0 = JSON.parse(/id="dashed-form-config">([\s\S]*?)<\/script>/.exec(first.body)![1]);
    assert.equal(cfg0.aiNotice, AI_NOTICE);
    assert.equal(cfg0.privacyNotice, '');
    assert.equal(cfg0.privacyUrl, '');
    settings = { ...settings, requestDesk: { ...settings.requestDesk, privacyNotice: 'We use your <name> only to reply.', privacyUrl: 'https://example.com/privacy' } };
    const r = await call('GET', base());
    const cfg = JSON.parse(/id="dashed-form-config">([\s\S]*?)<\/script>/.exec(r.body)![1]);
    assert.equal(cfg.aiNotice, AI_NOTICE);
    assert.equal(cfg.privacyNotice, 'We use your <name> only to reply.');
    assert.equal(cfg.privacyUrl, 'https://example.com/privacy');
    assert.doesNotMatch(r.body, /<name>/, 'the notice is never injected as markup');
    // The form draws both lines on the welcome screen and again before sending, as text, with the link opened safely.
    assert.match(r.body, /fine\('fine-welcome'\)/);
    assert.match(r.body, /fine\('fine-review'\)/);
    assert.match(r.body, /h\('p',\{text:AI_NOTE\}\)/);
    assert.match(r.body, /rel:'noopener noreferrer'/);
    assert.match(r.body, /opens in a new tab/, 'screen readers are told the policy opens in a new tab');
    assert.ok(r.body.includes("PRIV.split('" + String.fromCharCode(92) + "n')"), 'each line of the notice is its own paragraph');
  });

  test('scriptJson escapes the characters that can end a script block', () => {
    const ls = String.fromCharCode(0x2028);
    const s = scriptJson({ a: '</script><!--&' + ls });
    assert.equal(/[<>&]/.test(s) || s.includes(ls), false);
    assert.deepEqual(JSON.parse(s), { a: '</script><!--&' + ls });
  });

  test('fonts come only from the fixed list of woff2 files, from this server', async () => {
    const css = fontCss(base());
    const files = [...css.matchAll(/url\(([^)]+\.woff2)\)/g)].map((m) => m[1].replace(/['"]/g, ''));
    assert.ok(files.length >= 3, 'Geist, Host Grotesk and Geist Mono');
    assert.ok(files.every((f) => f.startsWith(`${base()}/fonts/`)));
    for (const f of files) {
      const r = await call('GET', f);
      assert.equal(r.status, 200, f);
      assert.equal(r.headers['content-type'], 'font/woff2');
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
    }
    for (const bad of ['../package.json', '..%2Fpackage.json', 'geist.woff', 'x.woff2', '%2e%2e/%2e%2e/etc/passwd']) {
      assert.equal((await call('GET', `${base()}/fonts/${bad}`)).status, 404, bad);
    }
  });
});

describe('submitting', () => {
  test('a good request is stored and answered with its ref and a private status link', async () => {
    const r = await post(good());
    assert.equal(r.status, 200);
    const out = JSON.parse(r.body);
    assert.equal(out.ok, true);
    assert.equal(out.ref, 'REQ-0001');
    assert.match(out.status, new RegExp(`^${base()}/s/REQ-0001/[A-Za-z0-9_-]{22}$`));
    assert.equal(requests.list().length, 1);
    assert.equal(requests.list()[0].email, 'alex@example.com');
    assert.equal(requests.list()[0].tool, 'automations');
  });

  test('a filled honeypot, or a form with no timer at all, stores nothing and still looks like success', async () => {
    for (const extra of [{ website: 'http://spam.example' }, { elapsedMs: undefined }, { elapsedMs: 'fast' }]) {
      const r = await post(good(extra));
      assert.equal(r.status, 200);
      const out = JSON.parse(r.body);
      assert.equal(out.ok, true);
      assert.match(out.ref, /^REQ-\d{4}$/);
      assert.match(out.status, /\/s\/REQ-\d{4}\/[A-Za-z0-9_-]{22}$/);
    }
    assert.equal(requests.list().length, 0);
    // The fake status link opens nothing.
    const fake = JSON.parse((await post(good({ website: 'x' }))).body).status as string;
    assert.equal((await call('GET', fake)).status, 404);
  });

  test('SEC-09: a real person who sends the form in under four seconds is asked to wait and try again, and nothing is stored', async () => {
    const r = await post(good({ elapsedMs: 800 }));
    assert.equal(r.status, 429);
    const out = JSON.parse(r.body);
    assert.equal(out.ok, false);
    assert.match(out.error, /try again|send it again/i);
    assert.ok(Number(r.headers['retry-after']) > 0);
    assert.equal(requests.list().length, 0);
    // The same form a little later goes through.
    assert.equal((await post(good({ elapsedMs: 4500 }))).status, 200);
    assert.equal(requests.list().length, 1);
  });

  test('SEC-05: hidden direction and zero-width characters are removed from what is stored', async () => {
    const r = await post(good({ title: 'Invoice‮gnp.exe​ broken', name: 'Al⁦ex⁩ Example', answers: { doing: 'Booking‮ a visit', happened: 'No email﻿ came out', when: 'today' } }));
    assert.equal(r.status, 200, r.body);
    const saved = requests.list()[0];
    for (const text of [saved.title, saved.name, saved.answers.doing ?? '', saved.answers.happened ?? '']) assert.ok(!/[​‎‏‪-‮⁦-⁩﻿]/.test(text), JSON.stringify(text));
    assert.equal(saved.title, 'Invoicegnp.exe broken');
  });

  test('SEC-08: one address cannot hold more than a few dozen connections open', async () => {
    const cap = 8;
    await desk.stop();
    desk = createRequestDesk({ requests, settings: () => settings, dataDir: tmp, log, bodyTimeoutMs: 300, limits: { maxPerAddress: cap } });
    await desk.apply();
    const sockets: net.Socket[] = [];
    const closed: boolean[] = [];
    for (let i = 0; i < cap + 4; i++) {
      await new Promise<void>((resolve) => {
        const s = net.connect(desk.port(), '127.0.0.1', () => resolve());
        s.on('close', () => closed.push(true));
        s.on('error', () => undefined);
        sockets.push(s);
      });
    }
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(closed.length, 4, 'the connections past the cap were closed');
    // A normal request still works from a fresh connection once others are gone.
    sockets.forEach((s) => s.destroy());
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await call('GET', base())).status, 200);
  });

  test('every field is checked, and the answer names the fields', async () => {
    const r = await post(good({ name: 'A', email: 'nope', kind: 'x', tool: 'ghost', title: 'no', urgency: 'x', answers: {} }));
    assert.equal(r.status, 400);
    const out = JSON.parse(r.body);
    assert.equal(out.ok, false);
    for (const k of ['name', 'email', 'kind', 'tool', 'title', 'urgency']) assert.ok(out.errors[k], k);
    assert.equal(requests.list().length, 0);
    const longBody = await post(good({ answers: { doing: 'x'.repeat(2001), happened: 'ok then' } }));
    assert.equal(JSON.parse(longBody.body).errors.doing.length > 0, true);
  });

  test('allowed email domains are enforced on the server', async () => {
    settings = { ...settings, requestDesk: { ...settings.requestDesk, domains: ['example.com'] } };
    assert.equal((await post(good({ email: 'x@other.com' }))).status, 400);
    assert.equal((await post(good({ email: 'x@example.com' }))).status, 200);
  });

  test('JSON only, bad JSON and non-objects are refused', async () => {
    assert.equal((await call('POST', base(), { body: 'a=b', type: 'application/x-www-form-urlencoded' })).status, 415);
    assert.equal((await call('POST', base(), { body: '{nope', type: 'application/json' })).status, 400);
    assert.equal((await call('POST', base(), { body: '[]', type: 'application/json' })).status, 400);
    assert.equal(requests.list().length, 0);
  });

  test('a body over 32 KB is refused, and a body that stalls times out', async () => {
    assert.equal(MAX_BODY_BYTES, 32 * 1024);
    const big = await post(good({ answers: { doing: 'x'.repeat(MAX_BODY_BYTES), happened: 'y' } }));
    assert.equal(big.status, 413);
    // Says it will send 50 bytes and sends 5.
    const slow = await new Promise<number>((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: desk.port(), method: 'POST', path: base(), headers: { Host: `127.0.0.1:${desk.port()}`, 'Content-Type': 'application/json', 'Content-Length': '50' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      r.on('error', () => resolve(0));
      r.write('{"a":');
      setTimeout(() => reject(new Error('no answer')), 3000).unref();
    });
    assert.ok(slow === 408 || slow === 0, `got ${slow}`);
    assert.equal(requests.list().length, 0);
  });

  test('submits are limited per address, and the limit is on the socket address, not a header', async () => {
    assert.equal(SUBMITS_PER_HOUR, 10);
    let limited = 0;
    for (let i = 0; i < SUBMITS_PER_HOUR + 3; i++) {
      const r = await call('POST', base(), { body: JSON.stringify(good({ website: 'bot' })), type: 'application/json' });
      if (r.status === 429) {
        limited++;
        assert.ok(Number(r.headers['retry-after']) > 0);
      }
    }
    assert.equal(limited, 3);
    // A forged X-Forwarded-For does not get a fresh allowance.
    const forged = await new Promise<number>((resolve, reject) => {
      const body = JSON.stringify(good());
      const r = http.request({ host: '127.0.0.1', port: desk.port(), method: 'POST', path: base(), headers: { Host: `127.0.0.1:${desk.port()}`, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)), 'X-Forwarded-For': '203.0.113.9' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      r.on('error', reject);
      r.end(body);
    });
    assert.equal(forged, 429);
  });

  test('page loads are limited to 60 a minute per address', async () => {
    assert.equal(GETS_PER_MINUTE, 60);
    let last = 0;
    for (let i = 0; i < GETS_PER_MINUTE + 2; i++) last = (await call('GET', base())).status;
    assert.equal(last, 429);
  });
});

describe('the status page', () => {
  const open = async () => {
    const out = JSON.parse((await post(good())).body) as { ref: string; status: string };
    return out;
  };

  test('shows the ref, title, a plain status and the timeline, and nothing else', async () => {
    const { ref, status } = await open();
    const made = requests.list()[0];
    await requests.update(made.id, { status: 'In progress', agentId: 'reviewer', latestUpdate: 'AGENT SECRET sam@example.com', runIds: ['run-77'] });
    requests.addUpdate(ref, 'We have asked the <b>supplier</b>.');
    const r = await call('GET', status);
    assert.equal(r.status, 200);
    assert.match(r.body, new RegExp(ref));
    assert.match(r.body, /Booking email did not send/);
    assert.match(r.body, /Being looked at/);
    assert.match(r.body, /We have your request\./);
    assert.match(r.body, /Work on this has started\./);
    assert.match(r.body, /We have asked the &lt;b&gt;supplier&lt;\/b&gt;\./);
    assert.doesNotMatch(r.body, /alex@|example\.com|Alex|AGENT SECRET|run-77|reviewer|<b>supplier/);
    assert.doesNotMatch(r.body, /<script/i, 'no JavaScript on the page');
    assert.equal(r.headers['content-security-policy'], DESK_CSP);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
  });

  test('a wrong token, a wrong ref, a wrong slug and a short token are all 404 with no body', async () => {
    const { ref, status } = await open();
    const token = status.split('/').pop() as string;
    const flipped = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    for (const u of [`${base()}/s/${ref}/${flipped}`, `${base()}/s/REQ-0099/${token}`, `${base()}/s/${ref}/${token.slice(0, 10)}`, `${base()}/s/${ref}/`, `${base()}/s/${ref}`, `/r/${'b'.repeat(22)}/s/${ref}/${token}`, `${base()}/s/${ref}/${token}/extra`]) {
      const r = await call('GET', u);
      assert.equal(r.status, 404, u);
      assert.equal(r.body, '', u);
    }
    assert.equal((await call('GET', status)).status, 200);
  });

  test('a new link does not close status pages already handed out: the old address still opens, with no way back to the form', async () => {
    const { status } = await open();
    const oldBase = base();
    desk.newLink();
    const old = await call('GET', status);
    assert.equal(old.status, 200, 'the old status address still opens');
    assert.match(old.body, /Booking email did not send/);
    assert.doesNotMatch(old.body, /Send another request/, 'the old page does not hand out the new form link');
    assert.ok(!old.body.includes(desk.slug()), 'nor the new slug');
    assert.equal((await call('GET', oldBase)).status, 404, 'the old form link is gone');
    const token = status.split('/').pop() as string;
    const fresh = await call('GET', `${base()}/s/REQ-0001/${token}`);
    assert.equal(fresh.status, 200, 'the same ref and token under the new slug');
    assert.match(fresh.body, /Send another request/);
    const font = /url\(([^)]+\.woff2)\)/.exec(old.body)?.[1] ?? '';
    assert.equal((await call('GET', font)).status, 200, 'the old page can still load its fonts');
  });

  test('every slug ever issued is remembered as a hash, the file is private, and a restart keeps them', async () => {
    const { status } = await open();
    const first = desk.slug();
    desk.newLink();
    desk.newLink();
    const issued = fs.readFileSync(path.join(tmp, 'request-desk.issued'), 'utf8');
    assert.equal(JSON.parse(issued).length, 3);
    assert.ok(!issued.includes(first), 'only hashes are stored');
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(tmp, 'request-desk.issued')).mode & 0o777, 0o600);
    await desk.stop();
    desk = createRequestDesk({ requests, settings: () => settings, dataDir: tmp, log });
    await desk.apply();
    const again = status.replace(/^\/r\/[A-Za-z0-9_-]{22}/, `/r/${first}`);
    assert.equal((await call('GET', again)).status, 200);
    assert.equal((await call('GET', `/r/${'z'.repeat(22)}/s/REQ-0001/${status.split('/').pop()}`)).status, 404, 'a slug that was never issued');
  });

  test('a person sees the team wording and the timeline newest first', async () => {
    const { ref, status } = await open();
    const made = requests.list()[0];
    await requests.update(made.id, { status: 'Waiting on you' });
    requests.addUpdate(ref, 'A note for you.');
    const body = (await call('GET', status)).body;
    assert.match(body, /Waiting on the team/);
    assert.match(body, /This is with the team and waiting on a decision\. You do not need to do anything/);
    assert.doesNotMatch(body, /Waiting on a reply from you/);
    assert.ok(body.indexOf('A note for you.') < body.indexOf('We have your request.'), 'newest line first');
  });
});

describe('settings rules', () => {
  test('public address: https, or http with localhost only, origin only', () => {
    for (const ok of ['', 'https://requests.example.com', 'http://localhost:3000', 'http://127.0.0.1:8080', 'https://a.example.com:8443']) assert.equal(checkPublicUrl(ok).ok, true, ok);
    for (const bad of ['http://example.com', 'ftp://x.com', 'requests.example.com', 'https://x.com/path', 'https://x.com?q=1', 'https://user:pw@x.com', 'javascript:alert(1)']) assert.equal(checkPublicUrl(bad).ok, false, bad);
  });

  test('domains: valid names only, lower-cased, at most 20, areas 1 to 12', () => {
    assert.deepEqual(checkDomain(' Example.COM '), { ok: true, value: 'example.com' });
    assert.deepEqual(checkDomain('@example.com'), { ok: true, value: 'example.com' }, 'a leading @ is forgiven');
    for (const bad of ['', 'a', 'a b.com', 'example', 'x..com', '-a.com', 'a.com/path']) assert.equal(checkDomain(bad).ok, false, bad);
    const cur = settings.requestDesk;
    const tooMany = Array.from({ length: 21 }, (_, i) => `d${i}.com`);
    assert.equal(checkRequestDesk({ domains: tooMany }, cur, [1]).ok, false);
    assert.equal(checkRequestDesk({ areas: [] }, cur, [1]).ok, false);
    assert.equal(checkRequestDesk({ areas: Array.from({ length: 13 }, (_, i) => ({ id: `a${i}`, label: `Area ${i}` })) }, cur, [1]).ok, false);
    assert.equal(checkRequestDesk({ areas: [{ id: 'one', label: 'One' }] }, cur, [1]).ok, true);
  });

  test('the desk port cannot be the main app port or one next to it', () => {
    const cur = settings.requestDesk;
    assert.equal(checkRequestDesk({ port: 4650 }, cur, [4650, 4651, 4652]).ok, false);
    assert.equal(checkRequestDesk({ port: 4751 }, cur, [4650, 4651, 4652]).ok, true);
    assert.equal(checkRequestDesk({ port: 80 }, cur, [4650]).ok, false);
    assert.equal(checkRequestDesk({ port: 'abc' }, cur, [4650]).ok, false);
  });
});

// ---------------------------------------------------------------- limits, restarts and connections

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

async function freshDesk(extra: Partial<Parameters<typeof createRequestDesk>[0]> = {}): Promise<void> {
  await desk.stop();
  desk = createRequestDesk({ requests, settings: () => settings, dataDir: tmp, log, bodyTimeoutMs: 300, ...extra });
  await desk.apply();
}

describe('the whole-form ceiling', () => {
  test('at most 60 an hour across every sender: past it the form is busy, and bots and bad forms do not use it up', async () => {
    assert.equal(BUSY_MESSAGE, 'The form is busy. Try again in a little while.');
    await freshDesk({ limits: { submitsPerHour: 1000, globalPerHour: 3 } });
    for (let i = 0; i < 5; i++) assert.equal((await post(good({ website: 'bot' }))).status, 200, 'a bot answer is free');
    assert.equal((await post(good({ title: 'no' }))).status, 400, 'a bad form is free');
    for (let i = 0; i < 3; i++) assert.equal((await post(good())).status, 200);
    const busy = await post(good());
    assert.equal(busy.status, 429);
    assert.deepEqual(JSON.parse(busy.body), { error: BUSY_MESSAGE });
    assert.ok(Number(busy.headers['retry-after']) > 0);
    assert.equal(requests.list().length, 3);
  });

  test('at most 100 nobody has read at once, and reading one makes room', async () => {
    await freshDesk({ limits: { submitsPerHour: 1000, globalPerHour: 1000, maxUntriaged: 2 } });
    assert.equal((await post(good())).status, 200);
    assert.equal((await post(good())).status, 200);
    const busy = await post(good());
    assert.equal(busy.status, 429);
    assert.deepEqual(JSON.parse(busy.body), { error: BUSY_MESSAGE });
    requests.setTriage(requests.list()[0].id, { category: 'bug', severity: 'low', summary: 's', agentId: 'builder', prompt: 'p', autoStarted: false, at: 'now' });
    assert.equal((await post(good())).status, 200);
  });

  test('the form shows the busy sentence', () => {
    const html = fs.readFileSync(path.resolve(import.meta.dirname, '../portal/form.html'), 'utf8');
    assert.match(html, /res\.status===429/);
    assert.match(html, /String\(data\.error\)/);
  });
});

describe('the rate limit memory', () => {
  test('holds at most 10,000 addresses and forgets the least recently seen first', () => {
    assert.equal(MAX_RATE_KEYS, 10_000);
    const w = new Windows(5, 1000, 3);
    for (const k of ['a', 'b', 'c']) w.allow(k, 0);
    w.allow('a', 1);
    w.allow('d', 2);
    assert.equal(w.size, 3);
    const big = new Windows(1, 1000);
    for (let i = 0; i < MAX_RATE_KEYS + 50; i++) big.allow(`k${i}`, 0);
    assert.equal(big.size, MAX_RATE_KEYS);
    assert.equal(big.allow('k0', 0), true, 'the oldest was forgotten, so it starts fresh');
    assert.equal(big.allow(`k${MAX_RATE_KEYS + 49}`, 0), false, 'the newest is still counted');
  });

  test('a sweep drops addresses with nothing left in the window', () => {
    const w = new Windows(5, 1000);
    w.allow('old', 0);
    w.allow('new', 5000);
    w.sweep(5500);
    assert.equal(w.size, 1);
  });
});

describe('saved before answered', () => {
  test('the request is on disk by the time the answer reaches the sender', async () => {
    const r = await post(good());
    assert.equal(r.status, 200);
    const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'requests.json'), 'utf8')) as { items: { ref: string }[] };
    assert.deepEqual(onDisk.items.map((i) => i.ref), [JSON.parse(r.body).ref]);
  });
});

describe('a failed write is never "arrived"', () => {
  test('when the request list cannot be written the sender gets a 500 and the plain sentence, not a reference', async () => {
    assert.equal(SAVE_FAILED, 'The request could not be saved. Try again in a moment.');
    const realWrite = store.write.bind(store);
    store.write = ((name: string, value: unknown) => (name === 'requests' ? Promise.reject(new Error('disk full')) : realWrite(name, value))) as typeof store.write;
    const r = await post(good());
    assert.equal(r.status, 500);
    assert.deepEqual(JSON.parse(r.body), { error: SAVE_FAILED });
    assert.doesNotMatch(r.body, /REQ-/);
    store.write = realWrite as typeof store.write;
    const again = await post(good());
    assert.equal(again.status, 200, 'the next write works and the next answer is a normal one');
  });

  test('other store queues do not hold the answer up', async () => {
    const slow = new Promise<void>(() => undefined);
    const realWrite = store.write.bind(store);
    store.write = ((name: string, value: unknown) => (name === 'requests' ? realWrite(name, value) : slow)) as typeof store.write;
    store.write('settings', {});
    const r = await post(good());
    assert.equal(r.status, 200);
    store.write = realWrite as typeof store.write;
  });
});

describe('the issued list on disk', () => {
  test('it is written by rename, and the temporary file is gone', async () => {
    desk.newLink();
    const names = fs.readdirSync(tmp);
    assert.ok(names.includes('request-desk.issued'));
    assert.ok(!names.some((n) => n.endsWith('.tmp')));
  });

  test('a list that cannot be read is kept aside with a warning, and a new list starts from the current link', async () => {
    await desk.stop();
    fs.writeFileSync(path.join(tmp, 'request-desk.issued'), '{not json');
    const warnings: string[] = [];
    desk = createRequestDesk({ requests, settings: () => settings, dataDir: tmp, log: { info() {}, warn: (m: string) => void warnings.push(m), error() {} } });
    await desk.apply();
    const names = fs.readdirSync(tmp);
    const bad = names.find((n) => n.startsWith('request-desk.issued.bad-'));
    assert.ok(bad, 'the unreadable file was kept');
    assert.equal(fs.readFileSync(path.join(tmp, bad as string), 'utf8'), '{not json');
    assert.equal(warnings.some((w) => /could not be read/.test(w)), true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'request-desk.issued'), 'utf8')).length, 1);
    assert.equal((await call('GET', base())).status, 200, 'the current link works');
  });
});

describe('moving the listener', () => {
  test('a new port restarts it: the new port serves the same link and the old port stops', async () => {
    const p1 = await freePort();
    settings = { ...settings, requestDesk: { ...settings.requestDesk, port: p1 } };
    await desk.apply();
    assert.equal(desk.port(), p1);
    assert.equal((await call('GET', base(), { port: p1 })).status, 200);
    const p2 = await freePort();
    settings = { ...settings, requestDesk: { ...settings.requestDesk, port: p2 } };
    await desk.apply();
    assert.equal(desk.port(), p2);
    assert.equal((await call('GET', base(), { port: p2 })).status, 200);
    await assert.rejects(call('GET', base(), { port: p1 }), 'the old port no longer answers');
    assert.ok(desk.info().link.includes(`:${p2}/`));
    assert.equal(desk.info().error, undefined);
  });

  test('a port that cannot start leaves the old one serving, puts the settings back and says why in plain words', async () => {
    const p1 = await freePort();
    settings = { ...settings, requestDesk: { ...settings.requestDesk, port: p1 } };
    const back: { bind: string; port: number }[] = [];
    await freshDesk({ onRollback: (prev) => back.push(prev) });
    const taken = net.createServer();
    await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
    const busyPort = (taken.address() as net.AddressInfo).port;
    try {
      settings = { ...settings, requestDesk: { ...settings.requestDesk, port: busyPort } };
      await desk.apply();
      assert.deepEqual(back, [{ bind: 'local', port: p1 }]);
      assert.equal(desk.port(), p1);
      assert.equal((await call('GET', base(), { port: p1 })).status, 200, 'the old listener kept serving');
      const err = desk.info().error ?? '';
      assert.match(err, new RegExp(`Port ${busyPort} is already in use\\.`));
      assert.match(err, new RegExp(`still running on port ${p1}`));
      assert.equal(desk.info().running, true);
    } finally {
      taken.close();
    }
  });

  test('a first start on a port that is taken says so and does not pretend to run', async () => {
    const taken = net.createServer();
    await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
    const busyPort = (taken.address() as net.AddressInfo).port;
    try {
      settings = { ...settings, requestDesk: { ...settings.requestDesk, enabled: false } };
      await desk.apply();
      settings = { ...settings, requestDesk: { ...settings.requestDesk, enabled: true, port: busyPort } };
      await desk.apply();
      assert.equal(desk.info().running, false);
      assert.match(desk.info().error ?? '', /already in use/);
    } finally {
      taken.close();
    }
  });
});

describe('connections', () => {
  test('an idle socket that sends nothing is closed after the socket timeout', async () => {
    await freshDesk({ socketTimeoutMs: 300 });
    const started = Date.now();
    const closed = await new Promise<number>((resolve, reject) => {
      const s = net.connect(desk.port(), '127.0.0.1');
      s.on('close', () => resolve(Date.now() - started));
      s.on('error', () => undefined);
      setTimeout(() => {
        s.destroy();
        reject(new Error('the socket was never closed'));
      }, 5000).unref();
    });
    assert.ok(closed < 4000, `closed after ${closed} ms`);
  });

  test('headers over 8 KB are refused', async () => {
    const big = await new Promise<number>((resolve) => {
      const r = http.request({ host: '127.0.0.1', port: desk.port(), path: base(), headers: { Host: `127.0.0.1:${desk.port()}`, 'X-Pad': 'a'.repeat(9000) } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      r.on('error', () => resolve(0));
      r.end();
    });
    assert.equal(big, 431);
  });
});

describe('privacy notice settings', () => {
  test('the notice is optional plain text, kept to one line and a sensible length', () => {
    assert.deepEqual(checkPrivacyNotice(''), { ok: true, value: '' });
    assert.deepEqual(checkPrivacyNotice(undefined), { ok: true, value: '' });
    const NL = String.fromCharCode(10);
    // Each line is kept as its own paragraph; spaces inside a line are tidied and empty lines dropped.
    assert.deepEqual(checkPrivacyNotice('  We use your   email' + NL + NL + ' only to reply.  ' + String.fromCharCode(13) + NL), { ok: true, value: 'We use your email' + NL + 'only to reply.' });
    assert.equal(checkPrivacyNotice('fine line' + NL + 'bad <b> line').ok, false);
    assert.equal(checkPrivacyNotice('x'.repeat(601)).ok, false);
    assert.equal(checkPrivacyNotice('<script>').ok, false);
    assert.equal(checkPrivacyNotice(42).ok, false);
  });
  test('the policy link must be a full https address', () => {
    assert.deepEqual(checkPrivacyUrl(''), { ok: true, value: '' });
    assert.deepEqual(checkPrivacyUrl(' https://example.com/privacy '), { ok: true, value: 'https://example.com/privacy' });
    // The length that counts is the stored, tidied address: accented letters in a path grow into %C3%BC escapes.
    const longIdn = 'https://example.com/' + 'ü'.repeat(60);
    assert.ok(longIdn.length <= 200 && new URL(longIdn).href.length > 200);
    assert.equal(checkPrivacyUrl(longIdn).ok, false);
    for (const bad of ['http://example.com/p', 'javascript:alert(1)', 'example.com/privacy', 'https://user:pw@example.com/', 'data:text/html,hi', 'https://' + 'a'.repeat(250) + '.com']) {
      assert.equal(checkPrivacyUrl(bad).ok, false, bad);
    }
  });
  test('saving checks both fields, and a damaged saved value falls back to none', () => {
    const ok = checkRequestDesk({ privacyNotice: 'We reply by email.', privacyUrl: 'https://example.com/p' }, DEFAULT_REQUEST_DESK);
    assert.ok(ok.ok && ok.value.privacyNotice === 'We reply by email.' && ok.value.privacyUrl === 'https://example.com/p');
    assert.equal(checkRequestDesk({ privacyUrl: 'javascript:alert(1)' }, DEFAULT_REQUEST_DESK).ok, false);
    const read = readRequestDesk({ ...DEFAULT_REQUEST_DESK, privacyNotice: 7, privacyUrl: 'ftp://x' });
    assert.equal(read.privacyNotice, '');
    assert.equal(read.privacyUrl, '');
    assert.equal(DEFAULT_REQUEST_DESK.privacyNotice, '');
  });
});

describe('the AI line', () => {
  test("the form's own fallback copy is word for word the line the server sends", () => {
    const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'portal', 'form.html'), 'utf8');
    assert.ok(html.includes(`:'${AI_NOTICE}';`), 'portal/form.html falls back to the same sentence as AI_NOTICE');
  });
});
