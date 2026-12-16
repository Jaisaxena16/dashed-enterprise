// Settings for the request desk: the small web form you share so other people can send requests to your own Dashed.
// Pure functions and no DOM, so the server (which enforces them) and the Settings page (which shows the same message
// before saving) use one set of rules. Every error is a plain sentence meant to be read by the person who typed it.
import { PORT, requestDeskPortFor } from './api.ts';

export interface RequestArea {
  /** Stable, lower case, letters digits and hyphens. A request keeps its area id, so renaming an area never loses one. */
  id: string;
  label: string;
}

export interface RequestDeskSettings {
  /** When off, the form listener is not running at all. */
  enabled: boolean;
  /** 'local' answers this computer only (127.0.0.1). 'network' answers anyone who can reach this computer (0.0.0.0). */
  bind: 'local' | 'network';
  port: number;
  /** An optional https:// address (or http://localhost) the link is built from, when you put the desk behind your own domain. Empty for none. */
  publicUrl: string;
  /** Allowed email domains, lower case, without the @. Empty means any valid email address. */
  domains: string[];
  areas: RequestArea[];
  title: string;
  /** Your own privacy notice, shown on the form to everyone who opens it. Plain text, empty for none. */
  privacyNotice: string;
  /** An optional https:// link to your full privacy policy, shown with the notice. Empty for none. */
  privacyUrl: string;
}

export const LIMITS = { areas: 12, domains: 20, label: 40, title: 60, url: 200, notice: 600 } as const;

/** Always shown on the form, whatever the settings: people are told that AI agents read their request. */
export const AI_NOTICE = 'AI agents read and sort every request. Anything that would change something waits for a person to approve it.';

/** The areas a new install starts with. Renaming or replacing them in Settings never touches requests already sent. */
export const DEFAULT_REQUEST_AREAS: readonly RequestArea[] = [
  { id: 'website', label: 'Website' },
  { id: 'automations', label: 'Automations' },
  { id: 'reports', label: 'Reports' },
  { id: 'customer-tools', label: 'Customer tools' },
  { id: 'other', label: 'Something else' },
];

export const DEFAULT_REQUEST_DESK: RequestDeskSettings = {
  // Off until you turn it on in Settings or the welcome: nothing listens for other people unless you choose it.
  enabled: false,
  bind: 'local',
  port: requestDeskPortFor(PORT),
  publicUrl: '',
  domains: [],
  areas: DEFAULT_REQUEST_AREAS.map((a) => ({ ...a })),
  title: 'Tell us what you need',
  privacyNotice: '',
  privacyUrl: '',
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const hasControl = (s: string): boolean => /[\u0000-\u001f\u007f<>\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\u061c\ufeff]/.test(s);
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

// ---------------------------------------------------------------- domains and addresses

const DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/;

/** "@Example.com" becomes "example.com". Anything that is not a plain domain name is refused. */
export function checkDomain(raw: unknown): Checked<string> {
  const text = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/^@+/, '').replace(/\.+$/, '') : '';
  if (!text) return bad('Type a domain name such as example.com.');
  if (!DOMAIN_RE.test(text)) return bad(`"${text.slice(0, 60)}" is not a domain name. Use something like example.com, with no spaces.`);
  return { ok: true, value: text };
}

export function checkDomains(raw: unknown): Checked<string[]> {
  if (!Array.isArray(raw)) return bad('The allowed domains must be a list.');
  const out: string[] = [];
  for (const item of raw) {
    const d = checkDomain(item);
    if (!d.ok) return d;
    if (!out.includes(d.value)) out.push(d.value);
  }
  if (out.length > LIMITS.domains) return bad(`You can allow up to ${LIMITS.domains} domains.`);
  return { ok: true, value: out };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The public address: https:// anywhere, or http:// for this computer only. Reduced to its origin ("https://host:port"). */
export function checkPublicUrl(raw: unknown): Checked<string> {
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  if (typeof raw !== 'string') return bad('The public address must be text.');
  const text = raw.trim();
  if (!text) return { ok: true, value: '' };
  if (text.length > LIMITS.url) return bad(`Keep the public address under ${LIMITS.url} characters.`);
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return bad('That is not a web address. Start it with https://, for example https://requests.example.com.');
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname))) {
    return bad('The public address must start with https://. Plain http:// is only allowed for localhost.');
  }
  if (u.username || u.password) return bad('Leave any user name and password out of the public address.');
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return bad('Use just the address, such as https://requests.example.com, with nothing after it.');
  return { ok: true, value: u.origin };
}

