// The request desk: a second, very small web server that serves the request form and each person's status page.
//
// It is completely separate from the main app (server/http.ts). It shares no cookies, no session and no x-dashed header
// with it, and it never answers an /api route. It can do only four things:
//   GET  /r/<slug>                       the form
//   POST /r/<slug>                       send a request (JSON only)
//   GET  /r/<slug>/s/<ref>/<token>       the status page for one request
//   GET  /r/<slug>/fonts/<file>          a font file from a fixed list
// Anything else, and any request whose Host header is not one of this desk's own addresses, gets 404 with no body.
//
// <slug> is 22 random characters kept in the data folder. Whoever knows the link can send requests, so "New link" in
// Settings replaces it, and the old link stops opening the form or taking requests at once. Status pages already handed
// out keep working under the slug they were given: the desk keeps a hash of every slug it ever issued, and the status route
// accepts any of them. The real guard on a status page is its own 128-bit token, so one person's link shows nothing about
// anyone else.
//
// The per-address limits are keyed on the socket address and X-Forwarded-For is never read, because anyone can type that
// header. Behind your own reverse proxy every visitor shares the proxy's address, so the limits are shared too (docs/REQUESTS.md).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { RequestDeskInfo, Settings } from '../shared/types.ts';
import { AI_NOTICE, emailRule, PUBLIC_STATUS } from '../shared/request-desk.ts';
import type { Logger } from './contracts.ts';
import type { PublicStatus, Requests } from './integrations/requests.ts';
import { PROJECT_DIR } from './paths.ts';

export const MAX_BODY_BYTES = 32 * 1024;
export const BODY_TIMEOUT_MS = 10_000;
export const MIN_FILL_MS = 4000;
export const SUBMITS_PER_HOUR = 10;
export const GETS_PER_MINUTE = 60;
/** Across every sender together: at most this many requests an hour, and at most this many nobody has read yet. */
export const GLOBAL_PER_HOUR = 60;
export const MAX_UNTRIAGED = 100;
/** The most addresses the rate limiters remember. Past it the oldest are forgotten first. */
export const MAX_RATE_KEYS = 10_000;
export const SWEEP_MS = 60_000;
export const SOCKET_TIMEOUT_MS = 15_000;
export const MAX_CONNECTIONS = 256;
/** One address (or one reverse proxy) may hold this many connections open at once. */
export const MAX_CONNECTIONS_PER_ADDRESS = 32;
export const BUSY_MESSAGE = 'The form is busy. Try again in a little while.';
export const SAVE_FAILED = 'The request could not be saved. Try again in a moment.';
/** The policy for every page the desk serves. */
export const DESK_CSP = "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const SLUG_RE = /^[A-Za-z0-9_-]{22}$/;
const REF_RE = /^REQ-\d{4,9}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------------------------------------------------------------- fonts

/** The only files the desk will serve, by the name used in the address. Each is resolved from node_modules at startup. */
const FONT_FILES: readonly { file: string; pkg: string }[] = [
  { file: 'geist-latin-wght-normal.woff2', pkg: '@fontsource-variable/geist' },
  { file: 'geist-latin-ext-wght-normal.woff2', pkg: '@fontsource-variable/geist' },
  { file: 'host-grotesk-latin-wght-normal.woff2', pkg: '@fontsource-variable/host-grotesk' },
  { file: 'host-grotesk-latin-ext-wght-normal.woff2', pkg: '@fontsource-variable/host-grotesk' },
  { file: 'geist-mono-latin-wght-normal.woff2', pkg: '@fontsource-variable/geist-mono' },
  { file: 'geist-mono-latin-ext-wght-normal.woff2', pkg: '@fontsource-variable/geist-mono' },
];
const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';
const FAMILIES: readonly { family: string; stem: string }[] = [
  { family: 'Geist', stem: 'geist' },
  { family: 'Host Grotesk', stem: 'host-grotesk' },
  { family: 'Geist Mono', stem: 'geist-mono' },
];

