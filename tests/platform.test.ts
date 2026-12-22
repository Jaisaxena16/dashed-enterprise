// server/platform.ts: every OS difference in one place. Each branch is tested with an injected platform and an injected
// spawn, runner or kill, so a Windows machine covers Mac and Linux and the other way round; nothing here starts a browser,
// a file manager or VS Code. The last tests kill real processes on the OS that runs them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EditorError,
  isAbsolutePath,
  isClaudeImageName,
  killTree,
  npmCli,
  openFolderInEditor,
  openUrl,
  ownProcessGroup,
  parsePsComm,
  parsePsLstart,
  parseTasklistImage,
  pathExample,
  pathsAreCaseInsensitive,
  pluginDirDelimiter,
  processImageName,
  processStartMs,
  revealFile,
  splitPluginDirs,
  vscodeEnv,
  vscodeExeCandidates,
  vscodeStoragePath,
} from '../server/platform.ts';
import type { RunFn, SpawnFn } from '../server/platform.ts';

interface Call {
  command: string;
  args: readonly string[];
  options: SpawnOptions;
}

/** A spawn that records the call and returns a child that does nothing. */
function fakeSpawn(): { spawn: SpawnFn; calls: Call[]; unrefs: () => number } {
  const calls: Call[] = [];
  let unrefs = 0;
  const spawnFn: SpawnFn = (command, args, options) => {
    calls.push({ command, args, options });
    return {
      on() {},
      once(event: string, cb: () => void) {
        if (event === 'spawn') process.nextTick(cb);
      },
      unref() {
        unrefs += 1;
      },
    } as unknown as ChildProcess;
  };
  return { spawn: spawnFn, calls, unrefs: () => unrefs };
}

// A process environment full of what a child process must never inherit.
const SECRET_ENV: NodeJS.ProcessEnv = {
  PATH: '/usr/bin',
  SystemRoot: 'C:\\Windows',
  HOME: '/Users/x',
  ANTHROPIC_API_KEY: 'sk-ant-not-real',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-not-real',
  NOTION_TOKEN: 'secret-not-real',
  GITHUB_PAT: 'ghp-not-real',
};

function noSecrets(options: SpawnOptions): void {
  const env = options.env ?? {};
  for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'NOTION_TOKEN', 'GITHUB_PAT']) assert.ok(!(name in env), `${name} must not reach the program`);
}

describe('paths', () => {
  test('isAbsolutePath: Windows wants a drive, Mac and Linux want a root, and a one-letter folder is a folder', () => {
    assert.equal(isAbsolutePath('C:\\Users\\a', 'win32'), true);
    assert.equal(isAbsolutePath('d:/work', 'win32'), true);
    for (const bad of ['\\\\server\\share\\x', '//server/share/x', '\\\\?\\C:\\Windows', 'C:work', '\\x', '/x', 'work', '', 'C:\\a\0b']) assert.equal(isAbsolutePath(bad, 'win32'), false, bad);
    for (const platform of ['darwin', 'linux'] as const) {
      assert.equal(isAbsolutePath('/Users/a', platform), true);
      assert.equal(isAbsolutePath('/a/b', platform), true);
      assert.equal(isAbsolutePath('/', platform), true);
      for (const bad of ['C:\\Users\\a', 'work', './work', '~/work', '', '/a\0b']) assert.equal(isAbsolutePath(bad, platform), false, bad);
    }
    assert.equal(isAbsolutePath(42), false);
    assert.equal(isAbsolutePath(path.join(os.tmpdir(), 'x')), true, 'the temp folder of the OS running the test');
  });

  test('pathExample looks like a path on that OS', () => {
    assert.equal(pathExample('win32'), 'C:\\Users\\you\\projects');
    assert.equal(pathExample('darwin'), '/Users/you/projects');
    assert.equal(pathExample('linux'), '/home/you/projects');
    for (const p of ['win32', 'darwin', 'linux'] as const) assert.equal(isAbsolutePath(pathExample(p), p), true, p);
  });

  test('case matters only on Linux', () => {
    assert.equal(pathsAreCaseInsensitive('win32'), true);
    assert.equal(pathsAreCaseInsensitive('darwin'), true);
    assert.equal(pathsAreCaseInsensitive('linux'), false);
  });

  test('the plugin folder list splits on ; on Windows and : elsewhere, and on new lines', () => {
    assert.equal(pluginDirDelimiter('win32'), ';');
    assert.equal(pluginDirDelimiter('darwin'), ':');
    assert.equal(pluginDirDelimiter('linux'), ':');
    assert.deepEqual(splitPluginDirs('C:\\p\\one;D:\\p\\two\n E:\\three ;', 'win32'), ['C:\\p\\one', 'D:\\p\\two', 'E:\\three']);
    assert.deepEqual(splitPluginDirs('/p/one:/p/two\n/p/three::', 'darwin'), ['/p/one', '/p/two', '/p/three']);
    assert.deepEqual(splitPluginDirs('/p/one:/p/two', 'linux'), ['/p/one', '/p/two']);
    assert.deepEqual(splitPluginDirs('', 'linux'), []);
  });
});

