// scripts/dashed.mjs and scripts/dashed-lib.mjs: argument parsing, the text of every file setup writes (PowerShell shortcut
// script, Mac .command, LaunchAgent plist, Linux .desktop), the data-folder rule, the work-folder check and the one ask().
// Nothing here starts Dashed or writes a shortcut: the pure functions are called directly. The last test runs the real CLI's
// `status` against an empty scratch data folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LAUNCH_AGENT_LABEL,
  DATA_ENTRIES,
  MARKER,
  carriedEnv,
  claudeDir,
  createAsk,
  deletionPlan,
  desktopEntryText,
  encodePowerShell,
  desktopExecQuote,
  findNpmCli,
  isAbsoluteLocal,
  isLaunchUrl,
  isOurLnk,
  isOurText,
  launchAgentPlist,
  macCommandText,
  markerFor,
  normalizePath,
  protectedFolder,
  rotateLog,
  windowsArgs,
  nodeIsSupported,
  openCommand,
  parseArgs,
  psQuote,
  redactText,
  resolveDataDir,
  resolvePort,
  shQuote,
  shortcutFileName,
  shortcutPaths,
  shortcutScript,
  validateWorkFolders,
  xmlEscape,
  // @ts-expect-error plain .mjs script without types
} from '../scripts/dashed-lib.mjs';
import { appDataDir, claudeConfigPaths } from '../server/paths.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

// ---------------------------------------------------------------- arguments

test('parseArgs: the five commands, flags and the default', () => {
  assert.deepEqual(parseArgs(['setup', '--yes', '--skip-signin', '--no-open']), {
    command: 'setup',
    flags: { yes: true, skipSignin: true, noOpen: true, deleteData: false },
    errors: [],
  });
  assert.equal(parseArgs(['start']).command, 'start');
  assert.equal(parseArgs(['stop']).command, 'stop');
  assert.equal(parseArgs(['status']).command, 'status');
  assert.equal(parseArgs(['uninstall', '--delete-data']).flags.deleteData, true);
  assert.equal(parseArgs([]).command, 'help');
  assert.equal(parseArgs(['--help']).command, 'help');
  assert.equal(parseArgs(['-y', 'setup']).flags.yes, true);
});

test('parseArgs: answers can be forced, and --folders takes a value in both forms', () => {
  assert.equal(parseArgs(['setup', '--hook']).flags.hook, true);
  assert.equal(parseArgs(['setup', '--no-hook']).flags.hook, false);
  assert.equal(parseArgs(['setup', '--shortcut']).flags.shortcut, true);
  assert.equal(parseArgs(['setup', '--no-startup']).flags.startup, false);
  assert.equal(parseArgs(['setup']).flags.hook, undefined);
  assert.equal(parseArgs(['setup', '--folders', 'a,b']).flags.folders, 'a,b');
  assert.equal(parseArgs(['setup', '--folders=a,b']).flags.folders, 'a,b');
  assert.equal(parseArgs(['setup', '--folders']).errors.length, 1);
});

test('parseArgs: an unknown command, option or extra word is an error, never ignored', () => {
  assert.match(parseArgs(['strat']).errors[0], /Unknown command "strat"/);
  assert.match(parseArgs(['start', '--now']).errors[0], /Unknown option --now/);
  assert.match(parseArgs(['start', 'stop']).errors[0], /Unexpected extra word "stop"/);
});

test('nodeIsSupported: 24 and newer, the same value as engines in package.json', () => {
  assert.equal(nodeIsSupported('24.1.0'), true);
  assert.equal(nodeIsSupported('24.0.0'), true);
  assert.equal(nodeIsSupported('22.15.0'), false);
  assert.equal(nodeIsSupported('20.19.0'), false);
  assert.equal(nodeIsSupported('20.18.9'), false);
  assert.equal(nodeIsSupported('20.0.0'), false);
  assert.equal(nodeIsSupported('18.19.0'), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).engines.node, '>=24');
  assert.equal(nodeIsSupported('banana'), false);
});

// ---------------------------------------------------------------- where things live

