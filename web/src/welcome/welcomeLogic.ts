// The first-run welcome, as pure logic: which step you are on, which way you travelled, what Continue, Back, Enter and
// Esc do, what the Claude Code connection says in plain words, and the numbers and names the "found" step shows.
// Nothing here touches the page, so every rule can be tested without a browser.
import type { ConnectionInfo, McpServerInfo, SkillInfo } from '../../../shared/types.ts';

// ---------------------------------------------------------------- the steps

export const STEP_COUNT = 5;
export const STEP_NAMES = ['connect', 'found', 'folders', 'optional', 'done'] as const;
export type StepName = (typeof STEP_NAMES)[number];

/** Which way the last move went: 1 forward (next enters from the right), -1 back. Drives the slide direction. */
export type Direction = 1 | -1;

export interface WelcomeState {
  /** 0 to STEP_COUNT - 1. */
  step: number;
  direction: Direction;
}

export type WelcomeAction = { type: 'next' } | { type: 'back' } | { type: 'reset' };

export const INITIAL_WELCOME: WelcomeState = { step: 0, direction: 1 };

export function welcomeReducer(state: WelcomeState, action: WelcomeAction): WelcomeState {
  switch (action.type) {
    case 'next':
      return state.step >= STEP_COUNT - 1 ? state : { step: state.step + 1, direction: 1 };
    case 'back':
      return state.step <= 0 ? state : { step: state.step - 1, direction: -1 };
    case 'reset':
      return INITIAL_WELCOME;
    default:
      return state;
  }
}

export const isLastStep = (step: number): boolean => step >= STEP_COUNT - 1;
export const isFirstStep = (step: number): boolean => step <= 0;

/** "1 of 5". */
export function stepCounter(step: number): string {
  return `${Math.min(STEP_COUNT, Math.max(0, step) + 1)} of ${STEP_COUNT}`;
}

/** How full each of the five rail segments is: done steps and the current one are full. */
export function railFill(step: number): boolean[] {
  return Array.from({ length: STEP_COUNT }, (_, i) => i <= step);
}

/** What the page is busy with. A save that is still running holds Continue, so a step never moves on a half-saved answer. */
export interface WelcomeBusy {
  /** A work folder is being saved or removed. */
  folders?: boolean;
  /** The finish is being saved. */
  finishing?: boolean;
}

export function canContinue(step: number, busy: WelcomeBusy = {}): boolean {
  if (busy.finishing) return false;
  if (STEP_NAMES[step] === 'folders' && busy.folders) return false;
  return true;
}

export function canGoBack(step: number, busy: WelcomeBusy = {}): boolean {
  return !isFirstStep(step) && !busy.finishing;
}

/** What Esc does: back one step, and nothing at all on step 1 (the welcome is never dismissed by accident). */
export function escapeAction(step: number): 'back' | 'none' {
  return isFirstStep(step) ? 'none' : 'back';
}

/**
 * What Enter does. It continues, except where Enter already means something: inside a text field (the folder field adds
 * its folder) and on a button or link (the browser clicks it). Holding a modifier never continues.
 */
export function enterAction(target: { tag?: string; role?: string; editable?: boolean } | null | undefined, mods: { ctrl?: boolean; alt?: boolean; meta?: boolean; shift?: boolean } = {}): 'continue' | 'none' {
  if (mods.ctrl || mods.alt || mods.meta || mods.shift) return 'none';
  const tag = (target?.tag ?? '').toLowerCase();
  if (target?.editable) return 'none';
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || tag === 'a' || tag === 'summary') return 'none';
  if (target?.role === 'button' || target?.role === 'link' || target?.role === 'combobox' || target?.role === 'option') return 'none';
  return 'continue';
}

// ---------------------------------------------------------------- the connection, in plain words

/** The Check again button waits this long after an answer. It is the server's own gate (MIN_REFRESH_MS in server/connection.ts). */
export const CHECK_GATE_MS = 30_000;

export type ConnectKind =
  /** Asking Claude Code. */
  | 'checking'
  /** Found and signed in. The only state that shows a version and a check mark. */
  | 'connected'
  /** Found, but not signed in. */
  | 'signedOut'
  /** Found and signed in, but the sign-in is not the one chosen in Settings. */
  | 'refused'
  /** Dashed could not start or reach Claude Code at all. */
  | 'failed';

