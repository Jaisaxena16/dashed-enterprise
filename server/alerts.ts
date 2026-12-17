// Alerts when you are away (F3). Off by default. Sends a short message to your phone (ntfy) or a team chat (Teams, Slack, or any
// webhook that takes JSON) when something needs you, a result is ready, a run failed, a limit held work back, or the weekly
// report is made.
//
// Rules this file keeps:
//  - Only the addresses the person typed are ever contacted. A webhook address lives in the data folder, is never logged,
//    never audited and never sent to the browser (only a masked form). A token is never stored: only the NAME of the
//    environment variable that holds it.
//  - An alert says the kind of thing and the agent. Details are off by default; when on, the text is cleaned of keys and
//    personal details and cut to 200 characters. File contents and request text are never included.
//  - Quiet hours hold alerts and send one summary when they end (a failure goes at once if "Always send failures" is on).
//  - Delivery has a 10 second limit and two retries with a pause between them. A failure is logged and audited (without the
//    address) and shown under the channel.
import { randomBytes, randomUUID } from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { AuditKind } from './audit.ts';
import { currentActor } from './audit.ts';
import type { BaseDeps, Registry, Runner } from './contracts.ts';
import { HttpError } from './http.ts';
import { redact } from './redact.ts';
import { createSettingsSaver } from './settings-saver.ts';
import {
  ALERT_EVENTS,
  CHANNEL_KINDS,
  DEFAULT_ALERTS,
  MAX_CHANNELS,
  alertLink,
  alertText,
  checkAlertSettings,
  checkAlertUrl,
  checkChannelName,
  checkEnvName,
  checkNtfyServer,
  checkTopic,
  classifyHost,
  classifyIp,
  cutDetail,
  maskUrl,
  outgoing,
  readAlerts,
  summaryText,
  type AlertChannel,
  type AlertChannelView,
  type AlertCounts,
  type AlertEvent,
  type AlertFact,
  type AlertsConfig,
  type AlertsView,
  type ChannelKind,
  type Message,
} from '../shared/alerts.ts';
import { quietState } from '../shared/limits.ts';
import { systemZone } from '../shared/cadence.ts';
import { UNTRUSTED_ORIGINS, type NeedItem, type Run } from '../shared/types.ts';

const STORE = 'alerts';
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_RETRY_DELAYS_MS = [1000, 4000];

/**
 * A POST that connects to exactly the addresses Dashed already approved, not to whatever the name answers a moment later. The
 * `lookup` option replaces the name lookup for this one request; Node asks for every address ({ all: true }) when it tries both
 * address families, and for one otherwise. The Host header and, for https, the name the certificate is checked against stay the
 * typed host name. A redirect is never followed: the status is returned as it is.
 */
