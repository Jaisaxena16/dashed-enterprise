// The first-run welcome's logic: steps and direction, Continue, Back, Enter and Esc, the connection in plain words,
// the Check again gate, the found step's numbers and names, the count roll, folder checks, and the copy rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConnectionInfo, McpServerInfo, SkillInfo } from '../shared/types.ts';
import { DEFAULT_SETTINGS, isExistingInstall, migrateSettings } from '../shared/types.ts';
import { MIN_REFRESH_MS } from '../server/connection.ts';
import {
  CHECK_GATE_MS,
  INITIAL_WELCOME,
  MAX_CHIPS,
  ROLL_MS,
  SAVE_FAILED,
  SETUP_UNREAD,
  STEP_COUNT,
  addFolder,
  canContinue,
  canGoBack,
  checkAgainIn,
  checkAgainWords,
  connectFacts,
  connectView,
  dismissedAfter,
  easeOutCubic,
  enterAction,
  escapeAction,
  foundColumns,
  landed,
  pluginNames,
  railFill,
  rollValue,
  stepCounter,
  setupUnread,
  summarise,
  welcomeReducer,
  welcomeVisible,
  type WelcomeState,
} from '../web/src/welcome/welcomeLogic.ts';

const info = (o: Partial<ConnectionInfo> = {}): ConnectionInfo => ({ state: 'ok', signedIn: true, skills: 0, mcpServers: 0, plugins: 0, sessionHookInstalled: false, ...o });
const skill = (id: string, source = 'user'): SkillInfo => ({ id, name: id, description: '', source, category: 'general' as SkillInfo['category'], autoPick: true });
const mcp = (name: string): McpServerInfo => ({ name, scope: 'user', transport: 'stdio', auth: 'none', risk: 'read', usable: true, autoPick: false });

// ---------------------------------------------------------------- steps

test('the welcome has five steps and starts on the first, moving forward', () => {
  assert.equal(STEP_COUNT, 5);
  assert.deepEqual(INITIAL_WELCOME, { step: 0, direction: 1 });
});

test('next goes forward and remembers the direction, back goes back and flips it', () => {
  let s: WelcomeState = INITIAL_WELCOME;
  s = welcomeReducer(s, { type: 'next' });
  assert.deepEqual(s, { step: 1, direction: 1 });
  s = welcomeReducer(s, { type: 'next' });
  s = welcomeReducer(s, { type: 'back' });
  assert.deepEqual(s, { step: 1, direction: -1 });
  s = welcomeReducer(s, { type: 'next' });
  assert.equal(s.direction, 1);
});

test('the reducer never leaves the five steps', () => {
  let s: WelcomeState = INITIAL_WELCOME;
  assert.equal(welcomeReducer(s, { type: 'back' }), s);
  for (let i = 0; i < 12; i++) s = welcomeReducer(s, { type: 'next' });
  assert.equal(s.step, STEP_COUNT - 1);
  assert.equal(welcomeReducer(s, { type: 'next' }), s);
  assert.deepEqual(welcomeReducer(s, { type: 'reset' }), INITIAL_WELCOME);
});

test('the counter and the rail', () => {
  assert.equal(stepCounter(0), '1 of 5');
  assert.equal(stepCounter(4), '5 of 5');
  assert.equal(stepCounter(99), '5 of 5');
  assert.deepEqual(railFill(0), [true, false, false, false, false]);
  assert.deepEqual(railFill(2), [true, true, true, false, false]);
  assert.deepEqual(railFill(4), [true, true, true, true, true]);
});

test('Continue waits while a folder is saving or the finish is saving, and nothing else holds it', () => {
  assert.equal(canContinue(0), true);
  assert.equal(canContinue(0, { folders: true }), true, 'a folder save only matters on the folders step');
  assert.equal(canContinue(2, { folders: true }), false);
  assert.equal(canContinue(2), true);
  assert.equal(canContinue(3), true, 'nothing on the optional step is required');
  assert.equal(canContinue(4, { finishing: true }), false);
});