export interface ConnectView {
  kind: ConnectKind;
  /** Shown beside the Claude Code node. */
  nodeWord: string;
  /** The one big line of the step. */
  heading: string;
  /** The one plain sentence under it. */
  sentence: string;
  /** What to do next, when something needs fixing. */
  fix?: string;
  /** The version, only when connected. */
  version?: string;
  /** True only on a real success: this is the one thing that may show a check mark. */
  showTick: boolean;
  /** How far the line gets: 1 when connected, half way when it stops, 0 while the first check has not started. */
  reach: number;
}

export const SIGN_IN_FIX = 'Open a terminal and run claude once to sign in.';

/** The connection card's answer (or its failure) as the welcome shows it. Pure. */
export function connectView(info: ConnectionInfo | undefined, failed: string | undefined, loading: boolean): ConnectView {
  if (loading && !failed) {
    return {
      kind: 'checking',
      nodeWord: 'Looking',
      heading: 'Dashed is meeting your Claude Code.',
      sentence: 'This takes a few seconds, and it does not use any of your plan.',
      showTick: false,
      reach: 1,
    };
  }
  if (failed || !info) {
    return {
      kind: 'failed',
      nodeWord: 'Not reached',
      heading: 'Dashed could not reach your Claude Code.',
      sentence: 'Dashed could not start Claude Code, or it took too long to answer. Dashed needs it to run your agents.',
      fix: SIGN_IN_FIX,
      showTick: false,
      reach: 0.5,
    };
  }
  if (info.signedIn && info.state === 'ok') {
    return {
      kind: 'connected',
      nodeWord: 'Connected',
      heading: 'Dashed is connected to your Claude Code.',
      sentence: 'Your agents run on your own setup, so your skills, plugins and settings come with them.',
      ...(info.cliVersion ? { version: info.cliVersion } : {}),
      showTick: true,
      reach: 1,
    };
  }
  if (info.signedIn) {
    return {
      kind: 'refused',
      nodeWord: 'Needs a change',
      heading: 'Your Claude Code answered, but not the way you chose.',
      sentence: info.detail?.trim() || 'The sign-in Dashed found is not the one chosen in Settings.',
      showTick: false,
      reach: 0.5,
    };
  }
  if (info.state === 'ok') {
    return {
      kind: 'signedOut',
      nodeWord: 'Not signed in',
      heading: 'Your Claude Code needs one sign-in.',
      sentence: 'Dashed found Claude Code on this computer, and it is not signed in yet.',
      fix: SIGN_IN_FIX,
      showTick: false,
      reach: 0.5,
    };
  }
  return {
    kind: 'failed',
    nodeWord: 'Not reached',
    heading: 'Dashed could not reach your Claude Code.',
    sentence: 'Dashed could not start Claude Code, or it took too long to answer. Dashed needs it to run your agents.',
    fix: SIGN_IN_FIX,
    showTick: false,
    reach: 0.5,
  };
}

/** Milliseconds until Check again may be pressed. 0 means now. `checkedAt` is the time of the last answer. */
export function checkAgainIn(now: number, checkedAt: string | number | undefined): number {
  const at = typeof checkedAt === 'number' ? checkedAt : checkedAt ? Date.parse(checkedAt) : NaN;
  if (!Number.isFinite(at)) return 0;
  return Math.min(CHECK_GATE_MS, Math.max(0, at + CHECK_GATE_MS - now));
}

/** "You can check again in 24 seconds." Rounded up, so the word never reads 0 while the button is still held. */
export function checkAgainWords(ms: number): string {
  if (ms <= 0) return 'You can check again now.';
  const s = Math.ceil(ms / 1000);
  return `You can check again in ${s} ${s === 1 ? 'second' : 'seconds'}.`;
}

// ---------------------------------------------------------------- what Dashed found

export const MAX_CHIPS = 6;

export type FoundKind = 'skills' | 'mcp' | 'plugins';

export interface FoundColumn {
  kind: FoundKind;
  label: string;
  count: number;
  /** Up to MAX_CHIPS real names. */
  names: string[];
  /** How many more there are than the names shown. */
  more: number;
  /** When the count is zero: what that means, in plain words. */
  whenNone: string;
  /** What this kind is, in one short phrase. */
  about: string;
}

const ABOUT: Record<FoundKind, { label: string; about: string; whenNone: string }> = {
  skills: {
    label: 'Skills',
    about: 'Saved know-how that teaches Claude how you like things done.',
    whenNone: 'No skills yet. A skill is a saved set of instructions, and you can add one at any time. Agents work well without them.',
  },
  mcp: {
    label: 'MCP servers',
    about: 'Connections that let agents reach other tools and services.',
    whenNone: 'No MCP servers yet. An MCP server lets an agent reach another tool, such as your calendar. Agents still read and write files without one.',
  },
  plugins: {
    label: 'Plugins',
    about: 'Bundles of skills and tools that other people have packaged.',
    whenNone: 'No plugins yet. A plugin bundles skills and tools into one install. You can add some to Claude Code later.',
  },
};

