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

/** localhost and 127.x only: plain http is never used to reach anywhere else. */
export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

/** An address a message may be sent to: https, or http only to this computer (and only where `loopback` is not switched off: the app never sends to a port on this computer by itself). No sign-in details inside it. */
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
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && opts.loopback !== false && isLoopbackHost(u.hostname))) return fail('The address must start with https://.');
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

const SECRET_NAME = /ANTHROPIC|OPENAI|CLAUDE|AWS|AZURE|GITHUB|^GH_|STRIPE|GOOGLE|SECRET|PASSWORD|API_?KEY|DASHED/i;

/** The name of an environment variable (never the token itself). Empty for none. */
export function checkEnvName(value: unknown): Checked<string> {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return { ok: true, value: '' };
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(text)) return fail('Give the name of an environment variable, such as NTFY_TOKEN. Do not type the token itself.');
  // The token is sent to the server typed above, so a variable that holds another service's key must not be named by mistake.
  if (!/^NTFY_/i.test(text) && SECRET_NAME.test(text)) return fail('That variable looks like it holds a key for another service, and it would be sent to this server. Use a variable only for ntfy, such as NTFY_TOKEN.');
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

/** What is on disk, made safe. A channel that does not read properly is dropped, not repaired. */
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
      const s = checkNtfyServer(c.server);
      const t = checkTopic(c.topic);
      if (!s.ok || !t.ok) continue;
      ch.server = s.value;
      ch.topic = t.value;
      const env = checkEnvName(c.tokenEnv);
      if (env.ok && env.value) ch.tokenEnv = env.value;
    } else {
      const u = checkAlertUrl(c.url);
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
