// Redaction for everything that leaves the server process: SSE, API responses, logs, Notion posts.
// Agents can read secrets by accident (a pasted key in a file); this keeps them off the screen.

const SECRET_PATTERNS: [RegExp, string][] = [
  [/sk-ant-[A-Za-z0-9_-]{16,}/g, '[anthropic-key]'],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}/g, '[stripe-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[github-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[github-token]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[slack-token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[aws-key]'],
  [/\b(ntn|secret)_[A-Za-z0-9]{30,}/g, '[notion-token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[jwt]'],
  [/\bnvapi-[A-Za-z0-9_-]{20,}/g, '[nvidia-key]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private-key]'],
  // Connection strings with a password: postgres://user:pass@host keeps the user and host.
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/]{1,64}:)[^\s@/]{1,200}@/gi, '$1[redacted]@'],
  // Quoted values may contain spaces: password: "my long pass phrase".
  [/((?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret|password|passwd|pwd|client[_-]?secret|private[_-]?key|signing[_-]?key|credential|webhook[_-]?secret)["']?\s*[:=]\s*)(["'])(?:(?!\2)[^\n]){4,300}\2/gi, '$1$2[redacted]$2'],
  [/((?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret|password|passwd|pwd|client[_-]?secret|private[_-]?key|signing[_-]?key|credential|webhook[_-]?secret)["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, '$1[redacted]'],
  [/(Authorization:\s*(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]'],
];

const PII_PATTERNS: [RegExp, string][] = [
  // Tax file numbers (only with a TFN label, so ordinary 9-digit numbers are left alone).
  [/\b(TFN|tax file (?:number|no\.?))\b([^\d\n]{0,16})\d{3}[\s-]?\d{3}[\s-]?\d{2,3}\b/gi, '$1$2[tfn]'],
  // Emails: keep the domain so a reader still knows whose mailbox it was.
  [/\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '[email]@$1'],
  // Australian mobiles and landlines (+61 4xx xxx xxx, 04xx xxx xxx, (02) xxxx xxxx).
  [/(?:\+?61\s?|0)4\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/g, '[mobile]'],
  [/(?:\+?61\s?|\(0\d\)\s?|\b0)[2378][\s-]?\d{4}[\s-]?\d{4}\b/g, '[phone]'],
];

let envSecrets: string[] = [];

/** Collect the values of secret-looking environment variables once, so exact matches are redacted too. */
export function primeEnvSecrets(env: NodeJS.ProcessEnv = process.env): void {
  const out: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (!v || v.length < 8) continue;
    if (/(TOKEN|SECRET|PASSWORD|PASSWD|PWD|API_?KEY|_KEY$|_PAT$|CREDENTIAL|ADMIN_KEY|AUTH|WEBHOOK|SIGNING|PRIVATE|COOKIE|DSN|CONN(ECTION)?_?STRING)/i.test(k)) out.push(v);
  }
  envSecrets = out.sort((a, b) => b.length - a.length);
}

export function redactSecrets(text: string): string {
  if (!text) return text;
  let s = text;
  for (const v of envSecrets) if (s.includes(v)) s = s.split(v).join('[secret]');
  for (const [re, rep] of SECRET_PATTERNS) s = s.replace(re, rep);
  return s;
}

/** Secrets and personal details (emails, phone numbers). Use for anything shown or posted. */
export function redact(text: string): string {
  let s = redactSecrets(text);
  for (const [re, rep] of PII_PATTERNS) s = s.replace(re, rep);
  return s;
}

/** Redact every string inside a JSON-like value. */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactDeep(v);
    return out as T;
  }
  return value;
}

/** Like redactDeep, but only keys and tokens: names, emails and phone numbers stay. For what the owner needs to read in full. */
export function redactSecretsDeep<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactSecretsDeep(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactSecretsDeep(v);
    return out as T;
  }
  return value;
}

/** Characters that can hide text from a reviewer (bidi overrides, zero-width). */
export function hasHiddenUnicode(text: string): boolean {
  return /[​-‏‪-‮⁦-⁩﻿]/.test(text);
}

export function truncate(text: string, max = 600): string {
  if (!text) return text;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
