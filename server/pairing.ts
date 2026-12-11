// "Add a device": a new browser asks to sign in, the owner types the 6-digit code that browser shows
// on a device that is already signed in, and the new browser then claims the sign-in cookie with a secret only it holds.
//
// The rules (each one tested in tests/pairing.test.ts):
// - A request lives 5 minutes, can be claimed once, and at most 3 wait at a time.
// - Asking is rate-limited: 5 a minute overall and 3 a minute from one address.
// - A request takes 5 wrong codes, then it is denied. Across all requests, 10 wrong codes in 15 minutes stop every
//   approval until the window passes.
// - Codes and secrets are compared in constant time. A claim with the wrong secret 3 times denies the request.
// - Everything is in memory: requests vanish on restart. Audit lines carry the id and the device label only, never the
//   code or the secret.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { PairStartResponse, PairStatusResponse, PairingInfo } from '../shared/api.ts';

export const PAIR_TTL_MS = 5 * 60_000;
/** An approval made near the end still leaves the new device this long to claim. */
export const PAIR_CLAIM_GRACE_MS = 60_000;
export const PAIR_MAX_PENDING = 3;
export const PAIR_CREATE_PER_MIN = 5;
export const PAIR_CREATE_PER_ADDR_PER_MIN = 3;
export const PAIR_WRONG_PER_REQUEST = 5;
export const PAIR_WRONG_GLOBAL = 10;
export const PAIR_WRONG_GLOBAL_WINDOW_MS = 15 * 60_000;
export const PAIR_WRONG_SECRET = 3;
export const PAIR_STATUS_PER_MIN = 120;

/** A refusal with the HTTP status to send. The message is safe to show: it never holds a code, secret or id. */
export class PairError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Request {
  id: string;
  code: string;
  secret: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  state: 'pending' | 'approved' | 'denied';
  wrongCodes: number;
  wrongSecrets: number;
  /** Who asked (rate limits and the per-address pending cap). */
  addr: string;
}

export interface PairingOptions {
  log: { info: (msg: string) => void; warn: (msg: string) => void };
  /** Called whenever the list of waiting devices changes (the server sends it to signed-in browsers). */
  onChange?: (pending: PairingInfo[]) => void;
  now?: () => number;
  /** Sweep expired requests on a timer (off in tests, which call sweep() themselves). */
  timer?: boolean;
}

