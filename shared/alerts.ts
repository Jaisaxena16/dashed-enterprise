// Alerts when you are away: what the settings are, how a typed address or topic is checked, what an alert says, and the exact
// message each kind of channel is sent. Pure functions, shared by the server (which sends) and the web app (which checks a
// value before saving it), so a problem is shown on the page and never differs from what the server would say.
//
// Privacy by default: an alert says only what kind of thing happened and which agent. Details are a separate switch, off by
// default, and even then the text is cut to 200 characters (the server also removes keys and tokens from it first). Nothing
// here ever carries file contents or the words of a request.
import type { Checked } from './tasks.ts';
import type { NeedKind } from './types.ts';

export const ALERT_EVENTS = ['needs', 'review', 'failed', 'held', 'report'] as const;
export type AlertEvent = (typeof ALERT_EVENTS)[number];
export const EVENT_LABELS: Record<AlertEvent, { label: string; hint: string }> = {
  needs: { label: 'Something needs you', hint: 'An approval, a question or a decision is waiting.' },
  review: { label: 'A result is ready for review', hint: 'An agent finished work for a task.' },
  failed: { label: 'A run failed', hint: 'A run stopped with an error.' },
  held: { label: 'A run or a schedule was held', hint: 'A spending limit, your plan limit or quiet hours held it back.' },
  report: { label: 'The weekly report', hint: 'The numbers only, once a week.' },
};

export type ChannelKind = 'ntfy' | 'teams' | 'slack' | 'webhook';
export const CHANNEL_KINDS: Record<ChannelKind, { label: string; hint: string }> = {
  ntfy: { label: 'ntfy (phone notification)', hint: 'Sends a notification to the ntfy app on your phone.' },
  teams: { label: 'Microsoft Teams', hint: 'Posts to a Teams channel through an incoming webhook.' },
  slack: { label: 'Slack', hint: 'Posts to a Slack channel through an incoming webhook.' },
  webhook: { label: 'Other webhook (JSON)', hint: 'Sends a small JSON message to an address you choose.' },
};
export const DEFAULT_NTFY_SERVER = 'https://ntfy.sh';
export const MAX_CHANNELS = 10;
export const DETAIL_MAX = 200;

/** A channel as it is stored in the data folder. The address of a webhook and any token name stay on the server. */
export interface AlertChannel {
  id: string;
  kind: ChannelKind;
  name: string;
  enabled: boolean;
  /** ntfy: the server and the topic. */
  server?: string;
  topic?: string;
  /** ntfy: the NAME of an environment variable that holds an access token. The token itself is never stored. */
  tokenEnv?: string;
  /** Teams, Slack and other webhooks: the address. Never logged, audited or sent to the browser. */
  url?: string;
  lastOkAt?: string;
  lastFailAt?: string;
  /** Why the last send failed, in plain words. Never the address. */
  lastFail?: string;
}
export interface AlertsConfig {
  /** The master switch. Off by default. */
  enabled: boolean;
  events: Record<AlertEvent, boolean>;
  /** Add a short, cleaned detail to each alert. Off by default. */
  details: boolean;
  /** Send "a run failed" at once even during quiet hours. */
  failuresAlways: boolean;
  /** An address that reaches Dashed from outside, for the link in an alert. Empty: the request desk public address, or no link. */
  address: string;
  channels: AlertChannel[];
}
/** A channel as the browser sees it: no address, only a masked one. */
export interface AlertChannelView extends Omit<AlertChannel, 'url'> {
  hasUrl: boolean;
  urlMasked?: string;
  /** Whether the environment variable named in tokenEnv is set (never its value). */
  tokenSet?: boolean;
}
export interface AlertsView extends Omit<AlertsConfig, 'channels'> {
  channels: AlertChannelView[];
  /** The address an alert link would use right now, or empty for no link. */
  link: string;
  /** Quiet hours are holding alerts right now. */
  quietNow: boolean;
  /** How many alerts quiet hours are holding. */
  heldCount: number;
  /** DASHED_ALERTS_LOOPBACK=1 is on, so an address on this computer is allowed. The page checks addresses the same way. */
  loopback?: boolean;
}