/** The @font-face rules for the form and the status page, pointing at this desk's own font route. */
export function fontCss(base: string): string {
  const rules: string[] = [];
  for (const f of FAMILIES) {
    for (const [part, range] of [['latin-ext', LATIN_EXT], ['latin', LATIN]] as const) {
      rules.push(`@font-face{font-family:'${f.family}';font-style:normal;font-display:swap;font-weight:100 900;src:url(${base}/fonts/${f.stem}-${part}-wght-normal.woff2) format('woff2');unicode-range:${range}}`);
    }
  }
  return rules.join('\n');
}

function resolveFonts(log: Logger): Map<string, string> {
  const require = createRequire(import.meta.url);
  const out = new Map<string, string>();
  for (const f of FONT_FILES) {
    try {
      out.set(f.file, require.resolve(`${f.pkg}/files/${f.file}`));
    } catch {
      log.warn(`The request form font ${f.file} was not found, so the form uses a system font for it.`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- small helpers

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
/** JSON safe to place inside a script element: no "<" and no line separators, so nothing can close or break out of it. */
export const scriptJson = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
// Control characters, and the ones that hide or reorder text (direction overrides, zero-width): a title must read as it is stored.
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\u061c\ufeff]/g;
const clean = (s: string): string => s.replace(CTRL, '');

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A sliding window of event times per address. It holds at most maxKeys addresses, forgetting the least recently seen first. */
export class Windows {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys: number = MAX_RATE_KEYS,
  ) {}
  /** Records one event and answers whether it is allowed. */
  allow(key: string, now: number): boolean {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const ok = list.length < this.limit;
    if (ok) list.push(now);
    this.hits.delete(key); // re-inserting puts it last, so the first key is always the one seen longest ago
    this.hits.set(key, list);
    while (this.hits.size > this.maxKeys) this.hits.delete(this.hits.keys().next().value as string);
    return ok;
  }
  /** Drops addresses with nothing left inside the window. Called on a timer, not on every request. */
  sweep(now: number): void {
    for (const [k, v] of this.hits) if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
  get size(): number {
    return this.hits.size;
  }
}

/**
 * The Host values a desk answers to: this computer by name and address with the desk's port. In network mode also this
 * computer's name and every non-loopback address, and in every mode the host of the public address when one is set.
 */
export function hostsFor(o: { bind: 'local' | 'network'; port: number; publicUrl: string; hostname: string; addresses: readonly string[] }): Set<string> {
  const hosts = new Set([`localhost:${o.port}`, `127.0.0.1:${o.port}`, `[::1]:${o.port}`]);
  if (o.bind === 'network') {
    hosts.add(`${o.hostname.toLowerCase()}:${o.port}`);
    for (const a of o.addresses) hosts.add(`${a.toLowerCase()}:${o.port}`);
  }
  if (o.publicUrl) {
    try {
      hosts.add(new URL(o.publicUrl).host.toLowerCase());
    } catch {
      /* an unreadable address adds nothing */
    }
  }
  return hosts;
}

export interface RequestDeskDeps {
  requests: Requests;
  settings: () => Settings;
  /** Where the link's secret part is kept (request-desk.slug). */
  dataDir: string;
  log: Logger;
  /** Called when the desk starts, stops or fails, so the app can refresh its status. */
  onChange?: () => void;
  /** The form's HTML. Defaults to portal/form.html. */
  formFile?: string;
  /** Shorter waits for tests. */
  bodyTimeoutMs?: number;
  socketTimeoutMs?: number;
  /** Other limits for tests. */
  limits?: { submitsPerHour?: number; globalPerHour?: number; maxUntriaged?: number; maxPerAddress?: number };
  /** Called when a new port or bind could not start and the desk kept the old one, so the app can put the saved settings back. */
  onRollback?: (previous: { bind: 'local' | 'network'; port: number }) => void;
}

export interface RequestDesk {
  /** Starts, stops or restarts the listener so it matches the settings. Safe to call at any time. */
  apply(): Promise<void>;
  stop(): Promise<void>;
  info(): RequestDeskInfo;
  /** Replaces the secret part of the link. The old link answers 404 from now on. */
  newLink(): string;
  /** The port the desk is really on (differs from the setting only when the setting is 0, which tests use). */
  port(): number;
  /** The slug now in use. Used by tests and by the link. */
  slug(): string;
}

interface Running {
  server: http.Server;
  bind: 'local' | 'network';
  port: number;
  enabled: true;
}

export function createRequestDesk(deps: RequestDeskDeps): RequestDesk {
  const { requests, log } = deps;
  const formFile = deps.formFile ?? path.join(PROJECT_DIR, 'portal', 'form.html');
  const slugFile = path.join(deps.dataDir, 'request-desk.slug');
  const fonts = resolveFonts(log);
  const issuedFile = path.join(deps.dataDir, 'request-desk.issued');
  const gets = new Windows(GETS_PER_MINUTE, 60_000);
  const posts = new Windows(deps.limits?.submitsPerHour ?? SUBMITS_PER_HOUR, 3_600_000);
  const intake = new Windows(deps.limits?.globalPerHour ?? GLOBAL_PER_HOUR, 3_600_000, 1);
  const maxUntriaged = deps.limits?.maxUntriaged ?? MAX_UNTRIAGED;
  let running: Running | undefined;
  let error = '';
  let chain: Promise<unknown> = Promise.resolve();
  let sweepTimer: NodeJS.Timeout | undefined;
  const issued: Buffer[] = loadIssued();
  let currentSlug = readSlug();

  function sha(s: string): Buffer {
    return createHash('sha256').update(s).digest();
  }
  function loadIssued(): Buffer[] {
    let text: string;
    try {
      text = fs.readFileSync(issuedFile, 'utf8');
    } catch {
      return []; // no list yet
    }
    try {
      const list = JSON.parse(text) as unknown;
      if (Array.isArray(list)) return list.filter((h): h is string => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)).map((h) => Buffer.from(h, 'hex'));
    } catch {
      /* handled below */
    }
    // Not a list we can read. Keep it for you to look at, and start again from the current link instead of pretending it was empty.
    const bad = `${issuedFile}.bad-${new Date().toISOString().replace(/[^0-9]/g, '')}`;
    try {
      fs.renameSync(issuedFile, bad);
    } catch {
      /* the next write replaces it */
    }
    log.warn(`The list of earlier request links could not be read, so it was kept as ${path.basename(bad)} and a new one was started. Status pages sent under older links will not open.`);
    return [];
  }
  function remember(slug: string): void {
    const h = sha(slug);
    if (!issued.some((x) => x.equals(h))) {
      issued.push(h);
      fs.mkdirSync(path.dirname(issuedFile), { recursive: true });
      // A temporary file, then a rename, so a crash never leaves half a list.
      const tmpFile = `${issuedFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(issued.map((x) => x.toString('hex'))), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpFile, issuedFile);
    }
  }
  /** Whether this slug was ever issued here. Every stored hash is compared, so the time does not show which one matched. */
  function wasIssued(slug: string): boolean {
    const h = sha(slug);
    let hit = false;
    for (const x of issued) if (timingSafeEqual(x, h)) hit = true;
    return hit;
  }
  function readSlug(): string {
    try {
      const t = fs.readFileSync(slugFile, 'utf8').trim();
      if (SLUG_RE.test(t)) {
        remember(t);
        return t;
      }
    } catch {
      /* make one below */
    }
    return writeSlug();
  }
  function writeSlug(): string {
    const s = randomBytes(16).toString('base64url');
    fs.mkdirSync(path.dirname(slugFile), { recursive: true });
    fs.writeFileSync(slugFile, s, { encoding: 'utf8', mode: 0o600 });
    remember(s);
    return s;
  }
  function startSweep(): void {
    if (sweepTimer) return;
    sweepTimer = setInterval(() => {
      const now = Date.now();
      gets.sweep(now);
      posts.sweep(now);
      intake.sweep(now);
    }, SWEEP_MS);
    sweepTimer.unref();
  }
  function stopSweep(): void {
    if (sweepTimer) clearInterval(sweepTimer);
    sweepTimer = undefined;
  }

  const cfg = () => deps.settings().requestDesk;

  // ---------------------------------------------------------------- addresses

  let addressCache: { at: number; list: string[] } | undefined;
  /** This computer's addresses, read from the system at most every 10 seconds (every request asks, and the call is not free). */
  function networkAddresses(): string[] {
    const now = Date.now();
    if (addressCache && now - addressCache.at < 10_000) return addressCache.list;
    const out: string[] = [];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list ?? []) {
        if (a.internal) continue;
        out.push(a.family === 'IPv6' ? `[${a.address.split('%')[0].toLowerCase()}]` : a.address);
      }
    }
    addressCache = { at: now, list: out };
    return out;
  }

  /** The Host values this desk answers to. Anything else (a rebinding trick, a stray proxy) gets 404. */
  function allowedHosts(r: Running): Set<string> {
    return hostsFor({ bind: r.bind, port: r.port, publicUrl: cfg().publicUrl, hostname: os.hostname(), addresses: r.bind === 'network' ? networkAddresses() : [] });
  }

  function linkBase(): string {
    const pub = cfg().publicUrl;
    if (pub) return pub.replace(/\/+$/, '');
    const port = running?.port ?? cfg().port;
    if (cfg().bind === 'network') {
      const lan = networkAddresses().find((a) => !a.startsWith('['));
      return `http://${lan ?? os.hostname().toLowerCase()}:${port}`;
    }
    return `http://localhost:${port}`;
  }

  // ---------------------------------------------------------------- responses

  function send(res: http.ServerResponse, status: number, headers: Record<string, string>, body?: string | Buffer): void {
    res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(body);
  }
  const notFound = (res: http.ServerResponse): void => send(res, 404, { 'Content-Length': '0', 'Cache-Control': 'no-store' });
  const htmlHeaders = (): Record<string, string> => ({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': DESK_CSP,
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
  });
  function json(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
    send(res, status, { 'Content-Type': 'application/json; charset=utf-8', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', ...extra }, JSON.stringify(body));
  }
  function limited(res: http.ServerResponse, retry: number, asJson: boolean): void {
    const extra = { 'Retry-After': String(retry) };
    if (asJson) return json(res, 429, { ok: false, error: 'You have sent a lot of requests. Please try again a little later.' }, extra);
    send(res, 429, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra }, 'Too many requests. Please try again in a minute.');
  }

  // ---------------------------------------------------------------- pages

  async function formPage(base: string): Promise<string> {
    const html = await fs.promises.readFile(formFile, 'utf8');
    const c = cfg();
    const config = { endpoint: base, title: c.title, areas: c.areas, emailRule: emailRule(c.domains), domains: c.domains, aiNotice: AI_NOTICE, privacyNotice: c.privacyNotice, privacyUrl: c.privacyUrl };
    return html
      .replace('{{TITLE}}', () => escapeHtml(c.title))
      .replace('/*DASHED:FONTS*/', () => fontCss(base))
      .replace('<!--DASHED:CONFIG-->', () => `<script type="application/json" id="dashed-form-config">${scriptJson(config)}</script>`);
  }

  function statusPage(p: PublicStatus, base: string, formBase: string | undefined): string {
    const when = (iso: string): string => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      try {
        return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
      } catch {
        return d.toISOString();
      }
    };
    const label = PUBLIC_STATUS[p.status] ?? 'Received';
    const closed = p.status === 'Done' || p.status === "Won't do";
    const items = p.timeline
      .map((e) => `<li><span class="when">${escapeHtml(when(e.at))}</span><span class="what">${escapeHtml(e.text)}</span></li>`)
      .reverse()
      .join('');
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(p.ref)} | Request status</title>
<style>
${fontCss(base)}
:root{--page:#eceae6;--card:#fff;--well:#f5f3ef;--line:#e5e6e3;--ink:#0d0c0a;--text:#65635f;--meta:#6b6964;--accent:#fd6029;--deep:#c33402;--wash:#feede5;--black:#1d1d1f}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--page);color:var(--ink);font:16px/1.5 'Host Grotesk',ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased;padding:32px 16px 56px}
main{max-width:640px;margin:0 auto;background:var(--card);border:1px solid var(--line);border-radius:24px;padding:44px 44px 36px;box-shadow:0 18px 44px rgba(13,12,10,.07),0 1px 3px rgba(13,12,10,.05)}
.lab{margin:0 0 14px;font-size:12px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--meta)}
.ref{font-family:'Geist Mono',ui-monospace,monospace;color:var(--deep);letter-spacing:-.02em}
h1{margin:0 0 20px;font:500 34px/1.1 'Geist',ui-sans-serif,system-ui,sans-serif;letter-spacing:-.03em;overflow-wrap:anywhere}
.state{display:inline-flex;align-items:center;gap:10px;margin:0 0 30px;padding:9px 16px;border-radius:999px;background:${closed ? 'var(--well)' : 'var(--wash)'};border:1px solid var(--line);font-weight:600;font-size:15px}
.state i{width:9px;height:9px;border-radius:50%;background:${closed ? 'var(--black)' : 'var(--accent)'}}
h2{margin:0 0 12px;font:600 12px/1.2 'Host Grotesk',sans-serif;letter-spacing:.12em;text-transform:uppercase;color:var(--meta)}
ol{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
li{display:grid;grid-template-columns:150px 1fr;gap:4px 16px;padding:14px 0;border-bottom:1px solid var(--line)}
.when{font-size:13.5px;color:var(--meta)}
.what{overflow-wrap:anywhere;white-space:pre-wrap}
.foot{margin:28px 0 0;font-size:14.5px;color:var(--text)}
a{color:var(--deep);text-underline-offset:3px}
a:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:6px}
@media (max-width:600px){main{padding:34px 22px 28px}h1{font-size:28px}li{grid-template-columns:1fr}}
</style></head>
<body><main>
<p class="lab">Your request <span class="ref">${escapeHtml(p.ref)}</span></p>
<h1>${escapeHtml(p.title)}</h1>
<p class="state"><i aria-hidden="true"></i><span><span class="sr" style="position:absolute;left:-9999px">Status: </span>${escapeHtml(label)}</span></p>
<h2>What has happened</h2>
<ol>${items}</ol>
<p class="foot">Keep this page address to check back later. Anyone who has it can see this page, so share it with care.${formBase ? ` <a href="${escapeHtml(formBase)}">Send another request</a>` : ''}</p>
</main></body></html>`;
  }

  // ---------------------------------------------------------------- the submit

  function readBody(req: http.IncomingMessage): Promise<{ ok: true; text: string } | { ok: false; status: 408 | 413 }> {
    return new Promise((resolve) => {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return resolve({ ok: false, status: 413 });
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const finish = (r: { ok: true; text: string } | { ok: false; status: 408 | 413 }): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(r);
      };
      const timer = setTimeout(() => finish({ ok: false, status: 408 }), deps.bodyTimeoutMs ?? BODY_TIMEOUT_MS);
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          chunks.length = 0;
          return finish({ ok: false, status: 413 });
        }
        chunks.push(c);
      });
      req.on('end', () => finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') }));
      req.on('error', () => finish({ ok: false, status: 408 }));
      req.on('aborted', () => finish({ ok: false, status: 408 }));
    });
  }

  type Errors = Record<string, string>;
  const str = (v: unknown): string => (typeof v === 'string' ? clean(v) : '');
  const between = (s: string, min: number, max: number, msg: string): string => (s.length < min || s.length > max ? msg : '');

  /** The same rules as the form, enforced here because the form is only a convenience. */
  function validate(body: Record<string, unknown>): { errors: Errors; value?: Parameters<Requests['create']>[0] } {
    const c = cfg();
    const errors: Errors = {};
    const name = oneLine(str(body.name));
    const email = str(body.email).trim().toLowerCase();
    const title = oneLine(str(body.title));
    const kind = str(body.kind);
    const area = str(body.tool);
    const urgency = str(body.urgency);
    const a = body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? (body.answers as Record<string, unknown>) : {};
    const text = (k: string): string => str(a[k]).trim();

    const nameErr = between(name, 2, 80, 'Please enter your name, between 2 and 80 characters.');
    if (nameErr) errors.name = nameErr;
    if (!email) errors.email = 'Please enter your email address.';
    else if (email.length > 120) errors.email = 'That email is too long. Please keep it to 120 characters.';
    else if (!EMAIL_RE.test(email)) errors.email = 'Please enter a valid email address, such as you@example.com.';
    else if (c.domains.length && !c.domains.includes(email.slice(email.lastIndexOf('@') + 1))) errors.email = emailRule(c.domains);
    if (!['broke', 'change', 'idea'].includes(kind)) errors.kind = 'Please choose one of the three options.';
    if (!c.areas.some((x) => x.id === area)) errors.tool = 'Please choose one of the options.';
    const titleErr = between(title, 4, 90, 'Please use between 4 and 90 characters.');
    if (titleErr) errors.title = titleErr;
    if (!['blocking', 'week', 'whenever'].includes(urgency)) errors.urgency = 'Please choose how urgent it is.';
    const long = (k: string, required: boolean): void => {
      const t = text(k);
      if (!t && !required) return;
      const m = between(t, required ? 3 : 0, 2000, required ? 'Please tell us a little more, between 3 and 2000 characters.' : 'Please keep this to 2000 characters.');
      if (m) errors[k] = m;
    };
    if (kind === 'broke') {
      long('doing', true);
      long('happened', true);
      if (text('when').length > 120) errors.when = 'Please keep this to 120 characters.';
    } else if (kind === 'change' || kind === 'idea') {
      long('change', true);
      long('why', false);
    }
    if (Object.keys(errors).length) return { errors };
    const details = kind === 'broke' ? { doing: text('doing'), happened: text('happened'), when: text('when') } : { change: text('change'), why: text('why') };
    return { errors, value: { name, email, area, kind: kind as 'broke', urgency: urgency as 'blocking', title, details } };
  }

  /** What a bot is told: the same shape and a believable reference, with nothing stored. */
  function fakeAnswer(base: string): { ok: true; ref: string; status: string } {
    const n = 1 + Math.floor(Math.random() * 40) + (requests.list()[0]?.id ?? 0);
    const ref = `REQ-${String(n).padStart(4, '0')}`;
    return { ok: true, ref, status: `${base}/s/${ref}/${randomBytes(16).toString('base64url')}` };
  }

  async function submit(req: http.IncomingMessage, res: http.ServerResponse, ip: string, base: string): Promise<void> {
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return json(res, 415, { ok: false, error: 'Send the request as JSON.' });
    if (!posts.allow(ip, Date.now())) return limited(res, 3600, true);
    const got = await readBody(req);
    if (!got.ok) {
      const msg = got.status === 413 ? 'That request is too large.' : 'The request took too long to arrive.';
      return json(res, got.status, { ok: false, error: msg }, { Connection: 'close' });
    }
    let body: unknown;
    try {
      body = JSON.parse(got.text);
    } catch {
      return json(res, 400, { ok: false, errors: { form: 'Something in your request needs another look.' } });
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { ok: false, errors: { form: 'Something in your request needs another look.' } });
    const b = body as Record<string, unknown>;
    // The hidden "website" field is for people who never see it, and no person finishes this form in four seconds.
    // A filled trap field, or no timer at all, is a program: it is told it worked and nothing is stored. A real timer that reads
    // under four seconds is more likely a quick person (or autofill), so they are asked, plainly, to wait a moment and send again.
    const trap = typeof b.website === 'string' && b.website.trim() !== '';
    const noTimer = typeof b.elapsedMs !== 'number' || !Number.isFinite(b.elapsedMs);
    if (trap || noTimer) return json(res, 200, fakeAnswer(base));
    if ((b.elapsedMs as number) < MIN_FILL_MS) return json(res, 429, { ok: false, error: 'That was quick. Please wait a few seconds, then send it again.' }, { 'Retry-After': '5' });
    const { errors, value } = validate(b);
    if (!value) return json(res, 400, { ok: false, errors });
    // Across every sender: a flood from many addresses fills the inbox just as well as one address does.
    if (requests.untriagedCount() >= maxUntriaged || !intake.allow('all', Date.now())) return json(res, 429, { error: BUSY_MESSAGE }, { 'Retry-After': '600' });
    const { request, statusToken } = requests.create(value);
    // The person is told it arrived only once it is on disk. A failed write is an error, never an "arrived".
    try {
      await requests.flush();
    } catch (err) {
      log.warn('A request could not be written to disk', err);
      return json(res, 500, { error: SAVE_FAILED });
    }
    json(res, 200, { ok: true, ref: request.ref, status: `${base}/s/${request.ref}/${statusToken}` });
  }

  // ---------------------------------------------------------------- the listener

  function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const r = running;
    const host = String(req.headers.host ?? '').toLowerCase();
    if (!r || !host || !allowedHosts(r).has(host)) return notFound(res);
    const method = req.method ?? '';
    if ((method !== 'GET' && method !== 'POST') || (req.url ?? '').length > 2000) return notFound(res);
    const ip = req.socket.remoteAddress ?? 'unknown';
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://desk.invalid').pathname;
    } catch {
      return notFound(res);
    }
    if (method === 'GET' && !gets.allow(ip, Date.now())) return limited(res, 60, false);

    const parts = pathname.replace(/\/$/, '').split('/');
    // ['', 'r', slug, ...rest]
    if (parts.length < 3 || parts[0] !== '' || parts[1] !== 'r' || !SLUG_RE.test(parts[2])) return notFound(res);
    // Both are always worked out. Only the current slug opens the form and takes requests, while any slug ever issued
    // still opens a status page, because the token in that address is what guards it.
    const isCurrent = safeEqual(parts[2], currentSlug);
    const known = wasIssued(parts[2]);
    if (!isCurrent && !known) return notFound(res);
    const base = `/r/${parts[2]}`;
    const rest = parts.slice(3);

    if (rest.length === 0) {
      if (!isCurrent) return notFound(res);
      if (method === 'GET') {
        formPage(base).then(
          (html) => send(res, 200, htmlHeaders(), html),
          (err) => {
            log.warn('The request form could not be read', err);
            send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, 'The form is not available right now.');
          },
        );
        return;
      }
      submit(req, res, ip, base).catch((err) => {
        log.warn('A request could not be saved', err);
        if (!res.headersSent) json(res, 500, { ok: false, error: 'We could not save your request just now. Please try again in a moment.' });
      });
      return;
    }
    if (method !== 'GET') return notFound(res);
    if (rest.length === 2 && rest[0] === 'fonts') {
      const file = fonts.get(rest[1]);
      if (!file) return notFound(res);
      fs.promises.readFile(file).then(
        (buf) => send(res, 200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': String(buf.length) }, buf),
        () => notFound(res),
      );
      return;
    }
    if (rest.length === 3 && rest[0] === 's' && REF_RE.test(rest[1]) && TOKEN_RE.test(rest[2])) {
      const status = requests.statusFor(rest[1], rest[2]);
      if (!status) return notFound(res);
      return send(res, 200, htmlHeaders(), statusPage(status, base, isCurrent ? base : undefined));
    }
    notFound(res);
  }

  // ---------------------------------------------------------------- lifecycle

  function listen(bind: 'local' | 'network', port: number): Promise<Running> {
    return new Promise((resolve, reject) => {
      const server = http.createServer({ connectionsCheckingInterval: 2000, maxHeaderSize: 8192 }, handle);
      server.timeout = deps.socketTimeoutMs ?? SOCKET_TIMEOUT_MS;
      server.maxConnections = MAX_CONNECTIONS;
      server.headersTimeout = 5_000;
      server.requestTimeout = 15_000;
      server.keepAliveTimeout = 3_000;
      // One address cannot use up every connection: past the cap a new connection is closed at once.
      const perAddress = new Map<string, number>();
      const cap = deps.limits?.maxPerAddress ?? MAX_CONNECTIONS_PER_ADDRESS;
      server.on('connection', (socket) => {
        const ip = socket.remoteAddress ?? 'unknown';
        const n = (perAddress.get(ip) ?? 0) + 1;
        if (n > cap) {
          socket.destroy();
          return;
        }
        perAddress.set(ip, n);
        socket.once('close', () => {
          const left = (perAddress.get(ip) ?? 1) - 1;
          if (left <= 0) perAddress.delete(ip);
          else perAddress.set(ip, left);
        });
      });
      server.maxHeadersCount = 50;
      server.once('error', reject);
      server.listen(port, bind === 'network' ? '0.0.0.0' : '127.0.0.1', () => {
        server.off('error', reject);
        server.on('error', (err) => log.warn('The request desk had a problem', err));
        resolve({ server, bind, port: (server.address() as { port: number }).port, enabled: true });
      });
    });
  }

  function close(r: Running): Promise<void> {
    return new Promise((resolve) => {
      r.server.close(() => resolve());
      r.server.closeAllConnections();
    });
  }

  function explain(err: unknown, port: number): string {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE') return `Port ${port} is already in use.`;
    if (code === 'EACCES') return `This computer does not allow the request form to use port ${port}.`;
    return `The request form could not start on port ${port}.`;
  }

  async function applyNow(): Promise<void> {
    const c = cfg();
    const want = c.enabled ? { bind: c.bind, port: c.port } : undefined;
    // An unchanged desk is left alone. Port 0 (tests) means "any port", so a running desk already satisfies it.
    if (running && want && running.bind === want.bind && (want.port === 0 || running.port === want.port)) {
      error = '';
      deps.onChange?.();
      return;
    }
    const old = running;
    if (!want) {
      if (old) {
        running = undefined;
        await close(old);
        log.info('The request desk stopped.');
      }
      error = '';
      stopSweep();
      deps.onChange?.();
      return;
    }
    error = '';
    // A different port can be opened while the old one keeps serving. The same port with another bind has to wait for the old one to close.
    const side = !!old && want.port !== 0 && old.port !== want.port;
    try {
      if (old && !side) {
        running = undefined;
        await close(old);
      }
      const next = await listen(want.bind, want.port);
      running = next;
      startSweep();
      if (old && side) await close(old);
      log.info(`The request desk is running on port ${next.port} (${want.bind === 'network' ? 'people on your network' : 'this computer only'}).`);
    } catch (err) {
      log.warn('The request desk could not start', err);
      const why = explain(err, want.port);
      if (!old) {
        error = `${why} The request form is not running. Choose another port in Settings.`;
      } else {
        if (!running) {
          try {
            running = await listen(old.bind, old.port); // the old settings were closed to make room, so put them back
            startSweep();
          } catch {
            running = undefined;
          }
        }
        if (running) {
          error = `${why} The request form is still running on port ${running.port}, and your earlier settings were kept.`;
          deps.onRollback?.({ bind: running.bind, port: running.port });
        } else {
          error = `${why} The request form is not running. Choose another port in Settings.`;
        }
      }
    }
    deps.onChange?.();
  }

  return {
    apply() {
      const job = chain.then(applyNow);
      chain = job.catch(() => undefined);
      return job;
    },
    stop() {
      const job = chain.then(async () => {
        stopSweep();
        if (running) {
          const old = running;
          running = undefined;
          await close(old);
        }
      });
      chain = job.catch(() => undefined);
      return job;
    },
    info() {
      const c = cfg();
      return {
        enabled: c.enabled,
        running: !!running,
        bind: c.bind,
        port: running?.port ?? c.port,
        link: c.enabled ? `${linkBase()}/r/${currentSlug}` : '',
        ...(error ? { error } : {}),
      };
    },
    newLink() {
      currentSlug = writeSlug();
      deps.onChange?.();
      return currentSlug;
    },
    port: () => running?.port ?? cfg().port,
    slug: () => currentSlug,
  };
}