test('resolveDataDir agrees with appDataDir in server/paths.ts on every OS, port and override', () => {
  const cases: [NodeJS.Platform, Record<string, string>, string][] = [
    ['win32', { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, 'C:\\Users\\a'],
    ['win32', {}, 'C:\\Users\\a'],
    ['darwin', {}, '/Users/a'],
    ['linux', {}, '/home/a'],
    ['linux', { XDG_DATA_HOME: '/data' }, '/home/a'],
    ['linux', { XDG_DATA_HOME: 'relative' }, '/home/a'],
    ['linux', { DASHED_DATA_DIR: '/scratch/dashed' }, '/home/a'],
    ['win32', { DASHED_DATA_DIR: 'D:\\scratch\\dashed' }, 'C:\\Users\\a'],
    ['linux', { DASHED_DATA_DIR: 'not/absolute' }, '/home/a'],
  ];
  for (const [platform, env, home] of cases) {
    for (const port of [4650, 4750]) {
      assert.equal(resolveDataDir({ ...env, DASHED_PORT: String(port) }, platform, home, port), appDataDir(port, platform, env, home), `${platform} ${JSON.stringify(env)} ${port}`);
    }
  }
});

test('resolvePort: 4650 unless DASHED_PORT is a whole number from 1024 to 65535', () => {
  assert.equal(resolvePort({}), 4650);
  assert.equal(resolvePort({ DASHED_PORT: '4750' }), 4750);
  for (const bad of ['80', '70000', 'abc', '4750.5', '']) assert.equal(resolvePort({ DASHED_PORT: bad }), 4650, bad);
});

test('claudeDir follows CLAUDE_CONFIG_DIR like claudeConfigPaths does', () => {
  const home = path.join(os.tmpdir(), 'home-a');
  assert.equal(claudeDir({}, home), claudeConfigPaths({}, home).dir);
  const own = path.join(os.tmpdir(), 'claude-scratch');
  assert.equal(claudeDir({ CLAUDE_CONFIG_DIR: own }, home), claudeConfigPaths({ CLAUDE_CONFIG_DIR: own }, home).dir);
});

test('shortcut file names and places per OS', () => {
  assert.equal(shortcutFileName('win32'), 'Dashed.lnk');
  assert.equal(shortcutFileName('darwin'), 'Dashed.command');
  assert.equal(shortcutFileName('linux'), 'dashed.desktop');
  assert.deepEqual(shortcutPaths('darwin', { desktopDir: '/Users/a/Desktop', startupDir: '/Users/a/Library/LaunchAgents' }), {
    shortcut: '/Users/a/Desktop/Dashed.command',
    loginItem: `/Users/a/Library/LaunchAgents/${LAUNCH_AGENT_LABEL}.plist`,
  });
  assert.deepEqual(shortcutPaths('win32', { desktopDir: 'C:\\D', startupDir: 'C:\\S' }), { shortcut: 'C:\\D\\Dashed.lnk', loginItem: 'C:\\S\\Dashed.lnk' });
  assert.equal(shortcutPaths('linux', { desktopDir: '/a', startupDir: '/b' }).loginItem, '/b/dashed.desktop');
});

// ---------------------------------------------------------------- work folders

test('validateWorkFolders: full paths that exist, comma separated; each problem in plain words', () => {
  const dirs = new Set(['C:\\work', 'C:\\My Notes']);
  const isDir = (p: string) => dirs.has(p);
  assert.deepEqual(validateWorkFolders('C:\\work, "C:\\My Notes"', { platform: 'win32', isDir }), { ok: true, folders: ['C:\\work', 'C:\\My Notes'], problems: [] });
  assert.deepEqual(validateWorkFolders('C:\\work,C:\\work', { platform: 'win32', isDir }).folders, ['C:\\work']);
  const rel = validateWorkFolders('work', { platform: 'win32', isDir });
  assert.equal(rel.ok, false);
  assert.match(rel.problems[0], /not a full folder path/);
  assert.match(validateWorkFolders('C:\\gone', { platform: 'win32', isDir }).problems[0], /not an existing folder/);
  assert.equal(validateWorkFolders('\\\\server\\share', { platform: 'win32', isDir: () => true }).ok, false, 'network paths are refused');
  assert.equal(validateWorkFolders('/Users/a/p', { platform: 'darwin', isDir: () => true }).ok, true);
  assert.equal(validateWorkFolders('~/p', { platform: 'darwin', isDir: () => true }).ok, false);
  assert.deepEqual(validateWorkFolders('', { platform: 'linux', isDir }), { ok: true, folders: [], problems: [] });
  assert.equal(isAbsoluteLocal('C:/x', 'win32'), true);
  assert.equal(isAbsoluteLocal('/x', 'win32'), false);
});

// ---------------------------------------------------------------- escaping

test('psQuote doubles single quotes, curly ones too, and refuses a line break', () => {
  assert.equal(psQuote("C:\\Bob's"), "'C:\\Bob''s'");
  assert.equal(psQuote('a\u2019b'), "'a\u2019\u2019b'");
  assert.equal(psQuote('plain'), "'plain'");
  assert.throws(() => psQuote('a\nb'));
  assert.throws(() => psQuote('a\0b'));
});

test('shQuote, xmlEscape and desktopExecQuote', () => {
  assert.equal(shQuote("it's"), `'it'\\''s'`);
  assert.equal(xmlEscape(`a&b<c>"d"'e'`), 'a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;');
  // The quoting rule and then the string rule: two backslashes before each of " ` $ and a backslash.
  assert.equal(desktopExecQuote('/a b/$x`y"z\\'), '"/a b/\\\\$x\\\\`y\\\\"z\\\\\\\\"');
  assert.equal(desktopExecQuote('100%'), '"100%%"');
});

// ---------------------------------------------------------------- the files setup writes

const WIN = {
  lnkPath: "C:\\Users\\O'Neil\\Desktop\\Dashed.lnk",
  nodePath: 'C:\\Program Files\\nodejs\\node.exe',
  scriptPath: "C:\\Users\\O'Neil\\dashed app\\scripts\\dashed.mjs",
  workDir: "C:\\Users\\O'Neil\\dashed app",
  iconPath: "C:\\Users\\O'Neil\\dashed app\\web\\public\\dashed.ico",
};

test('shortcutScript: WScript.Shell, node.exe target, quoted script path, minimised, every path a quoted literal', () => {
  const s = shortcutScript(WIN);
  assert.match(s, /New-Object -ComObject WScript\.Shell/);
  assert.match(s, /\.TargetPath = 'C:\\Program Files\\nodejs\\node\.exe'/);
  assert.ok(s.includes(`.Arguments = '"C:\\Users\\O''Neil\\dashed app\\scripts\\dashed.mjs" start'`), s);
  assert.ok(s.includes(`.WorkingDirectory = 'C:\\Users\\O''Neil\\dashed app'`));
  assert.match(s, /\.WindowStyle = 7\n/);
  assert.ok(s.includes(`.IconLocation = 'C:\\Users\\O''Neil\\dashed app\\web\\public\\dashed.ico'`));
  assert.ok(s.includes(`CreateShortcut('C:\\Users\\O''Neil\\Desktop\\Dashed.lnk')`));
  assert.match(s, /\.Save\(\)\n$/);
  // No path appears outside a quoted literal: every line that holds one sets a property or builds the shortcut object.
  assert.ok(!/O'Neil/.test(s), 'the raw single quote never appears');
});

test('shortcutScript: start-at-sign-in uses --no-open, a missing icon leaves the icon alone, a line break is refused', () => {
  const login = shortcutScript({ ...WIN, args: 'start --no-open' });
  assert.ok(login.includes(` start --no-open'`));
  assert.ok(!shortcutScript({ ...WIN, iconPath: undefined }).includes('IconLocation'));
  assert.throws(() => shortcutScript({ ...WIN, workDir: 'C:\\a\nb' }));
});

test('macCommandText: a bash script that runs the repo through the full Node path, with our marker', () => {
  const text = macCommandText({ repo: "/Users/a/my dashed's", node: '/opt/homebrew/bin/node' });
  const lines = text.split('\n');
  assert.equal(lines[0], '#!/bin/bash');
  assert.ok(isOurText(text, "/Users/a/my dashed's/scripts/dashed.mjs", 'darwin') && text.includes(MARKER));
  assert.ok(text.includes(`cd '/Users/a/my dashed'\\''s' && exec '/opt/homebrew/bin/node' scripts/dashed.mjs start`));
  assert.throws(() => macCommandText({ repo: '/a\nb', node: '/n' }));
});

test('launchAgentPlist: foreground node under launchd, the repo as working folder, run at load, no keep alive, logs, escaped paths', () => {
  const plist = launchAgentPlist({ node: '/Users/a & b/bin/node', repo: '/Users/a/<dashed>', logsDir: '/Users/a/Library/Application Support/dashed-app/logs' });
  assert.match(plist, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.ok(plist.includes('<string>com.dashed.app</string>'));
  assert.ok(
    plist.includes(
      ['<array>', '    <string>/Users/a &amp; b/bin/node</string>', '    <string>--import</string>', '    <string>tsx</string>', '    <string>server/index.ts</string>', '    <string>--no-open</string>', '  </array>'].join('\n'),
    ),
    plist,
  );
  assert.ok(plist.includes('<key>WorkingDirectory</key>\n  <string>/Users/a/&lt;dashed&gt;</string>'));
  assert.ok(plist.includes('<key>RunAtLoad</key>\n  <true/>'));
  assert.ok(plist.includes('<key>KeepAlive</key>\n  <false/>'));
  assert.ok(plist.includes('<key>StandardOutPath</key>\n  <string>/Users/a/Library/Application Support/dashed-app/logs/launchd.log</string>'));
  assert.ok(plist.includes('<key>StandardErrorPath</key>\n  <string>/Users/a/Library/Application Support/dashed-app/logs/launchd.log</string>'));
  assert.ok(isOurText(plist, '/Users/a/<dashed>/scripts/dashed.mjs', 'darwin'));
  assert.ok(!/<string>[^<]*[<&](?!amp;|lt;|gt;|quot;|apos;)/.test(plist.replace(/<\/?string>/g, '\u0001')), 'no raw markup inside a string');
});

test('desktopEntryText: a launcher with a quoted Exec, and an autostart variant that does not open the browser', () => {
  const launcher = desktopEntryText({ node: '/usr/bin/node', repo: '/home/a/my dashed', iconPath: '/home/a/my dashed/web/public/icon-512.png' });
  assert.match(launcher, /^\[Desktop Entry\]\n/);
  assert.ok(isOurText(launcher, '/home/a/my dashed/scripts/dashed.mjs', 'linux'));
  assert.ok(launcher.includes('Exec="/usr/bin/node" "/home/a/my dashed/scripts/dashed.mjs" start\n'));
  assert.ok(launcher.includes('Path=/home/a/my dashed\n'));
  assert.ok(launcher.includes('Terminal=false'));
  assert.ok(!launcher.includes('--no-open'));
  const auto = desktopEntryText({ node: '/usr/bin/node', repo: '/home/a/d', autostart: true });
  assert.ok(auto.includes('start --no-open\n'));
  assert.ok(auto.includes('X-GNOME-Autostart-enabled=true'));
  assert.ok(!auto.includes('Icon='));
});

test('ownership: the marker names this copy\'s full scripts/dashed.mjs path; another copy, a bare name or a plain file is not ours', () => {
  const mine = '/Users/a/dashed/scripts/dashed.mjs';
  const other = '/Users/a/dashed-two/scripts/dashed.mjs';
  const plist = launchAgentPlist({ node: '/n', repo: '/Users/a/dashed', logsDir: '/l' });
  const command = macCommandText({ repo: '/Users/a/dashed', node: '/n' });
  const desktop = desktopEntryText({ node: '/n', repo: '/Users/a/dashed' });
  for (const text of [plist, command, desktop]) {
    assert.equal(isOurText(text, mine, 'darwin'), true);
    assert.equal(isOurText(text, other, 'darwin'), false, 'a different copy is not ours');
    assert.equal(isOurText(text, '/Users/a/dash/scripts/dashed.mjs', 'darwin'), false);
  }
  assert.equal(isOurText('[Desktop Entry]\nName=Other\n', mine, 'linux'), false);
  assert.equal(isOurText(`# ${MARKER}\n`, mine, 'linux'), false, 'the generic marker without this copy\'s path is not enough');
  assert.equal(isOurText(`echo ${markerFor(mine)}`, mine, 'linux'), false, 'the marker must be its own comment line');
  assert.equal(isOurText(command, mine.toUpperCase(), 'linux'), false, 'case matters on Linux');
  assert.equal(isOurText(command, mine.toUpperCase(), 'win32'), true, 'and does not on Windows');
});

test('ownership of a .lnk: the full path in its stored arguments, UTF-16 or plain, any case; the bare name is not enough', () => {
  const script = 'C:\\Users\\a\\dashed\\scripts\\dashed.mjs';
  const lnk = Buffer.concat([Buffer.from('header'), Buffer.from(`"${script}" start`, 'utf16le')]);
  assert.equal(isOurLnk(lnk, script), true);
  assert.equal(isOurLnk(Buffer.concat([Buffer.from('x'), Buffer.from(script, 'utf16le')]), script), true, 'odd alignment');
  assert.equal(isOurLnk(Buffer.from(script.toUpperCase(), 'latin1'), script), true, 'case is ignored');
  assert.equal(isOurLnk(Buffer.from('C:\\Users\\a\\dashed-two\\scripts\\dashed.mjs', 'utf16le'), script), false, 'another copy');
  assert.equal(isOurLnk(Buffer.from('dashed.mjs', 'utf16le'), script), false, 'the bare name');
  assert.equal(isOurLnk(Buffer.from('some other shortcut'), script), false);
});

test('carriedEnv and windowsArgs: DASHED_PORT and DASHED_DATA_DIR ride along only when set and valid', () => {
  assert.deepEqual(carriedEnv({}, 'linux'), {});
  assert.deepEqual(carriedEnv({ DASHED_PORT: '4750', DASHED_DATA_DIR: '/d/x' }, 'linux'), { DASHED_PORT: '4750', DASHED_DATA_DIR: '/d/x' });
  assert.deepEqual(carriedEnv({ DASHED_PORT: '80', DASHED_DATA_DIR: 'relative' }, 'linux'), {});
  assert.equal(windowsArgs('start', {}), 'start');
  assert.equal(windowsArgs('start --no-open', { DASHED_PORT: '4750', DASHED_DATA_DIR: 'C:\\d é\\x' }), 'start --no-open --port 4750 --data-dir "C:\\d é\\x"');
  assert.throws(() => windowsArgs('start', { DASHED_DATA_DIR: 'C:\\a"b' }));
  assert.deepEqual(parseArgs(['start', '--port', '4750', '--data-dir', 'C:\\x y']).flags, { yes: false, skipSignin: false, noOpen: false, deleteData: false, port: '4750', dataDir: 'C:\\x y' });
  const env = { DASHED_PORT: '4750', DASHED_DATA_DIR: "/d/it's" };
  const mac = macCommandText({ repo: '/r', node: '/n', env });
  assert.ok(mac.includes("export DASHED_PORT='4750'\nexport DASHED_DATA_DIR='/d/it'\\''s'\ncd '/r'"));
  const plist = launchAgentPlist({ node: '/n', repo: '/r', logsDir: '/l', env: { DASHED_PORT: '4750', DASHED_DATA_DIR: '/d/a&b' } });
  assert.ok(plist.includes('<key>EnvironmentVariables</key>\n  <dict>\n    <key>DASHED_PORT</key>\n    <string>4750</string>\n    <key>DASHED_DATA_DIR</key>\n    <string>/d/a&amp;b</string>\n  </dict>'));
  assert.ok(!launchAgentPlist({ node: '/n', repo: '/r', logsDir: '/l' }).includes('EnvironmentVariables'));
  const desktop = desktopEntryText({ node: '/n', repo: '/r', env });
  assert.ok(desktop.includes('Exec=env "DASHED_PORT=4750" "DASHED_DATA_DIR=/d/it\'s" "/n" "/r/scripts/dashed.mjs" start\n'), desktop);
});

test('encodePowerShell is UTF-16LE base64, and a path with é, a single quote and a dollar sign survives the script text', () => {
  const lnkPath = "C:\\Users\\Zoë\\Désktop\\O'Neil $home\\Dashed.lnk";
  const script = shortcutScript({ ...WIN, lnkPath, workDir: "C:\\Zoë's $dir" });
  const decoded = Buffer.from(encodePowerShell(script), 'base64').toString('utf16le');
  assert.equal(decoded, script);
  // Read the quoted literals back the way PowerShell does: inside '...' only a doubled quote is special.
  const literal = (line: string) => {
    const m = /= \((?:.*)CreateShortcut\('(.*)'\)$|= '(.*)'$/.exec(line);
    const raw = (m?.[1] ?? m?.[2]) as string;
    return raw.replace(/''/g, "'");
  };
  const lines = script.split('\n');
  assert.equal(literal(lines.find((l: string) => l.includes('CreateShortcut')) as string), lnkPath);
  assert.equal(literal(lines.find((l: string) => l.includes('WorkingDirectory')) as string), "C:\\Zoë's $dir");
});

test('on Windows the encoded script really makes a shortcut in a folder with é, a quote and a dollar sign, and reads back intact', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "dashed-Désk'top $x-"));
  try {
    const lnkPath = path.join(scratch, 'Dashed.lnk');
    const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const make = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(shortcutScript({ ...WIN, lnkPath, workDir: scratch, iconPath: undefined }))], { encoding: 'utf8' });
    assert.equal(make.status, 0, make.stderr);
    const read = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $s = (New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(lnkPath)}); $s.WorkingDirectory`;
    const out = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(read)], { encoding: 'utf8' });
    assert.equal(out.stdout.replace(/^\uFEFF/, '').trim(), scratch);
    assert.ok(isOurLnk(fs.readFileSync(lnkPath), WIN.scriptPath), 'the shortcut carries the full script path');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('protectedFolder: roots, the home folder, Dashed\'s folder and anything holding them, after normalising', () => {
  const o = { home: '/Users/a', repo: '/Users/a/dev/dashed', platform: 'linux' as NodeJS.Platform };
  assert.equal(protectedFolder('/', o), true);
  assert.equal(protectedFolder('/Users/a', o), true);
  assert.equal(protectedFolder('/Users/a/', o), true, 'trailing separator');
  assert.equal(protectedFolder('/Users/a/dev', o), true, 'holds the repo');
  assert.equal(protectedFolder('/Users/a/dev/dashed', o), true);
  assert.equal(protectedFolder('/Users', o), true, 'holds the home folder');
  assert.equal(protectedFolder('/Users/a/../a', o), true, 'dot segments');
  assert.equal(protectedFolder('/Users/A', o), false, 'case matters on Linux');
  assert.equal(protectedFolder('/Users/a/.local/share/dashed-app', o), false);
  const win = { home: 'C:\\Users\\A', repo: 'C:\\Dev\\dashed', platform: 'win32' as NodeJS.Platform };
  assert.equal(protectedFolder('c:\\users\\a\\', win), true, 'case and separator on Windows');
  assert.equal(protectedFolder('C:\\', win), true);
  assert.equal(protectedFolder('C:\\Users\\A\\AppData\\Local\\dashed-app', win), false);
  assert.equal(normalizePath('C:\\Users\\A\\', 'win32'), 'c:\\users\\a');
  assert.equal(protectedFolder('/users/a', { home: '/Users/a', repo: '/x/y', platform: 'darwin' }), true, 'macOS ignores case');
});

test('deletionPlan: dashed-app and dashed-app-<port> go whole; a custom folder loses only what Dashed writes, by name', () => {
  const base = { home: '/home/a', repo: '/home/a/dev/dashed', platform: 'linux' as NodeJS.Platform };
  const whole = deletionPlan('/home/a/.local/share/dashed-app', { ...base, list: () => ['anything'] });
  assert.deepEqual(whole, { ok: true, whole: true, names: [] });
  assert.equal(deletionPlan('/home/a/.local/share/dashed-app-4750/', { ...base, list: () => [] }).whole, true);
  const custom = deletionPlan('/srv/scratch', { ...base, list: () => ['settings.json', 'logs', 'my-notes.txt', 'port', 'session.token', 'photos'] });
  assert.deepEqual(custom, { ok: true, whole: false, names: ['settings.json', 'port', 'session.token', 'logs'].sort((a, b) => DATA_ENTRIES.indexOf(a) - DATA_ENTRIES.indexOf(b)) });
  assert.ok(!(custom as { names: string[] }).names.includes('my-notes.txt'));
  assert.ok(!(custom as { names: string[] }).names.includes('photos'));
  assert.equal(deletionPlan('/home/a', { ...base, list: () => [] }).ok, false);
  assert.equal(deletionPlan('/', { ...base, list: () => [] }).ok, false);
  assert.equal(deletionPlan('/home/a/dev', { ...base, list: () => [] }).ok, false, 'holds the repo');
  assert.equal(deletionPlan('/home/a/dashed-app', { ...base, home: '/home/a/dashed-app', list: () => [] }).ok, false, 'a folder named dashed-app that is the home folder');
  assert.ok(DATA_ENTRIES.every((n: string) => !n.includes('/') && !n.includes('..')));
});

test('the real --delete-data on a custom folder removes only Dashed\'s files and keeps the folder when other files remain', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-del-'));
  try {
    const data = path.join(scratch, 'my-data');
    fs.mkdirSync(path.join(data, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(data, 'settings.json'), '{}');
    fs.writeFileSync(path.join(data, 'my-notes.txt'), 'mine');
    const env = { ...process.env, DASHED_DATA_DIR: data, DASHED_PORT: '4799' };
    // No terminal: the typed confirmation cannot be given, so nothing is deleted, even with --yes.
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dashed.mjs'), 'uninstall', '--delete-data', '--yes', '--no-shortcut'], { env: { ...env, CLAUDE_CONFIG_DIR: path.join(scratch, 'claude'), DASHED_DESKTOP_DIR: path.join(scratch, 'd'), DASHED_STARTUP_DIR: path.join(scratch, 's') }, encoding: 'utf8', input: 'delete\n' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Your data was kept/);
    assert.ok(fs.existsSync(path.join(data, 'settings.json')));
    // Uninstall made no data folder content of its own: no hook.token, and no claude folder either.
    assert.equal(fs.existsSync(path.join(data, 'hook.token')), false);
    assert.equal(fs.existsSync(path.join(scratch, 'claude')), false);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('uninstall on a computer where Dashed never ran does not create the data folder', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-un-'));
  try {
    const data = path.join(scratch, 'never');
    const env = { ...process.env, DASHED_DATA_DIR: data, DASHED_PORT: '4799', CLAUDE_CONFIG_DIR: path.join(scratch, 'claude'), DASHED_DESKTOP_DIR: path.join(scratch, 'd'), DASHED_STARTUP_DIR: path.join(scratch, 's'), DASHED_LAUNCHAGENTS_DIR: path.join(scratch, 's') };
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dashed.mjs'), 'uninstall'], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(data), false, 'no data folder was created');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('rotateLog keeps one old log when the file is over the limit', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-log-'));
  try {
    const log = path.join(scratch, 'server.log');
    assert.equal(rotateLog(log, fs, 10), false, 'no file yet');
    fs.writeFileSync(log, 'small');
    assert.equal(rotateLog(log, fs, 10), false);
    fs.writeFileSync(log, 'x'.repeat(11));
    fs.writeFileSync(`${log}.1`, 'older');
    assert.equal(rotateLog(log, fs, 10), true);
    assert.equal(fs.existsSync(log), false);
    assert.equal(fs.readFileSync(`${log}.1`, 'utf8'), 'x'.repeat(11), 'the previous .1 is replaced');
    assert.deepEqual(fs.readdirSync(scratch), ['server.log.1']);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- links, npm, redaction

test('openCommand: rundll32 on Windows, open on Mac, xdg-open on Linux, web links only', () => {
  assert.deepEqual(openCommand('http://127.0.0.1:4650/', 'win32'), ['rundll32.exe', ['url.dll,FileProtocolHandler', 'http://127.0.0.1:4650/']]);
  assert.deepEqual(openCommand('http://127.0.0.1:4650/', 'darwin'), ['open', ['http://127.0.0.1:4650/']]);
  assert.deepEqual(openCommand('http://127.0.0.1:4650/', 'linux'), ['xdg-open', ['http://127.0.0.1:4650/']]);
  assert.throws(() => openCommand('file:///etc/passwd', 'linux'));
  assert.throws(() => openCommand('calc.exe', 'win32'));
});

test('isLaunchUrl accepts only the launch link for this port', () => {
  const key = 'a'.repeat(64);
  assert.equal(isLaunchUrl(`http://127.0.0.1:4650/?k=${key}\n`, 4650), true);
  assert.equal(isLaunchUrl(`http://127.0.0.1:4651/?k=${key}`, 4650), false);
  assert.equal(isLaunchUrl(`http://evil.example/?k=${key}`, 4650), false);
  assert.equal(isLaunchUrl('http://127.0.0.1:4650/?k=short', 4650), false);
});