describe('opening a link and showing a file', () => {
  test('openUrl: rundll32.exe on Windows, open on Mac, xdg-open on Linux, with no secrets in the environment', () => {
    const want: Record<string, string> = { win32: 'rundll32.exe', darwin: 'open', linux: 'xdg-open' };
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const f = fakeSpawn();
      openUrl('http://127.0.0.1:4650/?k=abc', { platform, spawn: f.spawn, env: SECRET_ENV });
      assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].command, want[platform]);
      const link = 'http://127.0.0.1:4650/?k=abc';
      assert.deepEqual(f.calls[0].args, platform === 'win32' ? ['url.dll,FileProtocolHandler', link] : [link]);
      assert.equal(f.calls[0].options.detached, true);
      assert.equal(f.calls[0].options.stdio, 'ignore');
      assert.ok(!f.calls[0].options.shell);
      noSecrets(f.calls[0].options);
      assert.equal(f.unrefs(), 1);
    }
  });

  test('openUrl only opens web links', () => {
    const f = fakeSpawn();
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'C:\\Windows\\notepad.exe', '--help', '']) assert.throws(() => openUrl(bad, { platform: 'linux', spawn: f.spawn }), /web links/, bad);
    assert.equal(f.calls.length, 0);
  });

  test('revealFile: Explorer selects the file, Finder reveals it, Linux opens the folder that holds it', () => {
    const win = fakeSpawn();
    revealFile('C:\\out\\run 1\\report.md', { platform: 'win32', spawn: win.spawn, env: { ...SECRET_ENV, SystemRoot: 'D:\\Win' } });
    assert.equal(win.calls[0].command, 'D:\\Win\\explorer.exe');
    assert.deepEqual(win.calls[0].args, ['/select,"C:\\out\\run 1\\report.md"']);
    assert.equal(win.calls[0].options.windowsVerbatimArguments, true);
    noSecrets(win.calls[0].options);

    const mac = fakeSpawn();
    revealFile('/Users/a/out/report.md', { platform: 'darwin', spawn: mac.spawn, env: SECRET_ENV });
    assert.equal(mac.calls[0].command, 'open');
    assert.deepEqual(mac.calls[0].args, ['-R', '/Users/a/out/report.md']);
    noSecrets(mac.calls[0].options);

    const linux = fakeSpawn();
    revealFile('/home/a/out/report.md', { platform: 'linux', spawn: linux.spawn, env: SECRET_ENV });
    assert.equal(linux.calls[0].command, 'xdg-open');
    assert.deepEqual(linux.calls[0].args, ['/home/a/out']);
    noSecrets(linux.calls[0].options);
  });

  test('a file name that starts with a dash is passed as a path, never as an option', () => {
    const mac = fakeSpawn();
    revealFile('/Users/a/out/-rf', { platform: 'darwin', spawn: mac.spawn });
    assert.deepEqual(mac.calls[0].args, ['-R', '/Users/a/out/-rf'], 'the path is absolute, so it never begins with a dash');
  });
});

