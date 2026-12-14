// HTTP layer: a tiny router plus the security guard.
// - Binds to 127.0.0.1 only (index.ts).
// - Host header must be this server (blocks DNS rebinding).
// - /api needs the HttpOnly session cookie set by the launch link /?k=<token>.
// - State-changing requests need the x-dashed header, a JSON body and a same-origin Origin.
// - /api/hooks/session takes the hook token header instead (from Claude Code session hooks).
// - "Add a device": three endpoints need no cookie (ask, wait, claim) but still need
//   the allowed host, the x-dashed header, a same-origin Origin and JSON. Approving, denying and listing need the cookie.
// - "Sign out every other device" rotates the session key (server/session-keys.ts) and keeps only the caller signed in.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CSRF_HEADER, HOOK_HEADER, ROUTES, SESSION_COOKIE } from '../shared/api.ts';
import { redact } from './redact.ts';
import { PairError, type Pairing } from './pairing.ts';
import { StoreWriteError } from './store.ts';
import type { SessionKeys } from './session-keys.ts';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  body: any;
}

/** Return a value to send it as JSON, or `RAW` after writing the response yourself. */
export const RAW = Symbol('raw');
export type Handler = (ctx: Ctx) => unknown | Promise<unknown>;

interface Route {
  method: string;
  parts: string[];
  handler: Handler;
}

export class Router {
  private routes: Route[] = [];

  /** spec: "GET /api/runs/:id/steps" */
  add(spec: string, handler: Handler): this {
    const [method, p] = spec.split(' ');
    this.routes.push({ method, parts: p.split('/').filter(Boolean), handler });
    return this;
  }

  match(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
    const parts = pathname.split('/').filter(Boolean);
    for (const r of this.routes) {
      if (r.method !== method || r.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const want = r.parts[i];
        if (want.startsWith(':')) {
          try {
            params[want.slice(1)] = decodeURIComponent(parts[i]);
          } catch {
            throw new HttpError(400, 'That address is not valid.');
          }
        } else if (want !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { handler: r.handler, params };
    }
    return null;
  }

  /** Wraps every route added so far, for example to run each one as a named actor. */
  wrapAll(wrap: (handler: Handler) => Handler): this {
    for (const r of this.routes) r.handler = wrap(r.handler);
    return this;
  }
}

export interface AppOptions {
  port: number;
  router: Router;
  /** The session key behind the launch link and the cookie; rotate() signs every other browser out. */
  session: SessionKeys;
  hookToken: string;
  /** "Add a device". Without it the pairing endpoints answer 404. */
  pairing?: Pairing;
  /** After "Sign out every other device": drop open event streams, so other browsers reconnect and find they are locked. */
  onSessionRotated?: () => void;
  /** POST /api/uploads: stream the request body (raw file bytes) into the upload store. Without it the route answers 404. */
  onUpload?: (req: IncomingMessage, name: string) => Promise<unknown>;
  /**
   * The graceful-stop channel (npm run stop). POST /api/internal/stop with this token in the x-dashed-stop header, from the
   * loopback address only, answers 202 and then calls onStop. Anything else answers 404 with no body. Without it the route does not exist.
   */
  stop?: { token: string; onStop: () => void };
  /** Extra fields for /api/health (version, uptime, whether the data folder can be written). */
  health?: () => Record<string, unknown>;
  /** Called for /api/events (SSE) after auth. */
  onEvents: (req: IncomingMessage, res: ServerResponse) => void;
  /** Development: Vite middleware. */
  vite?: { middlewares: (req: IncomingMessage, res: ServerResponse, next: () => void) => void };
  /** Production: built UI folder. */
  staticDir?: string;
  log: { info?: (msg: string, extra?: unknown) => void; warn: (msg: string, extra?: unknown) => void; error: (msg: string, extra?: unknown) => void };
}

const MAX_BODY = 2 * 1024 * 1024;
/** A non-upload request must be received in full within this long. */
const REQUEST_MAX_MS = 60_000;
/** An upload is cut off only when no data arrives for this long. */
const UPLOAD_IDLE_MS = 120_000;

/** The header that carries the stop token. */
export const STOP_HEADER = 'x-dashed-stop';

function isLoopback(addr: string | undefined): boolean {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * What /api/health shows to prove it is this Dashed: a one-way hash of the stop token (the token itself never leaves the
 * data folder). scripts/dashed-lib.mjs healthIdFor() computes the same value from the stop.token file.
 */
export function healthId(stopToken: string): string {
  return createHash('sha256').update(`dashed-health|${stopToken}`).digest('hex').slice(0, 32);
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    // A cookie from another local app can hold a bad escape. It is skipped, never allowed to break every request.
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* skip this cookie */
    }
  }
  return out;
}

function sendJson(res: ServerResponse, status: number, value: unknown, cookie?: string): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(cookie ? { 'Set-Cookie': cookie } : {}),
  });
  res.end(body);
}