export const DEFAULT_ALERTS: AlertsConfig = {
  enabled: false,
  events: { needs: true, review: true, failed: true, held: true, report: true },
  details: false,
  failuresAlways: false,
  address: '',
  channels: [],
};

// ---------------------------------------------------------------- checking what was typed

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Where an address leads. "private" is your own network (10/8, 172.16/12, 192.168/16, fc00::/7). */
export type PlaceClass = 'loopback' | 'unspecified' | 'linklocal' | 'private' | 'public';

const v4 = (ip: string): number[] | undefined => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return undefined;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : undefined;
};
const classifyV4 = (o: number[]): PlaceClass => {
  if (o[0] === 127) return 'loopback';
  if (o[0] === 0) return 'unspecified';
  if (o[0] === 169 && o[1] === 254) return 'linklocal';
  if (o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168)) return 'private';
  return 'public';
};
/** The eight 16-bit groups of an IPv6 address, or undefined when it is not one. */
function v6groups(ip: string): number[] | undefined {
  let text = ip.toLowerCase();
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  if (!text.includes(':')) return undefined;
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail) {
    const o = v4(tail[1]);
    if (!o) return undefined;
    text = `${text.slice(0, text.length - tail[1].length)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const part = (t: string): number[] | undefined => {
    if (t === '') return [];
    const g = t.split(':');
    return g.every((x) => /^[0-9a-f]{1,4}$/.test(x)) ? g.map((x) => parseInt(x, 16)) : undefined;
  };
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  if (!head || !rest) return undefined;
  if (halves.length === 1) return head.length === 8 ? head : undefined;
  const gap = 8 - head.length - rest.length;
  return gap >= 1 ? [...head, ...new Array<number>(gap).fill(0), ...rest] : undefined;
}

/** Sorts an IP address (v4 or v6; a mapped or embedded v4 address by the v4 inside it) into the place it points at. Anything that is not an address is "public": it is only a name. */
export function classifyIp(ip: string): PlaceClass {
  const text = ip.trim().replace(/^\[|\]$/g, '');
  const o = v4(text);
  if (o) return classifyV4(o);
  const g = v6groups(text);
  if (!g) return 'public';
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(7) && g[7] === 0) return 'unspecified';
  if (zeros(7) && g[7] === 1) return 'loopback';
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d): the address inside decides.
  if ((zeros(5) && (g[5] === 0xffff || g[5] === 0)) || (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))) return classifyV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
  if ((g[0] & 0xffc0) === 0xfe80) return 'linklocal';
  if ((g[0] & 0xfe00) === 0xfc00) return 'private';
  return 'public';
}

/** Where a host in an address leads, from the text alone: a name is "name" until it is looked up (done when the alert is sent). */
export function classifyHost(host: string): PlaceClass | 'name' {
  const h = host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) return 'loopback';
  if (h === 'metadata.google.internal' || h === 'metadata') return 'linklocal';
  if (h.includes(':') || v4(h)) return classifyIp(h);
  return 'name';
}

/** The words for an address that leads somewhere Dashed does not send alerts. */
export const LOOPBACK_REFUSAL = 'That address points at this computer. Dashed does not send alerts to a port on this computer unless the DASHED_ALERTS_LOOPBACK=1 switch is on.';
export const RESERVED_REFUSAL = 'That address is not one Dashed will send alerts to: 0.0.0.0, link-local and cloud metadata addresses are always refused.';

/**
 * An address a message may be sent to. https goes to any host, and plain http only to an address on your own network (you typed it,
 * so it is your own ntfy server). An address on this computer (127.x, ::1, localhost) is refused for http and https alike unless
 * `loopback` is true (DASHED_ALERTS_LOOPBACK=1), and 0.0.0.0 and the link-local and cloud metadata addresses always are. No sign-in
 * details inside it. A name is looked at again when the alert is sent, since it may lead somewhere else by then.
 */
export function checkAlertUrl(value: unknown, what = 'address', opts: { loopback?: boolean } = {}): Checked<string> {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return fail(`Paste the ${what} first.`);
  if (text.length > 2000) return fail(`That ${what} is too long.`);
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return fail(`That does not look like a web address. It should start with https://.`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return fail('The address must start with https://.');
  const place = classifyHost(u.hostname);
  if (place === 'unspecified' || place === 'linklocal') return fail(RESERVED_REFUSAL);
  if (place === 'loopback' && opts.loopback !== true) return fail(LOOPBACK_REFUSAL);
  if (u.protocol === 'http:' && place !== 'loopback' && place !== 'private') return fail('The address must start with https://. Plain http works only for an address on your own network, such as http://192.168.1.20.');
  if (u.username || u.password) return fail('Leave a name and password out of the address.');
  return { ok: true, value: u.toString() };
}