export interface Pairing {
  start(addr: string, userAgent: string): PairStartResponse;
  status(id: unknown, addr: string): PairStatusResponse;
  /** True once: the caller then sets the session cookie. Any refusal throws PairError 403 "Not approved". */
  claim(id: unknown, secret: unknown): true;
  approve(id: unknown, code: unknown): { label: string };
  deny(id: unknown): void;
  list(): PairingInfo[];
  /** Drops every request, waiting or approved (Sign out every other device calls this first). */
  clear(): void;
  /** Expires old requests now (also runs every 5 seconds when the timer is on). */
  sweep(): void;
  stop(): void;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** "iPhone, Safari", "Windows, Edge", "Mac, Chrome". Built only from fixed words, so a crafted header cannot inject text. */
export function deviceLabel(ua: string): string {
  const s = String(ua ?? '');
  const os = /iPhone/i.test(s)
    ? 'iPhone'
    : /iPad/i.test(s)
      ? 'iPad'
      : /Android/i.test(s)
        ? 'Android'
        : /Windows/i.test(s)
          ? 'Windows'
          : /Mac OS X|Macintosh/i.test(s)
            ? 'Mac'
            : /CrOS/i.test(s)
              ? 'Chromebook'
              : /Linux/i.test(s)
                ? 'Linux'
                : 'Unknown device';
  const browser = /EdgiOS|EdgA|Edg\//i.test(s)
    ? 'Edge'
    : /OPR\/|Opera/i.test(s)
      ? 'Opera'
      : /SamsungBrowser/i.test(s)
        ? 'Samsung Internet'
        : /FxiOS|Firefox\//i.test(s)
          ? 'Firefox'
          : /CriOS|Chrome\/|Chromium\//i.test(s)
            ? 'Chrome'
            : /Safari\//i.test(s)
              ? 'Safari'
              : 'a browser';
  return `${os}, ${browser}`;
}

const asText = (v: unknown, max: number): string => (typeof v === 'string' && v.length <= max ? v : '');

export function createPairing(opts: PairingOptions): Pairing {
  const now = opts.now ?? Date.now;
  const requests = new Map<string, Request>();
  const created: { at: number; addr: string }[] = [];
  const statusHits: { at: number; addr: string }[] = [];
  let wrongCodes: number[] = [];
  let lastSent = '[]';

  const info = (r: Request): PairingInfo => ({ id: r.id, label: r.label, createdAt: new Date(r.createdAt).toISOString(), expiresAt: new Date(r.expiresAt).toISOString() });
  const list = (): PairingInfo[] =>
    [...requests.values()]
      .filter((r) => r.state === 'pending')
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(info);
  const changed = () => {
    const pending = list();
    const key = JSON.stringify(pending);
    if (key === lastSent) return;
    lastSent = key;
    opts.onChange?.(pending);
  };
  const audit = (what: string, r: Pick<Request, 'id' | 'label'>) => opts.log.info(`Add a device: ${what} ${r.id} (${r.label})`);

  const sweep = () => {
    const t = now();
    for (const r of requests.values()) {
      if (t < r.expiresAt) continue;
      requests.delete(r.id);
      if (r.state !== 'denied') audit(r.state === 'approved' ? 'expired before it was claimed' : 'expired', r);
    }
    wrongCodes = wrongCodes.filter((at) => t - at < PAIR_WRONG_GLOBAL_WINDOW_MS);
    changed();
  };
  const timer = opts.timer === false ? undefined : setInterval(sweep, 5_000);
  timer?.unref?.();

  const live = (id: unknown): Request | undefined => {
    sweep();
    const key = asText(id, 64);
    return key ? requests.get(key) : undefined;
  };

  return {
    start(addr, userAgent) {
      sweep();
      const t = now();
      for (let i = created.length - 1; i >= 0; i--) if (t - created[i].at >= 60_000) created.splice(i, 1);
      if (created.length >= PAIR_CREATE_PER_MIN || created.filter((c) => c.addr === addr).length >= PAIR_CREATE_PER_ADDR_PER_MIN) {
        opts.log.warn('Add a device: a request was refused (too many in a minute)');
        throw new PairError(429, 'Too many sign-in requests in the last minute. Wait a minute, then try again.');
      }
      // One address may hold at most two of the waiting slots, so one device cannot fill all three.
      if ([...requests.values()].filter((x) => x.state === 'pending' && x.addr === addr).length >= 2) {
        throw new PairError(429, 'This device already has sign-in requests waiting. Approve or deny them first, or wait five minutes.');
      }
      if (list().length >= PAIR_MAX_PENDING) {
        throw new PairError(429, 'Three devices are already waiting to sign in. Approve or deny them first, or wait five minutes.');
      }
      created.push({ at: t, addr });
      const taken = new Set([...requests.values()].map((r) => r.code));
      let code = '';
      do code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      while (taken.has(code));
      const r: Request = {
        id: randomBytes(12).toString('hex'),
        code,
        secret: randomBytes(32).toString('base64url'),
        label: deviceLabel(userAgent),
        createdAt: t,
        expiresAt: t + PAIR_TTL_MS,
        state: 'pending',
        wrongCodes: 0,
        wrongSecrets: 0,
        addr,
      };
      requests.set(r.id, r);
      audit('created', r);
      changed();
      return { id: r.id, code: r.code, secret: r.secret, expiresIn: r.expiresAt - t };
    },

    status(id, addr) {
      const t = now();
      for (let i = statusHits.length - 1; i >= 0; i--) if (t - statusHits[i].at >= 60_000) statusHits.splice(i, 1);
      if (statusHits.filter((h) => h.addr === addr).length >= PAIR_STATUS_PER_MIN) throw new PairError(429, 'Checking too often. Wait a moment.');
      statusHits.push({ at: t, addr });
      const r = live(id);
      if (!r) return { state: 'expired' };
      if (r.state === 'denied') return { state: 'denied' };
      return { state: r.state, expiresIn: Math.max(0, r.expiresAt - t) };
    },

    claim(id, secret) {
      const r = live(id);
      const given = asText(secret, 128);
      if (!r) throw new PairError(403, 'Not approved');
      if (!given || !same(given, r.secret)) {
        r.wrongSecrets++;
        if (r.wrongSecrets >= PAIR_WRONG_SECRET && r.state !== 'denied') {
          r.state = 'denied';
          audit('denied (wrong secret)', r);
          changed();
        }
        throw new PairError(403, 'Not approved');
      }
      if (r.state !== 'approved') throw new PairError(403, 'Not approved');
      requests.delete(r.id);
      audit('claimed', r);
      changed();
      return true;
    },

    approve(id, code) {
      const r = live(id);
      if (!r || r.state !== 'pending') throw new PairError(410, 'That request has expired or was already answered. Ask the new device to start again.');
      if (wrongCodes.length >= PAIR_WRONG_GLOBAL) {
        opts.log.warn('Add a device: approvals paused (too many wrong codes)');
        throw new PairError(429, 'Too many wrong codes in the last 15 minutes. Approvals are paused; try again later.');
      }
      const typed = asText(code, 32).replace(/[\s-]/g, '');
      if (!/^\d{6}$/.test(typed) || !same(typed, r.code)) {
        r.wrongCodes++;
        wrongCodes.push(now());
        if (r.wrongCodes >= PAIR_WRONG_PER_REQUEST) {
          r.state = 'denied';
          audit('denied (5 wrong codes)', r);
          changed();
          throw new PairError(400, 'Five wrong codes, so this request is closed. Start again on the new device.');
        }
        const left = PAIR_WRONG_PER_REQUEST - r.wrongCodes;
        throw new PairError(400, `That code does not match the one on the new device. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
      }
      r.state = 'approved';
      r.expiresAt = Math.max(r.expiresAt, now() + PAIR_CLAIM_GRACE_MS);
      audit('approved', r);
      changed();
      return { label: r.label };
    },

    deny(id) {
      const r = live(id);
      if (!r || r.state !== 'pending') return;
      r.state = 'denied';
      audit('denied', r);
      changed();
    },

    list: () => {
      sweep();
      return list();
    },
    clear: () => {
      for (const r of requests.values()) audit('cancelled (signed out every other device)', r);
      requests.clear();
      changed();
    },
    sweep,
    stop: () => {
      if (timer) clearInterval(timer);
    },
  };
}