/** The sign-in cookie: HttpOnly, SameSite=Strict, 30 days. */
export function sessionCookie(key: string): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(key)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`;
}

/** Who is asking, for the rate limits only: the socket address. */
function clientAddress(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? 'local';
}

/** The checks every state-changing request passes: the x-dashed header and a same-origin Origin. */
function sameOriginRequest(req: IncomingMessage, allowedOrigins: Set<string>): void {
  if (req.headers[CSRF_HEADER] !== '1') throw new HttpError(403, 'Missing request header');
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins.has(String(origin))) throw new HttpError(403, 'Cross-origin request refused');
}

/** The checks every JSON state-changing request passes, signed in or not: the x-dashed header, a same-origin Origin, JSON. */
function sameOriginJson(req: IncomingMessage, allowedOrigins: Set<string>): void {
  sameOriginRequest(req, allowedOrigins);
  const type = String(req.headers['content-type'] ?? '');
  if (req.headers['content-length'] !== '0' && type && !type.includes('application/json')) {
    throw new HttpError(415, 'JSON only');
  }
}

const routePath = (spec: string) => spec.split(' ')[1];
const PAIR_PUBLIC = new Set([routePath(ROUTES.pairStart), routePath(ROUTES.pairStatus), routePath(ROUTES.pairClaim)]);

async function readBody(req: IncomingMessage, max = MAX_BODY): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Body must be JSON');
  }
  // Every handler reads fields from the body, so null, a list, a number or text is refused here, once.
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'Send a JSON object.');
  return parsed;
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  // Add to Home Screen: the web app manifest.
  '.webmanifest': 'application/manifest+json',
};

/**
 * Which pre-compressed copy to send. The build writes name.br and name.gz next to each text asset (scripts/precompress.mjs);
 * brotli wins when the browser accepts it, then gzip, otherwise the plain file. A "q=0" entry means "not accepted".
 */
export function pickEncoding(acceptEncoding: string | undefined, have: { br: boolean; gzip: boolean }): 'br' | 'gzip' | null {
  const accepted = new Set<string>();
  for (const part of String(acceptEncoding ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map((p) => /^\s*q=([\d.]+)/.exec(p)?.[1]).find((v) => v !== undefined);
    if (q !== undefined && !(Number(q) > 0)) continue;
    accepted.add(name.trim());
  }
  if (have.br && accepted.has('br')) return 'br';
  if (have.gzip && (accepted.has('gzip') || accepted.has('x-gzip'))) return 'gzip';
  return null;
}

/** Text assets the build pre-compresses; everything else (fonts, images) is already compressed. */
export const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);

/** A precompressed copy counts only when it is not older than the file it stands for (a stale one would serve old code). */
function freshVariant(file: string, suffix: string): boolean {
  try {
    return fs.statSync(file + suffix).mtimeMs >= fs.statSync(file).mtimeMs - 1;
  } catch {
    return false;
  }
}

export function serveStatic(dir: string, pathname: string, req: Pick<IncomingMessage, 'headers'>, res: ServerResponse): void {
  const root = path.resolve(dir);
  let decoded = '/';
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = '/'; // a malformed escape falls back to the app shell
  }
  let file = path.resolve(root, `.${decoded}`);
  if (file !== root && !file.startsWith(root + path.sep)) file = path.join(root, 'index.html');
  try {
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // A missing file under /assets (an old hashed chunk after an update) must fail loudly, never come back as the app shell.
      if (decoded.startsWith('/assets/') || path.extname(decoded)) {
        res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('Not found');
        return;
      }
      file = path.join(root, 'index.html');
    }
  } catch {
    file = path.join(root, 'index.html');
  }
  const ext = path.extname(file).toLowerCase();
  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
  };
  let send = file;
  if (COMPRESSIBLE.has(ext)) {
    // A cache must keep one copy per encoding, so Vary is sent whether or not this answer was compressed.
    headers.Vary = 'Accept-Encoding';
    const enc = pickEncoding(req.headers['accept-encoding'] as string | undefined, { br: freshVariant(file, '.br'), gzip: freshVariant(file, '.gz') });
    if (enc) {
      send = `${file}${enc === 'br' ? '.br' : '.gz'}`;
      headers['Content-Encoding'] = enc;
    }
  }
  try {
    headers['Content-Length'] = String(fs.statSync(send).size);
  } catch {
    /* the stream below reports a missing file */
  }
  res.writeHead(200, headers);
  const stream = fs.createReadStream(send);
  stream.on('error', () => {
    res.end();
  });
  stream.pipe(res);
}

export function createApp(opts: AppOptions): http.Server {
  const allowedHosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${opts.port}`, `http://localhost:${opts.port}`]);

  const server = http.createServer(async (req, res) => {
    // Node's whole-request limit (5 minutes) would cut off a large upload on a slow link, so it is off here and each
    // kind of request gets its own bound: a file upload may take as long as it keeps sending data, every other request
    // must arrive in full within a minute.
    const isUpload = req.method === 'POST' && (req.url ?? '').split('?')[0] === routePath(ROUTES.uploadsCreate);
    if (isUpload) {
      // One named listener per upload, removed when it ends, so a long keep-alive connection never piles them up.
      const onIdle = () => req.destroy();
      req.socket.setTimeout(UPLOAD_IDLE_MS);
      req.socket.on('timeout', onIdle);
      res.on('close', () => {
        req.socket.off('timeout', onIdle);
        req.socket.setTimeout(0);
      });
    } else {
      const t = setTimeout(() => {
        if (!req.complete) req.destroy();
      }, REQUEST_MAX_MS);
      t.unref();
      res.on('close', () => clearTimeout(t));
    }
    const host = String(req.headers.host ?? '');
    if (!allowedHosts.has(host)) {
      res.writeHead(421, { 'Content-Type': 'text/plain' });
      res.end('Dashed only answers on 127.0.0.1');
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${host}`);
    } catch {
      // A malformed request line: answer it instead of leaving the connection hanging.
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad request');
      return;
    }
    const method = req.method ?? 'GET';

    // Launch link: /?k=<token> sets the session cookie, then strips the token from the address bar.
    const launchKey = url.searchParams.get('k');
    if (launchKey !== null && !url.pathname.startsWith('/api/')) {
      if (safeEqual(launchKey, opts.session.current())) {
        res.writeHead(302, {
          'Set-Cookie': sessionCookie(opts.session.current()),
          Location: '/',
          'Cache-Control': 'no-store',
        });
      } else {
        res.writeHead(302, { Location: '/' });
      }
      res.end();
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url, method, opts, allowedOrigins);
      return;
    }

    if (opts.vite) {
      opts.vite.middlewares(req, res, () => {
        res.writeHead(404);
        res.end();
      });
      return;
    }
    if (opts.staticDir && fs.existsSync(opts.staticDir)) {
      serveStatic(opts.staticDir, url.pathname, req, res);
      return;
    }
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    res.end('Dashed UI is not built yet. Run: npm run build');
  });
  server.requestTimeout = 0; // per-request bounds above; headersTimeout (slow headers) stays on
  return server;
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  opts: AppOptions,
  allowedOrigins: Set<string>,
): Promise<void> {
  try {
    // The graceful stop: its own check (loopback plus the token from stop.token), no cookie and no x-dashed header. Every
    // failure is the same empty 404, so the route does not show that it exists.
    if (url.pathname === '/api/internal/stop') {
      const given = req.headers[STOP_HEADER];
      if (!opts.stop || method !== 'POST' || !isLoopback(req.socket.remoteAddress) || typeof given !== 'string' || !safeEqual(given, opts.stop.token)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const onStop = opts.stop.onStop;
      res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('{"ok":true}', () => setImmediate(onStop));
      return;
    }
    // Is Dashed answering? Used by npm start to tell "already running" from "not running". The id is a one-way hash of
    // the stop token, so the command line can check that this really is Dashed before it opens the launch link here.
    if (url.pathname === '/api/health' && method === 'GET') {
      let extra: Record<string, unknown> = {};
      try {
        extra = opts.health?.() ?? {};
      } catch {
        /* health must always answer */
      }
      sendJson(res, 200, { ok: true, ...(opts.stop ? { id: healthId(opts.stop.token) } : {}), ...extra });
      return;
    }
    // A new device asking to sign in: no cookie yet, every other check still applies (the host check ran first).
    if (PAIR_PUBLIC.has(url.pathname)) {
      if (!opts.pairing) throw new HttpError(404, 'No such endpoint');
      if (method !== 'POST') throw new HttpError(405, 'POST only');
      sameOriginJson(req, allowedOrigins);
      const body = await readBody(req, 4 * 1024);
      const addr = clientAddress(req);
      if (url.pathname === routePath(ROUTES.pairStart)) {
        sendJson(res, 200, opts.pairing.start(addr, String(req.headers['user-agent'] ?? '')));
      } else if (url.pathname === routePath(ROUTES.pairStatus)) {
        sendJson(res, 200, opts.pairing.status(body?.id, addr));
      } else {
        opts.pairing.claim(body?.id, body?.secret);
        sendJson(res, 200, { ok: true }, sessionCookie(opts.session.current()));
      }
      return;
    }

    const isHook = url.pathname === '/api/hooks/session';
    if (isHook) {
      if (method !== 'POST' || !safeEqual(String(req.headers[HOOK_HEADER] ?? ''), opts.hookToken)) {
        throw new HttpError(401, 'Bad hook token');
      }
    } else {
      const cookie = cookies(req)[SESSION_COOKIE] ?? '';
      if (!safeEqual(cookie, opts.session.current())) throw new HttpError(401, 'locked', 'Open Dashed from its shortcut, or add this device.');
      // A file upload is the one request whose body is raw bytes, so it has its own checks and no JSON body limit.
      if (method === 'POST' && url.pathname === routePath(ROUTES.uploadsCreate)) {
        if (!opts.onUpload) throw new HttpError(404, 'No such endpoint');
        sameOriginRequest(req, allowedOrigins);
        if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/octet-stream')) {
          throw new HttpError(415, 'Send the file as application/octet-stream.');
        }
        const rawName = req.headers['x-file-name'];
        if (typeof rawName !== 'string' || !rawName) throw new HttpError(400, 'Send the file name in the x-file-name header.');
        let name: string;
        try {
          name = decodeURIComponent(rawName);
        } catch {
          throw new HttpError(400, 'The file name could not be read.');
        }
        sendJson(res, 200, await opts.onUpload(req, name));
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') sameOriginJson(req, allowedOrigins);
    }

    if (url.pathname === '/api/events' && method === 'GET') {
      opts.onEvents(req, res);
      return;
    }

    // Signed in: the devices waiting, approve with the typed code, deny.
    if (url.pathname.startsWith('/api/pair/')) {
      if (!opts.pairing) throw new HttpError(404, 'No such endpoint');
      if (method === 'GET' && url.pathname === routePath(ROUTES.pairList)) {
        sendJson(res, 200, { items: opts.pairing.list() });
        return;
      }
      if (method === 'POST' && url.pathname === routePath(ROUTES.pairApprove)) {
        const body = await readBody(req);
        sendJson(res, 200, { ok: true, ...opts.pairing.approve(body?.id, body?.code) });
        return;
      }
      if (method === 'POST' && url.pathname === routePath(ROUTES.pairDeny)) {
        const body = await readBody(req);
        opts.pairing.deny(body?.id);
        sendJson(res, 200, { ok: true });
        return;
      }
      throw new HttpError(404, 'No such endpoint');
    }

    // Sign out every other device: a new key (written to session.token and launch.url, so the desktop shortcut keeps
    // working), a cookie with it for this browser only, then every open event stream is dropped.
    if (method === 'POST' && url.pathname === routePath(ROUTES.sessionRotate)) {
      const body = await readBody(req);
      if (body?.confirm !== true) throw new HttpError(400, 'Confirm first: send { "confirm": true }.');
      // Cancel every waiting or approved device request first, so a device approved by mistake cannot claim the new key.
      opts.pairing?.clear();
      const next = opts.session.rotate();
      opts.log.info?.('Signed out every other device (new session key; launch.url rewritten)');
      res.on('finish', () => setTimeout(() => opts.onSessionRotated?.(), 300));
      sendJson(res, 200, { ok: true }, sessionCookie(next));
      return;
    }

    const hit = opts.router.match(method, url.pathname);
    if (!hit) throw new HttpError(404, 'No such endpoint');
    const body = method === 'GET' || method === 'HEAD' ? {} : await readBody(req);
    const result = await hit.handler({ req, res, params: hit.params, query: url.searchParams, body });
    if (result === RAW) return;
    sendJson(res, 200, result ?? { ok: true });
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message, detail: err.detail ? redact(err.detail) : undefined });
      return;
    }
    if (err instanceof PairError) {
      sendJson(res, err.status, { error: err.message });
      return;
    }
    if (err instanceof StoreWriteError) {
      // The disk refused the save and the change was taken back, so the person is told, never shown a half-saved state.
      opts.log.error(`API ${method} ${url.pathname} could not save ${err.storeName}`, err.cause);
      sendJson(res, 503, { error: `Dashed could not save your ${err.storeName}, so nothing was changed. Check that its data folder has free space and is not read-only, then try again.` });
      return;
    }
    const message = redact(String((err as Error)?.message ?? err));
    opts.log.error(`API ${method} ${url.pathname} failed`, message);
    sendJson(res, 500, { error: 'Something went wrong', detail: message });
  }
}