/** Sources that are not plugins. Everything else a skill comes from is a plugin's name. */
const NOT_A_PLUGIN = new Set(['user', 'bundled', 'project', 'dashed']);

/** The distinct plugin names the skill catalogue shows, in the order first met. */
export function pluginNames(skills: readonly SkillInfo[]): string[] {
  const seen = new Set<string>();
  for (const s of skills) {
    const src = (s.source ?? '').trim();
    if (src && !NOT_A_PLUGIN.has(src)) seen.add(src);
  }
  return [...seen];
}

const shortName = (s: SkillInfo): string => (s.id || s.name || '').trim();

/** Your own skills first (they are the ones you know by name), then the rest, each sorted so the chips never reshuffle. */
export function skillNames(skills: readonly SkillInfo[]): string[] {
  const own = skills.filter((s) => s.source === 'user').map(shortName);
  const rest = skills.filter((s) => s.source !== 'user').map(shortName);
  const dedupe = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const first = dedupe(own);
  return [...first, ...dedupe(rest).filter((n) => !first.includes(n))];
}

export interface FoundInput {
  info?: ConnectionInfo;
  skills?: readonly SkillInfo[];
  mcp?: readonly McpServerInfo[];
}

/**
 * The three columns. A number is what your Claude Code reported when it was asked (the Connection card's counts). If it
 * could not be asked, the catalogue's own list stands in, so the step still tells the truth about what Dashed can see.
 */
export function foundColumns({ info, skills = [], mcp = [] }: FoundInput): FoundColumn[] {
  const asked = !!info && info.state === 'ok' && !!info.cliVersion;
  const plugins = pluginNames(skills);
  const built: { kind: FoundKind; count: number; names: string[] }[] = [
    { kind: 'skills', count: asked ? info.skills : skills.length, names: skillNames(skills) },
    { kind: 'mcp', count: asked ? info.mcpServers : mcp.length, names: [...new Set(mcp.map((m) => m.name).filter(Boolean))].sort((a, b) => a.localeCompare(b)) },
    { kind: 'plugins', count: asked ? info.plugins : plugins.length, names: plugins.sort((a, b) => a.localeCompare(b)) },
  ];
  return built.map((b) => {
    // Never more names than the figure above them: when the catalogue lists more than Claude Code loaded, the figure wins.
    const names = b.names.slice(0, Math.min(MAX_CHIPS, b.count));
    return { kind: b.kind, ...ABOUT[b.kind], count: b.count, names, more: Math.max(0, b.count - names.length) };
  });
}

// ---------------------------------------------------------------- the count roll

export const ROLL_MS = 700;

/** Ease-out for the figure roll: fast at first, settling at the end. t is 0 to 1. */
export function easeOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - x, 3);
}

/** The figure to show `elapsed` ms into a roll from 0 to `target`. Reaches `target` exactly at the end. */
export function rollValue(target: number, elapsed: number, duration: number = ROLL_MS): number {
  if (!(target > 0) || elapsed >= duration) return Math.max(0, Math.round(target) || 0);
  return Math.round(target * easeOutCubic(elapsed / duration));
}

// ---------------------------------------------------------------- work folders

export type FolderAdd = { ok: true; roots: string[] } | { ok: false; error: string };

/** Compares two folder paths the way the machine does: case-insensitive on Windows, trailing slashes ignored. */
export function samePath(a: string, b: string, windows: boolean): boolean {
  const n = (p: string) => (windows ? p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() : p.trim().replace(/\/+$/, ''));
  return n(a) === n(b);
}

/**
 * Adds one folder to the list, after the checks that need no server: it is not blank, it is a full path, and it is not
 * already there. The server then checks it exists (a folder it cannot find is left out, which `landed` detects).
 */
export function addFolder(roots: readonly string[], input: string, isAbsolute: (p: string) => boolean, windows: boolean, example: string): FolderAdd {
  const p = input.trim().replace(/^"(.*)"$/, '$1');
  if (!p) return { ok: false, error: 'Type or paste the full path of a folder first.' };
  if (/^[\\/]{2}/.test(p)) return { ok: false, error: `Dashed cannot use a folder on another computer. Choose a folder on this computer, such as ${example}.` };
  if (!isAbsolute(p)) return { ok: false, error: `Use a full folder path, such as ${example}.` };
  if (roots.some((r) => samePath(r, p, windows))) return { ok: false, error: 'That folder is already in the list.' };
  return { ok: true, roots: [...roots, p] };
}