test('redactText removes the launch link and any token from what is printed', () => {
  const key = 'b'.repeat(64);
  assert.ok(!redactText(`open http://127.0.0.1:4650/?k=${key} now`).includes(key));
  assert.ok(!redactText(`token ${key}`).includes(key));
  assert.ok(!redactText(`?k=${'c'.repeat(32)}`).includes('c'.repeat(32)));
  assert.equal(redactText('Dashed stopped.'), 'Dashed stopped.');
});

test('findNpmCli: npm_execpath first, then beside node (Windows), then the lib folder (Mac and Linux)', () => {
  const have = new Set<string>();
  const exists = (p: string) => have.has(p);
  const realpath = (p: string) => p;
  have.add('C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js');
  assert.equal(findNpmCli({ platform: 'win32', env: {}, execPath: 'C:\\Program Files\\nodejs\\node.exe', exists, realpath }), 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js');
  have.clear();
  have.add('/opt/node/lib/node_modules/npm/bin/npm-cli.js');
  assert.equal(findNpmCli({ platform: 'linux', env: {}, execPath: '/opt/node/bin/node', exists, realpath }), '/opt/node/lib/node_modules/npm/bin/npm-cli.js');
  have.add('/x/npm-cli.js');
  assert.equal(findNpmCli({ platform: 'linux', env: { npm_execpath: '/x/npm-cli.js' }, execPath: '/opt/node/bin/node', exists, realpath }), '/x/npm-cli.js');
  assert.equal(findNpmCli({ platform: 'linux', env: { npm_execpath: '/x/yarn.js' }, execPath: '/nowhere/bin/node', exists: () => false, realpath }), undefined);
});

// ---------------------------------------------------------------- ask()

test('ask: --yes takes every default and never prompts; a typed answer is not needed', async () => {
  let prompted = 0;
  const said: string[] = [];
  const ask = createAsk({ yes: true, interactive: true, prompt: async () => (prompted++, 'y'), say: (t: string) => said.push(t) });
  assert.equal(await ask('Hook?', false), false);
  assert.equal(await ask('Shortcut?', true), true);
  assert.equal(await ask('Folders?', '', { kind: 'text' }), '');
  assert.equal(prompted, 0);
  assert.deepEqual(said, []);
});

test('ask: without a terminal and without --yes it takes the default and says so', async () => {
  const said: string[] = [];
  const ask = createAsk({ yes: false, interactive: false, prompt: async () => assert.fail('must not prompt'), say: (t: string) => said.push(t) });
  assert.equal(await ask('Hook?', false), false);
  assert.equal(await ask('Shortcut?', true), true);
  assert.equal(said.length, 2);
  assert.match(said[0], /No terminal to ask in, using the default: no/);
  assert.match(said[1], /using the default: yes/);
});

test('ask: in a terminal Enter takes the default, y and n answer, text is returned as typed', async () => {
  const answers = ['', 'y', 'N', 'yes', '', 'C:\\work'];
  const shown: string[] = [];
  const ask = createAsk({ yes: false, interactive: true, prompt: async (q: string) => (shown.push(q), answers.shift()), say: () => undefined });
  assert.equal(await ask('A?', true), true);
  assert.equal(await ask('B?', false), true);
  assert.equal(await ask('C?', true), false);
  assert.equal(await ask('D?', false), true);
  assert.equal(await ask('E?', 'keep', { kind: 'text' }), 'keep');
  assert.equal(await ask('F?', '', { kind: 'text' }), 'C:\\work');
  assert.match(shown[0], /\(Y\/n\)/);
  assert.match(shown[1], /\(y\/N\)/);
});

test('ask: a question marked always (the typed "delete") is asked even with --yes, and refused without a terminal', async () => {
  const typed = createAsk({ yes: true, interactive: true, prompt: async () => 'delete', say: () => undefined });
  assert.equal(await typed('Type delete.', '', { kind: 'text', always: true }), 'delete');
  const said: string[] = [];
  const none = createAsk({ yes: true, interactive: false, prompt: async () => assert.fail('must not prompt'), say: (t: string) => said.push(t) });
  assert.equal(await none('Type delete.', '', { kind: 'text', always: true }), '');
  assert.equal(said.length, 1);
});

// ---------------------------------------------------------------- the real CLI

test('the real CLI: help lists the commands, status on an empty data folder says stopped and prints no link, a typo exits 2', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-cli-'));
  try {
    const env = { ...process.env, DASHED_DATA_DIR: path.join(scratch, 'data'), DASHED_PORT: '4799' };
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dashed.mjs'), ...args], { env, encoding: 'utf8' });
    const help = run('help');
    assert.equal(help.status, 0);
    for (const c of ['npm run setup', 'npm start', 'npm stop', 'npm run status', 'npm run uninstall', 'npm run backup', 'npm run restore', 'npm run update']) assert.ok(help.stdout.includes(c), c);
    const status = run('status');
    assert.equal(status.status, 0);
    assert.match(status.stdout, /^Dashed is stopped\./);
    assert.match(status.stdout, /Version: \d+\.\d+\.\d+/);
    assert.match(status.stdout, /Port: 4799/);
    assert.match(status.stdout, /Data folder: /);
    assert.ok(!/Uptime|Process id/.test(status.stdout), 'no uptime when stopped');
    const ver = run('--version');
    assert.equal(ver.status, 0);
    assert.match(ver.stdout, /^Dashed \d+\.\d+\.\d+/);
    const stop = run('stop');
    assert.equal(stop.status, 0);
    assert.match(stop.stdout, /not running/);
    const bad = run('strat');
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /Unknown command/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