describe('VS Code', () => {
  test('workspace storage per OS', () => {
    assert.equal(vscodeStoragePath('win32', { APPDATA: 'C:\\U\\a\\AppData\\Roaming' }, 'C:\\U\\a'), 'C:\\U\\a\\AppData\\Roaming\\Code\\User\\workspaceStorage');
    assert.equal(vscodeStoragePath('win32', {}, 'C:\\U\\a'), 'C:\\U\\a\\AppData\\Roaming\\Code\\User\\workspaceStorage');
    assert.equal(vscodeStoragePath('darwin', {}, '/Users/a'), '/Users/a/Library/Application Support/Code/User/workspaceStorage');
    assert.equal(vscodeStoragePath('linux', {}, '/home/a'), '/home/a/.config/Code/User/workspaceStorage');
    assert.equal(vscodeStoragePath('linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/a'), '/cfg/Code/User/workspaceStorage');
    assert.equal(vscodeStoragePath('linux', { XDG_CONFIG_HOME: 'relative' }, '/home/a'), '/home/a/.config/Code/User/workspaceStorage', 'a relative XDG_CONFIG_HOME is ignored');
  });

  test('launcher candidates per OS', () => {
    assert.deepEqual(vscodeExeCandidates('win32', { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'D:\\PF' }, 'C:\\U\\a'), ['C:\\L\\Programs\\Microsoft VS Code\\Code.exe', 'D:\\PF\\Microsoft VS Code\\Code.exe']);
    assert.deepEqual(vscodeExeCandidates('win32', {}, 'C:\\U\\a'), ['C:\\U\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe', 'C:\\Program Files\\Microsoft VS Code\\Code.exe']);
    assert.deepEqual(vscodeExeCandidates('darwin', {}, '/Users/a'), [
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      '/Users/a/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    ]);
    const linux = vscodeExeCandidates('linux', {}, '/home/a');
    assert.ok(linux.includes('/usr/bin/code') && linux.includes('/snap/bin/code') && linux.includes('/home/a/.local/bin/code'));
  });

  test('vscodeEnv removes what changes how VS Code runs and the Claude connector switch', () => {
    const out = vscodeEnv({ ELECTRON_RUN_AS_NODE: '1', VSCODE_PID: '1', ANTHROPIC_API_KEY: 'x', CLAUDE_AGENT_SDK_CLIENT_APP: 'x', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', KEEP: 'y' });
    assert.deepEqual(out, { KEEP: 'y', ELECTRON_NO_ATTACH_CONSOLE: '1' });
  });

  test('openFolderInEditor: a found launcher is spawned directly, with a clean environment and no secrets', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-editor-'));
    try {
      const code = path.join(tmp, 'code');
      fs.writeFileSync(code, '');
      for (const platform of ['win32', 'darwin', 'linux'] as const) {
        const f = fakeSpawn();
        await openFolderInEditor('/work/p', { platform, spawn: f.spawn, env: { ...SECRET_ENV, ELECTRON_RUN_AS_NODE: '1', KEEP: 'y' }, candidates: [path.join(tmp, 'missing'), code] });
        assert.equal(f.calls[0].command, code);
        assert.deepEqual(f.calls[0].args, ['--new-window', '--', '/work/p']);
        assert.equal(f.calls[0].options.detached, true);
        assert.ok(!f.calls[0].options.shell);
        noSecrets(f.calls[0].options);
        assert.equal((f.calls[0].options.env as Record<string, string>).KEEP, 'y');
        assert.ok(!('ELECTRON_RUN_AS_NODE' in (f.calls[0].options.env ?? {})));
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('openFolderInEditor: not installed and could not start are different errors', async () => {
    await assert.rejects(openFolderInEditor('/p', { platform: 'darwin', candidates: [path.join(os.tmpdir(), 'dashed-no-such-code')], spawn: fakeSpawn().spawn }), (e: unknown) => e instanceof EditorError && e.kind === 'not-found');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-editor-'));
    try {
      const code = path.join(tmp, 'code');
      fs.writeFileSync(code, '');
      const throws: SpawnFn = () => {
        throw Object.assign(new Error('spawn EACCES'), { code: 'EACCES' });
      };
      await assert.rejects(openFolderInEditor('/p', { platform: 'linux', candidates: [code], spawn: throws }), (e: unknown) => e instanceof EditorError && e.kind === 'start-failed' && e.code === 'EACCES');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('stopping a process and everything it started', () => {
  test('Windows runs taskkill /T /F on the PID', async () => {
    const seen: { file: string; args: string[] }[] = [];
    const run: RunFn = async (file, args) => {
      seen.push({ file, args });
      return '';
    };
    await killTree(4321, { platform: 'win32', env: { SystemRoot: 'D:\\Win' }, run });
    assert.deepEqual(seen, [{ file: 'D:\\Win\\System32\\taskkill.exe', args: ['/PID', '4321', '/T', '/F'] }]);
  });

  /** A kill that records every signal; `alive` says for how many existence checks the group stays alive. */
  function fakeKill(opts: { termFails?: (target: number) => boolean; aliveChecks: number }) {
    const calls: [number, NodeJS.Signals | 0][] = [];
    let checks = 0;
    const kill = (target: number, signal: NodeJS.Signals | 0) => {
      calls.push([target, signal]);
      if (signal === 'SIGTERM' && opts.termFails?.(target)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      if (signal === 0) {
        checks += 1;
        if (checks > opts.aliveChecks) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      }
    };
    return { calls, kill };
  }

  test('Mac and Linux: SIGTERM to the group, and no SIGKILL when it exits inside the grace period', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const k = fakeKill({ aliveChecks: 2 });
      await killTree(555, { platform, kill: k.kill, graceMs: 1000, pollMs: 1 });
      assert.deepEqual(k.calls[0], [-555, 'SIGTERM']);
      assert.ok(!k.calls.some(([, s]) => s === 'SIGKILL'), 'it left in time');
    }
  });

  test('Mac and Linux: SIGKILL to the group when it is still alive after the grace period', async () => {
    const k = fakeKill({ aliveChecks: Infinity });
    await killTree(555, { platform: 'darwin', kill: k.kill, graceMs: 20, pollMs: 5 });
    assert.deepEqual(k.calls[0], [-555, 'SIGTERM']);
    assert.deepEqual(k.calls[k.calls.length - 1], [-555, 'SIGKILL']);
  });

  test('a process with no group of its own is signalled by PID, and one already gone is left alone', async () => {
    const k = fakeKill({ aliveChecks: 0, termFails: (t) => t < 0 });
    await killTree(777, { platform: 'linux', kill: k.kill, graceMs: 20, pollMs: 1 });
    assert.deepEqual(k.calls.slice(0, 2), [[-777, 'SIGTERM'], [777, 'SIGTERM']]);

    const gone = fakeKill({ aliveChecks: 0, termFails: () => true });
    await killTree(778, { platform: 'linux', kill: gone.kill, graceMs: 20, pollMs: 1 });
    assert.deepEqual(gone.calls, [[-778, 'SIGTERM'], [778, 'SIGTERM']], 'nothing more is sent');
  });

  test('never signals PID 0, 1, a negative or odd number, or Dashed itself', async () => {
    for (const platform of ['win32', 'linux'] as const) {
      const k = fakeKill({ aliveChecks: 0 });
      const ran: string[] = [];
      for (const pid of [undefined, 0, 1, -5, 1.5, Number.NaN, process.pid]) await killTree(pid, { platform, kill: k.kill, run: async (f) => void ran.push(f) });
      assert.deepEqual(k.calls, []);
      assert.deepEqual(ran, []);
    }
  });

  test('ownProcessGroup: Mac and Linux processes lead their own group, Windows ones do not', () => {
    assert.equal(ownProcessGroup('win32'), false);
    assert.equal(ownProcessGroup('darwin'), true);
    assert.equal(ownProcessGroup('linux'), true);
  });

  test('stops a real process and the process it started (this OS)', async () => {
    const grandchild = "const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000);";
    const parent = spawn(process.execPath, ['-e', grandchild], { stdio: ['ignore', 'pipe', 'ignore'], detached: ownProcessGroup(), windowsHide: true });
    try {
      const childPid = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('the child did not report its grandchild')), 10_000);
        parent.stdout!.once('data', (d: Buffer) => {
          clearTimeout(timer);
          resolve(Number(String(d).trim()));
        });
      });
      const exited = new Promise<void>((r) => parent.once('exit', () => r()));
      await killTree(parent.pid);
      await exited;
      let alive = true;
      for (let i = 0; i < 40 && alive; i++) {
        try {
          process.kill(childPid, 0);
          await new Promise((r) => setTimeout(r, 100));
        } catch {
          alive = false;
        }
      }
      assert.equal(alive, false, 'the grandchild was stopped with its parent');
    } finally {
      try {
        parent.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });
});

describe('reading a running process', () => {
  test('parseTasklistImage reads the CSV row for that PID only', () => {
    assert.equal(parseTasklistImage('"claude.exe","4321","Console","1","120,000 K"\r\n', 4321), 'claude.exe');
    assert.equal(parseTasklistImage('"claude.exe","4321","Console","1","120,000 K"\r\n', 99), undefined);
    assert.equal(parseTasklistImage('INFO: No tasks are running which match the specified criteria.\r\n', 4321), undefined);
  });

  test('parsePsComm keeps the file name of what ps prints (a full path on Mac, a short name on Linux)', () => {
    assert.equal(parsePsComm('/Users/a/.local/bin/claude\n'), 'claude');
    assert.equal(parsePsComm('claude\n'), 'claude');
    assert.equal(parsePsComm('  /usr/bin/node  \n'), 'node');
    assert.equal(parsePsComm(''), undefined);
    assert.equal(parsePsComm('\n\n'), undefined);
  });

  test('parsePsLstart reads local time and refuses anything it does not recognise', () => {
    assert.equal(parsePsLstart('Fri Dec 11 10:00:05 2026\n'), new Date(2026, 11, 11, 10, 0, 5).getTime());
    assert.equal(parsePsLstart('Mon Jan  5 00:00:00 2026'), new Date(2026, 0, 5, 0, 0, 0).getTime(), 'ps pads a one-digit day with a space');
    for (const bad of ['', 'garbage', '12345', 'Fri Dec 11 10:00 2026', 'Fri Foo 11 10:00:05 2026', 'ERROR: process 4 not found', '2026-12-11T10:00:05Z']) assert.equal(parsePsLstart(bad), undefined, JSON.stringify(bad));
  });

  test('processImageName and processStartMs ask the right program on each OS', async () => {
    const asked: { file: string; args: string[] }[] = [];
    const run: RunFn = async (file, args) => {
      asked.push({ file, args });
      if (file.endsWith('tasklist.exe')) return '"claude.exe","900","Console","1","1 K"\r\n';
      if (args.includes('comm=')) return '/Users/a/bin/claude\n';
      if (args.includes('lstart=')) return 'Fri Dec 11 10:00:05 2026\n';
      return '2026-12-11T00:00:05.0000000Z\n';
    };
    assert.equal(await processImageName(900, { platform: 'win32', run, env: { SystemRoot: 'D:\\Win' } }), 'claude.exe');
    assert.equal(asked[0].file, 'D:\\Win\\System32\\tasklist.exe');
    assert.deepEqual(asked[0].args, ['/FI', 'PID eq 900', '/FO', 'CSV', '/NH']);
    assert.equal(await processStartMs(900, { platform: 'win32', run, env: { SystemRoot: 'D:\\Win' } }), Date.parse('2026-12-11T00:00:05.0000000Z'));
    assert.match(asked[1].file, /powershell\.exe$/i);

    asked.length = 0;
    for (const platform of ['darwin', 'linux'] as const) {
      assert.equal(await processImageName(900, { platform, run }), 'claude');
      assert.equal(await processStartMs(900, { platform, run }), new Date(2026, 11, 11, 10, 0, 5).getTime());
    }
    assert.deepEqual(asked.map((a) => [a.file, ...a.args]), [
      ['ps', '-p', '900', '-o', 'comm='],
      ['ps', '-p', '900', '-o', 'lstart='],
      ['ps', '-p', '900', '-o', 'comm='],
      ['ps', '-p', '900', '-o', 'lstart='],
    ]);
  });

  test('a process that cannot be read, or an unparseable answer, means not ours', async () => {
    const failing: RunFn = async () => undefined;
    const garbage: RunFn = async () => 'not a date at all';
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      assert.equal(await processImageName(900, { platform, run: failing }), undefined);
      assert.equal(await processStartMs(900, { platform, run: failing }), undefined);
      assert.equal(await processStartMs(900, { platform, run: garbage }), undefined);
    }
    for (const pid of [0, -1, 1.5, Number.NaN]) {
      assert.equal(await processImageName(pid, { platform: 'linux', run: garbage }), undefined);
      assert.equal(await processStartMs(pid, { platform: 'linux', run: garbage }), undefined);
    }
  });

  test('only Claude Code counts: claude.exe on Windows, claude on Mac and Linux', () => {
    assert.equal(isClaudeImageName('claude.exe', 'win32'), true);
    assert.equal(isClaudeImageName('CLAUDE.EXE', 'win32'), true);
    assert.equal(isClaudeImageName('claude', 'win32'), false);
    assert.equal(isClaudeImageName('claude', 'darwin'), true);
    assert.equal(isClaudeImageName('claude', 'linux'), true);
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      for (const other of ['node', 'node.exe', 'claude-code', 'myclaude', '', undefined]) assert.equal(isClaudeImageName(other, platform), false, String(other));
    }
  });
});

describe('finding npm', () => {
  const existing = (...files: string[]) => (p: string) => files.includes(p);

  test('Windows: next to node.exe', () => {
    const cli = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
    assert.equal(npmCli({ platform: 'win32', env: {}, execPath: 'C:\\Program Files\\nodejs\\node.exe', exists: existing(cli) }), cli);
  });

  test('Mac and Linux: the lib folder beside the bin folder that holds node', () => {
    for (const [execPath, cli] of [
      ['/usr/local/bin/node', '/usr/local/lib/node_modules/npm/bin/npm-cli.js'],
      ['/opt/homebrew/bin/node', '/opt/homebrew/lib/node_modules/npm/bin/npm-cli.js'],
      ['/Users/a/.nvm/versions/node/v24.1.0/bin/node', '/Users/a/.nvm/versions/node/v24.1.0/lib/node_modules/npm/bin/npm-cli.js'],
    ] as const) {
      assert.equal(npmCli({ platform: 'darwin', env: {}, execPath, exists: existing(cli) }), cli);
    }
  });

  test('npm_execpath wins when it is npm itself, and is ignored when another tool started Dashed', () => {
    const own = '/opt/npm/bin/npm-cli.js';
    const lib = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';
    assert.equal(npmCli({ platform: 'linux', env: { npm_execpath: own }, execPath: '/usr/local/bin/node', exists: existing(own, lib) }), own);
    const yarn = '/usr/local/lib/node_modules/yarn/bin/yarn.js';
    assert.equal(npmCli({ platform: 'linux', env: { npm_execpath: yarn }, execPath: '/usr/local/bin/node', exists: existing(yarn, lib) }), lib);
  });

  test('falls back to the npm link on PATH, following it to the real script', () => {
    const shim = '/home/a/.volta/bin/npm';
    const real = '/home/a/.volta/tools/image/npm/10/lib/node_modules/npm/bin/npm-cli.js';
    const found = npmCli({
      platform: 'linux',
      env: { PATH: '/bin:/home/a/.volta/bin' },
      execPath: '/home/a/.volta/bin/volta-shim-node',
      exists: existing(shim, real),
      realpath: (p) => (p === shim ? real : p),
    });
    assert.equal(found, real);
  });

  test('nothing found gives undefined', () => {
    assert.equal(npmCli({ platform: 'darwin', env: { PATH: '/usr/bin' }, execPath: '/usr/local/bin/node', exists: () => false }), undefined);
  });

  test('on this machine, npm is found', () => {
    const found = npmCli();
    assert.ok(found && fs.existsSync(found), `found ${found}`);
  });
});