test('Back is absent on step 1 and held while finishing', () => {
  assert.equal(canGoBack(0), false);
  assert.equal(canGoBack(1), true);
  assert.equal(canGoBack(3, { finishing: true }), false);
});

test('Esc goes back one step and does nothing on step 1, so there is no accidental dismiss', () => {
  assert.equal(escapeAction(0), 'none');
  for (let i = 1; i < STEP_COUNT; i++) assert.equal(escapeAction(i), 'back');
});

test('Enter continues, except in a field, on a button or link, in a menu, or with a modifier held', () => {
  assert.equal(enterAction({ tag: 'H1' }), 'continue');
  assert.equal(enterAction({ tag: 'DIV' }), 'continue');
  assert.equal(enterAction({ tag: 'BODY' }), 'continue');
  assert.equal(enterAction(null), 'continue');
  assert.equal(enterAction({ tag: 'INPUT' }), 'none');
  assert.equal(enterAction({ tag: 'TEXTAREA' }), 'none');
  assert.equal(enterAction({ tag: 'BUTTON' }), 'none');
  assert.equal(enterAction({ tag: 'A' }), 'none');
  assert.equal(enterAction({ tag: 'DIV', role: 'combobox' }), 'none');
  assert.equal(enterAction({ tag: 'DIV', editable: true }), 'none');
  assert.equal(enterAction({ tag: 'H1' }, { ctrl: true }), 'none');
  assert.equal(enterAction({ tag: 'H1' }, { shift: true }), 'none');
});

// ---------------------------------------------------------------- the connection

test('the Check again gate is the server gate', () => {
  assert.equal(CHECK_GATE_MS, MIN_REFRESH_MS);
});

test('only a real success shows a version and a tick', () => {
  const ok = connectView(info({ cliVersion: '2.1.140' }), undefined, false);
  assert.equal(ok.kind, 'connected');
  assert.equal(ok.showTick, true);
  assert.equal(ok.version, '2.1.140');
  assert.equal(ok.reach, 1);
  for (const v of [
    connectView(undefined, undefined, true),
    connectView(info({ signedIn: false, detail: 'x' }), undefined, false),
    connectView(info({ state: 'error', signedIn: false, detail: 'x' }), undefined, false),
    connectView(info({ state: 'error', signedIn: true, detail: 'The wrong sign-in.' }), undefined, false),
    connectView(undefined, 'Network down', false),
    connectView(undefined, undefined, false),
  ]) {
    assert.equal(v.showTick, false, v.kind);
    assert.equal(v.version, undefined, v.kind);
  }
});

test('not signed in: the line stops half way and the fix is the plain sentence', () => {
  const v = connectView(info({ signedIn: false }), undefined, false);
  assert.equal(v.kind, 'signedOut');
  assert.equal(v.reach, 0.5);
  assert.equal(v.nodeWord, 'Not signed in');
  assert.equal(v.fix, 'Open a terminal and run claude once to sign in.');
});

test('checking draws the whole line, and a failed request is not mistaken for a sign-in problem', () => {
  assert.equal(connectView(undefined, undefined, true).kind, 'checking');
  assert.equal(connectView(undefined, undefined, true).reach, 1);
  assert.equal(connectView(undefined, 'No answer', false).kind, 'failed');
  assert.equal(connectView(info({ state: 'error', signedIn: false }), undefined, false).kind, 'failed');
  assert.equal(connectView(info({ state: 'error', signedIn: true }), undefined, false).kind, 'refused');
  // A fresh failure beats a stale loading flag only when loading is false; a refresh in flight shows the line working again.
  assert.equal(connectView(info({ signedIn: false }), undefined, true).kind, 'checking');
});