/** The server for ntfy: empty means ntfy.sh. No path of its own, so the topic is always the whole path. */
export function checkNtfyServer(value: unknown, opts: { loopback?: boolean } = {}): Checked<string> {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return { ok: true, value: DEFAULT_NTFY_SERVER };
  const c = checkAlertUrl(text, 'server address', opts);
  if (!c.ok) return c;
  return { ok: true, value: c.value.replace(/\/+$/, '') };
}

/** ntfy topics are letters, numbers, dashes and underscores. A long random one is the only thing keeping a topic private. */
export function checkTopic(value: unknown): Checked<string> {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(text)) return fail('A topic is 6 to 64 letters, numbers, dashes or underscores.');
  return { ok: true, value: text };
}

/** The name of an environment variable (never the token itself). Empty for none. The token is sent to the server typed above, so only a variable made for ntfy may be named: its name starts with NTFY_. */
export function checkEnvName(value: unknown): Checked<string> {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return { ok: true, value: '' };
  if (!/^NTFY_[A-Za-z0-9_]{1,59}$/i.test(text)) return fail("The token variable is the name of an environment variable made for ntfy, so its name starts with NTFY_, such as NTFY_TOKEN. Dashed sends it to the ntfy server only, so it never picks up another service's key by mistake. Type the name, not the token.");
  return { ok: true, value: text };
}

/** "https://hooks.example.com/…a1b2": the host and the last four characters, so you can tell which one it is. */
export function maskUrl(url: string | undefined): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    const tail = (u.pathname + u.search).replace(/[^A-Za-z0-9]/g, '').slice(-4);
    return `${u.protocol}//${u.host}/…${tail}`;
  } catch {
    return '…';
  }
}

export function checkChannelName(value: unknown): Checked<string> {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (!name) return fail('Give the channel a name, so you can tell it apart.');
  if (name.length > 60) return fail('Keep the name under 60 characters.');
  return { ok: true, value: name };
}

/** Where the link in an alert goes: the address for alerts, else the request desk public address, else nowhere. */
export function alertLink(address: string, publicUrl: string): string {
  for (const a of [address, publicUrl]) {
    const c = checkAlertUrl(a);
    if (c.ok && !/^http:/.test(c.value)) return c.value;
  }
  return '';
}

/** An empty address is allowed (no link); anything else must be a proper https address. */
export function checkAddress(value: unknown): Checked<string> {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return { ok: true, value: '' };
  const c = checkAlertUrl(text, 'address');
  if (!c.ok) return c;
  if (!c.value.startsWith('https:')) return fail('The address for alerts must start with https://, so the link works from your phone.');
  return c;
}

/** The top-level switches from a client, merged onto what is stored. */
export function checkAlertSettings(input: unknown, prev: AlertsConfig): Checked<Omit<AlertsConfig, 'channels'>> {
  if (!plain(input)) return fail('Send the alert settings as a JSON object.');
  const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;
  const out = { enabled: prev.enabled, events: { ...prev.events }, details: prev.details, failuresAlways: prev.failuresAlways, address: prev.address };
  for (const k of ['enabled', 'details', 'failuresAlways'] as const) {
    if (!has(k)) continue;
    if (typeof input[k] !== 'boolean') return fail('Each switch must be on or off.');
    out[k] = input[k] as boolean;
  }
  if (has('events')) {
    const e = input.events;
    if (!plain(e)) return fail('Say which events send an alert.');
    for (const k of ALERT_EVENTS) {
      if (e[k] === undefined) continue;
      if (typeof e[k] !== 'boolean') return fail('Each event must be on or off.');
      out.events[k] = e[k] as boolean;
    }
  }
  if (has('address')) {
    const a = checkAddress(input.address);
    if (!a.ok) return a;
    out.address = a.value;
  }
  return { ok: true, value: out };
}