export function pinnedPost(url: string, init: { headers: Record<string, string>; body: string; places: string[]; timeoutMs: number }): Promise<{ status: number }> {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? https : http;
  const list = init.places.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
  const lookup = (_host: string, opts: unknown, cb?: (...a: unknown[]) => void): void => {
    const done = (typeof opts === 'function' ? opts : cb) as (...a: unknown[]) => void;
    const all = typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all === true;
    if (all) done(null, list);
    else done(null, list[0].address, list[0].family);
  };
  return new Promise((resolve, reject) => {
    const req = mod.request(u, { method: 'POST', headers: { ...init.headers, 'Content-Length': String(Buffer.byteLength(init.body)) }, lookup, signal: AbortSignal.timeout(init.timeoutMs) } as http.RequestOptions, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    req.on('error', reject);
    req.end(init.body);
  });
}

interface State {
  version: 1;
  config: AlertsConfig;
  /** What quiet hours are holding, to be summarised when they end. */
  held: AlertCounts;
}

export interface AlertsDeps extends BaseDeps {
  runner: Pick<Runner, 'needs' | 'list' | 'get'>;
  registry: Pick<Registry, 'get'>;
  audit: { record(kind: AuditKind, actor: string, summary: string, ids?: Record<string, string | number>, data?: Record<string, unknown>): void };
  now?: () => Date;
  tz?: string;
  /** For tests: a shorter wait and pauses, or another fetch. */
  timeoutMs?: number;
  retryDelaysMs?: number[];
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  /** For tests: every address a name leads to (default: the system resolver). */
  resolveFn?: (host: string) => Promise<string[]>;
  /** For tests: allow a message to a port on this computer (otherwise DASHED_ALERTS_LOOPBACK=1). */
  allowLoopback?: boolean;
}

export interface SendResult {
  ok: boolean;
  /** Plain words: "Sent." or why not. Never an address. */
  message: string;
}

export interface Alerts {
  view(): AlertsView;
  update(input: unknown): Promise<AlertsView>;
  addChannel(input: unknown): Promise<AlertsView>;
  updateChannel(id: string, input: unknown): Promise<AlertsView>;
  removeChannel(id: string): Promise<AlertsView>;
  /** One test message to one channel, whatever the switches say. One attempt, so the answer comes back quickly. */
  test(id: string): Promise<SendResult>;
  /** Something happened. Held by quiet hours, switched off by the settings, or sent to every channel that is on. */
  notify(event: AlertEvent, fact?: AlertFact): Promise<void>;
  /** Once a minute: sends the summary when quiet hours have ended. */
  tick(): Promise<void>;
  /** Waits for sends that are under way (tests, shutdown). */
  idle(): Promise<void>;
}

const bad = (message: string): HttpError => new HttpError(400, message);

/** A long random topic: the only thing keeping an ntfy topic private. */
export const newTopic = (): string => `dashed-${randomBytes(18).toString('base64url')}`;

export function createAlerts(deps: AlertsDeps): Alerts {
  const { store, bus, log, runner, registry, audit } = deps;
  const clock = deps.now ?? (() => new Date());
  const tz = deps.tz ?? systemZone();
  const env = deps.env ?? process.env;
  // A message to a port on this computer (a local service, a test server) is only allowed when switched on: DASHED_ALERTS_LOOPBACK=1.
  const allowLoopback = deps.allowLoopback ?? env.DASHED_ALERTS_LOOPBACK === '1';
  const resolveAll = deps.resolveFn ?? (async (host: string) => (await dns.promises.lookup(host, { all: true, verbatim: true })).map((a) => a.address));
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const delays = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;

  const raw = store.read<Partial<State> | null>(STORE, null);
  let state: State = { version: 1, config: readAlerts(raw?.config), held: sanitiseCounts(raw?.held) };
  const saver = createSettingsSaver<State>({
    store: { write: (_name, value) => store.write(STORE, value) },
    get: () => state,
    set: (v) => void (state = v),
    initial: state,
    log,
  });
  const pending = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    void p.finally(() => pending.delete(p)).catch(() => undefined);
    return p;
  };

  // Every change to the state goes through one queue and is built on the state as it is when its turn comes, so a count added
  // while another change is being saved (or a delivery note landing at the same moment) is never lost.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn, fn);
    queue = p.catch(() => undefined);
    return p;
  };
  function mutate(fn: (s: State) => void): Promise<void> {
    return inTurn(async () => {
      const next = structuredClone(state);
      fn(next);
      await saver.save(next);
    });
  }
  /** Delivery results change only the "last sent" notes: a failed save of these is logged, not raised. */
  function noteResult(id: string, ok: boolean, reason?: string): void {
    const at = clock().toISOString();
    mutate((next) => {
      const c = next.config.channels.find((x) => x.id === id);
      if (!c) return;
      if (ok) {
        c.lastOkAt = at;
        delete c.lastFail;
        delete c.lastFailAt;
      } else {
        c.lastFailAt = at;
        c.lastFail = reason ?? 'the message could not be sent';
      }
    }).catch((err) => log.warn('Could not save the alert delivery note', err instanceof Error ? err.message : String(err)));
  }

  const linkNow = (): string => alertLink(state.config.address, deps.settings().requestDesk.publicUrl);
  const tokenSet = (c: AlertChannel): boolean => !!(c.tokenEnv && checkEnvName(c.tokenEnv).ok && env[c.tokenEnv]);
  const viewChannel = (c: AlertChannel): AlertChannelView => {
    const { url, ...rest } = c;
    return { ...rest, hasUrl: !!url, ...(url ? { urlMasked: maskUrl(url) } : {}), ...(c.kind === 'ntfy' ? { tokenSet: tokenSet(c) } : {}) };
  };
  const isQuiet = (): boolean => quietState(deps.settings().limits.quiet, clock(), tz).quiet;
  const totalHeld = (): number => ALERT_EVENTS.reduce((n, k) => n + (state.held[k] ?? 0), 0);

  // ------------------------------------------------------------ delivery

  /** Why a host may not be sent to, or undefined. An address is judged as it is; a name is looked up and every address it leads to is judged. A name that cannot be looked up comes back with no places, and is not sent to. */
  async function placeRefused(host: string): Promise<{ refused?: string; places: string[] }> {
    const bare = host.replace(/^\[|\]$/g, '');
    let places: string[];
    if (classifyHost(bare) !== 'name') places = [bare];
    else {
      try {
        places = await resolveAll(bare);
      } catch {
        return { places: [] };
      }
    }
    for (const p of places) {
      const c = classifyIp(p);
      if (c === 'unspecified' || c === 'linklocal' || (c === 'loopback' && !allowLoopback)) return { refused: 'the address leads to this computer or a reserved address, which Dashed does not send alerts to', places };
    }
    return { places };
  }

  async function attempt(ch: AlertChannel, m: Message): Promise<{ ok: true } | { ok: false; reason: string; retry: boolean }> {
    const out = outgoing(ch, m, ch.tokenEnv ? env[ch.tokenEnv] : undefined);
    if (!out) return { ok: false, reason: 'the channel is missing its address', retry: false };
    // The rules for an address are applied again at send time: a channel saved while this computer was allowed, or under older rules,
    // is held to today's, and a name is looked up so that every address it leads to is checked, not only the one typed.
    const still = checkAlertUrl(out.url, 'address', { loopback: allowLoopback });
    if (!still.ok) return { ok: false, reason: 'the address is not one Dashed sends alerts to now (this computer, 0.0.0.0, link-local and metadata addresses are refused)', retry: false };
    if (ch.tokenEnv && !checkEnvName(ch.tokenEnv).ok) return { ok: false, reason: 'its token variable is not one made for ntfy (the name must start with NTFY_)', retry: false };
    const where = await placeRefused(new URL(out.url).hostname);
    if (where.refused) return { ok: false, reason: where.refused, retry: false };
    // A name that could not be looked up is never sent to unchecked: a plain fetch would look it up again, and a second answer
    // (127.0.0.1, 169.254.169.254) would go out without the check above. It fails like an unreachable server and is tried again.
    if (!where.places.length) return { ok: false, reason: 'the server could not be reached (its name could not be looked up)', retry: true };
    try {
      // The address that was checked is the address that is used. A test can inject its own fetch instead.
      const res = deps.fetchFn
        ? await deps.fetchFn(out.url, { method: 'POST', headers: out.headers, body: out.body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
        : await pinnedPost(out.url, { headers: out.headers, body: out.body, places: where.places, timeoutMs });
      if ('body' in res) void (res as Response).body?.cancel().catch(() => undefined);
      if (res.status >= 200 && res.status < 300) return { ok: true };
      if (res.status >= 300 && res.status < 400) return { ok: false, reason: `the server tried to send us somewhere else (${res.status}), which Dashed does not follow`, retry: false };
      return { ok: false, reason: `the server answered ${res.status}`, retry: res.status >= 500 || res.status === 429 || res.status === 408 };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, reason: `the server did not answer within ${Math.round(timeoutMs / 1000)} seconds`, retry: true };
      return { ok: false, reason: 'the server could not be reached', retry: true };
    }
  }

  async function deliver(ch: AlertChannel, m: Message, retries: number): Promise<SendResult> {
    let last = 'the message could not be sent';
    for (let i = 0; i <= retries; i++) {
      const r = await attempt(ch, m);
      if (r.ok) return { ok: true, message: 'Sent.' };
      last = r.reason;
      if (!r.retry || i === retries) break;
      await new Promise((res) => setTimeout(res, delays[Math.min(i, delays.length - 1)] ?? 1000));
    }
    return { ok: false, message: last };
  }

  async function sendAll(m: Message): Promise<void> {
    const targets = state.config.channels.filter((c) => c.enabled);
    await Promise.all(
      targets.map(async (ch) => {
        const r = await deliver(ch, m, 2);
        noteResult(ch.id, r.ok, r.message);
        if (!r.ok) {
          const text = `An alert to "${ch.name}" could not be sent: ${r.message}.`;
          log.warn(text);
          audit.record('alert.failed', 'system', text, { channel: ch.id }, { kind: ch.kind });
        }
      }),
    );
  }

  // ------------------------------------------------------------ events

  async function notify(event: AlertEvent, fact: AlertFact = { event }): Promise<void> {
    const c = state.config;
    if (!c.enabled || !c.events[event] || !c.channels.some((ch) => ch.enabled)) return;
    if (isQuiet() && !(event === 'failed' && c.failuresAlways)) {
      try {
        await mutate((s) => void (s.held[event] = (s.held[event] ?? 0) + 1));
      } catch (err) {
        log.warn('Could not remember an alert held by quiet hours', err instanceof Error ? err.message : String(err));
      }
      return;
    }
    const link = linkNow();
    await sendAll({ text: alertText({ ...fact, event }, c.details), event, ...(link ? { link } : {}), at: clock().toISOString() });
  }

  /**
   * Details are cleaned and cut, and come only from a run that is known and took no text from outside. A need or a failure with
   * no such run (a request-desk proposal, a Chief proposal that quotes a tracker task) never contributes its own words.
   */
  function detailOf(raw: string | undefined, run?: Run): string | undefined {
    if (!state.config.details || !raw) return undefined;
    if (!run || run.untrustedInput || UNTRUSTED_ORIGINS.includes(run.origin)) return undefined;
    return cutDetail(redact(raw));
  }
  const agentName = (id?: string): string | undefined => (id ? registry.get(id)?.name : undefined);

  const seenNeeds = new Set<string>(runner.needs().map((n) => n.id));
  const runState = new Map<string, string>(runner.list().map((r) => [r.id, r.status]));
  bus.on((e) => {
    if (e.t === 'need') {
      const n: NeedItem = e.need;
      if (n.status !== 'pending' || seenNeeds.has(n.id)) return;
      seenNeeds.add(n.id);
      const run = n.runId ? runner.get(n.runId) : undefined;
      const event: AlertEvent = n.kind === 'review' ? 'review' : n.kind === 'held' ? 'held' : 'needs';
      const detail = event === 'review' ? undefined : detailOf(n.title, run);
      void track(notify(event, { event, ...(agentName(n.agentId) ? { agent: agentName(n.agentId) } : {}), needKind: n.kind, ...(detail ? { detail } : {}) }).catch((err) => log.warn('Alert failed', err instanceof Error ? err.message : String(err))));
    } else if (e.t === 'run') {
      const before = runState.get(e.run.id);
      runState.set(e.run.id, e.run.status);
      if (e.run.status === 'failed' && before !== 'failed') {
        const detail = detailOf(e.run.error, e.run);
        void track(notify('failed', { event: 'failed', ...(agentName(e.run.agentId) ? { agent: agentName(e.run.agentId) } : {}), ...(detail ? { detail } : {}) }).catch((err) => log.warn('Alert failed', err instanceof Error ? err.message : String(err))));
      }
    }
  });

  // ------------------------------------------------------------ configuration

  function parseChannel(input: unknown, prev?: AlertChannel): AlertChannel {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Send the channel as a JSON object.');
    const o = input as Record<string, unknown>;
    const kind = (prev?.kind ?? o.kind) as ChannelKind;
    if (!(kind in CHANNEL_KINDS)) throw bad('Choose ntfy, Microsoft Teams, Slack or another webhook.');
    const ch: AlertChannel = { id: prev?.id ?? randomUUID().slice(0, 8), kind, name: prev?.name ?? '', enabled: prev?.enabled ?? true };
    if (prev) for (const k of ['lastOkAt', 'lastFailAt', 'lastFail'] as const) if (prev[k]) ch[k] = prev[k];
    if ('name' in o || !prev) {
      const n = checkChannelName(o.name ?? prev?.name);
      if (!n.ok) throw bad(n.error);
      ch.name = n.value;
    } else ch.name = prev.name;
    if (typeof o.enabled === 'boolean') ch.enabled = o.enabled;
    if (kind === 'ntfy') {
      const s = checkNtfyServer('server' in o ? o.server : prev?.server, { loopback: allowLoopback });
      if (!s.ok) throw bad(s.error);
      const t = checkTopic('topic' in o ? o.topic : (prev?.topic ?? newTopic()));
      if (!t.ok) throw bad(t.error);
      const e = checkEnvName('tokenEnv' in o ? o.tokenEnv : prev?.tokenEnv);
      if (!e.ok) throw bad(e.error);
      ch.server = s.value;
      ch.topic = t.value;
      if (e.value) ch.tokenEnv = e.value;
    } else {
      // An empty address on an edit keeps the one already stored (the page only ever shows it masked).
      const given = 'url' in o && typeof o.url === 'string' && o.url.trim() ? o.url : prev?.url;
      const u = checkAlertUrl(given, 'webhook address', { loopback: allowLoopback });
      if (!u.ok) throw bad(u.error);
      ch.url = u.value;
    }
    return ch;
  }

  const changed = (summary: string): void => audit.record('alerts.changed', currentActor(), summary);
  const mustFind = (id: string): AlertChannel => {
    const c = state.config.channels.find((x) => x.id === id);
    if (!c) throw new HttpError(404, 'There is no such alert channel.');
    return c;
  };

  const self: Alerts = {
    view(): AlertsView {
      const { channels, ...rest } = state.config;
      return { ...rest, channels: channels.map(viewChannel), link: linkNow(), quietNow: isQuiet(), heldCount: totalHeld(), loopback: allowLoopback };
    },

    async update(input) {
      const prev = state.config;
      const checked = checkAlertSettings(input, prev);
      if (!checked.ok) throw bad(checked.error);
      await mutate((s) => void Object.assign(s.config, checked.value));
      const bits: string[] = [];
      if (checked.value.enabled !== prev.enabled) bits.push(checked.value.enabled ? 'switched on' : 'switched off');
      for (const k of ALERT_EVENTS) if (checked.value.events[k] !== prev.events[k]) bits.push(`${k} ${checked.value.events[k] ? 'on' : 'off'}`);
      if (checked.value.details !== prev.details) bits.push(`details ${checked.value.details ? 'on' : 'off'}`);
      if (checked.value.failuresAlways !== prev.failuresAlways) bits.push(`always send failures ${checked.value.failuresAlways ? 'on' : 'off'}`);
      if (checked.value.address !== prev.address) bits.push(checked.value.address ? 'address for alerts set' : 'address for alerts cleared');
      if (bits.length) changed(`Alert settings changed: ${bits.join(', ')}.`);
      return self.view();
    },

    async addChannel(input) {
      if (state.config.channels.length >= MAX_CHANNELS) throw bad(`You can have up to ${MAX_CHANNELS} alert channels.`);
      const ch = parseChannel(input);
      await mutate((s) => void s.config.channels.push(ch));
      changed(`Added the alert channel "${ch.name}" (${CHANNEL_KINDS[ch.kind].label}).`);
      return self.view();
    },

    async updateChannel(id, input) {
      const prev = mustFind(id);
      const ch = parseChannel(input, prev);
      await mutate((s) => void (s.config.channels = s.config.channels.map((c) => (c.id === id ? ch : c))));
      changed(`Changed the alert channel "${ch.name}".`);
      return self.view();
    },

    async removeChannel(id) {
      const prev = mustFind(id);
      await mutate((s) => void (s.config.channels = s.config.channels.filter((c) => c.id !== id)));
      changed(`Removed the alert channel "${prev.name}".`);
      return self.view();
    },

    async test(id) {
      const ch = mustFind(id);
      const link = linkNow();
      const r = await track(deliver(ch, { text: 'This is a test alert from Dashed. If you can read this, alerts are working.', event: 'test', ...(link ? { link } : {}), at: clock().toISOString() }, 0));
      noteResult(ch.id, r.ok, r.message);
      audit.record('alert.test', currentActor(), r.ok ? `Sent a test alert to "${ch.name}".` : `A test alert to "${ch.name}" failed: ${r.message}.`, { channel: ch.id }, { ok: r.ok });
      return r.ok ? { ok: true, message: 'The test alert was sent.' } : { ok: false, message: `The test alert failed: ${r.message}.` };
    },

    notify,

    async tick() {
      if (!totalHeld() || isQuiet()) return;
      let counts: AlertCounts = {};
      try {
        await mutate((s) => {
          counts = { ...s.held }; // taken in the same turn that clears it, so no count falls between the two
          s.held = {};
        });
      } catch (err) {
        log.warn('Could not clear the held alert counts', err instanceof Error ? err.message : String(err));
        return;
      }
      const c = state.config;
      if (!c.enabled || !c.channels.some((ch) => ch.enabled)) return;
      const link = linkNow();
      await sendAll({ text: summaryText(counts), event: 'summary', ...(link ? { link } : {}), at: clock().toISOString() });
    },

    async idle() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
  return self;
}

function sanitiseCounts(v: unknown): AlertCounts {
  const out: AlertCounts = {};
  if (v && typeof v === 'object') for (const k of ALERT_EVENTS) {
    const n = (v as Record<string, unknown>)[k];
    if (typeof n === 'number' && Number.isInteger(n) && n > 0) out[k] = n;
  }
  return out;
}

export { DEFAULT_ALERTS };
