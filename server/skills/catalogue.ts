// The skill and MCP catalogue. It lists every skill Claude Code can load for an agent run (user
// skills and commands, every enabled plugin, plugins inside the skills folder, claude.ai-synced
// plugins and skills) and every MCP server the owner has configured, with risk and usability in plain
// English. Raw MCP configs can hold secrets, so they stay in this process only: nothing secret is
// cached, logged or sent to the browser, and ${VAR} references are expanded only when a run asks.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import type { McpServerConfig, Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { McpRisk, McpServerInfo, SkillCategory, SkillInfo } from '../../shared/types.ts';
import type { CreateCatalogue, Logger, SkillCatalogue } from '../contracts.ts';
import { CLAUDE_DIR, CLAUDE_JSON, DATA_DIR, APP_DATA_BASE, canonical } from '../paths.ts';
import { splitPluginDirs } from '../platform.ts';
import { atomicWrite } from '../store.ts';
import { redact } from '../redact.ts';
import { scriptedRunner } from '../test-mode.ts';
import { claudeEnv } from '../agents/sdk-env.ts';

// ---------------------------------------------------------------- constants

/** The in-process server the runner adds itself (server/agents/dashed-tools.ts). */
export const DASHED_SERVER = 'dashed';
export const NOT_LOADED = 'Not loaded by Claude Code';

const CACHE_FILE = 'catalogue-cache.json';
const PROBE_FILE = 'skill-probe.json';
const CACHE_VERSION = 2;
const PROBE_VERSION = 1;
const PROBE_TTL_MS = 24 * 60 * 60_000;
const PROBE_RETRY_MS = 6 * 60 * 60_000;
const PROBE_TIMEOUT_MS = 90_000;
const DEFAULT_PROBE_DELAY_MS = 5_000;
const DESCRIPTION_MAX = 1024;
const HEAD_BYTES = 64 * 1024;

/** Servers the router may add on its own (only while usable). */
const AUTO_SERVERS = new Set(['playwright', 'markitdown']);
/** Bundled with Claude Code (found in the CLI the SDK ships), used only before the first probe result. */
const FALLBACK_BUNDLED: Record<string, string> = {
  'security-review': 'Complete a security review of the pending changes on the current branch.',
};

// ---------------------------------------------------------------- types

export interface RawSkill {
  id: string; // as invoked
  aliases: string[]; // other spellings Claude Code also answers to
  name: string;
  description: string;
  source: string; // 'user' | 'bundled' | 'anthropic-skills' | plugin name
  plugin?: string;
  path?: string;
}

export interface ProbeResult {
  at: string;
  cliVersion?: string;
  skills: string[]; // system/init skills: what the model can call
  /** system/init slash_commands. A skill listed here is loaded, even if `skills` leaves it out. */
  slashCommands?: string[];
  commands: { name: string; description: string }[];
  plugins: { name: string; path: string }[];
}

interface ProbeCache extends ProbeResult {
  version: number;
  diskKey: string;
}

export type ProbeFn = () => Promise<ProbeResult | null>;

export interface CatalogueOptions {
  log: Logger;
  claudeDir?: string;
  claudeJson?: string;
  /** The folders agents work in (Settings). Project .mcp.json files are looked for in them and one and two levels below. */
  workFolders?: () => string[];
  localAppData?: string;
  dataDir?: string;
  /** Used for ${VAR} expansion, PATH lookups and usability. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** false: never probe (tests, fake runner). A function replaces the real SDK probe. */
  probe?: boolean | ProbeFn;
  probeDelayMs?: number;
}

interface Paths {
  claudeDir: string;
  claudeJson: string;
  workFolders: () => string[];
  localAppData: string;
  dataDir: string;
  /** False when CLAUDE_CONFIG_DIR is set: discovery then stays inside that folder and ignores the desktop app's copies. */
  desktopFallback: boolean;
}

interface PluginRoot {
  name: string;
  root: string;
  origin: 'installed' | 'dir' | 'skills-dir' | 'synced' | 'probe' | 'desktop';
}

interface SkillFile {
  file: string;
  kind: 'skill' | 'command';
  folder: string; // skill folder name, or command file name without .md
  scope: 'user' | 'plugin' | 'synced';
  plugin?: string;
  mtimeMs: number;
  size: number;
}

interface RawServer {
  type: 'stdio' | 'http' | 'sse';
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
}

interface ServerEntry {
  info: McpServerInfo;
  raw: RawServer | null;
}

// ---------------------------------------------------------------- small helpers

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const stripBom = (s: string): string => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

function statSafe(p: string): fs.Stats | undefined {
  try {
    return fs.statSync(p); // follows symlinks and junctions
  } catch {
    return undefined;
  }
}
const isDir = (p: string): boolean => statSafe(p)?.isDirectory() ?? false;
const isFile = (p: string): boolean => statSafe(p)?.isFile() ?? false;