test('Check again is held for 30 seconds after an answer and says when it frees', () => {
  const at = Date.parse('2026-12-11T09:00:00Z');
  assert.equal(checkAgainIn(at, new Date(at).toISOString()), CHECK_GATE_MS);
  assert.equal(checkAgainIn(at + 6_000, new Date(at).toISOString()), 24_000);
  assert.equal(checkAgainIn(at + 30_000, new Date(at).toISOString()), 0);
  assert.equal(checkAgainIn(at + 90_000, new Date(at).toISOString()), 0);
  assert.equal(checkAgainIn(at, undefined), 0);
  assert.equal(checkAgainIn(at, 'not a date'), 0);
  assert.equal(checkAgainWords(24_000), 'You can check again in 24 seconds.');
  assert.equal(checkAgainWords(23_100), 'You can check again in 24 seconds.');
  assert.equal(checkAgainWords(900), 'You can check again in 1 second.');
  assert.equal(checkAgainWords(0), 'You can check again now.');
});

// ---------------------------------------------------------------- what Dashed found

test('the counts are what Claude Code reported, and the names come from the catalogue', () => {
  const skills = Array.from({ length: 9 }, (_, i) => skill(`skill-${i}`));
  const cols = foundColumns({ info: info({ cliVersion: '2.1', skills: 120, mcpServers: 3, plugins: 0 }), skills, mcp: [mcp('github'), mcp('notion')] });
  assert.deepEqual(
    cols.map((c) => [c.kind, c.count]),
    [
      ['skills', 120],
      ['mcp', 3],
      ['plugins', 0],
    ],
  );
  const s = cols[0];
  assert.equal(s.names.length, MAX_CHIPS);
  assert.equal(s.more, 120 - MAX_CHIPS);
  assert.deepEqual(cols[1].names, ['github', 'notion']);
  assert.equal(cols[1].more, 1);
  assert.equal(cols[2].count, 0);
  assert.match(cols[2].whenNone, /^No plugins yet\./);
});

test('there are never more names than the figure above them', () => {
  const cols = foundColumns({ info: info({ cliVersion: '2.1', skills: 2, mcpServers: 0, plugins: 0 }), skills: [skill('a'), skill('b'), skill('c')], mcp: [mcp('x')] });
  assert.deepEqual(cols[0].names, ['a', 'b']);
  assert.equal(cols[0].more, 0);
  assert.deepEqual(cols[1].names, []);
});

test('with no answer from Claude Code the catalogue stands in', () => {
  const cols = foundColumns({ skills: [skill('a'), skill('b', 'superpowers'), skill('c', 'superpowers'), skill('d', 'user')], mcp: [mcp('x')] });
  assert.deepEqual(
    cols.map((c) => c.count),
    [4, 1, 1],
  );
  assert.deepEqual(cols[2].names, ['superpowers']);
});

test('your own skills come first and the chips never reshuffle', () => {
  const a = foundColumns({ skills: [skill('zeta'), skill('beta', 'p1'), skill('alpha')] })[0].names;
  const b = foundColumns({ skills: [skill('alpha'), skill('zeta'), skill('beta', 'p1')] })[0].names;
  assert.deepEqual(a, ['alpha', 'zeta', 'beta']);
  assert.deepEqual(a, b);
});

test('plugin names are the distinct sources that are not your own or built in', () => {
  assert.deepEqual(pluginNames([skill('a', 'user'), skill('b', 'bundled'), skill('c', 'p1'), skill('d', 'p1'), skill('e', 'p2')]), ['p1', 'p2']);
});

test('every kind has a plain sentence for when there are none, never an empty box', () => {
  for (const c of foundColumns({ info: info({ cliVersion: '2.1' }) })) {
    assert.equal(c.count, 0);
    assert.ok(c.whenNone.length > 40, c.kind);
    assert.equal(c.names.length, 0);
    assert.equal(c.more, 0);
  }
});