/**
 * What is on disk, made safe. A channel that does not read properly is dropped, not repaired. An address on this computer, or a token
 * variable not named NTFY_..., is kept and refused when an alert is sent, so that a rule changing never silently deletes a channel.
 */
export function readAlerts(saved: unknown): AlertsConfig {
  const o = plain(saved) ? saved : {};
  const out: AlertsConfig = { ...DEFAULT_ALERTS, events: { ...DEFAULT_ALERTS.events }, channels: [] };
  if (typeof o.enabled === 'boolean') out.enabled = o.enabled;
  if (typeof o.details === 'boolean') out.details = o.details;
  if (typeof o.failuresAlways === 'boolean') out.failuresAlways = o.failuresAlways;
  if (plain(o.events)) for (const k of ALERT_EVENTS) if (typeof o.events[k] === 'boolean') out.events[k] = o.events[k] as boolean;
  if (typeof o.address === 'string') {
    const a = checkAddress(o.address);
    if (a.ok) out.address = a.value;
  }
  for (const c of Array.isArray(o.channels) ? o.channels : []) {
    if (!plain(c) || typeof c.id !== 'string' || !((c.kind as string) in CHANNEL_KINDS) || typeof c.name !== 'string') continue;
    const ch: AlertChannel = { id: c.id, kind: c.kind as ChannelKind, name: c.name.slice(0, 60), enabled: c.enabled !== false };
    if (ch.kind === 'ntfy') {
      const s = checkNtfyServer(c.server, { loopback: true });
      const t = checkTopic(c.topic);
      if (!s.ok || !t.ok) continue;
      ch.server = s.value;
      ch.topic = t.value;
      const env = typeof c.tokenEnv === 'string' ? c.tokenEnv.trim() : '';
      if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(env)) ch.tokenEnv = env;
    } else {
      const u = checkAlertUrl(c.url, 'address', { loopback: true });
      if (!u.ok) continue;
      ch.url = u.value;
    }
    for (const k of ['lastOkAt', 'lastFailAt', 'lastFail'] as const) if (typeof c[k] === 'string') ch[k] = (c[k] as string).slice(0, 300);
    out.channels.push(ch);
  }
  return out;
}

// ---------------------------------------------------------------- what an alert says

export interface AlertFact {
  event: AlertEvent;
  /** The agent's name, when one is involved. */
  agent?: string;
  /** For "needs": what kind of item it is. */
  needKind?: NeedKind;
  /** Already cleaned of keys and tokens by the server. Only used when details are on. */
  detail?: string;
  /** For the weekly report: the headline numbers. */
  numbers?: string;
}