function listDir(p: string): string[] {
  try {
    return fs.readdirSync(p).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
  } catch {
    return undefined;
  }
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

function envGet(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const exact = env[name];
  if (exact !== undefined) return exact;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(env)) if (k.toLowerCase() === lower) return v;
  return undefined;
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** Inside `root` (both resolved): guards plugin.json paths such as "../../elsewhere". */
function within(root: string, p: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// ---------------------------------------------------------------- front matter

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---/;
const FM_OPEN_RE = /^---\r?\n/;
const ID_RE = /^[A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?$/;

/** YAML front matter, parsed with the yaml package. Falls back to a line reader for sloppy YAML. */
export function parseFrontMatter(text: string): { data: Json; body: string } {
  const t = stripBom(text);
  const m = FM_RE.exec(t);
  if (!m) return { data: {}, body: t };
  let data: Json = {};
  try {
    const parsed: unknown = parseYaml(m[1], { logLevel: 'error', uniqueKeys: false });
    data = isObj(parsed) ? parsed : {};
  } catch {
    data = lenientFrontMatter(m[1]);
  }
  return { data, body: t.slice(m[0].length) };
}

/** Top-level `key: value` pairs, block scalars and indented continuations. Good enough for name/description. */
function lenientFrontMatter(src: string): Json {
  const out: Json = {};
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const key = m[1];
    let value = m[2].trim();
    const block = /^[>|][+-]?$/.test(value);
    const parts: string[] = block ? [] : [value];
    while (i + 1 < lines.length && (/^[ \t]+\S/.test(lines[i + 1]) || (block && lines[i + 1].trim() === ''))) {
      parts.push(lines[++i].trim());
    }
    if (!block && value === '' && parts.length > 1) continue; // a nested map: not needed here
    value = parts.join(block && value.startsWith('|') ? '\n' : ' ').trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value === 'true' ? true : value === 'false' ? false : value;
  }
  return out;
}

function readHead(file: string): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    const text = buf.subarray(0, n).toString('utf8');
    if (n === HEAD_BYTES && FM_OPEN_RE.test(stripBom(text)) && !FM_RE.test(stripBom(text))) {
      return fs.readFileSync(file, 'utf8'); // front matter longer than the head
    }
    return text;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function firstParagraph(body: string): string {
  const lines: string[] = [];
  let inFence = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || line.startsWith('#') || line.startsWith('<') || line === '$ARGUMENTS') {
      if (lines.length) break;
      continue;
    }
    if (!line) {
      if (lines.length) break;
      continue;
    }
    lines.push(line.replace(/[*_`]/g, ''));
  }
  return oneLine(lines.join(' '), 300);
}

// ---------------------------------------------------------------- categories

const CATEGORY_ORDER: SkillCategory[] = [
  'security',
  'testing',
  'fixing',
  'review',
  'robustness',
  'design',
  'motion',
  'legal',
  'finance',
  'marketing',
  'research',
  'planning',
  'data',
  'writing',
  'business',
  'media',
  'meta',
];

const CATEGORY_RE: Record<Exclude<SkillCategory, 'other'>, RegExp> = {
  security: /\b(security|secure|vulnerab\w*|threat\w*|secrets?|owasp|pentest\w*|cve|xss|csrf|ssrf|injection|harden\w*|agentshield|exploit\w*)\b/g,
  testing: /\b(tests?|testing|tdd|e2e|end-to-end|qa|playwright|coverage|regression|verif\w*|accessibility|a11y|accesslint|acceptance)\b/g,
  fixing: /\b(debug\w*|fix|fixes|fixing|bugs?|diagnos\w*|troubleshoot\w*|root[- ]cause|nemesis|build[- ]errors?|type errors?|broken|failing|crash\w*)\b/g,
  review: /\b(reviews?|reviewing|critique|audit|audits|auditing|lint\w*|quality|guidelines|refactor\w*|simplif\w*|tech[- ]debt|best practices|standards)\b/g,
  robustness: /\b(error[- ]handling|errors?|reliab\w*|resilien\w*|incidents?|observab\w*|monitor\w*|retr(y|ies)|uptime|health|fallbacks?|circuit|alert\w*|runbooks?|grafana|langfuse|tracing|failures?)\b/g,
  design: /\b(design\w*|ui|ux|frontend|front[- ]end|css|tailwind|figma|layouts?|typograph\w*|themes?|landing[- ]pages?|websites?|web[- ]design|visual\w*|colou?rs?|components?|interfaces?|brand[- ]guidelines)\b/g,
  motion: /\b(motion|animat\w*|scroll\w*|spline|videos?|kinetic|remotion|storyboard\w*|reels?|transitions?|framer|3d scenes?)\b/g,
  legal: /\b(legal|contracts?|nda|complian\w*|governance|polic(y|ies)|privacy|regulat\w*|gdpr|terms|signatures?|licen[cs]\w*|laws?)\b/g,
  finance: /\b(financ\w*|invoices?|payroll|tax|accounting|ledger|cash|budget\w*|stripe|payments?|journal|reconcil\w*|revenue|valuation\w*|earnings|investors?|cap[- ]table|carta|daloopa|equity|loans?|trad(er|ing)|portfolio\w*|bookkeep\w*|fees?|pricing)\b/g,
  marketing: /\b(marketing|seo|linkedin|social|content|campaigns?|copywrit\w*|newsletters?|press[- ]release|positioning|growth|audiences?|youtube|yt|ads|advertis\w*|brand|branding|posts?|blogs?|engagement|outreach|hooks?|viral)\b/g,
  research: /\b(research\w*|competit\w*|market|landscape|intel\w*|investigat\w*|search\w*|interviews?|personas?|jobs[- ]to[- ]be[- ]done|pestel|porter\w*|swot|tam|surveys?|insights?|benchmark\w*|scrap\w*)\b/g,
  planning: /\b(plan|plans|planning|roadmaps?|prioriti\w*|strateg\w*|okrs?|epics?|user[- ]stor\w*|backlog|sprints?|prd|specs?|specification|brainstorm\w*|discovery|framing|opportunit\w*|hypothes\w*|tasks?|milestones?|scop\w*|requirements?|architect\w*|decisions?|status[- ]reports?|change[- ]requests?|stakeholders?)\b/g,
  data: /\b(data|sql|quer(y|ies)|analytic\w*|dashboards?|charts?|viz|visuali[sz]\w*|metrics?|spreadsheets?|xlsx|excel|statistic\w*|tracking|bigquery|qdrant|vectors?|warehouse|kpis?|csv)\b/g,
  writing: /\b(writ\w*|docs|documentation|copy|articles?|prose|edit\w*|voice|comms|summar\w*|transcripts?|docx|pptx|memos?|readme|human[- ]writing|drafts?|tone)\b/g,
  business: /\b(sales|crm|leads?|pipelines?|customers?|deals?|accounts?|operations|hr|hiring|recruit\w*|onboard\w*|vendors?|proposals?|saas|business|executives?|support|tickets?|clients?|meetings?|workshops?|small[- ]business|smb)\b/g,
  media: /\b(images?|photos?|audio|3d|blender|render\w*|unity|unreal|godot|textures?|lighting|materials|sculpt\w*|rigging|meshes?|assets?|pdfs?|music|voiceover)\b/g,
  meta: /\b(skills?|plugins?|mcp|claude|agents?|harness|hooks|memory|sessions?|config\w*|setup|superpowers|handoff|context|prompts?|model[- ]route|loop|checkpoint|worktrees?|subagents?|swarms?|codemaps?|commands?)\b/g,
};

/** Explicit categories where keywords mislead. */
const CATEGORY_OVERRIDES: Record<string, SkillCategory> = {
  nemesis: 'fixing',
  'karpathy-guidelines': 'review',
  'human-writing': 'writing',
  fde: 'planning',
  'harness-audit': 'review',
  'security-scan': 'security',
  'security-review': 'security',
  'code-review': 'review',
  'build-fix': 'fixing',
  'error-handling': 'robustness',
  'qa-review': 'testing',
  'website-launch-checklist': 'design',
  'web-design-guidelines': 'design',
  'accesslint-audit': 'testing',
  'deep-research': 'research',
  'prompt-motion-playbook': 'motion',
  'scroll-craft': 'motion',
  'brand-voice': 'marketing',
  dashed: 'meta',
  stripe: 'finance',
};

function countHits(re: RegExp, text: string, cap: number): number {
  const seen = new Set<string>();
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    seen.add(m[0]);
    if (seen.size >= cap) break;
  }
  return seen.size;
}

/** Keyword rules over id, plugin, name (strong) and description (weak) into one SkillCategory. */
export function categorize(s: { id: string; name: string; description: string; plugin?: string }): SkillCategory {
  const bare = s.id.includes(':') ? s.id.slice(s.id.indexOf(':') + 1) : s.id;
  const forced = CATEGORY_OVERRIDES[s.id] ?? CATEGORY_OVERRIDES[bare];
  if (forced) return forced;
  // Plugin names such as "mattpocock-skills" say nothing about the skill, so "skills" is dropped.
  const plugin = (s.plugin ?? (s.id.includes(':') ? s.id.slice(0, s.id.indexOf(':')) : '')).replace(/-?skills?$/i, '');
  const head = `${bare} ${plugin} ${s.name}`.toLowerCase().replace(/[:_-]+/g, ' ');
  if (/\bseo\b/.test(head)) return 'marketing';
  const desc = s.description.toLowerCase();
  let best: SkillCategory = 'other';
  let bestScore = 0;
  for (const cat of CATEGORY_ORDER) {
    const re = CATEGORY_RE[cat as Exclude<SkillCategory, 'other'>];
    const score = 3 * countHits(re, head, 6) + countHits(re, desc, 4);
    if (score > bestScore) {
      best = cat;
      bestScore = score;
    }
  }
  return best;
}

// ---------------------------------------------------------------- what is never picked automatically

const WHY = {
  send: 'It sends email, messages or invites to real people, so Dashed never adds it on its own.',
  spend: 'It spends money or paid credits, so Dashed never adds it on its own.',
  publish: 'It publishes or posts in public, so Dashed never adds it on its own.',
  trade: 'It trades or manages investments, so Dashed never adds it on its own.',
  liveWrite: 'It writes live CRM or finance records, so Dashed never adds it on its own.',
  config: 'It changes Claude Code itself or schedules work, so add it by hand when you need it.',
};
const paidWhy = (what: string) => `It needs ${what}, which agents do not have.`;

const TRANSCRIPT_FAMILY = new Set(['captions', 'subtitles', 'transcript', 'transcriptapi', 'video-transcript', 'yt']);

const SMALL_BUSINESS: Record<string, string> = {
  'pay-the-bills': WHY.spend,
  'invoice-chase': WHY.send,
  'speed-to-lead': WHY.send,
  reactivate: WHY.send,
  'outreach-composer': WHY.send,
  'crm-autopilot': WHY.liveWrite,
  'inbox-manager': WHY.send,
  'ap-processor': WHY.spend,
  restock: WHY.spend,
  'ad-manager': WHY.spend,
  'social-content-engine': WHY.publish,
  'review-reputation': WHY.publish,
  'ticket-deflector': WHY.send,
  'grow-pipeline': WHY.send,
  'lead-finder': WHY.spend,
  'call-list': WHY.liveWrite,
  'hiring-screener': WHY.send,
  'canva-creator': paidWhy('a Canva sign-in'),
};

const SALES_WRITES = new Set(['log-activity', 'update-opportunity', 'route-lead', 'end-of-day', 'account-plan', 'renewal-radar']);

const SENDS = new Set([
  'slack-by-salesforce:slack-messaging',
  'legal:signature-request',
  'sales:schedule-meeting',
  'sales:draft-outreach',
]);

const PAID_PLUGINS: Record<string, string> = {
  'runway-api': 'a paid Runway account',
  daloopa: 'a paid Daloopa account',
  'sp-global': 'an S&P Global subscription',
  'bigdata-com': 'a paid Bigdata.com account',
  zoominfo: 'a paid ZoomInfo account',
  canva: 'a Canva sign-in',
  'adobe-for-creativity': 'an Adobe sign-in',
  figma: 'a Figma sign-in',
  exa: 'a paid Exa key',
  tavily: 'a paid Tavily key',
  'apify-ultimate-scraper': 'a paid Apify token',
  activecampaign: 'an ActiveCampaign sign-in to its live contacts and automations',
};

const CONFIG_SKILLS = new Set([
  'update-config',
  'keybindings-help',
  'fewer-permission-prompts',
  'loop',
  'schedule',
  'mods',
  'capture-correction',
]);

export interface SkillFacts {
  id: string;
  name: string;
  description: string;
  plugin?: string;
  source: string;
}

/** autoPick false (with a reason) for anything that sends, spends, publishes, trades, writes live
 * CRM or finance data, needs a paid key, or changes Claude Code itself. */
export function autoPickRule(s: SkillFacts): { autoPick: boolean; blockReason?: string } {
  const block = (blockReason: string) => ({ autoPick: false, blockReason });
  const id = s.id.toLowerCase();
  const plugin = (s.plugin ?? (id.includes(':') ? id.slice(0, id.indexOf(':')) : '')).toLowerCase();
  const bare = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;

  if (!plugin && (TRANSCRIPT_FAMILY.has(id) || id.startsWith('youtube-'))) return block(paidWhy('a paid transcript service key'));
  if (id === 'instantly' || plugin === 'instantly' || bare.startsWith('instantly')) {
    return block('It runs Instantly cold email campaigns, which send real email, so Dashed never adds it on its own.');
  }
  if (plugin === 'apollo' || id.startsWith('apollo-')) {
    return block('It uses Apollo credits and can load contacts into live email sequences, so Dashed never adds it on its own.');
  }
  if (/(^|[-:])stripe([-:]|$)/.test(id)) return block('It works with Stripe payments, so Dashed never adds it on its own.');
  if (plugin.startsWith('carta-') || id.startsWith('carta-')) return block(paidWhy('a Carta sign-in to live cap table and investor data'));
  if (/(^|-)(trader|trading)(-|$)/.test(plugin) || /(^|[-:])(trader|trading)([-:]|$)/.test(id) || /\btrad(er|ing)\b/i.test(s.name)) {
    return block(WHY.trade);
  }
  if (plugin === 'postiz' || id === 'postiz') return block(WHY.publish);
  if (plugin === 'zapier' || id.startsWith('zapier')) return block('It runs actions in other apps through Zapier, so Dashed never adds it on its own.');
  if (/(^|-)crm(-|$)/.test(bare)) return block(WHY.liveWrite);
  if (SENDS.has(id) || (plugin === 'twilio-developer-kit' && /(^|-)(send|outbound)(-|$)/.test(bare))) return block(WHY.send);
  if (plugin === 'small-business' && SMALL_BUSINESS[bare]) return block(SMALL_BUSINESS[bare]);
  if (plugin === 'sales' && SALES_WRITES.has(bare)) return block(WHY.liveWrite);
  if (id === 'wix:wix-manage') return block('It changes a live Wix site, so Dashed never adds it on its own.');
  if (PAID_PLUGINS[plugin]) return block(paidWhy(PAID_PLUGINS[plugin]));
  if ((!plugin && CONFIG_SKILLS.has(id)) || plugin === 'cowork-plugin-management') return block(WHY.config);
  return { autoPick: true };
}

// ---------------------------------------------------------------- plugin roots

function pluginJson(root: string): Json {
  const pj = readJson(path.join(root, '.claude-plugin', 'plugin.json'));
  return isObj(pj) ? pj : {};
}

function pluginNameOf(root: string, fallback: string): string {
  return str(pluginJson(root).name).trim() || fallback;
}

const hasManifest = (dir: string): boolean => isFile(path.join(dir, '.claude-plugin', 'plugin.json'));

/** The bucket folders under a synced/ folder: the one named by a `.bucket-<name>` marker, else all (newest first). */
function syncedBuckets(base: string): string[] {
  const entries = listDir(base);
  const marker = entries.find((e) => e.startsWith('.bucket-'));
  if (marker) {
    const b = path.join(base, marker.slice('.bucket-'.length));
    if (isDir(b)) return [b];
  }
  return entries
    .filter((e) => !e.startsWith('.') && isDir(path.join(base, e)))
    .map((e) => path.join(base, e))
    .sort((a, b) => (statSafe(b)?.mtimeMs ?? 0) - (statSafe(a)?.mtimeMs ?? 0));
}

const GEN_RE = /^(.*)~g(\d+)$/;

/** Active generation folder per synced plugin: from manifest.json when present, else the highest ~gN. */
function syncedPluginFolders(bucket: string): string[] {
  const out = new Map<string, string>();
  const manifest = readJson(path.join(bucket, 'manifest.json'));
  if (isObj(manifest) && Array.isArray(manifest.plugins)) {
    for (const p of manifest.plugins) {
      if (!isObj(p) || p.enabled === false) continue;
      const name = str(p.name);
      if (!name || name.includes('/') || name.includes('\\')) continue;
      const gen = Math.max(1, Math.floor(Number(p.generation) || 1));
      const folder = gen > 1 ? `${name}~g${gen}` : name;
      if (isDir(path.join(bucket, folder))) out.set(name, folder);
    }
  }
  if (!out.size) {
    const best = new Map<string, { folder: string; gen: number }>();
    for (const e of listDir(bucket)) {
      if (e.startsWith('.') || !isDir(path.join(bucket, e))) continue;
      const m = GEN_RE.exec(e);
      const base = m ? m[1] : e;
      const gen = m ? Number(m[2]) : 1;
      const cur = best.get(base);
      if (!cur || gen > cur.gen) best.set(base, { folder: e, gen });
    }
    for (const [base, v] of best) out.set(base, v.folder);
  }
  return [...out.values()].map((f) => path.join(bucket, f));
}

function discoverPluginRoots(p: Paths, probe: ProbeResult | null): { base: PluginRoot[]; extra: PluginRoot[] } {
  const base: PluginRoot[] = [];
  const names = new Set<string>();
  const seenRoots = new Set<string>();
  const add = (list: PluginRoot[], r: PluginRoot) => {
    const key = path.resolve(r.root).toLowerCase();
    if (!r.name || names.has(r.name) || seenRoots.has(key)) return;
    names.add(r.name);
    seenRoots.add(key);
    list.push(r);
  };

  const settings = readJson(path.join(p.claudeDir, 'settings.json'));
  const enabled = isObj(settings) && isObj(settings.enabledPlugins) ? settings.enabledPlugins : {};

  // 1. Plugins installed from marketplaces (user scope).
  const installed = readJson(path.join(p.claudeDir, 'plugins', 'installed_plugins.json'));
  if (isObj(installed) && isObj(installed.plugins)) {
    for (const [key, val] of Object.entries(installed.plugins)) {
      if (enabled[key] === false) continue;
      for (const e of Array.isArray(val) ? val : [val]) {
        if (!isObj(e)) continue;
        const scope = str(e.scope) || 'user';
        const root = str(e.installPath);
        if (scope !== 'user' || !root || !isDir(root)) continue;
        add(base, { name: key.split('@')[0] || pluginNameOf(root, key), root, origin: 'installed' });
      }
    }
  }

  // 2. Extra plugin folders from settings.json env CLAUDE_CODE_PLUGIN_DIRS (only that key is read).
  const dirs = isObj(settings) && isObj(settings.env) ? str(settings.env.CLAUDE_CODE_PLUGIN_DIRS) : '';
  for (const d of splitPluginDirs(dirs)) {
    const dir = path.resolve(d);
    if (hasManifest(dir)) add(base, { name: pluginNameOf(dir, path.basename(dir)), root: dir, origin: 'dir' });
    else for (const c of listDir(dir)) if (hasManifest(path.join(dir, c))) add(base, { name: pluginNameOf(path.join(dir, c), c), root: path.join(dir, c), origin: 'dir' });
  }

  // 3. Plugins that live inside a user skill folder (a skill repo that is also a plugin).
  const skillsDir = path.join(p.claudeDir, 'skills');
  for (const e of listDir(skillsDir)) {
    const dir = path.join(skillsDir, e);
    if (e !== 'synced' && hasManifest(dir)) add(base, { name: pluginNameOf(dir, e), root: dir, origin: 'skills-dir' });
  }

  // 4. claude.ai plugins synced for Claude Code (the copies the CLI and the SDK load).
  const syncedBase = path.join(p.claudeDir, 'plugins', 'synced');
  const buckets = syncedBuckets(syncedBase);
  for (const bucket of buckets) {
    for (const root of syncedPluginFolders(bucket)) {
      const folder = path.basename(root).replace(GEN_RE, '$1');
      add(base, { name: pluginNameOf(root, folder), root, origin: 'synced' });
    }
  }

  // 5. Fallback when nothing is synced yet: the desktop app's own plugin copies under AppData. Not read when
  // CLAUDE_CONFIG_DIR points Claude Code at its own folder: those copies belong to a different setup.
  if (!buckets.length && p.desktopFallback) {
    for (const app of listDir(path.join(p.localAppData, 'Claude-Data'))) {
      if (!app.startsWith('claude_')) continue;
      const appDir = path.join(p.localAppData, 'Claude-Data', app);
      const rpm = path.join(appDir, 'rpm');
      for (const a of listDir(rpm)) for (const b of listDir(path.join(rpm, a))) for (const c of listDir(path.join(rpm, a, b))) {
        const root = path.join(rpm, a, b, c);
        if (c.startsWith('plugin_') && hasManifest(root)) add(base, { name: pluginNameOf(root, c), root, origin: 'desktop' });
      }
      const sp = path.join(appDir, 'local-agent-mode-sessions', 'skills-plugin');
      const spRoots: string[] = [];
      for (const a of listDir(sp)) for (const b of listDir(path.join(sp, a))) if (hasManifest(path.join(sp, a, b))) spRoots.push(path.join(sp, a, b));
      spRoots.sort((x, y) => (statSafe(y)?.mtimeMs ?? 0) - (statSafe(x)?.mtimeMs ?? 0));
      for (const root of spRoots) add(base, { name: pluginNameOf(root, 'anthropic-skills'), root, origin: 'desktop' });
    }
  }

  // 6. Plugins Claude Code reported loading that none of the above found.
  const extra: PluginRoot[] = [];
  for (const pl of probe?.plugins ?? []) {
    if (!pl.path || !isDir(pl.path)) continue;
    add(extra, { name: pl.name, root: pl.path, origin: 'probe' });
  }
  return { base, extra };
}

// ---------------------------------------------------------------- skill files

function fileEntry(file: string, rest: Omit<SkillFile, 'file' | 'mtimeMs' | 'size'>): SkillFile | null {
  const st = statSafe(file);
  if (!st?.isFile()) return null;
  return { file, mtimeMs: Math.round(st.mtimeMs), size: st.size, ...rest };
}

function asList(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return [];
}

function pluginSkillFiles(pr: PluginRoot): SkillFile[] {
  const out: SkillFile[] = [];
  const pj = pluginJson(pr.root);
  const skillDirs = [path.join(pr.root, 'skills'), ...asList(pj.skills).map((s) => path.resolve(pr.root, s))].filter((d) => within(pr.root, d));
  const seen = new Set<string>();
  for (const d of skillDirs) {
    const candidates = isFile(path.join(d, 'SKILL.md')) ? [d] : listDir(d).map((c) => path.join(d, c));
    for (const c of candidates) {
      const f = path.join(c, 'SKILL.md');
      if (seen.has(f.toLowerCase())) continue;
      const e = fileEntry(f, { kind: 'skill', folder: path.basename(c), scope: 'plugin', plugin: pr.name });
      if (e) {
        seen.add(f.toLowerCase());
        out.push(e);
      }
    }
  }
  // A single-skill plugin keeps SKILL.md at its root (for example the Apify skills): "<plugin>:<plugin>".
  if (!out.length && !asList(pj.skills).length && !isDir(path.join(pr.root, 'skills'))) {
    const e = fileEntry(path.join(pr.root, 'SKILL.md'), { kind: 'skill', folder: pr.name, scope: 'plugin', plugin: pr.name });
    if (e) out.push(e);
  }
  const cmdPaths = [path.join(pr.root, 'commands'), ...asList(pj.commands).map((s) => path.resolve(pr.root, s))].filter((d) => within(pr.root, d));
  for (const c of cmdPaths) {
    const files = c.toLowerCase().endsWith('.md') ? [c] : listDir(c).filter((f) => f.toLowerCase().endsWith('.md')).map((f) => path.join(c, f));
    for (const f of files) {
      if (seen.has(f.toLowerCase())) continue;
      const e = fileEntry(f, { kind: 'command', folder: path.basename(f).replace(/\.md$/i, ''), scope: 'plugin', plugin: pr.name });
      if (e) {
        seen.add(f.toLowerCase());
        out.push(e);
      }
    }
  }
  return out;
}

function userSkillFiles(p: Paths): SkillFile[] {
  const out: SkillFile[] = [];
  const skillsDir = path.join(p.claudeDir, 'skills');
  for (const e of listDir(skillsDir)) {
    if (e === 'synced' || e.startsWith('.')) continue;
    const f = fileEntry(path.join(skillsDir, e, 'SKILL.md'), { kind: 'skill', folder: e, scope: 'user' });
    if (f) out.push(f);
  }
  const cmdDir = path.join(p.claudeDir, 'commands');
  for (const e of listDir(cmdDir)) {
    if (!e.toLowerCase().endsWith('.md')) continue;
    const f = fileEntry(path.join(cmdDir, e), { kind: 'command', folder: e.replace(/\.md$/i, ''), scope: 'user' });
    if (f) out.push(f);
  }
  for (const bucket of syncedBuckets(path.join(skillsDir, 'synced'))) {
    for (const e of listDir(bucket)) {
      if (e.startsWith('.')) continue;
      const f = fileEntry(path.join(bucket, e, 'SKILL.md'), { kind: 'skill', folder: e, scope: 'synced', plugin: 'anthropic-skills' });
      if (f) out.push(f);
    }
  }
  return out;
}

function fingerprint(files: SkillFile[]): string {
  return sha1(
    JSON.stringify([CACHE_VERSION, files.map((f) => [f.file, f.kind, f.scope, f.plugin ?? '', f.folder, f.mtimeMs, f.size])]),
  );
}

function parseSkillFile(f: SkillFile): RawSkill | null {
  let text: string;
  try {
    text = readHead(f.file);
  } catch {
    return null; // unreadable: skipped
  }
  const { data, body } = parseFrontMatter(text);
  if (data['disable-model-invocation'] === true || data['disable-model-invocation'] === 'true') return null; // only the owner can run it
  const fmName = str(data.name).trim();
  const goodName = fmName && ID_RE.test(fmName) && !fmName.includes(':') ? fmName : '';
  let description = typeof data.description === 'string' ? data.description : '';
  const when = str(data.when_to_use) || str(data['when-to-use']);
  if (when) description = `${description} ${when}`;
  description = oneLine(description || firstParagraph(body), DESCRIPTION_MAX);

  let id: string;
  const aliases: string[] = [];
  let source: string;
  if (f.scope === 'user') {
    source = 'user';
    if (f.kind === 'skill') {
      id = goodName || f.folder;
      if (goodName && goodName !== f.folder) aliases.push(f.folder);
    } else {
      id = f.folder;
      if (goodName && goodName !== f.folder) aliases.push(goodName);
    }
  } else if (f.scope === 'synced') {
    source = 'anthropic-skills';
    id = `anthropic-skills:${f.folder}`;
    aliases.push(f.folder);
    if (goodName && goodName !== f.folder) aliases.push(`anthropic-skills:${goodName}`, goodName);
  } else {
    source = f.plugin ?? 'plugin';
    id = `${source}:${f.folder}`;
    if (goodName && goodName !== f.folder) aliases.push(`${source}:${goodName}`);
  }
  if (!ID_RE.test(id)) return null;
  return {
    id,
    aliases,
    name: fmName || f.folder,
    description,
    source,
    ...(f.plugin ? { plugin: f.plugin } : {}),
    path: f.file,
  };
}

// ---------------------------------------------------------------- probe reconciliation

/**
 * Lines the disk scan up with what Claude Code itself reported (system/init skills).
 * - full: skills on disk that Claude Code does not load get autoPick false with NOT_LOADED.
 * - additive: only renames to the reported spelling and adds bundled skills (stale probe data).
 * Skills Claude Code reports that are not on disk are added as source 'bundled'.
 */
export function reconcileWithProbe(
  raw: RawSkill[],
  probe: ProbeResult | null,
  mode: 'full' | 'additive',
): { skills: RawSkill[]; notLoaded: Set<string>; applied: boolean } {
  const none = { skills: raw, notLoaded: new Set<string>(), applied: false };
  if (!probe || !Array.isArray(probe.skills) || probe.skills.length < 10) return none;
  const loadable = new Set(probe.skills);
  const primaries = new Set(raw.map((r) => r.id));
  const claimed = new Set<string>();
  const out: RawSkill[] = [];
  const unmatched: RawSkill[] = [];
  for (const r of raw) {
    if (loadable.has(r.id)) {
      claimed.add(r.id);
      out.push(r);
    } else unmatched.push(r);
  }
  const notLoaded = new Set<string>();
  const typed = new Set(probe.slashCommands ?? []);
  for (const r of unmatched) {
    const alias = r.aliases.find((a) => loadable.has(a) && !primaries.has(a) && !claimed.has(a));
    if (alias) {
      claimed.add(alias);
      out.push({ ...r, id: alias, aliases: [r.id, ...r.aliases.filter((a) => a !== alias)] });
    } else {
      out.push(r);
      // A command Claude Code lists as a slash command is loaded, even when init.skills leaves it out.
      if (!typed.has(r.id) && !r.aliases.some((a) => typed.has(a))) notLoaded.add(r.id);
    }
  }
  const matched = raw.length - notLoaded.size;
  const reliable = raw.length === 0 || matched / raw.length >= 0.3;
  const descriptions = new Map(probe.commands.map((c) => [c.name, c.description]));
  for (const id of probe.skills) {
    if (claimed.has(id) || primaries.has(id) || !ID_RE.test(id)) continue;
    claimed.add(id);
    out.push({ id, aliases: [], name: id, description: oneLine(descriptions.get(id) ?? '', DESCRIPTION_MAX), source: 'bundled' });
  }
  return { skills: out, notLoaded: mode === 'full' && reliable ? notLoaded : new Set<string>(), applied: true };
}

// ---------------------------------------------------------------- MCP servers

const VAR_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-([^}]*))?\}/g;

/** Expands ${VAR} and ${VAR:-default} from `env`. Unknown variables become empty strings. */
export function expandVars(s: string, env: NodeJS.ProcessEnv): string {
  return s.replace(VAR_RE, (_m, name: string, hasDefault: string | undefined, def: string | undefined) => {
    const v = envGet(env, name);
    if (v !== undefined && v !== '') return v;
    return hasDefault ? (def ?? '') : '';
  });
}

function requiredVars(raw: RawServer): string[] {
  const out = new Set<string>();
  const texts = [raw.command, raw.url, ...raw.args, ...Object.values(raw.env), ...Object.values(raw.headers)];
  for (const t of texts) {
    VAR_RE.lastIndex = 0;
    for (const m of t.matchAll(VAR_RE)) if (!m[2]) out.add(m[1]);
  }
  return [...out];
}

function hasVarRefs(raw: RawServer): boolean {
  const texts = [raw.command, raw.url, ...raw.args, ...Object.values(raw.env), ...Object.values(raw.headers)];
  return texts.some((t) => /\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}/.test(t));
}

function stringRecord(v: unknown, sub: (s: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(v)) return out;
  for (const [k, val] of Object.entries(v)) {
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') out[k] = sub(String(val));
  }
  return out;
}

function normaliseServer(v: unknown, pluginRoot?: string): RawServer | null {
  if (!isObj(v)) return null;
  const sub = (s: string) => (pluginRoot ? s.split('${CLAUDE_PLUGIN_ROOT}').join(pluginRoot) : s);
  const t = str(v.type).toLowerCase();
  const url = str(v.url);
  const command = str(v.command);
  let type: RawServer['type'] | null;
  if (t === 'sse') type = 'sse';
  else if (t === 'http' || t === 'streamable-http' || t === 'streamablehttp') type = 'http';
  else if (t === 'stdio') type = 'stdio';
  else if (t === '') type = command ? 'stdio' : url ? 'http' : null;
  else type = null;
  if (!type) return null;
  const args = Array.isArray(v.args) ? v.args.filter((a) => typeof a === 'string' || typeof a === 'number').map((a) => sub(String(a))) : [];
  return { type, command: sub(command), args, env: stringRecord(v.env, sub), url: sub(url), headers: stringRecord(v.headers, sub) };
}

const AUTH_HEADER_RE = /^(authorization|x-api-key|api-key|apikey|x-auth-token|x-access-token|token)$/i;

interface ServerFacts {
  risk: McpRisk;
  purpose: string;
}

const SERVER_FACTS: { re: RegExp; facts: ServerFacts }[] = [
  { re: /^playwright$/i, facts: { risk: 'external', purpose: 'Drives a private, isolated browser for website checks, UI tests and screenshots, without your logins.' } },
  { re: /^markitdown$/i, facts: { risk: 'read', purpose: 'Turns PDF, Word, Excel and PowerPoint files into Markdown so agents can read them.' } },
  { re: /zapier/i, facts: { risk: 'external', purpose: 'Runs actions in thousands of other apps through Zapier.' } },
  { re: /browser-use/i, facts: { risk: 'external', purpose: 'Drives a browser that can use your signed-in Chrome.' } },
  { re: /desktop-commander/i, facts: { risk: 'write', purpose: 'Runs terminal commands and edits files anywhere on this computer, outside the Dashed checks.' } },
  { re: /^github$/i, facts: { risk: 'write', purpose: 'Reads and changes GitHub repositories, issues and pull requests.' } },
  { re: /^notion$/i, facts: { risk: 'write', purpose: 'Reads and changes Notion pages. Agents use the Dashed Notion tools for the tracker instead.' } },
  { re: /gitkraken/i, facts: { risk: 'write', purpose: 'GitKraken git tools, which can commit and push.' } },
  { re: /docs$/i, facts: { risk: 'read', purpose: 'Searches product documentation.' } },
  { re: /(^|_)pdf$/i, facts: { risk: 'read', purpose: 'Opens and reads PDF files.' } },
  { re: /(exa|tavily)/i, facts: { risk: 'spend', purpose: 'Paid web search.' } },
  {
    re: /(stripe|paypal|square|xero|quickbooks|myob|ramp|expensify|gusto|airwallex|spglobal|daloopa|bigdata)/i,
    facts: { risk: 'spend', purpose: 'Live payments, accounting or paid financial data.' },
  },
  {
    re: /(gmail|outlook|slack|calendar|hubspot|salesforce|intercom|zoom|calendly|outreach|mailchimp|klaviyo|tiktok|docusign|ringex|close|apollo|lusha|clay|zoominfo|gong|otter|fireflies|microsoft|monday|asana|linear|clickup|trello|atlassian|box|egnyte|guru|pendo|amplitude|similarweb|ahrefs|supermetrics|crunchbase|shopify|wix|canva|figma|adobe|postiz|activecampaign|synthflow|runway|buildkite|grafana|datadog|pagerduty|snowflake|databricks|bigquery|hex|definite|granola|emergent|google|drive)/i,
    facts: { risk: 'external', purpose: 'A connector to an outside service.' },
  },
];

function serverFacts(serverName: string): ServerFacts {
  for (const { re, facts } of SERVER_FACTS) if (re.test(serverName)) return facts;
  return { risk: 'write', purpose: 'An MCP server from your Claude Code setup.' };
}

/** Resolves a command the way Windows would: an existing path, or a PATH lookup with PATHEXT. */
function makeCommandResolver(env: NodeJS.ProcessEnv): (cmd: string) => string | null {
  const cache = new Map<string, string | null>();
  const dirs = (envGet(env, 'PATH') ?? '').split(path.delimiter).map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const exts = process.platform === 'win32' ? (envGet(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  return (cmd: string) => {
    if (!cmd) return null;
    const hit = cache.get(cmd);
    if (hit !== undefined) return hit;
    let found: string | null = null;
    const hasExt = path.extname(cmd) !== '';
    const variants = (base: string) => (hasExt ? [base] : [base, ...exts.map((e) => base + e.toLowerCase()), ...exts.map((e) => base + e)]);
    if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) {
      found = variants(cmd).find(isFile) ?? null;
    } else {
      outer: for (const d of dirs) {
        for (const v of variants(path.join(d, cmd))) {
          if (isFile(v)) {
            found = v;
            break outer;
          }
        }
      }
    }
    cache.set(cmd, found);
    return found;
  };
}

function evaluateServer(
  name: string,
  scope: McpServerInfo['scope'],
  raw: RawServer | null,
  ctx: { env: NodeJS.ProcessEnv; definedIn: string; resolve: (cmd: string) => string | null; plugin?: string },
): McpServerInfo {
  const factsName = ctx.plugin ? name.slice(`plugin_${ctx.plugin}_`.length) || name : name;
  const facts = serverFacts(factsName);
  const pluginNote = ctx.plugin ? ` From the ${ctx.plugin} plugin.` : '';
  if (!raw) {
    return {
      name,
      scope,
      transport: 'stdio',
      auth: 'none',
      risk: facts.risk,
      usable: false,
      autoPick: false,
      note: `${facts.purpose}${pluginNote} Its configuration is incomplete or uses a connection type Dashed cannot hand to agents.`,
      definedIn: ctx.definedIn,
    };
  }
  const missing = requiredVars(raw).filter((v) => !envGet(ctx.env, v));
  let auth: McpServerInfo['auth'] = 'none';
  if (hasVarRefs(raw)) auth = 'env';
  else if (raw.type !== 'stdio') {
    const literalAuth = Object.entries(raw.headers).some(([k, v]) => AUTH_HEADER_RE.test(k) && v.trim() !== '');
    auth = literalAuth ? 'none' : 'oauth';
  }
  let status = '';
  let usable = true;
  if (raw.type === 'stdio' && !raw.command) {
    usable = false;
    status = 'Its configuration has no command.';
  } else if (raw.type !== 'stdio' && !/^https?:\/\//i.test(raw.url)) {
    usable = false;
    status = 'Its configuration has no valid address.';
  } else if (auth === 'oauth') {
    usable = false;
    status = 'It needs a sign-in, so agents cannot use it.';
  } else if (missing.length) {
    usable = false;
    status = `It needs the ${missing.join(' and ')} environment variable${missing.length > 1 ? 's' : ''}, which ${missing.length > 1 ? 'are' : 'is'} not set.`;
  } else if (raw.type === 'stdio' && !ctx.resolve(expandVars(raw.command, ctx.env))) {
    usable = false;
    status = `Its program (${path.basename(expandVars(raw.command, ctx.env))}) was not found on this computer.`;
  }
  const autoPick = usable && scope !== 'plugin' && AUTO_SERVERS.has(name.toLowerCase());
  return {
    name,
    scope,
    transport: raw.type,
    auth,
    risk: facts.risk,
    usable,
    autoPick,
    note: [facts.purpose + pluginNote, status].filter(Boolean).join(' ').trim(),
    definedIn: ctx.definedIn,
  };
}

function serversIn(file: string): Json {
  const j = readJson(file);
  if (!isObj(j)) return {};
  return isObj(j.mcpServers) ? j.mcpServers : j;
}

function endpointKey(raw: RawServer): string {
  return raw.type === 'stdio' ? `stdio|${raw.command}|${raw.args.join(' ')}`.toLowerCase() : `${raw.type}|${raw.url}`.toLowerCase();
}

function scanServers(p: Paths, plugins: PluginRoot[], env: NodeJS.ProcessEnv): Map<string, ServerEntry> {
  const out = new Map<string, ServerEntry>();
  const endpoints = new Set<string>();
  const resolve = makeCommandResolver(env);
  out.set(DASHED_SERVER, {
    raw: null,
    info: {
      name: DASHED_SERVER,
      scope: 'dashed',
      transport: 'sdk',
      auth: 'none',
      risk: 'write',
      usable: true,
      autoPick: false,
      note: "Dashed's own tools for git, tests, Notion and sessions. Each agent gets the tool groups set on it, and every call passes the Dashed policy.",
      definedIn: 'Dashed',
    },
  });
  const addServer = (name: string, scope: McpServerInfo['scope'], value: unknown, definedIn: string, plugin?: PluginRoot) => {
    if (!name || out.has(name)) return;
    const raw = normaliseServer(value, plugin?.root);
    if (raw) {
      const key = endpointKey(raw);
      if (scope === 'plugin' && endpoints.has(key)) return; // the same connector shipped by several plugins
      endpoints.add(key);
    }
    out.set(name, { raw, info: evaluateServer(name, scope, raw, { env, definedIn, resolve, plugin: plugin?.name }) });
  };

  // User scope: ~/.claude.json top-level mcpServers.
  for (const [name, v] of Object.entries(serversIn(p.claudeJson))) addServer(name, 'user', v, p.claudeJson);

  // Project scope: .mcp.json in each work folder (Settings) and one and two levels below it.
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__', '.next', 'out']);
  const files: string[] = [];
  for (const top of new Set(p.workFolders())) {
    files.push(path.join(top, '.mcp.json'));
    for (const a of listDir(top)) {
      if (skip.has(a) || a.startsWith('.')) continue;
      const d1 = path.join(top, a);
      if (!isDir(d1)) continue;
      files.push(path.join(d1, '.mcp.json'));
      for (const b of listDir(d1)) {
        if (skip.has(b) || b.startsWith('.')) continue;
        const d2 = path.join(d1, b);
        if (isDir(d2)) files.push(path.join(d2, '.mcp.json'));
      }
    }
  }
  for (const f of files) {
    if (!isFile(f)) continue;
    for (const [name, v] of Object.entries(serversIn(f))) addServer(name, 'project', v, f);
  }

  // Plugin scope: .mcp.json, mcp.json and plugin.json mcpServers, named the way Claude Code names their tools.
  for (const pr of plugins) {
    const defs: [string, unknown][] = [];
    for (const f of ['.mcp.json', 'mcp.json']) {
      const file = path.join(pr.root, f);
      if (isFile(file)) defs.push(...Object.entries(serversIn(file)));
    }
    const pjServers = pluginJson(pr.root).mcpServers;
    if (isObj(pjServers)) defs.push(...Object.entries(pjServers));
    else for (const ref of asList(pjServers)) {
      const file = path.resolve(pr.root, ref);
      if (within(pr.root, file) && isFile(file)) defs.push(...Object.entries(serversIn(file)));
    }
    for (const [server, v] of defs) {
      const name = `plugin_${pr.name}_${server}`.replace(/[^A-Za-z0-9_-]/g, '_');
      addServer(name, 'plugin', v, pr.root, pr);
    }
  }
  return out;
}

function toSdkConfig(name: string, raw: RawServer, env: NodeJS.ProcessEnv): McpServerConfig {
  if (raw.type === 'stdio') {
    const serverEnv = Object.fromEntries(Object.entries(raw.env).map(([k, v]) => [k, expandVars(v, env)]));
    const args = raw.args.map((a) => expandVars(a, env));
    if (/^playwright$/i.test(name) && !args.includes('--isolated')) args.push('--isolated');
    return {
      type: 'stdio',
      command: expandVars(raw.command, env),
      args,
      ...(Object.keys(serverEnv).length ? { env: serverEnv } : {}),
    };
  }
  const headers = Object.fromEntries(Object.entries(raw.headers).map(([k, v]) => [k, expandVars(v, env)]));
  const url = expandVars(raw.url, env);
  const withHeaders = Object.keys(headers).length ? { headers } : {};
  return raw.type === 'sse' ? { type: 'sse', url, ...withHeaders } : { type: 'http', url, ...withHeaders };
}

// ---------------------------------------------------------------- the real probe (one SDK query, no tools)

/**
 * Starts Claude Code once with the owner's user settings (hooks off, no MCP servers, no tools) and stops it
 * right after the system init message, which lists every skill the model can call and every plugin
 * that loaded. The model never answers: the run is aborted before its reply.
 */
async function sdkProbe(log: Logger, cwd: string): Promise<ProbeResult | null> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  const ac = new AbortController();
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* input(): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content: 'Reply with OK.' }, parent_tool_use_id: null };
    await hold;
  }
  const options: Options = {
    model: 'claude-haiku-5-5',
    settingSources: ['user'],
    settings: { disableAllHooks: true },
    tools: [],
    strictMcpConfig: true,
    mcpServers: {},
    permissionMode: 'default',
    env: claudeEnv(),
    persistSession: false,
    maxTurns: 1,
    cwd,
    abortController: ac,
    stderr: () => undefined,
  };
  const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
  let q: ReturnType<typeof sdk.query> | undefined;
  try {
    q = sdk.query({ prompt: input(), options });
    const initResult = q.initializationResult().catch(() => null);
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') {
        ac.abort(); // stop before the model answers
        const res = await Promise.race([initResult, new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
        return {
          at: new Date().toISOString(),
          cliVersion: m.claude_code_version,
          skills: Array.isArray(m.skills) ? m.skills.filter((s): s is string => typeof s === 'string') : [],
          slashCommands: Array.isArray(m.slash_commands) ? m.slash_commands.filter((s): s is string => typeof s === 'string') : [],
          plugins: Array.isArray(m.plugins) ? m.plugins.map((pl) => ({ name: String(pl.name), path: String(pl.path) })) : [],
          commands: (res?.commands ?? []).map((c) => ({ name: String(c.name), description: String(c.description ?? '') })),
        };
      }
      if (m.type === 'result') break;
    }
    return null;
  } catch (err) {
    log.warn('Could not ask Claude Code which skills it loads', err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    clearTimeout(timer);
    release();
    try {
      q?.close();
    } catch {
      /* already closed */
    }
  }
}

// ---------------------------------------------------------------- the catalogue

class Catalogue implements SkillCatalogue {
  private list: SkillInfo[] = [];
  private byId = new Map<string, SkillInfo>();
  private aliasIndex = new Map<string, string>();
  private servers = new Map<string, ServerEntry>();
  private serverList: McpServerInfo[] = [];
  private roots: string[] = [];
  private probe: ProbeCache | null = null;
  private probeLoaded = false;
  private baseKey = '';
  private refreshing: Promise<void> | null = null;
  private probing: Promise<boolean> | null = null;
  private lastProbeFailure = 0;
  private lastSummary = '';
  private readonly paths: Paths;
  private readonly env: NodeJS.ProcessEnv;
  private readonly log: Logger;

  constructor(private readonly opts: CatalogueOptions) {
    this.log = opts.log;
    this.env = opts.env ?? process.env;
    this.paths = {
      claudeDir: opts.claudeDir ?? CLAUDE_DIR,
      claudeJson: opts.claudeJson ?? CLAUDE_JSON,
      workFolders: opts.workFolders ?? (() => []),
      localAppData: opts.localAppData ?? APP_DATA_BASE,
      dataDir: opts.dataDir ?? DATA_DIR,
      desktopFallback: !this.env.CLAUDE_CONFIG_DIR?.trim(),
    };
  }

  skills(): SkillInfo[] {
    return this.list;
  }

  skill(id: string): SkillInfo | undefined {
    return this.byId.get(id) ?? this.byId.get(this.aliasIndex.get(id) ?? '');
  }

  mcpServers(): McpServerInfo[] {
    return this.serverList;
  }

  mcpConfigs(names: string[]): { configs: Record<string, McpServerConfig>; skipped: string[] } {
    const configs: Record<string, McpServerConfig> = {};
    const skipped: string[] = [];
    for (const name of [...new Set(names)]) {
      if (name === DASHED_SERVER) continue; // the runner adds it from dashed-tools
      const entry = this.servers.get(name);
      if (!entry?.raw || !entry.info.usable) {
        skipped.push(name);
        continue;
      }
      try {
        configs[name] = toSdkConfig(name, entry.raw, this.env);
      } catch {
        skipped.push(name);
      }
    }
    return { configs, skipped };
  }

  skillRoots(): string[] {
    return this.roots;
  }

  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        this.rebuild();
      } catch (err) {
        this.log.error('The skill catalogue could not be rebuilt', err);
      }
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing.then(() => this.scheduleProbe());
  }

  /** Runs the loadable-skills probe now (tests and the first boot). Resolves true when it succeeded. */
  probeLoadable(): Promise<boolean> {
    if (this.probing) return this.probing;
    const fn = this.probeFn();
    if (!fn) return Promise.resolve(false);
    this.probing = (async () => {
      try {
        const result = await fn();
        if (!result || !Array.isArray(result.skills) || result.skills.length < 10) {
          this.lastProbeFailure = Date.now();
          return false;
        }
        this.probe = { ...result, version: PROBE_VERSION, diskKey: this.baseKey };
        this.probeLoaded = true;
        try {
          await atomicWrite(path.join(this.paths.dataDir, PROBE_FILE), JSON.stringify(this.probe, null, 1));
        } catch (err) {
          this.log.warn('Could not save the skill probe result', err instanceof Error ? err.message : String(err));
        }
        this.rebuild();
        return true;
      } catch (err) {
        this.lastProbeFailure = Date.now();
        this.log.warn('Could not check which skills Claude Code loads, so every skill found on disk is offered', err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        this.probing = null;
      }
    })();
    return this.probing;
  }

  scheduleProbe(): void {
    if (!this.probeFn() || this.probing) return;
    if (this.probeIsFresh()) return;
    if (Date.now() - this.lastProbeFailure < PROBE_RETRY_MS) return;
    const delay = this.opts.probeDelayMs ?? DEFAULT_PROBE_DELAY_MS;
    const t = setTimeout(() => void this.probeLoadable(), delay);
    t.unref?.();
  }

  private probeFn(): ProbeFn | null {
    const p = this.opts.probe;
    if (p === false) return null;
    if (typeof p === 'function') return p;
    if (scriptedRunner() || envGet(this.env, 'DASHED_FAKE_RUNNER') === '1' || envGet(this.env, 'DASHED_NO_SKILL_PROBE') === '1') return null;
    return () => sdkProbe(this.log, this.paths.dataDir);
  }

  private probeIsFresh(): boolean {
    const p = this.probe;
    return !!p && p.diskKey === this.baseKey && Date.now() - Date.parse(p.at) < PROBE_TTL_MS;
  }

  private loadProbeCache(): void {
    if (this.probeLoaded) return;
    this.probeLoaded = true;
    const j = readJson(path.join(this.paths.dataDir, PROBE_FILE));
    if (isObj(j) && j.version === PROBE_VERSION && Array.isArray(j.skills) && typeof j.at === 'string') {
      this.probe = {
        version: PROBE_VERSION,
        at: j.at,
        diskKey: str(j.diskKey),
        cliVersion: str(j.cliVersion) || undefined,
        skills: j.skills.filter((s): s is string => typeof s === 'string'),
        slashCommands: Array.isArray(j.slashCommands) ? j.slashCommands.filter((s): s is string => typeof s === 'string') : [],
        commands: Array.isArray(j.commands)
          ? j.commands.filter(isObj).map((c) => ({ name: str(c.name), description: str(c.description) }))
          : [],
        plugins: Array.isArray(j.plugins) ? j.plugins.filter(isObj).map((x) => ({ name: str(x.name), path: str(x.path) })) : [],
      };
    }
  }

  private rebuild(): void {
    if (this.probeFn() || typeof this.opts.probe === 'function') this.loadProbeCache();
    const { base, extra } = discoverPluginRoots(this.paths, this.probe);
    const userFiles = userSkillFiles(this.paths);
    const baseFiles = [...userFiles, ...base.flatMap(pluginSkillFiles)];
    this.baseKey = fingerprint(baseFiles);
    const files = [...baseFiles, ...extra.flatMap(pluginSkillFiles)];
    const raw = this.loadSkills(files);

    let mode: 'full' | 'additive' = 'additive';
    if (this.probe && this.probe.diskKey === this.baseKey && Date.now() - Date.parse(this.probe.at) < PROBE_TTL_MS) mode = 'full';
    const { skills, notLoaded } = reconcileWithProbe(raw, this.probe, mode);
    if (!this.probe) {
      // Until Claude Code has been asked, offer the bundled skills that core skill lists rely on.
      for (const [id, description] of Object.entries(FALLBACK_BUNDLED)) {
        if (!skills.some((s) => s.id === id || s.aliases.includes(id))) skills.push({ id, aliases: [], name: id, description, source: 'bundled' });
      }
    }

    const infos: SkillInfo[] = skills.map((r) => {
      const rule = notLoaded.has(r.id) ? { autoPick: false, blockReason: NOT_LOADED } : autoPickRule(r);
      const info: SkillInfo = {
        id: r.id,
        name: r.name,
        description: redact(r.description), // a SKILL.md can quote a key or an email address
        source: r.source,
        category: categorize(r),
        autoPick: rule.autoPick,
      };
      if (rule.blockReason) info.blockReason = rule.blockReason;
      if (r.path) info.path = r.path;
      return info;
    });
    infos.sort((a, b) => a.id.localeCompare(b.id));
    const byId = new Map(infos.map((s) => [s.id, s]));
    const aliasIndex = new Map<string, string>();
    for (const r of skills) for (const a of r.aliases) if (!byId.has(a) && !aliasIndex.has(a)) aliasIndex.set(a, r.id);

    const plugins = [...base, ...extra];
    const servers = scanServers(this.paths, plugins, this.env);
    const order: Record<McpServerInfo['scope'], number> = { dashed: 0, user: 1, project: 2, plugin: 3 };
    const serverList = [...servers.values()]
      .map((e) => e.info)
      .sort((a, b) => order[a.scope] - order[b.scope] || a.name.localeCompare(b.name));

    this.list = infos;
    this.byId = byId;
    this.aliasIndex = aliasIndex;
    this.servers = servers;
    this.serverList = serverList;
    this.roots = this.computeRoots(plugins, userFiles);

    const summary = `Skill catalogue: ${infos.length} skills (${infos.filter((s) => !s.autoPick).length} never picked automatically) and ${serverList.length} MCP servers (${serverList.filter((s) => s.usable).length} usable by agents).`;
    if (summary !== this.lastSummary) {
      this.lastSummary = summary;
      this.log.info(summary);
    }
  }

  private loadSkills(files: SkillFile[]): RawSkill[] {
    const key = fingerprint(files);
    const cacheFile = path.join(this.paths.dataDir, CACHE_FILE);
    const cached = readJson(cacheFile);
    if (isObj(cached) && cached.version === CACHE_VERSION && cached.key === key && Array.isArray(cached.skills)) {
      return cached.skills.filter(isObj).map((s) => ({
        id: str(s.id),
        aliases: Array.isArray(s.aliases) ? s.aliases.filter((a): a is string => typeof a === 'string') : [],
        name: str(s.name),
        description: str(s.description),
        source: str(s.source),
        ...(str(s.plugin) ? { plugin: str(s.plugin) } : {}),
        ...(str(s.path) ? { path: str(s.path) } : {}),
      })).filter((s) => s.id);
    }
    const out: RawSkill[] = [];
    const seen = new Set<string>();
    for (const f of files) {
      const r = parseSkillFile(f);
      if (!r || seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
    const body = JSON.stringify({ version: CACHE_VERSION, key, at: new Date().toISOString(), skills: out });
    atomicWrite(cacheFile, body).catch((err: unknown) =>
      this.log.warn('Could not save the skill catalogue cache', err instanceof Error ? err.message : String(err)),
    );
    return out;
  }

  private computeRoots(plugins: PluginRoot[], userFiles: SkillFile[]): string[] {
    const candidates = [
      path.join(this.paths.claudeDir, 'skills'),
      path.join(this.paths.claudeDir, 'commands'),
      ...plugins.map((pr) => pr.root),
    ];
    // Skill folders that are links to elsewhere (for example ~/.agents/skills/...) resolve outside the skills folder.
    const skillsReal = canonical(path.join(this.paths.claudeDir, 'skills')).toLowerCase();
    for (const f of userFiles) {
      if (f.scope !== 'user' || f.kind !== 'skill') continue;
      const dir = path.dirname(f.file);
      const real = canonical(dir);
      if (!real.toLowerCase().startsWith(skillsReal)) candidates.push(real);
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const c of candidates) {
      if (!isDir(c)) continue;
      const real = canonical(c);
      if (seen.has(real.toLowerCase())) continue;
      seen.add(real.toLowerCase());
      out.push(real);
    }
    return out;
  }
}

/** Test seam: the catalogue with explicit folders, environment and probe. */
export async function createCatalogueWith(opts: CatalogueOptions): Promise<SkillCatalogue & { probeLoadable(): Promise<boolean> }> {
  const cat = new Catalogue(opts);
  await cat.refresh();
  return cat;
}

export const createCatalogue: CreateCatalogue = (deps) => createCatalogueWith({ log: deps.log, workFolders: deps.workFolders });