test('the count roll starts at 0, eases out in about 700 ms and lands exactly on the number', () => {
  assert.equal(ROLL_MS, 700);
  assert.equal(rollValue(120, 0), 0);
  assert.equal(rollValue(120, ROLL_MS), 120);
  assert.equal(rollValue(120, ROLL_MS + 500), 120);
  assert.equal(rollValue(0, 300), 0);
  // ease out: more than half way after a third of the time
  assert.ok(rollValue(120, ROLL_MS / 3) > 60);
  let last = 0;
  for (let t = 0; t <= ROLL_MS; t += 25) {
    const v = rollValue(57, t);
    assert.ok(v >= last, 'never goes backwards');
    last = v;
  }
  assert.equal(easeOutCubic(2), 1);
  assert.equal(easeOutCubic(-1), 0);
});

// ---------------------------------------------------------------- folders

const abs = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);

test('a folder to add must be a full path, not blank and not already listed', () => {
  assert.deepEqual(addFolder([], '  ', abs, false, '/home/me'), { ok: false, error: 'Type or paste the full path of a folder first.' });
  const net = addFolder([], '\\\\server\\share', abs, true, 'C:\\Users\\me');
  assert.equal(net.ok, false);
  assert.match(net.ok ? '' : net.error, /another computer/);
  assert.deepEqual(addFolder([], 'projects', abs, false, '/home/me/projects'), { ok: false, error: 'Use a full folder path, such as /home/me/projects.' });
  assert.deepEqual(addFolder(['/home/me/a'], '/home/me/a/', abs, false, 'x'), { ok: false, error: 'That folder is already in the list.' });
  assert.deepEqual(addFolder(['C:\\Work'], 'c:/work', abs, true, 'x'), { ok: false, error: 'That folder is already in the list.' });
  assert.deepEqual(addFolder(['/a'], '"/b"', abs, false, 'x'), { ok: true, roots: ['/a', '/b'] });
});

test('the server leaves out a folder that does not exist, and that is detected', () => {
  assert.equal(landed(['/a', '/b'], '/b/', false), true);
  assert.equal(landed(['/a'], '/b', false), false);
  assert.equal(landed(['C:\\Work\\Dashed'], 'c:/work/dashed', true), true);
});

// ---------------------------------------------------------------- the last step

test('the summary only marks what is really in place', () => {
  const none = summarise(undefined, [], undefined);
  assert.deepEqual([none.claude.ok, none.folders.ok, none.notion.ok], [false, false, false]);
  const all = summarise(info({ cliVersion: '2.1' }), ['/a', '/b'], 'Tasks');
  assert.deepEqual([all.claude.ok, all.folders.ok, all.notion.ok], [true, true, true]);
  assert.equal(all.folders.text, '2 work folders are set.');
  assert.equal(summarise(info({ signedIn: false }), ['/a'], undefined).claude.ok, false);
});

// ---------------------------------------------------------------- the setting

test('welcomeDone is false by default, kept when saved, and repaired when damaged', () => {
  assert.equal(DEFAULT_SETTINGS.welcomeDone, false);
  assert.equal(migrateSettings({}).welcomeDone, false);
  assert.equal(migrateSettings({ welcomeDone: true }).welcomeDone, true);
  assert.equal(migrateSettings({ welcomeDone: 'yes' as unknown as boolean }).welcomeDone, false);
});

// ---------------------------------------------------------------- copy rules

test('the welcome copy has no em dashes, no exclamation marks and none of the words that must not appear', () => {
  const dir = join(import.meta.dirname, '..', 'web', 'src', 'welcome');
  for (const f of readdirSync(dir).filter((n) => /\.(ts|tsx)$/.test(n))) {
    const text = readFileSync(join(dir, f), 'utf8');
    assert.ok(!text.includes('\u2014'), `${f} has an em dash`);
    assert.ok(!new RegExp(`\\b(${['VS', 'MA'].join('')}|${['J', 'ai'].join('')})\\b`).test(text), `${f} names a person or a company`);
    // Strings and JSX text: an exclamation mark that is not part of !, !=, !== or a regex.
    const copy = [...text.matchAll(/'([^'\n]{12,})'|>([^<>{}\n]{12,})</g)].map((m) => m[1] ?? m[2]);
    for (const c of copy) assert.ok(!/[a-z]!(\s|$)/i.test(c), `${f}: "${c}" has an exclamation mark`);
  }
});