/** True when the server kept the folder that was asked for. It leaves out a folder that does not exist. */
export function landed(saved: readonly string[], asked: string, windows: boolean): boolean {
  return saved.some((r) => samePath(r, asked, windows));
}

export const MISSING_FOLDER = 'That folder does not exist on this computer, so Dashed left it out. Check the path and try again.';

// ---------------------------------------------------------------- the last step

export interface DoneSummary {
  claude: { ok: boolean; text: string };
  folders: { ok: boolean; text: string };
  notion: { ok: boolean; text: string };
}

/** What was set up, in plain words. A mark only stands where the thing is really in place. */
export function summarise(info: ConnectionInfo | undefined, roots: readonly string[], notionTitle?: string): DoneSummary {
  const connected = !!info && info.signedIn && info.state === 'ok';
  return {
    claude: connected ? { ok: true, text: 'Claude Code is connected.' } : { ok: false, text: 'Claude Code still needs a sign-in. Agents cannot start until it has one.' },
    folders: roots.length ? { ok: true, text: roots.length === 1 ? 'One work folder is set.' : `${roots.length} work folders are set.` } : { ok: false, text: 'No work folders yet. You can add them in Settings.' },
    notion: notionTitle ? { ok: true, text: `Notion is connected to ${notionTitle}.` } : { ok: false, text: 'Notion is not connected. That is optional.' },
  };
}


// ---------------------------------------------------------------- step 1, connected: three quiet facts

export interface ConnectFact {
  label: string;
  value: string;
  /** The fact is a way into another step (the numbers on step 2). */
  link?: 'found';
}

const SOURCE_WORDS: Record<string, string> = { user: 'your user settings', project: 'project settings', local: 'local settings' };

/** "your user settings", "your user and project settings" */
export function sourceWords(sources: readonly string[]): string {
  const names = sources.filter((s) => s in SOURCE_WORDS).map((s) => (s === 'user' ? 'user' : s));
  if (!names.length) return '';
  if (names.length === 1) return names[0] === 'user' ? 'Your user settings' : `Your ${names[0]} settings`;
  return `Your ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} settings`;
}

function countWords(info: ConnectionInfo): string {
  const parts: string[] = [];
  const add = (n: number, one: string, many: string) => {
    if (n > 0) parts.push(`${n} ${n === 1 ? one : many}`);
  };
  add(info.skills, 'skill', 'skills');
  add(info.mcpServers, 'MCP server', 'MCP servers');
  add(info.plugins, 'plugin', 'plugins');
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The facts shown under the link once Claude Code is connected. Only what the connection check really reported; an unknown fact is left out. */
export function connectFacts(info: ConnectionInfo | undefined): ConnectFact[] {
  if (!info || !info.signedIn || info.state !== 'ok') return [];
  const out: ConnectFact[] = [];
  if (info.authSource) out.push({ label: 'Signed in with', value: info.authSource });
  const sources = sourceWords(info.settingSources ?? []);
  if (sources) out.push({ label: 'Settings loaded', value: sources });
  const counts = countWords(info);
  if (counts) out.push({ label: 'Agents use', value: counts, link: 'found' });
  return out;
}

// ---------------------------------------------------------------- showing the welcome

/**
 * Whether the welcome is on screen. It shows while Settings says welcomeDone is false, and stays up while it plays its goodbye
 * (`latched`). "Continue without saving" closes it for this browser session only (`dismissed`): the setting is still false,
 * so the next load shows it again.
 */
export function welcomeVisible(welcomeDone: boolean | undefined, latched: boolean, dismissed: boolean): boolean {
  if (dismissed) return false;
  return welcomeDone === false || latched;
}

/** When the setting flips back to false (Run the welcome again) the session dismissal no longer applies. */
export function dismissedAfter(welcomeDone: boolean | undefined, dismissed: boolean): boolean {
  return welcomeDone === true ? false : dismissed;
}

export const SAVE_FAILED = 'Dashed could not save that you finished the welcome. You can try again, or carry on and see the welcome next time.';

// ---------------------------------------------------------------- step 2, when the setup could not be read

export const SETUP_UNREAD = 'Dashed could not read your setup just now. You can carry on; it will show in Agents once it can.';

/** True when there is no usable answer from Claude Code and the catalogue could not be read either: show the sentence, never 0, 0, 0. */
export function setupUnread(info: ConnectionInfo | undefined, catalogueFailed: boolean): boolean {
  const usable = !!info && info.state === 'ok' && !!info.cliVersion;
  return !usable && catalogueFailed;
}