/** One line cut to at most `max` characters, with nothing but spaces between words. */
export function cutDetail(text: string | undefined, max = DETAIL_MAX): string {
  const t = (text ?? '')
    .replace(/<[^<>]{0,300}>/g, ' ') // Slack and HTML markup: <!channel>, <https://x|label>, <@U123>
    .replace(/\b(?:https?|ftp):\/\/\S+|\bwww\.\S+/gi, '[link removed]')
    .replace(/(^|[\s(])@[\w.-]+/g, '$1') // mentions: @here, @channel, @name
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** The sentence an alert carries. Without details it names only the kind of thing and the agent. */
export function alertText(f: AlertFact, details: boolean): string {
  const who = f.agent?.trim() || 'An agent';
  let base: string;
  switch (f.event) {
    case 'needs':
      base =
        f.needKind === 'reply'
          ? `${who} has a question for you.`
          : f.needKind === 'tool' || f.needKind === 'diff'
            ? `${who} needs your approval.`
            : f.agent
              ? `${who} needs your decision.`
              : 'Something needs your decision.';
      break;
    case 'review':
      base = `${who} has a result ready for you to review.`;
      break;
    case 'failed':
      base = f.agent ? `A run by ${who} failed.` : 'A run failed.';
      break;
    case 'held':
      base = f.agent ? `A run by ${who} was held by a limit.` : 'A run was held by a limit.';
      break;
    case 'report':
      return f.numbers ? `Your weekly report is ready. ${f.numbers}` : 'Your weekly report is ready.';
  }
  const d = details ? cutDetail(f.detail) : '';
  return d ? `${base} ${d}` : base;
}

export type AlertCounts = Partial<Record<AlertEvent, number>>;

/** The one summary sent when quiet hours end. */
export function summaryText(c: AlertCounts): string {
  const n = (k: AlertEvent) => c[k] ?? 0;
  const parts: string[] = [];
  if (n('needs')) parts.push(`${n('needs')} ${n('needs') === 1 ? 'thing needed' : 'things needed'} you`);
  if (n('review')) parts.push(`${n('review')} ${n('review') === 1 ? 'result is' : 'results are'} ready for review`);
  if (n('failed')) parts.push(`${n('failed')} ${n('failed') === 1 ? 'run' : 'runs'} failed`);
  if (n('held')) parts.push(`${n('held')} ${n('held') === 1 ? 'run was' : 'runs were'} held by a limit`);
  if (n('report')) parts.push('your weekly report is ready');
  if (!parts.length) return 'Quiet hours have ended. Nothing happened while you were away.';
  const joined = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `While you were away: ${joined}.`;
}

// ---------------------------------------------------------------- what each channel is sent

export interface Message {
  text: string;
  event: AlertEvent | 'summary' | 'test';
  link?: string;
  /** ISO time the alert was made. */
  at: string;
}
export interface Outgoing {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Slack reads &, < and > as markup (a <!channel> ping, a labelled link), so they go out as plain characters. */
export const escapeSlack = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Teams reads Markdown in a card's text: brackets, emphasis, backticks and angle brackets go out as plain characters. */
export const escapeTeams = (t: string): string => t.replace(/[\\`*_{}[\]()#+!|~<>]/g, (c) => `\\${c}`);

const json = (value: unknown): { headers: Record<string, string>; body: string } => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });

/** The request that delivers a message to a channel. `token` is the value of the channel's token variable, when it is set. */
export function outgoing(ch: AlertChannel, m: Message, token?: string): Outgoing | undefined {
  switch (ch.kind) {
    case 'ntfy': {
      if (!ch.server || !ch.topic) return undefined;
      const headers: Record<string, string> = { 'Content-Type': 'text/plain; charset=utf-8', Title: 'Dashed', Tags: 'bell' };
      if (m.event === 'needs' || m.event === 'failed') headers.Priority = 'high';
      if (m.link) headers.Click = m.link;
      if (token) headers.Authorization = `Bearer ${token}`;
      return { url: `${ch.server}/${encodeURIComponent(ch.topic)}`, headers, body: m.text };
    }
    case 'slack': {
      if (!ch.url) return undefined;
      const text = m.link ? `${escapeSlack(m.text)}\n<${m.link}|Open Dashed>` : escapeSlack(m.text);
      return { url: ch.url, ...json({ text }) };
    }
    case 'teams': {
      if (!ch.url) return undefined;
      const card = {
        type: 'AdaptiveCard',
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        version: '1.4',
        body: [
          { type: 'TextBlock', text: 'Dashed', weight: 'Bolder', size: 'Medium' },
          { type: 'TextBlock', text: escapeTeams(m.text), wrap: true },
        ],
        ...(m.link ? { actions: [{ type: 'Action.OpenUrl', title: 'Open Dashed', url: m.link }] } : {}),
      };
      return { url: ch.url, ...json({ type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card }] }) };
    }
    case 'webhook': {
      if (!ch.url) return undefined;
      return { url: ch.url, ...json({ app: 'Dashed', event: m.event, text: m.text, ...(m.link ? { link: m.link } : {}), at: m.at }) };
    }
  }
}