// ---- fix round 1

test('a failed finish keeps the welcome up; Continue without saving closes it for this session only', () => {
  // setting false, nothing latched or dismissed: shown (a failed save leaves it exactly here)
  assert.equal(welcomeVisible(false, false, false), true);
  // Continue without saving: the setting is still false, but the session dismissal hides it
  assert.equal(welcomeVisible(false, false, true), false);
  // the next load starts with dismissed false again, so it shows
  assert.equal(welcomeVisible(false, true, false), true);
  // a saved finish: setting true, still shown only while the goodbye plays (latched)
  assert.equal(welcomeVisible(true, true, false), true);
  assert.equal(welcomeVisible(true, false, false), false);
  // unknown settings (not loaded) never show it
  assert.equal(welcomeVisible(undefined, false, false), false);
  // dismissal stands while the setting is false, and ends when it flips to true and back (Run the welcome again)
  assert.equal(dismissedAfter(false, true), true);
  assert.equal(dismissedAfter(true, true), false);
  assert.ok(!/[!—]/.test(SAVE_FAILED));
});

test('the connected facts are real data only and an unknown fact is left out', () => {
  assert.deepEqual(connectFacts(undefined), []);
  assert.deepEqual(connectFacts(info({ signedIn: false })), []);
  const all = connectFacts(info({ authSource: 'Your Claude Code sign-in', settingSources: ['user'], skills: 18, mcpServers: 1, plugins: 4 }));
  assert.deepEqual(all.map((f) => f.label), ['Signed in with', 'Settings loaded', 'Agents use']);
  assert.equal(all[1].value, 'Your user settings');
  assert.equal(all[2].value, '18 skills, 1 MCP server and 4 plugins');
  assert.equal(all[2].link, 'found');
  const some = connectFacts(info({ authSource: 'API key', skills: 0, mcpServers: 0, plugins: 0 }));
  assert.deepEqual(some.map((f) => f.label), ['Signed in with']);
  assert.deepEqual(connectFacts(info({ settingSources: ['user', 'project', 'local'], skills: 2 })).map((f) => f.value), ['Your user, project and local settings', '2 skills']);
});

test('an unreadable setup shows the plain sentence, never 0, 0, 0', () => {
  assert.equal(setupUnread(undefined, true), true);
  assert.equal(setupUnread(info({ state: 'error' }), true), true);
  assert.equal(setupUnread(info({ cliVersion: '2.1' }), true), false);
  assert.equal(setupUnread(undefined, false), false);
  assert.match(SETUP_UNREAD, /^Dashed could not read your setup just now./);
});

test('an install that already has folders or custom agents is not new; a fresh one is', () => {
  assert.equal(isExistingInstall({}, 0), false);
  assert.equal(isExistingInstall({ roots: [] }, 0), false);
  assert.equal(isExistingInstall({ roots: ['C:work'] }, 0), true);
  assert.equal(isExistingInstall({}, 2), true);
  assert.equal(isExistingInstall({ welcomeDone: false, roots: ['C:work'] }, 3), false);
  assert.equal(migrateSettings({ roots: ['C:work'] }).welcomeDone, true);
  assert.equal(migrateSettings({}).welcomeDone, false);
  assert.equal(migrateSettings({}, 1).welcomeDone, true);
  assert.equal(migrateSettings({ welcomeDone: false, roots: ['C:work'] }).welcomeDone, false);
});