// ---------------------------------------------------------------- areas

/** A short stable id from a label: "Customer tools" is customer-tools. Never one of the ids in `taken`. */
export function areaId(label: string, taken: ReadonlySet<string>): string {
  const base =
    oneLine(label)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'area';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

export function checkAreas(raw: unknown): Checked<RequestArea[]> {
  if (!Array.isArray(raw)) return bad('The areas must be a list.');
  if (raw.length < 1) return bad('Keep at least one area, so people have something to choose.');
  if (raw.length > LIMITS.areas) return bad(`You can have up to ${LIMITS.areas} areas.`);
  const out: RequestArea[] = [];
  const labels = new Set<string>();
  const ids = new Set<string>();
  const pending: { label: string; id?: string }[] = [];
  for (const item of raw) {
    const o = obj(item);
    const label = typeof o.label === 'string' ? oneLine(o.label) : '';
    if (!label) return bad('Give every area a name.');
    if (label.length > LIMITS.label) return bad(`Keep area names under ${LIMITS.label} characters.`);
    if (hasControl(label)) return bad('Area names cannot hold angle brackets or control characters.');
    if (labels.has(label.toLowerCase())) return bad(`You already have an area called "${label}".`);
    labels.add(label.toLowerCase());
    const id = typeof o.id === 'string' ? o.id.trim() : '';
    if (id) {
      if (!/^[a-z0-9-]{1,40}$/.test(id)) return bad('An area id can only hold lower case letters, digits and hyphens.');
      if (ids.has(id)) return bad('Two areas share one id.');
      ids.add(id);
      pending.push({ label, id });
    } else pending.push({ label });
  }
  // Areas without an id get one that no other area uses.
  for (const p of pending) {
    const id = p.id ?? areaId(p.label, ids);
    ids.add(id);
    out.push({ id, label: p.label });
  }
  return { ok: true, value: out };
}

// ---------------------------------------------------------------- the whole section

export function checkTitle(raw: unknown): Checked<string> {
  const t = typeof raw === 'string' ? oneLine(raw) : '';
  if (!t) return bad('Give the form a title.');
  if (t.length > LIMITS.title) return bad(`Keep the form title under ${LIMITS.title} characters.`);
  if (hasControl(t)) return bad('The form title cannot hold angle brackets or control characters.');
  return { ok: true, value: t };
}

export function checkPrivacyNotice(raw: unknown): Checked<string> {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: '' };
  if (typeof raw !== 'string') return bad('The privacy notice must be text.');
  // Each line becomes its own paragraph on the form: spaces inside a line are tidied and empty lines dropped.
  const lines = raw.replace(/\r\n?/g, '\n').split('\n').map(oneLine).filter(Boolean);
  const t = lines.join('\n');
  if (t.length > LIMITS.notice) return bad(`Keep the privacy notice under ${LIMITS.notice} characters, and link to your full policy for the rest.`);
  if (lines.some(hasControl)) return bad('The privacy notice cannot hold angle brackets or control characters.');
  return { ok: true, value: t };
}

export function checkPrivacyUrl(raw: unknown): Checked<string> {
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  if (typeof raw !== 'string') return bad('The privacy policy link must be text.');
  const t = raw.trim();
  if (!t) return { ok: true, value: '' };
  if (t.length > LIMITS.url) return bad(`Keep the privacy policy link under ${LIMITS.url} characters.`);
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return bad('The privacy policy link must be a full address that starts with https://.');
  }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return bad('The privacy policy link must be a full address that starts with https://.');
  if (hasControl(t)) return bad('The privacy policy link cannot hold angle brackets or control characters.');
  // The stored address is the tidied one (accented letters become %-escapes, international names their xn-- form), so its length is the one that counts.
  if (u.href.length > LIMITS.url) return bad(`Keep the privacy policy link under ${LIMITS.url} characters.`);
  return { ok: true, value: u.href };
}

export function checkPort(raw: unknown, reserved: readonly number[] = []): Checked<number> {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1024 || n > 65535) return bad('The port must be a whole number from 1024 to 65535.');
  if (reserved.includes(n)) return bad('That port is used by Dashed itself. Pick a different one.');
  return { ok: true, value: n };
}

/**
 * A change to the request desk settings, checked as a whole. Fields left out keep their current value. The first problem
 * found is returned, in plain words. `reserved` lists ports Dashed itself uses.
 */
export function checkRequestDesk(raw: unknown, current: RequestDeskSettings, reserved: readonly number[] = []): Checked<RequestDeskSettings> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return bad('The request settings must be an object.');
  const o = obj(raw);
  const next: RequestDeskSettings = { ...current, domains: [...current.domains], areas: current.areas.map((a) => ({ ...a })) };
  if ('enabled' in o) {
    if (typeof o.enabled !== 'boolean') return bad('Enabled must be on or off.');
    next.enabled = o.enabled;
  }
  if ('bind' in o) {
    if (o.bind !== 'local' && o.bind !== 'network') return bad('Choose "This computer only" or "People on my network".');
    next.bind = o.bind;
  }
  if ('port' in o) {
    const p = checkPort(o.port, reserved);
    if (!p.ok) return p;
    next.port = p.value;
  }
  if ('publicUrl' in o) {
    const u = checkPublicUrl(o.publicUrl);
    if (!u.ok) return u;
    next.publicUrl = u.value;
  }
  if ('domains' in o) {
    const d = checkDomains(o.domains);
    if (!d.ok) return d;
    next.domains = d.value;
  }
  if ('areas' in o) {
    const a = checkAreas(o.areas);
    if (!a.ok) return a;
    next.areas = a.value;
  }
  if ('title' in o) {
    const t = checkTitle(o.title);
    if (!t.ok) return t;
    next.title = t.value;
  }
  if ('privacyNotice' in o) {
    const n = checkPrivacyNotice(o.privacyNotice);
    if (!n.ok) return n;
    next.privacyNotice = n.value;
  }
  if ('privacyUrl' in o) {
    const l = checkPrivacyUrl(o.privacyUrl);
    if (!l.ok) return l;
    next.privacyUrl = l.value;
  }
  return { ok: true, value: next };
}

/** Reads saved settings leniently: a damaged part falls back to its default, so a bad file never keeps Dashed from starting. */
export function readRequestDesk(raw: unknown): RequestDeskSettings {
  const base: RequestDeskSettings = { ...DEFAULT_REQUEST_DESK, domains: [], areas: DEFAULT_REQUEST_DESK.areas.map((a) => ({ ...a })) };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const o = obj(raw);
  const out = base;
  if (typeof o.enabled === 'boolean') out.enabled = o.enabled;
  if (o.bind === 'local' || o.bind === 'network') out.bind = o.bind;
  const port = checkPort(o.port);
  if (port.ok) out.port = port.value;
  const url = checkPublicUrl(o.publicUrl);
  if (url.ok) out.publicUrl = url.value;
  const domains = checkDomains(o.domains);
  if (domains.ok) out.domains = domains.value;
  const areas = checkAreas(o.areas);
  if (areas.ok) out.areas = areas.value;
  const title = checkTitle(o.title);
  if (title.ok) out.title = title.value;
  const notice = checkPrivacyNotice(o.privacyNotice);
  if (notice.ok) out.privacyNotice = notice.value;
  const policy = checkPrivacyUrl(o.privacyUrl);
  if (policy.ok) out.privacyUrl = policy.value;
  return out;
}

/** "a.com", "a.com or b.com", "a.com, b.com or c.com". */
export function orList(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;
}

/** The sentence under the email question on the form. */
export function emailRule(domains: readonly string[]): string {
  return domains.length ? `Please use an email address that ends in ${orList(domains.map((d) => `@${d}`))}.` : 'We use it only to reply to you.';
}

/** The plain words the status page shows for each internal status. The email, agent names and run ids are never part of it. */
export const PUBLIC_STATUS: Record<string, string> = {
  New: 'Received',
  Triaged: 'Received',
  'In progress': 'Being looked at',
  'Waiting on you': 'Waiting on the team',
  Done: 'Done',
  "Won't do": 'Closed without changes',
};
